"use client";
"use no memo";

import { CanvasTexture, LinearMipmapLinearFilter, SRGBColorSpace } from "three";
import type { RoomVideo, VideoCategory } from "@/lib/room/videos";
import type { QualityTier } from "@/lib/room/tier";
import { loadImage } from "./cover-atlas";
import { bodyFamily, displayFamily } from "./insert-canvas";
import { drawThumbnailCover, fitFont, fitText, MONO_FAMILY, wrapText } from "./crt-canvas";
import { optimizedUrl } from "./optimized-url";

/**
 * The DVD tower's printing: one canvas atlas of every case's spine (title in Bebas Neue, the
 * category's colours, a LOAF mark), and a small atlas of front sleeves (the video's YouTube
 * thumbnail through /_next/image, its title and credits) filled only for the cases someone
 * can see the front of: the few fanned on top, the one pulled out and the one under the
 * pointer. Every word printed comes from the video's own data. Callers dispose.
 */

/** A rect in an atlas, in uv units: [u, v, width, height] with v from the bottom */
export type AtlasRect = readonly [number, number, number, number];

/** An Amaray sleeve's spine is 190 × 14 mm */
const SPINE_ASPECT = 190 / 14;
/** And its front 135 × 190 mm */
export const SLEEVE_ASPECT = 135 / 190;

interface SpineStyle {
    background: string;
    ink: string;
    accent: string;
    tag: string;
}

export const SPINE_STYLES: Record<VideoCategory, SpineStyle> = {
    "full-tape": { background: "#efe8d8", ink: "#141714", accent: "#b3261e", tag: "FULL TAPE" },
    "music-video": { background: "#141714", ink: "#faf9f6", accent: "#9EC294", tag: "MUSIC VIDEO" },
    "loaf-tv": { background: "#7c1f19", ink: "#faf9f6", accent: "#f2c14e", tag: "LOAF TV" },
    "loaf-films": { background: "#191919", ink: "#e8c66a", accent: "#e8c66a", tag: "LOAF FILMS" },
    upload: { background: "#141714", ink: "#faf9f6", accent: "#9EC294", tag: "LOAF VISION" },
};

function makeCanvas(width: number, height: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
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
    texture.minFilter = LinearMipmapLinearFilter;
    texture.generateMipmaps = true;
    return texture;
}

// ── Spines ───────────────────────────────────────────────────────────────────

export interface SpineAtlas {
    texture: CanvasTexture;
    rects: Map<string, AtlasRect>;
    dispose(): void;
}

