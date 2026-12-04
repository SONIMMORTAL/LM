"use client";
"use no memo";

import { CanvasTexture, LinearMipmapLinearFilter, SRGBColorSpace } from "three";
import { loadImage, type AtlasRect } from "./cover-atlas";
import { displayFamily, whenInsertFontsReady } from "./insert-canvas";
import { optimizedUrl } from "./optimized-url";

/**
 * Everything printed on the counter's new-release display, in one canvas, so the whole stand
 * (panels, shelves, lips, the header) is a single draw call reading it:
 *  - the header card: the Loaf Records deck, "LOAF RECORDS", "NEW RELEASES", a tiger-camo
 *    strip along its top and a gold rule under it
 *  - the deep green tiger camo printed on the panels' faces and the back board
 *  - the gold NEW sticker (cut out by alphaTest)
 *  - the shrink-wrap glint the covers' sheen quads add
 *  - a white patch every flat-coloured part maps to, so its vertex colour shows as it is
 * The canvas is 1024 × 512 (512 × 256 on Low and phones). The type waits for the display font
 * and the camo for its tile: until then they show plain, and `ready` repaints and re-uploads.
 */

export interface NewReleasePrint {
    texture: CanvasTexture;
    /** [u, v, width, height] of each part, v from the bottom */
    regions: { header: AtlasRect; camo: AtlasRect; sticker: AtlasRect; sheen: AtlasRect };
    /** The middle of the white patch, where every plain part's uvs point */
    plainUv: readonly [number, number];
    /** Settles once the fonts and the art are in and painted (or have failed) */
    ready: Promise<void>;
    dispose(): void;
}

/** Layout in a 1024 × 512 canvas: [x, y, width, height] from the top left */
const LAYOUT = {
    header: [0, 0, 1024, 256],
    camo: [512, 256, 512, 256],
    sticker: [0, 256, 128, 128],
    sheen: [128, 256, 128, 128],
    plain: [256, 256, 32, 32],
} as const;

const BASE_WIDTH = 1024;

const INK = "#141714";
const PAPER = "#FAF9F6";
const GREEN = "#365332";
const GOLD = ["#f4dfaa", "#d1ad6a", "#a07a3c", "#dcbd7f", "#8d6830"] as const;

type Ctx = CanvasRenderingContext2D;
type Rect = readonly [number, number, number, number];

function goldGradient(ctx: Ctx, x: number, y: number, w: number, h: number): CanvasGradient {
    const gradient = ctx.createLinearGradient(x, y, x + w, y + h);
    [0, 0.24, 0.52, 0.76, 1].forEach((stop, index) => gradient.addColorStop(stop, GOLD[index]));
    return gradient;
}

function roundRect(ctx: Ctx, x: number, y: number, w: number, h: number, r: number): void {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
}

function setTracking(ctx: Ctx, px: number): void {
    if ("letterSpacing" in ctx) (ctx as Ctx & { letterSpacing: string }).letterSpacing = `${Math.round(px * 10) / 10}px`;
}

/** Text shrunk to fit `maxWidth` */
function fitText(ctx: Ctx, text: string, size: number, maxWidth: number, tracking: number): void {
    let fitted = size;
    ctx.font = `400 ${fitted}px ${displayFamily()}`;
    setTracking(ctx, tracking);
    while (ctx.measureText(text).width > maxWidth && fitted > size * 0.6) {
        fitted *= 0.95;
        ctx.font = `400 ${fitted}px ${displayFamily()}`;
    }
}

/** The camo tile drawn across a rect (repeated at `tile` px), or the plain deep green it's printed on */
function drawCamo(ctx: Ctx, rect: Rect, camo: HTMLImageElement | null, tile: number, darken: number): void {
    const [x, y, w, h] = rect;
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();
    ctx.fillStyle = "#26352a";
    ctx.fillRect(x, y, w, h);
    if (camo) {
        for (let ty = y; ty < y + h; ty += tile) for (let tx = x; tx < x + w; tx += tile) ctx.drawImage(camo, tx, ty, tile, tile);
    }
    if (darken > 0) {
        ctx.fillStyle = `rgba(10, 14, 11, ${darken})`;
        ctx.fillRect(x, y, w, h);
    }
    ctx.restore();
}

