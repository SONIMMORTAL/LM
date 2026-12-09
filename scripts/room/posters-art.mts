/**
 * The drawing half of the poster build (scripts/room/posters.mts): the pieces drawn in code
 * (snipes, flyers, stickers, signs, tags), and the print look every piece gets on the wall.
 *
 * Everything works on a Raster: straight-alpha RGBA floats, 0…1. sharp (libvips) loads and
 * resizes the source art and renders the SVG lettering; the wear (paper, ink bleed, sun fade,
 * tears, creases, tape, staples, glue, water stains, overspray) is per-pixel JS so it's
 * seeded and repeatable: the same manifest always builds the same walls.
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const sharp = require("sharp");

// ── Rasters ──────────────────────────────────────────────────────────────────────────

export interface Raster {
    w: number;
    h: number;
    /** RGBA, straight alpha, 0…1 */
    d: Float32Array;
}

export type RGB = readonly [number, number, number];

export function raster(w: number, h: number, fill: readonly [number, number, number, number] = [0, 0, 0, 0]): Raster {
    const d = new Float32Array(w * h * 4);
    if (fill.some((value) => value !== 0)) for (let i = 0; i < d.length; i += 4) d.set(fill, i);
    return { w, h, d };
}

export function hex(color: string): RGB {
    const value = color.replace("#", "");
    const full = value.length === 3 ? value.replace(/./g, (c) => c + c) : value;
    return [parseInt(full.slice(0, 2), 16) / 255, parseInt(full.slice(2, 4), 16) / 255, parseInt(full.slice(4, 6), 16) / 255];
}

async function fromSharp(image: { ensureAlpha: () => { raw: () => { toBuffer: (o: { resolveWithObject: true }) => Promise<{ data: Buffer; info: { width: number; height: number } }> } } }): Promise<Raster> {
    const { data, info } = await image.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const out = raster(info.width, info.height);
    for (let i = 0; i < data.length; i++) out.d[i] = data[i] / 255;
    return out;
}

export function toBytes(r: Raster): Buffer {
    const out = Buffer.alloc(r.w * r.h * 4);
    for (let i = 0; i < out.length; i++) out[i] = Math.max(0, Math.min(255, Math.round(r.d[i] * 255)));
    return out;
}

export function toSharp(r: Raster) {
    return sharp(toBytes(r), { raw: { width: r.w, height: r.h, channels: 4 } });
}

/** Source art cropped to fill w × h (cover), or fitted inside it on transparent (contain) */
export async function loadArt(file: string, w: number, h: number, options: { fit?: "cover" | "contain"; crop?: readonly [number, number, number, number]; blur?: number } = {}): Promise<Raster> {
    let image = sharp(file).rotate();
    if (options.crop) {
        const meta = await sharp(file).metadata();
        const [cx, cy, cw, ch] = options.crop;
        const left = Math.round(cx * meta.width);
        const top = Math.round(cy * meta.height);
        image = image.extract({ left, top, width: Math.max(1, Math.min(meta.width - left, Math.round(cw * meta.width))), height: Math.max(1, Math.min(meta.height - top, Math.round(ch * meta.height))) });
    }
    image = image.resize(w, h, { fit: options.fit ?? "cover", position: "attention", background: { r: 0, g: 0, b: 0, alpha: 0 } });
    if (options.blur && options.blur >= 0.3) image = image.blur(options.blur);
    return fromSharp(image);
}

export async function svgRaster(svg: string): Promise<Raster> {
    return fromSharp(sharp(Buffer.from(svg)));
}

/** `src` over `dst` at (x, y), straight alpha, with an overall opacity */
export function over(dst: Raster, src: Raster, x = 0, y = 0, opacity = 1): void {
    const x0 = Math.max(0, Math.round(x));
    const y0 = Math.max(0, Math.round(y));
    const ox = Math.round(x);
    const oy = Math.round(y);
    const x1 = Math.min(dst.w, ox + src.w);
    const y1 = Math.min(dst.h, oy + src.h);
    for (let py = y0; py < y1; py++) {
        for (let px = x0; px < x1; px++) {
            const s = ((py - oy) * src.w + (px - ox)) * 4;
            const sa = src.d[s + 3] * opacity;
            if (sa <= 0) continue;
            const t = (py * dst.w + px) * 4;
            const da = dst.d[t + 3];
            const a = sa + da * (1 - sa);
            for (let c = 0; c < 3; c++) dst.d[t + c] = (src.d[s + c] * sa + dst.d[t + c] * da * (1 - sa)) / a;
            dst.d[t + 3] = a;
        }
    }
}

/** One pixel of colour over what's there (straight alpha) */
export function blend(out: Raster, x: number, y: number, r: number, g: number, b: number, a: number): void {
    if (a <= 0 || x < 0 || y < 0 || x >= out.w || y >= out.h) return;
    const t = (y * out.w + x) * 4;
    const da = out.d[t + 3];
    const oa = a + da * (1 - a);
    out.d[t] = (r * a + out.d[t] * da * (1 - a)) / oa;
    out.d[t + 1] = (g * a + out.d[t + 1] * da * (1 - a)) / oa;
    out.d[t + 2] = (b * a + out.d[t + 2] * da * (1 - a)) / oa;
    out.d[t + 3] = oa;
}

/** One pixel of colour slid under what's there */
function blendUnder(out: Raster, x: number, y: number, r: number, g: number, b: number, a: number): void {
    if (a <= 0) return;
    const t = (y * out.w + x) * 4;
    const sa = out.d[t + 3];
    const oa = sa + a * (1 - sa);
    if (oa <= 0) return;
    out.d[t] = (out.d[t] * sa + r * a * (1 - sa)) / oa;
    out.d[t + 1] = (out.d[t + 1] * sa + g * a * (1 - sa)) / oa;
    out.d[t + 2] = (out.d[t + 2] * sa + b * a * (1 - sa)) / oa;
    out.d[t + 3] = oa;
}

/** A box blur of one channel, run three times (close to a gaussian of the same radius) */
function blurChannel(values: Float32Array, w: number, h: number, radius: number): Float32Array {
    if (radius < 0.5) return values.slice();
    const r = Math.max(1, Math.round(radius));
    const a = values.slice();
    const b = new Float32Array(a.length);
    for (let pass = 0; pass < 3; pass++) {
        for (let y = 0; y < h; y++) {
            let sum = 0;
            for (let x = -r; x <= r; x++) sum += a[y * w + Math.min(w - 1, Math.max(0, x))];
            for (let x = 0; x < w; x++) {
                b[y * w + x] = sum / (2 * r + 1);
                sum += a[y * w + Math.min(w - 1, x + r + 1)] - a[y * w + Math.max(0, x - r)];
            }
        }
        for (let x = 0; x < w; x++) {
            let sum = 0;
            for (let y = -r; y <= r; y++) sum += b[Math.min(h - 1, Math.max(0, y)) * w + x];
            for (let y = 0; y < h; y++) {
                a[y * w + x] = sum / (2 * r + 1);
                sum += b[Math.min(h - 1, y + r + 1) * w + x] - b[Math.max(0, y - r) * w + x];
            }
        }
    }
    return a;
}

function alphaOf(r: Raster): Float32Array {
    const out = new Float32Array(r.w * r.h);
    for (let i = 0; i < out.length; i++) out[i] = r.d[i * 4 + 3];
    return out;
}

// ── Seeded randomness and noise ──────────────────────────────────────────────────────

export function hashString(text: string): number {
    let h = 2166136261;
    for (let i = 0; i < text.length; i++) {
        h ^= text.charCodeAt(i);
        h = Math.imul(h, 16777619);
    }
    return h >>> 0;
}

