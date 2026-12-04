"use client";
"use no memo";

import { MeshBasicMaterial, type Texture } from "three";
import { COVER_RECT_ATTRIBUTE } from "./coverInstanced";

/** Per instance: 0 reads the cover atlas, 1 the display's own print (the NEW stickers) */
export const FACE_SOURCE_ATTRIBUTE = "faceSource";

/**
 * The counter display's printed fronts in one draw: each instance maps the quad's 0…1 uv into
 * its own rect (COVER_RECT_ATTRIBUTE, as the crate's covers do) of one of two textures, the
 * crate's cover atlas or the display's print, chosen by FACE_SOURCE_ATTRIBUTE. alphaTest cuts
 * the stickers out of the print; the covers are opaque. Unlit and not tone mapped, like the
 * crate's covers, so the art keeps its printed colours.
 */
export function createNewReleaseFacesMaterial(atlas: Texture, print: Texture): MeshBasicMaterial {
    const material = new MeshBasicMaterial({ map: atlas, toneMapped: false, alphaTest: 0.5 });
    material.onBeforeCompile = (shader) => {
        shader.uniforms.printMap = { value: print };
        shader.vertexShader = shader.vertexShader
            .replace(
                "#include <common>",
                `#include <common>\nattribute vec4 ${COVER_RECT_ATTRIBUTE};\nattribute float ${FACE_SOURCE_ATTRIBUTE};\nvarying float vFaceSource;`
            )
            .replace(
                "#include <uv_vertex>",
                `#include <uv_vertex>\n#ifdef USE_MAP\n\tvMapUv = ${COVER_RECT_ATTRIBUTE}.xy + vMapUv * ${COVER_RECT_ATTRIBUTE}.zw;\n#endif\n\tvFaceSource = ${FACE_SOURCE_ATTRIBUTE};`
            );
        shader.fragmentShader = shader.fragmentShader
            .replace("#include <common>", "#include <common>\nuniform sampler2D printMap;\nvarying float vFaceSource;")
            .replace(
                "#include <map_fragment>",
                "#ifdef USE_MAP\n\tdiffuseColor *= vFaceSource > 0.5 ? texture2D( printMap, vMapUv ) : texture2D( map, vMapUv );\n#endif"
            );
    };
    material.customProgramCacheKey = () => "loaf-newrelease-faces";
    return material;
}
