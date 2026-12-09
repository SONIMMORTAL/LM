import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
    STEREO_SCREEN_LOOP,
    STEREO_SCREEN_LOOP_SMALL,
    STEREO_SCREEN_STILL,
    screenLightFrom,
    stereoScreenMayLoad,
    stereoScreenPicture,
    stereoScreenShouldPlay,
    type ScreenPictureInputs,
} from '../src/components/room/scene/stereoScreenPolicy.ts';
import { ANCHORS, PHONE_MAP_POSE, ROOM, WALL_SCREEN, fovFor, wallScreenBounds, type Vec3 } from '../src/lib/room/stations.ts';

const ROOT = path.resolve(import.meta.dirname, '..');

/** An MP4's top-level boxes, in file order, with their bytes */
function topLevelBoxes(file: string): Array<{ type: string; data: Buffer }> {
    const data = fs.readFileSync(file);
    const boxes: Array<{ type: string; data: Buffer }> = [];
    for (let at = 0; at + 8 <= data.length; ) {
        let size = data.readUInt32BE(at);
        if (size === 1) size = Number(data.readBigUInt64BE(at + 8));
        else if (size === 0) size = data.length - at;
        if (size < 8) break;
        boxes.push({ type: data.toString('latin1', at + 4, at + 8), data: data.subarray(at, at + size) });
        at += size;
    }
    return boxes;
}

const HIGH_DESKTOP: ScreenPictureInputs = { tier: 'high', isPhone: false, reducedMotion: false, saveData: false, slowNetwork: false };

describe('wall screen: which picture', () => {
    test('High desktop gets the 568 px loop; Mid and phones the 426 px one', () => {
        assert.equal(stereoScreenPicture(HIGH_DESKTOP).video, STEREO_SCREEN_LOOP);
        assert.equal(stereoScreenPicture({ ...HIGH_DESKTOP, tier: 'mid' }).video, STEREO_SCREEN_LOOP_SMALL);
        assert.equal(stereoScreenPicture({ ...HIGH_DESKTOP, tier: 'mid', isPhone: true }).video, STEREO_SCREEN_LOOP_SMALL);
        // Phones are capped at Mid, but a High phone would still get the small one
        assert.equal(stereoScreenPicture({ ...HIGH_DESKTOP, isPhone: true }).video, STEREO_SCREEN_LOOP_SMALL);
    });

    test('Low, reduced motion, Save-Data and a slow connection get the still and no video at all', () => {
        for (const inputs of [
            { ...HIGH_DESKTOP, tier: 'low' as const },
            { ...HIGH_DESKTOP, tier: 'low' as const, isPhone: true },
            { ...HIGH_DESKTOP, reducedMotion: true },
            { ...HIGH_DESKTOP, tier: 'mid' as const, isPhone: true, reducedMotion: true },
            { ...HIGH_DESKTOP, saveData: true },
            { ...HIGH_DESKTOP, tier: 'mid' as const, saveData: true },
            { ...HIGH_DESKTOP, slowNetwork: true },
        ]) {
            const picture = stereoScreenPicture(inputs);
            assert.equal(picture.video, null, picture.reason);
            assert.equal(picture.still, STEREO_SCREEN_STILL);
        }
    });

    test('the still always comes first', () => {
        for (const tier of ['low', 'mid', 'high'] as const) {
            for (const isPhone of [false, true]) assert.equal(stereoScreenPicture({ ...HIGH_DESKTOP, tier, isPhone }).still, STEREO_SCREEN_STILL);
        }
    });

    test('the files it names are in public/room, small, and the loops start playing before they finish loading', () => {
        // Under these the clip stays a light load next to the room's own (a 28 KB still, 780 and 340 KB loops)
        const budgets: Array<[string, number]> = [
            [STEREO_SCREEN_STILL, 64 * 1024],
            [STEREO_SCREEN_LOOP, 1024 * 1024],
            [STEREO_SCREEN_LOOP_SMALL, 512 * 1024],
        ];
        for (const [url, budget] of budgets) {
            assert.match(url, /^\/room\/stereo-screen-[\w-]+\.(webp|mp4)$/);
            const file = path.join(ROOT, 'public', url);
            assert.ok(fs.existsSync(file), `${url} is in public/`);
            const size = fs.statSync(file).size;
            assert.ok(size > 1024 && size <= budget, `${url}: ${Math.round(size / 1024)} KB (budget ${budget / 1024} KB)`);
            if (!url.endsWith('.mp4')) continue;
            // Fast start: the index (moov) before the frames (mdat), so playback needn't wait for the whole file
            const boxes = topLevelBoxes(file);
            const types = boxes.map((box) => box.type);
            assert.ok(types.includes('moov') && types.includes('mdat') && types.indexOf('moov') < types.indexOf('mdat'), `${url}: ${types.join(' ')}`);
            // Video only: one track, a video handler and no sound one (the clip is muted anyway)
            const moov = boxes.find((box) => box.type === 'moov')!.data;
            assert.ok(moov.includes(Buffer.from('hdlr')) && moov.includes(Buffer.from('vide')), `${url} has a video track`);
            assert.ok(!moov.includes(Buffer.from('soun')), `${url} has no audio track`);
        }
    });
});

