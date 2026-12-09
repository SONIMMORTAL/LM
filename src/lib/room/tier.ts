/**
 * Which quality the 3D room runs at, and what each quality may spend. The probe and the
 * crash guard gather the inputs in the browser; the decision itself is pure so the tests
 * can walk the whole table.
 *
 * "2d" means no canvas at all: the poster room (components/room/PosterRoom, a still of the
 * room with a link on each zone) renders instead.
 */

export type Tier = "2d" | "low" | "mid" | "high";
/** A tier that renders the canvas */
export type QualityTier = Exclude<Tier, "2d">;
/** What the Quality menu and ?quality= offer */
export type QualityChoice = "auto" | Tier;

export const QUALITY_CHOICES: ReadonlyArray<QualityChoice> = ["auto", "low", "mid", "high", "2d"];
const RANK: Record<Tier, number> = { "2d": 0, low: 1, mid: 2, high: 3 };
const BY_RANK: Tier[] = ["2d", "low", "mid", "high"];

export interface TierInputs {
    /** A WebGL2 context could be created at all */
    webgl2: boolean;
    /** Only with a major performance caveat (software rendering): failIfMajorPerformanceCaveat refused */
    caveat: boolean;
    /** navigator.connection.saveData */
    saveData: boolean;
    /** navigator.connection.effectiveType is 2g or 3g */
    slowNetwork?: boolean;
    /** How many loads in a row this session the browser killed: before the room settled, or while it was on screen (crash guard) */
    crashCount: number;
    /** WEBGL_debug_renderer_info's unmasked renderer, when the browser gives it */
    renderer: string | null;
    deviceMemory?: number | null;
    cores?: number | null;
    isPhone: boolean;
    /** The tier saved for this renderer (localStorage loaf_room_tier): where the runtime monitor, a context loss or the crash guard stepped down to, or the visitor's pick in the Quality menu */
    saved?: QualityTier | null;
    /** The visitor's own choice: the Quality menu or ?quality= */
    override?: QualityChoice | null;
}

export interface TierDecision {
    tier: Tier;
    /** Why, for the debug overlay */
    reason: string;
}

export function isTier(value: unknown): value is Tier {
    return value === "2d" || value === "low" || value === "mid" || value === "high";
}

export function isQualityChoice(value: unknown): value is QualityChoice {
    return value === "auto" || isTier(value);
}

export function minTier<T extends Tier>(a: T, b: T): T {
    return RANK[a] <= RANK[b] ? a : b;
}

/** One step down the ladder: high → mid → low → 2d */
export function stepDown(tier: Tier): Tier {
    return BY_RANK[Math.max(0, RANK[tier] - 1)];
}

/** What the renderer string alone suggests */
export function rendererGuess(renderer: string | null): QualityTier {
    if (!renderer) return "mid";
    const r = renderer;
    if (/swiftshader|llvmpipe|software|microsoft basic render/i.test(r)) return "low";
    // Iris Xe and Arc are fine; the older Intel HD / UHD parts are not
    if (/intel/i.test(r) && /\b(u?hd)\b/i.test(r) && !/iris/i.test(r)) return "low";
    if (/mali-?g5\d/i.test(r) || /mali-?t\d/i.test(r)) return "low";
    if (/adreno[^\d]*[345]\d\d\b/i.test(r)) return "low";
    if (/apple m\d+ (pro|max|ultra)/i.test(r)) return "high";
    if (/\brtx\b|radeon rx|\brx ?\d{3,4}\b/i.test(r)) return "high";
    return "mid";
}

