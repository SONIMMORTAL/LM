import { beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { clearSavedTier, readTierMemory, rememberCrashAtHigh, saveTier } from '../src/components/room/saved-tier.ts';
import { CRASH_CAP_KEY, CRASH_CAP_MS, SAVED_TIER_KEY } from '../src/lib/room/tier.ts';

const store = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => void store.set(key, String(value)),
        removeItem: (key: string) => void store.delete(key),
    },
});

describe('saved tier migration (visitors stuck on 188f9a0’s automatic Low)', () => {
    beforeEach(() => store.clear());

    test('the Pro Max Safari’s stuck {"renderer":"Apple GPU","tier":"low"} is removed and the visit gets the default', () => {
        store.set(SAVED_TIER_KEY, JSON.stringify({ renderer: 'Apple GPU', tier: 'low' }));
        assert.deepEqual(readTierMemory('Apple GPU'), { saved: null, crashCapped: false, migrated: true });
        assert.equal(store.has(SAVED_TIER_KEY), false);
        // The next load: nothing left to migrate
        assert.deepEqual(readTierMemory('Apple GPU'), { saved: null, crashCapped: false, migrated: false });
    });

    test('the monitor’s saved DPR ceilings go too', () => {
        store.set(SAVED_TIER_KEY, JSON.stringify({ renderer: 'Apple GPU', tier: 'mid', dpr: { still: 1.25, moving: 0.75 } }));
        assert.equal(readTierMemory('Apple GPU').saved, null);
        assert.equal(store.has(SAVED_TIER_KEY), false);
    });

    test('a pick from the new menu sticks; Auto forgets it', () => {
        saveTier('Apple GPU', 'low');
        assert.deepEqual(readTierMemory('Apple GPU'), { saved: 'low', crashCapped: false, migrated: false });
        assert.equal(readTierMemory('Adreno (TM) 750').saved, null, 'only for the renderer it was picked on');
        assert.equal(store.has(SAVED_TIER_KEY), true, 'another renderer does not delete it');
        clearSavedTier();
        assert.equal(readTierMemory('Apple GPU').saved, null);
    });

    test('a crash at High is remembered until it expires; picking High clears it', () => {
        rememberCrashAtHigh('Apple GPU');
        assert.equal(readTierMemory('Apple GPU').crashCapped, true);
        saveTier('Apple GPU', 'high');
        assert.equal(readTierMemory('Apple GPU').crashCapped, false);
        assert.equal(store.has(CRASH_CAP_KEY), false);
        saveTier('Apple GPU', 'mid');
        rememberCrashAtHigh('Apple GPU');
        saveTier('Apple GPU', 'mid');
        assert.equal(readTierMemory('Apple GPU').crashCapped, true, 'picking Mid keeps it');
    });

    test('an expired crash record is removed', () => {
        store.set(CRASH_CAP_KEY, JSON.stringify({ v: 2, renderer: 'Apple GPU', tier: 'mid', source: 'crash', at: Date.now() - CRASH_CAP_MS - 1000 }));
        assert.equal(readTierMemory('Apple GPU').crashCapped, false);
        assert.equal(store.has(CRASH_CAP_KEY), false);
        store.set(CRASH_CAP_KEY, 'garbage');
        readTierMemory('Apple GPU');
        assert.equal(store.has(CRASH_CAP_KEY), false);
    });
});