describe('wall screen: when the clip loads and plays', () => {
    test('nothing loads until the room is on screen', () => {
        assert.equal(stereoScreenMayLoad({ ready: false, introDone: true, station: 'overview' }), false);
        assert.equal(stereoScreenMayLoad({ ready: true, introDone: false, station: 'overview' }), false);
        assert.equal(stereoScreenMayLoad({ ready: true, introDone: true, station: 'entrance' }), false);
        // A deep link is past the entrance before P0 is ready: still waits for ready
        assert.equal(stereoScreenMayLoad({ ready: false, introDone: true, station: 'stereo' }), false);
        assert.equal(stereoScreenMayLoad({ ready: true, introDone: true, station: 'overview' }), true);
        assert.equal(stereoScreenMayLoad({ ready: true, introDone: true, station: 'table' }), true);
    });

    test('it plays only in view, awake, drawing and visible', () => {
        const awake = { onCamera: true, renderPaused: false, asleep: false, hidden: false };
        assert.equal(stereoScreenShouldPlay(awake), true);
        assert.equal(stereoScreenShouldPlay({ ...awake, onCamera: false }), false);
        assert.equal(stereoScreenShouldPlay({ ...awake, renderPaused: true }), false);
        assert.equal(stereoScreenShouldPlay({ ...awake, asleep: true }), false);
        assert.equal(stereoScreenShouldPlay({ ...awake, hidden: true }), false);
    });
});

describe('wall screen: the light it throws', () => {
    test('a frame like the still gives the still\'s level; a dark one is clamped, a bright one capped', () => {
        const reference = 0.0732;
        const still = screenLightFrom(0.094, 0.07, 0.048, reference);
        assert.ok(Math.abs(still.level - (0.2126 * 0.094 + 0.7152 * 0.07 + 0.0722 * 0.048) / reference) < 1e-9);
        assert.equal(still.r, 1);
        assert.ok(still.g < 1 && still.b < still.g);
        assert.equal(screenLightFrom(0, 0, 0, reference).level, 0.45);
        assert.equal(screenLightFrom(1, 1, 1, reference).level, 1.6);
    });

    test('a saturated frame tints the light without painting it: every channel keeps at least 0.15', () => {
        const red = screenLightFrom(0.5, 0, 0, 0.0732);
        assert.equal(red.r, 1);
        assert.ok(Math.abs(red.g - 0.15) < 1e-9 && Math.abs(red.b - 0.15) < 1e-9);
        const grey = screenLightFrom(0.2, 0.2, 0.2, 0.0732);
        assert.deepEqual([grey.r, grey.g, grey.b], [1, 1, 1]);
    });
});

