import assert from "node:assert/strict";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { INTRO_BOOT } from "../src/components/home/intro-boot.ts";
import { INTRO_ELIGIBILITY_EVENT, ROOM_READY_EVENT } from "../src/components/home/intro-handoff.ts";

const smooth = { supported: true, smooth: true, powerEfficient: true };

// Exercise the same inline script served before hydration, including its media URLs and timers.
function boot(options: {
    desktop?: boolean;
    reduced?: boolean;
    saveData?: boolean;
    seen?: boolean;
    decoder?: typeof smooth | null;
    blocked?: boolean;
} = {}) {
    const classes = new Set<string>();
    const classList = Object.assign(classes, { remove: classes.delete.bind(classes) });
    const timers = new Map<number, () => void>();
    let now = 0;
    const requests: string[] = [];
    const video = Object.assign(new EventTarget(), {
        src: "", muted: false, paused: true, currentTime: 0,
        play() {
            requests.push(this.src);
            if (options.blocked) return Promise.reject(new Error("autoplay denied"));
            this.paused = false;
            return Promise.resolve();
        },
        pause() { this.paused = true; },
        removeAttribute() { this.src = ""; },
        load() {},
        getVideoPlaybackQuality: () => ({ totalVideoFrames: 12, droppedVideoFrames: 0 }),
    });
    const image = { src: "" };
    const document = Object.assign(new EventTarget(), {
        documentElement: { classList },
        getElementById(id: string) {
            if (id === "loaf-intro-film") return video;
            if (id === "loaf-intro-image") return image;
            return { style: {}, removeAttribute() {} };
        },
    });
    const timer = (callback: () => void, ms: number) => timers.set(ms, callback);
    runInNewContext(INTRO_BOOT, {
        document,
        navigator: {
            connection: { saveData: options.saveData },
            mediaCapabilities: options.decoder === null ? undefined : { decodingInfo: async () => options.decoder ?? smooth },
        },
        sessionStorage: { getItem: () => options.seen, setItem() {} },
        matchMedia: (q: string) => ({ matches: q.includes("reduced-motion") ? options.reduced : !options.desktop }),
        Date: { now: () => now }, setInterval: timer, clearInterval() {}, setTimeout: timer,
    });
    return {
        classList, requests, document, video, image,
        async gate(eligible: boolean) {
            document.dispatchEvent(new CustomEvent(INTRO_ELIGIBILITY_EVENT, { detail: eligible }));
            await new Promise((resolve) => setImmediate(resolve));
        },
        tick(ms: number, at = ms) {
            now = at;
            const fire = timers.get(ms);
            assert.ok(fire, `no timer for ${ms} ms`);
            fire();
        },
    };
}

test("mobile waits for the device probe and requires a smooth, efficient decoder", async () => {
    const older = boot();
    await older.gate(false);
    assert.ok(!older.classList.has("intro-boot"));
    assert.deepEqual(older.requests, []);
    for (const options of [
        { reduced: true }, { saveData: true }, { seen: true }, { decoder: null },
        { decoder: { ...smooth, smooth: false } }, { decoder: { ...smooth, powerEfficient: false } },
        { decoder: { ...smooth, supported: false } },
    ]) {
        const page = boot(options);
        await page.gate(true);
        assert.ok(!page.classList.has("intro-boot"));
        assert.ok(!page.classList.has("intro-pending"));
        assert.deepEqual(page.requests, []);
        assert.equal(page.video.src, "");
        assert.equal(page.image.src, "");
    }
});

test("an eligible phone plays the lighter cut muted, then hands off to the room", async () => {
    const page = boot();
    assert.deepEqual(page.requests, []);
    await page.gate(true);
    assert.ok(page.classList.has("intro-boot"));
    assert.ok(!page.classList.has("intro-pending"));
    assert.deepEqual(page.requests, ["/intro/loaf-intro-mobile.mp4"]);
    assert.ok(page.video.muted);
    page.video.dispatchEvent(new Event("playing"));
    page.document.dispatchEvent(new Event(ROOM_READY_EVENT));
    page.tick(1200);
    assert.ok(page.classList.has("intro-done"));
    assert.ok(page.video.paused);
});

test("late probes, slow loading, an already ready room and blocked autoplay skip without retries", async () => {
    const late = boot();
    late.tick(1500);
    await late.gate(true);
    assert.deepEqual(late.requests, []);
    const ready = boot();
    ready.document.dispatchEvent(new Event(ROOM_READY_EVENT));
    await ready.gate(true);
    assert.deepEqual(ready.requests, []);
    for (const blocked of [true, false]) {
        const page = boot({ blocked });
        await page.gate(true);
        if (!blocked) page.tick(1500);
        assert.ok(page.classList.has("intro-done"));
        assert.equal(page.image.src, "");
        assert.equal(page.video.src, "");
    }
});

test("mobile playback stops on buffering, a frozen clock, errors or excessive dropped frames", async () => {
    for (const failure of ["waiting", "stalled", "error", "frozen", "dropped"]) {
        const page = boot();
        await page.gate(true);
        page.video.dispatchEvent(new Event("waiting"));
        page.video.dispatchEvent(new Event("playing"));
        assert.ok(!page.video.paused);
        if (failure === "dropped") {
            page.video.getVideoPlaybackQuality = () => ({ totalVideoFrames: 12, droppedVideoFrames: 2 });
            page.tick(250);
        } else if (failure === "frozen") page.tick(250, 750);
        else page.video.dispatchEvent(new Event(failure));
        assert.ok(page.video.paused, failure);
        assert.equal(page.video.src, "");
    }
});

test("desktop starts immediately and keeps its existing autoplay fallback", async () => {
    const page = boot({ desktop: true, blocked: true, decoder: null });
    assert.deepEqual(page.requests, ["/intro/loaf-intro-desktop.mp4"]);
    await page.gate(false);
    assert.equal(page.image.src, "/intro/loaf-intro-desktop.mp4");
});
