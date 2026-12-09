/**
 * Telling a slow GPU from a frame-rate cap. Pure, so the tests can walk it; the room's runtime
 * monitor (components/room/scene/RoomCanvas) and the grade's guard (scene/PostFX) feed it.
 *
 * Why: iOS Low Power Mode caps requestAnimationFrame at 30 fps, and so do Android battery savers
 * and Chrome's Energy Saver. The old monitor called anything under 40 fps slow, so a capped
 * iPhone 16 Pro Max stepped Mid down to Low within four station glides and saved it (2026-12-09).
 * Rendered frames can't tell the two apart: under a cap and on a slow GPU alike they arrive at
 * 30 fps. The bare cadence can: requestAnimationFrame callbacks while nothing is drawn arrive at
 * the display's rate on a slow GPU, and at the capped rate under a cap. So a "slow" verdict only
 * counts once a bare-cadence probe has run, and only when the cadence is well above both the cap
 * line and the rate the room actually rendered at.
 */

/** A bare requestAnimationFrame cadence: the rate the browser offers frames at right now */
export interface Cadence {
    hz: number;
    medianMs: number;
    /** Intervals it was measured from */
    samples: number;
}

/** Fewer intervals than this and the cadence is unknown */
export const CADENCE_MIN_SAMPLES = 6;
/** A cadence at or under this is a frame cap (Low Power Mode, battery savers, Energy Saver): 30 fps plus slack */
export const FRAME_CAP_MAX_HZ = 35;

/** The cadence from rAF intervals (ms); a hidden tab's or a stall's gaps (over 250 ms) are left out */
export function cadenceFrom(intervals: readonly number[]): Cadence | null {
    const usable = intervals.filter((ms) => ms > 2 && ms < 250).sort((a, b) => a - b);
    if (usable.length < CADENCE_MIN_SAMPLES) return null;
    const mid = usable.length >> 1;
    const medianMs = usable.length % 2 ? usable[mid] : (usable[mid - 1] + usable[mid]) / 2;
    return { hz: 1000 / medianMs, medianMs, samples: usable.length };
}

export function isFrameCap(cadence: Cadence | null): boolean {
    return cadence !== null && cadence.hz <= FRAME_CAP_MAX_HZ;
}

/** Rendering at this share of the cadence or better is keeping up with what the browser offers */
export const KEEPING_UP = 0.75;

export type SlowJudgement =
    /** The browser offers frames faster than the room renders them: the room really is slow */
    | "slow"
    /** The browser itself offers few frames (a cap), or the room keeps up with it: nothing to fix */
    | "capped"
    /** No cadence (hidden, or the probe couldn't run): don't act */
    | "unknown";

/**
 * Whether frames rendered at `renderedFps` are slow given the bare cadence. `floorFps` is an
 * absolute line (MONITOR_DEFAULTS lowerPhone / lowerDesktop): at or over it nothing is slow
 * whatever the cadence, so a 120 Hz phone (Chrome on most current Androids runs
 * requestAnimationFrame at 120) drawing a steady 58 fps, or a 144 Hz monitor at 90, is fine
 */
export function judgeSlow(renderedFps: number, cadence: Cadence | null, floorFps = Number.POSITIVE_INFINITY): SlowJudgement {
    if (!cadence) return "unknown";
    if (isFrameCap(cadence)) return "capped";
    if (renderedFps >= cadence.hz * KEEPING_UP || renderedFps >= floorFps) return "capped";
    return "slow";
}

export interface MonitorOptions {
    /** One sample: frames over this long */
    windowMs: number;
    /** Samples per verdict */
    windows: number;
    /** Share of the samples that must agree */
    agree: number;
    /** fps under which a sample is slow: desktops (drei's default lower bound) */
    lowerDesktop: number;
    /** fps under which a sample is slow on a phone: 30 fps (a missed vsync) is acceptable there */
    lowerPhone: number;
    /** fps at or over which a sample is healthy (on a screen at up to 100 Hz; 100 above that) */
    upper: number;
    /** Verdicts that flip direction before the monitor settles for good */
    maxFlips: number;
}

