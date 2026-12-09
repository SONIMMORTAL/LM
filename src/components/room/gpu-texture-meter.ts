/**
 * ?debug=room only: counts the bytes of every texture allocated on the room's WebGL2 context,
 * at the GL calls themselves (texStorage, texImage, compressed uploads, generateMipmap,
 * deleteTexture), so canvas textures, texture arrays, render targets and video frames count
 * as well as the textureCache's own entries. The debug overlay shows the total against the
 * tier's texture budget. Nothing is wrapped unless the overlay is on. A context loss starts the
 * count over.
 */

export interface TextureMeter {
    /** Bytes currently allocated (every mip level and cube face) */
    readonly bytes: number;
    /** How many textures hold memory */
    readonly count: number;
    /** The biggest allocations, largest first: "w×h(×layers) MB" */
    top(n: number): string[];
    /** Bytes held by one GL texture (to name what top() lists) */
    bytesOf(texture: WebGLTexture): number;
    detach(): void;
}

/** Bytes per texel for the sized formats three allocates; unsized ones count as RGBA8 */
const BYTES_PER_TEXEL: Record<number, number> = {
    0x8229: 1, // R8
    0x822b: 2, // RG8
    0x8051: 4, // RGB8 (padded on the GPU)
    0x8058: 4, // RGBA8
    0x8c41: 4, // SRGB8
    0x8c43: 4, // SRGB8_ALPHA8
    0x822d: 2, // R16F
    0x822f: 4, // RG16F
    0x881b: 8, // RGB16F
    0x881a: 8, // RGBA16F
    0x822e: 4, // R32F
    0x8814: 16, // RGBA32F
    0x8815: 16, // RGB32F
    0x81a5: 2, // DEPTH_COMPONENT16
    0x81a6: 4, // DEPTH_COMPONENT24
    0x8cac: 4, // DEPTH_COMPONENT32F
    0x88f0: 4, // DEPTH24_STENCIL8
    0x1909: 1, // LUMINANCE
    0x190a: 2, // LUMINANCE_ALPHA
    0x1906: 1, // ALPHA
};

/**
 * Block-compressed formats (the baked room's KTX2 transcode targets): bytes per 4×4 block.
 * three 0.185 allocates them with texStorage2D(target, levels, <enum>, w, h); counted as
 * RGBA8 they would read 4-8× too high.
 */
const BLOCK_BYTES: Record<number, number> = {
    0x93b0: 16, // ASTC 4x4 RGBA
    0x93d0: 16, // ASTC 4x4 SRGB8_ALPHA8
    0x8e8c: 16, // BPTC (BC7) RGBA
    0x8e8d: 16, // BPTC (BC7) SRGB_ALPHA
    0x9278: 16, // ETC2 RGBA8 EAC
    0x9279: 16, // ETC2 SRGB8_ALPHA8 EAC
    0x83f2: 16, // DXT3
    0x83f3: 16, // DXT5
    0x8c4e: 16, // DXT3 sRGB
    0x8c4f: 16, // DXT5 sRGB
    0x8d64: 8, // ETC1
    0x9274: 8, // ETC2 RGB8
    0x9275: 8, // ETC2 SRGB8
    0x9276: 8, // ETC2 RGB8 punch-through alpha
    0x9277: 8, // ETC2 SRGB8 punch-through alpha
    0x83f0: 8, // DXT1 RGB
    0x83f1: 8, // DXT1 RGBA
    0x8c4c: 8, // DXT1 sRGB
    0x8c4d: 8, // DXT1 sRGB alpha
    0x9270: 8, // EAC R11
    0x9271: 8, // EAC signed R11
    0x9272: 16, // EAC RG11
    0x9273: 16, // EAC signed RG11
};

/** PVRTC (old iOS GPUs; KTX2Loader's last block choice): 4 or 2 bits a pixel, never under 8×8 (4bpp) or 16×8 (2bpp) */
const PVRTC_BITS: Record<number, 4 | 2> = {
    0x8c00: 4, // RGB 4bpp
    0x8c01: 2, // RGB 2bpp
    0x8c02: 4, // RGBA 4bpp
    0x8c03: 2, // RGBA 2bpp
};

