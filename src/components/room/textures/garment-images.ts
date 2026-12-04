"use client";
"use no memo";

import type { RoomColour, RoomMerch } from "@/lib/room/rack";
import { loadImage } from "./cover-atlas";
import { optimizedUrl, type OptimizedWidth } from "./optimized-url";

/**
 * Product pictures made ready for the rack's cloth cards. Every picture is one of ours or
 * Printful's own (the room's transparent renders in public/room/merch, the hanger cutouts in
 * public/shop-rack, the Commission renders in public/shop-mockups, Printful's mockups through
 * /_next/image); nothing is generated or painted in. This module only:
 *  - cuts a flat-lay mockup out of its plain white background (a flood fill from the edges,
 *    with the fringe un-blended), so the garment's own outline is the card's outline;
 *  - leaves a picture that is already transparent alone;
 *  - marks a picture with a real background (a lifestyle photo) as a `photo`, which the room
 *    shows flat, as a print with a white border, never cut out by guesswork;
 *  - crops the garment to its outline and places it in a square frame, top-aligned and
 *    centred, so every colour of a product (from any source) lines up for the wipe;
 *  - pushes the garment's edge colours out into the transparent ground (push-pull), so mip
 *    levels and the cloth's soft edge never pick up a dark or white fringe;
 *  - measures what the hanger needs: the neckline under a hood, the shoulder width and a
 *    fabric colour for the plain back.
 * The cloth shader reads the outline's thickness from a coarse mip of the alpha, so no extra
 * map is made here.
 */

export interface PreparedGarment {
    /** size² straight-alpha RGBA, rows top to bottom (upload with flipY off; the shader flips v) */
    pixels: Uint8Array;
    size: number;
    /** The garment's outline box in the frame, as fractions (top-left origin) */
    box: { x: number; y: number; w: number; h: number };
    /** Where a hood meets the shoulders, as a fraction of the frame from its top; null without a hood */
    hoodBase: number | null;
    /** The garment's width at its shoulders, as a fraction of the frame */
    shoulder: number;
    /** The plain fabric's colour (sRGB 0…1), measured away from the print */
    fabric: [number, number, number];
    /** A picture with its own background: shown flat, as a print */
    photo: boolean;
}

export type GarmentShape = "hoodie" | "shirt" | "clips" | "accessory";

export interface PrepareOptions {
    /** The frame's side in pixels */
    size: number;
    /** How wide to ask /_next/image for */
    fetchWidth: OptimizedWidth;
    /** Hoods are only looked for on hoodie-style hangers */
    shape: GarmentShape;
}

const BORDER_TRANSPARENT = 0.3;
const BORDER_WHITE = 0.78;
/** Over this share of the picture keyed away, the fill leaked into a white garment */
const LEAK = 0.9;
const PAD = 0.035;

function canvas2d(width: number, height: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width));
    canvas.height = Math.max(1, Math.round(height));
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("2D canvas unavailable");
    return [canvas, ctx];
}

const smoothstep = (a: number, b: number, x: number) => {
    const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
};

interface Keyed {
    /** Straight (not premultiplied) RGBA with the background's alpha at 0 */
    data: Uint8ClampedArray<ArrayBuffer>;
    photo: boolean;
}

/**
 * Cut a flat-lay off its white ground. `strict` raises the bar for "white" (for white
 * garments on white). Returns the share of pixels keyed away.
 */