describe('wall screen: where it hangs', () => {
    test('a 16:9 picture centred over the stereo, inside the posters\' keep-out round the old neon panel', () => {
        const { picture } = WALL_SCREEN;
        assert.ok(Math.abs(picture.width / picture.height - 16 / 9) < 1e-6);
        assert.equal(WALL_SCREEN.centre[0], ANCHORS.stereoUnit[0]);
        const b = wallScreenBounds();
        // scripts/room/posters-layout "neon-panel": back wall along [-0.95, 0.95], v [1.88, 2.86]
        assert.ok(b.left >= -0.95 && b.right <= 0.95, `x ${b.left}…${b.right}`);
        assert.ok(b.bottom >= 1.88 && b.top <= 2.86, `y ${b.bottom}…${b.top}`);
        // Under the steel pipe along the back wall (2.93 m, 5.5 cm round) and clear over the speakers (1.15 m)
        assert.ok(b.top < 2.93 - 0.055);
        assert.ok(b.bottom > 1.15 + 0.5);
    });

    test('off the wall by its mount, the glass in front of the panel', () => {
        assert.ok(WALL_SCREEN.glassZ > ROOM.min[2] + WALL_SCREEN.standoff);
        assert.ok(WALL_SCREEN.glassZ - ROOM.min[2] < 0.08, 'a slim set, not a box');
    });

    test('the phone overview shows the whole screen under the top bar', () => {
        // Portrait 390 × 844 at the phone's field of view (stations fovFor)
        const aspect = 390 / 844;
        const tanV = Math.tan((fovFor(true, aspect) * Math.PI) / 360);
        const tanH = tanV * aspect;
        const [px, py, pz] = PHONE_MAP_POSE.position;
        const [tx, ty, tz] = PHONE_MAP_POSE.target;
        const f = [tx - px, ty - py, tz - pz];
        const fl = Math.hypot(f[0], f[1], f[2]);
        const forward = f.map((v) => v / fl);
        const rl = Math.hypot(forward[2], forward[0]);
        const right = [-forward[2] / rl, 0, forward[0] / rl];
        const up = [right[1] * forward[2] - right[2] * forward[1], right[2] * forward[0] - right[0] * forward[2], right[0] * forward[1] - right[1] * forward[0]];
        const ndc = ([x, y, z]: Vec3) => {
            const d = [x - px, y - py, z - pz];
            const depth = d[0] * forward[0] + d[1] * forward[1] + d[2] * forward[2];
            return [(d[0] * right[0] + d[1] * right[1] + d[2] * right[2]) / depth / tanH, (d[0] * up[0] + d[1] * up[1] + d[2] * up[2]) / depth / tanV];
        };
        const b = wallScreenBounds();
        const z = WALL_SCREEN.glassZ;
        for (const corner of [[b.left, b.top, z], [b.right, b.top, z], [b.right, b.bottom, z], [b.left, b.bottom, z]] as Vec3[]) {
            const [x, y] = ndc(corner);
            assert.ok(Math.abs(x) < 0.94, `x ${x}`);
            // The phone's top bar ends about 60 px down (NDC 0.86); keep the set a little under it
            assert.ok(y < 0.8 && y > -0.6, `y ${y}`);
        }
        // The pendant bulb over the table (and the bright core of its halo, ~0.15 m) is seen above the set, not in front of it
        const [, screenTop] = ndc([0, b.top, z]);
        const [, bulbBottom] = ndc([ANCHORS.pendant[0], ANCHORS.pendant[1] - 0.15, ANCHORS.pendant[2]]);
        assert.ok(bulbBottom > screenTop, `bulb ${bulbBottom} vs screen top ${screenTop}`);
        // The stereo and the coffee table stay in the picture too, above the dock (bottom ~12%)
        assert.ok(ndc([0, ANCHORS.stereoUnit[1], ANCHORS.stereoUnit[2]])[1] > -0.76);
        assert.ok(ndc([ANCHORS.table[0], ANCHORS.table[1], ANCHORS.table[2]])[1] > -0.76);
    });
});
