import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { cadenceFrom, FrameMonitor, isFrameCap, judgeSlow, type MonitorVerdict } from '../src/lib/room/frame-pacing.ts';

const repeat = (ms: number, n: number) => Array.from({ length: n }, () => ms);
/** Small jitter around a period, deterministic */
const jitter = (ms: number, n: number, amp = 0.6) => Array.from({ length: n }, (_, i) => ms + Math.sin(i * 1.7) * amp);

describe('the bare rAF cadence', () => {
    test('60 Hz, 120 Hz and a 30 fps cap (Low Power Mode, battery savers, Energy Saver)', () => {
        assert.ok(Math.abs(cadenceFrom(jitter(16.67, 20))!.hz - 60) < 1);
        assert.ok(Math.abs(cadenceFrom(jitter(8.33, 20, 0.3))!.hz - 120) < 2);
        const capped = cadenceFrom(jitter(33.33, 20));
        assert.ok(capped && Math.abs(capped.hz - 30) < 1);
        assert.equal(isFrameCap(capped), true);
        assert.equal(isFrameCap(cadenceFrom(jitter(16.67, 20))), false);
        // Android's 20 fps saver
        assert.equal(isFrameCap(cadenceFrom(repeat(50, 12))), true);
    });

    test('a few long gaps (a stall, a hidden moment) do not move the median; too few samples is unknown', () => {
        const mostly60 = [...jitter(16.67, 14), 400, 900, 120];
        assert.ok(Math.abs(cadenceFrom(mostly60)!.hz - 60) < 1);
        assert.equal(cadenceFrom(repeat(16.67, 4)), null);
        assert.equal(cadenceFrom([]), null);
        assert.equal(isFrameCap(null), false);
    });
});

describe('judgeSlow: a frame cap is never read as a slow GPU', () => {
    const c60 = cadenceFrom(jitter(16.67, 20));
    const c30 = cadenceFrom(jitter(33.33, 20));
    test('30 fps rendered under a 30 fps cap: capped, nothing to fix', () => {
        assert.equal(judgeSlow(30, c30), 'capped');
        assert.equal(judgeSlow(20, c30), 'capped', 'even slower than the cap: the cap still decides, never a step down');
    });
    test('30 fps rendered while the browser offers 60: really slow', () => {
        assert.equal(judgeSlow(30, c60), 'slow');
        assert.equal(judgeSlow(20, c60), 'slow');
    });
    test('keeping up with the cadence is fine; no cadence means no action', () => {
        assert.equal(judgeSlow(50, c60), 'capped');
        assert.equal(judgeSlow(20, null), 'unknown');
    });
    test('at or over the absolute floor nothing is slow, whatever the cadence (120 Hz phones, 144 Hz monitors)', () => {
        const c120 = cadenceFrom(jitter(8.33, 20, 0.3));
        const c144 = cadenceFrom(jitter(6.94, 20, 0.2));
        assert.equal(judgeSlow(58, c120), 'slow', 'without a floor: 58 < 0.75 x 120');
        assert.equal(judgeSlow(58, c120, 27), 'capped');
        assert.equal(judgeSlow(90, c144, 40), 'capped');
        assert.equal(judgeSlow(20, c120, 27), 'slow');
        assert.equal(judgeSlow(30, c60, 40), 'slow');
    });
});

/** Feed the monitor frames at `fps` for `ms`, continuous, returning every verdict */
function run(monitor: FrameMonitor, start: number, ms: number, fps: number, moving = true): { verdicts: MonitorVerdict[]; end: number } {
    const verdicts: MonitorVerdict[] = [];
    const step = 1000 / fps;
    let t = start;
    for (; t < start + ms; t += step) {
        const v = monitor.frame(t, true, moving);
        if (v) verdicts.push(v);
    }
    return { verdicts, end: t };
}

describe('FrameMonitor: candidates only, phones tolerate 30 fps', () => {
    test('a desktop at 30 fps gives a decline candidate (the cadence then decides)', () => {
        const { verdicts } = run(new FrameMonitor(false), 1000, 3000, 30);
        assert.equal(verdicts.length, 1);
        assert.equal(verdicts[0].direction, -1);
        assert.ok(Math.abs(verdicts[0].fps - 30) < 2);
        assert.equal(verdicts[0].measuredMoving, true);
    });
    test('a phone at a steady 30 fps (a cap or a missed vsync) gives none; under about 27 it does', () => {
        assert.equal(run(new FrameMonitor(true), 1000, 6000, 30).verdicts.length, 0);
        const slow = run(new FrameMonitor(true), 1000, 6000, 20).verdicts;
        assert.ok(slow.length >= 1 && slow.every((v) => v.direction === -1));
    });
    test('a 120 Hz phone dropping to a steady 58 fps is no candidate (the lower bound stays 27)', () => {
        const monitor = new FrameMonitor(true);
        const first = run(monitor, 1000, 3000, 120);
        const after = run(monitor, first.end, 6000, 58).verdicts;
        assert.equal(after.filter((v) => v.direction === -1).length, 0);
        assert.deepEqual(monitor.bounds(), [27, 100]);
        // and a 144 Hz desktop at 58 neither
        const desk = new FrameMonitor(false);
        const d1 = run(desk, 1000, 3000, 144);
        assert.equal(run(desk, d1.end, 6000, 58).verdicts.filter((v) => v.direction === -1).length, 0);
        // a 120 Hz phone at 20 fps still is
        const slow = new FrameMonitor(true);
        const s1 = run(slow, 1000, 3000, 120);
        assert.ok(run(slow, s1.end, 6000, 20).verdicts.some((v) => v.direction === -1));
    });
    test('60 fps inclines; idle gaps between on-demand frames are never sampled', () => {
        const monitor = new FrameMonitor(false);
        assert.equal(run(monitor, 1000, 3000, 60).verdicts[0]?.direction, 1);
        const idle = new FrameMonitor(false);
        let verdicts = 0;
        for (let t = 0; t < 20_000; t += 500) if (idle.frame(t, false, false)) verdicts++;
        assert.equal(verdicts, 0);
    });
    test('three flips and it settles for good', () => {
        const monitor = new FrameMonitor(false);
        let t = 0;
        for (const fps of [20, 60, 20, 60, 20, 60]) t = run(monitor, t, 2600, fps).end + 1;
        assert.equal(monitor.settled, true);
        assert.equal(run(monitor, t, 3000, 20).verdicts.length, 0);
    });
});
