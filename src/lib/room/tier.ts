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
    /** navigator.connection.effectiveType is 2g or 3g: Auto starts no higher than Mid (fewer bytes) */
    slowNetwork?: boolean;
    /** How many loads in a row this session the browser killed: before the room settled, or while it was on screen (crash guard) */
    crashCount: number;
    /** The tier the last of those loads was running when it died (crash guard), when known */
    crashedAt?: QualityTier | null;
    /**
     * A crash fallback earlier this session (crash guard crashFloor): later loads in the tab stay
     * at or under it, so a page that dies at Mid doesn't boot Mid (and die) on every return home
     */
    crashFloor?: QualityTier | null;
    /** WEBGL_debug_renderer_info's unmasked renderer, when the browser gives it */
    renderer: string | null;
    isPhone: boolean;
    /** Where Auto starts this device (lib/room/device-class autoStartTier): High or Mid, never Low */
    autoStart?: { tier: "mid" | "high"; reason: string } | null;
    /** The visitor's own pick in the Quality menu, saved for this renderer (saved tier v2) */
    saved?: QualityTier | null;
    /** A visible crash at High on Auto, remembered for this device for a while: Auto starts it at Mid */
    crashCapped?: boolean;
    /** ?quality= in the address ("auto" ignores the saved pick for this load) */
    override?: QualityChoice | null;
}

export interface TierDecision {
    tier: Tier;
    /**
     * Why, for the debug overlay. It starts with where the tier came from: "auto: …" (the device's
     * default), "menu: …" (the visitor's saved pick), "chosen: …" (?quality=), "crash fallback: …"
     * (a load died this session), or the reason for 2D
     */
    reason: string;
}

export function isTier(value: unknown): value is Tier {
    return value === "2d" || value === "low" || value === "mid" || value === "high";
}

