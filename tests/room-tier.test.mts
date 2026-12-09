import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
    CRASH_CAP_MS,
    TIER_BUDGETS,
    crashFallback,
    decideTier,
    isStaleSavedTier,
    parseCrashCap,
    parseSavedTier,
    serializeCrashCap,
    serializeSavedTier,
    stepDown,
    textureBudgetBytes,
    tierDpr,
    tierMovingDpr,
    tierSource,
    type TierInputs,
} from '../src/lib/room/tier.ts';

const DESKTOP: TierInputs = {
    webgl2: true,
    caveat: false,
    saveData: false,
    crashCount: 0,
    renderer: 'ANGLE (Intel, Intel(R) UHD Graphics 620 Direct3D11 vs_5_0 ps_5_0)',
    isPhone: false,
    autoStart: { tier: 'high', reason: 'desktop' },
};
const PRO_MAX: TierInputs = { ...DESKTOP, renderer: 'Apple GPU', isPhone: true, autoStart: { tier: 'high', reason: 'phone 440x956@3' } };
const IPHONE_13: TierInputs = { ...DESKTOP, renderer: 'Apple GPU', isPhone: true, autoStart: { tier: 'mid', reason: 'phone 390x844@3' } };
const OLD_ANDROID: TierInputs = { ...DESKTOP, renderer: 'Adreno (TM) 506', isPhone: true, autoStart: { tier: 'mid', reason: 'gpu: Adreno (TM) 506' } };
const decide = (base: TierInputs, overrides: Partial<TierInputs> = {}) => decideTier({ ...base, ...overrides });
const tier = (base: TierInputs, overrides: Partial<TierInputs> = {}) => decide(base, overrides).tier;

