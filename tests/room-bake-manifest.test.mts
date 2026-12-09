import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
    BAKE_BASE,
    BAKE_FIRST_FRAME_URLS,
    BAKE_SHARED,
    BAKE_TIERS,
    BASIS_PATH,
    SLOT_PROPERTY,
    bakeManifest,
    bakeManifestKey,
    bakeUrl,
} from '../src/lib/room/bake/manifest.ts';
import { BAKE_FIRST_BYTES, BAKE_FIRST_GLB, BAKE_FIRST_LIGHTMAP } from '../src/lib/room/bake/first-frame.generated.ts';
import { BAKE_BUDGETS } from '../src/lib/room/bake/budgets.generated.ts';
import type { BakeManifestKey } from '../src/lib/room/bake/types.ts';
import { TIER_BUDGETS, textureBudgetBytes, type QualityTier } from '../src/lib/room/tier.ts';
import { POSTER_ATLAS, POSTER_PLACEMENTS } from '../src/components/room/textures/poster-layout.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const MIB = 1024 * 1024;
const KEYS: BakeManifestKey[] = ['low', 'mid-phone', 'mid-desktop', 'high'];
/** three's constant names the upgrades may use (checked against the real module in room-bake-material) */
const WRAPS = ['RepeatWrapping', 'ClampToEdgeWrapping', 'MirroredRepeatWrapping'];
const FILTERS = ['NearestFilter', 'LinearFilter', 'NearestMipmapNearestFilter', 'NearestMipmapLinearFilter', 'LinearMipmapNearestFilter', 'LinearMipmapLinearFilter'];

describe('bake manifest key', () => {
    test('each tier and device runs its packed manifest', () => {
        assert.equal(bakeManifestKey('low', true), 'low');
        assert.equal(bakeManifestKey('low', false), 'low');
        assert.equal(bakeManifestKey('mid', true), 'mid-phone');
        assert.equal(bakeManifestKey('mid', false), 'mid-desktop');
        assert.equal(bakeManifestKey('high', false), 'high');
        assert.equal(bakeManifestKey('high', true), 'high', 'a phone on High (a high-end phone on Auto, or picked) runs High');
        for (const key of KEYS) assert.equal(BAKE_TIERS[key].key, key);
        assert.equal(bakeManifest('mid', true), BAKE_TIERS['mid-phone']);
    });

    test('urls and the first frame are the same for every tier', () => {
        assert.equal(BAKE_BASE, '/room/bake/');
        assert.equal(bakeUrl('x.ktx2'), '/room/bake/x.ktx2');
        assert.deepEqual(BAKE_FIRST_FRAME_URLS, { glb: `/room/bake/${BAKE_SHARED.glb.file}`, lightmap: `/room/bake/${BAKE_SHARED.firstLightmap}` });
        assert.equal(BAKE_FIRST_GLB, BAKE_SHARED.glb.file);
        assert.equal(BAKE_FIRST_LIGHTMAP, BAKE_SHARED.firstLightmap);
        assert.equal(BAKE_FIRST_BYTES, BAKE_TIERS.low.files.reduce((sum, f) => sum + (f.role === 'first-frame' ? f.bytes : 0), 0));
        for (const key of KEYS) {
            const firstFrame = BAKE_TIERS[key].files.filter((f) => f.role === 'first-frame').map((f) => f.file).sort();
            assert.deepEqual(firstFrame, [BAKE_SHARED.glb.file, BAKE_SHARED.firstLightmap].sort(), key);
        }
    });
});

