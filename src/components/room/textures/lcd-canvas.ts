"use client";
"use no memo";

import { CanvasTexture, LinearFilter, LinearMipmapLinearFilter, SRGBColorSpace } from "three";

export interface LcdState {
    /** Scrolling text: "LOST CITY · 03 KILLA" */
    text: string;
    isPlaying: boolean;
    /** Which changer slot is loaded, 1–3 */
    disc: number | null;
    /** Track number within the album */
    track: number | null;
    /** 0…1 per EQ band, fake until M10 */
    eq: ReadonlyArray<number>;
}

export interface LcdDisplay {
    texture: CanvasTexture;
    /** Redraw for this moment (marquee offset from timeMs); call at ≤ TIER_BUDGETS.lcdHz, only while playing */
    draw(state: LcdState, timeMs: number): void;
    dispose(): void;
}

/*
 * The display of a 2000s silver mini system: a cyan vacuum-fluorescent panel behind smoked
 * glass. Everything that never changes (the glass, the unlit "ghost" segments and dots, the
 * printed legends) is drawn once into a static layer; each draw copies that and lights the
 * segments, the spectrum and the dot-matrix marquee on top.
 *
 * Layout is in logical units (width × height); the canvas is twice that so the text stays
 * crisp when the camera leans in.
 */

const SCALE = 2;
const LIT = "#7ef9ec";
const LIT_GLOW = "rgba(80, 246, 226, 0.85)";
const GHOST = "rgba(90, 240, 225, 0.075)";
const AMBER = "#ffbf5a";
const AMBER_GLOW = "rgba(255, 170, 60, 0.8)";
const RED = "#ff6a4d";
const MONO = "ui-monospace, 'SFMono-Regular', Menlo, Consolas, monospace";
const SANS = "'Helvetica Neue', Arial, sans-serif";

/** Seven-segment patterns: a (top), b, c, d, e, f, g (middle) */
const DIGIT_SEGMENTS: Record<string, string> = {
    "0": "abcdef",
    "1": "bc",
    "2": "abged",
    "3": "abgcd",
    "4": "fgbc",
    "5": "afgcd",
    "6": "afgedc",
    "7": "abc",
    "8": "abcdefg",
    "9": "abcdfg",
    "-": "g",
    " ": "",
};

interface Rect {
    x: number;
    y: number;
    w: number;
    h: number;
}

/** One digit's segments as polygons, in a w × h box at (x, y) */
function segmentPolygons(x: number, y: number, w: number, h: number): Record<string, Array<[number, number]>> {
    const t = Math.max(2, w * 0.2);
    const half = t / 2;
    const mid = y + h / 2;
    const horizontal = (cy: number): Array<[number, number]> => [
        [x + half, cy],
        [x + t, cy - half],
        [x + w - t, cy - half],
        [x + w - half, cy],
        [x + w - t, cy + half],
        [x + t, cy + half],
    ];
    const vertical = (cx: number, top: number, bottom: number): Array<[number, number]> => [
        [cx, top + half],
        [cx + half, top + t],
        [cx + half, bottom - t],
        [cx, bottom - half],
        [cx - half, bottom - t],
        [cx - half, top + t],
    ];
    return {
        a: horizontal(y + half),
        g: horizontal(mid),
        d: horizontal(y + h - half),
        f: vertical(x + half, y, mid),
        e: vertical(x + half, mid, y + h),
        b: vertical(x + w - half, y, mid),
        c: vertical(x + w - half, mid, y + h),
    };
}

function fillPolygon(ctx: CanvasRenderingContext2D, points: Array<[number, number]>): void {
    ctx.beginPath();
    points.forEach(([px, py], index) => (index === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py)));
    ctx.closePath();
    ctx.fill();
}

