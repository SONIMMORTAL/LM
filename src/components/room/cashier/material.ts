"use client";
"use no memo";

import { Color, FrontSide, MeshBasicMaterial, type Texture } from "three";
import { CASHIER_LIGHT, INK_SHADE } from "@/lib/room/cashier/light";
import { GRADE_GLSL } from "../bake/lightmap-material";
import { roomGradeLevel } from "../materials/gradeLevel";

/**
 * The cashier's "ink" material. He is an inked cartoon: black lines and flat colours painted in
 * his texture, so he is drawn unlit and untone-mapped, as every cover and print in the room is
 * (the texture's own colours reach the screen). Two things sit him in the baked room's light
 * without touching those colours' character:
 *  - a room light level (`tint`): 1 under the counter's tube at the stand, a little dimmer and
 *    cooler at the open end of the counter; the scene blends it along his path
 *  - a soft top light from the world-space normal: faces that look down or away from above are
 *    multiplied by `low`, easing in over `wrap`, so his chin, his arms' undersides and the folds
 *    of his jeans sit back a little
 * It ignores the scene's lights, so he looks the same on every tier and with ?bake=0 (a lit
 * material would follow the fill light, which is twice as bright on Low). Front faces only.
 *
 * The second build adds the room's own light, with no texture, no extra pass and no draw call:
 * six colours (`uCashierProbe`: what a surface facing +x, −x, up, down, +z, −z gets where he
 * stands, from the baked probes, shaped: lib/room/cashier/light) are blended by the world normal
 * and mixed with the ink shading above by one dial, `uCashierLight` (lib CASHIER_LIGHT; 0 is the
 * first build's picture exactly, and the ink term still uses the same interpolated normal.y it
 * always did, so at 0 nothing changes by a bit). The scene writes the six colours only when he
 * has moved or a light has changed.
 *
 * The High look's grade pass (materials/postfx GradePipeline) runs the whole frame through the
 * split-tone grade and Khronos Neutral tone mapping, and Neutral's toe pulls dark colours down
 * hard (it takes away most of the smallest channel): his charcoal jeans came out black with tan
 * squiggles and his locks blue-black (look QA finding 8). He is the owner's drawing, so on that
 * path his colour goes into the frame pre-compensated: the exact inverse of the toe and of the
 * grade at the strength the view has (`uCashierGrade`, written by the grade pass each frame; −1
 * when there is no grade pass), so what reaches the screen is the texture's colour again, as on
 * Mid and Low. Bright values (his tee, above Neutral's shoulder at 0.76) are left to roll off
 * with the rest of the room. The texture itself is never touched.
 *
 * `uCashierFade` fades him in when he first appears (a dither, so he stays opaque: no sorting,
 * no blending): 0…1, 1 for good once he is in.
 *
 * The skinned normal is already in MeshBasicMaterial's vertex shader when skinning is on
 * (`transformedNormal`, view space); the patch turns it back to world space for its y.
 */

export interface InkUniforms {
    uCashierTint: { value: Color };
    uCashierLow: { value: Color };
    uCashierWrap: { value: number };
    /** ?debug=room: paint everything below this height over his feet magenta (0: off). QA counts those pixels to prove nothing of his legs shows behind the counter */
    uCashierCut: { value: number };
    /** The world height of his feet (his root), for the cut */
    uCashierFeet: { value: number };
    /** The grade pass's strength this frame, or −1 with no grade pass (shared with materials/gradeLevel) */
    uCashierGrade: { value: number };
    /** 0…1 as he fades in */
    uCashierFade: { value: number };
    /** The room's light where he stands, six colours: +x, −x, up, down, +z, −z (lib/room/cashier/light) */
    uCashierProbe: { value: Color[] };
    /** The dial: 0 the ink shading alone, 1 the room's light alone */
    uCashierLight: { value: number };
}

/** The room's light level at the stand post, and at the room post (blended along his path by the scene) */
export const INK_LEVEL = {
    stand: new Color(...INK_SHADE.stand),
    room: new Color(...INK_SHADE.room),
};

export function createInkUniforms(): InkUniforms {
    return {
        uCashierTint: { value: INK_LEVEL.room.clone() },
        uCashierLow: { value: new Color(...INK_SHADE.low) },
        uCashierWrap: { value: INK_SHADE.wrap },
        uCashierCut: { value: 0 },
        uCashierFeet: { value: 0 },
        uCashierGrade: roomGradeLevel,
        uCashierFade: { value: 1 },
        uCashierProbe: { value: Array.from({ length: 6 }, () => new Color(1, 1, 1)) },
        uCashierLight: { value: CASHIER_LIGHT },
    };
}

