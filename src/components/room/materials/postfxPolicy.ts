"use client";
"use no memo";

import type { QualityTier } from "@/lib/room/tier";

/**
 * The film look's decisions, pure so the tests can walk them: where it may run, whether it's
 * on, how much antialiasing its scene buffer gets, the bloom chain's sizes, and the guard that
 * switches it off (in Auto) on a computer that can't hold the frame rate with it.
 */

/** The visitor's choice: Auto (on where it holds up), or explicitly on or off */
export type FilmChoice = "auto" | "on" | "off";

/** localStorage: an explicit "on" or "off" (Auto is the key's absence) */
export const FILM_CHOICE_KEY = "loaf_room_film";
/**
 * localStorage key the guard used to save "too slow for the film look" under, per renderer.
 * No longer written (a 30 fps frame cap made it stick, and every iPhone shares one renderer
 * string): the guard's verdict lasts the visit. Old entries are removed on load.
 */
export const FILM_SLOW_KEY = "loaf_room_film_slow";
/** ?film=on|off overrides the saved choice for this visit (QA and before/after shots) */
export const FILM_PARAM = "film";

export function parseFilmChoice(value: string | null | undefined): FilmChoice | null {
    return value === "on" || value === "off" || value === "auto" ? value : null;
}

/**
 * Whether the film look can run here at all: desktops on Mid or High, with half-float render
 * targets (`supported` is null until the canvas has checked). Low and phones never get it.
 * With the baked lighting the post pass is the approved grade instead (PostFX GradePipeline),
 * and only High has it, phones included (a high-end phone on High gets the same approved look as
 * a desktop, at 2 MSAA samples: msaaSamples); Mid and Low get the approved ungraded look (no post
 * pass).
 */
export function filmLookAvailable(tier: QualityTier, isPhone: boolean, supported: boolean | null, baked = false): boolean {
    if (baked) return supported !== false && tier === "high";
    return supported !== false && !isPhone && (tier === "high" || tier === "mid");
}

export interface FilmInputs {
    tier: QualityTier;
    isPhone: boolean;
    supported: boolean | null;
    choice: FilmChoice;
    /** The guard switched it off for this renderer on an earlier visit (or this one) */
    slow: boolean;
    /** The baked lighting is drawn (store bake.mode "baked"): the grade on High only */
    baked?: boolean;
}

/**
 * On where it's available: the visitor's choice, else Auto. Auto turns it on for High only
 * (plan 3.4: mid-range computers pay too much for it), unless this GPU proved too slow; a Mid
 * desktop can still switch it on from the Quality menu.
 */
export function filmLookOn(inputs: FilmInputs): boolean {
    if (!filmLookAvailable(inputs.tier, inputs.isPhone, inputs.supported, inputs.baked ?? false)) return false;
    if (inputs.choice !== "auto") return inputs.choice === "on";
    return inputs.tier === "high" && !inputs.slow;
}

/**
 * MSAA samples for the scene buffer (the canvas's own antialiasing doesn't reach a render
 * target). A half-float buffer is 8 bytes a pixel and every sample multiplies it, so big
 * buffers get fewer: High gets 4 up to about 1080p, 2 up to a Retina laptop at DPR 2, none
 * beyond (5K at DPR 2 already supersamples); Mid gets 2 up to about 1440×900 at 1.5.
 */
export function msaaSamples(tier: QualityTier, pixels: number, isPhone = false): number {
    // A phone's half-float MSAA buffer at 880 × 1912 is 51.4 MiB at 4 samples (plus 25.7 of
    // depth): 2 samples halve that, and the phone's DPR 2 on a 3x screen already smooths edges
    if (tier === "high" && isPhone) return pixels <= 6_000_000 ? 2 : 0;
    if (tier === "high") return pixels <= 2_600_000 ? 4 : pixels <= 6_000_000 ? 2 : 0;
    if (tier === "mid") return pixels <= 3_000_000 ? 2 : 0;
    return 0;
}

/** Bloom mip levels below the scene: ½, ¼, ⅛, 1/16, 1/32 */
export const BLOOM_LEVELS = 5;