export function isQualityTier(value: unknown): value is QualityTier {
    return value === "low" || value === "mid" || value === "high";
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

/** Renderer strings of software rasterisers that get past failIfMajorPerformanceCaveat */
const SOFTWARE_RENDERER = /swiftshader|llvmpipe|softpipe|software|microsoft basic render/i;

/**
 * Where a load that died once this session goes next: one step below the tier it died at, but
 * never below Low (a second death is what sends it to 2D). A crash at High lands on Mid, a crash
 * at Mid (or Low) on Low. For this session only: the gate keeps it as the session's crash floor
 * (crash guard setCrashFloor), which later loads in the tab don't go above.
 */
export function crashFallback(crashedAt: QualityTier): QualityTier {
    return crashedAt === "high" ? "mid" : "low";
}

/**
 * The tier for this visit. The owner's policy (2026-12-09):
 *  - Auto starts every desktop at High, a high-end phone at High, every other phone at Mid
 *    (`autoStart`, lib/room/device-class). Auto never starts a visit on Low.
 *  - Low only when the visitor picks it (the Quality menu, remembered as `saved`, or ?quality=),
 *    or as this session's fallback after a load died at Mid (`crashFloor` holds it for the tab).
 *  - A visible crash at High on Auto may be remembered for a while as "start this device at Mid"
 *    (`crashCapped`), so a phone that runs out of memory at High doesn't reload-loop every visit.
 *  - 2D for no WebGL2 (software rendering counts: no GPU), Save-Data and two dead loads in a row.
 *    A slow network only keeps Auto at Mid (the owner's 2D list, 2026-12-09).
 */
export function decideTier(inputs: TierInputs): TierDecision {
    if (!inputs.webgl2) return { tier: "2d", reason: "no WebGL2" };
    const saved = inputs.override === "auto" ? null : inputs.saved;
    const pick = inputs.override && inputs.override !== "auto" ? { tier: inputs.override, source: "chosen" } : saved ? { tier: saved as Tier, source: "menu" } : null;
    const floor = inputs.crashFloor ?? null;
    if (pick?.tier === "2d") return { tier: "2d", reason: "chosen: 2D" };
    // The crash guard applies to a picked tier too: ?quality= stays in the address bar and a
    // saved pick on every load, so a WebKit reload after an out-of-memory kill would otherwise
    // boot the same crash every time
    if (inputs.crashCount >= 2) return { tier: "2d", reason: "crashed twice" };
    // Died again on the Low a crash fallback put this tab on (each of those loads may have
    // settled first, which resets the count): that's two this session too
    if (inputs.crashCount >= 1 && inputs.crashFloor === "low") return { tier: "2d", reason: "crashed twice" };
    if (pick) {
        const picked = pick.tier as QualityTier;
        if (inputs.crashCount === 1) {
            const crashedAt = inputs.crashedAt ?? picked;
            return { tier: minTier(crashFallback(crashedAt), picked), reason: `crash fallback: crashed at ${crashedAt}` };
        }
        if (floor && RANK[floor] < RANK[picked]) return { tier: floor, reason: `crash fallback: held at ${floor} this session` };
        return { tier: picked, reason: `${pick.source}: ${picked}` };
    }
    if (inputs.caveat || (inputs.renderer && SOFTWARE_RENDERER.test(inputs.renderer))) return { tier: "2d", reason: "software rendering" };
    if (inputs.saveData) return { tier: "2d", reason: "Save-Data" };

    const start = inputs.autoStart ?? (inputs.isPhone ? { tier: "mid" as const, reason: "phone" } : { tier: "high" as const, reason: "desktop" });
    if (inputs.crashCount === 1) {
        const crashedAt = inputs.crashedAt ?? start.tier;
        return { tier: crashFallback(crashedAt), reason: `crash fallback: crashed at ${crashedAt}` };
    }
    if (floor && RANK[floor] < RANK[start.tier]) return { tier: floor, reason: `crash fallback: held at ${floor} this session` };
    if (start.tier === "high" && inputs.crashCapped) return { tier: "mid", reason: `auto: ${start.reason}, crashed at high before` };
    if (start.tier === "high" && inputs.slowNetwork) return { tier: "mid", reason: `auto: ${start.reason}, slow network` };
    return { tier: start.tier, reason: `auto: ${start.reason}` };
}

/** Where a tier came from, from its reason (decideTier's, or the runtime's), for the debug overlay */
export type TierSource = "auto" | "menu" | "chosen" | "crash fallback" | "context fallback" | "runtime" | "other";

export function tierSource(reason: string): TierSource {
    if (reason.startsWith("auto:")) return "auto";
    if (reason.startsWith("menu:")) return "menu";
    if (reason.startsWith("chosen:")) return "chosen";
    if (reason.startsWith("crash fallback")) return "crash fallback";
    if (reason.startsWith("context fallback")) return "context fallback";
    if (reason.startsWith("runtime:")) return "runtime";
    return "other";
}

export interface TierBudget {
    /** Canvas dpr range [min, max] on a desktop; the max is also capped by the device's own ratio */
    dpr: readonly [number, number];
    /** The same on a phone or tablet (the room's isPhone): their screens are 2-3.5x, so they draw more of their own pixels */
    dprPhone: readonly [number, number];
    /** dpr while the camera glides (CameraRig's performance.regress) */
    movingDpr: number;
    movingDprPhone: number;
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
        // Low on a phone is the visitor's pick or the crash fallback: never under DPR 1 (a 3x
        // screen at 0.75 is a 4x upscale and the TV's small print breaks up), up to 1.5 (Low has
        // no antialiasing; about 6.6 MB more canvas than DPR 1 at 393 × 851)
        dprPhone: [1, 1.5],
        movingDpr: 0.75,
        movingDprPhone: 1,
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
        // Mid on a 2.6-3x phone: up to DPR 2 (1.5 left every rendered pixel 2 × 2 screen pixels:
        // soft text and jagged cut-outs). About 9.4 MB more canvas than 1.5 at 393 × 851 (up to
        // 28 MB if the browser resolves its MSAA off-chip), no texture memory. The runtime
        // monitor lowers it in 0.25 steps only on real slowness
        dprPhone: [1.25, 2],
        movingDpr: 1,
        movingDprPhone: 1,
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
        // High on a phone (a high-end one, lib/room/device-class): DPR 1.5 to 2, never 3 (DPR 3
        // measured +16 MiB of textures and +18 MiB of render targets for 2.25x the pixels). Below
        // 1.5 the monitor steps the tier down to Mid instead, which carries the DPR over
        dprPhone: [1.5, 2],
        movingDpr: 1.25,
        movingDprPhone: 1.25,
        antialias: true,
        maxDrawCalls: 250,
        maxTriangles: 800_000,
        textureMB: 384,
        // High on a phone (2026-12-09, emulated iPhone 16 Pro Max on the full tour: overview,
        // crate, inspect, TV, rack, new releases, inspect Loudest Loaf, the book and magazine
        // paged): 135.0 MiB peak with the 4096 lightmap, the High bake upgrades, phone print
        // sizes and the grade's 12.8 MiB resolve target. Fixed content, no LRU eviction on the
        // tour. 160 leaves about 18% headroom. The grade's MSAA buffers (2 samples on phones:
        // postfxPolicy msaaSamples) are renderbuffers, about 48 MiB more at 880 × 1912
        textureMBPhone: 160,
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
export function tierDpr(tier: QualityTier, devicePixelRatio: number, isPhone = false): [number, number] {
    const [min, max] = isPhone ? TIER_BUDGETS[tier].dprPhone : TIER_BUDGETS[tier].dpr;
    const top = Math.max(1, Math.min(max, devicePixelRatio || 1));
    return [Math.min(min, top), top];
}

/** The dpr a tier draws at while the camera glides, on this device */
export function tierMovingDpr(tier: QualityTier, isPhone = false): number {
    const budget = TIER_BUDGETS[tier];
    return isPhone ? budget.movingDprPhone : budget.movingDpr;
}

export function textureBudgetBytes(tier: QualityTier, isPhone: boolean): number {
    const budget = TIER_BUDGETS[tier];
    return (isPhone ? budget.textureMBPhone : budget.textureMB) * 1024 * 1024;
}

export function ambientFps(tier: QualityTier, isPhone: boolean): number {
    const budget = TIER_BUDGETS[tier];
    return isPhone ? budget.ambientFpsPhone : budget.ambientFps;
}

// ── What a later visit remembers ─────────────────────────────────────────────

/**
 * localStorage: the tier the visitor picked in the Quality menu, for this renderer, as
 * {"v":2,"renderer","tier","source":"menu"}. Only the menu writes it; Auto removes it. Nothing
 * automatic is ever saved here: the runtime monitor, a lost context and a crash fall back for
 * the visit only.
 *
 * Entries without "v":2 come from the code before 2026-12-09, which wrote the same
 * {"renderer","tier"} from the monitor (a 30 fps Low Power Mode cap read as a slow GPU), the
 * crash guard, a lost context and the menu alike, so they can't be told apart: they are dropped
 * (isStaleSavedTier) and the visit starts at the device's default. A visitor who had picked Low
 * picks it once more.
 */
export const SAVED_TIER_KEY = "loaf_room_tier";
export const SAVED_TIER_VERSION = 2;

export function serializeSavedTier(renderer: string | null, tier: QualityTier): string {
    return JSON.stringify({ v: SAVED_TIER_VERSION, renderer: renderer ?? "", tier, source: "menu" });
}

/** The tier the visitor picked, if it was saved by this version's menu for this same renderer */
export function parseSavedTier(raw: string | null, renderer: string | null): QualityTier | null {
    if (!raw) return null;
    try {
        const parsed = JSON.parse(raw) as { v?: unknown; renderer?: unknown; tier?: unknown; source?: unknown };
        if (parsed.v !== SAVED_TIER_VERSION || parsed.source !== "menu") return null;
        if (parsed.renderer !== (renderer ?? "")) return null;
        return isQualityTier(parsed.tier) ? parsed.tier : null;
    } catch {
        return null;
    }
}

/** A saved entry from before saved tier v2 (or garbage): remove it */
export function isStaleSavedTier(raw: string | null): boolean {
    if (!raw) return false;
    try {
        const parsed = JSON.parse(raw) as { v?: unknown } | null;
        return !parsed || typeof parsed !== "object" || parsed.v !== SAVED_TIER_VERSION;
    } catch {
        return true;
    }
}

/**
 * localStorage: a crash at High on Auto (the page was killed while visible, during its boot or
 * with the settled room on screen), as {"v":2,"renderer","tier":"mid","source":"crash","at"}.
 * Auto then starts this device at Mid until it expires; picking High in the menu clears it. Low is
 * never remembered this way.
 */
export const CRASH_CAP_KEY = "loaf_room_crash_cap";
/** How long a crash at High keeps Auto at Mid */
export const CRASH_CAP_MS = 21 * 24 * 60 * 60 * 1000;

export function serializeCrashCap(renderer: string | null, now: number): string {
    return JSON.stringify({ v: SAVED_TIER_VERSION, renderer: renderer ?? "", tier: "mid", source: "crash", at: now });
}

/** Whether a crash at High was remembered for this renderer and hasn't expired */
export function parseCrashCap(raw: string | null, renderer: string | null, now: number): boolean {
    if (!raw) return false;
    try {
        const parsed = JSON.parse(raw) as { v?: unknown; renderer?: unknown; tier?: unknown; source?: unknown; at?: unknown };
        if (parsed.v !== SAVED_TIER_VERSION || parsed.source !== "crash" || parsed.tier !== "mid") return false;
        if (parsed.renderer !== (renderer ?? "")) return false;
        if (typeof parsed.at !== "number" || !Number.isFinite(parsed.at)) return false;
        const age = now - parsed.at;
        return age >= 0 && age < CRASH_CAP_MS;
    } catch {
        return false;
    }
}
