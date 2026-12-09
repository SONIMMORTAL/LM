import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
    GRADE_GLSL,
    bakedUniforms,
    checkThreeChunks,
    lightmapTexture,
    patchReceiver,
    receiverCacheKey,
} from '../src/components/room/bake/lightmap-material.ts';
import { BAKE_SHARED, BAKE_TIERS } from '../src/lib/room/bake/manifest.ts';

const encoding = BAKE_SHARED.encoding;
const bakeHash = BAKE_SHARED.bakeHash;

function compile(material: THREE.MeshStandardMaterial) {
    const shader = { fragmentShader: THREE.ShaderLib.standard.fragmentShader, vertexShader: THREE.ShaderLib.standard.vertexShader, uniforms: {} as Record<string, THREE.IUniform> };
    material.onBeforeCompile(shader as never, undefined as never);
    return shader;
}

describe('baked receiver patch', () => {
    test("three's shader chunks still have what the patch replaces", () => {
        assert.doesNotThrow(() => checkThreeChunks());
    });

    test('lightmapTexture: uv1, linear codes, no mips', () => {
        const t = lightmapTexture(new THREE.Texture());
        assert.equal(t.channel, 1);
        assert.equal(t.colorSpace, THREE.NoColorSpace);
        assert.equal(t.flipY, false);
        assert.equal(t.generateMipmaps, false);
        assert.equal(t.minFilter, THREE.LinearFilter);
        assert.equal(t.magFilter, THREE.LinearFilter);
    });

    test('patchReceiver sets the lightmap, the gains and the defines', () => {
        const u = bakedUniforms(BAKE_SHARED.constants);
        const rest = lightmapTexture(new THREE.Texture());
        const plain = patchReceiver(new THREE.MeshStandardMaterial(), u, { rest, dyn: null, encoding, bakeHash, aoGain: 1.2125, lightGain: 0.94 });
        assert.equal(plain.lightMap, rest);
        assert.equal(plain.lightMapIntensity, 0.94);
        assert.equal(plain.aoMapIntensity, 1, 'no aoMap: the AO gain is left alone');
        assert.ok(!('LM_DYN' in (plain.defines ?? {})));

        const withAo = new THREE.MeshStandardMaterial({ aoMap: new THREE.Texture() });
        patchReceiver(withAo, u, { rest, dyn: null, encoding, bakeHash, aoGain: 1.2125 });
        assert.equal(withAo.aoMapIntensity, 1.2125);
        assert.equal(withAo.lightMapIntensity, 1, 'light gain defaults to 1');

        const dyn = lightmapTexture(new THREE.Texture());
        patchReceiver(withAo, u, { rest, dyn, encoding, bakeHash });
        assert.ok('LM_DYN' in (withAo.defines ?? {}));
        patchReceiver(withAo, u, { rest, dyn: null, encoding, bakeHash });
        assert.ok(!('LM_DYN' in (withAo.defines ?? {})), 'a step-down takes LM_DYN off again');
        assert.ok(!('LM_KEEP_IBL_SPECULAR' in (withAo.defines ?? {})), 'reflections stay off');

        assert.throws(() => patchReceiver(new THREE.MeshBasicMaterial() as never, u, { rest, dyn: null, encoding, bakeHash }));
    });

    test('the compiled shader decodes the lightmap and drops the include and the AO mix', () => {
        const u = bakedUniforms(BAKE_SHARED.constants);
        const material = patchReceiver(new THREE.MeshStandardMaterial(), u, { rest: new THREE.Texture(), dyn: null, encoding, bakeHash });
        const shader = compile(material);
        assert.ok(!shader.fragmentShader.includes('#include <lights_fragment_maps>'));
        assert.ok(!shader.fragmentShader.includes('#include <aomap_fragment>'));
        assert.ok(shader.fragmentShader.includes(`#define LM_E0 ${encoding.E0.toFixed(8)}`));
        assert.ok(shader.fragmentShader.includes(`#define LM_K ${encoding.K.toFixed(6)}`));
        assert.ok(shader.fragmentShader.includes('irradiance = max( lmE, 0.0 ) * PI * lightMapIntensity;'));
        assert.ok(shader.fragmentShader.includes('texture2D( aoMap, vAoMapUv ).r * aoMapIntensity;'));
        assert.ok(shader.fragmentShader.includes('computeMultiscattering( geometryNormal'));
        assert.ok(shader.fragmentShader.indexOf('vec3 lmDecode') < shader.fragmentShader.indexOf('void main() {'));
        // the shared objects, so Lights' writes reach every receiver
        for (const name of Object.keys(u) as Array<keyof typeof u>) assert.equal(shader.uniforms[name], u[name], name);
    });

    test('one program variant per dyn / ibl / energy and bake', () => {
        const u = bakedUniforms(BAKE_SHARED.constants);
        const rest = new THREE.Texture();
        const keys = [
            patchReceiver(new THREE.MeshStandardMaterial(), u, { rest, dyn: null, encoding, bakeHash }),
            patchReceiver(new THREE.MeshStandardMaterial(), u, { rest, dyn: rest, encoding, bakeHash }),
            patchReceiver(new THREE.MeshStandardMaterial(), u, { rest, dyn: null, encoding, bakeHash, keepIblSpecular: true }),
            patchReceiver(new THREE.MeshStandardMaterial(), u, { rest, dyn: null, encoding, bakeHash, energy: false }),
        ].map((m) => m.customProgramCacheKey());
        assert.equal(new Set(keys).size, 4);
        assert.equal(keys[0], receiverCacheKey(bakeHash, false, false, true));
        assert.ok(keys[0].includes(bakeHash));
    });

    test('the new-release stand rolls its header light off: its own define and program', () => {
        const u = bakedUniforms(BAKE_SHARED.constants);
        const rest = new THREE.Texture();
        const plain = patchReceiver(new THREE.MeshStandardMaterial({ map: new THREE.Texture() }), u, { rest, dyn: null, encoding, bakeHash });
        const stand = patchReceiver(new THREE.MeshStandardMaterial({ map: new THREE.Texture() }), u, { rest, dyn: null, encoding, bakeHash, headerRolloff: true });
        assert.equal(plain.defines?.LM_HEADER_ROLLOFF, undefined);
        assert.equal(stand.defines?.LM_HEADER_ROLLOFF, '');
        assert.notEqual(plain.customProgramCacheKey(), stand.customProgramCacheKey());
        assert.equal(stand.customProgramCacheKey(), receiverCacheKey(bakeHash, false, false, true, true));
        const shader = compile(stand);
        assert.ok(shader.fragmentShader.includes('#if defined( LM_HEADER_ROLLOFF ) && defined( USE_MAP )'));
        assert.ok(shader.fragmentShader.includes('vMapUv.y > 0.5'));
        // The roll-off comes before the flat-lightmap mix, so the debug switch still shows raw albedo
        assert.ok(shader.fragmentShader.indexOf('LM_ROLL_C - LM_ROLL_K') < shader.fragmentShader.indexOf('lmE = mix( lmE, vec3( 1.0 ), uLmFlat );'));
        // Patching again without it drops the define
        patchReceiver(stand, u, { rest, dyn: null, encoding, bakeHash });
        assert.equal(stand.defines?.LM_HEADER_ROLLOFF, undefined);
    });

    test('the roll-off curve: unchanged up to 1.5, continuous, and never above 3 (the header face measured 25-64)', () => {
        const K = 1.5;
        const C = 3;
        const roll = (e: number) => Math.min(e, K) + (C - K) * (1 - Math.exp(-Math.max(e - K, 0) / (C - K)));
        assert.equal(roll(0.5), 0.5);
        assert.equal(roll(1.5), 1.5);
        assert.ok(Math.abs(roll(1.5001) - 1.5001) < 1e-4);
        for (const e of [4, 25, 29.6, 64]) assert.ok(roll(e) <= C && roll(e) > 2.5, String(e));
    });

    test('uniforms start at rest', () => {
        const u = bakedUniforms(BAKE_SHARED.constants);
        assert.equal(u.uG1.value, 1);
        assert.equal(u.uG2.value, 1);
        assert.deepEqual(u.uC3.value.toArray(), BAKE_SHARED.constants.c3rest);
        assert.deepEqual(u.uC3rest.value.toArray(), BAKE_SHARED.constants.c3rest);
        assert.notEqual(u.uC3.value, u.uC3rest.value, 'uC3 moves, uC3rest does not');
        assert.equal(u.uLmDyn.value, null);
    });

    test("the upgrades' sampler and colour-space names are real three constants", () => {
        const three = THREE as unknown as Record<string, unknown>;
        for (const m of Object.values(BAKE_TIERS)) {
            for (const up of m.upgrades) {
                for (const name of [up.colorSpace, up.sampler.wrapS, up.sampler.wrapT, up.sampler.minFilter, up.sampler.magFilter]) {
                    assert.ok(three[name] !== undefined, name);
                }
            }
        }
    });

    test('the grade is the approved split-tone', () => {
        assert.ok(GRADE_GLSL.includes('vec3 roomGrade( vec3 c )'));
        assert.ok(GRADE_GLSL.includes('vec3( 0.85, 1.0, 1.12 )'));
        assert.ok(GRADE_GLSL.includes('vec3( 1.06, 1.0, 0.9 )'));
    });
});