/** The Loaf Records mark: the label's record on a gold deck, like the site's LoafDeck */
function drawDeck(ctx: Ctx, x: number, y: number, size: number, record: HTMLImageElement | null): void {
    roundRect(ctx, x, y, size, size, size * 0.22);
    ctx.fillStyle = goldGradient(ctx, x, y, size, size);
    ctx.fill();
    // Brushed lines
    ctx.save();
    ctx.clip();
    ctx.globalAlpha = 0.12;
    ctx.fillStyle = "#ffffff";
    for (let lx = x; lx < x + size; lx += 3 * (size / 168)) ctx.fillRect(lx, y, Math.max(1, size / 168), size);
    ctx.restore();
    // Platter with strobe dots, then the record
    const cx = x + size * 0.45;
    const cy = y + size * 0.5;
    const platter = size * 0.39;
    ctx.fillStyle = "#9a9a9a";
    ctx.beginPath();
    ctx.arc(cx, cy, platter, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#dadada";
    for (let i = 0; i < 60; i += 2) {
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.arc(cx, cy, platter, (i / 60) * Math.PI * 2, ((i + 1) / 60) * Math.PI * 2);
        ctx.closePath();
        ctx.fill();
    }
    const disc = platter * 0.9;
    ctx.fillStyle = "#050505";
    ctx.beginPath();
    ctx.arc(cx, cy, disc, 0, Math.PI * 2);
    ctx.fill();
    if (record) {
        ctx.save();
        ctx.beginPath();
        ctx.arc(cx, cy, disc, 0, Math.PI * 2);
        ctx.clip();
        ctx.drawImage(record, cx - disc, cy - disc, disc * 2, disc * 2);
        ctx.restore();
    }
    // The tonearm, down on the record
    ctx.strokeStyle = "#e9e9e9";
    ctx.lineWidth = size * 0.035;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(x + size * 0.86, y + size * 0.14);
    ctx.lineTo(x + size * 0.86, y + size * 0.58);
    ctx.lineTo(x + size * 0.7, y + size * 0.74);
    ctx.stroke();
    ctx.fillStyle = "#2b2b2b";
    ctx.beginPath();
    ctx.arc(x + size * 0.86, y + size * 0.14, size * 0.05, 0, Math.PI * 2);
    ctx.fill();
}

function drawHeader(ctx: Ctx, s: number, camo: HTMLImageElement | null, record: HTMLImageElement | null, fonts: boolean): void {
    const [x, y, w, h] = LAYOUT.header.map((v) => v * s) as unknown as Rect;
    const body = ctx.createLinearGradient(0, y, 0, y + h);
    body.addColorStop(0, "#1d211c");
    body.addColorStop(1, "#0d0f0d");
    ctx.fillStyle = body;
    ctx.fillRect(x, y, w, h);
    // Camo strip along the top, a gold rule along the bottom (the site's .tiger-camo-strip and the deck's gold)
    drawCamo(ctx, [x, y, w, 22 * s], camo, 96 * s, 0);
    ctx.fillStyle = goldGradient(ctx, x, y + h - 12 * s, w, 12 * s);
    ctx.fillRect(x, y + h - 12 * s, w, 12 * s);
    ctx.fillStyle = "rgba(0,0,0,0.35)";
    ctx.fillRect(x, y + h - 13 * s, w, 1.5 * s);

    drawDeck(ctx, x + 40 * s, y + 46 * s, 166 * s, record);
    if (!fonts) return;
    const left = x + 236 * s;
    const room = w - 236 * s - 40 * s;
    ctx.textBaseline = "alphabetic";
    ctx.fillStyle = PAPER;
    fitText(ctx, "LOAF RECORDS", 122 * s, room, 5 * s);
    ctx.fillText("LOAF RECORDS", left, y + 146 * s);
    // NEW RELEASES on a deep green band, in gold
    ctx.fillStyle = GREEN;
    roundRect(ctx, left - 6 * s, y + 164 * s, room + 6 * s, 64 * s, 10 * s);
    ctx.fill();
    ctx.fillStyle = goldGradient(ctx, left, y + 164 * s, room, 64 * s);
    fitText(ctx, "NEW RELEASES", 62 * s, room - 30 * s, 16 * s);
    ctx.fillText("NEW RELEASES", left + 12 * s, y + 218 * s);
    setTracking(ctx, 0);
}

/** A gold starburst with NEW on it, tilted like it was stuck on by hand */
function drawSticker(ctx: Ctx, s: number, fonts: boolean): void {
    const [x, y, w, h] = LAYOUT.sticker.map((v) => v * s) as unknown as Rect;
    ctx.clearRect(x, y, w, h);
    const cx = x + w / 2;
    const cy = y + h / 2;
    const outer = w * 0.47;
    const inner = w * 0.39;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(-0.22);
    ctx.beginPath();
    const points = 18;
    for (let i = 0; i < points * 2; i++) {
        const r = i % 2 === 0 ? outer : inner;
        const a = (i / (points * 2)) * Math.PI * 2;
        if (i === 0) ctx.moveTo(Math.cos(a) * r, Math.sin(a) * r);
        else ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r);
    }
    ctx.closePath();
    ctx.fillStyle = goldGradient(ctx, -outer, -outer, outer * 2, outer * 2);
    ctx.fill();
    ctx.strokeStyle = "rgba(60, 40, 10, 0.55)";
    ctx.lineWidth = Math.max(1, w * 0.02);
    ctx.stroke();
    if (fonts) {
        ctx.fillStyle = INK;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.font = `400 ${w * 0.4}px ${displayFamily()}`;
        setTracking(ctx, w * 0.02);
        ctx.fillText("NEW", 0, w * 0.03);
        setTracking(ctx, 0);
        ctx.textAlign = "left";
        ctx.textBaseline = "alphabetic";
    }
    ctx.restore();
}

