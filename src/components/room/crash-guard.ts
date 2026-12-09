/**
 * Breaks the iOS reload loop (WebKit 300782): a sessionStorage count goes up right before the
 * canvas mounts and back to zero after 10 s of stable frames. A load that died mid-way leaves
 * it raised, and lib/room/tier decideTier drops to Low after one and 2D after two.
 *
 * A boot that ends on purpose before it settles (leaving "/", choosing 2D, a reload) takes
 * its mark back with cancelBoot, so only loads the browser killed are counted.
 *
 * Past its boot the room can still be killed (WebKit's memory limit, paging the book minutes
 * in), so while the settled room is on screen a second mark, markLive, stays up: the page
 * dying then counts as a crash on the next load too. Leaving, a reload or the tab going into
 * the background takes it down (phones drop background tabs all the time; that's no crash).
 */

export const CRASH_KEY = "loaf_room_crash";
/** sessionStorage: "1" while the settled room is on screen */
export const LIVE_KEY = "loaf_room_live";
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

function live(): boolean {
    try {
        return sessionStorage.getItem(LIVE_KEY) === "1";
    } catch {
        return false;
    }
}

/** Loads this session that died: during their boot, or while the settled room was on screen */
export function crashCount(): number {
    return read() + (live() ? 1 : 0);
}

/** Call right before the Canvas mounts. An earlier page killed while it was live counts here */
export function markBoot(): void {
    write(crashCount() + 1);
    markLive(false);
}

/** Call once the room has rendered stably for STABLE_AFTER_MS (then markLive while it shows) */
export function markStable(): void {
    write(0);
}

/** A boot that ended on purpose before it settled: not a crash */
export function cancelBoot(): void {
    write(read() - 1);
}

/** The settled room is on screen (true), or the visit ended or went to the background cleanly (false) */
export function markLive(on: boolean): void {
    try {
        if (on) sessionStorage.setItem(LIVE_KEY, "1");
        else sessionStorage.removeItem(LIVE_KEY);
    } catch {
        /* private mode */
    }
}
