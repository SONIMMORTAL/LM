import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { CASHIER_BASE, CASHIER_MANIFEST } from '../src/lib/room/cashier/manifest.generated.ts';
import { CASHIER_MOVES, type CashierMove } from '../src/lib/room/cashier/moves.generated.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const DIR = path.join(ROOT, 'public', 'room', 'cashier');

/** The packer's cap for the second file (scripts/room/cashier/moves.mjs) */
const CAP = 190_000;
/** Seconds, as the plan cut them: whole 30 fps frames */
const DURATIONS: Record<CashierMove, number> = {
    stroll: 125 / 30,
    groove: 100 / 30,
    scratch: 6.5,
    shrug: 2,
    dig: 185 / 30,
    sitDown: 112 / 30,
    sitIdle: 320 / 30,
    sitStretch: 2.5,
    standUp: 3.2,
};
const LOOPS: CashierMove[] = ['stroll', 'groove', 'sitIdle'];
const NAMES = Object.keys(DURATIONS) as CashierMove[];

interface Gltf {
    extensionsRequired?: string[];
    images?: unknown[];
    textures?: unknown[];
    materials?: unknown[];
    meshes?: unknown[];
    skins?: Array<{ joints: number[] }>;
    nodes: Array<{ name?: string }>;
    accessors: Array<{ count: number; max?: number[] }>;
    animations: Array<{ name: string; channels: Array<{ sampler: number; target: { node: number; path: string } }>; samplers: Array<{ input: number; output: number }> }>;
}

function readGltf(file: string): Gltf {
    const glb = fs.readFileSync(path.join(DIR, file));
    assert.equal(glb.toString('latin1', 0, 4), 'glTF');
    assert.equal(glb.toString('latin1', 16, 20), 'JSON');
    return JSON.parse(glb.toString('utf8', 20, 20 + glb.readUInt32LE(12))) as Gltf;
}

