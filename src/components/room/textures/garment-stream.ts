"use client";
"use no memo";

import { DataArrayTexture, DataTexture, LinearFilter, LinearMipmapLinearFilter, NoColorSpace, RGBAFormat, UnsignedByteType } from "three";
import { GARMENT_ATLAS, GARMENT_FRAME } from "@/lib/room/garment-shots";
import { SHAPE_FIELD } from "@/lib/room/garment-shapes";

/**
 * The rack's pictures on the GPU, all premultiplied by alpha (so filtering and every mip level
 * blend the garment's own edge into nothing, never into a dark or white fringe), stored as the
 * sRGB bytes the files hold (the shader decodes them, after un-premultiplying):
 *  - atlas: every garment's 256 × 284 picture, one texture-array layer each, loaded up front:
 *    what a garment far along the rail (in the bunch) shows;
 *  - sharp: a few 720 × 800 layers (`slots`), streamed in for the garments nearest the middle
 *    of the bay and handed back least-recently-wanted first; the shader crossfades a garment
 *    from its atlas picture to its sharp layer as one lands. The array (about 20 MB on the GPU
 *    with 9 layers) is allocated only when the first sharp picture lands, i.e. once someone
 *    is at the rack, and `releaseSharp` gives it back after they leave; until then the
 *    materials sample a 1 × 1 stand-in through the shared `sharpUniform`;
 *  - shape: every garment's 180 × 200 shape field (R distance to the outline, G volume, B the
 *    blurred outline for its shadow), loaded up front; the CPU keeps a copy for the hit boxes
 *    and the price tags.
 * The close-up's own pictures (720 or 1440 wide) are 2D textures from `loadGarmentPicture`.
 *
 * Every file is one of the room's own renders (public/room/merch); nothing is drawn here.
 */

export interface Picture {
    pixels: Uint8Array;
    width: number;
    height: number;
}

/**
 * Fetch and decode a picture into premultiplied RGBA bytes, rows top to bottom, fitted to
 * `width` × `height` (the renders are already that size; anything else is scaled to it)
 */
export async function loadPicture(url: string, width: number, height: number, signal?: AbortSignal): Promise<Picture> {
    const response = await fetch(url, { signal });
    if (!response.ok) throw new Error(`${url}: ${response.status}`);
    const blob = await response.blob();
    const bitmap = await createImageBitmap(blob, { premultiplyAlpha: "none", colorSpaceConversion: "none" });
    try {
        const canvas = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(width, height) : Object.assign(document.createElement("canvas"), { width, height });
        const ctx = canvas.getContext("2d", { willReadFrequently: true }) as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
        if (!ctx) throw new Error("2D canvas unavailable");
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(bitmap, 0, 0, width, height);
        const data = ctx.getImageData(0, 0, width, height).data;
        const pixels = new Uint8Array(data.length);
        for (let i = 0; i < data.length; i += 4) {
            const a = data[i + 3];
            pixels[i + 3] = a;
            if (a === 255) {
                pixels[i] = data[i];
                pixels[i + 1] = data[i + 1];
                pixels[i + 2] = data[i + 2];
            } else if (a > 0) {
                const k = a / 255;
                pixels[i] = Math.round(data[i] * k);
                pixels[i + 1] = Math.round(data[i + 1] * k);
                pixels[i + 2] = Math.round(data[i + 2] * k);
            }
        }
        if ("width" in canvas) canvas.width = 0;
        return { pixels, width, height };
    } finally {
        bitmap.close();
    }
}

/** The shape fields are plain data (no alpha): decoded as they are */
async function loadShape(url: string, signal?: AbortSignal): Promise<Picture> {
    const response = await fetch(url, { signal });
    if (!response.ok) throw new Error(`${url}: ${response.status}`);
    const bitmap = await createImageBitmap(await response.blob(), { premultiplyAlpha: "none", colorSpaceConversion: "none" });
    try {
        const { width, height } = SHAPE_FIELD;
        const canvas = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(width, height) : Object.assign(document.createElement("canvas"), { width, height });
        const ctx = canvas.getContext("2d", { willReadFrequently: true }) as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
        if (!ctx) throw new Error("2D canvas unavailable");
        ctx.drawImage(bitmap, 0, 0, width, height);
        const data = ctx.getImageData(0, 0, width, height).data;
        return { pixels: new Uint8Array(data.buffer.slice(0)), width, height };
    } finally {
        bitmap.close();
    }
}

