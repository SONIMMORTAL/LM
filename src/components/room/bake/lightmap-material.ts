/**
 * The baked room's receiver material patch: a TypeScript port of
 * scripts/room/bake/lightmap-material.mjs (the reference, proved by the bake's viewer check V5).
 * Same GLSL, same decode, same rules; read the reference's header for the why.
 *
 * A receiver (a glb mesh) is lit by the lightmap ALONE:
 *  - irradiance = the decoded lightmap (rest + the flicker layers with LM_DYN) * PI * lightMapIntensity,
 *    replacing ambient, hemisphere and probe irradiance; the punctual lights' direct terms are zeroed;
 *  - no IBL irradiance, and no IBL specular unless LM_KEEP_IBL_SPECULAR (off: reflections are a later stage);
 *  - Cycles' Principled energy term (three's computeMultiscattering at the view angle), on by default;
 *  - aoMap is a GAIN on the baked light: ao = texel.r * aoMapIntensity.
 * Decode: E = E0 * (exp2(code * K) - 1), codes linear (never sRGB).
 *
 * The include is replaced whole: at onBeforeCompile the #include lines are not expanded yet.
 *
 * Pure three (no React, no store), so tests/room-bake-material.test.mts loads it in Node.
 */

import { LinearFilter, NoColorSpace, ShaderChunk, ShaderLib, Vector3 } from "three";
import type { IUniform, MeshStandardMaterial, Texture } from "three";
import type { BakeShared } from "../../../lib/room/bake/types.ts";

/** The receivers' shared uniforms: one set for the room, so Lights' writes reach every receiver */
export interface BakedUniforms {
    uLmDyn: IUniform<Texture | null>;
    /** The failing tube's gain (failingTube(t), [0.38, 1]) */
    uG1: IUniform<number>;
    /** The pendant's gain (pendant(t), about [0.68, 1.05]) */
    uG2: IUniform<number>;
    uC1: IUniform<Vector3>;
    uC2: IUniform<Vector3>;
    /** The wall screen's colour now (luminance-normalised * level); == uC3rest at rest */
    uC3: IUniform<Vector3>;
    uC3rest: IUniform<Vector3>;
    /** Debug: 1 = E of 1 everywhere (the textures alone) */
    uLmFlat: IUniform<number>;
}

export function bakedUniforms(constants: BakeShared["constants"]): BakedUniforms {
    return {
        uLmDyn: { value: null },
        uG1: { value: 1 },
        uG2: { value: 1 },
        uC1: { value: new Vector3(...constants.c1) },
        uC2: { value: new Vector3(...constants.c2) },
        uC3: { value: new Vector3(...constants.c3rest) },
        uC3rest: { value: new Vector3(...constants.c3rest) },
        uLmFlat: { value: 0 },
    };
}

export interface ReceiverOptions {
    /** The rest lightmap (through lightmapTexture) */
    rest: Texture;
    /** The flicker layers (Mid/High with ASTC or BPTC), else null: no LM_DYN */
    dyn: Texture | null;
    encoding: BakeShared["encoding"];
    bakeHash: string;
    /** The manifest's materials[name].aoMapIntensity (set only where the material has an aoMap) */
    aoGain?: number | null;
    /** The manifest's materials[name].lightMapIntensity, or an upgrade's (default 1) */
    lightGain?: number;
    /** IBL specular on receivers: off until the reflection-probe stage */
    keepIblSpecular?: boolean;
    /** The multiscattering energy term (default true) */
    energy?: boolean;
    /**
     * Roll the baked light off on the print's upper half (map uv v > 0.5): the new-release stand.
     * Its header LED strip (build_scene.py newrelease.header-led: an emissive box 8 mm above the
     * header and a 5 W area light aimed back at it) bakes 25-30x the reference light onto the
     * sign's face, a quarter of it clipped at the format's ceiling of 64, which turns the near-black
     * print white, the dark green banner lime and its ETC1S noise into speckle on every tier
     * (measured 2026-12-09). Above LM_ROLL_K the light rolls off smoothly toward LM_ROLL_C, so the
     * face reads lit but correct; the shelves and covers below (v < 0.5) keep their light.
     */
    headerRolloff?: boolean;
}

