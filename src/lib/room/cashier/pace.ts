/**
 * How long the cashier keeps the room awake and how often he asks for a frame. Pure: the scene
 * (scene/Cashier) reads these and tells the room's clock (scene/pace, scene/Ticker).
 */

import { TIER_BUDGETS, ambientFps, type QualityTier } from "../tier.ts";

/**
 * THE DIAL. While he is in the picture the room stays awake this long after the visitor's last
 * touch, milliseconds; then it sleeps as it always did (0 frames, 0 draws) and any touch wakes
 * him where he froze. `Number.POSITIVE_INFINITY` means "never sleep while he is in the picture".
 */
export const CASHIER_AWAKE_MS: number = 120_000;

/** The Low tier keeps this share of it (60 s). 0.125 gives Low its own 15 s back */
export const CASHIER_AWAKE_LOW = 0.5;

/** The awake window for a tier, never shorter than the room's own sleep timer; Infinity passes through */
export function cashierAwakeMs(tier: QualityTier, awake: number = CASHIER_AWAKE_MS): number {
    if (!Number.isFinite(awake)) return awake > 0 ? Number.POSITIVE_INFINITY : 0;
    const window = tier === "low" ? awake * CASHIER_AWAKE_LOW : awake;
    return Math.max(TIER_BUDGETS[tier].sleepAfterMs, window);
}

/** Frames a second while he only breathes and glances: desktop Mid and High, phones, Low */
export const CASHIER_IDLE_FPS = { desktop: 30, phone: 20, low: 15 } as const;

/**
 * The frame rate he asks for. Moving (walking, turning, sitting down, standing up, talking, a
 * gesture, a crossfade): the tier's own ambient rate, 60 on a desktop at Mid and High, 30 on
 * phones and on Low. Idling (the calm loop at a post or a stop, the seated idle): 30 on a desktop,
 * 20 on a phone, 15 on Low. Never more than the tier's ambient rate.
 */
export function cashierFps(tier: QualityTier, isPhone: boolean, moving: boolean): number {
    const ambient = ambientFps(tier, isPhone);
    if (moving) return ambient;
    const idle = tier === "low" ? CASHIER_IDLE_FPS.low : isPhone ? CASHIER_IDLE_FPS.phone : CASHIER_IDLE_FPS.desktop;
    return Math.min(ambient, idle);
}

/** Seconds of the awake window left, `idleMs` after the visitor's last touch (Infinity: never sleeps) */
export function cashierAwakeLeft(tier: QualityTier, idleMs: number, awake: number = CASHIER_AWAKE_MS): number {
    const window = cashierAwakeMs(tier, awake);
    return Number.isFinite(window) ? Math.max(0, window - idleMs) / 1000 : Number.POSITIVE_INFINITY;
}