function arrayTexture(width: number, height: number, layers: number, anisotropy: number): DataArrayTexture {
    const texture = new DataArrayTexture(new Uint8Array(width * height * 4 * layers), width, height, layers);
    texture.format = RGBAFormat;
    texture.type = UnsignedByteType;
    texture.colorSpace = NoColorSpace;
    texture.generateMipmaps = true;
    texture.minFilter = LinearMipmapLinearFilter;
    texture.magFilter = LinearFilter;
    texture.anisotropy = anisotropy;
    texture.needsUpdate = true;
    return texture;
}

export interface RailEntry {
    id: number;
    /** The colour's 256 picture and 720 picture, and the product's shape field */
    atlas: string | null;
    front: string | null;
    shape: string | null;
}

export interface RailTextures {
    atlas: DataArrayTexture;
    /** The sharp layers, or a 1 × 1 stand-in while none are held: share this uniform, it's swapped in place */
    sharpUniform: { value: DataArrayTexture };
    shape: DataArrayTexture;
    /** Product id → its atlas and shape layer */
    layerOf: Map<number, number>;
    /** Products whose atlas picture (and shape) have landed */
    ready: Set<number>;
    /** The shape field's bytes, once loaded (RGBA, rows top to bottom) */
    shapeOf(id: number): Uint8Array | null;
    /** The sharp layer showing `id` (−1 while it has none), and when it landed (performance.now) */
    sharpSlot(id: number): number;
    sharpAt(id: number): number;
    /**
     * Ask for these products' sharp pictures, nearest first: anything not resident starts
     * loading (one or two at a time) into a slot nobody in the list wants. Changing a product's
     * 720 picture (a new colour) reloads it
     */
    want(ids: ReadonlyArray<number>): void;
    /** Point a product at another colour's pictures (its rail picture follows) */
    setPictures(id: number, front: string | null): void;
    /** Free the sharp layers (the visitor left the rack); `want` brings them back */
    releaseSharp(): void;
    /** Estimated GPU bytes */
    readonly bytes: number;
    dispose(): void;
}

export interface RailTextureOptions {
    slots: number;
    anisotropy: number;
    /** A layer landed (the texture is flagged for upload) */
    onChange: () => void;
}

const ATLAS_CONCURRENCY = 4;
const SHARP_CONCURRENCY = 2;