function keyWhite(data: Uint8ClampedArray, width: number, height: number, strict: boolean): number {
    const count = width * height;
    const minWhite = strict ? 250 : 236;
    const maxChroma = strict ? 6 : 16;
    const isWhite = (i: number) => {
        const r = data[i * 4];
        const g = data[i * 4 + 1];
        const b = data[i * 4 + 2];
        const lo = Math.min(r, g, b);
        return lo >= minWhite && Math.max(r, g, b) - lo <= maxChroma;
    };
    const background = new Uint8Array(count);
    const stack = new Int32Array(count + width * 4);
    let top = 0;
    const seed = (i: number) => {
        if (!background[i] && isWhite(i)) {
            background[i] = 1;
            stack[top++] = i;
        }
    };
    for (let x = 0; x < width; x++) {
        seed(x);
        seed((height - 1) * width + x);
    }
    for (let y = 0; y < height; y++) {
        seed(y * width);
        seed(y * width + width - 1);
    }
    while (top > 0) {
        const i = stack[--top];
        const x = i % width;
        if (x > 0) seed(i - 1);
        if (x < width - 1) seed(i + 1);
        if (i >= width) seed(i - width);
        if (i < count - width) seed(i + width);
    }
    let keyed = 0;
    for (let i = 0; i < count; i++) if (background[i]) keyed++;
    if (keyed / count > LEAK) return keyed / count;

    for (let i = 0; i < count; i++) {
        if (background[i]) {
            data[i * 4 + 3] = 0;
            continue;
        }
        const x = i % width;
        const edge =
            (x > 0 && background[i - 1]) ||
            (x < width - 1 && background[i + 1]) ||
            (i >= width && background[i - width]) ||
            (i < count - width && background[i + width]);
        if (!edge) continue;
        // The fringe: part garment, part white ground. Soften it and take the white back out
        const r = data[i * 4];
        const g = data[i * 4 + 1];
        const b = data[i * 4 + 2];
        const alpha = 1 - 0.85 * smoothstep(200, 250, Math.min(r, g, b));
        data[i * 4 + 3] = Math.round(alpha * 255);
        const unblend = (c: number) => Math.max(0, Math.min(255, (c - (1 - alpha) * 255) / Math.max(alpha, 0.15)));
        data[i * 4] = unblend(r);
        data[i * 4 + 1] = unblend(g);
        data[i * 4 + 2] = unblend(b);
    }
    return keyed / count;
}

function cutOut(source: ImageData): Keyed {
    const { width, height } = source;
    const data = source.data;
    let border = 0;
    let transparent = 0;
    let white = 0;
    const visit = (i: number) => {
        border++;
        const a = data[i * 4 + 3];
        if (a < 24) {
            transparent++;
            return;
        }
        const r = data[i * 4];
        const g = data[i * 4 + 1];
        const b = data[i * 4 + 2];
        const lo = Math.min(r, g, b);
        if (lo >= 232 && Math.max(r, g, b) - lo <= 18) white++;
    };
    for (let x = 0; x < width; x += 2) {
        visit(x);
        visit((height - 1) * width + x);
    }
    for (let y = 0; y < height; y += 2) {
        visit(y * width);
        visit(y * width + width - 1);
    }
    if (transparent / border > BORDER_TRANSPARENT) return { data, photo: false };
    if (white / border < BORDER_WHITE) return { data, photo: true };
    const copy = new Uint8ClampedArray(data);
    if (keyWhite(copy, width, height, false) <= LEAK) return { data: copy, photo: false };
    const strict = new Uint8ClampedArray(data);
    if (keyWhite(strict, width, height, true) <= LEAK) return { data: strict, photo: false };
    return { data, photo: true };
}

interface Outline {
    left: number;
    top: number;
    right: number;
    bottom: number;
    /** Opaque width per row, from top to bottom of the outline */
    rows: Float32Array;
    maxWidth: number;
}

function outline(data: Uint8ClampedArray, width: number, height: number): Outline | null {
    let left = width;
    let right = -1;
    let top = height;
    let bottom = -1;
    const rowWidths = new Float32Array(height);
    for (let y = 0; y < height; y++) {
        let first = -1;
        let last = -1;
        for (let x = 0; x < width; x++) {
            if (data[(y * width + x) * 4 + 3] < 128) continue;
            if (first < 0) first = x;
            last = x;
        }
        if (first < 0) continue;
        rowWidths[y] = last - first + 1;
        if (first < left) left = first;
        if (last > right) right = last;
        if (y < top) top = y;
        bottom = y;
    }
    if (right < 0) return null;
    const rows = rowWidths.slice(top, bottom + 1);
    let maxWidth = 0;
    for (const w of rows) if (w > maxWidth) maxWidth = w;
    return { left, top, right, bottom, rows, maxWidth };
}

