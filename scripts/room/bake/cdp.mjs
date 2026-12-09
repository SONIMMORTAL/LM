// Minimal Chrome DevTools Protocol driver for the bake scripts: its own headless Chrome on a
// fixed debugging port with a throwaway profile, muted, GPU on (ANGLE/Metal on a Mac).
// Used by export-room.mjs. Nothing here touches the repo.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CHROME = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function launch({ port = 9471, profileRoot = tmpdir(), extraArgs = [] } = {}) {
    const profile = mkdtempSync(join(profileRoot, "bake-chrome-"));
    const args = [
        "--headless=new",
        `--remote-debugging-port=${port}`,
        `--user-data-dir=${profile}`,
        "--mute-audio",
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-extensions",
        "--hide-scrollbars",
        "--enable-gpu",
        "--use-angle=metal",
        "--ignore-gpu-blocklist",
        "--disable-background-timer-throttling",
        "--disable-renderer-backgrounding",
        "--disable-backgrounding-occluded-windows",
        "--autoplay-policy=no-user-gesture-required",
        ...extraArgs,
        "about:blank",
    ];
    const proc = spawn(CHROME, args, { stdio: "ignore" });
    let endpoint = null;
    for (let i = 0; i < 100 && !endpoint; i++) {
        try {
            const version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
            endpoint = version.webSocketDebuggerUrl;
        } catch {
            await sleep(150);
        }
    }
    if (!endpoint) {
        proc.kill("SIGKILL");
        rmSync(profile, { recursive: true, force: true });
        throw new Error(`Chrome did not open port ${port}`);
    }
    const ws = new WebSocket(endpoint);
    ws.binaryType = "arraybuffer";
    await new Promise((resolve, reject) => {
        ws.addEventListener("open", resolve, { once: true });
        ws.addEventListener("error", reject, { once: true });
    });
    let id = 0;
    const pending = new Map();
    const listeners = new Set();
    ws.addEventListener("message", (event) => {
        const msg = JSON.parse(event.data);
        if (msg.id && pending.has(msg.id)) {
            const { resolve, reject } = pending.get(msg.id);
            pending.delete(msg.id);
            if (msg.error) reject(new Error(JSON.stringify(msg.error)));
            else resolve(msg.result);
        } else for (const listener of listeners) listener(msg);
    });
    const send = (method, params = {}, sessionId) =>
        new Promise((resolve, reject) => {
            const i = ++id;
            pending.set(i, { resolve, reject });
            ws.send(JSON.stringify({ id: i, method, params, sessionId }));
        });
    const close = async () => {
        try {
            await send("Browser.close");
        } catch {}
        try {
            ws.close();
        } catch {}
        await sleep(500);
        try {
            proc.kill("SIGKILL");
        } catch {}
        await sleep(300);
        rmSync(profile, { recursive: true, force: true });
        return !existsSync(profile);
    };
    return { send, listeners, close, profile, proc };
}

export async function newPage(browser, { width = 1440, height = 900, dpr = 1, mobile = false, touch = false } = {}) {
    const { targetId } = await browser.send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await browser.send("Target.attachToTarget", { targetId, flatten: true });
    const s = (method, params) => browser.send(method, params, sessionId);
    const logs = [];
    browser.listeners.add((msg) => {
        if (msg.sessionId !== sessionId) return;
        if (msg.method === "Runtime.consoleAPICalled") logs.push(`${msg.params.type}: ${msg.params.args.map((a) => a.value ?? a.description ?? "").join(" ")}`);
        if (msg.method === "Runtime.exceptionThrown") logs.push(`exception: ${msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text}`);
    });
    await s("Page.enable");
    await s("Runtime.enable");
    await s("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: dpr, mobile, screenWidth: width, screenHeight: height });
    if (touch) await s("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await s("Emulation.setFocusEmulationEnabled", { enabled: true });
    const evaluate = async (expression) => {
        const r = await s("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
        if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
        return r.result.value;
    };
    const waitFor = async (expression, timeout = 60000, step = 250) => {
        const t0 = Date.now();
        while (Date.now() - t0 < timeout) {
            try {
                if (await evaluate(expression)) return true;
            } catch {}
            await sleep(step);
        }
        return false;
    };
    const shot = async (path) => {
        const r = await s("Page.captureScreenshot", { format: "png" });
        writeFileSync(path, Buffer.from(r.data, "base64"));
        return path;
    };
    return { s, evaluate, waitFor, shot, logs, targetId, sessionId };
}