/** mulberry32 */
export function rng(seed: string | number): () => number {
    let a = typeof seed === "number" ? seed >>> 0 : hashString(seed);
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** Smooth 2D value noise, 0…1 */
export function noise2(seed: string | number): (x: number, y: number) => number {
    const random = rng(seed);
    const size = 256;
    const table = new Float32Array(size * size);
    for (let i = 0; i < table.length; i++) table[i] = random();
    const at = (x: number, y: number) => table[(((y % size) + size) % size) * size + (((x % size) + size) % size)];
    return (x, y) => {
        const xi = Math.floor(x);
        const yi = Math.floor(y);
        const fx = x - xi;
        const fy = y - yi;
        const sx = fx * fx * (3 - 2 * fx);
        const sy = fy * fy * (3 - 2 * fy);
        const top = at(xi, yi) + (at(xi + 1, yi) - at(xi, yi)) * sx;
        const bottom = at(xi, yi + 1) + (at(xi + 1, yi + 1) - at(xi, yi + 1)) * sx;
        return top + (bottom - top) * sy;
    };
}

export function fbm(noise: (x: number, y: number) => number, x: number, y: number, octaves = 4): number {
    let sum = 0;
    let amp = 0.5;
    let total = 0;
    for (let i = 0; i < octaves; i++) {
        sum += noise(x * 2 ** i + i * 17.3, y * 2 ** i - i * 9.1) * amp;
        total += amp;
        amp *= 0.5;
    }
    return sum / total;
}

const smoothstep = (a: number, b: number, x: number) => {
    const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
};

const luminance = (r: number, g: number, b: number) => 0.299 * r + 0.587 * g + 0.114 * b;

// ── Lettering ────────────────────────────────────────────────────────────────────────

const escapeXml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

interface TextBox {
    /** Ink width and height at font-size 100, the ink's top above the baseline, and its left past the origin */
    w: number;
    h: number;
    above: number;
    before: number;
}

const measured = new Map<string, TextBox>();

/** The ink box of `text` at font-size 100 (rendered once and trimmed) */
export async function measureText(text: string, family: string, weight = 400, style = "normal"): Promise<TextBox> {
    const key = `${family}|${weight}|${style}|${text}`;
    const known = measured.get(key);
    if (known) return known;
    const width = Math.max(200, text.length * 110);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="240"><text x="40" y="170" font-family="${family}" font-weight="${weight}" font-style="${style}" font-size="100" fill="#000">${escapeXml(text)}</text></svg>`;
    const { info } = await sharp(Buffer.from(svg)).flatten({ background: "#ffffff" }).trim({ threshold: 10 }).toBuffer({ resolveWithObject: true });
    const top = -(info.trimOffsetTop ?? 0);
    const box = { w: info.width, h: info.height, above: 170 - top, before: -(info.trimOffsetLeft ?? 0) - 40 };
    measured.set(key, box);
    return box;
}

/**
 * SVG for `text` stretched to fill the box exactly (snipe style): font-size from the height,
 * then a horizontal scale to the width (clamped so letters never get silly)
 */
export async function fitText(text: string, x: number, y: number, w: number, h: number, options: { family?: string; weight?: number; fill: string; maxStretch?: number; anchor?: "start" | "middle" }): Promise<string> {
    const family = options.family ?? "Bebas Neue";
    const box = await measureText(text, family, options.weight ?? 400);
    const MIN_SQUEEZE = 0.55;
    let size = (100 * h) / box.h;
    let natural = (box.w * size) / 100;
    let top = y;
    // Too long to squeeze into the box ("AR IMMORTAL" on a Hello sticker): set it smaller, centred
    // in the box's height, instead of letting it run past the edge. Text that fits is unchanged.
    if (w / natural < MIN_SQUEEZE) {
        const shrink = w / natural / MIN_SQUEEZE;
        size *= shrink;
        natural *= shrink;
        top = y + (h - h * shrink) / 2;
    }
    const sx = Math.min(options.maxStretch ?? 1.9, Math.max(MIN_SQUEEZE, w / natural));
    const inkW = natural * sx;
    // The ink's own left bearing comes off the origin, so the ink (not the advance) fills the box
    const left = (options.anchor === "start" ? x : x + (w - inkW) / 2) - ((box.before * size) / 100) * sx;
    const baseline = top + (box.above * size) / 100;
    return `<g transform="translate(${left.toFixed(2)} ${baseline.toFixed(2)}) scale(${sx.toFixed(4)} 1)"><text x="0" y="0" font-family="${family}" font-weight="${options.weight ?? 400}" font-size="${size.toFixed(2)}" fill="${options.fill}">${escapeXml(text)}</text></g>`;
}

// ── Designs drawn in code ────────────────────────────────────────────────────────────

export interface Design {
    kind: string;
    [key: string]: unknown;
}

interface DesignContext {
    root: string;
    seed: string;
    /** Which colourway / name / text, for designs with several */
    variant: number;
}

const svgOpen = (w: number, h: number) => `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">`;

/** Block letters on coloured stock: two huge lines, two small ones */
async function snipe(design: Design, w: number, h: number): Promise<Raster> {
    const lines = design.lines as string[];
    const paper = (design.paper as string) ?? "#f2e43a";
    const ink = (design.ink as string) ?? "#111111";
    const accent = (design.accent as string) ?? ink;
    const m = w * 0.06;
    const inner = w - m * 2;
    const heights = [0.27, 0.27, 0.085, 0.07].map((f) => f * h);
    const gaps = [0.05, 0.035, 0.045, 0.04].map((f) => f * h);
    let y = m * 1.1;
    let body = "";
    for (let i = 0; i < lines.length && i < 4; i++) {
        body += await fitText(lines[i], m, y, inner, heights[i], { fill: i === 2 ? accent : ink, maxStretch: i < 2 ? 2.4 : 1.6 });
        y += heights[i] + gaps[i];
    }
    // A rule under the big lines, like a press-printed snipe
    const ruleY = m * 1.1 + heights[0] + gaps[0] + heights[1] + gaps[1] * 0.45;
    body += `<rect x="${m}" y="${ruleY.toFixed(1)}" width="${inner}" height="${(h * 0.008).toFixed(1)}" fill="${ink}"/>`;
    return svgRaster(`${svgOpen(w, h)}<rect width="${w}" height="${h}" fill="${paper}"/>${body}</svg>`);
}

/** Halftone dots of the art's darkness in `ink` on transparent (a photocopied picture) */
function halftone(art: Raster, ink: RGB, cell: number, angle = Math.PI / 4): Raster {
    const out = raster(art.w, art.h);
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    for (let y = 0; y < art.h; y++) {
        for (let x = 0; x < art.w; x++) {
            const i = (y * art.w + x) * 4;
            const dark = 1 - luminance(art.d[i], art.d[i + 1], art.d[i + 2]);
            const contrast = Math.max(0, Math.min(1, (dark - 0.12) * 1.35));
            // Position inside the rotated screen's cell, -0.5…0.5
            const u = (x * cos + y * sin) / cell;
            const v = (-x * sin + y * cos) / cell;
            const du = u - Math.round(u);
            const dv = v - Math.round(v);
            const radius = Math.sqrt(contrast) * 0.62;
            const distance = Math.hypot(du, dv);
            const a = smoothstep(radius + 0.08, radius - 0.08, distance) * art.d[i + 3];
            out.d.set([ink[0], ink[1], ink[2], a], i);
        }
    }
    return out;
}

/** A photocopied show flyer: a strip of the cover in halftone, then block lettering */
async function flyer(design: Design, w: number, h: number, ctx: DesignContext): Promise<Raster> {
    const paper = hex((design.paper as string) ?? "#f2efe8");
    const inkHex = (design.ink as string) ?? "#141414";
    const ink = hex(inkHex);
    const base = raster(w, h, [paper[0], paper[1], paper[2], 1]);
    const m = w * 0.07;
    const inner = w - m * 2;
    const artTop = h * 0.14;
    const artH = h * 0.42;
    const artFile = path.join(ctx.root, design.art as string);
    if (fs.existsSync(artFile)) {
        const art = await loadArt(artFile, Math.round(inner), Math.round(artH), { fit: "cover" });
        const dots = halftone(art, ink, Math.max(2.2, w / 95));
        over(base, dots, m, artTop);
    }
    let svg = svgOpen(w, h);
    svg += await fitText(design.top as string, m, h * 0.045, inner, h * 0.045, { fill: inkHex, maxStretch: 1.3 });
    svg += `<rect x="${m}" y="${(h * 0.11).toFixed(1)}" width="${inner}" height="${(h * 0.006).toFixed(1)}" fill="${inkHex}"/>`;
    svg += `<rect x="${m}" y="${artTop.toFixed(1)}" width="${inner.toFixed(1)}" height="${artH.toFixed(1)}" fill="none" stroke="${inkHex}" stroke-width="${(w * 0.006).toFixed(1)}"/>`;
    const head = design.head as string[];
    const headTop = artTop + artH + h * 0.035;
    const headSpace = h * 0.27;
    const lineH = Math.min(h * 0.12, (headSpace - (head.length - 1) * h * 0.018) / head.length);
    for (let i = 0; i < head.length; i++) {
        svg += await fitText(head[i], m, headTop + i * (lineH + h * 0.018), inner, lineH, { fill: inkHex, maxStretch: 1.8 });
    }
    const foot = design.foot as string[];
    const footTop = h * 0.86;
    for (let i = 0; i < foot.length; i++) {
        svg += await fitText(foot[i], m, footTop + i * h * 0.055, inner, h * 0.035, { fill: inkHex, maxStretch: 1.4 });
    }
    svg += "</svg>";
    over(base, await svgRaster(svg));
    // Photocopier toner: specks and a faint streak down the page
    const random = rng(`${ctx.seed}:toner`);
    for (let n = 0; n < (w * h) / 900; n++) {
        const x = Math.floor(random() * w);
        const y = Math.floor(random() * h);
        const i = (y * w + x) * 4;
        const k = 0.35 + random() * 0.4;
        for (let c = 0; c < 3; c++) base.d[i + c] = base.d[i + c] * (1 - k) + ink[c] * k;
    }
    const streak = random() * w;
    for (let y = 0; y < h; y++) {
        for (let x = Math.floor(streak); x < Math.min(w, streak + w * 0.012); x++) {
            const i = (y * w + x) * 4;
            for (let c = 0; c < 3; c++) base.d[i + c] *= 0.93;
        }
    }
    return base;
}

/** Kraft cardboard with marker lettering */
async function cardboard(design: Design, w: number, h: number, ctx: DesignContext): Promise<Raster> {
    const lines = design.lines as string[];
    const base = raster(w, h, [0.7, 0.52, 0.32, 1]);
    const random = rng(`${ctx.seed}:kraft`);
    const flute = noise2(`${ctx.seed}:flute`);
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const i = (y * w + x) * 4;
            const k = 0.92 + 0.08 * flute(x / 3, y / 40) + (random() - 0.5) * 0.04;
            base.d[i] *= k;
            base.d[i + 1] *= k;
            base.d[i + 2] *= k;
        }
    }
    let svg = svgOpen(w, h);
    svg += `<g transform="rotate(-2 ${w / 2} ${h / 2})">`;
    svg += await fitText(lines[0], w * 0.08, h * 0.12, w * 0.84, h * 0.42, { family: "Marker Felt", weight: 700, fill: "#141414", maxStretch: 1.4 });
    if (lines[1]) svg += await fitText(lines[1], w * 0.12, h * 0.64, w * 0.76, h * 0.18, { family: "Marker Felt", weight: 700, fill: "#141414", maxStretch: 1.3 });
    svg += "</g></svg>";
    over(base, await svgRaster(svg), 0, 0, 0.95);
    return base;
}