describe('decideTier: the owner’s Auto policy (2026-12-09)', () => {
    test('every desktop starts at High, even an old integrated GPU', () => {
        assert.equal(tier(DESKTOP), 'high');
        assert.equal(tier(DESKTOP, { renderer: 'Intel(R) HD Graphics 4000' }), 'high');
        assert.equal(decide(DESKTOP).reason, 'auto: desktop');
    });

    test('a high-end phone starts at High, every other phone at Mid', () => {
        assert.equal(tier(PRO_MAX), 'high');
        assert.equal(tier(IPHONE_13), 'mid');
        assert.equal(tier(OLD_ANDROID), 'mid');
        assert.equal(decide(PRO_MAX).reason, 'auto: phone 440x956@3');
    });

    test('Auto never starts a visit on Low: no memory, renderer or core rule picks it', () => {
        for (const base of [DESKTOP, PRO_MAX, IPHONE_13, OLD_ANDROID]) {
            assert.notEqual(tier(base), 'low');
            assert.notEqual(tier(base, { crashCapped: true }), 'low');
        }
        // Without a device verdict at all: desktops High, phones Mid
        assert.equal(tier(DESKTOP, { autoStart: null }), 'high');
        assert.equal(tier(OLD_ANDROID, { autoStart: null }), 'mid');
    });

    test('2D for no WebGL2 (software rendering counts), Save-Data and two dead loads; a slow network only keeps Auto at Mid', () => {
        assert.equal(tier(DESKTOP, { webgl2: false }), '2d');
        assert.equal(tier(DESKTOP, { caveat: true }), '2d');
        assert.equal(tier(DESKTOP, { renderer: 'Google SwiftShader' }), '2d');
        assert.equal(tier(PRO_MAX, { saveData: true }), '2d');
        assert.equal(tier(PRO_MAX, { crashCount: 2 }), '2d');
        // The owner's 2D list (2026-12-09) has no slow network: Mid, never Low, never 2D
        assert.equal(tier(PRO_MAX, { slowNetwork: true }), 'mid');
        assert.equal(tier(DESKTOP, { slowNetwork: true }), 'mid');
        assert.equal(tier(IPHONE_13, { slowNetwork: true }), 'mid');
        assert.match(decide(DESKTOP, { slowNetwork: true }).reason, /^auto: .*slow network$/);
        assert.equal(tier(PRO_MAX, { slowNetwork: true, saved: 'high' }), 'high');
    });

    test('a crash fallback holds for the rest of the tab session (the crash floor), picks included', () => {
        // load 1 at Mid died; load 2 fell back to Low and ran clean (the count went back to 0);
        // every later load in the tab stays at Low instead of booting Mid to die again
        assert.equal(tier(IPHONE_13, { crashFloor: 'low' }), 'low');
        assert.equal(decide(IPHONE_13, { crashFloor: 'low' }).reason, 'crash fallback: held at low this session');
        assert.equal(tierSource(decide(IPHONE_13, { crashFloor: 'low' }).reason), 'crash fallback');
        assert.equal(tier(PRO_MAX, { crashFloor: 'mid' }), 'mid');
        assert.equal(tier(DESKTOP, { crashFloor: 'mid' }), 'mid');
        assert.equal(tier(PRO_MAX, { crashFloor: 'mid', saved: 'high' }), 'mid');
        assert.equal(tier(PRO_MAX, { crashFloor: 'mid', override: 'high' }), 'mid');
        // A floor only ever lowers
        assert.equal(tier(IPHONE_13, { crashFloor: 'high' }), 'mid');
        assert.equal(tier(PRO_MAX, { crashFloor: 'mid', saved: 'low' }), 'low');
        // A second death this session still goes to 2D
        assert.equal(tier(IPHONE_13, { crashFloor: 'low', crashCount: 2 }), '2d');
        // and so does dying again on the Low a fallback put the tab on (that load had settled)
        assert.equal(tier(IPHONE_13, { crashFloor: 'low', crashCount: 1, crashedAt: 'low' }), '2d');
        // a floor at Mid (died at High) that dies again at Mid goes one more step, to Low
        assert.equal(tier(PRO_MAX, { crashFloor: 'mid', crashCount: 1, crashedAt: 'mid' }), 'low');
    });

    test('one dead load falls back one step from the tier it died at, for this session', () => {
        assert.equal(tier(PRO_MAX, { crashCount: 1, crashedAt: 'high' }), 'mid');
        assert.equal(tier(IPHONE_13, { crashCount: 1, crashedAt: 'mid' }), 'low');
        assert.equal(tier(DESKTOP, { crashCount: 1, crashedAt: 'high' }), 'mid');
        // The tier it died at, not where it started (the monitor had stepped it to Mid)
        assert.equal(tier(DESKTOP, { crashCount: 1, crashedAt: 'mid' }), 'low');
        // An old mark with no tier: one step below the device's start
        assert.equal(tier(PRO_MAX, { crashCount: 1 }), 'mid');
        assert.equal(tier(IPHONE_13, { crashCount: 1 }), 'low');
        assert.equal(decide(PRO_MAX, { crashCount: 1, crashedAt: 'high' }).reason, 'crash fallback: crashed at high');
        assert.equal(crashFallback('high'), 'mid');
        assert.equal(crashFallback('mid'), 'low');
        assert.equal(crashFallback('low'), 'low');
    });

    test('a remembered crash at High starts this device at Mid, never lower', () => {
        assert.equal(tier(PRO_MAX, { crashCapped: true }), 'mid');
        assert.equal(tier(DESKTOP, { crashCapped: true }), 'mid');
        assert.equal(tier(IPHONE_13, { crashCapped: true }), 'mid');
        assert.match(decide(PRO_MAX, { crashCapped: true }).reason, /^auto: .*crashed at high before$/);
    });

    test('the visitor’s pick (saved from the menu, or ?quality=) wins on every device, High on phones included', () => {
        assert.equal(tier(OLD_ANDROID, { saved: 'high' }), 'high');
        assert.equal(tier(IPHONE_13, { override: 'high' }), 'high');
        assert.equal(tier(PRO_MAX, { saved: 'low' }), 'low');
        assert.equal(decide(PRO_MAX, { saved: 'low' }).reason, 'menu: low');
        assert.equal(decide(PRO_MAX, { override: 'low' }).reason, 'chosen: low');
        // ?quality= beats the saved pick; ?quality=auto is Auto for that load (the pick stays saved)
        assert.equal(tier(PRO_MAX, { saved: 'low', override: 'mid' }), 'mid');
        assert.equal(tier(PRO_MAX, { saved: 'low', override: 'auto' }), 'high');
        assert.match(decide(PRO_MAX, { saved: 'low', override: 'auto' }).reason, /^auto: /);
        assert.equal(tier(DESKTOP, { saveData: true, override: 'low' }), 'low');
        assert.equal(tier(DESKTOP, { override: '2d' }), '2d');
        assert.equal(tier(DESKTOP, { webgl2: false, override: 'high' }), '2d');
        // A pick beats a remembered crash
        assert.equal(tier(PRO_MAX, { crashCapped: true, saved: 'high' }), 'high');
    });

    test('the crash guard still applies to a picked tier (a ?quality= link or a saved pick reloads after a crash)', () => {
        assert.equal(tier(DESKTOP, { crashCount: 1, override: 'high', crashedAt: 'high' }), 'mid');
        assert.equal(tier(DESKTOP, { crashCount: 1, saved: 'mid', crashedAt: 'mid' }), 'low');
        assert.equal(tier(DESKTOP, { crashCount: 1, override: 'low' }), 'low');
        assert.equal(tier(DESKTOP, { crashCount: 2, override: 'mid' }), '2d');
        assert.equal(tier(DESKTOP, { crashCount: 2, saved: 'low' }), '2d');
    });

    test('tierSource names where a tier came from, for the debug overlay', () => {
        assert.equal(tierSource(decide(PRO_MAX).reason), 'auto');
        assert.equal(tierSource(decide(PRO_MAX, { saved: 'low' }).reason), 'menu');
        assert.equal(tierSource(decide(PRO_MAX, { override: 'mid' }).reason), 'chosen');
        assert.equal(tierSource(decide(PRO_MAX, { crashCount: 1 }).reason), 'crash fallback');
        assert.equal(tierSource('context fallback: lost at mid'), 'context fallback');
        assert.equal(tierSource('runtime: slow frames at high'), 'runtime');
    });
});