/** Shrink-wrap: a soft diagonal glint on black (added over the covers) */
function drawSheen(ctx: Ctx, s: number): void {
    const [x, y, w, h] = LAYOUT.sheen.map((v) => v * s) as unknown as Rect;
    ctx.fillStyle = "#000000";
    ctx.fillRect(x, y, w, h);
    const glint = ctx.createLinearGradient(x, y + h, x + w, y);
    glint.addColorStop(0, "rgba(255,255,255,0.05)");
    glint.addColorStop(0.5, "rgba(255,255,255,0.06)");
    glint.addColorStop(0.62, "rgba(255,255,255,0.55)");
    glint.addColorStop(0.7, "rgba(255,255,255,0.12)");
    glint.addColorStop(0.82, "rgba(255,255,255,0.3)");
    glint.addColorStop(0.88, "rgba(255,255,255,0.05)");
    glint.addColorStop(1, "rgba(255,255,255,0.1)");
    ctx.fillStyle = glint;
    ctx.fillRect(x + 2 * s, y + 2 * s, w - 4 * s, h - 4 * s);
}

function paint(ctx: Ctx, s: number, camo: HTMLImageElement | null, record: HTMLImageElement | null, fonts: boolean): void {
    ctx.fillStyle = "#0c0d0c";
    ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    drawHeader(ctx, s, camo, record, fonts);
    drawCamo(ctx, LAYOUT.camo.map((v) => v * s) as unknown as Rect, camo, 200 * s, 0.38);
    drawSticker(ctx, s, fonts);
    drawSheen(ctx, s);
    const [px, py, pw, ph] = LAYOUT.plain.map((v) => v * s);
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(px, py, pw, ph);
}

/** [x, y, w, h] in canvas pixels → [u, v, w, h] in uv, `inset` pixels in from each edge */
function toUv(rect: readonly [number, number, number, number], s: number, width: number, height: number, inset: number): AtlasRect {
    const [x, y, w, h] = rect.map((v) => v * s);
    return [(x + inset) / width, 1 - (y + h - inset) / height, (w - inset * 2) / width, (h - inset * 2) / height];
}

export function createNewReleasePrint(width: 512 | 1024, anisotropy: number): NewReleasePrint {
    const s = width / BASE_WIDTH;
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = width / 2;
    const ctx = canvas.getContext("2d");
    const texture = new CanvasTexture(canvas);
    texture.colorSpace = SRGBColorSpace;
    texture.minFilter = LinearMipmapLinearFilter;
    texture.generateMipmaps = true;
    texture.anisotropy = anisotropy;
    if (ctx) paint(ctx, s, null, null, false);

    let cancelled = false;
    const ready = Promise.all([
        whenInsertFontsReady(),
        loadImage(optimizedUrl("/brand/tiger-camo-tile.webp", width === 1024 ? 384 : 256, 80)).catch(() => null),
        loadImage(optimizedUrl("/brand/loaf-record.jpg", 256, 80)).catch(() => null),
    ]).then(([, camo, record]) => {
        if (cancelled || !ctx) return;
        paint(ctx, s, camo, record, true);
        texture.needsUpdate = true;
    });

    const [px, py, pw, ph] = LAYOUT.plain;
    return {
        texture,
        regions: {
            header: toUv(LAYOUT.header, s, canvas.width, canvas.height, 1),
            camo: toUv(LAYOUT.camo, s, canvas.width, canvas.height, 2),
            sticker: toUv(LAYOUT.sticker, s, canvas.width, canvas.height, 1),
            sheen: toUv(LAYOUT.sheen, s, canvas.width, canvas.height, 3),
        },
        plainUv: [(px + pw / 2) / BASE_WIDTH, 1 - (py + ph / 2) / (BASE_WIDTH / 2)],
        ready,
        dispose() {
            cancelled = true;
            texture.dispose();
        },
    };
}
