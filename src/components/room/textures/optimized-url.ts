"use client";
"use no memo";

/**
 * Art through Next's image optimizer, so WebGL gets same-origin, resized, recompressed bytes.
 * Widths must be one of Next's default imageSizes/deviceSizes and qualities one of
 * next.config `images.qualities`; anything else makes /_next/image answer 400.
 */

/** Next's default imageSizes + deviceSizes */
export const OPTIMIZED_WIDTHS = [16, 32, 48, 64, 96, 128, 256, 384, 640, 750, 828, 1080, 1200, 1920, 2048, 3840] as const;
export type OptimizedWidth = (typeof OPTIMIZED_WIDTHS)[number];

/** next.config.ts images.qualities */
export type OptimizedQuality = 70 | 75 | 80 | 82 | 85 | 90;

export function optimizedUrl(src: string, width: OptimizedWidth, quality: OptimizedQuality = 80): string {
    if (src.startsWith("/_next/") || src.startsWith("data:") || src.startsWith("blob:")) return src;
    return `/_next/image?url=${encodeURIComponent(src)}&w=${width}&q=${quality}`;
}

/** The smallest allowed width that covers `pixels`, or the largest allowed one */
export function widthFor(pixels: number): OptimizedWidth {
    for (const width of OPTIMIZED_WIDTHS) if (width >= pixels) return width;
    return OPTIMIZED_WIDTHS[OPTIMIZED_WIDTHS.length - 1];
}
