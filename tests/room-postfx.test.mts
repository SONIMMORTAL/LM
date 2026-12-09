import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
    BLOOM_LEVELS,
    FilmGuard,
    bloomSizes,
    filmLookAvailable,
    filmLookOn,
    msaaSamples,
    parseFilmChoice,
    type FilmInputs,
} from '../src/components/room/materials/postfxPolicy.ts';

const HIGH_DESKTOP: FilmInputs = { tier: 'high', isPhone: false, supported: true, choice: 'auto', slow: false };

describe('film look: where it runs', () => {
    test('desktop Mid and High only; never Low or phones', () => {
        assert.equal(filmLookAvailable('high', false, true), true);
        assert.equal(filmLookAvailable('mid', false, null), true);
        assert.equal(filmLookAvailable('low', false, true), false);
        assert.equal(filmLookAvailable('mid', true, true), false);
        assert.equal(filmLookAvailable('high', true, true), false);
    });

    test('a GPU without half-float colour buffers never gets it', () => {
        assert.equal(filmLookAvailable('high', false, false), false);
        assert.equal(filmLookOn({ ...HIGH_DESKTOP, supported: false, choice: 'on' }), false);
    });

    test('Auto is on for High only, unless the guard found this GPU too slow', () => {
        assert.equal(filmLookOn(HIGH_DESKTOP), true);
        assert.equal(filmLookOn({ ...HIGH_DESKTOP, tier: 'mid' }), false);
        assert.equal(filmLookOn({ ...HIGH_DESKTOP, slow: true }), false);
    });

    test('a Mid desktop can switch it on from the menu', () => {
        assert.equal(filmLookOn({ ...HIGH_DESKTOP, tier: 'mid', choice: 'on' }), true);
    });

    test('an explicit choice wins over the guard, but not over Low or a phone', () => {
        assert.equal(filmLookOn({ ...HIGH_DESKTOP, slow: true, choice: 'on' }), true);
        assert.equal(filmLookOn({ ...HIGH_DESKTOP, choice: 'off' }), false);
        assert.equal(filmLookOn({ ...HIGH_DESKTOP, tier: 'low', choice: 'on' }), false);
        assert.equal(filmLookOn({ ...HIGH_DESKTOP, isPhone: true, choice: 'on' }), false);
    });

    test('parses only the three choices', () => {
        assert.equal(parseFilmChoice('on'), 'on');
        assert.equal(parseFilmChoice('off'), 'off');
        assert.equal(parseFilmChoice('auto'), 'auto');
        assert.equal(parseFilmChoice('1'), null);
        assert.equal(parseFilmChoice(null), null);
    });
});

describe('film look with the baked lighting', () => {
    const BAKED: FilmInputs = { ...HIGH_DESKTOP, baked: true };

    test('only High gets a post pass (the grade), phones included; Mid and Low get the ungraded look', () => {
        assert.equal(filmLookAvailable('high', false, true, true), true);
        assert.equal(filmLookAvailable('mid', false, true, true), false);
        assert.equal(filmLookAvailable('low', false, true, true), false);
        assert.equal(filmLookAvailable('high', true, true, true), true);
        assert.equal(filmLookAvailable('mid', true, true, true), false);
        assert.equal(filmLookOn({ ...BAKED, isPhone: true }), true);
        assert.equal(filmLookAvailable('high', false, false, true), false);
    });

    test('Auto turns the grade on for High; a Mid desktop cannot switch it on', () => {
        assert.equal(filmLookOn(BAKED), true);
        assert.equal(filmLookOn({ ...BAKED, tier: 'mid' }), false);
        assert.equal(filmLookOn({ ...BAKED, tier: 'mid', choice: 'on' }), false);
        assert.equal(filmLookOn({ ...BAKED, choice: 'off' }), false);
        assert.equal(filmLookOn({ ...BAKED, slow: true }), false);
    });

    test('live mode (?bake=0 or a fallback) keeps today\'s rules', () => {
        assert.equal(filmLookOn({ ...BAKED, baked: false, tier: 'mid', choice: 'on' }), true);
        assert.equal(filmLookAvailable('mid', false, true, false), true);
    });
});

