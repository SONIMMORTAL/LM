import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { sharedResource, swapToCurrent } from '../src/lib/room/shared-resource.ts';

function counter() {
    let made = 0;
    const dropped: number[] = [];
    const shared = sharedResource(
        () => ({ id: ++made }),
        (value) => dropped.push(value.id)
    );
    return { shared, dropped, made: () => made };
}

describe('shared resource (the TV corner decal sheet)', () => {
    test('made once on first use, and peeking holds nothing', () => {
        const { shared, made } = counter();
        assert.equal(shared.current, null);
        const a = shared.peek();
        const b = shared.peek();
        assert.equal(a, b);
        assert.equal(made(), 1);
        assert.equal(shared.holders, 0);
    });

    test('two holders share one; it is dropped once, when the last lets go', () => {
        const { shared, dropped, made } = counter();
        const tv = shared.hold();
        const tower = shared.hold();
        assert.equal(tv.value, tower.value);
        assert.equal(made(), 1);
        assert.equal(shared.holders, 2);
        tv.release();
        assert.deepEqual(dropped, []);
        tower.release();
        assert.deepEqual(dropped, [1]);
        assert.equal(shared.current, null);
    });

    test('letting go twice counts once', () => {
        const { shared, dropped } = counter();
        const tv = shared.hold();
        const tower = shared.hold();
        tv.release();
        tv.release();
        assert.deepEqual(dropped, []);
        assert.equal(shared.holders, 1);
        tower.release();
        assert.deepEqual(dropped, [1]);
    });

    test('after the last let go, the next holder gets a fresh one', () => {
        const { shared, dropped, made } = counter();
        const first = shared.hold();
        first.release();
        const second = shared.hold();
        assert.notEqual(second.value, first.value);
        assert.equal(made(), 2);
        assert.deepEqual(dropped, [1]);
        second.release();
        assert.deepEqual(dropped, [1, 2]);
    });

    test('a strict-mode style remount (hold, let go, hold again) keeps exactly one alive', () => {
        const { shared, dropped } = counter();
        const made = shared.peek(); // the material is built during render
        const a = shared.hold(); // effect
        a.release(); // simulated unmount
        const b = shared.hold(); // effect again: a new sheet, the material must move to it
        assert.notEqual(b.value, made);
        assert.deepEqual(dropped, [1]);
        assert.equal(shared.holders, 1);
        assert.equal(shared.current, b.value);
    });

    test('a stale holder letting go late never drops the current one', () => {
        const { shared, dropped } = counter();
        const old = shared.hold();
        const other = shared.hold();
        other.release();
        old.release(); // drops sheet 1
        const fresh = shared.hold(); // sheet 2
        old.release(); // already let go: nothing
        other.release();
        assert.deepEqual(dropped, [1]);
        assert.equal(shared.current, fresh.value);
        assert.equal(shared.holders, 1);
    });
});

describe('moving a material to the current sheet (crt-canvas holdCrtDecals)', () => {
    /** A texture that counts its disposals */
    function sheet(name: string) {
        return { name, disposed: 0, dispose() { this.disposed += 1; } };
    }

    test('a material already on the current sheet is left alone', () => {
        const current = sheet('current');
        const material = { map: current as ReturnType<typeof sheet> | null };
        assert.equal(swapToCurrent(material, current), false);
        assert.equal(material.map, current);
        assert.equal(current.disposed, 0);
    });

    test('a material made with a sheet let go since moves to the current one, and the stale one is disposed again', () => {
        const shared = sharedResource(
            () => sheet('sheet'),
            (value) => value.dispose()
        );
        // The bezel's material is built during render with the sheet of the moment…
        const material = { map: shared.peek() as ReturnType<typeof sheet> | null };
        const stale = material.map!;
        // …whose last holder (the tower, unmounting) lets go before the TV's effect runs
        const tower = shared.hold();
        tower.release();
        assert.equal(stale.disposed, 1);
        // The TV's effect: hold the current (new) sheet and move the material onto it
        const tv = shared.hold();
        assert.notEqual(tv.value, stale);
        assert.equal(swapToCurrent(material, tv.value), true);
        assert.equal(material.map, tv.value);
        // Disposed once more, in case a frame uploaded it in between; the current one is untouched
        assert.equal(stale.disposed, 2);
        assert.equal(tv.value.disposed, 0);
        tv.release();
        assert.equal(tv.value.disposed, 1);
    });

    test('a material with no map yet just takes the current sheet', () => {
        const current = sheet('current');
        const material: { map: ReturnType<typeof sheet> | null } = { map: null };
        assert.equal(swapToCurrent(material, current), true);
        assert.equal(material.map, current);
        assert.equal(current.disposed, 0);
    });
});
