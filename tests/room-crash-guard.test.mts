import { beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { cancelBoot, clearCrashFloor, CRASH_FLOOR_MS, crashCount, crashedTier, crashFloor, markBoot, markLive, markStable, noteTier, setCrashFloor } from '../src/components/room/crash-guard.ts';
import { decideTier } from '../src/lib/room/tier.ts';

/** sessionStorage for the guard: it survives the page dying, as the browser's does across a WebKit reload */
const store = new Map<string, string>();
Object.defineProperty(globalThis, 'sessionStorage', {
    configurable: true,
    value: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => void store.set(key, String(value)),
        removeItem: (key: string) => void store.delete(key),
    },
});

/** What an iPhone 13 (Auto starts it at Mid) gets, given the guard's count and the tier it noted */
const tierFor = (count: number) =>
    decideTier({ webgl2: true, caveat: false, saveData: false, crashCount: count, crashedAt: crashedTier(), renderer: 'Apple GPU', isPhone: true, autoStart: { tier: 'mid', reason: 'phone 390x844@3' } }).tier;
/** The same for an iPhone 16 Pro Max (Auto starts it at High) */
const proMaxFor = (count: number) =>
    decideTier({ webgl2: true, caveat: false, saveData: false, crashCount: count, crashedAt: crashedTier(), renderer: 'Apple GPU', isPhone: true, autoStart: { tier: 'high', reason: 'phone 440x956@3' } }).tier;

describe('crash guard', () => {
    beforeEach(() => store.clear());

    test('a boot that dies before it settles counts; one that settles is forgiven', () => {
        markBoot();
        assert.equal(crashCount(), 1); // killed mid-boot: the next load reads 1
        assert.equal(tierFor(crashCount()), 'low');
        markBoot();
        markStable();
        assert.equal(crashCount(), 0);
    });

    test('leaving or reloading before it settles takes the mark back', () => {
        markBoot();
        cancelBoot();
        assert.equal(crashCount(), 0);
    });

    test('a page killed while the settled room is on screen counts on the next load', () => {
        markBoot();
        markStable();
        markLive(true);
        // WebKit kills the page minutes in (paging the book): nothing runs, the mark stays up
        assert.equal(crashCount(), 1);
        assert.equal(tierFor(crashCount()), 'low');
        // The next load boots at Low: the kill now sits in the boot count, the live mark is down
        markBoot();
        assert.equal(store.get('loaf_room_live'), undefined);
        assert.equal(crashCount(), 2); // and if this boot dies too: 2D
        assert.equal(tierFor(crashCount()), '2d');
    });

    test('a clean end (leaving, a reload, the tab in the background) is no crash', () => {
        markBoot();
        markStable();
        markLive(true);
        markLive(false);
        assert.equal(crashCount(), 0);
        assert.equal(tierFor(crashCount()), 'mid');
    });

    test('a late kill, then a Low load that settles, then a clean reload: back to no count', () => {
        markBoot();
        markStable();
        markLive(true); // killed here
        markBoot(); // the Low load
        markStable();
        markLive(true);
        markLive(false); // reloaded cleanly
        assert.equal(crashCount(), 0);
    });

    test('a boot sent to the background (a call, an app switch) and dropped there is no crash', () => {
        markBoot('mid');
        // RoomGate: visibilitychange to hidden during the boot takes the mark back
        cancelBoot();
        // iOS discards the background tab: nothing more runs. The next load:
        assert.equal(crashCount(), 0);
        assert.equal(tierFor(crashCount()), 'mid');
    });

    test('a boot hidden and shown again counts again if it then dies on screen', () => {
        markBoot('mid');
        cancelBoot(); // hidden
        markBoot(); // shown again: the mark goes back up, the tier it noted stays
        assert.equal(crashCount(), 1);
        assert.equal(crashedTier(), 'mid');
        assert.equal(tierFor(crashCount()), 'low');
    });

    test('the fallback is one step from the tier the room died at, for this session', () => {
        markBoot('high');
        assert.equal(proMaxFor(crashCount()), 'mid'); // died at High: Mid
        store.clear();
        markBoot('high');
        noteTier('mid'); // the monitor stepped it down in the visit, then it died
        assert.equal(proMaxFor(crashCount()), 'low');
        // A fresh session (a new tab) starts at the device's default again
        store.clear();
        assert.equal(proMaxFor(crashCount()), 'high');
    });

    test('a phone that dies at Mid stays at Low for the tab session, not one load (review 2026-12-09)', () => {
        /** One load the way RoomGate runs it: decide, keep a crash fallback as the floor, boot */
        const load = (dies: boolean) => {
            const d = decideTier({ webgl2: true, caveat: false, saveData: false, crashCount: crashCount(), crashedAt: crashedTier(), crashFloor: crashFloor(), renderer: 'Apple GPU', isPhone: true, autoStart: { tier: 'mid', reason: 'phone 390x844@3' } });
            if (d.reason.startsWith('crash fallback: crashed at') && d.tier !== '2d') setCrashFloor(d.tier);
            if (d.tier === '2d') return d.tier;
            markBoot(d.tier);
            markStable();
            markLive(true);
            if (!dies) markLive(false); // pagehide on a reload or leaving
            return d.tier;
        };
        const tiers = [load(true), load(false), load(false), load(false)];
        assert.deepEqual(tiers, ['mid', 'low', 'low', 'low']);
        // Low dying twice in a row still breaks the loop with 2D
        store.clear();
        assert.deepEqual([load(true), load(true), load(true)], ['mid', 'low', '2d']);
    });

    test('the crash floor expires, and a menu pick clears it', () => {
        setCrashFloor('low', 1_000);
        assert.equal(crashFloor(1_000 + CRASH_FLOOR_MS - 1), 'low');
        assert.equal(crashFloor(1_000 + CRASH_FLOOR_MS), null);
        setCrashFloor('mid');
        assert.equal(crashFloor(), 'mid');
        clearCrashFloor();
        assert.equal(crashFloor(), null);
    });
});