export function createRailTextures(entries: ReadonlyArray<RailEntry>, options: RailTextureOptions): RailTextures {
    const count = Math.max(1, entries.length);
    // 0: no sharp layers at all (the atlas is all a Low phone shows)
    const slots = Math.max(0, Math.round(options.slots));
    const atlasBytes = GARMENT_ATLAS.width * GARMENT_ATLAS.height * 4;
    const sharpBytes = GARMENT_FRAME.width * GARMENT_FRAME.height * 4;
    const shapeBytes = SHAPE_FIELD.width * SHAPE_FIELD.height * 4;
    const atlas = arrayTexture(GARMENT_ATLAS.width, GARMENT_ATLAS.height, count, options.anisotropy);
    // The sharp layers come into being with the first picture that lands in them
    const standIn = arrayTexture(1, 1, 1, 1);
    standIn.generateMipmaps = false;
    standIn.minFilter = LinearFilter;
    const sharpUniform = { value: standIn };
    let sharp: DataArrayTexture | null = null;
    /** Bumped by releaseSharp, so a picture still on its way lands nowhere */
    let sharpGeneration = 0;
    const sharpArray = (): DataArrayTexture => {
        if (!sharp) {
            sharp = arrayTexture(GARMENT_FRAME.width, GARMENT_FRAME.height, slots, options.anisotropy);
            sharpUniform.value = sharp;
        }
        return sharp;
    };
    const shape = arrayTexture(SHAPE_FIELD.width, SHAPE_FIELD.height, count, 1);
    shape.generateMipmaps = false;
    shape.minFilter = LinearFilter;
    const abort = new AbortController();
    let disposed = false;

    const layerOf = new Map<number, number>();
    entries.forEach((entry, index) => layerOf.set(entry.id, index));
    const ready = new Set<number>();
    const shapes = new Map<number, Uint8Array>();
    const fronts = new Map<number, string | null>(entries.map((entry) => [entry.id, entry.front]));

    // The atlas pictures and shapes, a few at a time
    const queue = [...entries];
    const atlasWorker = async () => {
        while (queue.length > 0 && !disposed) {
            const entry = queue.shift();
            if (!entry) return;
            const layer = layerOf.get(entry.id) ?? 0;
            try {
                const [picture, field] = await Promise.all([
                    entry.atlas ? loadPicture(entry.atlas, GARMENT_ATLAS.width, GARMENT_ATLAS.height, abort.signal) : Promise.resolve(null),
                    entry.shape ? loadShape(entry.shape, abort.signal) : Promise.resolve(null),
                ]);
                if (disposed) return;
                if (picture) {
                    (atlas.image.data as Uint8Array).set(picture.pixels, layer * atlasBytes);
                    atlas.addLayerUpdate(layer);
                    atlas.needsUpdate = true;
                }
                if (field) {
                    (shape.image.data as Uint8Array).set(field.pixels, layer * shapeBytes);
                    shapes.set(entry.id, field.pixels);
                    shape.addLayerUpdate(layer);
                    shape.needsUpdate = true;
                }
                if (picture && field) ready.add(entry.id);
                options.onChange();
            } catch {
                // A missing picture: that garment stays hidden (its hanger and tag stay)
            }
        }
    };
    for (let i = 0; i < Math.min(ATLAS_CONCURRENCY, queue.length); i++) void atlasWorker();

    // Sharp slots: which product (and which picture) each holds, and when it was last wanted
    const slotHolds: Array<{ id: number; url: string } | null> = new Array(slots).fill(null);
    const slotWanted = new Float64Array(slots);
    const landedAt = new Map<number, number>();
    const loading = new Map<number, string>();
    let wanted: number[] = [];

    const slotOf = (id: number): number => {
        const url = fronts.get(id);
        for (let s = 0; s < slots; s++) if (slotHolds[s]?.id === id && slotHolds[s]?.url === url) return s;
        return -1;
    };

    const pump = () => {
        if (disposed || slots === 0) return;
        const now = performance.now();
        for (const id of wanted) {
            const s = slotOf(id);
            if (s >= 0) slotWanted[s] = now;
        }
        for (const id of wanted) {
            if (loading.size >= SHARP_CONCURRENCY) break;
            const url = fronts.get(id);
            if (!url || slotOf(id) >= 0 || loading.has(id)) continue;
            loading.set(id, url);
            const generation = sharpGeneration;
            void loadPicture(url, GARMENT_FRAME.width, GARMENT_FRAME.height, abort.signal)
                .then((picture) => {
                    if (disposed || generation !== sharpGeneration) return;
                    loading.delete(id);
                    if (fronts.get(id) !== url) return pump();
                    // The slot nobody wants (or wanted longest ago), never one a wanted garment shows
                    const keep = new Set(wanted.map((w) => slotOf(w)).filter((s) => s >= 0));
                    let slot = -1;
                    let oldest = Infinity;
                    for (let s = 0; s < slots; s++) {
                        if (keep.has(s)) continue;
                        const age = slotHolds[s] === null ? -1 : slotWanted[s];
                        if (age < oldest) {
                            oldest = age;
                            slot = s;
                        }
                    }
                    if (slot < 0) return pump();
                    const previous = slotHolds[slot];
                    if (previous) landedAt.delete(previous.id);
                    const layers = sharpArray();
                    (layers.image.data as Uint8Array).set(picture.pixels, slot * sharpBytes);
                    layers.addLayerUpdate(slot);
                    layers.needsUpdate = true;
                    slotHolds[slot] = { id, url };
                    slotWanted[slot] = performance.now();
                    landedAt.set(id, performance.now());
                    options.onChange();
                    pump();
                })
                .catch(() => {
                    if (generation === sharpGeneration) loading.delete(id);
                });
        }
    };

    return {
        atlas,
        sharpUniform,
        shape,
        layerOf,
        ready,
        shapeOf: (id) => shapes.get(id) ?? null,
        sharpSlot: slotOf,
        sharpAt: (id) => (slotOf(id) >= 0 ? (landedAt.get(id) ?? 0) : -1),
        want(ids) {
            const same = ids.length === wanted.length && ids.every((id, i) => id === wanted[i]);
            if (same && loading.size === 0 && ids.every((id) => slotOf(id) >= 0 || !fronts.get(id))) return;
            wanted = [...ids];
            pump();
        },
        setPictures(id, front) {
            if (fronts.get(id) === front) return;
            fronts.set(id, front);
            pump();
        },
        releaseSharp() {
            sharpGeneration++;
            loading.clear();
            wanted = [];
            slotHolds.fill(null);
            slotWanted.fill(0);
            landedAt.clear();
            if (!sharp) return;
            sharpUniform.value = standIn;
            sharp.dispose();
            sharp = null;
        },
        get bytes() {
            return Math.round((atlasBytes * count + (sharp ? sharpBytes * slots : 0)) * (4 / 3) + shapeBytes * count);
        },
        dispose() {
            disposed = true;
            abort.abort();
            atlas.dispose();
            sharp?.dispose();
            standIn.dispose();
            shape.dispose();
        },
    };
}