describe('film look: buffers', () => {
    test('MSAA samples shrink as the half-float buffer grows', () => {
        assert.equal(msaaSamples('high', 1440 * 900), 4);
        assert.equal(msaaSamples('high', 1920 * 1080), 4);
        assert.equal(msaaSamples('high', 2880 * 1800), 2);
        assert.equal(msaaSamples('high', 5120 * 2880), 0);
        assert.equal(msaaSamples('mid', 2160 * 1350), 2);
        assert.equal(msaaSamples('mid', 2560 * 1600), 0);
        assert.equal(msaaSamples('low', 1280 * 720), 0);
    });

    test('a High phone gets 2 samples at most: its grade buffers stay under 64 MiB at DPR 2', () => {
        // iPhone 16 Pro Max at DPR 2: 880 × 1912; a flagship Android 412 × 915 at DPR 2: 824 × 1830
        for (const [w, h] of [[880, 1912], [824, 1830], [786, 1704]]) {
            const samples = msaaSamples('high', w * h, true);
            assert.equal(samples, 2);
            // RGBA16F colour (8 bytes) and 24-bit depth (4 bytes) per sample, measured 86.4 MiB at 4 samples
            const mib = (w * h * samples * (8 + 4)) / (1024 * 1024);
            assert.ok(mib <= 64, `${w}×${h}: ${mib.toFixed(1)} MiB`);
        }
        assert.equal(msaaSamples('high', 880 * 1912, false), 4, 'a desktop at that size keeps 4');
    });

    test('bloom levels halve down to 1/32 and never reach zero', () => {
        const sizes = bloomSizes(1440, 900);
        assert.equal(sizes.length, BLOOM_LEVELS);
        assert.deepEqual(sizes[0], [720, 450]);
        assert.deepEqual(sizes[4], [45, 28]);
        assert.deepEqual(bloomSizes(20, 3)[4], [1, 1]);
    });
});

describe('film look: the Auto guard', () => {
    /** Frames at `fps` for `ms`, starting at `start`; returns the end time and the last verdict */
    function run(guard: FilmGuard, start: number, ms: number, fps: number, continuous = true) {
        let now = start;
        let verdict = guard.state;
        const step = 1000 / fps;
        while (now < start + ms) {
            verdict = guard.frame(now, continuous);
            now += step;
        }
        return { now, verdict };
    }

    test('ignores frames that are not back to back', () => {
        const guard = new FilmGuard();
        const idle = run(guard, 0, 10_000, 20, false);
        assert.equal(idle.verdict, 'measuring');
        // 2.5 s of slow continuous frames is not yet the 3 s a verdict needs
        assert.equal(run(guard, idle.now, 2_500, 20).verdict, 'measuring');
    });

    test('ignores the warm-up after it starts', () => {
        const guard = new FilmGuard();
        // Slow from the first frame: the first 3 s don't count, so 4 s in there is no verdict yet
        assert.equal(run(guard, 0, 4_000, 20).verdict, 'measuring');
    });

    test('three seconds of continuous frames under 50 fps switches it off', () => {
        const guard = new FilmGuard();
        const idle = run(guard, 0, 3_000, 60, false);
        assert.equal(run(guard, idle.now, 3_400, 35).verdict, 'slow');
    });

    test('healthy samples settle it for good', () => {
        const guard = new FilmGuard();
        const idle = run(guard, 0, 3_000, 60, false);
        assert.equal(run(guard, idle.now, 10_000, 60).verdict, 'settled');
        // Once settled, a slow patch no longer counts
        assert.equal(run(guard, 20_000, 5_000, 20).verdict, 'settled');
    });

    test('a slow verdict records its fps; dismiss (a frame cap) keeps the look and stops measuring', () => {
        const guard = new FilmGuard();
        const idle = run(guard, 0, 3_000, 60, false);
        assert.equal(run(guard, idle.now, 3_400, 30).verdict, 'slow');
        assert.ok(Math.abs(guard.slowFps - 30) < 2);
        guard.dismiss();
        assert.equal(guard.state, 'settled');
        assert.equal(run(guard, 20_000, 5_000, 20).verdict, 'settled');
    });

    test('retry (the check got no cadence reading) measures again, twice, then keeps the look', () => {
        const guard = new FilmGuard();
        let t = run(guard, 0, 3_000, 60, false).now;
        for (let i = 0; i < 2; i++) {
            const slow = run(guard, t, 3_400, 30);
            assert.equal(slow.verdict, 'slow');
            guard.retry();
            assert.equal(guard.state, 'measuring');
            t = slow.now;
        }
        assert.equal(run(guard, t, 3_400, 30).verdict, 'slow');
        guard.retry();
        assert.equal(guard.state, 'settled');
    });

    test('a short hitch inside smooth motion is not a verdict', () => {
        const guard = new FilmGuard();
        const idle = run(guard, 0, 3_000, 60, false);
        const hitch = run(guard, idle.now, 500, 20);
        assert.notEqual(run(guard, hitch.now, 2_600, 60).verdict, 'slow');
    });
});