/** A row of seven-segment digits, slanted like the real thing, in the current fill */
function drawDigits(ctx: CanvasRenderingContext2D, text: string, box: Rect, count: number): void {
    const gap = box.w * 0.08;
    const width = (box.w - gap * (count - 1)) / count;
    ctx.save();
    // Slant about the box's baseline
    ctx.translate(box.x, box.y + box.h);
    ctx.transform(1, 0, -0.1, 1, 0, 0);
    ctx.translate(-box.x, -(box.y + box.h));
    for (let i = 0; i < count; i += 1) {
        const polys = segmentPolygons(box.x + i * (width + gap), box.y, width, box.h);
        const on = DIGIT_SEGMENTS[text[i] ?? " "] ?? "";
        for (const [name, polygon] of Object.entries(polys)) {
            if (on.includes(name)) fillPolygon(ctx, polygon);
        }
    }
    ctx.restore();
}

function label(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, size: number, align: CanvasTextAlign = "left"): void {
    ctx.font = `700 ${size}px ${SANS}`;
    ctx.textAlign = align;
    ctx.textBaseline = "alphabetic";
    ctx.fillText(text, x, y);
}

function playGlyph(ctx: CanvasRenderingContext2D, x: number, y: number, size: number): void {
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + size * 0.9, y + size / 2);
    ctx.lineTo(x, y + size);
    ctx.closePath();
    ctx.fill();
}

function pauseGlyph(ctx: CanvasRenderingContext2D, x: number, y: number, size: number): void {
    const bar = size * 0.3;
    ctx.fillRect(x, y, bar, size);
    ctx.fillRect(x + size * 0.55, y, bar, size);
}

