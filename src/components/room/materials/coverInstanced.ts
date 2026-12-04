"use client";
"use no memo";

import { DoubleSide, FrontSide, MeshBasicMaterial, type Texture } from "three";

/**
 * The per-instance attribute (vec4: u, v, width, height in the atlas) the cover quads carry.
 * An InstancedBufferAttribute of itemSize 4 on the quad geometry.
 */
export const COVER_RECT_ATTRIBUTE = "coverRect";

export interface CoverMaterialOptions {
    /** Cut-out cards (the crate dividers) */
    alphaTest?: number;
    doubleSided?: boolean;
}

/**
 * Unlit art from an atlas: each instance maps the quad's 0…1 uv into its own rect, so every
 * cover in the crate is one draw call. Not tone mapped, so covers keep their printed colours.
 */
export function createCoverInstancedMaterial(atlas: Texture, options: CoverMaterialOptions = {}): MeshBasicMaterial {
    const material = new MeshBasicMaterial({
        map: atlas,
        toneMapped: false,
        alphaTest: options.alphaTest ?? 0,
        transparent: false,
        side: options.doubleSided ? DoubleSide : FrontSide,
    });
    material.onBeforeCompile = (shader) => {
        shader.vertexShader = shader.vertexShader
            .replace("#include <common>", `#include <common>\nattribute vec4 ${COVER_RECT_ATTRIBUTE};`)
            .replace(
                "#include <uv_vertex>",
                `#include <uv_vertex>\n#ifdef USE_MAP\n\tvMapUv = ${COVER_RECT_ATTRIBUTE}.xy + vMapUv * ${COVER_RECT_ATTRIBUTE}.zw;\n#endif`
            );
    };
    material.customProgramCacheKey = () => "loaf-cover-instanced";
    return material;
}