function declarations(encoding: BakeShared["encoding"]): string {
    return `
#define LM_E0 ${encoding.E0.toFixed(8)}
#define LM_K ${encoding.K.toFixed(6)}
uniform float uLmFlat;
#define LM_ROLL_K 1.5
#define LM_ROLL_C 3.0
#ifdef LM_DYN
uniform sampler2D uLmDyn;
uniform float uG1;
uniform float uG2;
uniform vec3 uC1;
uniform vec3 uC2;
uniform vec3 uC3;
uniform vec3 uC3rest;
#endif
vec3 lmDecode( vec3 c ) { return LM_E0 * ( exp2( c * LM_K ) - 1.0 ); }
`;
}

const LIGHTS_CHUNK = /* glsl */ `
#ifdef USE_LIGHTMAP
	{
		vec3 lmE = lmDecode( texture2D( lightMap, vLightMapUv ).rgb );
		#ifdef LM_DYN
			vec3 lmL = lmDecode( texture2D( uLmDyn, vLightMapUv ).rgb );
			lmE += ( uG1 - 1.0 ) * lmL.r * uC1 + ( uG2 - 1.0 ) * lmL.g * uC2 + lmL.b * ( uC3 - uC3rest );
		#endif
		#if defined( LM_HEADER_ROLLOFF ) && defined( USE_MAP )
			if ( vMapUv.y > 0.5 ) {
				vec3 lmOver = max( lmE - LM_ROLL_K, 0.0 );
				lmE = min( lmE, vec3( LM_ROLL_K ) ) + ( LM_ROLL_C - LM_ROLL_K ) * ( 1.0 - exp( -lmOver / ( LM_ROLL_C - LM_ROLL_K ) ) );
			}
		#endif
		lmE = mix( lmE, vec3( 1.0 ), uLmFlat );
		// baked light only: drop the live ambient, hemisphere and probe irradiance and the direct lights
		irradiance = max( lmE, 0.0 ) * PI * lightMapIntensity;
		reflectedLight.directDiffuse = vec3( 0.0 );
		reflectedLight.directSpecular = vec3( 0.0 );
		#ifndef LM_NO_ENERGY
			// Cycles Principled: the diffuse under the dielectric specular layer loses that layer's
			// directional albedo (single + multiple scattering at this view angle)
			vec3 lmSs = vec3( 0.0 );
			vec3 lmMs = vec3( 0.0 );
			computeMultiscattering( geometryNormal, geometryViewDir, material.specularColor, material.specularF90, material.roughness, lmSs, lmMs );
			irradiance *= ( 1.0 - ( lmSs + lmMs ) ) * ( 1.0 - uLmFlat ) + uLmFlat;
		#endif
	}
#endif
#if defined( USE_ENVMAP ) && defined( RE_IndirectSpecular ) && defined( LM_KEEP_IBL_SPECULAR )
	radiance += getIBLRadiance( geometryViewDir, geometryNormal, material.roughness );
#endif
`;

const AO_LINE = "float ambientOcclusion = ( texture2D( aoMap, vAoMapUv ).r - 1.0 ) * aoMapIntensity + 1.0;";
const AO_GAIN_LINE = "float ambientOcclusion = texture2D( aoMap, vAoMapUv ).r * aoMapIntensity;";

function aoChunk(): string {
    const source = ShaderChunk.aomap_fragment;
    if (!source.includes(AO_LINE)) throw new Error("three's aomap_fragment changed: update the baked AO gain patch");
    return source.replace(AO_LINE, AO_GAIN_LINE);
}

/**
 * Throws if three's shaders no longer have what the patch replaces or calls (a three upgrade
 * must not silently draw raw codes). loadBakedRoom calls it before patching anything.
 */
export function checkThreeChunks(): void {
    aoChunk();
    const fragment = ShaderLib.standard.fragmentShader;
    for (const needle of ["void main() {", "#include <lights_fragment_maps>", "#include <aomap_fragment>"]) {
        if (!fragment.includes(needle)) throw new Error(`three's standard fragment shader has no "${needle}": update the baked receiver patch`);
    }
    const uses: Array<[string, string]> = [
        ["lights_physical_pars_fragment", "void computeMultiscattering( const in vec3 normal, const in vec3 viewDir, const in vec3 specularColor, const in float specularF90, const in float roughness,"],
        ["envmap_physical_pars_fragment", "vec3 getIBLRadiance( const in vec3 viewDir, const in vec3 normal, const in float roughness )"],
        ["uv_pars_fragment", "vLightMapUv"],
        ["lights_fragment_maps", "lightMapIntensity"],
    ];
    const chunks = ShaderChunk as unknown as Record<string, string>;
    for (const [chunk, needle] of uses) {
        if (!chunks[chunk]?.includes(needle)) throw new Error(`three's ${chunk} changed ("${needle}"): update the baked receiver patch`);
    }
}