describe('bake manifests against TIER_BUDGETS', () => {
    for (const key of KEYS) {
        const m = BAKE_TIERS[key];
        const budget = BAKE_BUDGETS[key];
        const tier = m.tier as QualityTier;
        const b = TIER_BUDGETS[tier];
        test(`${key}: first frame, draw calls, triangles, texture size, GPU`, () => {
            // firstFrameMB = the baked room's own first-frame bytes, uncompressed: glb + lm-rest-1024
            // + Basis transcoder js + wasm + the loaders' code (the planner's decision)
            const filesMB = m.files.filter((f) => f.role === 'first-frame').reduce((sum, f) => sum + f.bytes, 0) / 1e6;
            const code = budget.runtimeCodeBytes;
            const codeMB = (code.transcoderJs + code.transcoderWasm + code.loaders) / 1e6;
            assert.ok(Math.abs(filesMB - budget.firstFrameFilesMB) < 0.001, `files ${filesMB} vs ${budget.firstFrameFilesMB}`);
            assert.ok(Math.abs(codeMB - budget.runtimeCodeMB) < 0.001, `code ${codeMB} vs ${budget.runtimeCodeMB}`);
            assert.ok(Math.abs(filesMB + codeMB - budget.firstFrameTotalMB) < 0.002);
            assert.ok(budget.firstFrameTotalMB <= b.firstFrameMB, `first frame ${budget.firstFrameTotalMB} MB > ${b.firstFrameMB}`);
            assert.ok(budget.drawCalls <= b.maxDrawCalls);
            assert.equal(budget.drawCalls, BAKE_SHARED.glb.drawCalls);
            assert.ok(budget.triangles <= b.maxTriangles);
            assert.equal(budget.triangles, BAKE_SHARED.glb.triangles);
            assert.ok(budget.maxTexturePx <= b.maxTextureSize, `${budget.maxTexturePx} px > ${b.maxTextureSize}`);
            // Low runs on phones and desktops: hold it to the smaller (phone) budget
            const budgetMiB = textureBudgetBytes(tier, m.phone ?? true) / MIB;
            assert.ok(budget.gpuCheckedOn.length > 0);
            for (const cls of budget.gpuCheckedOn) {
                const gpu = budget.gpuMiB[cls as 'phone' | 'desktop' | 'etc2only'];
                assert.ok(gpu, `${key}: no GPU figure for ${cls}`);
                const peak = gpu.peak + budget.geometryMiB;
                assert.ok(peak <= budget.planStaticRoomGpuMiB, `${key} ${cls}: ${peak} MiB > plan ${budget.planStaticRoomGpuMiB}`);
                assert.ok(peak <= budgetMiB, `${key} ${cls}: ${peak} MiB > ${budgetMiB}`);
            }
        });
        test(`${key}: the pack's copy of TIER_BUDGETS still matches lib/room/tier`, () => {
            const t = budget.tierBudgets;
            assert.deepEqual(
                { textureMB: t.textureMB, textureMBPhone: t.textureMBPhone, maxTextureSize: t.maxTextureSize, firstFrameMB: t.firstFrameMB, maxDrawCalls: t.maxDrawCalls, maxTriangles: t.maxTriangles },
                { textureMB: b.textureMB, textureMBPhone: b.textureMBPhone, maxTextureSize: b.maxTextureSize, firstFrameMB: b.firstFrameMB, maxDrawCalls: b.maxDrawCalls, maxTriangles: b.maxTriangles },
            );
        });
    }

    test('Low has no upgrades and no flicker layers; Mid and High need ASTC or BPTC for theirs', () => {
        const low = BAKE_TIERS.low;
        assert.equal(low.upgrades.length, 0);
        assert.equal(low.lightmap.dyn, null);
        assert.equal(low.lightmap.rest, BAKE_SHARED.firstLightmap);
        for (const key of ['mid-phone', 'mid-desktop', 'high'] as const) {
            const m = BAKE_TIERS[key];
            assert.ok(m.lightmap.dyn, key);
            assert.deepEqual([...(m.lightmap.requiresAnyOf ?? [])].sort(), ['EXT_texture_compression_bptc', 'WEBGL_compressed_texture_astc']);
            assert.ok(m.upgrades.length > 0, key);
        }
    });

    test('every upgrade names a known slot, colour space and sampler, and a file the tier lists', () => {
        for (const key of KEYS) {
            const listed = new Set(BAKE_TIERS[key].files.map((f) => f.file));
            for (const u of BAKE_TIERS[key].upgrades) {
                assert.ok(u.slot in SLOT_PROPERTY, u.slot);
                assert.ok(['SRGBColorSpace', 'NoColorSpace'].includes(u.colorSpace), u.colorSpace);
                assert.ok(WRAPS.includes(u.sampler.wrapS) && WRAPS.includes(u.sampler.wrapT), `${u.file} wrap`);
                assert.ok(FILTERS.includes(u.sampler.minFilter) && FILTERS.includes(u.sampler.magFilter), `${u.file} filter`);
                assert.equal(u.sampler.flipY, false);
                assert.ok(listed.has(u.file), `${key}: ${u.file} not in files`);
                assert.ok(BAKE_SHARED.materials[u.material] !== undefined || u.material.length > 0);
            }
        }
    });

    test('the glb was packed from the posters on the walls today', () => {
        assert.equal(BAKE_SHARED.posters.atlasVersion, POSTER_ATLAS.version);
        assert.equal(BAKE_SHARED.posters.placements, POSTER_PLACEMENTS.length);
    });

    test('the glb lists its kept nodes and every part with bounds', () => {
        assert.deepEqual([...BAKE_SHARED.kept].sort(), ['shell.posters', 'shell.shutter.metal', 'shell.wall-front']);
        for (const kept of BAKE_SHARED.kept) assert.ok(BAKE_SHARED.parts.some((p) => p.node === kept && p.name === kept), kept);
        for (const part of BAKE_SHARED.parts) {
            assert.ok(part.replaces.length > 0, part.name);
            for (let i = 0; i < 3; i++) assert.ok(part.min[i] <= part.max[i], part.name);
        }
        const crate = BAKE_SHARED.parts.find((p) => p.name === 'crate.box');
        assert.ok(crate, 'crate.box');
    });
});

