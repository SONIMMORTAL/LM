import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { CASHIER_AWAKE_LOW, CASHIER_AWAKE_MS, CASHIER_IDLE_FPS, cashierAwakeLeft, cashierAwakeMs, cashierFps } from '../src/lib/room/cashier/pace.ts';
import { TIER_BUDGETS, ambientFps, type QualityTier } from '../src/lib/room/tier.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const TIERS: QualityTier[] = ['low', 'mid', 'high'];

describe("the cashier's pace: how often he asks for a frame", () => {
    test('the table: moving at the tier\'s own ambient rate, idling at 30 on a desktop, 20 on a phone, 15 on Low', () => {
        const table: Array<[QualityTier, boolean, boolean, number]> = [
            ['high', false, true, 60],
            ['high', false, false, 30],
            ['mid', false, true, 60],
            ['mid', false, false, 30],
            ['high', true, true, 30],
            ['high', true, false, 20],
            ['mid', true, true, 30],
            ['mid', true, false, 20],
            ['low', false, true, 30],
            ['low', false, false, 15],
            ['low', true, true, 30],
            ['low', true, false, 15],
        ];
        for (const [tier, isPhone, moving, fps] of table) assert.equal(cashierFps(tier, isPhone, moving), fps, `${tier} ${isPhone ? 'phone' : 'desktop'} ${moving ? 'moving' : 'idling'}`);
        assert.deepEqual({ ...CASHIER_IDLE_FPS }, { desktop: 30, phone: 20, low: 15 });
    });

    test('he never asks for more than the tier\'s own ambient rate, and never for less idling than moving allows', () => {
        for (const tier of TIERS) {
            for (const isPhone of [false, true]) {
                assert.equal(cashierFps(tier, isPhone, true), ambientFps(tier, isPhone));
                assert.ok(cashierFps(tier, isPhone, false) <= cashierFps(tier, isPhone, true));
                assert.ok(cashierFps(tier, isPhone, false) >= 15);
            }
        }
    });
});

describe("the cashier's awake window", () => {
    test('one dial: 120 s after the visitor\'s last touch, and Low keeps half of it', () => {
        assert.equal(CASHIER_AWAKE_MS, 120_000);
        assert.equal(CASHIER_AWAKE_LOW, 0.5);
        assert.equal(cashierAwakeMs('high'), 120_000);
        assert.equal(cashierAwakeMs('mid'), 120_000);
        assert.equal(cashierAwakeMs('low'), 60_000);
        assert.equal(cashierAwakeMs('low', 200_000), 100_000);
    });

    test('never shorter than the room\'s own sleep timer', () => {
        for (const tier of TIERS) {
            assert.equal(cashierAwakeMs(tier, 1000), TIER_BUDGETS[tier].sleepAfterMs);
            assert.equal(cashierAwakeMs(tier, 0), TIER_BUDGETS[tier].sleepAfterMs);
            assert.ok(cashierAwakeMs(tier) >= TIER_BUDGETS[tier].sleepAfterMs);
        }
        // Low's own 15 s back: a share of 0.125 of the dial
        assert.equal(Math.max(TIER_BUDGETS.low.sleepAfterMs, CASHIER_AWAKE_MS * 0.125), 15_000);
    });

    test('"never" passes through on every tier, Low included', () => {
        for (const tier of TIERS) {
            assert.equal(cashierAwakeMs(tier, Number.POSITIVE_INFINITY), Number.POSITIVE_INFINITY);
            assert.equal(cashierAwakeLeft(tier, 0, Number.POSITIVE_INFINITY), Number.POSITIVE_INFINITY);
            assert.equal(cashierAwakeLeft(tier, 9e9, Number.POSITIVE_INFINITY), Number.POSITIVE_INFINITY);
        }
    });

    test('what is left of it: seconds, counted from the visitor\'s last touch, never below nothing', () => {
        assert.equal(cashierAwakeLeft('high', 0), 120);
        assert.equal(cashierAwakeLeft('high', 30_000), 90);
        assert.equal(cashierAwakeLeft('high', 120_000), 0);
        assert.equal(cashierAwakeLeft('high', 500_000), 0);
        assert.equal(cashierAwakeLeft('low', 0), 60);
        assert.equal(cashierAwakeLeft('low', 45_000), 15);
        assert.equal(cashierAwakeLeft('mid', 10_000, 40_000), 30);
    });
});