/** The lightmap's sampler: uv1, linear codes, no mips, Linear/Linear */
export function lightmapTexture(texture: Texture): Texture {
    texture.channel = 1;
    texture.colorSpace = NoColorSpace;
    texture.flipY = false;
    texture.generateMipmaps = false;
    texture.minFilter = LinearFilter;
    texture.magFilter = LinearFilter;
    texture.needsUpdate = true;
    return texture;
}

/** The program cache key for a variant (one program per dyn/ibl/energy/rolloff combination and bake) */
export function receiverCacheKey(bakeHash: string, dyn: boolean, ibl: boolean, energy: boolean, headerRolloff = false): string {
    return `room-baked:${bakeHash}:${dyn ? "dyn" : "rest"}:${ibl ? "ibl" : "noibl"}:${energy ? "E" : "noE"}${headerRolloff ? ":roll" : ""}`;
}

/**
 * Make `material` a baked receiver. Idempotent: calling it again (an upgrade, a tier change)
 * replaces the previous patch; `needsUpdate` recompiles only when the variant changed.
 */
export function patchReceiver(material: MeshStandardMaterial, uniforms: BakedUniforms, options: ReceiverOptions): MeshStandardMaterial {
    if (!material.isMeshStandardMaterial) throw new Error(`${material.name}: a baked receiver must be MeshStandardMaterial (GLTFLoader's default)`);
    material.lightMap = options.rest;
    material.lightMapIntensity = options.lightGain ?? 1;
    if (material.aoMap && options.aoGain != null) material.aoMapIntensity = options.aoGain;
    const defines: Record<string, unknown> = { ...(material.defines ?? {}) };
    for (const name of ["LM_DYN", "LM_KEEP_IBL_SPECULAR", "LM_NO_ENERGY", "LM_HEADER_ROLLOFF"]) delete defines[name];
    const dyn = !!options.dyn;
    const ibl = !!options.keepIblSpecular;
    const energy = options.energy !== false;
    const rolloff = !!options.headerRolloff;
    if (dyn) defines.LM_DYN = "";
    if (ibl) defines.LM_KEEP_IBL_SPECULAR = "";
    if (!energy) defines.LM_NO_ENERGY = "";
    if (rolloff) defines.LM_HEADER_ROLLOFF = "";
    material.defines = defines;
    const declared = declarations(options.encoding);
    const ao = aoChunk();
    material.onBeforeCompile = (shader) => {
        // The shared uniform objects, not copies
        Object.assign(shader.uniforms, uniforms);
        let fragment = shader.fragmentShader.replace("void main() {", `${declared}void main() {`);
        if (!fragment.includes("#include <lights_fragment_maps>")) throw new Error("no lights_fragment_maps include to patch");
        fragment = fragment.replace("#include <lights_fragment_maps>", LIGHTS_CHUNK).replace("#include <aomap_fragment>", ao);
        shader.fragmentShader = fragment;
    };
    const key = receiverCacheKey(options.bakeHash, dyn, ibl, energy, rolloff);
    material.customProgramCacheKey = () => key;
    material.needsUpdate = true;
    return material;
}

/**
 * The High tier's grade (build_scene.py GRADE, approved with the look-dev): a split-tone in
 * scene linear, before the tone mapping. GLSL for a post pass that reads the linear HDR frame.
 */
export const GRADE_GLSL = /* glsl */ `
vec3 roomGrade( vec3 c ) {
	float l = dot( c, vec3( 0.2126, 0.7152, 0.0722 ) );
	float sh = 1.0 - smoothstep( 0.0, 0.07, l );
	float hi = smoothstep( 0.22, 0.9, l );
	c = mix( c, c * vec3( 0.85, 1.0, 1.12 ), sh );
	c = mix( c, c + vec3( 0.0, 0.0026, 0.005 ), sh );
	c = mix( c, c * vec3( 1.06, 1.0, 0.9 ), hi );
	return c;
}
`;