function roundedRect(w: number, h: number, r: number, fill: string, extra = ""): string {
    return `<rect x="0" y="0" width="${w}" height="${h}" rx="${r}" ry="${r}" fill="${fill}" ${extra}/>`;
}

async function stickerWord(design: Design, w: number, h: number, ctx: DesignContext): Promise<Raster> {
    const ways = design.colorways as Array<[string, string]>;
    const [bg, fg] = ways[ctx.variant % ways.length];
    let svg = svgOpen(w, h) + roundedRect(w, h, h * 0.18, bg);
    svg += await fitText(design.text as string, w * 0.08, h * 0.2, w * 0.84, h * 0.6, { fill: fg, maxStretch: 1.5 });
    return svgRaster(svg + "</svg>");
}

const TAG_FONTS = ["Marker Felt", "Chalkduster", "Noteworthy", "Bradley Hand"];

async function slapTag(design: Design, w: number, h: number, ctx: DesignContext): Promise<Raster> {
    const names = design.names as string[];
    const name = names[ctx.variant % names.length];
    const red = ctx.variant % 3 === 2 ? "#1f4fa8" : "#d42a27";
    const header = h * 0.36;
    let svg = svgOpen(w, h) + roundedRect(w, h, h * 0.08, red);
    svg += `<rect x="${w * 0.05}" y="${header}" width="${w * 0.9}" height="${h * 0.56}" rx="${h * 0.03}" fill="#fbfaf6"/>`;
    svg += await fitText("HELLO", w * 0.2, h * 0.05, w * 0.6, h * 0.17, { family: "Arial Black", weight: 900, fill: "#ffffff", maxStretch: 1.2 });
    svg += await fitText("my name is", w * 0.3, h * 0.25, w * 0.4, h * 0.07, { family: "Helvetica Neue", weight: 700, fill: "#ffffff", maxStretch: 1.1 });
    const font = TAG_FONTS[ctx.variant % TAG_FONTS.length];
    const ink = ["#111111", "#111111", "#1d3fa0", "#111111", "#b3161b", "#111111"][ctx.variant % 6];
    svg += `<g transform="rotate(${-6 + (ctx.variant % 3) * 3} ${w / 2} ${header + h * 0.28})">`;
    const words = name.split(" ");
    if (words.length > 1 && name.length > 9) {
        // A long two-word name ("AR IMMORTAL") goes on two lines, the second word the bigger one
        const first = words[0];
        const rest = words.slice(1).join(" ");
        svg += await fitText(first, w * 0.3, header + h * 0.05, w * 0.4, h * 0.14, { family: font, weight: 700, fill: ink, maxStretch: 1.5 });
        svg += await fitText(rest, w * 0.1, header + h * 0.22, w * 0.8, h * 0.24, { family: font, weight: 700, fill: ink, maxStretch: 1.5 });
    } else {
        svg += await fitText(name, w * 0.1, header + h * 0.08, w * 0.8, h * 0.36, { family: font, weight: 700, fill: ink, maxStretch: 1.5 });
    }
    svg += "</g></svg>";
    return svgRaster(svg);
}

async function priceGun(design: Design, w: number, h: number, ctx: DesignContext): Promise<Raster> {
    const texts = design.texts as string[];
    const text = texts[ctx.variant % texts.length];
    const colors = ["#ff8a1e", "#f5e43a", "#ff5a7a", "#ff8a1e", "#9be15d"];
    let svg = svgOpen(w, h) + roundedRect(w, h, h * 0.12, colors[ctx.variant % colors.length]);
    svg += await fitText(text, w * 0.14, h * 0.2, w * 0.72, h * 0.58, { family: "Courier New", weight: 700, fill: "#1a1a1a", maxStretch: 1.3 });
    // The gun's perforations along the edges
    for (let x = w * 0.08; x < w; x += w * 0.12) svg += `<circle cx="${x.toFixed(1)}" cy="0" r="${(h * 0.06).toFixed(1)}" fill="#000" opacity="0.25"/>`;
    return svgRaster(svg + "</svg>");
}

function crownPath(cx: number, cy: number, w: number, h: number): string {
    const p = (x: number, y: number) => `${(cx + x * w).toFixed(1)},${(cy + y * h).toFixed(1)}`;
    return `M${p(-0.5, 0.5)} L${p(-0.56, -0.38)} L${p(-0.2, 0.06)} L${p(0, -0.5)} L${p(0.2, 0.06)} L${p(0.56, -0.38)} L${p(0.5, 0.5)} Z`;
}

async function crownBk(_design: Design, w: number, h: number): Promise<Raster> {
    let svg = svgOpen(w, h) + `<circle cx="${w / 2}" cy="${h / 2}" r="${w / 2}" fill="#c5281f"/><circle cx="${w / 2}" cy="${h / 2}" r="${w * 0.44}" fill="none" stroke="#f6f1e4" stroke-width="${w * 0.03}"/>`;
    svg += `<path d="${crownPath(w / 2, h * 0.32, w * 0.42, h * 0.2)}" fill="#f3d23a" stroke="#141414" stroke-width="${w * 0.015}"/>`;
    svg += await fitText("BK", w * 0.24, h * 0.46, w * 0.52, h * 0.3, { family: "Arial Black", weight: 900, fill: "#f6f1e4", maxStretch: 1.2 });
    return svgRaster(svg + "</svg>");
}