/** Fraction of the outline's height (from its top) where a hood meets the shoulders, or null */
function findHoodBase(shape: GarmentShape, o: Outline): number | null {
    if (shape !== "hoodie") return null;
    const n = o.rows.length;
    const at = (t: number) => o.rows[Math.min(n - 1, Math.max(0, Math.round(t * (n - 1))))] / o.maxWidth;
    // A hood is a narrow crown on top
    if (at(0.03) > 0.55) return null;
    for (let i = Math.round(n * 0.08); i < n * 0.6; i++) {
        if (o.rows[i] / o.maxWidth >= 0.55) return i / n;
    }
    return null;
}

/** The fabric's own colour: the median of the hem band, where prints rarely reach */
function fabricColour(data: Uint8ClampedArray, width: number, o: Outline): [number, number, number] {
    const samples: number[] = [];
    const h = o.bottom - o.top;
    const y0 = Math.round(o.top + h * 0.72);
    const y1 = Math.round(o.top + h * 0.94);
    const step = Math.max(1, Math.round((o.right - o.left) / 40));
    for (let y = y0; y <= y1; y += 2) {
        for (let x = o.left; x <= o.right; x += step) {
            const i = (y * width + x) * 4;
            if (data[i + 3] < 250) continue;
            samples.push((data[i] << 16) | (data[i + 1] << 8) | data[i + 2]);
        }
    }
    if (samples.length === 0) return [0.1, 0.1, 0.1];
    const luminance = (c: number) => 0.299 * ((c >> 16) & 255) + 0.587 * ((c >> 8) & 255) + 0.114 * (c & 255);
    samples.sort((a, b) => luminance(a) - luminance(b));
    const c = samples[Math.floor(samples.length / 2)];
    return [((c >> 16) & 255) / 255, ((c >> 8) & 255) / 255, (c & 255) / 255];
}

/**
 * Push-pull: every mostly-transparent pixel takes the colour of the nearest garment around
 * it (alpha is left alone). Built as a premultiplied pyramid down to 1 px, then filled back
 * up level by level, so even the far corners get a sensible colour for the small mips.
 */
export function bleedEdges(data: Uint8ClampedArray | Uint8Array, size: number): void {
    const levels: Float32Array[] = [];
    const sizes: number[] = [];
    let width = size;
    let current = new Float32Array(size * size * 4);
    for (let i = 0; i < size * size; i++) {
        const a = data[i * 4 + 3] / 255;
        current[i * 4] = data[i * 4] * a;
        current[i * 4 + 1] = data[i * 4 + 1] * a;
        current[i * 4 + 2] = data[i * 4 + 2] * a;
        current[i * 4 + 3] = a;
    }
    levels.push(current);
    sizes.push(width);
    while (width > 1) {
        const next = Math.ceil(width / 2);
        const down = new Float32Array(next * next * 4);
        for (let y = 0; y < next; y++) {
            for (let x = 0; x < next; x++) {
                const o = (y * next + x) * 4;
                for (let dy = 0; dy < 2; dy++) {
                    const sy = Math.min(width - 1, y * 2 + dy);
                    for (let dx = 0; dx < 2; dx++) {
                        const sx = Math.min(width - 1, x * 2 + dx);
                        const s = (sy * width + sx) * 4;
                        down[o] += current[s] * 0.25;
                        down[o + 1] += current[s + 1] * 0.25;
                        down[o + 2] += current[s + 2] * 0.25;
                        down[o + 3] += current[s + 3] * 0.25;
                    }
                }
            }
        }
        levels.push(down);
        sizes.push(next);
        current = down;
        width = next;
    }
    // Pull: each level over the filled level below it
    let filled = levels[levels.length - 1];
    if (filled[3] > 1e-6) {
        filled[0] /= filled[3];
        filled[1] /= filled[3];
        filled[2] /= filled[3];
        filled[3] = 1;
    }
    for (let l = levels.length - 2; l >= 0; l--) {
        const level = levels[l];
        const w = sizes[l];
        const cw = sizes[l + 1];
        const out = new Float32Array(w * w * 4);
        for (let y = 0; y < w; y++) {
            for (let x = 0; x < w; x++) {
                const o = (y * w + x) * 4;
                const c = (Math.min(cw - 1, y >> 1) * cw + Math.min(cw - 1, x >> 1)) * 4;
                const keep = 1 - level[o + 3];
                out[o] = level[o] + keep * filled[c];
                out[o + 1] = level[o + 1] + keep * filled[c + 1];
                out[o + 2] = level[o + 2] + keep * filled[c + 2];
                out[o + 3] = 1;
            }
        }
        filled = out;
    }
    for (let i = 0; i < size * size; i++) {
        if (data[i * 4 + 3] >= 128) continue;
        data[i * 4] = Math.round(Math.min(255, filled[i * 4]));
        data[i * 4 + 1] = Math.round(Math.min(255, filled[i * 4 + 1]));
        data[i * 4 + 2] = Math.round(Math.min(255, filled[i * 4 + 2]));
    }
}