/** A decoded picture as a 2D texture (premultiplied sRGB bytes, rows top to bottom, mipmapped) */
export function pictureTexture(picture: Picture, anisotropy: number): DataTexture {
    const texture = new DataTexture(picture.pixels, picture.width, picture.height, RGBAFormat, UnsignedByteType);
    texture.colorSpace = NoColorSpace;
    texture.generateMipmaps = true;
    texture.minFilter = LinearMipmapLinearFilter;
    texture.magFilter = LinearFilter;
    texture.anisotropy = anisotropy;
    texture.flipY = false;
    texture.needsUpdate = true;
    return texture;
}

/** A shape field's bytes as a 2D texture for the close-up */
export function shapeTexture(pixels: Uint8Array): DataTexture {
    const texture = new DataTexture(pixels, SHAPE_FIELD.width, SHAPE_FIELD.height, RGBAFormat, UnsignedByteType);
    texture.colorSpace = NoColorSpace;
    texture.generateMipmaps = false;
    texture.minFilter = LinearFilter;
    texture.magFilter = LinearFilter;
    texture.flipY = false;
    texture.needsUpdate = true;
    return texture;
}

/**
 * Close-up pictures, decoded once and kept for a few colours so flipping back is instant; a
 * failed load is forgotten so it can be tried again
 */
const pictureCache = new Map<string, Promise<Picture>>();
const PICTURE_KEEP = 6;

export function loadGarmentPicture(url: string, width: number, height: number): Promise<Picture> {
    const key = `${url}|${width}`;
    const hit = pictureCache.get(key);
    if (hit) {
        pictureCache.delete(key);
        pictureCache.set(key, hit);
        return hit;
    }
    const job = loadPicture(url, width, height);
    pictureCache.set(key, job);
    job.catch(() => pictureCache.delete(key));
    while (pictureCache.size > PICTURE_KEEP) {
        const oldest = pictureCache.keys().next().value;
        if (oldest === undefined) break;
        pictureCache.delete(oldest);
    }
    return job;
}

/** Sample a shape field's channel (0 R, 1 G, 2 B) at a frame uv (v = 1 at the top), bilinear */
export function sampleShape(pixels: Uint8Array, u: number, v: number, channel: 0 | 1 | 2): number {
    const { width, height } = SHAPE_FIELD;
    const x = Math.min(width - 1, Math.max(0, u * width - 0.5));
    const y = Math.min(height - 1, Math.max(0, (1 - v) * height - 0.5));
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const x1 = Math.min(width - 1, x0 + 1);
    const y1 = Math.min(height - 1, y0 + 1);
    const fx = x - x0;
    const fy = y - y0;
    const at = (xx: number, yy: number) => pixels[(yy * width + xx) * 4 + channel] / 255;
    return (at(x0, y0) * (1 - fx) + at(x1, y0) * fx) * (1 - fy) + (at(x0, y1) * (1 - fx) + at(x1, y1) * fx) * fy;
}