async function starburst(design: Design, w: number, h: number): Promise<Raster> {
    const points: string[] = [];
    const spikes = 16;
    for (let i = 0; i < spikes * 2; i++) {
        const r = (i % 2 === 0 ? 0.5 : 0.39) * w;
        const a = (i / (spikes * 2)) * Math.PI * 2;
        points.push(`${(w / 2 + Math.cos(a) * r).toFixed(1)},${(h / 2 + Math.sin(a) * r).toFixed(1)}`);
    }
    const lines = design.lines as string[];
    let svg = svgOpen(w, h) + `<polygon points="${points.join(" ")}" fill="${design.color as string}"/>`;
    svg += `<g transform="rotate(-12 ${w / 2} ${h / 2})">`;
    svg += await fitText(lines[0], w * 0.27, h * 0.27, w * 0.46, h * 0.2, { family: "Arial Black", weight: 900, fill: design.ink as string });
    svg += await fitText(lines[1], w * 0.24, h * 0.5, w * 0.52, h * 0.22, { family: "Arial Black", weight: 900, fill: design.ink as string });
    return svgRaster(svg + "</g></svg>");
}

/** Bubble-letter throw-up: silver fill, heavy black outline, a 3D drop and shine marks */
async function throwup(design: Design, w: number, h: number): Promise<Raster> {
    const text = design.text as string;
    const box = await measureText(text, "Arial Rounded MT Bold", 700);
    const size = (100 * h * 0.62) / box.h;
    const natural = (box.w * size) / 100;
    const sx = Math.min(1.25, (w * 0.84) / natural);
    const baseline = h * 0.22 + (box.above * size) / 100;
    const left = (w - natural * sx) / 2 - ((box.before * size) / 100) * sx;
    const t = (fill: string, stroke: string, width: number, dx = 0, dy = 0) =>
        `<g transform="translate(${(left + dx).toFixed(1)} ${(baseline + dy).toFixed(1)}) scale(${sx.toFixed(3)} 1) rotate(-3)"><text x="0" y="0" font-family="Arial Rounded MT Bold" font-weight="700" font-size="${size.toFixed(1)}" fill="${fill}" stroke="${stroke}" stroke-width="${width.toFixed(1)}" stroke-linejoin="round" paint-order="stroke">${escapeXml(text)}</text></g>`;
    let svg = svgOpen(w, h);
    svg += `<defs><linearGradient id="chrome" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f4f4f2"/><stop offset="0.45" stop-color="#c3c6c8"/><stop offset="0.56" stop-color="#8d9195"/><stop offset="1" stop-color="#e2e3e1"/></linearGradient></defs>`;
    svg += t("#151515", "#151515", size * 0.3, size * 0.07, size * 0.09);
    svg += t("url(#chrome)", "#0d0d0d", size * 0.18);
    for (let i = 0; i < 4; i++) svg += `<ellipse cx="${(w * (0.2 + i * 0.19)).toFixed(1)}" cy="${(h * 0.36).toFixed(1)}" rx="${(size * 0.05).toFixed(1)}" ry="${(size * 0.02).toFixed(1)}" fill="#ffffff" opacity="0.9" transform="rotate(-28 ${(w * (0.2 + i * 0.19)).toFixed(1)} ${(h * 0.36).toFixed(1)})"/>`;
    return svgRaster(svg + "</svg>");
}

/** A marker handstyle: tall slanted letters with a swoosh underline */
async function handstyle(design: Design, w: number, h: number): Promise<Raster> {
    const color = (design.color as string) ?? "#141414";
    let svg = svgOpen(w, h) + `<g transform="translate(${w * 0.04} 0) skewX(-18)">`;
    svg += await fitText(design.text as string, w * 0.06, h * 0.08, w * 0.86, h * 0.6, { family: "Marker Felt", weight: 700, fill: color, maxStretch: 1.6 });
    svg += `<path d="M${w * 0.06},${h * 0.86} Q${w * 0.5},${h * 1.0} ${w * 0.9},${h * 0.74} L${w * 0.86},${h * 0.66} M${w * 0.9},${h * 0.74} L${w * 0.83},${h * 0.8}" fill="none" stroke="${color}" stroke-width="${h * 0.06}" stroke-linecap="round" stroke-linejoin="round"/>`;
    return svgRaster(svg + "</g></svg>");
}

/** A sprayed crown over BK: red fill, black outline */
async function crownThrowup(_design: Design, w: number, h: number): Promise<Raster> {
    let svg = svgOpen(w, h);
    svg += `<path d="${crownPath(w / 2, h * 0.27, w * 0.62, h * 0.32)}" fill="#c5281f" stroke="#111" stroke-width="${w * 0.03}" stroke-linejoin="round"/>`;
    svg += await fitText("BK", w * 0.12, h * 0.48, w * 0.76, h * 0.42, { family: "Arial Black", weight: 900, fill: "#c5281f" });
    const outline = (await fitText("BK", w * 0.12, h * 0.48, w * 0.76, h * 0.42, { family: "Arial Black", weight: 900, fill: "none" })).replace('fill="none"', `fill="none" stroke="#111" stroke-width="${(w * 0.012).toFixed(1)}"`);
    svg += outline;
    return svgRaster(svg + "</svg>");
}

const DESIGNS: Record<string, (design: Design, w: number, h: number, ctx: DesignContext) => Promise<Raster>> = {
    snipe: (d, w, h) => snipe(d, w, h),
    flyer,
    cardboard,
    "sticker-word": stickerWord,
    "slap-tag": slapTag,
    "price-gun": priceGun,
    "crown-bk": (d, w, h) => crownBk(d, w, h),
    starburst: (d, w, h) => starburst(d, w, h),
    throwup: (d, w, h) => throwup(d, w, h),
    handstyle: (d, w, h) => handstyle(d, w, h),
    "crown-throwup": (d, w, h) => crownThrowup(d, w, h),
};

export function knownDesign(kind: string): boolean {
    return kind in DESIGNS;
}

/** How many different looks a design has (colourways, names, price texts) */
export function designVariants(design: Design): number {
    if (Array.isArray(design.colorways)) return design.colorways.length;
    if (Array.isArray(design.names)) return design.names.length;
    if (Array.isArray(design.texts)) return design.texts.length;
    return 1;
}

export async function drawDesign(design: Design, w: number, h: number, ctx: DesignContext): Promise<Raster> {
    const draw = DESIGNS[design.kind];
    if (!draw) throw new Error(`Unknown design kind "${design.kind}"`);
    return draw(design, w, h, ctx);
}

// ── The print look ───────────────────────────────────────────────────────────────────

export type Finish = "wheat-paste" | "taped" | "framed" | "sticker" | "stencil";

/**
 * How a stencil piece takes its paint: by default the art is cut to one colour (its dark
 * parts, or a white logo's light parts); "keep" sprays the file as it is, its own colours and
 * alpha (a two-tone tag cut out on transparency: haze, outline, drips, halo)
 */
export type Paint = "keep";

/** Room around the paper for tape, shadow, glue and overspray, metres: left/right, top, bottom */
export function finishMargins(finish: Finish, w: number, h: number, paint?: Paint): { side: number; top: number; bottom: number } {
    const small = Math.min(w, h);
    // Kept paint brings its own drips and haze: room for the overspray mist only
    if (finish === "stencil" && paint === "keep") return { side: small * 0.07, top: small * 0.07, bottom: small * 0.08 };
    switch (finish) {
        case "wheat-paste":
            return { side: 0.012, top: 0.012, bottom: 0.03 };
        case "taped":
            return { side: Math.min(0.025, small * 0.12), top: Math.min(0.03, small * 0.14), bottom: Math.min(0.025, small * 0.12) };
        case "framed":
            return { side: 0.02, top: 0.015, bottom: 0.035 };
        case "sticker":
            return { side: Math.max(0.002, small * 0.05), top: Math.max(0.002, small * 0.05), bottom: Math.max(0.003, small * 0.08) };
        case "stencil":
            return { side: small * 0.1, top: small * 0.08, bottom: small * 0.22 };
    }
}

export interface WearOptions {
    finish: Finish;
    seed: string;
    /** Pixels per metre of this cell */
    density: number;
    /** 0…1 how old: scraps and the front corner are older */
    age: number;
    /** A scrap: a torn remnant of an older paste-up */
    scrap?: boolean;
    /** Tape kind for taped pieces */
    tape?: "masking" | "duct" | "clear";
    /** Paper colour for paper finishes (printed art is multiplied onto it) */
    paper?: RGB;
    /** The content has its own outline (die-cut stickers, stencils): use its alpha as the shape */
    shaped?: boolean;
    /** Stencils: the paint keeps the art's own colours and alpha (it brings its own drips) */
    paint?: Paint;
}

/** A framed print's black frame and white mat, px from the content's edge (the art sits inside both) */
export function frameInset(w: number, h: number): { frame: number; mat: number } {
    const small = Math.min(w, h);
    return { frame: Math.max(2, small * 0.045), mat: Math.max(2, small * 0.07) };
}