/** The spine's printing, left to right as it reads lying in its slot: mark, title, category */
function drawSpine(ctx: CanvasRenderingContext2D, video: RoomVideo, x: number, y: number, w: number, h: number): void {
    const style = SPINE_STYLES[video.category];
    const display = displayFamily();
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();
    ctx.fillStyle = style.background;
    ctx.fillRect(x, y, w, h);

    // The LOAF mark: an accent block with an L
    const mark = h * 1.15;
    ctx.fillStyle = style.accent;
    ctx.fillRect(x, y, mark, h);
    ctx.fillStyle = style.background;
    ctx.font = `400 ${h * 0.86}px ${display}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("L", x + mark / 2, y + h / 2 + h * 0.06);

    // Category tag on the right
    ctx.font = `700 ${h * 0.36}px ${MONO_FAMILY}`;
    if ("letterSpacing" in ctx) ctx.letterSpacing = `${Math.max(0, Math.round(h * 0.04))}px`;
    const tagWidth = ctx.measureText(style.tag).width + h * 0.7;
    ctx.fillStyle = style.accent;
    ctx.textAlign = "right";
    ctx.fillText(style.tag, x + w - h * 0.35, y + h / 2 + 1);
    if ("letterSpacing" in ctx) ctx.letterSpacing = "0px";
    ctx.globalAlpha = 0.35;
    ctx.fillRect(x + w - tagWidth - h * 0.2, y + h * 0.2, Math.max(1, h * 0.05), h * 0.6);
    ctx.globalAlpha = 1;

    // The title between them
    const left = x + mark + h * 0.45;
    const room = w - mark - tagWidth - h * 0.95;
    ctx.fillStyle = style.ink;
    const title = fitFont(ctx, video.headline.toUpperCase(), room, h * 0.82, display, 400, 0.72);
    ctx.textAlign = "left";
    ctx.fillText(title, left, y + h / 2 + h * 0.07);
    ctx.restore();
}

/**
 * Every video's spine in one atlas, two columns wide: 512 × 38 px cells (Mid and High) or
 * 384 × 28 (Low), shrinking if a long shelf would pass the tier's texture limit
 */
export function buildSpineAtlas(videos: ReadonlyArray<RoomVideo>, tier: QualityTier, maxSize: number): SpineAtlas {
    const columns = 2;
    let cellW = tier === "low" ? 384 : 512;
    let cellH = Math.round(cellW / SPINE_ASPECT);
    const rows = Math.max(1, Math.ceil(videos.length / columns));
    while (rows * cellH > maxSize && cellW > 192) {
        cellW = Math.round(cellW * 0.8);
        cellH = Math.round(cellW / SPINE_ASPECT);
    }
    const width = cellW * columns;
    const height = Math.min(maxSize, Math.ceil((rows * cellH) / 4) * 4);
    const [canvas, ctx] = makeCanvas(width, height);
    const rects = new Map<string, AtlasRect>();
    const inset = 1;
    videos.forEach((video, index) => {
        const x = (index % columns) * cellW;
        const y = Math.floor(index / columns) * cellH;
        if (y + cellH > height) return;
        drawSpine(ctx, video, x, y, cellW, cellH);
        rects.set(video.youtubeId, [(x + inset) / width, 1 - (y + cellH - inset) / height, (cellW - inset * 2) / width, (cellH - inset * 2) / height]);
    });
    const texture = toTexture(canvas);
    return { texture, rects, dispose: () => texture.dispose() };
}

// ── Front sleeves ───────────────────────────────────────────────────────────

/** The best thumbnail through the optimizer: maxres where it's known to exist, else hq */
export function thumbnailUrl(video: RoomVideo, width: 384 | 640 = 640): string {
    return optimizedUrl(video.thumbnailMax ?? video.thumbnail, width, 80);
}

const images = new Map<string, Promise<HTMLImageElement | null>>();

/** A video's thumbnail, loaded once a visit (null if it fails) */
export function loadThumbnail(video: RoomVideo, width: 384 | 640 = 640): Promise<HTMLImageElement | null> {
    const url = thumbnailUrl(video, width);
    let job = images.get(url);
    if (!job) {
        job = loadImage(url).catch(() => null);
        images.set(url, job);
        // A small cache: drop the oldest beyond 48
        if (images.size > 48) images.delete(images.keys().next().value as string);
    }
    return job;
}

const KICKER: Record<VideoCategory, string> = {
    "full-tape": "LOAF RECORDS · FULL TAPE",
    "music-video": "LOAF VISION · MUSIC VIDEO",
    "loaf-tv": "LOAF TV",
    "loaf-films": "LOAF FILMS",
    upload: "LOAF VISION",
};

/** A front sleeve: full-bleed art, the title up top, credits and the LOAF mark below */
export function drawSleeve(ctx: CanvasRenderingContext2D, video: RoomVideo, image: HTMLImageElement | null, x: number, y: number, w: number, h: number): void {
    const style = SPINE_STYLES[video.category];
    const display = displayFamily();
    const body = bodyFamily();
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();
    ctx.fillStyle = style.background;
    ctx.fillRect(x, y, w, h);
    if (image) drawThumbnailCover(ctx, image, x, y, w, h);

    const top = ctx.createLinearGradient(0, y, 0, y + h * 0.42);
    top.addColorStop(0, "rgba(0,0,0,0.78)");
    top.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = top;
    ctx.fillRect(x, y, w, h * 0.42);
    const bottom = ctx.createLinearGradient(0, y + h * 0.66, 0, y + h);
    bottom.addColorStop(0, "rgba(0,0,0,0)");
    bottom.addColorStop(1, "rgba(0,0,0,0.85)");
    ctx.fillStyle = bottom;
    ctx.fillRect(x, y + h * 0.66, w, h * 0.34);

    const pad = w * 0.07;
    // Kicker with the category's accent rule
    ctx.fillStyle = style.accent;
    ctx.fillRect(x + pad, y + pad, w * 0.12, Math.max(2, h * 0.006));
    ctx.font = `700 ${h * 0.026}px ${body}`;
    if ("letterSpacing" in ctx) ctx.letterSpacing = `${Math.round(h * 0.004)}px`;
    ctx.textBaseline = "top";
    ctx.fillText(fitText(ctx, KICKER[video.category], w - pad * 2), x + pad, y + pad + h * 0.016);
    if ("letterSpacing" in ctx) ctx.letterSpacing = "0px";

    // Title
    ctx.fillStyle = "#faf9f6";
    ctx.font = `400 ${h * 0.1}px ${display}`;
    ctx.textBaseline = "alphabetic";
    const lines = wrapText(ctx, video.headline.toUpperCase(), w - pad * 2, 3);
    lines.forEach((line, index) => ctx.fillText(line, x + pad, y + pad + h * 0.135 + index * h * 0.088));

    // Credits and the mark
    const credit = [video.credits, video.filmCredit].filter(Boolean).join(" · ");
    ctx.font = `500 ${h * 0.026}px ${body}`;
    ctx.fillStyle = "rgba(250,249,246,0.8)";
    if (credit) ctx.fillText(fitText(ctx, credit, w - pad * 2), x + pad, y + h - pad - h * 0.05);
    ctx.fillStyle = style.accent;
    ctx.font = `400 ${h * 0.05}px ${display}`;
    ctx.fillText("LOAF", x + pad, y + h - pad);
    ctx.textAlign = "right";
    ctx.font = `700 ${h * 0.022}px ${MONO_FAMILY}`;
    ctx.fillStyle = "rgba(250,249,246,0.6)";
    ctx.fillText(video.year ? String(video.year) : "BK · NY", x + w - pad, y + h - pad);
    ctx.restore();
}

export interface SleeveAtlas {
    texture: CanvasTexture;
    /** Make sure these videos have a sleeve (the first ones win if there are too many); returns their rects */
    sync(wanted: ReadonlyArray<RoomVideo>): Map<string, AtlasRect>;
    rectOf(id: string): AtlasRect | undefined;
    dispose(): void;
}

/**
 * A few sleeves at a time: 8 cells of 256 × 360 px in a 1024 × 720 canvas. A video that needs
 * a cell gets the free one or the one used longest ago; its thumbnail is drawn when it
 * arrives, and `onChange` asks for a frame.
 */
export function createSleeveAtlas(onChange: () => void): SleeveAtlas {
    const columns = 4;
    const rowsCount = 2;
    const cellW = 256;
    const cellH = Math.round(cellW / SLEEVE_ASPECT);
    const width = cellW * columns;
    const height = cellH * rowsCount;
    const [canvas, ctx] = makeCanvas(width, height);
    ctx.fillStyle = "#101112";
    ctx.fillRect(0, 0, width, height);
    const texture = toTexture(canvas);
    const cells: Array<{ id: string | null; used: number }> = Array.from({ length: columns * rowsCount }, () => ({ id: null, used: 0 }));
    const rects = new Map<string, AtlasRect>();
    let clock = 0;
    let disposed = false;
    const inset = 2;

    const rectFor = (index: number): AtlasRect => {
        const x = (index % columns) * cellW;
        const y = Math.floor(index / columns) * cellH;
        return [(x + inset) / width, 1 - (y + cellH - inset) / height, (cellW - inset * 2) / width, (cellH - inset * 2) / height];
    };

    const paint = (index: number, video: RoomVideo, image: HTMLImageElement | null) => {
        const x = (index % columns) * cellW;
        const y = Math.floor(index / columns) * cellH;
        drawSleeve(ctx, video, image, x, y, cellW, cellH);
        texture.needsUpdate = true;
    };

    return {
        texture,
        sync(wanted) {
            clock += 1;
            const ids = new Set(wanted.map((video) => video.youtubeId));
            const list = wanted.slice(0, cells.length);
            for (const video of list) {
                const id = video.youtubeId;
                let index = cells.findIndex((cell) => cell.id === id);
                if (index < 0) {
                    index = cells.findIndex((cell) => cell.id === null);
                    if (index < 0) {
                        // The cell used longest ago that isn't wanted now
                        let oldest = -1;
                        cells.forEach((cell, i) => {
                            if (cell.id && !ids.has(cell.id) && (oldest < 0 || cell.used < cells[oldest].used)) oldest = i;
                        });
                        index = oldest;
                    }
                    if (index < 0) continue;
                    const previous = cells[index].id;
                    if (previous) rects.delete(previous);
                    cells[index].id = id;
                    rects.set(id, rectFor(index));
                    const cellIndex = index;
                    paint(cellIndex, video, null);
                    void loadThumbnail(video).then((image) => {
                        if (disposed || cells[cellIndex].id !== id || !image) return;
                        paint(cellIndex, video, image);
                        onChange();
                    });
                }
                cells[index].used = clock;
            }
            return rects;
        },
        rectOf: (id) => rects.get(id),
        dispose() {
            disposed = true;
            texture.dispose();
        },
    };
}