describe('the ladder and budgets', () => {
    test('stepDown walks high → mid → low → 2d and stops', () => {
        assert.equal(stepDown('high'), 'mid');
        assert.equal(stepDown('mid'), 'low');
        assert.equal(stepDown('low'), '2d');
        assert.equal(stepDown('2d'), '2d');
    });

    test('budgets grow with the tier', () => {
        assert.ok(TIER_BUDGETS.low.maxDrawCalls <= 60);
        assert.ok(TIER_BUDGETS.low.maxDrawCalls < TIER_BUDGETS.mid.maxDrawCalls);
        assert.ok(TIER_BUDGETS.mid.maxDrawCalls < TIER_BUDGETS.high.maxDrawCalls);
        assert.equal(TIER_BUDGETS.low.antialias, false);
        assert.equal(TIER_BUDGETS.low.maxTextureSize, 1024);
    });

    test('texture budgets: Low phone 64, Mid phone 128, High phone 160 (measured 135 MiB on the full tour), desktops as before', () => {
        const MB = 1024 * 1024;
        assert.equal(textureBudgetBytes('low', true) / MB, 64);
        assert.equal(textureBudgetBytes('mid', true) / MB, 128);
        assert.equal(textureBudgetBytes('high', true) / MB, 160);
        assert.ok(135.0 <= textureBudgetBytes('high', true) / MB);
        assert.equal(textureBudgetBytes('low', false) / MB, 96);
        assert.equal(textureBudgetBytes('mid', false) / MB, 192);
        assert.equal(textureBudgetBytes('high', false) / MB, 384);
    });

    test('desktop dpr: never over the screen; Low stays at 1', () => {
        assert.deepEqual(tierDpr('low', 3), [1, 1]);
        assert.deepEqual(tierDpr('high', 3), [1, 2]);
        assert.deepEqual(tierDpr('high', 1), [1, 1]);
        assert.deepEqual(tierDpr('mid', 1), [1, 1]);
        assert.deepEqual(tierDpr('mid', 2), [1.25, 1.5]);
    });

    test('phone dpr: Mid up to 2 on a 3x screen, High 1.5 to 2 (never 3), Low never under 1', () => {
        assert.deepEqual(tierDpr('mid', 3, true), [1.25, 2]);
        assert.deepEqual(tierDpr('mid', 2.625, true), [1.25, 2]);
        assert.deepEqual(tierDpr('high', 3, true), [1.5, 2]);
        assert.deepEqual(tierDpr('high', 3.5, true), [1.5, 2]);
        assert.deepEqual(tierDpr('low', 3, true), [1, 1.5]);
        assert.deepEqual(tierDpr('mid', 2, true), [1.25, 2]);
        assert.deepEqual(tierDpr('mid', 1, true), [1, 1]);
        for (const t of ['low', 'mid', 'high'] as const) assert.ok(tierMovingDpr(t, true) >= 1, `${t} moves at DPR 1 or more on a phone`);
        assert.equal(tierMovingDpr('low', false), 0.75);
    });
});

