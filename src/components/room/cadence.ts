import { cadenceFrom, isFrameCap, type Cadence } from "@/lib/room/frame-pacing";
import { frameStats, renderDiag } from "./frame-stats";
import { holdAmbient, isContinuous } from "./scene/Ticker";

/**
 * Measures the bare requestAnimationFrame cadence: the rate the browser offers frames at while the
 * room draws nothing (lib/room/frame-pacing explains why that tells a frame cap from a slow GPU).
 * It waits until nothing moves (no glide, flick or page turn), holds the ambient clock's frames
 * (Ticker holdAmbient) for the measurement, lets a frame or two drain, then keeps only intervals
 * with no rendered frame in them. A slow GPU then shows the display's rate, a cap the capped rate.
 * It costs a few empty rAF callbacks, pauses the idle loops for about a third of a second at 60 Hz
 * (two thirds under a 30 fps cap; MAX_HELD_MS at most), and never asks for a frame. One
 * probe at a time; callers share it.
 */

/** Bare intervals wanted */
const BARE_WANTED = 14;
/** Callbacks skipped after the hold starts, so a frame already queued drains first */
const DRAIN = 3;
/** Give up after this many callbacks (about 4 s at 60 Hz): the room never went still */
const MAX_CALLBACKS = 240;
/**
 * Give up after holding the idle loops this long without enough bare intervals: a playing video
 * (the TV loop, the wall screen) renders on nearly every tick under a cap, so the bare intervals
 * never come. Time, not callbacks: on a slow GPU a callback with a frame in it takes 50-100 ms.
 * Together with the monitor's quiet period after a probe that gave up holding, that bounds the
 * idle loops' pause (it was up to 8 s, repeated every few seconds of camera movement)
 */
const MAX_HELD_MS = 2500;

let pending: Promise<Cadence | null> | null = null;
/** The last probe gave up after holding the idle loops for MAX_HELD_MS (a video kept rendering) */
let gaveUpHeld = false;

/** Whether the last probe that got no reading gave up while holding the idle loops (as opposed to the room never going still) */
export function lastProbeGaveUpHeld(): boolean {
    return gaveUpHeld;
}

export function probeCadence(): Promise<Cadence | null> {
    if (typeof window === "undefined" || typeof requestAnimationFrame !== "function") return Promise.resolve(null);
    if (pending) return pending;
    pending = new Promise<Cadence | null>((resolve) => {
        const bare: number[] = [];
        let last = 0;
        let lastFrames = frameStats.frames;
        let callbacks = 0;
        let still = 0;
        let heldSince = 0;
        const heldTooLong = (now: number) => heldSince > 0 && now - heldSince >= MAX_HELD_MS;
        const finish = (cadence: Cadence | null) => {
            gaveUpHeld = cadence === null && heldTooLong(performance.now());
            holdAmbient(false);
            resolve(cadence);
        };
        const tick = (now: number) => {
            callbacks++;
            if (document.hidden) return finish(null);
            if (isContinuous()) {
                // Something moves: wait for it to stop, and start the hold over
                holdAmbient(false);
                still = 0;
                last = 0;
                heldSince = 0;
            } else {
                if (still === 0) holdAmbient(true);
                if (!heldSince) heldSince = now;
                still++;
                if (still > DRAIN && last && frameStats.frames === lastFrames) bare.push(now - last);
                last = now;
            }
            lastFrames = frameStats.frames;
            if (bare.length >= BARE_WANTED) return finish(cadenceFrom(bare));
            if (callbacks >= MAX_CALLBACKS || heldTooLong(now)) return finish(cadenceFrom(bare));
            requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
    }).then((cadence) => {
        pending = null;
        if (cadence) {
            renderDiag.cadenceHz = cadence.hz;
            renderDiag.frameCap = isFrameCap(cadence);
        }
        return cadence;
    });
    return pending;
}
