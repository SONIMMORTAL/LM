"use client";
"use no memo";

import { STATIC_IMAGE_WIDTHS, staticImagePath } from "./static-images";

/**
 * Where the room fetches a picture at a given width. It never goes through Vercel's image
 * optimizer: on the free plan its monthly allowance runs out and it answers 402, which left
 * covers and thumbnails blank. Instead:
 * - local art uses the pre-sized copy from scripts/room/static-images.mts (the smallest one at
 *   least `width` wide), or the original when no copy is wide enough;
 * - merch renders under /room/merch are already cut to the sizes asked for;
 * - YouTube thumbnails come straight from YouTube, which allows cross-origin use (loadImage
 *   asks for it), so they can still become textures.
 * The width and quality types stay as they were so callers don't change.
 */

/** Next's default imageSizes + deviceSizes */
export const OPTIMIZED_WIDTHS = [16, 32, 48, 64, 96, 128, 256, 384, 640, 750, 828, 1080, 1200, 1920, 2048, 3840] as const;
export type OptimizedWidth = (typeof OPTIMIZED_WIDTHS)[number];

/** next.config.ts images.qualities */
export type OptimizedQuality = 70 | 75 | 80 | 82 | 85 | 90;

export function optimizedUrl(src: string, width: OptimizedWidth, quality: OptimizedQuality = 80): string {
    void quality;
    if (!src.startsWith("/") || src.startsWith("/_next/") || src.startsWith("/room/merch/")) return src;
    const widths = STATIC_IMAGE_WIDTHS[src];
    const fit = widths?.find((available) => available >= width);
    return fit ? staticImagePath(src, fit) : src;
}

/** The smallest allowed width that covers `pixels`, or the largest allowed one */
export function widthFor(pixels: number): OptimizedWidth {
    for (const width of OPTIMIZED_WIDTHS) if (width >= pixels) return width;
    return OPTIMIZED_WIDTHS[OPTIMIZED_WIDTHS.length - 1];
}
