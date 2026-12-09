/**
 * Which tier Auto starts a device on (lib/room/tier decideTier takes the answer). Pure: the
 * gate's probe (components/room/probe readDeviceSignals) gathers the inputs, this decides, the
 * tests (tests/room-device-class.test.mts) walk the tables.
 *
 * Every desktop → High (the baked lighting made the room cheap enough; the runtime monitor steps a
 * computer that really can't hold it down to Mid for that visit). A high-end phone or tablet →
 * High. Every other phone or tablet → Mid. Never Low: Low is the visitor's own pick in the Quality
 * menu, or the in-visit fallback after a crash or a lost context at Mid.
 *
 * iPhones all report the renderer "Apple GPU", no deviceMemory and (since iOS 26) a frozen OS in
 * the UA, so an iPhone is told apart by its portrait CSS screen size and pixel ratio: every model
 * on the High screens below is an A16 or newer with at least 6 GB. Androids by their GPU (the
 * 2022-and-later flagship parts) plus deviceMemory and cores where the browser reports them.
 */

export type DeviceKind = "phone" | "tablet" | "desktop";

export interface DeviceSignals {
    userAgent: string;
    /** navigator.maxTouchPoints (iPadOS Safari reports a Mac UA; this tells it apart) */
    maxTouchPoints: number;
    /** screen.width / screen.height in CSS px (order doesn't matter) */
    screenW: number;
    screenH: number;
    devicePixelRatio: number;
    /** WEBGL_debug_renderer_info unmasked renderer ("Apple GPU" on every iPhone/iPad) */
    renderer: string | null;
    /** navigator.deviceMemory (Chromium only, capped at 8) */
    deviceMemory?: number | null;
    /** navigator.hardwareConcurrency */
    cores?: number | null;
}

/** Renderer strings of phone and tablet GPUs (Android's), not the desktop parts ("Adreno X1-85" on Windows on Snapdragon) */
const MOBILE_GPU = /adreno[^\d]*\d{3}|mali|immortalis|powervr|xclipse/i;

export function deviceKind(
    s: Pick<DeviceSignals, "userAgent" | "maxTouchPoints"> & Partial<Pick<DeviceSignals, "screenW" | "screenH" | "renderer">>,
): DeviceKind {
    const ua = s.userAgent;
    const small = () => Math.min(s.screenW ?? 1024, s.screenH ?? 1024) < 600;
    if (/iPad/.test(ua)) return "tablet";
    // iPadOS 13+ Safari asks for the desktop site: a Mac UA with a touch screen
    // (an iPhone on "Request Desktop Website" sends the same: its screen gives it away)
    if (/Macintosh/.test(ua) && s.maxTouchPoints > 1) return small() ? "phone" : "tablet";
    if (/iPhone|iPod/.test(ua)) return "phone";
    if (/Android/.test(ua)) return /Mobile/.test(ua) ? "phone" : "tablet";
    if (/Mobi/.test(ua)) return "phone";
    // Chrome and Samsung Internet send a desktop Linux UA on Android tablets by default, and on
    // phones with "Desktop site" on: a touch screen and a phone GPU give them away (ChromeOS
    // and a Linux PC's own GPU stay desktops)
    if (/Linux/.test(ua) && !/CrOS/.test(ua) && s.maxTouchPoints > 1 && MOBILE_GPU.test(s.renderer ?? "")) return small() ? "phone" : "tablet";
    return "desktop";
}

/** Portrait CSS size key, e.g. "440x956@3" */
export function screenKey(w: number, h: number, dpr: number): string {
    const a = Math.round(Math.min(w, h));
    const b = Math.round(Math.max(w, h));
    return `${a}x${b}@${Math.round(dpr * 100) / 100}`;
}

/**
 * iPhone screens whose every model is A16 or newer with 6 GB or more (see the table in the
 * report). Everything else (390x844 = 12/13/14/16e, 428x926 = 12-13 Pro Max/14 Plus, 375x812,
 * 414x896, 375x667, 414x736, unknown sizes) starts on Mid.
 */
export const IPHONE_HIGH_SCREENS: ReadonlySet<string> = new Set([
    "393x852@3", // 14 Pro (A16 6GB), 15 (A16 6GB), 15 Pro (A17 Pro 8GB), 16 (A18 8GB)
    "430x932@3", // 14 Pro Max (A16), 15 Plus (A16), 15 Pro Max (A17 Pro), 16 Plus (A18)
    "402x874@3", // 16 Pro (A18 Pro 8GB), 17 (A19 8GB), 17 Pro (A19 Pro 12GB)
    "440x956@3", // 16 Pro Max (A18 Pro 8GB), 17 Pro Max (A19 Pro 12GB)
    "420x912@3", // iPhone Air (A19 Pro 12GB)
]);

/** iPad screens whose models (still on a current iPadOS) are M-class or A12X/A12Z Pros */
export const IPAD_HIGH_SCREENS: ReadonlySet<string> = new Set([
    "1024x1366@2", // iPad Pro 12.9 (3rd gen A12X and later, M1, M2), iPad Air 13 (M2, M3)
    "1032x1376@2", // iPad Pro 13 (M4, M5)
    "834x1194@2", // iPad Pro 11 (A12X, A12Z, M1, M2)
    "834x1210@2", // iPad Pro 11 (M4, M5)
]);