/**
 * What a "paint: keep" file looks like: whether it has alpha, how opaque its outer edge is (a
 * cut-out on transparency has none: an opaque edge would spray a box onto the wall), and the
 * box round its paint as fractions of the image [x, y, w, h], so the empty margin isn't sized
 * onto the wall
 */
export interface PaintReport {
    hasAlpha: boolean;
    /** Mean alpha round the image's edge (0 when the paint is cut out with a clear margin) */
    edgeAlpha: number;
    /** Share of the image's pixels that carry paint (alpha over 1%) */
    painted: number;
    /** The box round the paint, as fractions of the image ([0, 0, 1, 1] when there is none) */
    bounds: [number, number, number, number];
    /** Width over height of that box, in pixels */
    aspect: number;
}

/** Under this share of painted pixels a kept-paint file is empty: nothing would show on the wall */
export const MIN_PAINTED = 0.001;

/**
 * What stops a "paint: keep" file going on the wall as it is (none: it can): it must be paint
 * cut out on transparency, not a picture or an empty sheet, and size_cm must match the paint
 */
export function paintProblems(report: PaintReport, file: string, sizeCm: readonly [number, number]): string[] {
    if (!report.hasAlpha) return [`${file} has no transparency; kept paint must be cut out on a transparent background`];
    if (report.painted < MIN_PAINTED) return [`${file} has no paint in it (${(report.painted * 100).toFixed(2)}% of it painted); nothing would show on the wall`];
    const problems: string[] = [];
    if (report.edgeAlpha > 0.02) problems.push(`${file} is opaque round its edge (${Math.round(report.edgeAlpha * 100)}%), so it would spray a box onto the wall; cut it out on transparency`);
    else if (report.painted > 0.85) problems.push(`${file} is ${Math.round(report.painted * 100)}% painted, a sheet rather than a tag; cut it out on transparency`);
    const sized = sizeCm[0] / sizeCm[1];
    if (Math.abs(sized / report.aspect - 1) > 0.08) problems.push(`size_cm ${sizeCm.join(" x ")} doesn't match the paint (${report.aspect.toFixed(2)} : 1 once its empty margin is left off); try [${Math.round(sizeCm[1] * report.aspect)}, ${sizeCm[1]}]`);
    return problems;
}

export async function paintReport(file: string): Promise<PaintReport> {
    const { data, info } = await sharp(file).rotate().ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const meta = await sharp(file).metadata();
    const { width: w, height: h } = info;
    const ring = Math.max(2, Math.round(Math.min(w, h) * 0.01));
    let edge = 0;
    let edgeCount = 0;
    let painted = 0;
    let x0 = w;
    let y0 = h;
    let x1 = -1;
    let y1 = -1;
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const a = data[(y * w + x) * 4 + 3] / 255;
            if (x < ring || y < ring || x >= w - ring || y >= h - ring) {
                edge += a;
                edgeCount++;
            }
            if (a > 0.01) {
                painted++;
                x0 = Math.min(x0, x);
                y0 = Math.min(y0, y);
                x1 = Math.max(x1, x);
                y1 = Math.max(y1, y);
            }
        }
    }
    const bounds: [number, number, number, number] = x1 < 0 ? [0, 0, 1, 1] : [x0 / w, y0 / h, (x1 - x0 + 1) / w, (y1 - y0 + 1) / h];
    // Width over height of the painted box, in pixels
    const aspect = x1 < 0 ? w / h : (x1 - x0 + 1) / (y1 - y0 + 1);
    return { hasAlpha: Boolean(meta.hasAlpha), edgeAlpha: edge / Math.max(1, edgeCount), painted: painted / (w * h), bounds, aspect };
}

/**
 * The paper's outline: straight edges for the inset rect, roughened by noise; wheat-paste
 * and scraps also lose bites and corners. Returns coverage 0…1 per pixel and, for the torn
 * edges, how close each pixel is to a tear (for the white fibre rim).
 */
function paperMask(w: number, h: number, rect: { x: number; y: number; w: number; h: number }, options: { seed: string; jag: number; bites: number; corner: boolean; rough: number }): { cover: Float32Array; rim: Float32Array } {
    const random = rng(`${options.seed}:tear`);
    const n = noise2(`${options.seed}:edge`);
    const cover = new Float32Array(w * h);
    const rim = new Float32Array(w * h);
    const bites: Array<{ x: number; y: number; rx: number; ry: number; a: number }> = [];
    for (let i = 0; i < options.bites; i++) {
        const side = Math.floor(random() * 4);
        const t = random();
        const size = Math.min(rect.w, rect.h) * (0.06 + random() * 0.16);
        const x = side === 0 ? rect.x + t * rect.w : side === 1 ? rect.x + rect.w : side === 2 ? rect.x + t * rect.w : rect.x;
        const y = side === 0 ? rect.y : side === 1 ? rect.y + t * rect.h : side === 2 ? rect.y + rect.h : rect.y + t * rect.h;
        bites.push({ x, y, rx: size * (0.8 + random() * 0.9), ry: size * (0.5 + random() * 0.6), a: random() * Math.PI });
    }
    // A torn-off corner: everything past a ragged diagonal
    const cornerIndex = options.corner ? Math.floor(random() * 4) : -1;
    const cut = Math.min(rect.w, rect.h) * (0.12 + random() * 0.22);
    const freq = 0.9 / Math.max(1, options.jag * 1.2);
    // Each edge's wobble depends only on the position along it: work it out once per row / column
    const leftAt = new Float32Array(h);
    const rightAt = new Float32Array(h);
    const topAt = new Float32Array(w);
    const bottomAt = new Float32Array(w);
    for (let y = 0; y < h; y++) {
        leftAt[y] = rect.x + (fbm(n, 3.1, y * freq) - 0.5) * options.rough * 2 + (n(7.7, y * freq * 5) - 0.5) * options.jag;
        rightAt[y] = rect.x + rect.w + (fbm(n, 13.4, y * freq) - 0.5) * options.rough * 2 + (n(17.1, y * freq * 5) - 0.5) * options.jag;
    }
    for (let x = 0; x < w; x++) {
        topAt[x] = rect.y + (fbm(n, x * freq, 23.9) - 0.5) * options.rough * 2 + (n(x * freq * 5, 27.2) - 0.5) * options.jag;
        bottomAt[x] = rect.y + rect.h + (fbm(n, x * freq, 33.3) - 0.5) * options.rough * 2 + (n(x * freq * 5, 37.5) - 0.5) * options.jag;
    }
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const left = x - leftAt[y];
            const right = rightAt[y] - x;
            const top = y - topAt[x];
            const bottom = bottomAt[x] - y;
            let d = Math.min(left, right, top, bottom);
            let torn = d;
            for (const bite of bites) {
                const dx = x - bite.x;
                const dy = y - bite.y;
                const c = Math.cos(bite.a);
                const s = Math.sin(bite.a);
                const lx = (dx * c + dy * s) / bite.rx;
                const ly = (-dx * s + dy * c) / bite.ry;
                const wobble = (n(x * freq * 3 + 50, y * freq * 3) - 0.5) * 0.35;
                const inside = (Math.hypot(lx, ly) - 1 - wobble) * Math.min(bite.rx, bite.ry);
                d = Math.min(d, inside);
                torn = Math.min(torn, inside);
            }
            if (cornerIndex >= 0) {
                const cx = cornerIndex % 2 === 0 ? rect.x : rect.x + rect.w;
                const cy = cornerIndex < 2 ? rect.y : rect.y + rect.h;
                const along = (Math.abs(x - cx) + Math.abs(y - cy)) / Math.SQRT2;
                const ragged = (n(x * freq * 4 + 90, y * freq * 4) - 0.5) * options.jag * 3;
                const inside = along - cut / Math.SQRT2 - ragged;
                d = Math.min(d, inside);
                torn = Math.min(torn, inside);
            }
            const i = y * w + x;
            cover[i] = Math.max(0, Math.min(1, d + 0.5));
            rim[i] = options.jag > 0.6 ? Math.max(0, 1 - Math.abs(torn) / Math.max(1.2, options.jag * 0.9)) : 0;
        }
    }
    return { cover, rim };
}

