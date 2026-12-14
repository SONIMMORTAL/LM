import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { CASHIER_BASE, CASHIER_MANIFEST } from '../src/lib/room/cashier/manifest.generated.ts';
import { CASHIER_MOVES } from '../src/lib/room/cashier/moves.generated.ts';
import { CASHIER } from '../src/lib/room/stations.ts';
import { TIER_BUDGETS } from '../src/lib/room/tier.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const DIR = path.join(ROOT, 'public', 'room', 'cashier');
const MIB = 1024 * 1024;

/** The packer's caps (scripts/room/cashier/pack.mjs): the download is the glb and one texture */
const CAPS = { glb: 350_000, 1024: 230_000, 512: 100_000 };

const entries = [
    { key: 'glb', ...CASHIER_MANIFEST.glb, cap: CAPS.glb, pattern: /^cashier\.([0-9a-f]{10})\.glb$/ },
    { key: '1024', ...CASHIER_MANIFEST.textures[1024], cap: CAPS[1024], pattern: /^cashier-1024\.([0-9a-f]{10})\.webp$/ },
    { key: '512', ...CASHIER_MANIFEST.textures[512], cap: CAPS[512], pattern: /^cashier-512\.([0-9a-f]{10})\.webp$/ },
];

describe('the cashier: packed files', () => {
    test('every file the manifest names is in public/room/cashier, named by its content, at the size it says, under its cap', () => {
        assert.equal(CASHIER_BASE, '/room/cashier/');
        for (const entry of entries) {
            const match = entry.pattern.exec(entry.file);
            assert.ok(match, entry.file);
            const bytes = fs.readFileSync(path.join(DIR, entry.file));
            assert.equal(bytes.length, entry.bytes, entry.file);
            assert.equal(crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 10), match[1], `${entry.file}: the name is its content hash`);
            assert.ok(entry.bytes <= entry.cap, `${entry.file}: ${entry.bytes} bytes over ${entry.cap}`);
        }
    });

    test('nothing else is in the folder but his second file, the moves (older hashes are deleted by the packer)', () => {
        // The moves glb has its own manifest and its own tests (room-cashier-moves.test.mts)
        assert.deepEqual(fs.readdirSync(DIR).sort(), [...entries.map((entry) => entry.file), CASHIER_MOVES.glb.file].sort());
    });

    test('the glb is a meshopt binary glTF with no image inside, and the textures are WebP', () => {
        const glb = fs.readFileSync(path.join(DIR, CASHIER_MANIFEST.glb.file));
        assert.equal(glb.toString('latin1', 0, 4), 'glTF');
        const jsonLength = glb.readUInt32LE(12);
        assert.equal(glb.toString('latin1', 16, 20), 'JSON');
        const json = JSON.parse(glb.toString('utf8', 20, 20 + jsonLength)) as {
            extensionsRequired?: string[];
            images?: unknown[];
            textures?: unknown[];
            skins: Array<{ joints: number[] }>;
            meshes: Array<{ primitives: Array<{ indices: number }> }>;
            accessors: Array<{ count: number }>;
            animations: Array<{ name: string; channels: Array<{ target: { path: string } }> }>;
            nodes: Array<{ name?: string }>;
        };
        assert.ok(json.extensionsRequired?.includes('EXT_meshopt_compression'));
        assert.equal(json.images?.length ?? 0, 0, 'the old texture (the wrong shoes) is not shipped');
        assert.equal(json.textures?.length ?? 0, 0);
        assert.equal(json.meshes.length, 1);
        assert.equal(json.meshes[0].primitives.length, 1);
        assert.equal(json.accessors[json.meshes[0].primitives[0].indices].count / 3, CASHIER_MANIFEST.triangles);
        assert.equal(json.skins.length, 1);
        assert.equal(json.skins[0].joints.length, CASHIER_MANIFEST.joints);
        assert.deepEqual(json.animations.map((animation) => animation.name).sort(), Object.keys(CASHIER_MANIFEST.clips).sort());
        for (const animation of json.animations) {
            assert.ok(!animation.channels.some((channel) => channel.target.path === 'scale'), `${animation.name}: no scale tracks`);
            assert.ok(animation.channels.filter((channel) => channel.target.path === 'translation').length <= 1, `${animation.name}: only the hips move`);
        }
        // The joints the scene turns and reads
        const names = json.skins[0].joints.map((index) => json.nodes[index].name);
        for (const joint of ['Hips', 'neck', 'Head', 'head_end', 'headfront', 'LeftShoulder', 'RightShoulder', 'LeftToeBase', 'RightToeBase']) assert.ok(names.includes(joint), joint);
        for (const size of [1024, 512] as const) {
            const webp = fs.readFileSync(path.join(DIR, CASHIER_MANIFEST.textures[size].file));
            assert.equal(webp.toString('latin1', 0, 4), 'RIFF');
            assert.equal(webp.toString('latin1', 8, 12), 'WEBP');
        }
    });

    test('six clips with their lengths, 12,256 triangles, 24 joints, 1.45 m tall', () => {
        assert.deepEqual(Object.keys(CASHIER_MANIFEST.clips).sort(), ['checkout', 'hip', 'idle', 'look', 'talk', 'walk']);
        for (const [name, clip] of Object.entries(CASHIER_MANIFEST.clips)) assert.ok(clip.duration > 1 && clip.duration < 8, `${name}: ${clip.duration} s`);
        assert.ok(Math.abs(CASHIER_MANIFEST.clips.talk.duration - 4.8) < 0.01, 'the talk clip is the 4.8 s shrug');
        assert.equal(CASHIER_MANIFEST.triangles, 12256);
        assert.equal(CASHIER_MANIFEST.joints, 24);
        assert.equal(CASHIER_MANIFEST.height, 1.45);
        assert.equal(CASHIER.height, CASHIER_MANIFEST.height);
        // The walk is in place: about a metre a cycle, a second a cycle
        assert.ok(CASHIER_MANIFEST.walk.cycleSeconds > 0.9 && CASHIER_MANIFEST.walk.cycleSeconds < 1.2);
        assert.ok(CASHIER_MANIFEST.walk.strideMetres > 0.9 && CASHIER_MANIFEST.walk.strideMetres < 1.15);
        assert.ok(Math.abs(CASHIER_MANIFEST.clips.walk.duration - CASHIER_MANIFEST.walk.cycleSeconds) < 1e-6);
        for (const hash of Object.values(CASHIER_MANIFEST.sources)) assert.match(hash, /^[0-9a-f]{64}$/);
    });

    test('he fits every tier: one draw call and his triangles under Low, his texture under each texture budget', () => {
        // Low desktop overview before him: 58 draw calls (59 for a returning visitor with discs), about 127.5k triangles
        assert.ok(59 + 1 <= TIER_BUDGETS.low.maxDrawCalls);
        assert.ok(127_500 + CASHIER_MANIFEST.triangles <= TIER_BUDGETS.low.maxTriangles);
        // RGBA8 with mipmaps: 1.33 MiB at 512, 5.33 MiB at 1024
        const gpu = (size: number) => (size * size * 4 * 4) / 3 / MIB;
        assert.ok(gpu(512) < 1.5 && gpu(1024) < 5.5);
        // The download: the glb and one texture, under half a megabyte
        assert.ok(CASHIER_MANIFEST.glb.bytes + CASHIER_MANIFEST.textures[1024].bytes < 500_000);
        assert.ok(CASHIER_MANIFEST.glb.bytes + CASHIER_MANIFEST.textures[512].bytes < 400_000);
    });

    test('the room serves the folder immutable, and nothing in the first-frame code imports his loader', () => {
        const config = fs.readFileSync(path.join(ROOT, 'next.config.ts'), 'utf8');
        assert.match(config, /'\/room\/cashier\/:path\*'/);
        // His scene component and his bubble are lazy chunks: the room's own modules only name them in import()
        const scene = fs.readFileSync(path.join(ROOT, 'src/components/room/scene/RoomScene.tsx'), 'utf8');
        // (the chunk is asked for by loadCashierChunk, so the scene is mounted only once it is in and the room is awake)
        assert.match(scene, /cashierChunk \?\?= softImport<ComponentType>\(\s*\(\) => import\("\.\/Cashier"\),/);
        assert.match(scene, /const Cashier = lazy\(loadCashierChunk\);/);
        assert.ok(!/from "\.\/Cashier"/.test(scene));
        const experience = fs.readFileSync(path.join(ROOT, 'src/components/room/RoomExperience.tsx'), 'utf8');
        assert.match(experience, /const CashierBubble = lazy\(\(\) =>\s*softImport<ComponentType>\(\s*\(\) => import\("\.\/hud\/CashierBubble"\)/);
        assert.ok(!/from "\.\/hud\/CashierBubble"/.test(experience));
        // Neither chunk is a plain lazy(import()): a failed download must not reach the room's error boundary (review finding 18)
        for (const source of [scene, experience]) assert.ok(!/lazy\(\(\) => import\("[^"]*Cashier[^"]*"\)/.test(source), 'his chunks go through softImport');
        assert.ok(!/cashier\/assets/.test(experience), 'the room ends him through cashier/lifecycle, not by importing his loader');
        const store = fs.readFileSync(path.join(ROOT, 'src/components/room/store.ts'), 'utf8');
        assert.ok(!/from "@\/lib\/room\/cashier"/.test(store), 'the store takes his line from cashier/line, not the routine');
    });
});