/** Bytes of one level (one face, one layer): block-rounded for compressed formats */
export function levelBytes(format: number, width: number, height: number): number {
    const pvrtc = PVRTC_BITS[format];
    if (pvrtc === 4) return (Math.max(width, 8) * Math.max(height, 8) * 4) / 8;
    if (pvrtc === 2) return (Math.max(width, 16) * Math.max(height, 8) * 2) / 8;
    const block = BLOCK_BYTES[format];
    if (block) return Math.ceil(width / 4) * Math.ceil(height / 4) * block;
    return width * height * (BYTES_PER_TEXEL[format] ?? 4);
}

const TEXTURE_2D = 0x0de1;
const TEXTURE_CUBE_MAP = 0x8513;
const TEXTURE_3D = 0x806f;
const TEXTURE0 = 0x84c0;

interface Allocation {
    /** "face:level" → bytes */
    levels: Map<string, number>;
    total: number;
    /** Its size, for top() */
    size: string;
}

type Source = { width?: number; height?: number; videoWidth?: number; videoHeight?: number; naturalWidth?: number; naturalHeight?: number; displayWidth?: number; displayHeight?: number };

function sourceSize(source: unknown): [number, number] {
    const s = (source ?? {}) as Source;
    return [s.videoWidth || s.naturalWidth || s.displayWidth || s.width || 0, s.videoHeight || s.naturalHeight || s.displayHeight || s.height || 0];
}

