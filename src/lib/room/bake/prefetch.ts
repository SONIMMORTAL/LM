/**
 * The gate starts the baked room's two first-frame files (the glb and lm-rest-1024, the same on
 * every tier) as soon as it decides on a canvas tier, alongside the room's own chunk; the room
 * takes the bytes once its renderer exists (components/room/bake/baked-room loadBakedRoom).
 *
 * The two downloads count their bytes as they arrive (bakePrefetchProgress): the room's
 * Readiness uses that to give up on the baked first frame early on a link too slow to bring it
 * in time. clearPrefetched() aborts whatever is still downloading (the fallback to the live
 * room, or the room going away), so a dropped bake stops competing with the live room's art.
 *
 * In the main bundle: imports only the two names (first-frame.generated.ts), never the manifests.
 */

import { BAKE_BASE, BAKE_FIRST_BYTES, BAKE_FIRST_GLB, BAKE_FIRST_LIGHTMAP } from "./first-frame.generated.ts";

const prefetched = new Map<string, Promise<ArrayBuffer>>();
/** Every download still running (prefetched or fetched fresh), so clearPrefetched can abort it */
const running = new Set<AbortController>();
let started = false;
/** performance.now() when the prefetch started, or -1 */
let startedAt = -1;
/** Body bytes of the two first-frame files received so far (decoded: what the file holds) */
let received = 0;

/** Read a response's body to the end, counting its bytes into `received` as they arrive */
async function readCounting(response: Response): Promise<ArrayBuffer> {
    const reader = response.body?.getReader();
    if (!reader) {
        const buffer = await response.arrayBuffer();
        received += buffer.byteLength;
        return buffer;
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        size += value.byteLength;
        received += value.byteLength;
    }
    const out = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
        out.set(chunk, offset);
        offset += chunk.byteLength;
    }
    return out.buffer;
}

function fetchBuffer(url: string, count: boolean): Promise<ArrayBuffer> {
    const controller = new AbortController();
    running.add(controller);
    return fetch(url, { credentials: "same-origin", signal: controller.signal })
        .then((response) => {
            if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
            return count ? readCounting(response) : response.arrayBuffer();
        })
        .finally(() => running.delete(controller));
}

/** fetch() the glb and the first lightmap as ArrayBuffers, once per page (until clearPrefetched) */
export function prefetchBakeFirstFrame(): void {
    if (started || typeof fetch !== "function") return;
    started = true;
    startedAt = performance.now();
    received = 0;
    for (const file of [BAKE_FIRST_GLB, BAKE_FIRST_LIGHTMAP]) {
        const url = BAKE_BASE + file;
        const pending = fetchBuffer(url, true);
        // Whoever takes it sees the failure; nobody taking it isn't an unhandled rejection
        pending.catch(() => {});
        prefetched.set(url, pending);
    }
}

/**
 * The prefetched bytes for `url`, or a fresh fetch. Each buffer is handed out once: KTX2Loader
 * transfers its buffer to a worker, so it can't be read twice.
 */
export function takePrefetched(url: string): Promise<ArrayBuffer> {
    const pending = prefetched.get(url);
    if (pending) {
        prefetched.delete(url);
        return pending;
    }
    return fetchBuffer(url, false);
}

export interface PrefetchProgress {
    /** performance.now() when the downloads started */
    startedAt: number;
    /** Bytes received so far */
    received: number;
    /** Bytes the two files hold */
    total: number;
}

/** How far the first-frame downloads are, or null when no prefetch is running for this visit */
export function bakePrefetchProgress(): PrefetchProgress | null {
    if (!started) return null;
    return { startedAt, received, total: BAKE_FIRST_BYTES };
}

/** Abort every bake download still running and forget anything not yet taken; the next prefetchBakeFirstFrame() starts again */
export function clearPrefetched(): void {
    for (const controller of running) controller.abort();
    running.clear();
    prefetched.clear();
    started = false;
    startedAt = -1;
    received = 0;
}
