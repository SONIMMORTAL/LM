// The baked room's receiver material patch: the runtime contract for the lightmaps of
// local-assets/room/blender/bake/out (plan 3.2, phase 2). Reference implementation, used by the
// bake's own viewer check; the site's runtime stage ports it (TypeScript) unchanged in substance.
//
//   import { bakedUniforms, patchReceiver } from "./lightmap-material.mjs";
//   const u = bakedUniforms(manifest.lightmap);            // one set, shared by every receiver
//   gltf.scene.traverse((o) => o.isMesh && patchReceiver(o.material, u, { rest, dyn, manifest }));
//
// GLTFLoader turns every receiver into a MeshStandardMaterial, and the site lights every
// MeshStandardMaterial: Lights.tsx's hemisphere light (1.15, or 2.4 with no point lights), up to
// four point lights, and scene.environment (RoomEnvironment PMREM, environmentIntensity 0.32,
// which three adds as iblIrradiance and as specular radiance). On a baked receiver all of that
// would land on top of the baked light, which already holds every light and its bounce. So the
// patch makes a receiver lit by the lightmap alone:
//   - irradiance = the decoded lightmap (rest + the flicker layers), replacing the ambient,
//     hemisphere and light-probe irradiance; the punctual lights' direct terms are zeroed;
//   - no IBL irradiance, and no IBL specular unless LM_KEEP_IBL_SPECULAR is defined (the reflection
//     probes stage; until then the target is the approved look minus reflections);
//   - energy conservation as in Cycles' Principled BSDF (the dielectric specular layer takes its
//     directional albedo from the diffuse under it; three applies this to IBL irradiance but not to
//     the lightmap): irradiance *= 1 - (single + multiple scattering) at the view angle. This is
//     what made floors, varnish and glossy props 10-30% too bright at grazing angles in bake v3;
//   - lightMapIntensity is the calibration gain (the manifest's materials[name].lightMapIntensity,
//     or an upgrade's, set together with its texture);
//   - aoMap is a GAIN on the baked light, not three's "mix towards 1": ao = texel.r * aoMapIntensity
//     (the camo band's brick relief needs a gain above 1, which glTF's occlusion strength can't
//     carry; the floor's saw-cut joints use gain 1).
// The decode is the bake's 8-bit log curve: E = E0 * (exp2(code * K) - 1), codes linear (never sRGB).
//
// The include is replaced whole: at onBeforeCompile the #include lines are not expanded yet, so a
// replace on a line inside the chunk silently does nothing (the first viewer run drew raw codes).
import * as THREE from "three";

export function bakedUniforms(lightmap) {
    const C = lightmap.constants;
    return {
        uLmDyn: { value: null },
        uG1: { value: 1 },
        uG2: { value: 1 },
        uC1: { value: new THREE.Vector3(...C.c1) },
        uC2: { value: new THREE.Vector3(...C.c2) },
        uC3: { value: new THREE.Vector3(...C.c3rest) },
        uC3rest: { value: new THREE.Vector3(...C.c3rest) },
        uLmFlat: { value: 0 }, // debug: 1 = E of 1 everywhere (the textures alone)
    };
}

function declarations(enc) {
    return `
#define LM_E0 ${enc.E0.toFixed(8)}
#define LM_K ${enc.K.toFixed(6)}
uniform float uLmFlat;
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

function aoChunk() {
    const src = THREE.ShaderChunk.aomap_fragment;
    const line = "float ambientOcclusion = ( texture2D( aoMap, vAoMapUv ).r - 1.0 ) * aoMapIntensity + 1.0;";
    if (!src.includes(line)) throw new Error("three's aomap_fragment changed: update the baked AO gain patch");
    return src.replace(line, "float ambientOcclusion = texture2D( aoMap, vAoMapUv ).r * aoMapIntensity;");
}

export function lightmapTexture(t) {
    t.channel = 1;
    t.colorSpace = THREE.NoColorSpace;
    t.flipY = false;
    t.generateMipmaps = false;
    t.minFilter = THREE.LinearFilter;
    t.magFilter = THREE.LinearFilter;
    t.needsUpdate = true;
    return t;
}

// opts: { rest, dyn (null on Low or without ASTC/BPTC), encoding (manifest.lightmap.encoding),
//         keepIblSpecular, energy (default true), aoGain and lightGain (the manifest's
//         materials[name].aoMapIntensity and .lightMapIntensity) }
export function patchReceiver(mat, uniforms, opts) {
    if (!mat.isMeshStandardMaterial) throw new Error(`${mat.name}: a baked receiver must be MeshStandardMaterial (GLTFLoader's default)`);
    mat.lightMap = opts.rest;
    mat.lightMapIntensity = opts.lightGain ?? 1; // the manifest's materials[name].lightMapIntensity (calibration)
    if (mat.aoMap && opts.aoGain != null) mat.aoMapIntensity = opts.aoGain;
    mat.defines = { ...(mat.defines ?? {}) };
    for (const d of ["LM_DYN", "LM_KEEP_IBL_SPECULAR", "LM_NO_ENERGY"]) delete mat.defines[d];
    if (opts.dyn) mat.defines.LM_DYN = "";
    if (opts.keepIblSpecular) mat.defines.LM_KEEP_IBL_SPECULAR = "";
    if (opts.energy === false) mat.defines.LM_NO_ENERGY = "";
    const decl = declarations(opts.encoding);
    const ao = aoChunk();
    mat.onBeforeCompile = (sh) => {
        Object.assign(sh.uniforms, uniforms);
        let fs = sh.fragmentShader.replace("void main() {", decl + "void main() {");
        if (!fs.includes("#include <lights_fragment_maps>")) throw new Error("no lights_fragment_maps include to patch");
        fs = fs.replace("#include <lights_fragment_maps>", LIGHTS_CHUNK).replace("#include <aomap_fragment>", ao);
        sh.fragmentShader = fs;
    };
    const key = `room-baked-${opts.dyn ? "dyn" : "rest"}-${opts.keepIblSpecular ? "ibl" : "noibl"}-${opts.energy === false ? "noE" : "E"}`;
    mat.customProgramCacheKey = () => key;
    mat.needsUpdate = true;
    return mat;
}

// The High tier's grade (build_scene.py GRADE, approved with the look-dev): a split-tone in scene
// linear, before the tone mapping. GLSL for a post pass that reads the linear HDR frame.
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
