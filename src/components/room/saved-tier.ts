import {
    CRASH_CAP_KEY,
    isStaleSavedTier,
    parseCrashCap,
    parseSavedTier,
    SAVED_TIER_KEY,
    serializeCrashCap,
    serializeSavedTier,
    type QualityTier,
} from "../../lib/room/tier.ts";

/**
 * What the room remembers in localStorage between visits, and nothing else (lib/room/tier holds
 * the formats): the tier the visitor picked in the Quality menu (loaf_room_tier, saved tier v2),
 * and a crash at High on Auto (loaf_room_crash_cap, expiring). The runtime monitor, a lost
 * context and the crash guard's fallbacks are never saved: they last the visit. Light on purpose:
 * the gate loads it before three.
 */

function read(key: string): string | null {
    try {
        return localStorage.getItem(key);
    } catch {
        return null;
    }
}

function write(key: string, value: string | null): void {
    try {
        if (value === null) localStorage.removeItem(key);
        else localStorage.setItem(key, value);
    } catch {
        /* private mode: nothing remembered */
    }
}

/** The visitor picked a tier in the Quality menu: later visits on this renderer start there */
export function saveTier(renderer: string | null, tier: QualityTier): void {
    write(SAVED_TIER_KEY, serializeSavedTier(renderer, tier));
    // A pick of High is the visitor saying this device can take it
    if (tier === "high") write(CRASH_CAP_KEY, null);
}

/** Auto in the Quality menu: the device's default from the next visit on */
export function clearSavedTier(): void {
    write(SAVED_TIER_KEY, null);
}

/** A load died at High on Auto while visible: Auto starts this device at Mid for a while */
export function rememberCrashAtHigh(renderer: string | null): void {
    write(CRASH_CAP_KEY, serializeCrashCap(renderer, Date.now()));
}

function savedRenderer(raw: string): string | null {
    try {
        const renderer = (JSON.parse(raw) as { renderer?: unknown }).renderer;
        return typeof renderer === "string" ? renderer : null;
    } catch {
        return null;
    }
}

export interface TierMemory {
    /** The visitor's own pick (saved tier v2) */
    saved: QualityTier | null;
    /** A crash at High on Auto that hasn't expired */
    crashCapped: boolean;
    /** An entry from before saved tier v2 was found and removed this load */
    migrated: boolean;
}

/**
 * Read what's remembered for this renderer. Entries the code before 2026-12-09 wrote (no
 * "v":2: the runtime monitor's, the crash guard's and a lost context's automatic Lows, their DPR
 * ceilings, and menu picks alike) are removed here, so a visitor stuck on an automatic Low gets
 * the device's default again; an expired crash record goes too.
 */
export function readTierMemory(renderer: string | null): TierMemory {
    const raw = read(SAVED_TIER_KEY);
    const migrated = isStaleSavedTier(raw);
    if (migrated) write(SAVED_TIER_KEY, null);
    const capRaw = read(CRASH_CAP_KEY);
    const crashCapped = parseCrashCap(capRaw, renderer, Date.now());
    // Expired (or unreadable) whatever renderer it was saved for: forget it
    if (capRaw !== null && !crashCapped && !parseCrashCap(capRaw, savedRenderer(capRaw), Date.now())) write(CRASH_CAP_KEY, null);
    return { saved: migrated ? null : parseSavedTier(raw, renderer), crashCapped, migrated };
}
