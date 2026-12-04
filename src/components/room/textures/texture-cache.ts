"use client";
"use no memo";

import type { Texture } from "three";

/**
 * Textures the room created, kept under a byte budget (lib/room/tier textureBudgetBytes) and
 * disposed least-recently-used first. Inspect textures are released when the inspect view
 * closes. WORLD builder owns this file; others use it through `textureCache`.
 *
 * Eviction only frees what nobody is drawing with: pinned entries (the shell's walls and
 * posters, the cover atlas) are never evicted, and the entry just added or read is never the
 * first to go. Disposing frees GPU memory only; a texture still referenced by a material is
 * re-uploaded by three the next time it renders, so a wrong guess costs an upload, not a crash.
 */
export interface TextureCache {
    /** The cached texture, marking it recently used */
    get(key: string): Texture | undefined;
    has(key: string): boolean;
    /** Load once; concurrent callers share the promise */
    load(key: string, create: () => Promise<Texture>, options?: { pinned?: boolean }): Promise<Texture>;
    /** Adopt a texture made synchronously (canvas textures), replacing and disposing any old one */
    put(key: string, texture: Texture, options?: { pinned?: boolean }): Texture;
    /** Pinned entries are never evicted for the budget */
    pin(key: string, pinned: boolean): void;
    /** Re-measure an entry after its image changed size (a canvas redrawn larger) */
    touch(key: string): void;
    /** Dispose and forget one texture */
    release(key: string): void;
    /** Dispose everything (the room unmounting) */
    clear(): void;
    setBudget(bytes: number): void;
    /** Estimated GPU bytes held */
    readonly bytes: number;
    readonly budget: number;
}

interface ImageLike {
    width?: number;
    height?: number;
    naturalWidth?: number;
    naturalHeight?: number;
    videoWidth?: number;
    videoHeight?: number;
}

/** Estimated GPU bytes for a texture: RGBA8 plus a third for mipmaps; compressed data as stored */
export function textureBytes(texture: Texture): number {
    const mipmaps = (texture as Texture & { mipmaps?: Array<{ data?: ArrayBufferView }> }).mipmaps;
    if (texture.isRenderTargetTexture) return 0;
    if (mipmaps?.length && mipmaps[0]?.data) {
        return mipmaps.reduce((sum, level) => sum + (level.data?.byteLength ?? 0), 0);
    }
    const image = texture.image as ImageLike | null | undefined;
    const width = image?.videoWidth || image?.naturalWidth || image?.width || 0;
    const height = image?.videoHeight || image?.naturalHeight || image?.height || 0;
    return Math.round(width * height * 4 * (texture.generateMipmaps ? 4 / 3 : 1));
}

interface Entry {
    texture: Texture;
    bytes: number;
    pinned: boolean;
}

export function createTextureCache(budgetBytes: number): TextureCache {
    // A Map iterates in insertion order: re-inserting on use keeps the oldest first
    const entries = new Map<string, Entry>();
    const pending = new Map<string, Promise<Texture>>();
    let budget = budgetBytes;
    let total = 0;
    // Bumped by clear() so a load that lands after the room unmounted isn't kept
    let generation = 0;

    function touchEntry(key: string, entry: Entry): void {
        entries.delete(key);
        entries.set(key, entry);
    }

    function forget(key: string): void {
        const entry = entries.get(key);
        if (!entry) return;
        entries.delete(key);
        total -= entry.bytes;
        entry.texture.dispose();
    }

    function evict(keep: string | null): void {
        if (total <= budget) return;
        for (const [key, entry] of entries) {
            if (total <= budget) break;
            if (entry.pinned || key === keep) continue;
            forget(key);
        }
    }

    function insert(key: string, texture: Texture, pinned: boolean): Texture {
        const old = entries.get(key);
        if (old && old.texture !== texture) forget(key);
        else if (old) {
            entries.delete(key);
            total -= old.bytes;
        }
        const entry: Entry = { texture, bytes: textureBytes(texture), pinned };
        entries.set(key, entry);
        total += entry.bytes;
        evict(key);
        return texture;
    }

    return {
        get(key) {
            const entry = entries.get(key);
            if (!entry) return undefined;
            touchEntry(key, entry);
            return entry.texture;
        },
        has: (key) => entries.has(key),
        load(key, create, options = {}) {
            const hit = entries.get(key);
            if (hit) {
                touchEntry(key, hit);
                if (options.pinned) hit.pinned = true;
                return Promise.resolve(hit.texture);
            }
            const inFlight = pending.get(key);
            if (inFlight) return inFlight;
            const startedIn = generation;
            const promise = create().then(
                (texture) => {
                    if (pending.get(key) === promise) pending.delete(key);
                    if (startedIn !== generation) {
                        texture.dispose();
                        return texture;
                    }
                    return insert(key, texture, options.pinned ?? false);
                },
                (error: unknown) => {
                    if (pending.get(key) === promise) pending.delete(key);
                    throw error;
                }
            );
            pending.set(key, promise);
            return promise;
        },
        put: (key, texture, options = {}) => insert(key, texture, options.pinned ?? false),
        pin(key, pinned) {
            const entry = entries.get(key);
            if (!entry) return;
            entry.pinned = pinned;
            if (!pinned) evict(null);
        },
        touch(key) {
            const entry = entries.get(key);
            if (!entry) return;
            total -= entry.bytes;
            entry.bytes = textureBytes(entry.texture);
            total += entry.bytes;
            touchEntry(key, entry);
            evict(key);
        },
        release: forget,
        clear() {
            generation++;
            entries.forEach((entry) => entry.texture.dispose());
            entries.clear();
            pending.clear();
            total = 0;
        },
        setBudget(bytes) {
            budget = Math.max(0, bytes);
            evict(null);
        },
        get bytes() {
            return total;
        },
        get budget() {
            return budget;
        },
    };
}

/** The room's shared cache. RoomExperience sets its budget from the tier and clears it on unmount */
export const textureCache = createTextureCache(96 * 1024 * 1024);
