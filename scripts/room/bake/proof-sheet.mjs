#!/usr/bin/env node
// The owner's proof sheet for the look-dev sign-off (plan phase 2, gate D2): one tall JPEG that
// reads on a phone. The desktop overview large (High tier, graded), the phone overview (as phones
// get it: no grade), the back-wall detail, and today's live room from the same poses, with short
// captions.
//
//   NODE_PATH=node_modules node scripts/room/bake/proof-sheet.mjs --version 3 \
//        --live <dir with live-<camera>.png> --out <file.jpg> [--lookdev local-assets/room/blender/lookdev]
//
// Inputs: <camera>-v<N>.png (graded), -neutral.png (no grade), -ch3-only-neutral.png (light
// channel 3 alone) from render_lookdev.py; live-<camera>.png from live-shots.mjs.
import { existsSync } from "node:fs";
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
const V = args.version ?? "3";
const LOOKDEV = args.lookdev ?? join(here, "../../../local-assets/room/blender/lookdev");
const LIVE = args.live ?? "/tmp/live";
const OUT = args.out ?? "/tmp/D2-lookdev.jpg";

const W = 1200; // narrow on purpose: on a phone the text lands at a readable size
const M = 30; // margin
const INNER = W - 2 * M;
const BG = "#101010";
const FG = "#f2f2f2";
const DIM = "#b9b9b9";
const ACCENT = "#9fd3a0";

const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** A block of text lines: [{text, size, colour, bold}] wrapped to `width` (rough, by character count) */
function textBlock(lines, width, { lineGap = 1.28, pad = 0 } = {}) {
    const out = [];
    for (const line of lines) {
        const size = line.size ?? 34;
        const perLine = Math.floor(width / (size * 0.5));
        const words = line.text.split(" ");
        let cur = "";
        const wrapped = [];
        for (const w of words) {
            if ((cur + " " + w).trim().length > perLine) {
                wrapped.push(cur.trim());
                cur = w;
            } else cur += " " + w;
        }
        if (cur.trim()) wrapped.push(cur.trim());
        wrapped.forEach((t, i) => out.push({ ...line, text: (i > 0 && line.indent ? "   " : "") + t, size }));
        if (line.space) out.push({ text: "", size: line.space });
    }
    let y = pad;
    const tspans = out.map((l) => {
        y += l.size * lineGap;
        return `<text x="0" y="${y - l.size * 0.3}" font-family="Helvetica Neue, Helvetica, Arial, sans-serif" font-size="${l.size}" font-weight="${l.bold ? 700 : 400}" fill="${l.colour ?? FG}">${esc(l.text)}</text>`;
    });
    const height = Math.ceil(y + pad);
    return { svg: Buffer.from(`<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">${tspans.join("")}</svg>`), height };
}

const layers = [];
let top = M;

function addText(lines, left = M, width = INNER, opts) {
    const b = textBlock(lines, width, opts);
    layers.push({ input: b.svg, left, top });
    return b.height;
}

async function image(file, w, h) {
    return sharp(file).resize(w, h, { fit: "fill" }).toBuffer();
}

async function addImage(file, left, t, w, h) {
    if (!existsSync(file)) {
        console.warn("missing", file);
        return;
    }
    layers.push({ input: await image(file, w, h), left, top: t });
}

const B = (cam, tag = "") => join(LOOKDEV, `${cam}-v${V}${tag}.png`);
const L = (cam) => join(LIVE, `live-${cam}.png`);

/** A row of small captioned thumbnails across the inner width */
async function thumbs(items, h) {
    const gap = 15;
    const w = Math.floor((INNER - gap * (items.length - 1)) / items.length);
    let capH = 0;
    for (const [i, it] of items.entries()) {
        const b = textBlock([{ text: it.caption, size: 28, colour: DIM }], w);
        layers.push({ input: b.svg, left: M + i * (w + gap), top });
        capH = Math.max(capH, b.height);
    }
    top += capH + 6;
    for (const [i, it] of items.entries()) await addImage(it.file, M + i * (w + gap), top, w, h ?? Math.round((w * it.aspect[1]) / it.aspect[0]));
    top += (h ?? Math.round((w * items[0].aspect[1]) / items[0].aspect[0])) + 34;
}

