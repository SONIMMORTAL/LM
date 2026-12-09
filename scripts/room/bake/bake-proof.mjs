#!/usr/bin/env node
// The owner's proof sheet for the baked room in the browser (plan 3.2, phase 2): one tall JPEG
// that reads on a phone. The approved look (Cycles, re-rendered from room.blend with the current
// posters) beside the browser render of the packed room per tier, a close-up pair, an optional
// before/after strip, and the per-tier download and GPU numbers against the budgets.
//
//   NODE_PATH=node_modules node scripts/room/bake/bake-proof.mjs --approved <dir> --version <N> \
//       --shots <viewer shots dir> --site <out/site> --out <file.jpg> [--before <png> --after <png>]
//
// --approved: render_lookdev.py's output (<camera>-v<N>.png graded, -neutral.png); --shots: the
// viewer check's <tier>/<pose>-full.png and high/<pose>-graded.png. Never feed it the approved
// look-dev stills of 2026-12-08 (they carry retired stickers): re-render.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";

const argv = process.argv.slice(2);
const opt = (k, d) => {
    const i = argv.indexOf(`--${k}`);
    return i >= 0 ? argv[i + 1] : d;
};
const AP = opt("approved");
const V = opt("version");
const SHOTS = opt("shots");
const SITE = opt("site");
const OUT = opt("out");
const W = 1200;
const M = 28;
const INNER = W - 2 * M;
const GAP = 16;
const BG = "#101010";
const FG = "#f2f2f2";
const DIM = "#b9b9b9";
const ACCENT = "#9fd3a0";
const WARN = "#f0c674";
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function textBlock(lines, width, { lineGap = 1.28 } = {}) {
    const out = [];
    for (const line of lines) {
        const size = line.size ?? 30;
        const perLine = Math.floor(width / (size * 0.5));
        const words = String(line.text).split(" ");
        let cur = "";
        const wrapped = [];
        for (const w of words) {
            if ((cur + " " + w).trim().length > perLine) {
                wrapped.push(cur.trim());
                cur = w;
            } else cur += " " + w;
        }
        if (cur.trim()) wrapped.push(cur.trim());
        wrapped.forEach((t) => out.push({ ...line, text: t, size }));
        if (line.space) out.push({ text: "", size: line.space });
    }
    let y = 0;
    const tspans = out.map((l) => {
        y += l.size * lineGap;
        return `<text x="${l.x ?? 0}" y="${y - l.size * 0.3}" font-family="Helvetica Neue, Helvetica, Arial, sans-serif" font-size="${l.size}" font-weight="${l.bold ? 700 : 400}" fill="${l.colour ?? FG}">${esc(l.text)}</text>`;
    });
    const height = Math.ceil(y + 4);
    return { svg: Buffer.from(`<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">${tspans.join("")}</svg>`), height };
}
const layers = [];
let top = M;
function text(lines, left = M, width = INNER) {
    const b = textBlock(lines, width);
    layers.push({ input: b.svg, left, top });
    return b.height;
}
async function image(path, width) {
    const img = sharp(path).resize({ width });
    const { data, info } = await img.png().toBuffer({ resolveWithObject: true });
    return { buf: data, w: info.width, h: info.height };
}
// two images side by side with a caption over each
async function pair(title, sub, left, right, colW = (INNER - GAP) / 2) {
    top += text([{ text: title, size: 34, bold: true }, ...(sub ? [{ text: sub, size: 24, colour: DIM }] : [])]) + 6;
    const a = await image(left.path, Math.round(colW));
    const b = await image(right.path, Math.round(colW));
    const capH = Math.max(textBlock([{ text: left.caption, size: 24 }], colW).height, textBlock([{ text: right.caption, size: 24 }], colW).height);
    const x0 = M + (INNER - 2 * colW - GAP) / 2;
    text([{ text: left.caption, size: 24, colour: ACCENT }], x0, colW);
    text([{ text: right.caption, size: 24, colour: ACCENT }], x0 + colW + GAP, colW);
    top += capH + 4;
    layers.push({ input: a.buf, left: Math.round(x0), top });
    layers.push({ input: b.buf, left: Math.round(x0 + colW + GAP), top });
    top += Math.max(a.h, b.h) + 34;
}