export function createLcd(width = 512, height = 128): LcdDisplay {
    const W = width;
    const H = height;
    const canvas = document.createElement("canvas");
    canvas.width = W * SCALE;
    canvas.height = H * SCALE;
    const ctx = canvas.getContext("2d");

    const texture = new CanvasTexture(canvas);
    texture.colorSpace = SRGBColorSpace;
    texture.minFilter = LinearMipmapLinearFilter;
    texture.magFilter = LinearFilter;
    texture.generateMipmaps = true;

    // Layout, in logical units
    const pad = W * 0.03;
    const discBox: Rect = { x: pad + 2, y: H * 0.3, w: W * 0.055, h: H * 0.36 };
    const trackBox: Rect = { x: pad + W * 0.12, y: H * 0.3, w: W * 0.12, h: H * 0.36 };
    const statusX = pad + W * 0.27;
    const eqBox: Rect = { x: W * 0.56, y: H * 0.1, w: W * 0.41, h: H * 0.5 };
    const marquee: Rect = { x: pad, y: H * 0.71, w: W - pad * 2, h: H * 0.22 };
    const dotPitch = 3;

    // The static layer: glass, ghost segments, legends, the unlit dot matrix
    const base = document.createElement("canvas");
    base.width = canvas.width;
    base.height = canvas.height;
    const baseCtx = base.getContext("2d");

    const peaks: number[] = [];
    let lastDrawMs = 0;

    function eqLayout(bands: number) {
        const gap = eqBox.w * 0.018;
        const barW = (eqBox.w - gap * (bands - 1)) / bands;
        const segments = 10;
        const segGap = 1.4;
        const segH = (eqBox.h - segGap * (segments - 1)) / segments;
        return { gap, barW, segments, segGap, segH };
    }

    function paintBase(bands: number): void {
        if (!baseCtx) return;
        const c = baseCtx;
        c.setTransform(SCALE, 0, 0, SCALE, 0, 0);
        // Deep blue-black glass with a faint vertical falloff
        const glass = c.createLinearGradient(0, 0, 0, H);
        glass.addColorStop(0, "#071318");
        glass.addColorStop(0.55, "#03090c");
        glass.addColorStop(1, "#020507");
        c.fillStyle = glass;
        c.fillRect(0, 0, W, H);

        // Ghosts of every segment, so lit digits sit in a field of unlit ones
        c.fillStyle = GHOST;
        drawDigits(c, "8", discBox, 1);
        drawDigits(c, "88", trackBox, 2);

        // Unlit spectrum segments
        const { gap, barW, segments, segGap, segH } = eqLayout(bands);
        for (let b = 0; b < bands; b += 1) {
            for (let s = 0; s < segments; s += 1) {
                c.fillRect(eqBox.x + b * (barW + gap), eqBox.y + eqBox.h - (s + 1) * segH - s * segGap, barW, segH);
            }
        }

        // Unlit dot matrix behind the marquee
        for (let y = marquee.y + 1; y < marquee.y + marquee.h; y += dotPitch) {
            for (let x = marquee.x + 1; x < marquee.x + marquee.w; x += dotPitch) {
                c.fillRect(x, y, 1.6, 1.6);
            }
        }

        // Printed legends (amber silk-screen on the glass)
        c.fillStyle = "rgba(255, 191, 90, 0.55)";
        label(c, "DISC", discBox.x, discBox.y - 6, 9);
        label(c, "TRACK", trackBox.x, trackBox.y - 6, 9);
        label(c, "60", eqBox.x, eqBox.y + eqBox.h + 11, 7.5);
        label(c, "1K", eqBox.x + eqBox.w * 0.5, eqBox.y + eqBox.h + 11, 7.5, "center");
        label(c, "16K", eqBox.x + eqBox.w, eqBox.y + eqBox.h + 11, 7.5, "right");
        label(c, "SPECTRUM", eqBox.x + eqBox.w * 0.25, eqBox.y + eqBox.h + 11, 7.5, "center");
        label(c, "LOAF HI-FI", eqBox.x + eqBox.w * 0.75, eqBox.y + eqBox.h + 11, 7.5, "center");

        // Ghost status words
        c.fillStyle = GHOST;
        label(c, "CD", statusX, H * 0.32, 13);
        label(c, "3-CHANGER", statusX + 26, H * 0.32, 9);
        label(c, "RPT", statusX, H * 0.645, 9);
        label(c, "RND", statusX + 26, H * 0.645, 9);
        label(c, "BASS", statusX + 52, H * 0.645, 9);
        c.setTransform(1, 0, 0, 1, 0, 0);
    }

    function draw(state: LcdState, timeMs: number): void {
        if (!ctx || !baseCtx) return;
        const bands = Math.max(1, state.eq.length || 14);
        if (base.dataset.bands !== String(bands)) {
            paintBase(bands);
            base.dataset.bands = String(bands);
        }
        const dt = lastDrawMs ? Math.max(0, Math.min(0.5, (timeMs - lastDrawMs) / 1000)) : 0;
        lastDrawMs = timeMs;

        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.drawImage(base, 0, 0);
        ctx.setTransform(SCALE, 0, 0, SCALE, 0, 0);
        ctx.shadowColor = LIT_GLOW;
        ctx.shadowBlur = 6;
        ctx.fillStyle = LIT;

        // Disc and track numbers
        if (state.disc !== null) drawDigits(ctx, String(state.disc).slice(-1), discBox, 1);
        drawDigits(ctx, state.track !== null ? String(state.track).padStart(2, "0").slice(-2) : "--", trackBox, 2);

        // Status words
        label(ctx, "CD", statusX, H * 0.32, 13);
        label(ctx, "3-CHANGER", statusX + 26, H * 0.32, 9);
        const glyph = H * 0.14;
        const glyphY = H * 0.38;
        if (state.isPlaying) playGlyph(ctx, statusX, glyphY, glyph);
        else pauseGlyph(ctx, statusX, glyphY, glyph);
        label(ctx, state.isPlaying ? "PLAY" : state.text ? "PAUSE" : "STOP", statusX + glyph + 6, glyphY + glyph - 1, 11);
        // The bass boost is always on: it's the room
        ctx.fillStyle = AMBER;
        ctx.shadowColor = AMBER_GLOW;
        label(ctx, "BASS", statusX + 52, H * 0.645, 9);

        // Spectrum: cyan body, amber then red at the top, with a falling peak cap. Gathered into
        // one path per colour and filled once each: a shadowed fill is rasterised per call
        const { gap, barW, segments, segGap, segH } = eqLayout(bands);
        const body = new Path2D();
        const amber = new Path2D();
        const red = new Path2D();
        const pathFor = (s: number) => (s >= segments - 1 ? red : s >= segments - 3 ? amber : body);
        for (let b = 0; b < bands; b += 1) {
            const level = Math.max(0, Math.min(1, state.eq[b] ?? 0));
            const lit = Math.round(level * segments);
            peaks[b] = Math.max(lit, (peaks[b] ?? 0) - dt * 9);
            const x = eqBox.x + b * (barW + gap);
            for (let s = 0; s < lit; s += 1) pathFor(s).rect(x, eqBox.y + eqBox.h - (s + 1) * segH - s * segGap, barW, segH);
            const peak = Math.round(peaks[b]);
            if (peak > lit && peak > 0) {
                const s = Math.min(segments - 1, peak - 1);
                (s >= segments - 3 ? amber : body).rect(x, eqBox.y + eqBox.h - (s + 1) * segH - s * segGap, barW, segH * 0.6);
            }
        }
        ctx.shadowColor = LIT_GLOW;
        ctx.fillStyle = LIT;
        ctx.fill(body);
        ctx.shadowColor = AMBER_GLOW;
        ctx.fillStyle = AMBER;
        ctx.fill(amber);
        ctx.fillStyle = RED;
        ctx.fill(red);

        // The marquee: scrolls only while playing, and only if it doesn't fit
        ctx.shadowColor = LIT_GLOW;
        ctx.fillStyle = LIT;
        ctx.font = `800 ${Math.round(marquee.h * 0.82)}px ${MONO}`;
        ctx.textBaseline = "middle";
        ctx.textAlign = "left";
        const text = (state.text || "LOAF HI-FI  ·  INSERT DISC").toUpperCase();
        const textWidth = ctx.measureText(text).width;
        const cy = marquee.y + marquee.h / 2 + 0.5;
        ctx.save();
        ctx.beginPath();
        ctx.rect(marquee.x, marquee.y, marquee.w, marquee.h);
        ctx.clip();
        if (textWidth <= marquee.w || !state.isPlaying) {
            ctx.fillText(text, marquee.x + 2, cy);
        } else {
            const spacing = 48;
            const offset = ((timeMs / 1000) * 46) % (textWidth + spacing);
            ctx.fillText(text, marquee.x + 2 - offset, cy);
            ctx.fillText(text, marquee.x + 2 - offset + textWidth + spacing, cy);
        }
        ctx.restore();

        // Cut the marquee into dots: dark grid lines over the lit text read as a dot matrix
        ctx.shadowBlur = 0;
        ctx.fillStyle = "rgba(3, 9, 12, 0.78)";
        for (let y = marquee.y; y < marquee.y + marquee.h; y += dotPitch) ctx.fillRect(marquee.x, y, marquee.w, 0.9);
        for (let x = marquee.x; x < marquee.x + marquee.w; x += dotPitch) ctx.fillRect(x, marquee.y, 0.9, marquee.h);

        // Glass sheen
        const sheen = ctx.createLinearGradient(0, 0, 0, H * 0.45);
        sheen.addColorStop(0, "rgba(255, 255, 255, 0.06)");
        sheen.addColorStop(1, "rgba(255, 255, 255, 0)");
        ctx.fillStyle = sheen;
        ctx.fillRect(0, 0, W, H * 0.45);

        ctx.setTransform(1, 0, 0, 1, 0, 0);
        texture.needsUpdate = true;
    }

    return {
        texture,
        draw,
        // The canvases are left to GC: zeroing them here made a late draw (Fast Refresh keeps
        // memoised objects across a re-run cleanup) throw on drawImage every frame
        dispose: () => texture.dispose(),
    };
}
