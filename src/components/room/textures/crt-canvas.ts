"use client";
"use no memo";

import { CanvasTexture, LinearFilter, SRGBColorSpace, type Texture } from "three";
import { sharedResource, swapToCurrent } from "@/lib/room/shared-resource";
import type { RoomVideo } from "@/lib/room/videos";
import { bodyFamily, displayFamily, insertFontsLoaded } from "./insert-canvas";

/**
 * The TV corner's printed and glowing bits, drawn at runtime:
 *  - the decal sheet: the bezel's "LOAF VISION" badge (an invented brand), the button labels,
 *    the power LED in both colours, the DVD player's display and the tower's top badge;
 *  - the picture the CRT shows when it isn't playing a stream: a DVD-style menu for the case
 *    pulled out of the tower (its own YouTube thumbnail, title and credits), or the blue
 *    input screen when nothing is picked;
 *  - a soft round gradient for the light the screen spills on the floor.
 * Callers own and dispose the textures, except the decal sheet, which is shared (holdCrtDecals).
 * Draw after insert-canvas whenInsertFontsReady().
 */

type Ctx = CanvasRenderingContext2D;

export const MONO_FAMILY = `ui-monospace, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace`;

function makeCanvas(width: number, height: number): [HTMLCanvasElement, Ctx] {
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width));
    canvas.height = Math.max(1, Math.round(height));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("2D canvas unavailable");
    return [canvas, ctx];
}

function toTexture(canvas: HTMLCanvasElement): CanvasTexture {
    const texture = new CanvasTexture(canvas);
    texture.colorSpace = SRGBColorSpace;
    return texture;
}

/** The text cut to fit `maxWidth` at the current font, with an ellipsis */
export function fitText(ctx: Ctx, text: string, maxWidth: number): string {
    if (ctx.measureText(text).width <= maxWidth) return text;
    let cut = text;
    while (cut.length > 1 && ctx.measureText(`${cut}…`).width > maxWidth) cut = cut.slice(0, -1);
    return `${cut.trimEnd()}…`;
}

/** Set a font at `size`, shrinking it (not below minScale) until `text` fits; returns the text, cut if it still doesn't */
export function fitFont(ctx: Ctx, text: string, maxWidth: number, size: number, family: string, weight = 400, minScale = 0.6): string {
    ctx.font = `${weight} ${size}px ${family}`;
    const width = ctx.measureText(text).width;
    if (width > maxWidth) {
        const scaled = Math.max(size * minScale, (size * maxWidth) / width);
        ctx.font = `${weight} ${scaled}px ${family}`;
    }
    return fitText(ctx, text, maxWidth);
}

