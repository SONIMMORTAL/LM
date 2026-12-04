"use client";
"use no memo";

import { MeshLambertMaterial, MeshStandardMaterial, type Material, type Texture } from "three";
import { TIER_BUDGETS, type QualityTier } from "@/lib/room/tier";

/**
 * Every DVD case in the tower in one draw call. The cases are instances of one rounded box in
 * the case's own frame: x along its 190 mm length (the top of the case toward −x), y through
 * its 14 mm thickness (the front sleeve on +y) and z across its 135 mm width (the spine on +z).
 * Three per-instance vec4 attributes pick what's printed on it:
 *  - CASE_SPINE: the spine's rect in the spine atlas (width 0: a blank case, bare plastic)
 *  - CASE_COVER: the front sleeve's rect in the sleeve atlas (width 0: not drawn yet)
 *  - CASE_STATE: x dimmed (filtered out), y lit (hover, picked), z a little shade variation,
 *    w unused
 * Sleeve faces are glossier than the bare black polypropylene. Low: Lambert (the hemisphere
 * fill only); Mid and High: Standard, so the scene's environment shows in the sleeves.
 */

export const CASE_SPINE = "aSpine";
export const CASE_COVER = "aCover";
export const CASE_STATE = "aCase";

export interface CaseMaps {
    spine: { value: Texture | null };
    cover: { value: Texture | null };
}

/** Case dimensions, metres (Amaray: 190 × 135 × 14 mm) */
export const CASE_SIZE = { length: 0.19, thickness: 0.014, width: 0.135 } as const;

const VERTEX_HEAD = /* glsl */ `#include <common>
attribute vec4 ${CASE_SPINE};
attribute vec4 ${CASE_COVER};
attribute vec4 ${CASE_STATE};
varying vec3 vCasePos;
varying vec3 vCaseNormal;
varying vec4 vSpineRect;
varying vec4 vCoverRect;
varying vec4 vCaseState;`;

const VERTEX_BODY = /* glsl */ `#include <begin_vertex>
vCasePos = position;
vCaseNormal = normal;
vSpineRect = ${CASE_SPINE};
vCoverRect = ${CASE_COVER};
vCaseState = ${CASE_STATE};`;

const FRAGMENT_HEAD = /* glsl */ `#include <common>
uniform sampler2D uSpineMap;
uniform sampler2D uCoverMap;
varying vec3 vCasePos;
varying vec3 vCaseNormal;
varying vec4 vSpineRect;
varying vec4 vCoverRect;
varying vec4 vCaseState;`;

