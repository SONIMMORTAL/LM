import { afterEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { bakePrefetchProgress, clearPrefetched, prefetchBakeFirstFrame, takePrefetched } from '../src/lib/room/bake/prefetch.ts';
import { BAKE_BASE, BAKE_FIRST_BYTES, BAKE_FIRST_GLB, BAKE_FIRST_LIGHTMAP } from '../src/lib/room/bake/first-frame.generated.ts';
import { BAKE_FALLBACK_MS, BAKE_WAIT_MS, PROBE_PARSE_MS, PROBE_WINDOW_MS, firstFrameDownloadLate } from '../src/lib/room/bake/first-frame-wait.ts';
import { createWarmCounter } from '../src/lib/room/zone-warm.ts';

const GLB = BAKE_BASE + BAKE_FIRST_GLB;
const LM = BAKE_BASE + BAKE_FIRST_LIGHTMAP;
const realFetch = globalThis.fetch;

interface Call {
    url: string;
    signal: AbortSignal | undefined;
}

/** A fetch whose bodies are `size` bytes in two chunks; records every call */
function fakeFetch(size: number, calls: Call[]): typeof fetch {
    return (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        calls.push({ url, signal: init?.signal ?? undefined });
        const half = Math.floor(size / 2);
        const body = new ReadableStream<Uint8Array>({
            start(controller) {
                controller.enqueue(new Uint8Array(half).fill(1));
                controller.enqueue(new Uint8Array(size - half).fill(2));
                controller.close();
            },
        });
        return new Response(body, { status: 200 });
    }) as typeof fetch;
}

afterEach(() => {
    clearPrefetched();
    globalThis.fetch = realFetch;
});

describe('bake prefetch', () => {
    test('each prefetched buffer is handed out once, then a fresh fetch', async () => {
        const calls: Call[] = [];
        globalThis.fetch = fakeFetch(10, calls);
        prefetchBakeFirstFrame();
        prefetchBakeFirstFrame();
        assert.deepEqual(calls.map((c) => c.url), [GLB, LM], 'one fetch per file, once per page');
        const first = await takePrefetched(GLB);
        assert.equal(first.byteLength, 10);
        assert.deepEqual([...new Uint8Array(first)], [1, 1, 1, 1, 1, 2, 2, 2, 2, 2], 'chunks joined in order');
        await takePrefetched(GLB);
        assert.equal(calls.length, 3, 'the second take fetches again');
    });

    test('progress counts body bytes as they arrive, against both files', async () => {
        const calls: Call[] = [];
        globalThis.fetch = fakeFetch(100, calls);
        assert.equal(bakePrefetchProgress(), null, 'no prefetch, nothing to judge');
        prefetchBakeFirstFrame();
        await Promise.all([takePrefetched(GLB), takePrefetched(LM)]);
        const progress = bakePrefetchProgress();
        assert.ok(progress);
        assert.equal(progress.received, 200);
        assert.equal(progress.total, BAKE_FIRST_BYTES);
        assert.ok(progress.startedAt >= 0);
    });

    test('clearPrefetched aborts every bake download still running and resets', async () => {
        const calls: Call[] = [];
        globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
            calls.push({ url: String(input), signal: init?.signal ?? undefined });
            return new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))));
        }) as typeof fetch;
        prefetchBakeFirstFrame();
        const taken = takePrefetched(GLB);
        clearPrefetched();
        assert.ok(calls.every((c) => c.signal?.aborted), 'both downloads aborted');
        await assert.rejects(taken, /aborted/);
        assert.equal(bakePrefetchProgress(), null);
        prefetchBakeFirstFrame();
        assert.equal(calls.length, 4, 'a later prefetch starts again');
    });
});

describe('first-frame wait', () => {
    const total = 1_000_000;
    const deadline = 10_000;

    test('no verdict before the window, once complete, or without a prefetch', () => {
        assert.equal(firstFrameDownloadLate(null, [], 5000, deadline), false);
        assert.equal(firstFrameDownloadLate({ startedAt: 0, received: 0, total }, [], PROBE_WINDOW_MS - 1, deadline), false);
        assert.equal(firstFrameDownloadLate({ startedAt: 0, received: total, total }, [], 9_900, deadline), false);
    });

    test('a link that brings it in time stays baked', () => {
        // 300 kB in 3 s (100 B/ms): the other 700 kB by 10 s, too late; but 400 kB over the last 1.5 s is 266 B/ms
        const progress = { startedAt: 0, received: 300_000, total };
        assert.equal(firstFrameDownloadLate(progress, [], 3000, deadline), true, 'whole-download rate alone: late');
        assert.equal(firstFrameDownloadLate({ ...progress, received: 500_000 }, [{ t: 1500, received: 100_000 }], 3000, deadline), false, 'the recent rate is enough');
    });

    test('a link too slow for the deadline goes live early', () => {
        // 200 kB in 4 s: 800 kB more at 50 B/ms is 16 s more
        assert.equal(firstFrameDownloadLate({ startedAt: 0, received: 200_000, total }, [{ t: 2000, received: 100_000 }], 4000, deadline), true);
        assert.equal(firstFrameDownloadLate({ startedAt: 0, received: 0, total }, [], 2000, deadline), true, 'nothing at all after the window');
    });

    test('the parse time is kept free before the deadline', () => {
        // 900 kB in 9 s at 100 B/ms: the last 100 kB lands at 10 s, the deadline
        const at = 9_000;
        const progress = { startedAt: 0, received: 900_000, total };
        assert.equal(firstFrameDownloadLate(progress, [], at, deadline + PROBE_PARSE_MS), false);
        assert.equal(firstFrameDownloadLate(progress, [], at, deadline + PROBE_PARSE_MS - 1), true);
    });

    test('the fallback path fits inside the gate (16 s) with a second to spare', () => {
        // bake wait + live art after a fallback + the compile cap (ZoneLoader 2.5 s) + about a second before Readiness mounts
        assert.ok((BAKE_WAIT_MS + BAKE_FALLBACK_MS) / 1000 + 2.5 + 1 <= 15);
    });
});

describe('zone warm counter', () => {
    test('waiters run once both zones show, and a cancelled one never runs nor stays held', () => {
        const counter = createWarmCounter(2);
        let ran = 0;
        let cancelledRan = 0;
        counter.onWarm(() => ran++);
        const cancel = counter.onWarm(() => cancelledRan++);
        assert.equal(counter.waiting(), 2);
        cancel();
        assert.equal(counter.waiting(), 1, 'the cancelled waiter is gone');
        counter.warmed(1);
        assert.equal(ran, 0);
        counter.warmed(1);
        assert.equal(ran, 1);
        assert.equal(cancelledRan, 0);
        assert.equal(counter.waiting(), 0);
        let late = 0;
        counter.onWarm(() => late++);
        assert.equal(late, 1, 'already warm: at once');
        counter.warmed(-1);
        counter.onWarm(() => late++);
        assert.equal(late, 1, 'a zone gone: waits again');
    });
});