describe("the room's clock and the cashier", () => {
    // (Ticker and the scene need a browser: their rules are read as text)
    const ticker = fs.readFileSync(path.join(ROOT, 'src/components/room/scene/Ticker.tsx'), 'utf8');
    const scene = fs.readFileSync(path.join(ROOT, 'src/components/room/scene/Cashier.tsx'), 'utf8');
    const pace = fs.readFileSync(path.join(ROOT, 'src/components/room/scene/pace.ts'), 'utf8');

    test('the sleep timer is the longer of the tier\'s own and the hold, waits for a move under way, and never sets a timeout of "never"', () => {
        assert.match(ticker, /Math\.max\(TIER_BUDGETS\[useRoomStore\.getState\(\)\.tier\]\.sleepAfterMs, awakeHoldMs\(\)\)/);
        assert.match(ticker, /midMove\(\) && idle < until \+ SLEEP_GRACE_MS/);
        assert.match(ticker, /const SLEEP_GRACE_MS = 16_000;/);
        assert.match(ticker, /if \(Number\.isFinite\(ms\)\) timer = setTimeout\(check, Math\.min\(LONGEST_TIMEOUT_MS/);
        // Asleep is asleep: the clock runs only while the room is awake, whoever asked for what
        assert.match(ticker, /paceFps\(\) > 0 && !state\.renderPaused && !state\.asleep && state\.ready/);
    });

    test('a pace of 50 or more is drawn every frame from inside R3F\'s loop, never asleep or paused; a store change of nothing but his slice draws nothing asleep', () => {
        assert.match(ticker, /const EVERY_FRAME_FPS = 50;/);
        assert.match(ticker, /if \(ambientHeld \|\| paceFps\(\) < EVERY_FRAME_FPS\) return;/);
        assert.match(ticker, /if \(state\.renderPaused \|\| state\.asleep \|\| !state\.ready\) return;/);
        assert.match(ticker, /else if \(!state\.renderPaused && !\(state\.asleep && previous\.asleep && onlyCashier\(state, previous\)\)\) invalidate\(\);/);
    });

    test('past the room\'s own sleep time the clock runs at his pace alone', () => {
        assert.match(ticker, /const held = pace > 0 && idleMs\(performance\.now\(\)\) >= TIER_BUDGETS\[state\.tier\]\.sleepAfterMs;/);
        assert.match(ticker, /const rate = held \? pace : Math\.max\(ambient, pace\);/);
    });

    test('he never invalidates the canvas for his own frames and never marks himself continuous', () => {
        assert.ok(!scene.includes('setContinuous'), 'the runtime monitor must never read his pace as a slow GPU');
        // His frames come from the room's clock: the frame loop itself asks for one only to finish the first fade-in
        // (the frame's work is frameStep, called from the useFrame inside a try: an error takes him out, not the room's loop)
        const loop = scene.slice(scene.indexOf('const frameStep = '), scene.indexOf('// ── ?debug=room'));
        assert.ok(loop.includes('useFrame((three, delta) => {') && /try \{\s*frameStep\(/.test(loop));
        assert.equal(loop.split('three.invalidate()').length - 1, 1);
        assert.match(loop, /if \(rt\.fade < 1\) three\.invalidate\(\);/);
        // …and he sets all three of his asks together, and takes them all back when he leaves
        assert.match(scene, /setPace\("cashier", paced \? cashierFps\(store\.tier, store\.isPhone, cashierMoving\(state\)\) : 0\);/);
        assert.match(scene, /setAwakeHold\("cashier", inPicture \? cashierAwakeMs\(store\.tier, rt\.awake \?\? CASHIER_AWAKE_MS\) : 0\);/);
        assert.match(scene, /setMidMove\("cashier", rt\.alive && cashierMoving\(state\)\);/);
        const cleanup = scene.slice(scene.indexOf('// He asks nothing more of the room\'s clock'));
        for (const call of ['setPace("cashier", 0)', 'setAwakeHold("cashier", 0)', 'setMidMove("cashier", false)']) assert.ok(cleanup.includes(call), call);
    });

    test('still (reduced motion), asleep or paused he is not alive: no pace, no hold, no mid-move', () => {
        assert.match(scene, /rt\.alive = state\.phase !== "absent" && !state\.frozen && !state\.still && !rt\.hold && !cancelled;/);
        assert.match(scene, /const inPicture = rt\.alive && seen\(store\);/);
        assert.match(scene, /return state\.reducedMotion;/);
    });

    test('the pace module is plain state: nothing in it draws, sets a timer or touches the store', () => {
        for (const banned of ['setTimeout', 'setInterval', 'requestAnimationFrame', 'invalidate', 'useRoomStore', 'generated']) assert.ok(!pace.includes(banned), banned);
    });
});