export function attachTextureMeter(gl: WebGL2RenderingContext): TextureMeter {
    const sizes = new Map<WebGLTexture, Allocation>();
    let unit = 0;
    const bound = new Map<string, WebGLTexture | null>();
    let total = 0;

    const current = (target: number): WebGLTexture | null => {
        const base = target >= 0x8515 && target <= 0x851a ? TEXTURE_CUBE_MAP : target;
        return bound.get(`${unit}:${base}`) ?? null;
    };
    const record = (texture: WebGLTexture | null, key: string, bytes: number, size?: string) => {
        if (!texture) return;
        let entry = sizes.get(texture);
        if (!entry) {
            entry = { levels: new Map(), total: 0, size: "" };
            sizes.set(texture, entry);
        }
        if (size) entry.size = size;
        const before = entry.levels.get(key) ?? 0;
        entry.levels.set(key, bytes);
        entry.total += bytes - before;
        total += bytes - before;
    };
    const clearTexture = (texture: WebGLTexture | null) => {
        if (!texture) return;
        const entry = sizes.get(texture);
        if (!entry) return;
        total -= entry.total;
        sizes.delete(texture);
    };
    const bpp = (format: number) => BYTES_PER_TEXEL[format] ?? 4;
    const clearAll = () => {
        sizes.clear();
        bound.clear();
        unit = 0;
        total = 0;
    };
    // A lost context's textures are gone with it (three uploads them again as new ones on
    // restore, and never deletes the old): start the count over, or each loss would add up
    const canvas = gl.canvas as HTMLCanvasElement | OffscreenCanvas;
    canvas.addEventListener("webglcontextlost", clearAll);

    const originals = {
        activeTexture: gl.activeTexture,
        bindTexture: gl.bindTexture,
        deleteTexture: gl.deleteTexture,
        texStorage2D: gl.texStorage2D,
        texStorage3D: gl.texStorage3D,
        texImage2D: gl.texImage2D,
        texImage3D: gl.texImage3D,
        compressedTexImage2D: gl.compressedTexImage2D,
        generateMipmap: gl.generateMipmap,
    };

    // Each wrapper forwards every argument as given (the overloads differ only in what follows)
    const patch = gl as unknown as Record<keyof typeof originals, (...args: unknown[]) => unknown>;
    const call = (name: keyof typeof originals, args: unknown[]) => (originals[name] as (...a: unknown[]) => unknown).apply(gl, args);

    patch.activeTexture = (...args) => {
        unit = (args[0] as number) - TEXTURE0;
        return call("activeTexture", args);
    };
    patch.bindTexture = (...args) => {
        bound.set(`${unit}:${args[0] as number}`, (args[1] as WebGLTexture | null) ?? null);
        return call("bindTexture", args);
    };
    patch.deleteTexture = (...args) => {
        clearTexture(args[0] as WebGLTexture | null);
        return call("deleteTexture", args);
    };
    patch.texStorage2D = (...args) => {
        const [target, levels, format, width, height] = args as number[];
        const texture = current(target);
        clearTexture(texture);
        const faces = target === TEXTURE_CUBE_MAP ? 6 : 1;
        let bytes = 0;
        for (let l = 0; l < levels; l++) bytes += levelBytes(format, Math.max(1, width >> l), Math.max(1, height >> l)) * faces;
        record(texture, "storage", bytes, `${width}×${height}${faces > 1 ? " cube" : ""}`);
        return call("texStorage2D", args);
    };
    patch.texStorage3D = (...args) => {
        const [target, levels, format, width, height, depth] = args as number[];
        const texture = current(target);
        clearTexture(texture);
        let bytes = 0;
        for (let l = 0; l < levels; l++) {
            const d = target === TEXTURE_3D ? Math.max(1, depth >> l) : depth;
            bytes += levelBytes(format, Math.max(1, width >> l), Math.max(1, height >> l)) * d;
        }
        record(texture, "storage", bytes, `${width}×${height}×${depth}`);
        return call("texStorage3D", args);
    };
    patch.texImage2D = (...args) => {
        const target = args[0] as number;
        const level = args[1] as number;
        const format = args[2] as number;
        // (target, level, internalformat, width, height, border, format, type, …) or (…, format, type, source)
        const [width, height] = typeof args[3] === "number" && typeof args[4] === "number" && args.length >= 8 ? [args[3] as number, args[4] as number] : sourceSize(args[5]);
        record(current(target), `${target}:${level}`, width * height * bpp(format), level === 0 ? `${width}×${height}` : undefined);
        return call("texImage2D", args);
    };
    patch.texImage3D = (...args) => {
        const [target, level, format, width, height, depth] = args as number[];
        record(current(target), `${target}:${level}`, width * height * depth * bpp(format), level === 0 ? `${width}×${height}×${depth}` : undefined);
        return call("texImage3D", args);
    };
    patch.compressedTexImage2D = (...args) => {
        const target = args[0] as number;
        const level = args[1] as number;
        const data = args[6] as ArrayBufferView | undefined;
        record(current(target), `${target}:${level}`, data?.byteLength ?? 0);
        return call("compressedTexImage2D", args);
    };
    patch.generateMipmap = (...args) => {
        const target = args[0] as number;
        const texture = current(target);
        const entry = texture ? sizes.get(texture) : undefined;
        // Storage already holds its levels; a texImage level 0 grows by a third
        if (entry && !entry.levels.has("storage")) {
            const faces = target === TEXTURE_CUBE_MAP ? [0x8515, 0x8516, 0x8517, 0x8518, 0x8519, 0x851a] : [target === TEXTURE_2D ? TEXTURE_2D : target];
            for (const face of faces) {
                const base = entry.levels.get(`${face}:0`);
                if (base) record(texture, `${face}:mips`, Math.round(base / 3));
            }
        }
        return call("generateMipmap", args);
    };

    return {
        get bytes() {
            return total;
        },
        get count() {
            return sizes.size;
        },
        bytesOf(texture) {
            return sizes.get(texture)?.total ?? 0;
        },
        top(n) {
            return [...sizes.values()]
                .sort((a, b) => b.total - a.total)
                .slice(0, n)
                .map((entry) => `${entry.size} ${(entry.total / 1048576).toFixed(1)} MB`);
        },
        detach() {
            Object.assign(gl, originals);
            canvas.removeEventListener("webglcontextlost", clearAll);
            clearAll();
        },
    };
}
