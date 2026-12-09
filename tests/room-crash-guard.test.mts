import { beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { cancelBoot, crashCount, markBoot, markLive, markStable } from '../src/components/room/crash-guard.ts';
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

/** What an iPhone on Auto gets, given the guard's count */
const tierFor = (count: number) => decideTier({ webgl2: true, caveat: false, saveData: false, crashCount: count, renderer: 'Apple GPU', isPhone: true }).tier;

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
});
