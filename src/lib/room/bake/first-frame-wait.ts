/**
 * How long the room waits for the baked first frame before it opens the live room instead, and
 * the slow-link check that gives up sooner. Pure, so `node --test` walks it; RoomScene's
 * Readiness runs it.
 *
 * The gate allows 16 s of visible time from the room's chunk landing to the shutter lifting.
 * The fallback path is: the bake wait, then the live room's art (BAKE_FALLBACK_MS at most),
 * then the shader compile (ZoneLoader's 2.5 s at most), plus up to about a second between the
 * gate's clock starting and Readiness mounting: 7.5 + 3.5 + 2.5 + 1 = 14.5 s, under 16.
 */

/** The baked first frame's wait, from Readiness's mount */
export const BAKE_WAIT_MS = 7500;
/** After a fallback, the live room's art gets this long (or until the live art's own 6 s from the mount, if later) */
export const BAKE_FALLBACK_MS = 3500;
/** How often Readiness checks */
export const BAKE_CHECK_MS = 500;
/** The download rate is measured over at least this much time */
export const PROBE_WINDOW_MS = 1500;
/** Parse, transcode and patch after the last byte: what the projection keeps free before the deadline */
export const PROBE_PARSE_MS = 1000;

export interface ProbeProgress {
    /** performance.now() when the downloads started */
    startedAt: number;
    /** Bytes received so far */
    received: number;
    /** Bytes the first-frame files hold */
    total: number;
}

/** One reading of `received`, taken at `t` */
export interface ProbeSample {
    t: number;
    received: number;
}

/**
 * Whether the first-frame files can't arrive in time: at the better of their whole-download rate
 * and their rate over the last PROBE_WINDOW_MS (the room's own chunk competes early on), the
 * rest would land later than `deadline` less PROBE_PARSE_MS. False until the downloads have run
 * PROBE_WINDOW_MS, once they're complete, or when there's no prefetch to judge.
 * `samples` are earlier readings, oldest first.
 */
export function firstFrameDownloadLate(progress: ProbeProgress | null, samples: readonly ProbeSample[], now: number, deadline: number): boolean {
    if (!progress || progress.startedAt < 0) return false;
    if (progress.received >= progress.total) return false;
    const elapsed = now - progress.startedAt;
    if (elapsed < PROBE_WINDOW_MS) return false;
    const overall = progress.received / elapsed;
    let recent = 0;
    for (let i = samples.length - 1; i >= 0; i--) {
        const sample = samples[i];
        if (now - sample.t < PROBE_WINDOW_MS) continue;
        recent = (progress.received - sample.received) / (now - sample.t);
        break;
    }
    const rate = Math.max(overall, recent);
    if (rate <= 0) return true;
    return now + (progress.total - progress.received) / rate + PROBE_PARSE_MS > deadline;
}