const FRAGMENT_MAP = /* glsl */ `
vec3 caseN = normalize(vCaseNormal);
vec3 casePlastic = vec3(0.016, 0.016, 0.018) * (1.0 + vCaseState.z);
vec3 caseColor = casePlastic;
float caseSleeve = 0.0;
if (caseN.z > 0.55) {
    if (vSpineRect.z > 0.0) {
        vec2 suv = vec2(vCasePos.x / ${CASE_SIZE.length.toFixed(4)} + 0.5, vCasePos.y / ${CASE_SIZE.thickness.toFixed(4)} + 0.5);
        caseColor = texture2D(uSpineMap, vSpineRect.xy + clamp(suv, 0.01, 0.99) * vSpineRect.zw).rgb;
        caseSleeve = 1.0;
    } else {
        // An unmarked case (someone else's disc): a plain muted sleeve with a pale band where a
        // title would be, and no lettering, so a full face reads as a racked collection
        // without inventing any titles. A few stay bare black
        float pick = fract(vCaseState.z * 13.7 + 0.5);
        if (pick > 0.16) {
            vec3 tone = pick > 0.88 ? vec3(0.42, 0.38, 0.3)
                : pick > 0.76 ? vec3(0.26, 0.05, 0.05)
                : pick > 0.64 ? vec3(0.05, 0.09, 0.2)
                : pick > 0.52 ? vec3(0.17, 0.19, 0.11)
                : pick > 0.4 ? vec3(0.2, 0.2, 0.21)
                : pick > 0.28 ? vec3(0.03, 0.03, 0.035)
                : vec3(0.36, 0.14, 0.04);
            // The sleeve's edge stops short of the case's rounded ends
            float edge = step(abs(vCasePos.x), ${(CASE_SIZE.length / 2 - 0.004).toFixed(4)}) * step(abs(vCasePos.y), ${(CASE_SIZE.thickness / 2 - 0.0015).toFixed(4)});
            float lead = fract(pick * 7.3) * 0.03 - 0.015;
            float band = step(abs(vCasePos.x - lead), 0.052) * step(abs(vCasePos.y), 0.0021);
            float mark = step(abs(vCasePos.x - 0.079), 0.007) * step(abs(vCasePos.y), 0.0032);
            vec3 ink = dot(tone, vec3(0.33)) > 0.22 ? tone * 0.35 : mix(tone, vec3(0.62, 0.6, 0.56), 0.6);
            vec3 sleeve = mix(tone, ink, max(band * 0.8, mark * 0.6));
            caseColor = mix(caseColor, sleeve, edge);
            caseSleeve = edge;
        }
    }
} else if (caseN.y > 0.55) {
    if (vCoverRect.z > 0.0) {
        vec2 cuv = vec2(0.5 - vCasePos.z / ${CASE_SIZE.width.toFixed(4)}, 0.5 - vCasePos.x / ${CASE_SIZE.length.toFixed(4)});
        caseColor = texture2D(uCoverMap, vCoverRect.xy + clamp(cuv, 0.004, 0.996) * vCoverRect.zw).rgb;
        caseSleeve = 1.0;
    } else if (vSpineRect.z > 0.0) {
        caseColor = vec3(0.03, 0.03, 0.032);
        caseSleeve = 1.0;
    }
} else if (caseN.y < -0.55 && vSpineRect.z > 0.0) {
    caseColor = vec3(0.026, 0.026, 0.028);
    caseSleeve = 1.0;
} else if (abs(caseN.x) > 0.55) {
    // The case's top and bottom ends: what shows of a neighbour face's case through the gaps,
    // set back in the tower's shadow
    caseColor *= 0.55;
}
diffuseColor.rgb = caseColor * mix(1.0, 0.22, vCaseState.x);
`;

const FRAGMENT_ROUGHNESS = /* glsl */ `#include <roughnessmap_fragment>
roughnessFactor = mix(0.62, 0.22, caseSleeve);`;

/** A printed sleeve gives back a little of the room's light (more on Low, which has no lights to catch) */
function fragmentEmissive(printLift: number): string {
    return /* glsl */ `#include <emissivemap_fragment>
totalEmissiveRadiance += caseColor * (vCaseState.y * 0.32 + caseSleeve * ${printLift.toFixed(3)}) * (1.0 - vCaseState.x);`;
}

/** The tower's case material for the tier; `maps` are the uniforms to point at the atlases */
export function createAmarayMaterial(tier: QualityTier, maps: CaseMaps): Material {
    const lit = TIER_BUDGETS[tier].physicalPlastic;
    const material = lit
        ? new MeshStandardMaterial({ color: 0xffffff, roughness: 0.4, metalness: 0, envMapIntensity: 0.55 })
        : new MeshLambertMaterial({ color: 0xffffff });
    material.onBeforeCompile = (shader) => {
        shader.uniforms.uSpineMap = maps.spine;
        shader.uniforms.uCoverMap = maps.cover;
        shader.vertexShader = shader.vertexShader.replace("#include <common>", VERTEX_HEAD).replace("#include <begin_vertex>", VERTEX_BODY);
        shader.fragmentShader = shader.fragmentShader
            .replace("#include <common>", FRAGMENT_HEAD)
            .replace("#include <map_fragment>", FRAGMENT_MAP)
            .replace("#include <roughnessmap_fragment>", FRAGMENT_ROUGHNESS)
            .replace("#include <emissivemap_fragment>", fragmentEmissive(lit ? 0.1 : 0.32));
    };
    material.customProgramCacheKey = () => `loaf-amaray-${lit ? "std" : "lambert"}`;
    material.name = "amaray-case";
    return material;
}