/** Load a picture (through the optimizer, so it's same-origin and readable) and prepare it */
export async function prepareGarmentImage(src: string, options: PrepareOptions): Promise<PreparedGarment> {
    const image = await loadImage(optimizedUrl(src, options.fetchWidth, 85));
    const width = image.naturalWidth || image.width;
    const height = image.naturalHeight || image.height;
    const [work, workCtx] = canvas2d(width, height);
    workCtx.drawImage(image, 0, 0);
    const keyed = cutOut(workCtx.getImageData(0, 0, width, height));
    const size = options.size;
    const [frame, frameCtx] = canvas2d(size, size);
    frameCtx.imageSmoothingQuality = "high";

    const finish = (prepared: Omit<PreparedGarment, "pixels" | "size">): PreparedGarment => {
        const data = frameCtx.getImageData(0, 0, size, size).data;
        frame.width = 0;
        work.width = 0;
        bleedEdges(data, size);
        return { ...prepared, pixels: new Uint8Array(data.buffer, data.byteOffset, data.byteLength), size };
    };

    if (keyed.photo) {
        // A print: the whole picture, contained in the frame with a white border
        const border = Math.round(size * 0.04);
        const scale = Math.min((size - border * 2) / width, (size - border * 2) / height);
        const w = Math.round(width * scale);
        const h = Math.round(height * scale);
        const x = Math.round((size - w) / 2);
        const y = Math.round((size - h) / 2);
        frameCtx.fillStyle = "#f6f3ec";
        frameCtx.fillRect(x - border, y - border, w + border * 2, h + border * 2);
        frameCtx.drawImage(image, x, y, w, h);
        return finish({
            box: { x: (x - border) / size, y: (y - border) / size, w: (w + border * 2) / size, h: (h + border * 2) / size },
            hoodBase: null,
            shoulder: (w + border * 2) / size,
            fabric: [0.95, 0.94, 0.91],
            photo: true,
        });
    }

    const o = outline(keyed.data, width, height);
    if (!o) throw new Error(`Nothing to cut out of ${src}`);
    const fabric = fabricColour(keyed.data, width, o);
    workCtx.putImageData(new ImageData(keyed.data, width, height), 0, 0);

    const bw = o.right - o.left + 1;
    const bh = o.bottom - o.top + 1;
    const pad = size * PAD;
    const scale = Math.min((size - pad * 2) / bw, (size - pad * 2) / bh);
    const dw = bw * scale;
    const dh = bh * scale;
    const dx = (size - dw) / 2;
    const dy = pad;
    frameCtx.drawImage(work, o.left, o.top, bw, bh, dx, dy, dw, dh);

    const hood = findHoodBase(options.shape, o);
    const shoulderRow = hood ?? 0.12;
    const shoulderPx = o.rows[Math.min(o.rows.length - 1, Math.round(shoulderRow * (o.rows.length - 1)))] * scale;

    return finish({
        box: { x: dx / size, y: dy / size, w: dw / size, h: dh / size },
        hoodBase: hood === null ? null : (dy + hood * dh) / size,
        shoulder: shoulderPx / size,
        fabric,
        photo: false,
    });
}

/**
 * Prepared close-up pictures, kept for a few colours so flipping back is instant. Keyed by
 * picture, frame size and shape; a failed load is forgotten so it can be tried again.
 */
const preparedCache = new Map<string, Promise<PreparedGarment>>();
const PREPARED_KEEP = 6;

