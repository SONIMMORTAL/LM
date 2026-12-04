import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
    clampIndex,
    crateLayout,
    damp,
    dragPosition,
    flickTarget,
    flipAmount,
    lean,
    rowOffset,
    settled,
    slotRow,
    stockCount,
    stockOffsets,
    wheelStep,
} from '../src/lib/room/crate-math.ts';

describe('lean', () => {
    test('flipped cases fall toward the viewer, the current one stands, the rest lean back', () => {
        assert.ok(lean(0, 3) < -0.9);
        assert.equal(lean(3, 3), 0);
        assert.ok(lean(4, 3) > 0);
        assert.ok(lean(6, 3) > lean(4, 3));
        assert.ok(lean(40, 3) <= 0.16 + 1e-9);
    });

    test('is continuous, so a damped browse position never makes a case jump', () => {
        for (let s = 0; s <= 5; s += 0.01) {
            for (let i = 0; i < 6; i++) {
                assert.ok(Math.abs(lean(i, s) - lean(i, s + 0.001)) < 0.01, `i=${i} s=${s}`);
            }
        }
    });

    test('options set the extremes', () => {
        assert.equal(lean(0, 5, 1.5, { forward: 0.5 }), -0.5);
        assert.ok(Math.abs(lean(50, 0, 1.5, { back: 0.3 }) - 0.3) < 1e-9);
    });
});

describe('row positions', () => {
    test('a gap opens in front of the current case', () => {
        assert.equal(flipAmount(5, 3), 0);
        assert.equal(flipAmount(1, 3), 1);
        assert.equal(rowOffset(4, 2, 0.05, 0.08), 0.2);
        assert.ok(Math.abs(rowOffset(1, 2, 0.05, 0.08) - (0.05 - 0.08)) < 1e-12);
    });

    test('crateLayout puts every front copy before its stock, in order', () => {
        const slugs = ['god-is-good', 'lost-city', 'darkside'];
        const layout = crateLayout(slugs, 0.012, 0.01);
        const fronts = layout.slots.filter((slot) => slot.copy === 0);
        assert.deepEqual(fronts.map((slot) => slot.item), [0, 1, 2]);
        assert.deepEqual(fronts.map((slot) => slot.row), layout.starts);
        assert.equal(layout.slots.length, slugs.reduce((sum, slug) => sum + 1 + stockCount(slug), 0));
        for (let i = 1; i < layout.slots.length; i++) assert.ok(layout.slots[i].row > layout.slots[i - 1].row);
        assert.ok(layout.length > 0);
        const behind = layout.slots[1];
        assert.equal(slotRow(behind, 0, 0.08), behind.row);
        assert.ok(slotRow(behind, 1, 0.08) < behind.row);
    });

    test('stock is 2 or 3 copies, and the same on every visit', () => {
        for (const slug of ['god-is-good', 'lost-city', 'munchies', 'knowledge-born']) {
            assert.ok([2, 3].includes(stockCount(slug)));
            assert.deepEqual(stockOffsets(slug, 0.012), stockOffsets(slug, 0.012));
        }
    });
});

describe('browsing', () => {
    test('indexes stay inside the crate', () => {
        assert.equal(clampIndex(-3, 10), 0);
        assert.equal(clampIndex(4.6, 10), 5);
        assert.equal(clampIndex(99, 10), 9);
        assert.equal(clampIndex(Number.NaN, 10), 0);
        assert.equal(clampIndex(3, 0), 0);
    });

    test('a flick carries a few cases; a slow release settles on the nearest', () => {
        assert.equal(flickTarget(2, 0.4, 10), 2);
        assert.equal(flickTarget(2, 8, 10), 4);
        assert.equal(flickTarget(2, 100, 10), 6);
        assert.equal(flickTarget(1, -100, 10), 0);
        assert.equal(flickTarget(2.6, 0, 10), 3);
    });

    test('dragging rubber-bands past the ends', () => {
        assert.equal(dragPosition(2, 120, 60, 10), 4);
        assert.equal(dragPosition(0, -120, 60, 10), -0.5);
        assert.equal(dragPosition(9, 120, 60, 10), 9.5);
    });

    test('one wheel notch is one case', () => {
        assert.equal(wheelStep(3, 120, 10), 4);
        assert.equal(wheelStep(3, -4, 10), 2);
        assert.equal(wheelStep(9, 120, 10), 9);
        assert.equal(wheelStep(3, 0, 10), 3);
    });

    test('damp approaches without overshooting and settles', () => {
        let value = 0;
        for (let frame = 0; frame < 120; frame++) {
            const next = damp(value, 5, 8, 1 / 60);
            assert.ok(next >= value && next <= 5);
            value = next;
        }
        assert.ok(settled(value, 5));
        assert.equal(damp(1, 5, 8, 0), 1);
    });
});
