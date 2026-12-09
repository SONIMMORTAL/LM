/**
 * Breaks the iOS reload loop (WebKit 300782): a sessionStorage count goes up right before the
 * canvas mounts and back to zero after 10 s of stable frames. A load that died mid-way leaves
 * it raised, and lib/room/tier decideTier falls back one step after one (High to Mid, Mid to
 * Low) and to 2D after two. The fallback is then the session's crash floor (setCrashFloor):
 * markStable resets the count once the fallback load runs cleanly, so without the floor the next
 * reload or return home in the tab would boot the tier that died again, and die again, forever.
 * The floor lives in sessionStorage with the tab (and expires after CRASH_FLOOR_MS), so the next
 * visit starts at the device's default.
 *
 * A boot that ends on purpose before it settles (leaving "/", choosing 2D, a reload) takes
 * its mark back with cancelBoot, so only loads the browser killed are counted.
 *
 * A boot that goes to the background (a phone call, an app switch, the screen locking) takes its
 * mark back too and raises it again when it's shown (RoomGate): iOS drops background tabs all
 * the time, and that's no crash. So every counted death happened while the page was visible.
 *
 * Each mark also notes the tier the room was running (noteTier keeps it current as the tier
 * changes in the visit), so lib/room/tier decideTier falls back one step from where it died.
 *
 * Past its boot the room can still be killed (WebKit's memory limit, paging the book minutes
 * in), so while the settled room is on screen a second mark, markLive, stays up: the page
 * dying then counts as a crash on the next load too. Leaving, a reload or the tab going into
 * the background takes it down (phones drop background tabs all the time; that's no crash).
 */

import type { QualityTier } from "@/lib/room/tier";

export const CRASH_KEY = "loaf_room_crash";
/** sessionStorage: the tier the room is running, for the next load to fall back from */
export const CRASH_TIER_KEY = "loaf_room_crash_tier";
/** sessionStorage: "1" while the settled room is on screen */
export const LIVE_KEY = "loaf_room_live";
/** How long the room must run before a boot counts as clean */
export const STABLE_AFTER_MS = 10_000;
/** sessionStorage: {"tier","at"}, the tier a crash fallback put this tab on */
export const CRASH_FLOOR_KEY = "loaf_room_crash_floor";
/** How long a crash floor holds in the tab (a visit; a tab kept open for days starts fresh) */
export const CRASH_FLOOR_MS = 60 * 60 * 1000;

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

/** The tier the last counted load was running (null when it wasn't noted) */
export function crashedTier(): QualityTier | null {
    try {
        const tier = sessionStorage.getItem(CRASH_TIER_KEY);
        return tier === "low" || tier === "mid" || tier === "high" ? tier : null;
    } catch {
        return null;
    }
}

/** The tier the room runs now (on boot, and whenever it changes in the visit) */
export function noteTier(tier: QualityTier): void {
    try {
        sessionStorage.setItem(CRASH_TIER_KEY, tier);
    } catch {
        /* private mode */
    }
}

/** Call right before the Canvas mounts. An earlier page killed while it was live counts here */
export function markBoot(tier?: QualityTier): void {
    write(crashCount() + 1);
    markLive(false);
    if (tier) noteTier(tier);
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

/** A crash fallback put this tab on `tier`: later loads this visit stay at or under it */
export function setCrashFloor(tier: QualityTier, now = Date.now()): void {
    try {
        sessionStorage.setItem(CRASH_FLOOR_KEY, JSON.stringify({ tier, at: now }));
    } catch {
        /* private mode */
    }
}

/** The tab's crash floor, if a crash fallback set one this visit and it hasn't expired */
export function crashFloor(now = Date.now()): QualityTier | null {
    try {
        const raw = sessionStorage.getItem(CRASH_FLOOR_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as { tier?: unknown; at?: unknown };
        const fresh = typeof parsed.at === "number" && now - parsed.at >= 0 && now - parsed.at < CRASH_FLOOR_MS;
        if (fresh && (parsed.tier === "low" || parsed.tier === "mid" || parsed.tier === "high")) return parsed.tier;
        sessionStorage.removeItem(CRASH_FLOOR_KEY);
        return null;
    } catch {
        return null;
    }
}

/** The visitor picked a tier in the Quality menu: their choice replaces the floor */
export function clearCrashFloor(): void {
    try {
        sessionStorage.removeItem(CRASH_FLOOR_KEY);
    } catch {
        /* private mode */
    }
}
