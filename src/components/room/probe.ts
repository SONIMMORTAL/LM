/**
 * What this device can do, measured once before the room mounts: a throwaway WebGL2 context
 * (failIfMajorPerformanceCaveat), the unmasked renderer string, then loseContext so it
 * doesn't count against the browser's context limit. Feeds lib/room/tier decideTier.
 *
 * Also the two page facts the gate needs before anything room-side has loaded: whether the
 * phone layout is showing, and whether LoafIntro's film has finished.
 */

import type { DeviceSignals } from "@/lib/room/device-class";

export interface WebGLProbe {
    webgl2: boolean;
    /** WebGL2 works only with a major performance caveat (software rendering) */
    caveat: boolean;
    renderer: string | null;
    maxTextureSize: number;
}

export interface DeviceHints {
    saveData: boolean;
    /** effectiveType 2g or 3g */
    slowNetwork: boolean;
    deviceMemory: number | null;
    cores: number | null;
}

const NO_WEBGL: WebGLProbe = { webgl2: false, caveat: false, renderer: null, maxTextureSize: 0 };

/** What Chrome and Safari put in gl.RENDERER when they mask the real GPU */
const MASKED_RENDERER = /^(webkit webgl|mozilla|apple gpu)$/i;

function readRenderer(gl: WebGL2RenderingContext): string | null {
    // Firefox already unmasks gl.RENDERER and warns when the debug extension is asked for,
    // so only reach for the extension when the plain string is the masked placeholder
    const plain = gl.getParameter(gl.RENDERER) as unknown;
    if (typeof plain === "string" && plain && !MASKED_RENDERER.test(plain.trim())) return plain;
    const debug = gl.getExtension("WEBGL_debug_renderer_info");
    const unmasked = debug ? (gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) as unknown) : null;
    if (typeof unmasked === "string" && unmasked) return unmasked;
    return typeof plain === "string" && plain ? plain : null;
}

function release(gl: WebGL2RenderingContext | null): void {
    try {
        gl?.getExtension("WEBGL_lose_context")?.loseContext();
    } catch {
        /* already gone */
    }
}

export function probeWebGL(): WebGLProbe {
    if (typeof document === "undefined") return NO_WEBGL;
    let gl: WebGL2RenderingContext | null = null;
    try {
        let caveat = false;
        gl = document.createElement("canvas").getContext("webgl2", { failIfMajorPerformanceCaveat: true });
        if (!gl) {
            // Refused with the caveat flag: tell "software only" apart from "no WebGL2 at all"
            gl = document.createElement("canvas").getContext("webgl2");
            if (!gl) return NO_WEBGL;
            caveat = true;
        }
        if (gl.isContextLost()) return NO_WEBGL;
        const maxTextureSize = Number(gl.getParameter(gl.MAX_TEXTURE_SIZE)) || 0;
        return { webgl2: true, caveat, renderer: readRenderer(gl), maxTextureSize };
    } catch {
        return NO_WEBGL;
    } finally {
        release(gl);
    }
}

interface NetworkInformationLike {
    saveData?: boolean;
    effectiveType?: string;
}

interface NavigatorHints {
    connection?: NetworkInformationLike;
    deviceMemory?: number;
    hardwareConcurrency?: number;
}

export function readDeviceHints(): DeviceHints {
    if (typeof navigator === "undefined") return { saveData: false, slowNetwork: false, deviceMemory: null, cores: null };
    const nav = navigator as Navigator & NavigatorHints;
    const connection = nav.connection;
    const effectiveType = connection?.effectiveType ?? "";
    return {
        saveData: connection?.saveData === true,
        slowNetwork: effectiveType === "slow-2g" || effectiveType === "2g" || effectiveType === "3g",
        deviceMemory: typeof nav.deviceMemory === "number" ? nav.deviceMemory : null,
        cores: typeof nav.hardwareConcurrency === "number" && nav.hardwareConcurrency > 0 ? nav.hardwareConcurrency : null,
    };
}

/**
 * What lib/room/device-class autoStartTier reads: the UA, touch points, the screen's CSS size
 * (screen.*, which iOS keeps in portrait; not the viewport) and pixel ratio, the renderer and the
 * Chromium memory and core hints.
 */
export function readDeviceSignals(renderer: string | null, hints: DeviceHints): DeviceSignals {
    if (typeof window === "undefined") {
        return { userAgent: "", maxTouchPoints: 0, screenW: 0, screenH: 0, devicePixelRatio: 1, renderer, deviceMemory: hints.deviceMemory, cores: hints.cores };
    }
    return {
        userAgent: navigator.userAgent,
        maxTouchPoints: navigator.maxTouchPoints || 0,
        screenW: window.screen?.width || window.innerWidth,
        screenH: window.screen?.height || window.innerHeight,
        devicePixelRatio: window.devicePixelRatio || 1,
        renderer,
        deviceMemory: hints.deviceMemory,
        cores: hints.cores,
    };
}

/** The phone test the room (and LoafIntro's film choice) goes by, read live in the browser */
export function readPhoneViewport(): boolean {
    if (typeof window === "undefined") return true;
    return window.matchMedia("(max-width: 1023px)").matches || window.matchMedia("(pointer: coarse)").matches;
}

/**
 * LoafIntro's film is over: its boot script marks <html> with intro-done, and a visit that
 * never started it has neither intro-boot nor a pending mobile decoder check.
 */
export function introFinished(): boolean {
    if (typeof document === "undefined") return false;
    const classes = document.documentElement.classList;
    return classes.contains("intro-done") || (!classes.contains("intro-boot") && !classes.contains("intro-pending"));
}

/** Calls back once the intro is over (right away if it already is); returns the cancel */
export function whenIntroFinished(callback: () => void): () => void {
    if (introFinished()) {
        callback();
        return () => {};
    }
    const observer = new MutationObserver(() => {
        if (!introFinished()) return;
        observer.disconnect();
        callback();
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => observer.disconnect();
}

/**
 * A timeout that only counts a continuous visible stretch: it stops while the tab is hidden and
 * starts over, with the full time, when the tab is shown again. For waits on work that runs in
 * requestAnimationFrame (the room's readiness), which a hidden tab never runs. Returns the cancel.
 */
export function visibleTimeout(callback: () => void, ms: number): () => void {
    let timer: number | undefined;
    const stop = () => {
        window.clearTimeout(timer);
        timer = undefined;
    };
    const start = () => {
        if (timer !== undefined || document.hidden) return;
        timer = window.setTimeout(() => {
            timer = undefined;
            document.removeEventListener("visibilitychange", onVisibility);
            callback();
        }, ms);
    };
    const onVisibility = () => (document.hidden ? stop() : start());
    document.addEventListener("visibilitychange", onVisibility);
    start();
    return () => {
        stop();
        document.removeEventListener("visibilitychange", onVisibility);
    };
}