/** Each bloom level's size for a scene buffer of width × height, never below 1 pixel */
export function bloomSizes(width: number, height: number, levels = BLOOM_LEVELS): Array<[number, number]> {
    const sizes: Array<[number, number]> = [];
    for (let i = 1; i <= levels; i++) {
        const scale = 2 ** i;
        sizes.push([Math.max(1, Math.floor(width / scale)), Math.max(1, Math.floor(height / scale))]);
    }
    return sizes;
}

/**
 * Auto's frame-rate guard. It only samples while frames are drawn back to back (camera
 * glides, crate flicks: Ticker's isContinuous), in 250 ms windows. When at least
 * `slowWindows` of the last `windows` windows ran under `minFps`, the verdict is "slow" and the
 * film look goes off for this GPU; after `settleAfter` healthy verdicts it stops measuring.
 * The first `warmupMs` after it starts are skipped (shader warm-up, zones streaming in).
 */
export interface FilmGuardOptions {
    minFps: number;
    windowMs: number;
    windows: number;
    slowWindows: number;
    settleAfter: number;
    warmupMs: number;
}

export const FILM_GUARD_DEFAULTS: FilmGuardOptions = {
    minFps: 50,
    windowMs: 250,
    windows: 12,
    slowWindows: 9,
    settleAfter: 3,
    warmupMs: 3000,
};

export type FilmGuardVerdict = "measuring" | "slow" | "settled";

export class FilmGuard {
    /** A "slow" verdict turned out to be a frame cap (the caller checked the cadence): stop measuring, keep the look */
    dismiss(): void {
        this.verdict = "settled";
    }

    /** Retries left after a check that got no reading */
    private retries = 2;

    /**
     * The check behind a "slow" verdict got no reading (the tab went hidden, or the room never
     * went still): measure again rather than keep the look for good on a GPU that may really be
     * slow. After a couple of those it settles (keeps the look), so it can't keep probing
     */
    retry(): void {
        if (this.retries <= 0) {
            this.verdict = "settled";
            return;
        }
        this.retries--;
        this.verdict = "measuring";
        this.windowStart = 0;
        this.frames = 0;
        this.samples = [];
    }

    private readonly options: FilmGuardOptions;
    private startedAt = -1;
    private windowStart = 0;
    private frames = 0;
    private samples: number[] = [];
    private healthy = 0;
    private verdict: FilmGuardVerdict = "measuring";
    /** The median fps of the samples behind a "slow" verdict */
    slowFps = 0;

    constructor(options: Partial<FilmGuardOptions> = {}) {
        this.options = { ...FILM_GUARD_DEFAULTS, ...options };
    }

    get state(): FilmGuardVerdict {
        return this.verdict;
    }

    /** One rendered frame at `now` (ms); `continuous` says whether frames are back to back right now */
    frame(now: number, continuous: boolean): FilmGuardVerdict {
        if (this.verdict !== "measuring") return this.verdict;
        if (this.startedAt < 0) this.startedAt = now;
        if (!continuous || now - this.startedAt < this.options.warmupMs) {
            this.windowStart = 0;
            return this.verdict;
        }
        if (!this.windowStart) {
            this.windowStart = now;
            this.frames = 0;
            return this.verdict;
        }
        this.frames++;
        const elapsed = now - this.windowStart;
        if (elapsed < this.options.windowMs) return this.verdict;
        this.samples.push((this.frames / elapsed) * 1000);
        this.windowStart = now;
        this.frames = 0;
        if (this.samples.length < this.options.windows) return this.verdict;
        const slow = this.samples.filter((fps) => fps < this.options.minFps).length;
        const sorted = [...this.samples].sort((a, b) => a - b);
        this.samples = [];
        if (slow >= this.options.slowWindows) {
            this.slowFps = sorted[sorted.length >> 1];
            this.verdict = "slow";
        } else if (++this.healthy >= this.options.settleAfter) this.verdict = "settled";
        return this.verdict;
    }
}