/** Long soft wrinkles: a ridge with a lit side and a shaded side */
function wrinkles(out: Raster, rect: { x: number; y: number; w: number; h: number }, random: () => number, count: number, strength: number): void {
    const lines = Array.from({ length: count }, () => {
        const vertical = random() < 0.6;
        const x0 = rect.x + random() * rect.w;
        const y0 = rect.y + random() * rect.h;
        const angle = (vertical ? Math.PI / 2 : 0) + (random() - 0.5) * 0.9;
        return { x0, y0, nx: -Math.sin(angle), ny: Math.cos(angle), width: 2 + random() * Math.min(rect.w, rect.h) * 0.02, k: strength * (0.5 + random()) };
    });
    for (let y = Math.max(0, Math.floor(rect.y)); y < Math.min(out.h, rect.y + rect.h); y++) {
        for (let x = Math.max(0, Math.floor(rect.x)); x < Math.min(out.w, rect.x + rect.w); x++) {
            let shade = 0;
            for (const line of lines) {
                const s = (x - line.x0) * line.nx + (y - line.y0) * line.ny;
                if (Math.abs(s) < line.width) shade += Math.sin((s / line.width) * Math.PI) * line.k;
            }
            if (!shade) continue;
            const i = (y * out.w + x) * 4;
            for (let c = 0; c < 3; c++) out.d[i + c] = Math.max(0, Math.min(1, out.d[i + c] * (1 + shade)));
        }
    }
}

/** A dried water stain: slightly darker inside, a brown tide line at its edge */
function waterStain(out: Raster, random: () => number, seed: string, rect: { x: number; y: number; w: number; h: number }): void {
    const n = noise2(seed);
    const cx = rect.x + rect.w * (0.15 + random() * 0.7);
    const cy = rect.y + rect.h * (0.4 + random() * 0.6);
    const r = Math.min(rect.w, rect.h) * (0.12 + random() * 0.25);
    const line = Math.max(1.2, r * 0.05);
    const brown: RGB = [0.62, 0.5, 0.34];
    for (let y = Math.max(0, Math.floor(cy - r * 1.6)); y < Math.min(out.h, cy + r * 1.6); y++) {
        for (let x = Math.max(0, Math.floor(cx - r * 1.6)); x < Math.min(out.w, cx + r * 1.6); x++) {
            const edge = r * (0.75 + 0.5 * fbm(n, (x / r) * 2, (y / r) * 2, 3));
            const d = Math.hypot(x - cx, (y - cy) * 1.2) - edge;
            const inside = d < 0 ? 0.04 : 0;
            const tide = Math.max(0, 1 - Math.abs(d) / line) * 0.28;
            const k = inside + tide;
            if (k <= 0) continue;
            const i = (y * out.w + x) * 4;
            for (let c = 0; c < 3; c++) out.d[i + c] = out.d[i + c] * (1 - k) + out.d[i + c] * brown[c] * k;
        }
    }
}

/** A strip of tape centred at (x, y), `length` × `width` px, turned `angle` */
function tapeStrip(out: Raster, x: number, y: number, length: number, width: number, angle: number, kind: "masking" | "duct" | "clear", random: () => number, seed: string): void {
    const color: RGB = kind === "masking" ? [0.88, 0.82, 0.66] : kind === "duct" ? [0.62, 0.63, 0.64] : [0.95, 0.96, 0.97];
    const alpha = kind === "masking" ? 0.82 : kind === "duct" ? 0.96 : 0.22;
    const n = noise2(`${seed}:tape`);
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    const reach = Math.hypot(length, width) / 2 + 2;
    const tearL = random() * 1000;
    const tearR = random() * 1000;
    for (let py = Math.max(0, Math.floor(y - reach)); py < Math.min(out.h, y + reach); py++) {
        for (let px = Math.max(0, Math.floor(x - reach)); px < Math.min(out.w, x + reach); px++) {
            const dx = px - x;
            const dy = py - y;
            const u = dx * c + dy * s;
            const v = -dx * s + dy * c;
            // Torn ends: a zigzag across the strip
            const zig = (t: number) => (Math.abs(((v / Math.max(1, width * 0.18) + t) % 2) - 1) - 0.5) * width * 0.18;
            const end = length / 2 - Math.abs(u) + (u < 0 ? zig(tearL) : zig(tearR));
            const side = width / 2 - Math.abs(v);
            const cover = Math.max(0, Math.min(1, Math.min(end, side) + 0.5));
            if (cover <= 0) continue;
            const grain = kind === "duct" ? 0.9 + 0.1 * Math.abs(Math.sin(u * 0.9)) * Math.abs(Math.sin(v * 0.9)) : 0.94 + 0.08 * n(u * 0.15, v * 0.6);
            const shine = kind === "clear" ? 0.12 * Math.max(0, Math.sin(u * 0.05 + v * 0.1)) : 0;
            blend(out, px, py, Math.min(1, color[0] * grain + shine), Math.min(1, color[1] * grain + shine), Math.min(1, color[2] * grain + shine), alpha * cover);
        }
    }
}

function staple(out: Raster, x: number, y: number, length: number, angle: number): void {
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    const width = Math.max(1, length * 0.12);
    for (let t = -length / 2; t <= length / 2; t += 0.5) {
        for (let k = -width / 2; k <= width / 2; k += 0.5) {
            const px = Math.round(x + t * c - k * s);
            const py = Math.round(y + t * s + k * c);
            if (px < 0 || py < 0 || px >= out.w || py >= out.h) continue;
            const lit = k < 0 ? 0.9 : 0.55;
            blend(out, px, py, lit, lit, lit * 1.02, 1);
            const shadow = (py + 1) * out.w + px;
            if (py + 1 < out.h) {
                const i = shadow * 4;
                out.d[i] *= 0.7;
                out.d[i + 1] *= 0.7;
                out.d[i + 2] *= 0.7;
            }
        }
    }
}

/**
 * Turns flat art into a piece on the wall. `content` is the printed art at the paper's own
 * size; the result is the whole cell (paper plus margins) with alpha. `margins` in px.
 */