export function decideTier(inputs: TierInputs): TierDecision {
    const { override } = inputs;
    if (!inputs.webgl2) return { tier: "2d", reason: "no WebGL2" };
    if (override === "2d") return { tier: "2d", reason: "chosen: 2D" };
    if (override && override !== "auto") {
        // The crash guard still applies: ?quality= stays in the address bar, so a WebKit
        // reload after an out-of-memory kill would otherwise boot the same crash every time
        if (inputs.crashCount >= 2) return { tier: "2d", reason: "crashed twice" };
        // Visitors may pick any canvas tier, but phones never get the desktop-only High
        const tier = inputs.isPhone ? minTier(override, "mid") : override;
        if (inputs.crashCount === 1) return { tier: "low", reason: "crashed once" };
        return { tier, reason: `chosen: ${override}` };
    }
    if (inputs.caveat) return { tier: "2d", reason: "software rendering" };
    if (inputs.saveData) return { tier: "2d", reason: "Save-Data" };
    if (inputs.slowNetwork) return { tier: "2d", reason: "slow network" };
    if (inputs.crashCount >= 2) return { tier: "2d", reason: "crashed twice" };

    const cap: QualityTier = inputs.isPhone ? "mid" : "high";
    if (inputs.crashCount === 1) return { tier: "low", reason: "crashed once" };
    if (inputs.saved) return { tier: minTier(inputs.saved, cap), reason: "saved" };

    let tier: QualityTier = rendererGuess(inputs.renderer);
    let reason = `renderer: ${inputs.renderer ?? "unknown"}`;
    if (typeof inputs.deviceMemory === "number" && inputs.deviceMemory < 4) {
        tier = "low";
        reason = `${inputs.deviceMemory} GB memory`;
    }
    if (typeof inputs.cores === "number" && inputs.cores <= 4 && tier === "high") {
        tier = "mid";
        reason = `${inputs.cores} cores`;
    }
    if (tier === "high" && cap !== "high") return { tier: cap, reason: "phone" };
    return { tier, reason };
}

export interface TierBudget {
    /** Canvas dpr range [min, max]; the max is also capped by the device's own ratio */
    dpr: readonly [number, number];
    /** dpr while the camera glides (AdaptiveDpr drops to this through performance.min) */
    movingDpr: number;
    antialias: boolean;
    maxDrawCalls: number;
    maxTriangles: number;
    /** GPU texture budget for the byte LRU, megabytes */
    textureMB: number;
    textureMBPhone: number;
    maxTextureSize: number;
    /** Crate cover atlas: one cell per cover, pixels */
    atlasCell: number;
    /** Width requested through /_next/image for the inspected cover */
    heroCoverWidth: 640 | 1080 | 1920;
    /** Idle animation rate (flicker, EQ) */
    ambientFps: number;
    ambientFpsPhone: number;
    /** Freeze idle loops after this long without input */
    sleepAfterMs: number;
    /** Real-time lights allowed on props */
    pointLights: number;
    /** RoomEnvironment through PMREM for the plastic and chrome */
    envMap: boolean;
    /** MeshPhysical clearcoat jewel cases (else MeshBasic) */
    physicalPlastic: boolean;
    /** Fake EQ bar updates per second */
    eqHz: number;
    /** LCD marquee redraws per second */
    lcdHz: number;
    /** What sits behind an inspected item */
    inspectBackdrop: "frozen" | "dof";
    /** Most bytes to fetch before the first frame */
    firstFrameMB: number;
}

