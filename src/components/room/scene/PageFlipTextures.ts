"use client";
"use no memo";

import type { Texture } from "three";
import { canvasTexture } from "../textures/book-pages";
import { textureCache } from "../textures/texture-cache";

/**
 * The page textures of one book or magazine, a spread at a time: drawn on demand (a canvas per
 * spread, art fetched through /_next/image), held in the room's texture cache under
 * `<prefix>:<spread>`, and released as soon as the spread leaves the wanted set. Only the open
 * spread and the ones a turn is about to show are kept, so a 28-page book never holds more
 * than three spreads' worth of GPU memory.
 */
export interface SpreadSource {
    /** A stable cache prefix: what's drawn and at what size ("book:1024") */
    prefix: string;
    /** Draw a spread; null when there's nothing to draw for it */
    draw: (spread: number) => Promise<HTMLCanvasElement | null>;
    anisotropy: number;
    /** Adjust a spread's texture once it's made (the magazine's one-page cover maps onto a half) */
    prepare?: (spread: number, texture: Texture) => void;
    /** A spread finished drawing (ask for a frame) */
    onReady: () => void;
}

export class SpreadTextures {
    private readonly ready = new Map<number, Texture>();
    private readonly pending = new Set<number>();
    private wanted = new Set<number>();
    private disposed = false;

    constructor(private readonly source: SpreadSource) {}

    private key(spread: number): string {
        return `${this.source.prefix}:${spread}`;
    }

    /** The spread's texture, if it's drawn */
    get(spread: number): Texture | null {
        const texture = this.ready.get(spread);
        if (!texture) return null;
        // Keep the cache's recency honest; if it evicted the bytes, three re-uploads from the canvas
        textureCache.get(this.key(spread));
        return texture;
    }

    /** Keep exactly these spreads: draw the missing ones, release the rest */
    keep(spreads: Iterable<number>): void {
        if (this.disposed) return;
        const next = new Set(spreads);
        this.wanted = next;
        for (const [spread, texture] of this.ready) {
            if (next.has(spread)) continue;
            this.ready.delete(spread);
            this.free(spread, texture);
        }
        for (const spread of next) {
            if (this.ready.has(spread) || this.pending.has(spread)) continue;
            this.pending.add(spread);
            this.source
                .draw(spread)
                .then((canvas) => {
                    this.pending.delete(spread);
                    if (!canvas || this.disposed || !this.wanted.has(spread)) return;
                    const made = canvasTexture(canvas, this.source.anisotropy);
                    this.source.prepare?.(spread, made);
                    const texture = textureCache.put(this.key(spread), made);
                    this.ready.set(spread, texture);
                    this.source.onReady();
                })
                .catch(() => {
                    this.pending.delete(spread);
                });
        }
    }

    /**
     * Out of the cache and off the GPU. The cache may already have evicted it while it was still
     * on show (three then re-uploaded it, and the cache no longer knows about that copy), so it's
     * disposed here too: disposing twice is harmless, never disposing leaks the upload.
     */
    private free(spread: number, texture: Texture): void {
        textureCache.release(this.key(spread));
        texture.dispose();
    }

    dispose(): void {
        this.disposed = true;
        for (const [spread, texture] of this.ready) this.free(spread, texture);
        this.ready.clear();
        this.wanted.clear();
    }
}