/** Up to `lines` lines of `text` in the current font, wrapped at spaces, the last one cut */
export function wrapText(ctx: Ctx, text: string, maxWidth: number, lines: number): string[] {
    const words = text.split(/\s+/).filter(Boolean);
    const out: string[] = [];
    let line = "";
    for (let i = 0; i < words.length; i++) {
        const next = line ? `${line} ${words[i]}` : words[i];
        if (ctx.measureText(next).width <= maxWidth || !line) {
            line = next;
            continue;
        }
        out.push(line);
        line = words[i];
        if (out.length === lines - 1) {
            line = words.slice(i).join(" ");
            break;
        }
    }
    if (line) out.push(line);
    if (out.length > lines) out.length = lines;
    if (out.length) out[out.length - 1] = fitText(ctx, out[out.length - 1], maxWidth);
    return out;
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

// ── The decal sheet ────────────────────────────────────────────────────────────

const SHEET = { width: 512, height: 256 } as const;

/** Pixel rects on the decal sheet: [x, y, width, height] from the top-left */
export const DECAL_PX = {
    badge: [0, 0, 340, 60],
    ledGreen: [352, 4, 40, 40],
    ledRed: [404, 4, 40, 40],
    labelChannel: [0, 64, 200, 28],
    labelVolume: [200, 64, 200, 28],
    labelPower: [400, 64, 112, 28],
    vfdIdle: [0, 96, 200, 40],
    vfdPlay: [200, 96, 200, 40],
    towerBadge: [0, 144, 112, 112],
    standPlate: [120, 150, 220, 40],
} as const satisfies Record<string, readonly [number, number, number, number]>;

export type DecalId = keyof typeof DECAL_PX;

/** A decal's uv rect: [u, v, width, height] with v from the bottom, as three samples it */
export function decalRect(id: DecalId): readonly [number, number, number, number] {
    const [x, y, w, h] = DECAL_PX[id];
    return [x / SHEET.width, 1 - (y + h) / SHEET.height, w / SHEET.width, h / SHEET.height];
}

/** Chrome-look lettering: a vertical metal gradient with a dark edge, on a transparent ground */
function chromeText(ctx: Ctx, text: string, x: number, y: number, w: number, h: number, family: string, italic = false): void {
    ctx.save();
    const size = h * 0.86;
    ctx.font = `${italic ? "italic " : ""}400 ${size}px ${family}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    if ("letterSpacing" in ctx) ctx.letterSpacing = `${Math.round(h * 0.08)}px`;
    const width = ctx.measureText(text).width;
    const scale = width > w * 0.96 ? (w * 0.96) / width : 1;
    ctx.translate(x + w / 2, y + h / 2 + h * 0.04);
    ctx.scale(scale, 1);
    const gradient = ctx.createLinearGradient(0, -size / 2, 0, size / 2);
    gradient.addColorStop(0, "#f4f6f8");
    gradient.addColorStop(0.45, "#a9afb6");
    gradient.addColorStop(0.55, "#6f757c");
    gradient.addColorStop(1, "#d9dde2");
    ctx.lineWidth = Math.max(1.5, h * 0.06);
    ctx.strokeStyle = "rgba(8,8,10,0.9)";
    ctx.strokeText(text, 0, 0);
    ctx.fillStyle = gradient;
    ctx.fillText(text, 0, 0);
    ctx.restore();
}

function led(ctx: Ctx, rect: readonly number[], core: string, glow: string): void {
    const [x, y, w, h] = rect;
    const cx = x + w / 2;
    const cy = y + h / 2;
    const gradient = ctx.createRadialGradient(cx, cy, 0, cx, cy, w / 2);
    gradient.addColorStop(0, "#ffffff");
    gradient.addColorStop(0.18, core);
    gradient.addColorStop(0.42, glow);
    gradient.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = gradient;
    ctx.fillRect(x, y, w, h);
}

function smallLabel(ctx: Ctx, text: string, rect: readonly number[], family: string): void {
    const [x, y, w, h] = rect;
    ctx.save();
    ctx.fillStyle = "rgba(214,218,224,0.78)";
    ctx.font = `600 ${h * 0.62}px ${family}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    if ("letterSpacing" in ctx) ctx.letterSpacing = `${Math.round(h * 0.12)}px`;
    ctx.fillText(text, x + w / 2, y + h / 2);
    ctx.restore();
}

function vfd(ctx: Ctx, text: string, rect: readonly number[]): void {
    const [x, y, w, h] = rect;
    ctx.save();
    ctx.fillStyle = "#05090a";
    ctx.fillRect(x, y, w, h);
    ctx.font = `700 ${h * 0.56}px ${MONO_FAMILY}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    if ("letterSpacing" in ctx) ctx.letterSpacing = `${Math.round(h * 0.1)}px`;
    ctx.shadowColor = "rgba(90,240,255,0.9)";
    ctx.shadowBlur = h * 0.25;
    ctx.fillStyle = "#8ff6ff";
    ctx.fillText(text, x + w / 2, y + h / 2 + 1);
    ctx.restore();
}

function towerBadge(ctx: Ctx, rect: readonly number[], display: string, body: string): void {
    const [x, y, w] = rect;
    const cx = x + w / 2;
    const cy = y + w / 2;
    const r = w / 2 - 2;
    ctx.save();
    const rim = ctx.createLinearGradient(cx - r, cy - r, cx + r, cy + r);
    rim.addColorStop(0, "#e9ecef");
    rim.addColorStop(0.5, "#7d848c");
    rim.addColorStop(1, "#d2d6db");
    ctx.fillStyle = rim;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#121314";
    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.84, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#9EC294";
    ctx.font = `400 ${r * 0.62}px ${display}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("LOAF", cx, cy + r * 0.04);
    ctx.fillStyle = "rgba(230,232,235,0.8)";
    ctx.font = `700 ${r * 0.17}px ${body}`;
    if ("letterSpacing" in ctx) ctx.letterSpacing = `${Math.round(r * 0.05)}px`;
    ctx.fillText("DVD TOWER", cx, cy + r * 0.48);
    ctx.fillText("BK · NY", cx, cy - r * 0.46);
    ctx.restore();
}

/**
 * Everything small and printed in the TV corner on one 512 × 256 sheet (see DECAL_PX). The
 * badge is the room's own invented "LOAF VISION" brand, not a real maker's. Paints the canvas
 * from scratch (resizing it clears it and resets the context's state).
 */
function paintCrtDecals(canvas: HTMLCanvasElement): void {
    canvas.width = SHEET.width;
    canvas.height = SHEET.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const display = displayFamily();
    const body = bodyFamily();

    chromeText(ctx, "LOAF VISION", ...DECAL_PX.badge, display, true);
    led(ctx, DECAL_PX.ledGreen, "#7dff8a", "rgba(40,220,80,0.55)");
    led(ctx, DECAL_PX.ledRed, "#ff5a4a", "rgba(230,40,30,0.55)");
    smallLabel(ctx, "▼  CH  ▲", DECAL_PX.labelChannel, body);
    smallLabel(ctx, "−  VOL  +", DECAL_PX.labelVolume, body);
    smallLabel(ctx, "POWER", DECAL_PX.labelPower, body);
    vfd(ctx, "LOAF  DVD", DECAL_PX.vfdIdle);
    vfd(ctx, "▶ PLAY", DECAL_PX.vfdPlay);
    towerBadge(ctx, DECAL_PX.towerBadge, display, body);

    // The stand's little maker's plate (invented): brass with dark letters
    const [px, py, pw, ph] = DECAL_PX.standPlate;
    const brass = ctx.createLinearGradient(px, py, px, py + ph);
    brass.addColorStop(0, "#d8b56a");
    brass.addColorStop(0.5, "#9c7a37");
    brass.addColorStop(1, "#c9a55a");
    ctx.fillStyle = brass;
    roundRect(ctx, px + 2, py + 2, pw - 4, ph - 4, 6);
    ctx.fill();
    ctx.fillStyle = "#2a1f10";
    ctx.font = `700 ${ph * 0.42}px ${body}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    if ("letterSpacing" in ctx) ctx.letterSpacing = `${Math.round(ph * 0.12)}px`;
    ctx.fillText("LOAF WOODWORKS", px + pw / 2, py + ph / 2 + 1);
}

// The TV's bezel print and the DVD tower's cap badge read the same sheet, so they share one
// texture (one upload, 0.67 MB with its mips) instead of drawing a copy each. Counted: the last
// component to let go disposes it, and the next one to ask draws it again.
const decalSheet = sharedResource(
    () => {
        const [canvas] = makeCanvas(SHEET.width, SHEET.height);
        paintCrtDecals(canvas);
        const texture = toTexture(canvas);
        texture.generateMipmaps = true;
        texture.anisotropy = 4;
        return { texture, withFonts: false };
    },
    (sheet) => sheet.texture.dispose()
);

/** The shared decal sheet, drawn on first use. Hold it with holdCrtDecals while it's shown */
export function crtDecalSheet(): CanvasTexture {
    return decalSheet.peek().texture;
}

/**
 * Show the shared sheet on `material` while a component is mounted: call from an effect (so a
 * remount's cleanup and setup pair up) and return what it returns as the cleanup. If the sheet
 * the material was made with has been let go since (its last holder unmounted first), the
 * material moves to the current sheet and the stale one is disposed again, in case a frame
 * uploaded it in between; `changed` then asks for a frame.
 */
export function holdCrtDecals(material: { map: Texture | null }, changed: () => void): () => void {
    const { value, release } = decalSheet.hold();
    if (swapToCurrent(material, value.texture)) changed();
    return release;
}

/**
 * Paint the shared sheet again with the site's fonts, once they are really in (call after
 * whenInsertFontsReady, and again when useLateInsertFonts says they arrived late): a wait that
 * timed out paints with the fallback face and leaves the sheet free to be painted once more
 */
export function repaintCrtDecalsWithFonts(): void {
    const sheet = decalSheet.current;
    if (!sheet || sheet.withFonts) return;
    sheet.withFonts = insertFontsLoaded();
    paintCrtDecals(sheet.texture.image as HTMLCanvasElement);
    sheet.texture.needsUpdate = true;
}

// ── The picture ────────────────────────────────────────────────────────────────

/** The CRT's picture canvas is 4:3, like the tube */
export const MENU_ASPECT = 4 / 3;

/** "menu": the case is out, Play not pressed; "loading": Play pressed (the DOM player takes over) */
export type MenuState = "menu" | "loading";

/** The part of a YouTube thumbnail that's picture: hqdefault letterboxes 16:9 inside 4:3 */
export function thumbnailContent(image: { width: number; height: number }): { sx: number; sy: number; sw: number; sh: number } {
    const w = image.width;
    const h = image.height;
    // A 4:3 hqdefault (480 × 360) has 45 px bars above and below the 16:9 frame
    if (Math.abs(w / h - 4 / 3) < 0.02) {
        const sh = (w * 9) / 16;
        return { sx: 0, sy: (h - sh) / 2, sw: w, sh };
    }
    return { sx: 0, sy: 0, sw: w, sh: h };
}

/** Draw the thumbnail's picture area to cover the box (cropping what overflows) */
export function drawThumbnailCover(ctx: Ctx, image: HTMLImageElement, x: number, y: number, w: number, h: number, focusX = 0.5): void {
    const { sx, sy, sw, sh } = thumbnailContent({ width: image.naturalWidth || image.width, height: image.naturalHeight || image.height });
    const target = w / h;
    let cx = sx;
    let cy = sy;
    let cw = sw;
    let ch = sh;
    if (sw / sh > target) {
        cw = sh * target;
        cx = sx + (sw - cw) * focusX;
    } else {
        ch = sw / target;
        cy = sy + (sh - ch) / 2;
    }
    ctx.drawImage(image, cx, cy, cw, ch, x, y, w, h);
}

const CATEGORY_KICKER: Record<RoomVideo["category"], string> = {
    "full-tape": "FULL TAPE",
    "music-video": "MUSIC VIDEO",
    "loaf-tv": "LOAF TV",
    "loaf-films": "LOAF FILMS",
    upload: "NEW ON THE CHANNEL",
};

/**
 * The menu screen for a case pulled out of the tower: its thumbnail, dimmed and softened,
 * an on-screen-display corner, the title and credits from the video's own data, and the
 * one thing the menu does: PLAY.
 */
export function drawMenuScreen(ctx: Ctx, width: number, height: number, video: RoomVideo, image: HTMLImageElement | null, state: MenuState): void {
    const display = displayFamily();
    const body = bodyFamily();
    ctx.save();
    ctx.fillStyle = "#06080c";
    ctx.fillRect(0, 0, width, height);
    if (image) {
        ctx.save();
        if ("filter" in ctx) ctx.filter = `blur(${Math.round(width / 260)}px) saturate(1.1)`;
        drawThumbnailCover(ctx, image, -width * 0.02, -height * 0.02, width * 1.04, height * 1.04);
        ctx.restore();
    }
    const shade = ctx.createLinearGradient(0, 0, 0, height);
    shade.addColorStop(0, "rgba(0,0,0,0.55)");
    shade.addColorStop(0.45, "rgba(0,0,0,0.25)");
    shade.addColorStop(1, "rgba(0,0,0,0.82)");
    ctx.fillStyle = shade;
    ctx.fillRect(0, 0, width, height);

    const pad = width * 0.075;
    // OSD corner, the TV's own green type
    ctx.font = `700 ${height * 0.05}px ${MONO_FAMILY}`;
    ctx.textBaseline = "top";
    ctx.textAlign = "left";
    ctx.shadowColor = "rgba(0,0,0,0.8)";
    ctx.shadowBlur = 4;
    ctx.fillStyle = "#7dff8a";
    ctx.fillText("AV 1", pad, height * 0.07);
    ctx.textAlign = "right";
    ctx.fillText(state === "loading" ? "▶ PLAY" : "DVD MENU", width - pad, height * 0.07);
    ctx.shadowBlur = 0;

    // Title block
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    ctx.fillStyle = "#9EC294";
    ctx.font = `700 ${height * 0.04}px ${body}`;
    if ("letterSpacing" in ctx) ctx.letterSpacing = `${Math.round(height * 0.008)}px`;
    ctx.fillText(CATEGORY_KICKER[video.category], pad, height * 0.47);
    if ("letterSpacing" in ctx) ctx.letterSpacing = "0px";
    ctx.fillStyle = "#faf9f6";
    ctx.font = `400 ${height * 0.13}px ${display}`;
    const lines = wrapText(ctx, video.headline.toUpperCase(), width - pad * 2, 2);
    lines.forEach((line, index) => ctx.fillText(line, pad, height * 0.6 + index * height * 0.12));
    const credit = [video.credits, video.filmCredit].filter(Boolean).join(" · ");
    if (credit) {
        ctx.fillStyle = "rgba(250,249,246,0.75)";
        ctx.font = `500 ${height * 0.042}px ${body}`;
        ctx.fillText(fitText(ctx, credit, width - pad * 2), pad, height * (lines.length > 1 ? 0.79 : 0.68));
    }

    // The menu's one item
    const bw = width * (state === "loading" ? 0.44 : 0.3);
    const bh = height * 0.09;
    const bx = pad;
    const by = height * 0.84;
    ctx.fillStyle = state === "loading" ? "rgba(158,194,148,0.35)" : "#faf9f6";
    roundRect(ctx, bx, by, bw, bh, bh * 0.2);
    ctx.fill();
    ctx.fillStyle = state === "loading" ? "#faf9f6" : "#141714";
    ctx.font = `400 ${bh * 0.78}px ${display}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(state === "loading" ? "NOW PLAYING" : "▶  PLAY", bx + bw / 2, by + bh / 2 + bh * 0.05);
    ctx.restore();
}

/**
 * Nothing picked: the set's blue input screen, the way a TV on AV shows it, with the room's
 * own channel name and where to look
 */
export function drawInputScreen(ctx: Ctx, width: number, height: number, count: number): void {
    const display = displayFamily();
    const body = bodyFamily();
    ctx.save();
    const blue = ctx.createLinearGradient(0, 0, 0, height);
    blue.addColorStop(0, "#1534b8");
    blue.addColorStop(1, "#0d2287");
    ctx.fillStyle = blue;
    ctx.fillRect(0, 0, width, height);
    const pad = width * 0.075;
    ctx.fillStyle = "#e9eeff";
    ctx.font = `700 ${height * 0.05}px ${MONO_FAMILY}`;
    ctx.textBaseline = "top";
    ctx.fillText("AV 1", pad, height * 0.07);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = `400 ${height * 0.2}px ${display}`;
    ctx.fillText("LOAF VISION", width / 2, height * 0.46);
    ctx.font = `600 ${height * 0.048}px ${body}`;
    if ("letterSpacing" in ctx) ctx.letterSpacing = `${Math.round(height * 0.01)}px`;
    ctx.fillText(count > 0 ? `PICK A TAPE · ${count} IN THE TOWER` : "PICK A TAPE", width / 2, height * 0.62);
    ctx.restore();
}

/** A canvas texture for the picture, sized for the tier: 320 × 240 on Low, 512 × 384 above */
export function createScreenCanvas(low: boolean): { canvas: HTMLCanvasElement; ctx: Ctx; texture: CanvasTexture } {
    const width = low ? 320 : 512;
    const [canvas, ctx] = makeCanvas(width, Math.round(width / MENU_ASPECT));
    const texture = toTexture(canvas);
    texture.generateMipmaps = false;
    texture.minFilter = LinearFilter;
    return { canvas, ctx, texture };
}

/** A soft white disc fading to nothing, for additive light pools */
export function drawSpillTexture(): CanvasTexture {
    const size = 128;
    const [canvas, ctx] = makeCanvas(size, size);
    const gradient = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    gradient.addColorStop(0, "rgba(255,255,255,1)");
    gradient.addColorStop(0.35, "rgba(255,255,255,0.55)");
    gradient.addColorStop(0.7, "rgba(255,255,255,0.14)");
    gradient.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, size, size);
    const texture = new CanvasTexture(canvas);
    return texture;
}
