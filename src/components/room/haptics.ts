/**
 * A buzz under the thumb on Android: a short tick at each stop the dock's scrub passes and
 * where a swipe crosses its walk-there line, and a slightly longer one when the camera
 * arrives at the station a dock tap or a swipe sent it to.
 *
 * Only navigator.vibrate, which Chrome, Edge, Samsung Internet and Firefox on Android have.
 * iPhones and iPads have no vibration API for web pages (every browser there is WebKit), so
 * there everything here is a no-op and the settings switch isn't shown. Browsers also ignore
 * vibrate() until the visitor has touched the page, so nothing is called before that (Chrome
 * would log a warning for each blocked call).
 *
 * The visitor's switch (store.haptics, the room settings menu) is read on every call.
 */

import { useRoomStore } from "./store";

/** A detent: the dock passing a stop, a swipe crossing its line */
const TICK_MS = 8;
/** Arrival at the station */
const ARRIVE_MS = 16;
/** Ticks closer together than this merge into one (a fast scrub across the dock) */
const MIN_GAP_MS = 28;

/** An arrival buzz asked for longer ago than this is dropped (a tap that didn't move the camera) */
const ARRIVAL_WINDOW_MS = 2500;

let lastAt = 0;
/** When a dock tap or a swipe asked for the arrival buzz (0: none pending) */
let arrivalArmedAt = 0;

type Vibrating = Navigator & { vibrate?: (pattern: number | number[]) => boolean };

/** Whether this browser can vibrate at all (false on every iPhone and iPad, and on desktops without the API) */
export function hapticsSupported(): boolean {
    if (typeof navigator === "undefined") return false;
    return typeof (navigator as Vibrating).vibrate === "function";
}

function allowed(): boolean {
    if (!hapticsSupported() || !useRoomStore.getState().haptics) return false;
    // Before the first touch the browser refuses (and warns); userActivation says whether it would
    const activation = (navigator as Navigator & { userActivation?: { hasBeenActive: boolean } }).userActivation;
    return !activation || activation.hasBeenActive;
}

function buzz(ms: number): void {
    if (!allowed()) return;
    const now = performance.now();
    if (now - lastAt < MIN_GAP_MS) return;
    lastAt = now;
    try {
        (navigator as Vibrating).vibrate?.(ms);
    } catch {
        /* a browser that throws instead of returning false: nothing to do */
    }
}

/** One detent */
export function hapticTick(): void {
    buzz(TICK_MS);
}

/** Ask for the arrival buzz once the camera reaches the station it was just sent to */
export function armArrivalBuzz(): void {
    arrivalArmedAt = hapticsSupported() ? performance.now() : 0;
}

/** CameraRig: a glide just finished. Buzzes once if a dock tap or a swipe asked for it just before */
export function cameraArrived(): void {
    if (!arrivalArmedAt) return;
    const fresh = performance.now() - arrivalArmedAt < ARRIVAL_WINDOW_MS;
    arrivalArmedAt = 0;
    if (fresh) buzz(ARRIVE_MS);
}