describe('saved tier v2: only the visitor’s menu pick is remembered', () => {
    test('a v2 menu pick counts only for the renderer it was saved on', () => {
        const raw = serializeSavedTier('Apple GPU', 'low');
        assert.deepEqual(JSON.parse(raw), { v: 2, renderer: 'Apple GPU', tier: 'low', source: 'menu' });
        assert.equal(parseSavedTier(raw, 'Apple GPU'), 'low');
        assert.equal(parseSavedTier(raw, 'Apple M2'), null);
        assert.equal(parseSavedTier('not json', 'Apple GPU'), null);
        assert.equal(parseSavedTier(JSON.stringify({ v: 2, renderer: 'Apple GPU', tier: 'ultra', source: 'menu' }), 'Apple GPU'), null);
        assert.equal(parseSavedTier(JSON.stringify({ v: 2, renderer: 'Apple GPU', tier: 'low', source: 'runtime' }), 'Apple GPU'), null);
        assert.equal(parseSavedTier(null, 'Apple GPU'), null);
        assert.equal(isStaleSavedTier(raw), false);
        assert.equal(isStaleSavedTier(null), false);
    });

    test('everything 188f9a0 saved is stale: the automatic Low (with or without its DPR ceilings) and old menu picks alike', () => {
        const stuck = JSON.stringify({ renderer: 'Apple GPU', tier: 'low' });
        const monitor = JSON.stringify({ renderer: 'Apple GPU', tier: 'mid', dpr: { still: 1.5, moving: 0.75 } });
        for (const raw of [stuck, monitor, JSON.stringify({ renderer: 'X', tier: 'high' }), 'not json', 'null']) {
            assert.equal(isStaleSavedTier(raw), true, raw);
            assert.equal(parseSavedTier(raw, 'Apple GPU'), null, raw);
        }
    });

    test('a crash at High is remembered per renderer and expires', () => {
        const now = Date.UTC(2026, 11, 9);
        const raw = serializeCrashCap('Apple GPU', now);
        assert.deepEqual(JSON.parse(raw), { v: 2, renderer: 'Apple GPU', tier: 'mid', source: 'crash', at: now });
        assert.equal(parseCrashCap(raw, 'Apple GPU', now + 1000), true);
        assert.equal(parseCrashCap(raw, 'Apple GPU', now + CRASH_CAP_MS - 1), true);
        assert.equal(parseCrashCap(raw, 'Apple GPU', now + CRASH_CAP_MS), false);
        assert.equal(parseCrashCap(raw, 'Adreno (TM) 750', now + 1000), false);
        assert.equal(parseCrashCap(raw, 'Apple GPU', now - 1000), false, 'a clock set back does not keep it forever');
        assert.equal(parseCrashCap(JSON.stringify({ v: 2, renderer: 'Apple GPU', tier: 'low', source: 'crash', at: now }), 'Apple GPU', now), false, 'Low is never remembered');
        assert.equal(parseCrashCap('garbage', 'Apple GPU', now), false);
        assert.equal(parseCrashCap(null, 'Apple GPU', now), false);
    });
});
