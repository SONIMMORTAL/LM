"use client";
"use no memo";

import { CanvasTexture, DefaultLoadingManager, LinearMipmapLinearFilter, SRGBColorSpace } from "three";
import type { CrateItem, CrateKind } from "@/lib/room/catalog";
import { drawContain, drawFallbackFront, drawJCardFront, averageColor, PRINT } from "./insert-canvas";
import { optimizedUrl, type OptimizedWidth } from "./optimized-url";

/** A cover's place in the atlas, in uv units: [u, v, width, height] with v from the bottom */
export type AtlasRect = readonly [number, number, number, number];

export interface CoverAtlas {
    texture: CanvasTexture;
    rects: Map<string, AtlasRect>;
    dispose(): void;
}

/** The front's width over its height: a jewel case's booklet is square, the book is 2:3, a J-card tall */
export function faceAspect(kind: CrateKind): number {
    if (kind === "book") return PRINT.bookCover.width / PRINT.bookCover.height;
    if (kind === "tape") return PRINT.jCard.front / PRINT.jCard.height;
    return PRINT.booklet.width / PRINT.booklet.height;
}

/** Load an image from the site (same origin, so canvases stay readable) */
export function loadImage(src: string): Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
        const image = new Image();
        image.decoding = "async";
        // Pictures from other sites (YouTube thumbnails) must be fetched with CORS, or the
        // canvas they're drawn into can't become a texture
        if (/^https?:\/\//.test(src)) image.crossOrigin = "anonymous";
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error(`Could not load ${src}`));
        image.src = src;
    });
}

/** The smallest optimizer width at least `pixels` wide */
export function optimizerWidth(pixels: number): OptimizedWidth {
    const widths: OptimizedWidth[] = [256, 384, 640, 1080, 1920];
    return widths.find((width) => width >= pixels) ?? 1920;
}

const nextPow2 = (value: number) => 2 ** Math.ceil(Math.log2(Math.max(1, value)));

/** Pixels kept clear inside each cell's edge so mip levels don't bleed the neighbour in */
const INSET = 2;

/**
 * Every crate front at `cell` px (through /_next/image) packed into one square canvas: 1024²
 * for 10 items at 256. Each front is drawn at its kind's shape (square booklet, 2:3 book, tall
 * J-card with its title band), art letterboxed rather than stretched (Lord Knows is 896×1024).
 * Loads count on three's DefaultLoadingManager, so drei's useProgress sees them, and
 * `onProgress` gets the fraction after each cover.
 */
export async function buildCoverAtlas(
    items: ReadonlyArray<CrateItem>,
    cell: number,
    onProgress?: (fraction: number) => void
): Promise<CoverAtlas> {
    const cols = Math.max(1, Math.ceil(Math.sqrt(items.length)));
    const size = nextPow2(cols * cell);
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("2D canvas unavailable");
    ctx.fillStyle = "#0c0c0d";
    ctx.fillRect(0, 0, size, size);

    const rects = new Map<string, AtlasRect>();
    const manager = DefaultLoadingManager;
    let done = 0;

    await Promise.all(
        items.map(async (item, index) => {
            const url = optimizedUrl(item.cover, optimizerWidth(cell));
            manager.itemStart(url);
            const image = await loadImage(url).catch(() => null);
            if (!image) manager.itemError(url);

            const x0 = (index % cols) * cell;
            const y0 = Math.floor(index / cols) * cell;
            const aspect = faceAspect(item.kind);
            const w = aspect >= 1 ? cell : Math.round(cell * aspect);
            const h = aspect >= 1 ? Math.round(cell / aspect) : cell;
            if (item.kind === "tape") {
                drawJCardFront(ctx, item, image, x0, y0, w, h);
            } else if (image) {
                ctx.fillStyle = averageColor(image);
                ctx.fillRect(x0, y0, w, h);
                drawContain(ctx, image, x0, y0, w, h);
            } else {
                drawFallbackFront(ctx, item, x0, y0, w, h);
            }
            rects.set(item.slug, [
                (x0 + INSET) / size,
                1 - (y0 + h - INSET) / size,
                (w - INSET * 2) / size,
                (h - INSET * 2) / size,
            ]);
            manager.itemEnd(url);
            done += 1;
            onProgress?.(done / Math.max(items.length, 1));
        })
    );

    const texture = new CanvasTexture(canvas);
    texture.colorSpace = SRGBColorSpace;
    texture.minFilter = LinearMipmapLinearFilter;
    texture.generateMipmaps = true;
    return { texture, rects, dispose: () => texture.dispose() };
}