describe('the cashier: his second file, the moves', () => {
    test('the file is in public/room/cashier, named by its content, at the size the module says, under its cap', () => {
        assert.equal(CASHIER_BASE, '/room/cashier/');
        const match = /^cashier-moves\.([0-9a-f]{10})\.glb$/.exec(CASHIER_MOVES.glb.file);
        assert.ok(match, CASHIER_MOVES.glb.file);
        const bytes = fs.readFileSync(path.join(DIR, CASHIER_MOVES.glb.file));
        assert.equal(bytes.length, CASHIER_MOVES.glb.bytes);
        assert.equal(crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 10), match[1], 'the name is its content hash');
        assert.ok(bytes.length <= CAP, `${bytes.length} bytes over ${CAP}`);
        assert.equal(fs.readdirSync(DIR).filter((name) => name.startsWith('cashier-moves.')).length, 1, 'older hashes are deleted by the packer');
        assert.match(CASHIER_MOVES.sources['cashier-anims2.glb'], /^[0-9a-f]{64}$/);
    });

    test('it holds clips and joints and nothing else: no mesh, no skin, no material, no image (the old shoes are not shipped)', () => {
        const json = readGltf(CASHIER_MOVES.glb.file);
        assert.ok(json.extensionsRequired?.includes('EXT_meshopt_compression'));
        assert.equal(json.images?.length ?? 0, 0, 'the old texture (the wrong shoes) is not shipped');
        assert.equal(json.textures?.length ?? 0, 0);
        assert.equal(json.materials?.length ?? 0, 0);
        assert.equal(json.meshes?.length ?? 0, 0);
        assert.equal(json.skins?.length ?? 0, 0);
    });

    test('nine clips under the room\'s names, at the lengths they were cut to, on plain 30 fps keys', () => {
        const json = readGltf(CASHIER_MOVES.glb.file);
        assert.deepEqual(json.animations.map((animation) => animation.name).sort(), [...NAMES].sort());
        assert.deepEqual(Object.keys(CASHIER_MOVES.clips).sort(), [...NAMES].sort());
        for (const animation of json.animations) {
            const name = animation.name as CashierMove;
            const clip = CASHIER_MOVES.clips[name];
            assert.ok(Math.abs(clip.duration - DURATIONS[name]) < 1e-3, `${name}: ${clip.duration} s`);
            assert.equal(clip.loop, LOOPS.includes(name), `${name}: loop`);
            const frames = Math.round(DURATIONS[name] * 30) + 1;
            // One list of key times a clip, shared by all its tracks
            assert.equal(new Set(animation.samplers.map((sampler) => sampler.input)).size, 1, `${name}: one list of key times`);
            for (const sampler of animation.samplers) {
                assert.equal(json.accessors[sampler.input].count, frames, `${name}: ${frames} keys`);
                assert.equal(json.accessors[sampler.output].count, frames);
                assert.ok(Math.abs((json.accessors[sampler.input].max?.[0] ?? NaN) - clip.duration) < 1e-3, `${name}: its last key is at its length`);
            }
        }
        assert.equal(CASHIER_MOVES.sitStretchHold, 1);
        assert.ok(CASHIER_MOVES.sitStretchHold < CASHIER_MOVES.clips.sitStretch.duration);
    });

    test('every track turns a joint of the first file\'s skeleton (the clips bind by joint name); only the hips move', () => {
        const first = readGltf(CASHIER_MANIFEST.glb.file);
        const joints = new Set(first.skins![0].joints.map((index) => first.nodes[index].name));
        assert.equal(joints.size, CASHIER_MANIFEST.joints);
        const json = readGltf(CASHIER_MOVES.glb.file);
        for (const animation of json.animations) {
            // 22 joints turn (every joint but the two ends of the head) and the hips travel
            assert.equal(animation.channels.length, 23, `${animation.name}: 23 tracks`);
            const moved = animation.channels.filter((channel) => channel.target.path === 'translation');
            assert.equal(moved.length, 1);
            assert.equal(json.nodes[moved[0].target.node].name, 'Hips');
            const turned = new Set<string>();
            for (const channel of animation.channels) {
                const name = json.nodes[channel.target.node].name!;
                assert.ok(joints.has(name), `${animation.name}: ${name} is not a joint of the first file`);
                assert.notEqual(channel.target.path, 'scale');
                if (channel.target.path === 'rotation') turned.add(name);
            }
            assert.equal(turned.size, 22);
            assert.ok(!turned.has('head_end') && !turned.has('headfront'));
        }
        // No name is shared with the first file's clips: both sets go on one mixer
        for (const name of NAMES) assert.ok(!(name in CASHIER_MANIFEST.clips), name);
    });

    test('the stroll: three cycles in the clip, a short lazy stride, about half the walk\'s speed', () => {
        const { cycleSeconds, strideMetres } = CASHIER_MOVES.stroll;
        assert.ok(Math.abs(cycleSeconds * 3 - CASHIER_MOVES.clips.stroll.duration) < 1e-3, 'three cycles');
        assert.ok(Math.abs(strideMetres - 0.674) <= 0.03, `stride ${strideMetres} m`);
        const speed = strideMetres / cycleSeconds;
        const walk = CASHIER_MANIFEST.walk.strideMetres / CASHIER_MANIFEST.walk.cycleSeconds;
        assert.ok(speed > 0.45 && speed < 0.52, `${speed} m/s`);
        assert.ok(speed / walk > 0.45 && speed / walk < 0.55);
    });

    test('the measures the room places him by: a pelvis, two ankles and a stance for every clip', () => {
        for (const name of NAMES) {
            for (const end of ['start', 'end'] as const) {
                const pelvis = CASHIER_MOVES.pelvis[name][end];
                assert.equal(pelvis.length, 3);
                assert.ok(pelvis.every((value) => Number.isFinite(value) && Math.abs(value) < 1), `${name}.${end}`);
                for (const side of ['left', 'right'] as const) {
                    const ankle = CASHIER_MOVES.ankles[name][end][side];
                    assert.equal(ankle.length, 2);
                    assert.ok(ankle.every((value) => Number.isFinite(value) && Math.abs(value) < 0.6), `${name}.${end}.${side}`);
                }
                // His left foot is on his left (+x)
                assert.ok(CASHIER_MOVES.ankles[name][end].left[0] > CASHIER_MOVES.ankles[name][end].right[0], name);
            }
            assert.ok(Math.abs(CASHIER_MOVES.stance[name]) < 25, `${name}: stance ${CASHIER_MOVES.stance[name]} degrees`);
            assert.ok(Math.abs(CASHIER_MOVES.stanceMid[name]) < 25);
        }
        // A loop ends where it starts (no tick when it wraps)
        for (const name of LOOPS) {
            const { start, end } = CASHIER_MOVES.pelvis[name];
            assert.ok(Math.hypot(start[0] - end[0], start[1] - end[1], start[2] - end[2]) < 0.001, `${name}: the pelvis`);
            for (const side of ['left', 'right'] as const) {
                const a = CASHIER_MOVES.ankles[name].start[side];
                const b = CASHIER_MOVES.ankles[name].end[side];
                assert.ok(Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.001, `${name}: the ${side} ankle`);
            }
        }
    });

    test('sitting: his hips go from standing height to chair height and back, and every seated clip sits at chair height', () => {
        const { standing, seated } = CASHIER_MOVES.hips;
        assert.ok(Math.abs(standing - 0.7) < 0.02 && Math.abs(seated - 0.445) < 0.02, `${standing} to ${seated}`);
        assert.ok(Math.abs(CASHIER_MOVES.pelvis.sitDown.start[1] - standing) < 0.001);
        assert.ok(Math.abs(CASHIER_MOVES.pelvis.sitDown.end[1] - seated) < 0.001);
        for (const name of ['sitIdle', 'sitStretch'] as const) assert.ok(Math.abs(CASHIER_MOVES.pelvis[name].start[1] - seated) < 0.01, name);
        assert.ok(Math.abs(CASHIER_MOVES.pelvis.standUp.start[1] - seated) < 0.02);
        assert.ok(Math.abs(CASHIER_MOVES.pelvis.standUp.end[1] - standing) < 0.02);
        // Each sitting clip puts the pelvis somewhere else in his own frame: why the room holds the pelvis, not the root
        const apart = (a: readonly number[], b: readonly number[]) => Math.hypot(a[0] - b[0], a[2] - b[2]);
        assert.ok(apart(CASHIER_MOVES.pelvis.sitDown.end, CASHIER_MOVES.pelvis.sitIdle.start) > 0.1);
        assert.ok(apart(CASHIER_MOVES.pelvis.sitIdle.start, CASHIER_MOVES.pelvis.standUp.start) > 0.1);
        // What rests on the cushion is 14 to 17 cm under the joint; his back is 12 to 15 cm behind it
        for (const seat of Object.values(CASHIER_MOVES.seat)) {
            assert.ok(seat.hips - seat.under > 0.13 && seat.hips - seat.under < 0.18, `seat ${seat.under} under hips ${seat.hips}`);
            assert.ok(seat.backBehind > 0.11 && seat.backBehind < 0.16);
            assert.ok(Math.abs(seat.heelAhead) < 0.1);
        }
    });

    test('the bend-over is trimmed: his head stays up, and the module says how far his hands reach', () => {
        const dig = CASHIER_MOVES.dig;
        assert.ok(dig.headTopMin >= 0.75, `head top down to ${dig.headTopMin} m`);
        assert.ok(dig.wristAhead > 0.3 && dig.wristAhead < 0.5);
        assert.ok(dig.fingersAhead > dig.wristAhead && dig.fingersAhead < 0.65);
        // Further ahead of him there is less and less of him, and it is higher and higher
        let last = 0;
        for (const [ahead, lowest] of dig.lowestBeyond) {
            assert.ok(ahead >= 0.4 && ahead <= 0.7);
            if (lowest === null) continue;
            assert.ok(lowest >= last, `beyond ${ahead} m`);
            last = lowest;
        }
        assert.equal(dig.lowestBeyond[dig.lowestBeyond.length - 1][1], null, 'nothing of his is 0.7 m ahead');
    });

    test('the download: the moves come after he is in, and all his files stay under 665,000 bytes (Mid, High) and 552,000 (Low)', () => {
        const before = CASHIER_MANIFEST.glb.bytes + CASHIER_MANIFEST.textures[1024].bytes;
        assert.ok(before < 500_000, 'what is fetched before he appears has not grown');
        assert.ok(before + CASHIER_MOVES.glb.bytes <= 665_000);
        assert.ok(CASHIER_MANIFEST.glb.bytes + CASHIER_MANIFEST.textures[512].bytes + CASHIER_MOVES.glb.bytes <= 552_000);
    });
});