export function wear(content: Raster, cell: { w: number; h: number }, margins: { side: number; top: number; bottom: number }, options: WearOptions): Raster {
    const random = rng(`${options.seed}:wear`);
    const out = raster(cell.w, cell.h);
    const rect = { x: margins.side, y: margins.top, w: content.w, h: content.h };
    const small = Math.min(content.w, content.h);
    const finish = options.finish;
    const age = options.age;

    // ── Sprayed straight on the wall: soft edges, overspray, drips, the brick showing through
    if (finish === "stencil") {
        const padded = raster(cell.w, cell.h);
        over(padded, content, rect.x, rect.y);
        const alpha = alphaOf(padded);
        const soft = blurChannel(alpha, cell.w, cell.h, Math.max(0.6, small * 0.005));
        const haloRadius = Math.max(2, small * 0.03);
        const halo = blurChannel(alpha, cell.w, cell.h, haloRadius);
        // Each pixel's nearest paint colour, for the mist round a letter
        const paint = raster(cell.w, cell.h);
        paint.d.set(padded.d);
        bleed(paint, Math.ceil(haloRadius * 2.5));
        const n = noise2(`${options.seed}:paint`);
        const mist = rng(`${options.seed}:mist`);
        // Kept paint (a real tag, two-tone): the can's fine grain too, so the wall shows through
        // the haze and, a little, the outline
        const keep = options.paint === "keep";
        const grain = keep ? noise2(`${options.seed}:grain`) : null;
        for (let i = 0; i < cell.w * cell.h; i++) {
            const x = i % cell.w;
            const y = (i - x) / cell.w;
            // Kept paint is the writer's own fill: only a little of the wall through it
            const fine = grain ? 0.93 + 0.07 * grain(x * 0.7, y * 0.7) : 1;
            const a = Math.min(1, soft[i] * (keep ? 0.91 + 0.09 * n(x * 0.08, y * 0.08) : 0.84 + 0.16 * n(x * 0.08, y * 0.08)) * fine);
            const speck = halo[i] > 0.02 && mist() < halo[i] * 0.3 ? 0.3 + mist() * 0.4 : 0;
            const fog = halo[i] * 0.14;
            const total = Math.max(a, speck, fog);
            if (total <= 0) continue;
            const o = i * 4;
            out.d.set([paint.d[o], paint.d[o + 1], paint.d[o + 2], total * (1 - age * 0.25)], o);
        }
        // Drips off the bottom of the paint (kept paint has its own, where the writer left them)
        const drips = keep ? 0 : 3 + Math.floor(random() * 5);
        for (let k = 0; k < drips; k++) {
            const x = Math.floor(rect.x + content.w * (0.1 + random() * 0.8));
            let yStart = -1;
            for (let y = cell.h - 1; y >= 0; y--) {
                if (alpha[y * cell.w + x] > 0.5) {
                    yStart = y;
                    break;
                }
            }
            if (yStart < 0) continue;
            const at = (yStart * cell.w + x) * 4;
            const [r, g, b] = [padded.d[at], padded.d[at + 1], padded.d[at + 2]];
            const length = Math.min(cell.h - 3 - yStart, (margins.bottom + content.h * 0.08) * (0.2 + random() * 0.7));
            const width = Math.max(1, small * 0.008);
            for (let y = yStart; y < yStart + length; y++) {
                const taper = 1 - ((y - yStart) / Math.max(1, length)) * 0.4;
                for (let dx = -width / 2; dx <= width / 2; dx += 0.5) blend(out, Math.round(x + dx * taper), y, r, g, b, 0.9);
            }
            const beadY = Math.round(yStart + length);
            for (let dy = -width; dy <= width; dy++) for (let dx = -width; dx <= width; dx++) if (dx * dx + dy * dy <= width * width) blend(out, x + dx, beadY + dy, r, g, b, 0.95);
        }
        return out;
    }
    // ── Paper: its shape, tone, the ink on it and the sun
    const paper = options.paper ?? ([0.93, 0.9, 0.84] as RGB);
    const paperFiber = noise2(`${options.seed}:fiber`);
    const blotch = noise2(`${options.seed}:blotch`);
    const fade = options.scrap ? 0.25 + random() * 0.2 : 0.05 + random() * 0.1 + age * 0.08;
    let shape: { cover: Float32Array; rim: Float32Array } | null = null;
    if (!options.shaped) {
        const paste = finish === "wheat-paste";
        const jag = options.scrap ? Math.max(1.5, small * 0.03) : paste ? Math.max(0.9, small * 0.008) : finish === "taped" ? Math.max(0.4, small * 0.002) : 0;
        shape = paperMask(cell.w, cell.h, rect, {
            seed: options.seed,
            jag,
            rough: options.scrap ? small * 0.05 : paste ? small * 0.006 : 0.3,
            bites: options.scrap ? 3 + Math.floor(random() * 4) : paste ? (random() < 0.35 + age * 0.5 ? 1 + Math.floor(random() * 2 + age * 2) : 0) : 0,
            corner: options.scrap ? random() < 0.7 : paste ? random() < 0.25 + age * 0.4 : finish === "taped" && random() < 0.12,
        });
    }
    const contentAlpha = options.shaped ? alphaOf(content) : null;
    for (let y = 0; y < content.h; y++) {
        for (let x = 0; x < content.w; x++) {
            const ci = (y * content.w + x) * 4;
            const ox = x + rect.x;
            const oy = y + rect.y;
            const o = (oy * out.w + ox) * 4;
            const a = options.shaped ? (contentAlpha as Float32Array)[y * content.w + x] : (shape as { cover: Float32Array }).cover[oy * out.w + ox];
            if (a <= 0) continue;
            const fiber = 0.97 + 0.03 * paperFiber(x * 0.7, y * 0.12) + (blotch(x * 0.02, y * 0.02) - 0.5) * 0.04 * (1 + age);
            let r: number;
            let g: number;
            let b: number;
            if (finish === "sticker" || finish === "framed") {
                // Vinyl stickers and framed prints: the art as printed, no paper under it
                r = content.d[ci];
                g = content.d[ci + 1];
                b = content.d[ci + 2];
                const ca = options.shaped ? 1 : content.d[ci + 3];
                r = r * ca + (1 - ca);
                g = g * ca + (1 - ca);
                b = b * ca + (1 - ca);
            } else {
                // Ink multiplied onto the paper
                const ca = content.d[ci + 3];
                r = paper[0] * fiber * (content.d[ci] * ca + (1 - ca));
                g = paper[1] * fiber * (content.d[ci + 1] * ca + (1 - ca));
                b = paper[2] * fiber * (content.d[ci + 2] * ca + (1 - ca));
            }
            // Sun fade: colour drains (blues first) and the ink lifts toward the paper
            const l = luminance(r, g, b);
            const f = finish === "sticker" ? fade * 0.6 : fade;
            r = r + (l - r) * f * 1.3;
            g = g + (l - g) * f * 1.3;
            b = b + (l - b) * f * 1.6;
            r = r + (paper[0] - r) * f * 0.6;
            g = g + (paper[1] - g) * f * 0.6;
            b = b + (paper[2] * 0.95 - b) * f * 0.6;
            // The white fibre where paper tore
            const rim = shape ? shape.rim[oy * out.w + ox] : 0;
            if (rim > 0) {
                r += (0.96 - r) * rim * 0.8;
                g += (0.95 - g) * rim * 0.8;
                b += (0.92 - b) * rim * 0.8;
            }
            out.d.set([r, g, b, a], o);
        }
    }

    // Grime from the edges in (heavier at the bottom where the paste ran), dirt and stains
    const grime = (finish === "wheat-paste" ? 0.14 : 0.08) + age * 0.14;
    for (let y = 0; y < content.h; y++) {
        for (let x = 0; x < content.w; x++) {
            const o = ((y + rect.y) * out.w + (x + rect.x)) * 4;
            if (out.d[o + 3] <= 0) continue;
            const edge = Math.min(x, content.w - 1 - x, y, content.h - 1 - y) / (small * 0.18);
            const bottomBias = 0.7 + 0.6 * (y / content.h);
            const k = grime * Math.max(0, 1 - edge) * bottomBias + grime * 0.25 * blotch(x * 0.05 + 40, y * 0.05);
            out.d[o] *= 1 - k * 0.9;
            out.d[o + 1] *= 1 - k * 0.95;
            out.d[o + 2] *= 1 - k * 1.1;
        }
    }
    const paperRect = { x: rect.x, y: rect.y, w: content.w, h: content.h };
    if (finish === "wheat-paste") {
        wrinkles(out, paperRect, random, 3 + Math.floor(random() * 4), 0.05 + age * 0.04);
        // Glue sheen: wheat paste dries glossy in patches
        const sheen = noise2(`${options.seed}:sheen`);
        for (let y = 0; y < content.h; y++) {
            for (let x = 0; x < content.w; x++) {
                const o = ((y + rect.y) * out.w + (x + rect.x)) * 4;
                if (out.d[o + 3] <= 0) continue;
                const k = Math.max(0, fbm(sheen, x / (small * 0.25), y / (small * 0.25), 3) - 0.55) * 0.35;
                for (let c = 0; c < 3; c++) out.d[o + c] += (1 - out.d[o + c]) * k;
            }
        }
    } else if (finish === "taped" && !options.shaped) {
        // A fold or two from being carried around
        wrinkles(out, paperRect, random, random() < 0.6 ? 1 : 2, 0.07);
    }
    const stains = finish === "wheat-paste" || finish === "taped" ? (random() < 0.3 + age * 0.5 ? 1 : 0) + (options.scrap && random() < 0.5 ? 1 : 0) : 0;
    for (let k = 0; k < stains; k++) waterStain(out, random, `${options.seed}:stain${k}`, paperRect);

    // Glue on the wall round a wheat-paste: a darker damp halo and runs below it
    if (finish === "wheat-paste" && !options.scrap) {
        const cover = shape ? shape.cover : new Float32Array(cell.w * cell.h);
        const halo = blurChannel(cover, cell.w, cell.h, Math.max(2, small * 0.015));
        const runs = rng(`${options.seed}:runs`);
        const runList = Array.from({ length: 2 + Math.floor(runs() * 4) }, () => ({ x: rect.x + runs() * content.w, len: margins.bottom * (0.3 + runs() * 0.7), w: 1 + runs() * Math.max(1, small * 0.004) }));
        for (let y = 0; y < cell.h; y++) {
            for (let x = 0; x < cell.w; x++) {
                const i = y * cell.w + x;
                const o = i * 4;
                if (out.d[o + 3] >= 0.99) continue;
                let a = Math.max(0, halo[i] - cover[i]) * 0.5;
                const below = y - (rect.y + content.h);
                if (below > 0) for (const run of runList) if (Math.abs(x - run.x) < run.w && below < run.len) a = Math.max(a, 0.22 * (1 - below / run.len));
                if (a <= 0) continue;
                blendUnder(out, x, y, 0.12, 0.11, 0.09, a * 0.6);
            }
        }
    }

    // Framed: a black frame and a white mat round the print (posters.mts insets the art inside both), glass glare
    if (finish === "framed") {
        const { frame, mat } = frameInset(content.w, content.h);
        for (let y = 0; y < content.h; y++) {
            for (let x = 0; x < content.w; x++) {
                const o = ((y + rect.y) * out.w + (x + rect.x)) * 4;
                const edge = Math.min(x, content.w - 1 - x, y, content.h - 1 - y);
                if (edge < frame) {
                    const lit = y < frame || x < frame ? 0.2 : 0.07;
                    out.d.set([lit, lit, lit * 1.05, 1], o);
                } else if (edge < frame + mat) {
                    out.d.set([0.94, 0.93, 0.9, 1], o);
                }
                const glare = Math.max(0, 1 - Math.abs((x - y * 0.8) / content.w - 0.15) * 6) * 0.1;
                for (let c = 0; c < 3; c++) out.d[o + c] += (1 - out.d[o + c]) * glare;
            }
        }
    }

    // Stickers: a gloss streak, scuffs, and sometimes a corner peeling up
    if (finish === "sticker") {
        const scuff = rng(`${options.seed}:scuff`);
        for (let k = 0; k < 6 + age * 10; k++) {
            const x0 = rect.x + scuff() * content.w;
            const y0 = rect.y + scuff() * content.h;
            const a = scuff() * Math.PI;
            const len = small * (0.05 + scuff() * 0.2);
            for (let t = 0; t < len; t += 0.7) {
                const px = Math.round(x0 + Math.cos(a) * t);
                const py = Math.round(y0 + Math.sin(a) * t);
                if (px < 0 || py < 0 || px >= out.w || py >= out.h) continue;
                const o = (py * out.w + px) * 4;
                if (out.d[o + 3] < 0.5) continue;
                for (let c = 0; c < 3; c++) out.d[o + c] += (0.95 - out.d[o + c]) * 0.45;
            }
        }
        for (let y = 0; y < content.h; y++) {
            for (let x = 0; x < content.w; x++) {
                const o = ((y + rect.y) * out.w + (x + rect.x)) * 4;
                if (out.d[o + 3] <= 0) continue;
                const gloss = Math.max(0, 1 - Math.abs((x + y) / (content.w + content.h) - 0.35) * 9) * 0.12;
                for (let c = 0; c < 3; c++) out.d[o + c] += (1 - out.d[o + c]) * gloss;
            }
        }
    }

    // Tape and staples over the paper and onto the wall
    if (finish === "taped" && !options.shaped) {
        const kind = options.tape ?? (random() < 0.6 ? "masking" : random() < 0.6 ? "clear" : "duct");
        const length = Math.max(6, Math.min(content.w, content.h) * 0.3);
        const width = Math.max(3, length * 0.32);
        const corners = [
            [rect.x, rect.y],
            [rect.x + content.w, rect.y],
            [rect.x, rect.y + content.h],
            [rect.x + content.w, rect.y + content.h],
        ] as const;
        const style = random();
        if (style < 0.45) {
            // Four corners, diagonal
            corners.forEach(([x, y], i) => {
                if (random() < 0.12) return;
                tapeStrip(out, x + (i % 2 ? -2 : 2), y + (i < 2 ? 2 : -2), length, width, (i === 0 || i === 3 ? -1 : 1) * (Math.PI / 4 + (random() - 0.5) * 0.4), kind, random, `${options.seed}:t${i}`);
            });
        } else if (style < 0.75) {
            // Two strips across the top corners, one hanging loose at the bottom
            tapeStrip(out, rect.x + content.w * 0.12, rect.y, length, width, Math.PI / 2 + (random() - 0.5) * 0.3, kind, random, `${options.seed}:ta`);
            tapeStrip(out, rect.x + content.w * 0.88, rect.y, length, width, Math.PI / 2 + (random() - 0.5) * 0.3, kind, random, `${options.seed}:tb`);
            if (random() < 0.6) tapeStrip(out, rect.x + content.w * 0.5, rect.y + content.h, length * 0.8, width, Math.PI / 2 + (random() - 0.5) * 0.5, kind, random, `${options.seed}:tc`);
        } else {
            // Stapled: four staples, maybe a strip of tape where one pulled through
            const len = Math.max(4, small * 0.06);
            corners.forEach(([x, y], i) => staple(out, x + (i % 2 ? -small * 0.05 : small * 0.05), y + (i < 2 ? small * 0.05 : -small * 0.05), len, (random() - 0.5) * 0.6));
            if (random() < 0.4) tapeStrip(out, rect.x + content.w * 0.5, rect.y, length, width, Math.PI / 2, kind, random, `${options.seed}:td`);
        }
    }

    // A soft shadow under anything that stands off the wall (paper lifts at its edges too)
    const lift = finish === "framed" ? 0.5 : finish === "taped" ? 0.28 : finish === "sticker" ? 0.18 : options.scrap ? 0.05 : 0.12;
    const coverage = alphaOf(out);
    const blurred = blurChannel(coverage, out.w, out.h, Math.max(1, small * (finish === "framed" ? 0.035 : 0.015)));
    const offset = Math.round(Math.max(1, small * (finish === "framed" ? 0.025 : 0.01)));
    const withShadow = raster(out.w, out.h);
    for (let y = 0; y < out.h; y++) {
        for (let x = 0; x < out.w; x++) {
            const sy = y - offset;
            const a = sy >= 0 ? blurred[sy * out.w + x] * lift : 0;
            if (a > 0) withShadow.d.set([0.05, 0.045, 0.04, a], (y * out.w + x) * 4);
        }
    }
    over(withShadow, out);
    return withShadow;
}

