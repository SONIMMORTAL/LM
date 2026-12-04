import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
    TIER_BUDGETS,
    decideTier,
    parseSavedDpr,
    parseSavedTier,
    rendererGuess,
    serializeSavedTier,
    stepDown,
    tierDpr,
    type TierInputs,
} from '../src/lib/room/tier.ts';

const DESKTOP: TierInputs = {
    webgl2: true,
    caveat: false,
    saveData: false,
    crashCount: 0,
    renderer: 'ANGLE (NVIDIA, NVIDIA GeForce GTX 1060 Direct3D11 vs_5_0 ps_5_0)',
    deviceMemory: 8,
    cores: 8,
    isPhone: false,
};
const tier = (overrides: Partial<TierInputs>) => decideTier({ ...DESKTOP, ...overrides }).tier;

describe('decideTier', () => {
    test('no canvas without WebGL2, on Save-Data, on a slow network, with software rendering', () => {
        assert.equal(tier({ webgl2: false }), '2d');
        assert.equal(tier({ saveData: true }), '2d');
        assert.equal(tier({ slowNetwork: true }), '2d');
        assert.equal(tier({ caveat: true }), '2d');
    });

    test('one crash drops to low, two to 2D', () => {
        assert.equal(tier({ crashCount: 1 }), 'low');
        assert.equal(tier({ crashCount: 2 }), '2d');
    });

    test('phones top out at mid', () => {
        assert.equal(tier({ isPhone: true, renderer: 'Apple M3 Pro' }), 'mid');
        assert.equal(tier({ isPhone: true, saved: 'high' }), 'mid');
        assert.equal(tier({ isPhone: true, override: 'high' }), 'mid');
        assert.equal(tier({ isPhone: true, renderer: 'Apple GPU' }), 'mid');
    });

    test('old integrated GPUs and small memory start low; big GPUs start high; few cores cap at mid', () => {
        assert.equal(tier({ renderer: 'ANGLE (Intel, Intel(R) UHD Graphics 620 Direct3D11 vs_5_0 ps_5_0)' }), 'low');
        assert.equal(tier({ renderer: 'Intel(R) HD Graphics 4000' }), 'low');
        assert.equal(tier({ renderer: 'ANGLE (Intel, Intel(R) Iris(R) Xe Graphics Direct3D11)' }), 'mid');
        assert.equal(tier({ renderer: 'Mali-G52 MC2' }), 'low');
        assert.equal(tier({ renderer: 'Adreno (TM) 540' }), 'low');
        assert.equal(tier({ renderer: 'Adreno (TM) 730' }), 'mid');
        assert.equal(tier({ deviceMemory: 2 }), 'low');
        assert.equal(tier({ renderer: 'Apple M3 Pro' }), 'high');
        assert.equal(tier({ renderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 4070 Direct3D11)' }), 'high');
        assert.equal(tier({ renderer: 'AMD Radeon RX 6700 XT' }), 'high');
        assert.equal(tier({ renderer: 'Apple M3 Pro', cores: 4 }), 'mid');
        assert.equal(tier({ renderer: null }), 'mid');
    });

    test('a saved tier beats the guess; the visitor’s own choice beats everything it can', () => {
        assert.equal(tier({ saved: 'low' }), 'low');
        assert.equal(tier({ renderer: 'Intel(R) HD Graphics 4000', override: 'high' }), 'high');
        assert.equal(tier({ saveData: true, override: 'low' }), 'low');
        assert.equal(tier({ override: '2d' }), '2d');
        assert.equal(tier({ override: '2d' }), '2d');
        assert.equal(tier({ override: 'auto', renderer: 'Apple M3 Pro' }), 'high');
        assert.equal(tier({ webgl2: false, override: 'high' }), '2d');
    });

    test('the crash guard still applies to a chosen tier (the ?quality= link reloads after a crash)', () => {
        assert.equal(tier({ crashCount: 1, override: 'high' }), 'low');
        assert.equal(tier({ crashCount: 1, override: 'low' }), 'low');
        assert.equal(tier({ crashCount: 2, override: 'mid' }), '2d');
    });
});

describe('rendererGuess', () => {
    test('unknown renderers get mid', () => {
        assert.equal(rendererGuess('Some New GPU 9000'), 'mid');
        assert.equal(rendererGuess('Google SwiftShader'), 'low');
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

    test('dpr never exceeds the screen and low stays at 1', () => {
        assert.deepEqual(tierDpr('low', 3), [1, 1]);
        assert.deepEqual(tierDpr('high', 3), [1, 2]);
        assert.deepEqual(tierDpr('high', 1), [1, 1]);
        assert.deepEqual(tierDpr('mid', 1), [1, 1]);
        assert.deepEqual(tierDpr('mid', 2), [1.25, 1.5]);
    });
});

describe('saved tier', () => {
    test('only counts for the GPU it was saved on', () => {
        const raw = serializeSavedTier('Apple M1', 'mid');
        assert.equal(parseSavedTier(raw, 'Apple M1'), 'mid');
        assert.equal(parseSavedTier(raw, 'Apple M2'), null);
        assert.equal(parseSavedTier('not json', 'Apple M1'), null);
        assert.equal(parseSavedTier(JSON.stringify({ renderer: 'Apple M1', tier: 'ultra' }), 'Apple M1'), null);
        assert.equal(parseSavedTier(null, 'Apple M1'), null);
    });

    test('the DPR ceilings come back only for the same GPU and tier', () => {
        const raw = serializeSavedTier('Apple M1', 'high', { still: 1.25, moving: 1 });
        assert.equal(parseSavedTier(raw, 'Apple M1'), 'high');
        assert.deepEqual(parseSavedDpr(raw, 'Apple M1', 'high'), { still: 1.25, moving: 1 });
        assert.equal(parseSavedDpr(raw, 'Apple M1', 'mid'), null);
        assert.equal(parseSavedDpr(raw, 'Apple M2', 'high'), null);
        assert.equal(parseSavedDpr(serializeSavedTier('Apple M1', 'high'), 'Apple M1', 'high'), null);
        assert.equal(parseSavedDpr(JSON.stringify({ renderer: 'Apple M1', tier: 'high', dpr: { still: 'x', moving: 1 } }), 'Apple M1', 'high'), null);
        assert.equal(parseSavedDpr('not json', 'Apple M1', 'high'), null);
    });
});