export function preparedGarmentImage(src: string, options: PrepareOptions): Promise<PreparedGarment> {
    const key = `${src}|${options.size}|${options.shape}`;
    const hit = preparedCache.get(key);
    if (hit) {
        preparedCache.delete(key);
        preparedCache.set(key, hit);
        return hit;
    }
    const job = prepareGarmentImage(src, options);
    preparedCache.set(key, job);
    job.catch(() => preparedCache.delete(key));
    while (preparedCache.size > PREPARED_KEEP) {
        const oldest = preparedCache.keys().next().value;
        if (oldest === undefined) break;
        preparedCache.delete(oldest);
    }
    return job;
}

/** A stand-in measurement for a product whose picture hasn't arrived: hangers and tags place from it */
export function estimatedPrepared(item: RoomMerch): Omit<PreparedGarment, "pixels" | "size"> {
    const hex = (item.colours.find((c) => c.cutout) ?? item.colours[0])?.hex ?? "#1a1a1c";
    const value = Number.parseInt(hex.replace("#", "").padEnd(6, "0").slice(0, 6), 16);
    const fabric: [number, number, number] = [((value >> 16) & 255) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255];
    const hood = item.kind === "garment" && item.hanger === "hoodie";
    const wide = item.kind === "garment" && item.category !== "Shorts";
    return {
        box: wide ? { x: 0.035, y: 0.035, w: 0.93, h: 0.93 } : { x: 0.17, y: 0.035, w: 0.66, h: 0.72 },
        hoodBase: hood ? 0.27 : null,
        shoulder: wide ? 0.6 : 0.66,
        fabric,
        photo: false,
    };
}

// ── Which picture shows what ───────────────────────────────────────────────────

/** How the rack hangs (or the wall stands) a product */
export function shapeFor(item: RoomMerch): GarmentShape {
    return item.kind === "garment" ? item.hanger : "accessory";
}

/**
 * The room's own renders add sharper copies to a colour (lib/room/garment-shots: `front2x`,
 * `back2x`, a small `atlas` front); read them where the data has them
 */
interface ColourShots extends RoomColour {
    front2x?: string | null;
    back2x?: string | null;
    atlas?: string | null;
}

function colourOf(item: RoomMerch, color: string | null): ColourShots | undefined {
    return (color ? item.colours.find((c) => c.name === color) : item.colours[0]) as ColourShots | undefined;
}

/** The colour the rail shows a product in: the one its hanger picture is of */
export function railColour(item: RoomMerch): string | null {
    return (item.colours.find((c) => c.cutout) ?? item.colours.find((c) => c.front) ?? item.colours[0])?.name ?? null;
}

/**
 * The picture on the rail (one per product, `cell` px): the rail colour's small render where
 * the data has one and the cell is small, else the hanger cutout, else the first real picture
 */
export function railImage(item: RoomMerch, cell = 256): string | null {
    const colour = colourOf(item, railColour(item));
    if (cell <= 256 && colour?.atlas) return colour.atlas;
    return item.cutout ?? colour?.front ?? colour?.atlas ?? item.image;
}

/**
 * The front of a colour, close up: the variant's own mockup where it has one (a phone model,
 * a pillow size), else the sharpest front of that colour (the room's 2× render, our own
 * renders, the hanger cutout for the colour it shows, Printful's front mockup). Null when no
 * real picture of that side exists: never another colour's.
 */
export function heroFront(item: RoomMerch, color: string | null, variantImage: string | null = null, sharp = true): string | null {
    if (variantImage) return variantImage;
    const colour = colourOf(item, color);
    if (!colour) return item.colours.length === 0 ? item.image : null;
    if (sharp && colour.front2x) return colour.front2x;
    if (colour.front?.startsWith("/")) return colour.front;
    if (colour.cutout && item.cutout) return item.cutout;
    return colour.front;
}

/** The back of a colour, if there is a real picture of it */
export function heroBack(item: RoomMerch, color: string | null, sharp = true): string | null {
    const colour = colourOf(item, color);
    if (!colour) return null;
    return (sharp ? colour.back2x : null) ?? colour.back ?? null;
}