/**
 * Die-cut sticker from art with its own alpha: a white border round the shape (the art's
 * alpha grown by `border` px), the art inside it
 */
export function dieCut(art: Raster, border: number): Raster {
    const alpha = alphaOf(art);
    const grown = blurChannel(alpha, art.w, art.h, border);
    const out = raster(art.w, art.h);
    for (let i = 0; i < alpha.length; i++) {
        const shape = Math.max(0, Math.min(1, (grown[i] - 0.04) * 12));
        if (shape <= 0) continue;
        out.d.set([0.97, 0.97, 0.95, shape], i * 4);
    }
    over(out, art);
    return out;
}

/** Threshold art into a one-colour stencil (dark parts painted), for spraying */
export function stencilFrom(art: Raster, color: RGB, options: { invert?: boolean; threshold?: number } = {}): Raster {
    const out = raster(art.w, art.h);
    const t = options.threshold ?? 0.42;
    for (let i = 0; i < art.w * art.h; i++) {
        const o = i * 4;
        const l = luminance(art.d[o], art.d[o + 1], art.d[o + 2]);
        const painted = options.invert ? l > t : l < t;
        const a = painted ? art.d[o + 3] : 0;
        if (a > 0) out.d.set([color[0], color[1], color[2], a], o);
    }
    return out;
}

/** Grow colours into fully transparent pixels so filtering and mipmaps don't pull in black */
export function bleed(r: Raster, passes: number): void {
    const { w, h, d } = r;
    for (let pass = 0; pass < passes; pass++) {
        const filled: number[] = [];
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                const i = (y * w + x) * 4;
                if (d[i + 3] > 0) continue;
                let sum = 0;
                let rr = 0;
                let gg = 0;
                let bb = 0;
                for (const [dx, dy] of [
                    [1, 0],
                    [-1, 0],
                    [0, 1],
                    [0, -1],
                ]) {
                    const px = x + dx;
                    const py = y + dy;
                    if (px < 0 || py < 0 || px >= w || py >= h) continue;
                    const j = (py * w + px) * 4;
                    if (d[j + 3] > 0 || d[j + 3] < 0) {
                        rr += d[j];
                        gg += d[j + 1];
                        bb += d[j + 2];
                        sum++;
                    }
                }
                if (sum) filled.push(i, rr / sum, gg / sum, bb / sum);
            }
        }
        // Mark with a tiny negative alpha while growing, so each pass grows one pixel
        for (let k = 0; k < filled.length; k += 4) {
            const i = filled[k];
            d[i] = filled[k + 1];
            d[i + 1] = filled[k + 2];
            d[i + 2] = filled[k + 3];
            d[i + 3] = -1e-6;
        }
    }
    for (let i = 3; i < d.length; i += 4) if (d[i] < 0) d[i] = 0;
}
