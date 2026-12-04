#!/usr/bin/env node
/**
 * Captures the poster room's stills (components/room/PosterRoom) from the running 3D room:
 * the overview at High on a 1920×1080 desktop, and the phone's map view on a 390×844 iPhone
 * profile, with every DOM overlay (HUD, player, labels) hidden so only the canvas shows.
 * Writes optimised WebPs to public/room/poster/. Re-run it whenever the room's look changes,
 * then check the hotspot positions in PosterRoom (DESKTOP_SPOTS, PHONE_SPOTS) still sit on
 * their props.
 *
 *   node scripts/room/capture-poster.mjs [--base http://localhost:3210]
 *
 * Needs the dev (or production) server running and Google Chrome installed (CHROME_PATH to
 * point elsewhere). Starts its own headless Chrome with a throwaway profile and muted audio,
 * on a debugging port Chrome picks itself (read back from the profile, so it can never talk to
 * another Chrome already listening somewhere), and removes both when it's done.
 */

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const args = process.argv.slice(2);
const arg = (name, fallback) => {
    const at = args.indexOf(`--${name}`);
    return at >= 0 && args[at + 1] ? args[at + 1] : fallback;
};
const BASE = arg("base", "http://localhost:3210").replace(/\/$/, "");
const CHROME = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const OUT = resolve(dirname(fileURLToPath(import.meta.url)), "../../public/room/poster");

const IPHONE_UA =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";

const SHOTS = [
    {
        name: "desktop",
        url: `${BASE}/?room=1&quality=high`,
        metrics: { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false },
        widths: [1920, 1280],
    },
    {
        name: "phone",
        url: `${BASE}/?room=1`,
        metrics: { width: 390, height: 844, deviceScaleFactor: 3, mobile: true },
        touch: true,
        userAgent: IPHONE_UA,
        widths: [1170, 780],
    },
];

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function startChrome() {
    const profile = mkdtempSync(join(tmpdir(), "loaf-poster-"));
    const chrome = spawn(
        CHROME,
        [
            "--headless=new",
            "--remote-debugging-port=0",
            `--user-data-dir=${profile}`,
            "--mute-audio",
            "--no-first-run",
            "--no-default-browser-check",
            "--disable-extensions",
            "--hide-scrollbars",
            "--enable-gpu",
            "--ignore-gpu-blocklist",
            "--disable-background-timer-throttling",
            "--disable-renderer-backgrounding",
            "about:blank",
        ],
        { stdio: "ignore" },
    );
    // Chrome writes the port it took, and the browser target's path, into the profile
    const portFile = join(profile, "DevToolsActivePort");
    let endpoint = null;
    for (let i = 0; i < 150 && !endpoint; i++) {
        const [port, path] = existsSync(portFile) ? readFileSync(portFile, "utf8").split("\n") : [];
        if (port && path) endpoint = `ws://127.0.0.1:${port.trim()}${path.trim()}`;
        else await sleep(100);
    }
    if (!endpoint) {
        chrome.kill("SIGKILL");
        rmSync(profile, { recursive: true, force: true });
        throw new Error("Chrome didn't open a debugging port");
    }

    const socket = new WebSocket(endpoint);
    await new Promise((open, fail) => {
        socket.addEventListener("open", open, { once: true });
        socket.addEventListener("error", fail, { once: true });
    });
    let nextId = 0;
    const pending = new Map();
    socket.addEventListener("message", (event) => {
        const message = JSON.parse(event.data);
        const waiter = message.id ? pending.get(message.id) : undefined;
        if (!waiter) return;
        pending.delete(message.id);
        if (message.error) waiter.fail(new Error(JSON.stringify(message.error)));
        else waiter.done(message.result);
    });
    const send = (method, params = {}, sessionId) =>
        new Promise((done, fail) => {
            const id = ++nextId;
            pending.set(id, { done, fail });
            socket.send(JSON.stringify({ id, method, params, sessionId }));
        });
    const stop = async () => {
        try {
            await send("Browser.close");
        } catch {
            /* already gone */
        }
        socket.close();
        await sleep(400);
        chrome.kill("SIGKILL");
        await sleep(200);
        rmSync(profile, { recursive: true, force: true });
    };
    return { send, stop };
}

async function capture(browser, shot) {
    const { targetId } = await browser.send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await browser.send("Target.attachToTarget", { targetId, flatten: true });
    const page = (method, params) => browser.send(method, params, sessionId);
    const evaluate = async (expression) => {
        const result = await page("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
        if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
        return result.result.value;
    };

    await page("Page.enable");
    await page("Runtime.enable");
    await page("Emulation.setDeviceMetricsOverride", { ...shot.metrics, screenWidth: shot.metrics.width, screenHeight: shot.metrics.height });
    if (shot.touch) await page("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    if (shot.userAgent) await page("Emulation.setUserAgentOverride", { userAgent: shot.userAgent });
    await page("Emulation.setFocusEmulationEnabled", { enabled: true });
    // No intro film: straight to the room
    await page("Page.addScriptToEvaluateOnNewDocument", { source: "try { sessionStorage.setItem('hasSeenIntro', 'true') } catch (e) {}" });
    await page("Page.navigate", { url: shot.url });

    // The HUD fades in once the shutter is up and P0 is on screen
    const started = Date.now();
    let ready = false;
    while (!ready && Date.now() - started < 60_000) {
        await sleep(500);
        // The HUD's bag button is the last thing the room shows; the shutter's LOADING has gone by then
        ready = await evaluate(
            `(() => {
                if (!document.querySelector("canvas")) return false;
                const bar = document.querySelector("[aria-label^='Open bag']")?.closest(".absolute");
                if (bar) return getComputedStyle(bar).opacity === "1";
                return !/LOADING/i.test(document.body.innerText);
            })()`,
        ).catch(() => false);
    }
    if (!ready) throw new Error(`${shot.name}: the room never came up at ${shot.url}`);
    // The camera's glide in from the street, and the last textures
    await sleep(6000);

    // Only the canvas: the HUD, the player pill, the zone labels and the dev badge go
    await evaluate(`(() => {
        const style = document.createElement("style");
        style.textContent = "body * { visibility: hidden !important; } canvas { visibility: visible !important; }";
        document.head.append(style);
        window.scrollTo(0, 0);
    })()`);
    await sleep(600);
    const { data } = await page("Page.captureScreenshot", { format: "png" });
    await browser.send("Target.closeTarget", { targetId });

    const png = Buffer.from(data, "base64");
    for (const width of shot.widths) {
        const file = join(OUT, `room-${shot.name}-${width}.webp`);
        const info = await sharp(png).resize({ width }).webp({ quality: 72, effort: 6 }).toFile(file);
        console.log(`${file}  ${info.width}×${info.height}  ${(info.size / 1024).toFixed(0)} KB`);
    }
}

mkdirSync(OUT, { recursive: true });
const browser = await startChrome();
try {
    for (const shot of SHOTS) await capture(browser, shot);
} finally {
    await browser.stop();
}