// ── Title ───────────────────────────────────────────────────────────────────
top += addText([
    { text: "Loaf Records room: the baked look, for your sign-off (D2)", size: 48, bold: true },
    { text: `Blender Cycles renders of the rebuilt room, look-dev v${V}. "Today" = the live site from the same camera. Nothing on the site has changed yet.`, size: 31, colour: DIM },
]);
top += 22;

// ── 1. Desktop ──────────────────────────────────────────────────────────────
top += addText([{ text: "1. Desktop overview: what fast computers get (High tier, with the colour grade)", size: 37, bold: true, colour: ACCENT }]);
top += 8;
await addImage(B("desktop_overview"), M, top, INNER, Math.round((INNER * 1200) / 1920));
top += Math.round((INNER * 1200) / 1920) + 18;
await thumbs(
    [
        { file: L("desktop_overview"), caption: "Today: the live room", aspect: [16, 10] },
        { file: B("desktop_overview", "-neutral"), caption: "Same render, no grade: what Mid computers get", aspect: [16, 10] },
        { file: B("desktop_overview", "-ch3-only-neutral"), caption: "Light channel 3 alone: what the wall screen lights", aspect: [16, 10] },
    ],
    null
);

// ── 2. Phone ────────────────────────────────────────────────────────────────
top += addText([{ text: "2. Phone overview: exactly what phones get (no grade)", size: 37, bold: true, colour: ACCENT }]);
top += 8;
const phoneW = 560;
const phoneH = Math.round((phoneW * 2532) / 1170);
await addImage(B("phone_overview", "-neutral"), M, top, phoneW, phoneH);
const colLeft = M + phoneW + 30;
const colW = W - M - colLeft;
const liveW = 290;
const liveH = Math.round((liveW * 844) / 390);
const savedTop = top;
top += addText([{ text: "Today on a phone:", size: 29, colour: DIM }], colLeft, colW);
await addImage(L("phone_overview"), colLeft, top, liveW, liveH);
top += liveH + 26;
top += addText(
    [
        { text: "What changed", size: 34, bold: true, space: 4 },
        { text: "Real light: tubes are a plain cool white; the bulb, the screen, the CRT and the LEDs are warm or blue against them.", size: 29, space: 10 },
        { text: "The wall screen now lights the room, with a soft halo on the brick behind it.", size: 29, space: 10 },
        { text: "The couch reads green camo again (the street lamp no longer turns it orange).", size: 29, space: 10 },
        { text: "Real brick, concrete, wood and fabric at true scale, with rounded edges.", size: 29 },
    ],
    colLeft,
    colW
);
top = Math.max(top, savedTop + phoneH) + 34;

// ── 3. Detail ───────────────────────────────────────────────────────────────
top += addText([{ text: "3. Back wall close-up: brick, posters, screen and stereo (High tier)", size: 37, bold: true, colour: ACCENT }]);
top += 8;
await addImage(B("detail_screen_wall"), M, top, INNER, Math.round((INNER * 1000) / 1600));
top += Math.round((INNER * 1000) / 1600) + 18;
await thumbs(
    [
        { file: L("detail_screen_wall"), caption: "Today: the live room, same camera", aspect: [16, 10] },
        { file: B("detail_screen_wall", "-neutral"), caption: "No grade (Mid computers and phones)", aspect: [16, 10] },
        { file: B("detail_screen_wall", "-ch3-only-neutral"), caption: "The screen's light alone (channel 3)", aspect: [16, 10] },
    ],
    null
);

// ── Decisions ───────────────────────────────────────────────────────────────
top += addText([
    { text: "Please decide", size: 37, bold: true, colour: ACCENT, space: 6 },
    { text: "1. Approve this look (High with the grade, Mid and phones without it).", size: 31, space: 8 },
    { text: "2. The Malcolm X poster and the Black Panther Party collage are supplied art: OK to show them in the loading poster and share image?", size: 31, space: 8 },
    { text: "3. New light fittings added for the look: a bias light behind the wall screen, and an LED strip on the new-release display. Keep them?", size: 31, space: 8 },
    { text: "4. The arcade spot is left empty here. Its shadow is baked separately and switched on when the cabinet arrives.", size: 31, space: 8 },
    { text: "5. Floor saw-cuts moved 1 m off the centre line (the live floor still has one down the middle).", size: 31 },
]);
top += M;

const height = top;
await sharp({ create: { width: W, height, channels: 3, background: BG } })
    .composite(layers)
    .jpeg({ quality: 84, mozjpeg: true })
    .toFile(OUT);
console.log("wrote", OUT, `${W} x ${height}`);