/** Android GPUs of the current flagships (2022 and later top chips) */
export function flagshipAndroidGpu(renderer: string | null): boolean {
    if (!renderer) return false;
    const r = renderer;
    // Snapdragon 8 Gen 1 (730), 8 Gen 2 (740), 8 Gen 3 (750), 8 Elite (830), 8 Elite Gen 5 (840)
    const adreno = /adreno[^\d]*(\d{3})/i.exec(r);
    if (adreno) {
        const n = Number(adreno[1]);
        return (n >= 730 && n < 800) || n >= 830;
    }
    // Dimensity 9000+/9200/9300/9400 and Tensor G2-G4: Mali-G710/G715/G720, Immortalis-G715/G720/G925, Mali-G1
    if (/immortalis/i.test(r)) return true;
    if (/mali-?g1\b|mali-?g1-/i.test(r)) return true;
    const mali = /mali-?g(\d{2,3})/i.exec(r);
    if (mali) {
        const n = Number(mali[1]);
        return (n >= 710 && n < 800) || n >= 900;
    }
    // Exynos 2200/2400/2500 (Xclipse 920/940/950); the 5xx are mid-range (Exynos 1480/1580)
    const xclipse = /xclipse[^\d]*(\d{3})/i.exec(r);
    if (xclipse) return Number(xclipse[1]) >= 900;
    // Tensor G5 (Pixel 10): Imagination D-Series DXT; the old PowerVR Rogue GE/GM parts are not
    if (/powervr/i.test(r) && /\bD-?Series\b|\bDXT/i.test(r)) return true;
    return false;
}

export interface AutoStart {
    tier: "mid" | "high";
    kind: DeviceKind;
    reason: string;
}

/** Where Auto starts this device (before the crash rules: a remembered crash at High only ever lowers it to Mid) */
export function autoStartTier(s: DeviceSignals): AutoStart {
    const kind = deviceKind(s);
    if (kind === "desktop") return { tier: "high", kind, reason: "desktop" };
    const key = screenKey(s.screenW, s.screenH, s.devicePixelRatio);
    const apple = /apple gpu/i.test(s.renderer ?? "") || (/iPhone|iPad|Macintosh/.test(s.userAgent) && !MOBILE_GPU.test(s.renderer ?? ""));
    if (apple) {
        const table = kind === "phone" ? IPHONE_HIGH_SCREENS : IPAD_HIGH_SCREENS;
        return table.has(key) ? { tier: "high", kind, reason: `${kind} ${key}` } : { tier: "mid", kind, reason: `${kind} ${key}` };
    }
    // Android (and anything else with a renderer string; a desktop-site Android lands here too)
    if (!flagshipAndroidGpu(s.renderer)) return { tier: "mid", kind, reason: `gpu: ${s.renderer ?? "unknown"}` };
    if (typeof s.deviceMemory === "number" && s.deviceMemory < 8) return { tier: "mid", kind, reason: `${s.deviceMemory} GB memory` };
    if (typeof s.cores === "number" && s.cores < 8) return { tier: "mid", kind, reason: `${s.cores} cores` };
    return { tier: "high", kind, reason: `gpu: ${s.renderer}` };
}

/**
 * Older and budget Android GPUs (Adreno 3xx-5xx and 610-613, Mali-T, Mali-G31/G51/G52/G57/G71/G72,
 * PowerVR Rogue GE/GM): their phones have 2-4 GB shared with the GPU, so their canvas stays at
 * DPR 1.5 or under on every tier (at DPR 2 on a 412 × 915 screen the canvas and its MSAA buffers
 * are about 1.8 times the 1.5 ones, unmeasured on a real phone)
 */
const LOW_END_MALI = new Set([31, 51, 52, 57, 71, 72]);

export function lowEndAndroidGpu(renderer: string | null): boolean {
    if (!renderer) return false;
    const adreno = /adreno[^\d]*(\d{3})/i.exec(renderer);
    if (adreno) return Number(adreno[1]) < 615;
    if (/mali-?t\d/i.test(renderer)) return true;
    const mali = /mali-?g(\d{2})\b/i.exec(renderer);
    if (mali) return LOW_END_MALI.has(Number(mali[1]));
    return /powervr/i.test(renderer) && /\bG[EM]\d{4}/i.test(renderer);
}

/** The highest canvas DPR this device gets on any tier (null: the tier's own) */
export const LOW_END_DPR_CAP = 1.5;

export function deviceDprCap(s: DeviceSignals): number | null {
    const kind = deviceKind(s);
    if (kind === "desktop") return null;
    if (/apple gpu/i.test(s.renderer ?? "")) return null;
    if (lowEndAndroidGpu(s.renderer)) return LOW_END_DPR_CAP;
    // Chromium reports 2 for 2-3 GB (it rounds down to a power of two)
    if (typeof s.deviceMemory === "number" && s.deviceMemory <= 2) return LOW_END_DPR_CAP;
    return null;
}