describe('bake files in public/', () => {
    test('every referenced file is in public/room/bake/ and matches the hash in its name', () => {
        const names = new Set([BAKE_SHARED.glb.file]);
        for (const key of KEYS) for (const f of BAKE_TIERS[key].files) names.add(f.file);
        for (const name of names) {
            const match = /^[a-z0-9-]+\.([0-9a-f]{10})\.(glb|ktx2)$/.exec(name);
            assert.ok(match, name);
            const bytes = fs.readFileSync(path.join(ROOT, 'public/room/bake', name));
            assert.equal(crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 10), match[1], name);
            for (const key of KEYS) {
                const listed = BAKE_TIERS[key].files.find((f) => f.file === name);
                if (listed) assert.equal(listed.bytes, bytes.length, `${key}: ${name} bytes`);
            }
        }
    });

    test("the transcoder is self-hosted under the installed three's version", () => {
        const version = JSON.parse(fs.readFileSync(path.join(ROOT, 'node_modules/three/package.json'), 'utf8')).version;
        assert.equal(BASIS_PATH, `/room/basis/${version}/`);
        for (const name of ['basis_transcoder.js', 'basis_transcoder.wasm']) {
            const ours = fs.readFileSync(path.join(ROOT, 'public', BASIS_PATH, name));
            const theirs = fs.readFileSync(path.join(ROOT, 'node_modules/three/examples/jsm/libs/basis', name));
            assert.ok(ours.equals(theirs), name);
        }
    });

    const source = path.join(ROOT, 'local-assets/room/blender/bake/out/site');
    test('sync-site.mjs --check: the site holds exactly the packed bake', { skip: fs.existsSync(source) ? false : 'no local-assets bake in this checkout' }, () => {
        const run = spawnSync(process.execPath, [path.join(ROOT, 'scripts/room/bake/sync-site.mjs'), '--check'], { cwd: ROOT, encoding: 'utf8' });
        assert.equal(run.status, 0, run.stdout + run.stderr);
    });
});