const man = Object.fromEntries(["high", "mid-desktop", "mid-phone", "low"].map((t) => [t, JSON.parse(readFileSync(join(SITE, `manifest.${t}.json`)))]));
top += text([
    { text: "The baked room in the browser", size: 46, bold: true },
    { text: `Bake v${man.high.bake.version} (${man.high.bake.bake_hash}), packed for the four quality tiers. Left: the approved look, rendered again from the same scene with today's posters. Right: the packed room in Chrome (three.js, Apple M3, Metal), lightmap only.`, size: 26, colour: DIM, space: 8 },
    { text: "Expected difference: no reflections yet (the ceiling, joists and glossy bits lose their sheen until the reflection-probe stage), and the live pieces (cans, sneakers, stock, speakers, the TV picture) are not in this test scene.", size: 26, colour: WARN },
]) + 18;
const ap = (cam, graded) => join(AP, `${cam}-v${V}${graded ? "" : "-neutral"}.png`);
const sh = (tier, name) => join(SHOTS, tier, name);
await pair("High (desktop, with the High grade)", "the grade is build_scene's split-tone, applied in the viewer as a post pass", { path: ap("desktop_overview", true), caption: "approved look (Cycles)" }, { path: sh("high", "desktop_overview-graded.png"), caption: "browser, High" });
await pair("Mid (desktop, no grade)", null, { path: ap("desktop_overview", false), caption: "approved look (Cycles)" }, { path: sh("mid-desktop", "desktop_overview-full.png"), caption: "browser, Mid desktop" });
await pair("Phone (no grade)", "Mid phone and Low use the same first frame; Low stays on it", { path: ap("phone_overview", false), caption: "approved look (Cycles)" }, { path: sh("low", "phone_overview-full.png"), caption: "browser, Low (the weakest tier)" }, 400);
await pair("Close-up: the screen wall", null, { path: ap("detail_screen_wall", true), caption: "approved look (Cycles)" }, { path: sh("high", "detail_screen_wall-graded.png"), caption: "browser, High" });
const before = opt("before");
const after = opt("after");
if (before && after) await pair("Fixed: thin parts on Mid and Low", "the crate's rims and divider, the pipes and the pendant cord came out black at the smaller lightmap sizes", { path: before, caption: "before (bake v3, Low)" }, { path: after, caption: `after (bake v${man.high.bake.version}, Low)` });

// the numbers
top += text([{ text: "Download and graphics memory per tier", size: 34, bold: true }, { text: "First frame = what must arrive before the room shows (files + the texture decoder and loader code, uncompressed). GPU = the static room's textures and geometry on the worst device class for that tier.", size: 22, colour: DIM }]) + 8;
const cols = [M, M + 250, M + 560, M + 760, M + 1000];
const row = (cells, size = 25, colour = FG, bold = false) => {
    const h = textBlock([{ text: "X", size }], 200).height;
    cells.forEach((c, i) => text([{ text: c, size, colour: Array.isArray(colour) ? colour[i] : colour, bold }], cols[i], (cols[i + 1] ?? W - M) - cols[i] - 8));
    top += h + 2;
};
row(["tier", "first frame MB (budget)", "later MB", "GPU MiB (budget)", "draw calls"], 23, DIM, true);
for (const [t, m] of Object.entries(man)) {
    const d = m.measurements.download_mb;
    const g = m.measurements.gpu_mib;
    const worst = Math.max(...m.budgets.gpu_checked_on.map((dev) => g[dev].steady_total_mib));
    const okF = d.first_frame_total <= Math.min(m.budgets.plan_first_frame_mb, m.budgets.tier_budgets.firstFrameMB);
    const okG = worst <= m.budgets.plan_static_room_gpu_mib;
    row([t, `${d.first_frame_total.toFixed(2)} (${Math.min(m.budgets.plan_first_frame_mb, m.budgets.tier_budgets.firstFrameMB)})`, d.later.toFixed(2), `${worst.toFixed(1)} (${m.budgets.plan_static_room_gpu_mib})`, `${m.measurements.draw_calls} of ${m.budgets.tier_budgets.maxDrawCalls}`], 25, [FG, okF ? ACCENT : WARN, FG, okG ? ACCENT : WARN, FG]);
}
top += 16;
top += text([{ text: `Green = within budget. Every tier draws the same first frame (one ${(man.high.glb.bytes / 1e6).toFixed(2)} MB room file + one ${(man.high.files.find((f) => f.file === man.high.lightmap.first_frame).bytes / 1e6).toFixed(2)} MB lightmap); High and Mid then fetch sharper lightmaps and textures in the background.`, size: 22, colour: DIM }]);
top += M;
await sharp({ create: { width: W, height: Math.ceil(top), channels: 3, background: BG } }).composite(layers).jpeg({ quality: 86, mozjpeg: true }).toFile(OUT);
console.log(`wrote ${OUT} (${W} x ${Math.ceil(top)})`);
