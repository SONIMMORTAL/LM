#!/usr/bin/env node
// Side-by-sides of the look-dev stills against the live room (plan phase 2, look-dev, gate D2).
//
//   NODE_PATH=node_modules node scripts/room/bake/lookdev-compare.mjs --version 1 \
//        --live /path/to/live-shots --out /path/to/lookdev-compare [--lookdev local-assets/room/blender/lookdev]
//
// Inputs: live-<camera>.png from live-shots.mjs; <camera>-v<N>*.png from render_lookdev.py.
// Writes per camera <camera>-v<N>-vs-live.png (live, Blender graded, Blender ungraded), plus, when
// the variants exist: desktop_overview-v<N>-tubes.png (tube colour comparison),
// desktop_overview-v<N>-grade.png (graded / ungraded / channel 3 alone) and
// desktop_overview-v<N>-standin.png (with and without the arcade cabinet stand-in). From v3 the
// owner's sheet is proof-sheet.mjs; this stays for close comparisons.
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const here = dirname(fileURLToPath(import.meta.url));
const args = Object.fromEntries(
    process.argv
        .slice(2)
        .join(" ")
        .split("--")
        .filter(Boolean)
        .map((kv) => {
            const [k, ...v] = kv.trim().split(" ");
            return [k, v.join(" ") || true];
        })
);
const V = args.version ?? "1";
const LOOKDEV = args.lookdev ?? join(here, "../../../local-assets/room/blender/lookdev");
const LIVE = args.live ?? "/tmp/live";
const OUT = args.out ?? "/tmp/lookdev-compare";
mkdirSync(OUT, { recursive: true });

const label = (text, width, height = 44) =>
    Buffer.from(
        `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg"><rect width="100%" height="100%" fill="#111"/><text x="14" y="${height * 0.68}" font-family="Helvetica, Arial, sans-serif" font-size="${Math.round(height * 0.5)}" fill="#eee">${text.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</text></svg>`
    );

/** Panels left to right, each resized to w x h, with a caption bar on top */
async function row(panels, w, h, out) {
    const bar = 44;
    const gap = 8;
    const width = panels.length * w + (panels.length - 1) * gap;
    const layers = [];
    for (const [i, p] of panels.entries()) {
        const left = i * (w + gap);
        layers.push({ input: label(p.caption, w, bar), left, top: 0 });
        layers.push({ input: await sharp(p.file).resize(w, h, { fit: "fill" }).toBuffer(), left, top: bar });
    }
    await sharp({ create: { width, height: h + bar, channels: 3, background: "#000" } })
        .composite(layers)
        .png()
        .toFile(out);
    console.log("wrote", out);
}

const L = (cam) => join(LIVE, `live-${cam}.png`);
const B = (cam, tag = "") => join(LOOKDEV, `${cam}-v${V}${tag}.png`);
const SIZES = { desktop_overview: [1440, 900], phone_overview: [585, 1266], detail_screen_wall: [1200, 750] };
const LIVE_NOTE = {
    desktop_overview: "live site, desktop 1440x900 (High, film look on)",
    phone_overview: "live site, phone 390x844 (its own Mid tier)",
    detail_screen_wall: "live site, same pose, drawn without the film look",
};
for (const [cam, [w, h]] of Object.entries(SIZES)) {
    if (!existsSync(B(cam))) continue;
    const panels = [];
    if (existsSync(L(cam))) panels.push({ file: L(cam), caption: LIVE_NOTE[cam] });
    panels.push({ file: B(cam), caption: `Blender look-dev v${V} (Cycles, PBR Neutral, High grade)` });
    if (existsSync(B(cam, "-neutral"))) panels.push({ file: B(cam, "-neutral"), caption: `v${V} without the grade (Mid, Low, phones)` });
    await row(panels, w, h, join(OUT, `${cam}-v${V}-vs-live.png`));
}
const D = "desktop_overview";
const tubes = [
    [B(D), "tubes 4000 K, white point at the tubes (pick)"],
    [B(D, "-tubes-code"), "tubes = site TUBE_COLOR (~7350 K)"],
    [B(D, "-tubes-4000k-d65"), "tubes 4000 K, no white balance (D65)"],
].filter(([f]) => existsSync(f));
if (tubes.length > 1) await row(tubes.map(([file, caption]) => ({ file, caption })), 960, 600, join(OUT, `${D}-v${V}-tubes.png`));
const grade = [
    [B(D), "graded (teal shadows, warm highlights)"],
    [B(D, "-neutral"), "ungraded (Mid, Low, phones)"],
    [B(D, "-ch3-only-neutral"), "light channel 3 alone (the wall screen)"],
].filter(([f]) => existsSync(f));
if (grade.length > 1) await row(grade.map(([file, caption]) => ({ file, caption })), 960, 600, join(OUT, `${D}-v${V}-grade.png`));
const standin = [
    [B(D, "-standin"), "with the arcade cabinet stand-in"],
    [B(D), "stand-in hidden (the D2 hero)"],
].filter(([f]) => existsSync(f));
if (standin.length > 1) await row(standin.map(([file, caption]) => ({ file, caption })), 960, 600, join(OUT, `${D}-v${V}-standin.png`));