export const TIER_BUDGETS: Record<QualityTier, TierBudget> = {
    low: {
        dpr: [1, 1],
        movingDpr: 0.75,
        antialias: false,
        maxDrawCalls: 60,
        maxTriangles: 150_000,
        textureMB: 96,
        textureMBPhone: 64,
        maxTextureSize: 1024,
        atlasCell: 256,
        heroCoverWidth: 640,
        ambientFps: 30,
        ambientFpsPhone: 30,
        sleepAfterMs: 15_000,
        pointLights: 0,
        envMap: false,
        physicalPlastic: false,
        eqHz: 10,
        lcdHz: 10,
        inspectBackdrop: "frozen",
        firstFrameMB: 2.5,
    },
    mid: {
        dpr: [1.25, 1.5],
        movingDpr: 1,
        antialias: true,
        maxDrawCalls: 120,
        maxTriangles: 350_000,
        textureMB: 192,
        textureMBPhone: 128,
        maxTextureSize: 2048,
        atlasCell: 256,
        heroCoverWidth: 1080,
        ambientFps: 60,
        ambientFpsPhone: 30,
        sleepAfterMs: 20_000,
        pointLights: 2,
        envMap: true,
        physicalPlastic: true,
        eqHz: 30,
        lcdHz: 30,
        inspectBackdrop: "frozen",
        firstFrameMB: 4,
    },
    high: {
        dpr: [1, 2],
        movingDpr: 1.25,
        antialias: true,
        maxDrawCalls: 250,
        maxTriangles: 800_000,
        textureMB: 384,
        textureMBPhone: 128,
        maxTextureSize: 4096,
        atlasCell: 256,
        heroCoverWidth: 1080,
        ambientFps: 60,
        ambientFpsPhone: 30,
        sleepAfterMs: 20_000,
        pointLights: 4,
        envMap: true,
        physicalPlastic: true,
        eqHz: 30,
        lcdHz: 30,
        inspectBackdrop: "dof",
        firstFrameMB: 6,
    },
};

/** The Canvas dpr for a tier on this device: [min, max] with the max no higher than the screen's own */
export function tierDpr(tier: QualityTier, devicePixelRatio: number): [number, number] {
    const [min, max] = TIER_BUDGETS[tier].dpr;
    const top = Math.max(1, Math.min(max, devicePixelRatio || 1));
    return [Math.min(min, top), top];
}

export function textureBudgetBytes(tier: QualityTier, isPhone: boolean): number {
    const budget = TIER_BUDGETS[tier];
    return (isPhone ? budget.textureMBPhone : budget.textureMB) * 1024 * 1024;
}

export function ambientFps(tier: QualityTier, isPhone: boolean): number {
    const budget = TIER_BUDGETS[tier];
    return isPhone ? budget.ambientFpsPhone : budget.ambientFps;
}

/** localStorage: the tier this GPU last stepped down to or the visitor picked (components/room/saved-tier) */
export const SAVED_TIER_KEY = "loaf_room_tier";

/** The DPR ceilings the runtime monitor stepped down to, saved with the tier they belong to */
export interface SavedDpr {
    still: number;
    moving: number;
}

export function serializeSavedTier(renderer: string | null, tier: QualityTier, dpr?: SavedDpr): string {
    return JSON.stringify(dpr ? { renderer: renderer ?? "", tier, dpr } : { renderer: renderer ?? "", tier });
}

/** The saved tier, if it was saved for this same renderer */
export function parseSavedTier(raw: string | null, renderer: string | null): QualityTier | null {
    if (!raw) return null;
    try {
        const parsed = JSON.parse(raw) as { renderer?: unknown; tier?: unknown };
        if (parsed.renderer !== (renderer ?? "")) return null;
        return parsed.tier === "low" || parsed.tier === "mid" || parsed.tier === "high" ? parsed.tier : null;
    } catch {
        return null;
    }
}

/** The saved DPR ceilings, if they were saved for this renderer at this tier */
export function parseSavedDpr(raw: string | null, renderer: string | null, tier: QualityTier): SavedDpr | null {
    if (!raw) return null;
    try {
        const parsed = JSON.parse(raw) as { renderer?: unknown; tier?: unknown; dpr?: { still?: unknown; moving?: unknown } };
        if (parsed.renderer !== (renderer ?? "") || parsed.tier !== tier) return null;
        const still = parsed.dpr?.still;
        const moving = parsed.dpr?.moving;
        if (typeof still !== "number" || typeof moving !== "number") return null;
        if (!(still > 0 && still <= 4 && moving > 0 && moving <= 4)) return null;
        return { still, moving };
    } catch {
        return null;
    }
}