export const MONITOR_DEFAULTS: MonitorOptions = {
    windowMs: 250,
    windows: 10,
    agree: 0.75,
    lowerDesktop: 40,
    lowerPhone: 27,
    upper: 55,
    maxFlips: 3,
};

export interface MonitorVerdict {
    direction: -1 | 1;
    /** Most of its frames were drawn at the moving DPR (a camera glide) */
    measuredMoving: boolean;
    /** The median sample, fps */
    fps: number;
}

/**
 * The runtime monitor's sampling: drei's PerformanceMonitor assumes frames arrive back to back;
 * with frameloop "demand" the gaps between on-demand frames would read as a slow GPU, so this
 * only samples while something marks the frames continuous (camera glides, crate flicks, page
 * flips: Ticker's isContinuous). It returns a verdict every `windows` samples when `agree` of
 * them sit under the lower bound (a decline) or at or over the upper (an incline). A decline is
 * only a candidate: the caller checks it against the bare cadence (judgeSlow) before acting.
 */
export class FrameMonitor {
    private readonly options: MonitorOptions;
    private readonly isPhone: boolean;
    private windowStart = 0;
    private frames = 0;
    private samples: number[] = [];
    private movingSamples = 0;
    private refresh = 0;
    private flips = 0;
    private last: -1 | 0 | 1 = 0;
    settled = false;

    constructor(isPhone: boolean, options: Partial<MonitorOptions> = {}) {
        this.isPhone = isPhone;
        this.options = { ...MONITOR_DEFAULTS, ...options };
    }

    /** The slow line for this device: absolute, whatever the screen's refresh rate */
    lower(): number {
        return this.isPhone ? this.options.lowerPhone : this.options.lowerDesktop;
    }

    /**
     * The bounds in use. The lower one never moves: drei raises it to 60 on screens above 100 Hz,
     * which made a 120 Hz Android at a steady 58 fps "slow" (2026-12-09 review). Only the healthy
     * line rises there, to 100, so an incline still means real headroom
     */
    bounds(): [number, number] {
        return [this.lower(), this.refresh > 100 ? 100 : this.options.upper];
    }

    /** One rendered frame at `now` (ms) */
    frame(now: number, continuous: boolean, moving: boolean): MonitorVerdict | null {
        if (this.settled) return null;
        if (!continuous) {
            this.windowStart = 0;
            return null;
        }
        if (!this.windowStart) {
            this.windowStart = now;
            this.frames = 0;
            return null;
        }
        this.frames++;
        const elapsed = now - this.windowStart;
        if (elapsed < this.options.windowMs) return null;
        const fps = (this.frames / elapsed) * 1000;
        this.refresh = Math.max(this.refresh, fps);
        this.samples.push(fps);
        if (moving) this.movingSamples++;
        this.windowStart = now;
        this.frames = 0;
        if (this.samples.length < this.options.windows) return null;
        const [lower, upper] = this.bounds();
        const need = this.samples.length * this.options.agree;
        const low = this.samples.filter((value) => value < lower).length;
        const high = this.samples.filter((value) => value >= upper).length;
        const sorted = [...this.samples].sort((a, b) => a - b);
        const median = sorted[sorted.length >> 1];
        const measuredMoving = this.movingSamples * 2 > this.samples.length;
        this.samples = [];
        this.movingSamples = 0;
        const direction: -1 | 0 | 1 = low > need ? -1 : high > need ? 1 : 0;
        if (direction === 0) return null;
        if (this.last !== 0 && direction !== this.last) this.flips++;
        this.last = direction;
        if (this.flips >= this.options.maxFlips) this.settled = true;
        return { direction, measuredMoving, fps: median };
    }
}
