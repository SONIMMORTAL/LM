/**
 * Breaks the iOS reload loop (WebKit 300782): a sessionStorage count goes up right before the
 * canvas mounts and back to zero after 10 s of stable frames. A load that died mid-way leaves
 * it raised, and lib/room/tier decideTier drops to Low after one and 2D after two.
 *
 * A boot that ends on purpose before it settles (leaving "/", choosing 2D, a reload) takes
 * its mark back with cancelBoot, so only loads the browser killed are counted.
 */

export const CRASH_KEY = "loaf_room_crash";
/** How long the room must run before a boot counts as clean */
export const STABLE_AFTER_MS = 10_000;

function read(): number {
    try {
        const count = Number(sessionStorage.getItem(CRASH_KEY));
        return Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
    } catch {
        return 0;
    }
}

function write(count: number): void {
    try {
        if (count > 0) sessionStorage.setItem(CRASH_KEY, String(count));
        else sessionStorage.removeItem(CRASH_KEY);
    } catch {
        /* private mode: no guard, the tier ladder still applies */
    }
}

/** Boots that never reached stable this session */
export function crashCount(): number {
    return read();
}

/** Call right before the Canvas mounts */
export function markBoot(): void {
    write(read() + 1);
}

/** Call once the room has rendered stably for STABLE_AFTER_MS */
export function markStable(): void {
    write(0);
}

/** A boot that ended on purpose before it settled: not a crash */
export function cancelBoot(): void {
    write(read() - 1);
}