/**
 * The inverse of what the grade pass does to a colour up to Neutral's shoulder: `c` is the colour
 * wanted on screen (scene linear), the result is what to write into the HDR frame. Past the
 * shoulder (0.76) the roll-off is left alone, and the two meet without a step.
 *  - Neutral's toe: out = in − offset, offset = m − 6.25 m² for the smallest channel m below
 *    0.08, else 0.04. So the smallest channel of `out` is 6.25 m² (or m − 0.04): solve for m.
 *  - The grade is close to the identity, so three rounds of "add back what it took" invert it.
 */
const UNGRADE_GLSL = /* glsl */ `
${GRADE_GLSL}
vec3 cashierUngrade( vec3 c, float amount ) {
	float low = min( c.r, min( c.g, c.b ) );
	float m = low < 0.04 ? sqrt( low / 6.25 ) : low + 0.04;
	c += m - low;
	vec3 x = c;
	for ( int i = 0; i < 3; i ++ ) x += c - mix( x, roomGrade( x ), amount );
	return max( x, vec3( 0.0 ) );
}
`;

export function createInkMaterial(map: Texture, uniforms: InkUniforms, debug: boolean): MeshBasicMaterial {
    const material = new MeshBasicMaterial({ map, toneMapped: false, side: FrontSide });
    material.name = "cashier-ink";
    material.onBeforeCompile = (shader) => {
        Object.assign(shader.uniforms, uniforms);
        shader.vertexShader = shader.vertexShader
            .replace("#include <common>", `#include <common>\nvarying vec3 vCashierN;${debug ? "\nvarying float vCashierY;" : ""}`)
            .replace(
                "#include <project_vertex>",
                `#include <project_vertex>\n\tvCashierN = normalize( transformedNormal * mat3( viewMatrix ) );${debug ? "\n\tvCashierY = ( modelMatrix * vec4( transformed, 1.0 ) ).y;" : ""}`,
            );
        shader.fragmentShader = shader.fragmentShader
            .replace(
                "#include <common>",
                `#include <common>\nvarying vec3 vCashierN;\nuniform vec3 uCashierTint;\nuniform vec3 uCashierLow;\nuniform float uCashierWrap;\nuniform float uCashierGrade;\nuniform float uCashierFade;\nuniform vec3 uCashierProbe[ 6 ];\nuniform float uCashierLight;\n${UNGRADE_GLSL}${
                    debug ? "\nvarying float vCashierY;\nuniform float uCashierCut;\nuniform float uCashierFeet;" : ""
                }`,
            )
            .replace(
                "#include <map_fragment>",
                `#include <map_fragment>\n\tif ( uCashierFade < 1.0 && fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( 0.06711056, 0.00583715 ) ) ) ) >= uCashierFade ) discard;\n\tvec3 cashierInk = uCashierTint * mix( uCashierLow, vec3( 1.0 ), smoothstep( -uCashierWrap, uCashierWrap, vCashierN.y ) );\n\tvec3 cashierN = normalize( vCashierN );\n\tvec3 cashierN2 = cashierN * cashierN;\n\tvec3 cashierRoom = cashierN2.x * ( cashierN.x >= 0.0 ? uCashierProbe[ 0 ] : uCashierProbe[ 1 ] ) + cashierN2.y * ( cashierN.y >= 0.0 ? uCashierProbe[ 2 ] : uCashierProbe[ 3 ] ) + cashierN2.z * ( cashierN.z >= 0.0 ? uCashierProbe[ 4 ] : uCashierProbe[ 5 ] );\n\tdiffuseColor.rgb *= mix( cashierInk, cashierRoom, uCashierLight );\n\tif ( uCashierGrade >= 0.0 ) diffuseColor.rgb = cashierUngrade( diffuseColor.rgb, uCashierGrade );${
                    debug ? "\n\tif ( uCashierCut > 0.0 && vCashierY - uCashierFeet < uCashierCut ) diffuseColor.rgb = vec3( 1.0, 0.0, 1.0 );" : ""
                }`,
            );
    };
    material.customProgramCacheKey = () => (debug ? "cashier-ink-2-debug" : "cashier-ink-2");
    return material;
}
