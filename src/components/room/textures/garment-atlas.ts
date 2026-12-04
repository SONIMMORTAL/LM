"use client";
"use no memo";

import {
    DataArrayTexture,
    DataTexture,
    LinearFilter,
    LinearMipmapLinearFilter,
    RGBAFormat,
    SRGBColorSpace,
    UnsignedByteType,
} from "three";
import type { RoomMerch } from "@/lib/room/rack";
import type { QualityTier } from "@/lib/room/tier";
import { prepareGarmentImage, railImage, shapeFor, type PreparedGarment } from "./garment-images";
import { widthFor } from "./optimized-url";

/**
 * Every product on the rail (or the wall) as one layer of a texture array: one texture, one
 * draw call, no atlas bleeding, and each layer keeps its own mips (the cloth reads a coarse
 * mip's alpha for its puff). Layers start empty (fully transparent, so nothing draws) and
 * fill in as each picture loads, uploading only that layer.
 *
 * Cells: 256 px on Low and on phones, 384 on Mid, 512 on High. The picked product gets its
 * own full-size pictures (GarmentHero); these are only for the row.
 */

export type MeasuredGarment = Omit<PreparedGarment, "pixels" | "size">;

export interface GarmentStock {
    texture: DataArrayTexture;
    cell: number;
    /** log2(cell / 32): the mip whose alpha is about 32 px across */
    thickLod: number;
    /** Product id → layer */
    layerOf: Map<number, number>;
    /** Product id → what its picture measured, once loaded */
    measured: Map<number, MeasuredGarment>;
    /** Product id → the colour its layer shows */
    shows: Map<number, string | null>;
    /** One product's layer as its own small texture (the hero's first frame); the caller disposes it */
    layerTexture(id: number): DataTexture | null;
    dispose(): void;
}

export function stockCell(tier: QualityTier, isPhone: boolean): number {
    if (tier === "low" || isPhone) return 256;
    return tier === "mid" ? 384 : 512;
}

const CONCURRENCY = 4;

/**
 * Start loading `items` into a new texture array. `onLayer` runs as each layer lands (the
 * texture is already flagged for upload); `isCancelled` stops the work after a teardown.
 */
export function loadGarmentStock(
    items: ReadonlyArray<RoomMerch>,
    cell: number,
    options: { anisotropy: number; onLayer: (id: number) => void; isCancelled: () => boolean; colourOf: (item: RoomMerch) => string | null }
): GarmentStock {
    const layers = Math.max(1, items.length);
    const layerBytes = cell * cell * 4;
    const data = new Uint8Array(layerBytes * layers);
    const texture = new DataArrayTexture(data, cell, cell, layers);
    texture.format = RGBAFormat;
    texture.type = UnsignedByteType;
    texture.colorSpace = SRGBColorSpace;
    texture.generateMipmaps = true;
    texture.minFilter = LinearMipmapLinearFilter;
    texture.magFilter = LinearFilter;
    texture.anisotropy = options.anisotropy;
    texture.needsUpdate = true;

    const layerOf = new Map<number, number>();
    items.forEach((item, index) => layerOf.set(item.id, index));
    const measured = new Map<number, MeasuredGarment>();
    const shows = new Map<number, string | null>();
    const fetchWidth = widthFor(Math.round(cell * 1.15));

    const queue = items.map((item, index) => ({ item, index }));
    const worker = async () => {
        while (queue.length > 0) {
            const next = queue.shift();
            if (!next || options.isCancelled()) return;
            const src = railImage(next.item, cell);
            if (!src) continue;
            try {
                const prepared = await prepareGarmentImage(src, { size: cell, fetchWidth, shape: shapeFor(next.item) });
                if (options.isCancelled()) return;
                data.set(prepared.pixels, next.index * layerBytes);
                measured.set(next.item.id, { box: prepared.box, hoodBase: prepared.hoodBase, shoulder: prepared.shoulder, fabric: prepared.fabric, photo: prepared.photo });
                shows.set(next.item.id, options.colourOf(next.item));
                texture.addLayerUpdate(next.index);
                texture.needsUpdate = true;
                options.onLayer(next.item.id);
            } catch {
                // No picture: the hanger and tag stay, the cloth doesn't show
            }
        }
    };
    for (let i = 0; i < Math.min(CONCURRENCY, queue.length); i++) void worker();

    return {
        texture,
        cell,
        thickLod: Math.log2(cell / 32),
        layerOf,
        measured,
        shows,
        layerTexture(id) {
            const layer = layerOf.get(id);
            if (layer === undefined || !measured.has(id)) return null;
            const view = data.subarray(layer * layerBytes, (layer + 1) * layerBytes);
            const small = new DataTexture(view, cell, cell, RGBAFormat, UnsignedByteType);
            small.colorSpace = SRGBColorSpace;
            small.generateMipmaps = true;
            small.minFilter = LinearMipmapLinearFilter;
            small.magFilter = LinearFilter;
            small.anisotropy = options.anisotropy;
            small.needsUpdate = true;
            return small;
        },
        dispose() {
            texture.dispose();
        },
    };
}

/** A prepared picture as a texture for the hero (straight alpha, rows top to bottom, mipmapped) */
export function heroTexture(prepared: PreparedGarment, anisotropy: number): DataTexture {
    const texture = new DataTexture(prepared.pixels, prepared.size, prepared.size, RGBAFormat, UnsignedByteType);
    texture.colorSpace = SRGBColorSpace;
    texture.generateMipmaps = true;
    texture.minFilter = LinearMipmapLinearFilter;
    texture.magFilter = LinearFilter;
    texture.anisotropy = anisotropy;
    texture.needsUpdate = true;
    return texture;
}
