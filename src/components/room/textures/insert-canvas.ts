"use client";
"use no memo";

import { CanvasTexture, SRGBColorSpace } from "three";
import type { CrateItem, InsertLine } from "@/lib/room/catalog";
import { hashSlug } from "@/lib/room/crate-math";
import type { AtlasRect } from "./cover-atlas";

/**
 * Printed paper parts drawn at runtime: inserts, J-cards, spines, disc labels and the crate's
 * own cardboard. Every line of text about a release comes from lib/room/catalog insertLines
 * (the site's credit helpers), never from a hand-written list. Type is Bebas Neue through the
 * --font-druk family and Inter through --font-inter; call whenInsertFontsReady() first or the
 * browser's fallback face gets baked into the texture. Callers own and dispose the textures.
 */

/** Real sizes of the printed parts, millimetres */
export const PRINT = {
    /** The booklet behind a jewel case's lid */
    booklet: { width: 120, height: 120 },
    /** The tray card: back panel plus a spine folded up each side */
    backInsert: { width: 150, height: 118, spine: 6.5 },
    /** The audio book box's front board */
    bookCover: { width: 127, height: 190 },
    /** A cassette J-card laid flat: front panel, spine, back flap */
    jCard: { front: 63.5, spine: 12.7, back: 63.5, height: 101.6 },
    /** The cassette shell's face, landscape */
    cassette: { width: 100.4, height: 63.8 },
} as const;

const JCARD_TOTAL = PRINT.jCard.front + PRINT.jCard.spine + PRINT.jCard.back;

/** Where each panel sits in drawJCard's texture, as [u, v, width, height] */
export const JCARD_REGIONS: Record<"front" | "spine" | "back", AtlasRect> = {
    front: [0, 0, PRINT.jCard.front / JCARD_TOTAL, 1],
    spine: [PRINT.jCard.front / JCARD_TOTAL, 0, PRINT.jCard.spine / JCARD_TOTAL, 1],
    back: [(PRINT.jCard.front + PRINT.jCard.spine) / JCARD_TOTAL, 0, PRINT.jCard.back / JCARD_TOTAL, 1],
};

/** Where the back panel and the two spines sit in drawBackInsert's texture */
export const BACK_INSERT_REGIONS: Record<"left" | "back" | "right", AtlasRect> = {
    left: [0, 0, PRINT.backInsert.spine / PRINT.backInsert.width, 1],
    back: [
        PRINT.backInsert.spine / PRINT.backInsert.width,
        0,
        1 - (2 * PRINT.backInsert.spine) / PRINT.backInsert.width,
        1,
    ],
    right: [1 - PRINT.backInsert.spine / PRINT.backInsert.width, 0, PRINT.backInsert.spine / PRINT.backInsert.width, 1],
};

type Ctx = CanvasRenderingContext2D;

const INK = "#111111";
const PAPER_DARK = "#0c0c0d";
const PAPER_CREAM = "#efe9dc";
const MUTED = "rgba(255,255,255,0.56)";

const DISPLAY_FALLBACK = `"Bebas Neue", Impact, "Arial Narrow", sans-serif`;
const BODY_FALLBACK = `Inter, system-ui, -apple-system, "Segoe UI", sans-serif`;

// ── Canvas plumbing ─────────────────────────────────────────────────────────

function makeCanvas(width: number, height: number): [HTMLCanvasElement, Ctx] {
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width));
    canvas.height = Math.max(1, Math.round(height));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("2D canvas unavailable");
    return [canvas, ctx];
}

function toTexture(canvas: HTMLCanvasElement): CanvasTexture {
    const texture = new CanvasTexture(canvas);
    texture.colorSpace = SRGBColorSpace;
    return texture;
}

/** mulberry32: grain and scuffs land in the same place on every visit */
function seeded(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function cssVar(element: Element, name: string): string {
    try {
        return getComputedStyle(element).getPropertyValue(name).trim();
    } catch {
        return "";
    }
}

/** next/font's generated Bebas Neue family (layout.tsx puts --font-druk on <html>) */
export function displayFamily(): string {
    if (typeof document === "undefined") return DISPLAY_FALLBACK;
    const family = cssVar(document.documentElement, "--font-druk");
    return family ? `${family}, ${DISPLAY_FALLBACK}` : DISPLAY_FALLBACK;
}

/** next/font's Inter (layout.tsx puts --font-inter on <body>) */
export function bodyFamily(): string {
    if (typeof document === "undefined") return BODY_FALLBACK;
    const family = cssVar(document.body, "--font-inter");
    return family ? `${family}, ${BODY_FALLBACK}` : BODY_FALLBACK;
}

let fontsReady: Promise<void> | null = null;

/** Resolves once both faces can be drawn (or after 1.5 s, so a slow font never blocks the room) */
export function whenInsertFontsReady(): Promise<void> {
    if (typeof document === "undefined" || !document.fonts) return Promise.resolve();
    fontsReady ??= Promise.race([
        Promise.all([
            document.fonts.load(`64px ${displayFamily()}`),
            document.fonts.load(`400 32px ${bodyFamily()}`),
            document.fonts.load(`600 32px ${bodyFamily()}`),
        ]).then(
            () => undefined,
            () => undefined
        ),
        new Promise<void>((resolve) => setTimeout(resolve, 1500)),
    ]);
    return fontsReady;
}

/** The faces the prints draw with, as document.fonts load/check strings */
function insertFaces(): string[] {
    return [`64px ${displayFamily()}`, `400 32px ${bodyFamily()}`, `600 32px ${bodyFamily()}`];
}

/** Every face the prints draw with is loaded now (true where the browser can't tell) */
export function insertFontsLoaded(): boolean {
    if (typeof document === "undefined" || !document.fonts) return true;
    try {
        return insertFaces().every((face) => document.fonts.check(face));
    } catch {
        return true;
    }
}

let fontsSettled: Promise<boolean> | null = null;

/**
 * Resolves once the faces have finished loading, however long that takes: true when they all
 * loaded, false when one failed. For a paint that went ahead after whenInsertFontsReady's 1.5 s
 * wait with the fallback face: paint again once this says true (useLateInsertFonts).
 */
export function whenInsertFontsSettled(): Promise<boolean> {
    if (typeof document === "undefined" || !document.fonts) return Promise.resolve(true);
    fontsSettled ??= Promise.all(insertFaces().map((face) => document.fonts.load(face))).then(
        () => insertFontsLoaded(),
        () => false
    );
    return fontsSettled;
}

function setFont(ctx: Ctx, size: number, family: string, weight = 400): void {
    ctx.font = `${weight} ${Math.max(1, Math.round(size * 10) / 10)}px ${family}`;
}

function setTracking(ctx: Ctx, px: number): void {
    if ("letterSpacing" in ctx) ctx.letterSpacing = `${Math.round(px * 10) / 10}px`;
}

/**
 * Set the font and return the text so it fits `maxWidth`: shrunk down to `minScale` of `size`,
 * then cut with an ellipsis.
 */
function fitLine(ctx: Ctx, text: string, maxWidth: number, size: number, family: string, weight = 400, minScale = 0.7): string {
    setFont(ctx, size, family, weight);
    const width = ctx.measureText(text).width;
    if (width <= maxWidth) return text;
    // Letter spacing doesn't shrink with the font, so a single proportional step can land a
    // hair too wide: keep stepping down until it fits or reaches the floor
    const floor = size * minScale;
    let fitted = Math.max(floor, (size * maxWidth) / width);
    setFont(ctx, fitted, family, weight);
    while (ctx.measureText(text).width > maxWidth && fitted > floor) {
        fitted = Math.max(floor, fitted * 0.96);
        setFont(ctx, fitted, family, weight);
    }
    if (ctx.measureText(text).width <= maxWidth) return text;
    let cut = text;
    while (cut.length > 1 && ctx.measureText(`${cut}…`).width > maxWidth) cut = cut.slice(0, -1);
    return `${cut.trimEnd()}…`;
}

function imageSize(image: CanvasImageSource): { width: number; height: number } {
    if (typeof HTMLImageElement !== "undefined" && image instanceof HTMLImageElement) {
        return { width: image.naturalWidth || image.width, height: image.naturalHeight || image.height };
    }
    if (typeof VideoFrame !== "undefined" && image instanceof VideoFrame) {
        return { width: image.displayWidth, height: image.displayHeight };
    }
    if (typeof SVGImageElement !== "undefined" && image instanceof SVGImageElement) {
        return { width: image.width.baseVal.value, height: image.height.baseVal.value };
    }
    if (typeof HTMLVideoElement !== "undefined" && image instanceof HTMLVideoElement) {
        return { width: image.videoWidth, height: image.videoHeight };
    }
    const sized = image as { width: number; height: number };
    return { width: sized.width, height: sized.height };
}

/** Fit the whole image inside the box (letterboxed), centred. Returns where it landed */
export function drawContain(ctx: Ctx, image: CanvasImageSource, x: number, y: number, w: number, h: number) {
    const size = imageSize(image);
    const scale = Math.min(w / Math.max(size.width, 1), h / Math.max(size.height, 1));
    const dw = size.width * scale;
    const dh = size.height * scale;
    const dx = x + (w - dw) / 2;
    const dy = y + (h - dh) / 2;
    ctx.drawImage(image, dx, dy, dw, dh);
    return { x: dx, y: dy, w: dw, h: dh };
}

/** Fill the box with the image, cropping what overflows */
function drawCover(ctx: Ctx, image: CanvasImageSource, x: number, y: number, w: number, h: number): void {
    const size = imageSize(image);
    const scale = Math.max(w / Math.max(size.width, 1), h / Math.max(size.height, 1));
    const sw = w / scale;
    const sh = h / scale;
    ctx.drawImage(image, (size.width - sw) / 2, (size.height - sh) / 2, sw, sh, x, y, w, h);
}

/** The image's mean colour, for the bars around art that isn't the panel's shape */
export function averageColor(image: CanvasImageSource): string {
    try {
        const [, ctx] = makeCanvas(1, 1);
        ctx.drawImage(image, 0, 0, 1, 1);
        const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
        return `rgb(${r},${g},${b})`;
    } catch {
        return PAPER_DARK;
    }
}

/** Fine print grain: dark and light specks at low alpha */
function grain(ctx: Ctx, x: number, y: number, w: number, h: number, seed: number, density: number, alpha: number): void {
    const random = seeded(seed);
    const count = Math.round(w * h * density);
    ctx.save();
    for (let i = 0; i < count; i++) {
        const light = random() > 0.5;
        ctx.fillStyle = light ? `rgba(255,255,255,${alpha * random()})` : `rgba(0,0,0,${alpha * random()})`;
        const size = 1 + random() * 1.5;
        ctx.fillRect(x + random() * w, y + random() * h, size, size);
    }
    ctx.restore();
}

/** A decorative barcode (no number: it isn't a real UPC) */
function barcode(ctx: Ctx, x: number, y: number, w: number, h: number, seed: number): void {
    ctx.fillStyle = "#f4f1ea";
    ctx.fillRect(x, y, w, h);
    const random = seeded(seed);
    const pad = w * 0.07;
    let cursor = x + pad;
    ctx.fillStyle = INK;
    while (cursor < x + w - pad) {
        const bar = (w / 95) * (1 + Math.floor(random() * 3));
        if (random() > 0.42) ctx.fillRect(cursor, y + h * 0.1, bar, h * 0.8);
        cursor += bar + w / 95;
    }
}

function upper(text: string): string {
    return text.toLocaleUpperCase("en-US");
}

/** The accent, or plain ink when the accent would vanish on light paper (the tapes' cream) */
function accentOnPaper(accent: string): string {
    const hex = /^#?([0-9a-f]{6})$/i.exec(accent)?.[1];
    if (!hex) return accent;
    const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.55 ? "#3b3a36" : accent;
}

// ── Release text ────────────────────────────────────────────────────────────

/** "01  Abel (feat. Rah Tha Ruler & Gradis Nice)": title in `color`, the credit in `creditColor` */
function drawCreditLine(
    ctx: Ctx,
    line: InsertLine,
    x: number,
    y: number,
    maxWidth: number,
    size: number,
    colors: { number: string; title: string; credit: string }
): void {
    const display = displayFamily();
    const body = bodyFamily();
    setFont(ctx, size * 1.12, display);
    setTracking(ctx, 0);
    ctx.fillStyle = colors.number;
    const number = String(line.n).padStart(2, "0");
    ctx.fillText(number, x, y);
    const numberWidth = ctx.measureText("00").width + size * 0.6;

    const room = maxWidth - numberWidth;
    const credit = line.text.startsWith(line.title) ? line.text.slice(line.title.length) : "";
    const title = credit ? line.title : line.text;
    setFont(ctx, size, body, 600);
    const titleWidth = ctx.measureText(title).width;
    setFont(ctx, size, body, 400);
    const creditWidth = ctx.measureText(credit).width;
    // Shrink the whole line a little before cutting anything
    const scale = Math.max(0.78, Math.min(1, room / Math.max(titleWidth + creditWidth, 1)));
    const fitted = size * scale;

    const shownTitle = fitLine(ctx, title, room, fitted, body, 600, 1);
    ctx.fillStyle = colors.title;
    ctx.fillText(shownTitle, x + numberWidth, y);
    const used = ctx.measureText(shownTitle).width;
    if (!credit || shownTitle !== title) return;
    const shownCredit = fitLine(ctx, credit, room - used, fitted, body, 400, 1);
    ctx.fillStyle = colors.credit;
    ctx.fillText(shownCredit, x + numberWidth + used, y);
}

/** A spine strip: accent ground, "ARTIST · TITLE" running along it */
function drawSpineStrip(ctx: Ctx, item: CrateItem, x: number, y: number, w: number, h: number, vertical: boolean): void {
    ctx.save();
    ctx.fillStyle = item.accent;
    ctx.fillRect(x, y, w, h);
    ctx.translate(x + w / 2, y + h / 2);
    if (vertical) ctx.rotate(Math.PI / 2);
    const length = vertical ? h : w;
    const thickness = vertical ? w : h;
    const display = displayFamily();
    const markSize = thickness * 0.5;
    setTracking(ctx, thickness * 0.04);
    ctx.textBaseline = "middle";
    ctx.fillStyle = "rgba(10,10,10,0.92)";
    // The label's mark at the foot of the spine
    setFont(ctx, markSize, display);
    ctx.textAlign = "right";
    ctx.fillText("LOAF", length / 2 - thickness * 0.4, thickness * 0.04);
    const markWidth = ctx.measureText("LOAF").width + thickness;
    ctx.textAlign = "center";
    const text = fitLine(ctx, `${upper(item.artist)}  ·  ${upper(item.title)}`, length - markWidth * 2.2, thickness * 0.64, display, 400, 0.5);
    ctx.fillText(text, 0, thickness * 0.04);
    ctx.restore();
}

/** The jewel case's back insert: tracklist, credits, spines along both edges, barcode */
export function drawBackInsert(
    item: CrateItem,
    lines: ReadonlyArray<InsertLine>,
    width = 1024,
    /** Real back art (Lost City's LC2.jpg) printed on the back panel instead of the drawn list */
    backArt: CanvasImageSource | null = null,
    /** Taller than a tray card for the audio book's box; defaults to the 150 × 118 mm card */
    height = (width * PRINT.backInsert.height) / PRINT.backInsert.width
): CanvasTexture {
    const W = Math.round(width);
    const H = Math.round(height);
    const spine = (W * PRINT.backInsert.spine) / PRINT.backInsert.width;
    const [canvas, ctx] = makeCanvas(W, H);
    const seed = hashSlug(item.slug);

    ctx.fillStyle = PAPER_DARK;
    ctx.fillRect(0, 0, W, H);
    drawSpineStrip(ctx, item, 0, 0, spine, H, true);
    drawSpineStrip(ctx, item, W - spine, 0, spine, H, true);

    const x0 = spine;
    const panel = W - spine * 2;

    if (backArt) {
        // Square art on a wide panel: centred, the bars filled with its own mean colour
        ctx.fillStyle = averageColor(backArt);
        ctx.fillRect(x0, 0, panel, H);
        drawContain(ctx, backArt, x0, 0, panel, H);
        return toTexture(canvas);
    }

    grain(ctx, x0, 0, panel, H, seed, 0.004, 0.22);
    const display = displayFamily();
    const body = bodyFamily();
    const pad = panel * 0.055;
    const left = x0 + pad;
    const inner = panel - pad * 2;
    ctx.textBaseline = "alphabetic";
    ctx.textAlign = "left";

    // Header: artist, title, the accent rule
    const artistSize = H * 0.034;
    setTracking(ctx, artistSize * 0.28);
    ctx.fillStyle = item.accent;
    ctx.fillText(fitLine(ctx, upper(item.artist), inner, artistSize, body, 600), left, pad + artistSize);
    setTracking(ctx, H * 0.002);
    ctx.fillStyle = "#ffffff";
    const titleSize = H * 0.1;
    const titleY = pad + artistSize + titleSize * 0.98;
    ctx.fillText(fitLine(ctx, upper(item.title), inner, titleSize, display, 400, 0.55), left, titleY);
    const ruleY = titleY + H * 0.03;
    ctx.fillStyle = item.accent;
    ctx.fillRect(left, ruleY, inner * 0.18, Math.max(2, H * 0.005));

    // Footer: label line and barcode
    const footerH = H * 0.15;
    const footerY = H - pad - footerH;
    ctx.fillStyle = "rgba(255,255,255,0.14)";
    ctx.fillRect(left, footerY, inner, Math.max(1, H * 0.002));
    setTracking(ctx, H * 0.004);
    ctx.fillStyle = "#ffffff";
    setFont(ctx, H * 0.06, display);
    ctx.fillText("LOAF RECORDS", left, footerY + H * 0.075);
    setTracking(ctx, H * 0.003);
    ctx.fillStyle = MUTED;
    const fine = [item.year ? String(item.year) : null, "BROOKLYN, NY"].filter(Boolean).join("  ·  ");
    ctx.fillText(fitLine(ctx, fine, inner * 0.6, H * 0.026, body, 600), left, footerY + H * 0.122);
    barcode(ctx, left + inner - inner * 0.2, footerY + H * 0.03, inner * 0.2, H * 0.1, seed);

    // The list between header and footer, in two columns when it's long
    const top = ruleY + H * 0.07;
    const bottom = footerY - H * 0.035;
    setTracking(ctx, 0);
    if (lines.length === 0) {
        ctx.fillStyle = "rgba(255,255,255,0.08)";
        setFont(ctx, H * 0.3, display);
        ctx.textAlign = "center";
        ctx.fillText("LOAF", x0 + panel / 2, (top + bottom) / 2 + H * 0.1);
        return toTexture(canvas);
    }
    const label = item.kind === "book" ? "CHAPTERS" : "TRACKS";
    setTracking(ctx, H * 0.006);
    ctx.fillStyle = MUTED;
    setFont(ctx, H * 0.024, body, 600);
    ctx.fillText(label, left, top - H * 0.02);
    setTracking(ctx, 0);

    const columns = lines.length > 9 ? 2 : 1;
    const rows = Math.ceil(lines.length / columns);
    const gutter = inner * 0.05;
    const columnWidth = (inner - gutter * (columns - 1)) / columns;
    const lineHeight = Math.min(H * 0.062, (bottom - top) / rows);
    const size = lineHeight * 0.6;
    lines.forEach((line, index) => {
        const column = Math.floor(index / rows);
        const row = index % rows;
        drawCreditLine(ctx, line, left + column * (columnWidth + gutter), top + lineHeight * (row + 0.78), columnWidth, size, {
            number: item.accent,
            title: "#ffffff",
            credit: MUTED,
        });
    });
    return toTexture(canvas);
}

/** The J-card's front panel: art on top, title band under it. Shared with the crate's cover atlas */
export function drawJCardFront(ctx: Ctx, item: CrateItem, cover: CanvasImageSource | null, x: number, y: number, w: number, h: number): void {
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();
    ctx.fillStyle = PAPER_DARK;
    ctx.fillRect(x, y, w, h);
    let artH = w;
    if (cover) {
        const size = imageSize(cover);
        artH = Math.min(h * 0.76, (w * size.height) / Math.max(size.width, 1));
        ctx.fillStyle = averageColor(cover);
        ctx.fillRect(x, y, w, artH);
        drawContain(ctx, cover, x, y, w, artH);
    } else {
        ctx.fillStyle = item.accent;
        ctx.fillRect(x, y, w, artH);
    }
    const band = h - artH;
    const pad = w * 0.07;
    ctx.fillStyle = item.accent;
    ctx.fillRect(x, y + artH, w, Math.max(2, h * 0.012));
    const display = displayFamily();
    const body = bodyFamily();
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    setTracking(ctx, w * 0.004);
    ctx.fillStyle = "#ffffff";
    const titleSize = Math.min(band * 0.46, w * 0.2);
    ctx.fillText(fitLine(ctx, upper(item.title), w - pad * 2, titleSize, display, 400, 0.55), x + pad, y + artH + band * 0.52);
    setTracking(ctx, w * 0.012);
    ctx.fillStyle = item.accent;
    ctx.fillText(fitLine(ctx, upper(item.artist), w - pad * 2, Math.min(band * 0.16, w * 0.06), body, 600), x + pad, y + artH + band * 0.8);
    ctx.restore();
}

/** A cassette J-card laid flat: front panel, spine, then the back flap with the tracklist */
export function drawJCard(
    item: CrateItem,
    lines: ReadonlyArray<InsertLine>,
    width = 1024,
    cover: CanvasImageSource | null = null
): CanvasTexture {
    const W = Math.round(width);
    const H = Math.round((W * PRINT.jCard.height) / JCARD_TOTAL);
    const [canvas, ctx] = makeCanvas(W, H);
    const front = (W * PRINT.jCard.front) / JCARD_TOTAL;
    const spine = (W * PRINT.jCard.spine) / JCARD_TOTAL;
    const backX = front + spine;
    const back = W - backX;

    drawJCardFront(ctx, item, cover, 0, 0, front, H);
    drawSpineStrip(ctx, item, front, 0, spine, H, true);

    // The flap: cream card, ruled, written in ink
    ctx.fillStyle = PAPER_CREAM;
    ctx.fillRect(backX, 0, back, H);
    grain(ctx, backX, 0, back, H, hashSlug(item.slug) + 7, 0.003, 0.18);
    const display = displayFamily();
    const body = bodyFamily();
    const pad = back * 0.08;
    const left = backX + pad;
    const inner = back - pad * 2;
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    setTracking(ctx, H * 0.003);
    ctx.fillStyle = INK;
    ctx.fillText(fitLine(ctx, upper(item.title), inner, H * 0.07, display, 400, 0.55), left, pad + H * 0.06);
    ctx.fillStyle = accentOnPaper(item.accent);
    ctx.fillRect(left, pad + H * 0.08, inner * 0.25, Math.max(2, H * 0.006));

    const top = pad + H * 0.15;
    const bottom = H - pad - H * 0.07;
    ctx.strokeStyle = "rgba(30,40,90,0.16)";
    ctx.lineWidth = Math.max(1, H * 0.0015);
    for (let ruleY = top; ruleY < bottom; ruleY += H * 0.04) {
        ctx.beginPath();
        ctx.moveTo(left, ruleY);
        ctx.lineTo(left + inner, ruleY);
        ctx.stroke();
    }
    if (lines.length === 0) {
        setTracking(ctx, H * 0.004);
        ctx.fillStyle = "rgba(17,17,17,0.72)";
        ctx.fillText(fitLine(ctx, "FULL TAPE ON THE VIDEOS PAGE", inner, H * 0.04, display), left, (top + bottom) / 2);
    } else {
        // Side A gets the first half
        const half = Math.ceil(lines.length / 2);
        const sides: Array<[string, ReadonlyArray<InsertLine>]> = [
            ["SIDE A", lines.slice(0, half)],
            ["SIDE B", lines.slice(half)],
        ];
        const slots = lines.length + 2;
        const lineHeight = Math.min(H * 0.045, (bottom - top) / slots);
        let cursor = top + lineHeight * 0.85;
        setTracking(ctx, 0);
        for (const [label, sideLines] of sides) {
            if (sideLines.length === 0) continue;
            ctx.fillStyle = accentOnPaper(item.accent);
            setFont(ctx, lineHeight * 0.72, display);
            ctx.fillText(label, left, cursor);
            cursor += lineHeight;
            for (const line of sideLines) {
                drawCreditLine(ctx, line, left, cursor, inner, lineHeight * 0.56, {
                    number: "rgba(17,17,17,0.55)",
                    title: INK,
                    credit: "rgba(17,17,17,0.6)",
                });
                cursor += lineHeight;
            }
        }
    }
    setTracking(ctx, H * 0.003);
    ctx.fillStyle = INK;
    setFont(ctx, H * 0.03, display);
    ctx.fillText("LOAF RECORDS", left, H - pad);
    setFont(ctx, H * 0.018, body, 600);
    ctx.textAlign = "right";
    ctx.fillStyle = "rgba(17,17,17,0.6)";
    ctx.fillText(upper(item.artist), left + inner, H - pad);
    return toTexture(canvas);
}

/** A spine strip for a case's edge (title, artist, accent), `width` long */
export function drawSpine(item: CrateItem, width = 1024): CanvasTexture {
    const W = Math.round(width);
    const H = Math.max(16, Math.round(W / 18));
    const [canvas, ctx] = makeCanvas(W, H);
    drawSpineStrip(ctx, item, 0, 0, W, H, false);
    return toTexture(canvas);
}

/**
 * The disc's face: clear hub, mirror band, then the print. Transparent outside the rim and in
 * the hole, so the material needs alphaTest. A faint rainbow sheen is drawn in for the tiers
 * that render it unlit; Mid+ adds real iridescence on top.
 */
export function drawDiscLabel(item: CrateItem, size = 1024, cover: CanvasImageSource | null = null): CanvasTexture {
    const S = Math.round(size);
    const [canvas, ctx] = makeCanvas(S, S);
    const c = S / 2;
    const R = S / 2 - 1;
    // A 120 mm disc: 7.5 mm hole, clear to 17 mm, mirror to 23 mm, print to 58 mm
    const rHole = R * (7.5 / 60);
    const rClear = R * (17 / 60);
    const rPrint = R * (23 / 60);
    const rPrintOuter = R * (58 / 60);

    const ring = (r: number) => {
        ctx.beginPath();
        ctx.arc(c, c, r, 0, Math.PI * 2);
    };

    // Mirror base across the whole disc
    const silver = ctx.createRadialGradient(c, c, rHole, c, c, R);
    silver.addColorStop(0, "#d9dde2");
    silver.addColorStop(0.5, "#aeb4bb");
    silver.addColorStop(1, "#e4e7ea");
    ring(R);
    ctx.fillStyle = silver;
    ctx.fill();

    // The print, clipped to its annulus
    ctx.save();
    ring(rPrintOuter);
    ctx.arc(c, c, rPrint, 0, Math.PI * 2, true);
    ctx.clip("evenodd");
    if (cover) {
        drawCover(ctx, cover, c - rPrintOuter, c - rPrintOuter, rPrintOuter * 2, rPrintOuter * 2);
        ctx.fillStyle = "rgba(0,0,0,0.18)";
        ctx.fillRect(0, 0, S, S);
    } else {
        ctx.fillStyle = item.accent;
        ctx.fillRect(0, 0, S, S);
    }
    // Title band across the lower print
    ctx.fillStyle = "rgba(8,8,8,0.82)";
    ctx.fillRect(0, c + rPrintOuter * 0.5, S, rPrintOuter * 0.22);
    const display = displayFamily();
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    setTracking(ctx, S * 0.004);
    ctx.fillStyle = "#ffffff";
    ctx.fillText(fitLine(ctx, upper(item.title), rPrintOuter * 1.2, rPrintOuter * 0.13, display), c, c + rPrintOuter * 0.61);
    ctx.restore();

    // Clear hub with its stacking ring
    ring(rClear);
    ctx.fillStyle = "rgba(214,220,226,1)";
    ctx.fill();
    ctx.strokeStyle = "rgba(120,128,136,0.6)";
    ctx.lineWidth = Math.max(1, S * 0.003);
    ring(rClear * 0.8);
    ctx.stroke();

    // Sheen on the mirror bands only
    if ("createConicGradient" in ctx) {
        const sheen = ctx.createConicGradient(-0.6, c, c);
        const stops = ["rgba(255,80,80,0)", "rgba(255,210,90,0.35)", "rgba(90,255,170,0)", "rgba(80,160,255,0.35)", "rgba(255,80,200,0)"];
        stops.forEach((color, index) => sheen.addColorStop(index / (stops.length - 1), color));
        ctx.save();
        ring(R);
        ctx.arc(c, c, rPrintOuter, 0, Math.PI * 2, true);
        ctx.clip("evenodd");
        ctx.fillStyle = sheen;
        ctx.fillRect(0, 0, S, S);
        ctx.restore();
        ctx.save();
        ring(rPrint);
        ctx.arc(c, c, rClear, 0, Math.PI * 2, true);
        ctx.clip("evenodd");
        ctx.fillStyle = sheen;
        ctx.fillRect(0, 0, S, S);
        ctx.restore();
    }

    // The hole
    ctx.save();
    ctx.globalCompositeOperation = "destination-out";
    ring(rHole);
    ctx.fill();
    ctx.restore();
    return toTexture(canvas);
}

/**
 * The inside page of the booklet (or the inside of the book box's lid): the art faded behind
 * the title, and who's featured, as the credit helpers name them
 */
export function drawBookletPage(
    item: CrateItem,
    lines: ReadonlyArray<InsertLine>,
    width = 1024,
    height = width,
    cover: CanvasImageSource | null = null
): CanvasTexture {
    const W = Math.round(width);
    const H = Math.round(height);
    const [canvas, ctx] = makeCanvas(W, H);
    ctx.fillStyle = PAPER_DARK;
    ctx.fillRect(0, 0, W, H);
    if (cover) {
        ctx.globalAlpha = 0.16;
        drawCover(ctx, cover, 0, 0, W, H);
        ctx.globalAlpha = 1;
    }
    grain(ctx, 0, 0, W, H, hashSlug(item.slug) + 3, 0.002, 0.2);
    const display = displayFamily();
    const body = bodyFamily();
    const pad = W * 0.08;
    const inner = W - pad * 2;
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    setTracking(ctx, W * 0.004);
    ctx.fillStyle = item.accent;
    ctx.fillText(fitLine(ctx, upper(item.artist), inner, W * 0.04, body, 600), pad, pad + W * 0.04);
    ctx.fillStyle = "#ffffff";
    ctx.fillText(fitLine(ctx, upper(item.title), inner, W * 0.13, display, 400, 0.5), pad, pad + W * 0.17);

    const featured = [...new Set(lines.flatMap((line) => line.featured))];
    if (featured.length > 0) {
        let cursor = pad + W * 0.3;
        setTracking(ctx, W * 0.006);
        ctx.fillStyle = MUTED;
        setFont(ctx, W * 0.03, body, 600);
        ctx.fillText("FEATURING", pad, cursor);
        cursor += W * 0.065;
        setTracking(ctx, W * 0.002);
        ctx.fillStyle = "#ffffff";
        for (const name of featured) {
            if (cursor > H - pad - W * 0.12) break;
            ctx.fillText(fitLine(ctx, upper(name), inner, W * 0.055, display), pad, cursor);
            cursor += W * 0.062;
        }
    }
    setTracking(ctx, W * 0.004);
    ctx.fillStyle = "#ffffff";
    setFont(ctx, W * 0.05, display);
    ctx.fillText("LOAF RECORDS", pad, H - pad);
    return toTexture(canvas);
}

/**
 * The cassette shell's face, landscape: smoke plastic, the label with the title, the window
 * with both reels. The shell stands upright in its case, so callers turn the plane 90°.
 */
export function drawCassetteFace(item: CrateItem, width = 1024): CanvasTexture {
    const W = Math.round(width);
    const H = Math.round((W * PRINT.cassette.height) / PRINT.cassette.width);
    const [canvas, ctx] = makeCanvas(W, H);
    const shell = ctx.createLinearGradient(0, 0, 0, H);
    shell.addColorStop(0, "#2a2a2d");
    shell.addColorStop(1, "#17171a");
    ctx.fillStyle = shell;
    ctx.fillRect(0, 0, W, H);
    grain(ctx, 0, 0, W, H, hashSlug(item.slug) + 11, 0.002, 0.25);

    // Screws
    ctx.fillStyle = "#4a4a4f";
    for (const [sx, sy] of [
        [0.04, 0.06],
        [0.96, 0.06],
        [0.04, 0.94],
        [0.96, 0.94],
        [0.5, 0.9],
    ]) {
        ctx.beginPath();
        ctx.arc(sx * W, sy * H, H * 0.022, 0, Math.PI * 2);
        ctx.fill();
    }

    // Label
    const lx = W * 0.07;
    const ly = H * 0.08;
    const lw = W * 0.86;
    const lh = H * 0.6;
    ctx.fillStyle = PAPER_CREAM;
    ctx.fillRect(lx, ly, lw, lh);
    ctx.fillStyle = item.accent;
    ctx.fillRect(lx, ly + lh * 0.82, lw, lh * 0.18);
    const display = displayFamily();
    const body = bodyFamily();
    ctx.textBaseline = "alphabetic";
    ctx.textAlign = "left";
    ctx.fillStyle = INK;
    setFont(ctx, lh * 0.2, display);
    ctx.fillText("A", lx + lw * 0.03, ly + lh * 0.24);
    setTracking(ctx, W * 0.002);
    ctx.textAlign = "center";
    ctx.fillStyle = "#1f2a6b";
    ctx.fillText(fitLine(ctx, upper(item.title), lw * 0.78, lh * 0.2, display), W / 2, ly + lh * 0.24);
    ctx.fillStyle = "rgba(17,17,17,0.7)";
    setTracking(ctx, W * 0.004);
    ctx.fillText(fitLine(ctx, upper(item.artist), lw * 0.7, lh * 0.075, body, 600), W / 2, ly + lh * 0.95);

    // Window and reels
    const wx = W * 0.3;
    const wy = ly + lh * 0.34;
    const ww = W * 0.4;
    const wh = lh * 0.4;
    ctx.fillStyle = "#0d0d10";
    ctx.beginPath();
    ctx.roundRect(wx, wy, ww, wh, wh * 0.18);
    ctx.fill();
    const reel = (cx: number, spool: number) => {
        const cy = wy + wh / 2;
        ctx.fillStyle = "#3b2a1d";
        ctx.beginPath();
        ctx.arc(cx, cy, spool, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#f2f2ee";
        ctx.beginPath();
        ctx.arc(cx, cy, wh * 0.26, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#0d0d10";
        for (let tooth = 0; tooth < 6; tooth++) {
            const angle = (tooth / 6) * Math.PI * 2;
            ctx.beginPath();
            ctx.arc(cx + Math.cos(angle) * wh * 0.15, cy + Math.sin(angle) * wh * 0.15, wh * 0.035, 0, Math.PI * 2);
            ctx.fill();
        }
    };
    reel(wx + ww * 0.24, wh * 0.46);
    reel(wx + ww * 0.76, wh * 0.32);

    // Head opening along the bottom edge
    ctx.fillStyle = "#101012";
    ctx.beginPath();
    ctx.moveTo(W * 0.2, H);
    ctx.lineTo(W * 0.25, H * 0.78);
    ctx.lineTo(W * 0.75, H * 0.78);
    ctx.lineTo(W * 0.8, H);
    ctx.closePath();
    ctx.fill();
    return toTexture(canvas);
}

/** A placeholder front while (or if) the real cover can't load: accent, title, artist */
export function drawFallbackFront(ctx: Ctx, item: CrateItem, x: number, y: number, w: number, h: number): void {
    ctx.save();
    ctx.fillStyle = PAPER_DARK;
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = item.accent;
    ctx.fillRect(x, y + h * 0.82, w, h * 0.18);
    const display = displayFamily();
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    ctx.fillStyle = "#ffffff";
    ctx.fillText(fitLine(ctx, upper(item.title), w * 0.86, w * 0.16, display), x + w * 0.07, y + h * 0.5);
    ctx.fillStyle = item.accent;
    ctx.fillText(fitLine(ctx, upper(item.artist), w * 0.86, w * 0.07, display), x + w * 0.07, y + h * 0.62);
    ctx.restore();
}

// ── The crate's own print ───────────────────────────────────────────────────

export interface CardboardPrint {
    texture: CanvasTexture;
    /** [u, v, width, height] of each part of the sheet */
    regions: Record<"front" | "plain" | "inside" | "edge", AtlasRect>;
}

/** The sheet's parts (also the baked room's crate-box picture: the flaps use the same layout) */
export const CARDBOARD_REGIONS: CardboardPrint["regions"] = {
    front: [0, 0.5, 0.5, 0.5],
    plain: [0, 0, 0.5, 0.5],
    inside: [0.5, 0.25, 0.5, 0.75],
    edge: [0.5, 0, 0.5, 0.25],
};

/** Kraft liner: base colour, flutes showing through, fibres, blotches and grimy edges */
function kraft(ctx: Ctx, x: number, y: number, w: number, h: number, base: string, seed: number, flutes: boolean): void {
    const random = seeded(seed);
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();
    ctx.fillStyle = base;
    ctx.fillRect(x, y, w, h);
    if (flutes) {
        const pitch = Math.max(4, w / 90);
        for (let fx = x; fx < x + w; fx += pitch) {
            const shade = ctx.createLinearGradient(fx, 0, fx + pitch, 0);
            shade.addColorStop(0, "rgba(0,0,0,0.05)");
            shade.addColorStop(0.5, "rgba(255,255,255,0.035)");
            shade.addColorStop(1, "rgba(0,0,0,0.05)");
            ctx.fillStyle = shade;
            ctx.fillRect(fx, y, pitch, h);
        }
    }
    for (let i = 0; i < 26; i++) {
        const bx = x + random() * w;
        const by = y + random() * h;
        const r = (0.05 + random() * 0.2) * Math.min(w, h);
        const blotch = ctx.createRadialGradient(bx, by, 0, bx, by, r);
        const dark = random() > 0.4;
        blotch.addColorStop(0, dark ? `rgba(60,35,15,${0.04 + random() * 0.06})` : `rgba(255,235,200,${0.03 + random() * 0.05})`);
        blotch.addColorStop(1, "rgba(0,0,0,0)");
        ctx.fillStyle = blotch;
        ctx.fillRect(bx - r, by - r, r * 2, r * 2);
    }
    ctx.lineWidth = 1;
    for (let i = 0; i < w * h * 0.0012; i++) {
        const fx = x + random() * w;
        const fy = y + random() * h;
        const length = 3 + random() * 9;
        const angle = (random() - 0.5) * 0.6;
        ctx.strokeStyle = random() > 0.5 ? "rgba(70,40,15,0.18)" : "rgba(255,240,210,0.16)";
        ctx.beginPath();
        ctx.moveTo(fx, fy);
        ctx.lineTo(fx + Math.cos(angle) * length, fy + Math.sin(angle) * length);
        ctx.stroke();
    }
    grain(ctx, x, y, w, h, seed + 1, 0.004, 0.16);
    // Handled edges go dark
    const edge = Math.min(w, h) * 0.18;
    const sides: Array<[number, number, number, number]> = [
        [x, y, x, y + edge],
        [x, y + h, x, y + h - edge],
        [x, y, x + edge, y],
        [x + w, y, x + w - edge, y],
    ];
    for (const [x1, y1, x2, y2] of sides) {
        const grime = ctx.createLinearGradient(x1, y1, x2, y2);
        grime.addColorStop(0, "rgba(40,22,8,0.28)");
        grime.addColorStop(1, "rgba(40,22,8,0)");
        ctx.fillStyle = grime;
        ctx.fillRect(x, y, w, h);
    }
    ctx.restore();
}

/** Brown packing tape running down from the top edge, torn at the end */
function packingTape(ctx: Ctx, x: number, y: number, w: number, length: number, seed: number): void {
    const random = seeded(seed);
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + w, y);
    const teeth = 9;
    for (let i = 0; i <= teeth; i++) {
        const tx = x + w - (w * i) / teeth;
        ctx.lineTo(tx, y + length - random() * length * 0.06);
    }
    ctx.closePath();
    ctx.fillStyle = "rgba(196,150,86,0.62)";
    ctx.fill();
    ctx.clip();
    for (let i = 0; i < 5; i++) {
        ctx.fillStyle = `rgba(255,236,200,${0.05 + random() * 0.08})`;
        ctx.fillRect(x + random() * w, y, w * (0.03 + random() * 0.06), length);
    }
    ctx.restore();
}

/** Black marker: a fat stroke under the fill so the letters bleed like felt tip. Shrinks to `maxWidth` */
function marker(ctx: Ctx, text: string, x: number, y: number, size: number, angle: number, color: string, maxWidth = Infinity): number {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    setTracking(ctx, size * 0.04);
    setFont(ctx, size, displayFamily());
    const natural = ctx.measureText(text).width;
    if (natural > maxWidth) {
        size *= maxWidth / natural;
        setTracking(ctx, size * 0.04);
        setFont(ctx, size, displayFamily());
    }
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.strokeStyle = color;
    ctx.lineWidth = size * 0.07;
    ctx.globalAlpha = 0.92;
    ctx.strokeText(text, 0, 0);
    ctx.fillStyle = color;
    ctx.fillText(text, 0, 0);
    ctx.globalAlpha = 0.35;
    ctx.fillText(text, size * 0.015, size * 0.01);
    const width = ctx.measureText(text).width;
    ctx.restore();
    return width;
}

/**
 * The crate's cardboard sheet: a front panel with tape and a hand-marked "LOAF — PACKS", a
 * plain outer panel, the lighter inside, and the fluted cut edge. Regions are [u, v, w, h].
 */
export function drawCrateCardboard(width = 1024): CardboardPrint {
    const W = Math.round(width);
    const H = Math.round(W / 2);
    const [canvas, ctx] = makeCanvas(W, H);
    const px = (region: AtlasRect) => ({
        x: region[0] * W,
        y: (1 - region[1] - region[3]) * H,
        w: region[2] * W,
        h: region[3] * H,
    });
    const front = px(CARDBOARD_REGIONS.front);
    const plain = px(CARDBOARD_REGIONS.plain);
    const inside = px(CARDBOARD_REGIONS.inside);
    const edge = px(CARDBOARD_REGIONS.edge);

    kraft(ctx, front.x, front.y, front.w, front.h, "#b98a5c", 101, true);
    kraft(ctx, plain.x, plain.y, plain.w, plain.h, "#b5865a", 202, true);
    kraft(ctx, inside.x, inside.y, inside.w, inside.h, "#c9a274", 303, false);

    // Cut edge: liner, fluting, liner
    ctx.fillStyle = "#c19468";
    ctx.fillRect(edge.x, edge.y, edge.w, edge.h);
    ctx.fillStyle = "#7d5a38";
    ctx.fillRect(edge.x, edge.y + edge.h * 0.22, edge.w, edge.h * 0.56);
    ctx.fillStyle = "#c9a073";
    const wave = Math.max(6, edge.w / 64);
    ctx.beginPath();
    ctx.moveTo(edge.x, edge.y + edge.h * 0.78);
    for (let wx = 0; wx <= edge.w; wx += 2) {
        const phase = (wx / wave) * Math.PI * 2;
        ctx.lineTo(edge.x + wx, edge.y + edge.h * (0.5 + Math.sin(phase) * 0.27));
    }
    ctx.lineTo(edge.x + edge.w, edge.y + edge.h * 0.78);
    ctx.closePath();
    ctx.fill();

    // Front: the tape where the top flaps used to be sealed, then the marker
    packingTape(ctx, front.x + front.w * 0.43, front.y, front.w * 0.14, front.h * 0.42, 404);
    const crossed = marker(ctx, "KITCHEN", front.x + front.w * 0.2, front.y + front.h * 0.2, front.h * 0.13, -0.08, "rgba(20,20,20,0.75)", front.w * 0.3);
    ctx.save();
    ctx.strokeStyle = "rgba(20,20,20,0.85)";
    ctx.lineWidth = front.h * 0.016;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(front.x + front.w * 0.2 - crossed * 0.55, front.y + front.h * 0.22);
    ctx.lineTo(front.x + front.w * 0.2 + crossed * 0.55, front.y + front.h * 0.16);
    ctx.moveTo(front.x + front.w * 0.2 - crossed * 0.5, front.y + front.h * 0.18);
    ctx.lineTo(front.x + front.w * 0.2 + crossed * 0.52, front.y + front.h * 0.24);
    ctx.stroke();
    ctx.restore();
    marker(ctx, "LOAF — PACKS", front.x + front.w * 0.5, front.y + front.h * 0.57, front.h * 0.32, -0.035, "#121212", front.w * 0.84);
    marker(ctx, "CDs · TAPES · BOOKS", front.x + front.w * 0.56, front.y + front.h * 0.83, front.h * 0.11, 0.02, "#a3231b", front.w * 0.6);

    // Plain: a strip of tape and the usual printed arrows
    packingTape(ctx, plain.x + plain.w * 0.46, plain.y, plain.w * 0.1, plain.h * 0.3, 505);
    ctx.save();
    ctx.fillStyle = "rgba(30,45,35,0.42)";
    const arrow = (ax: number) => {
        const ay = plain.y + plain.h * 0.55;
        const s = plain.h * 0.12;
        ctx.beginPath();
        ctx.moveTo(ax, ay - s);
        ctx.lineTo(ax + s * 0.6, ay - s * 0.3);
        ctx.lineTo(ax + s * 0.22, ay - s * 0.3);
        ctx.lineTo(ax + s * 0.22, ay + s * 0.6);
        ctx.lineTo(ax - s * 0.22, ay + s * 0.6);
        ctx.lineTo(ax - s * 0.22, ay - s * 0.3);
        ctx.lineTo(ax - s * 0.6, ay - s * 0.3);
        ctx.closePath();
        ctx.fill();
    };
    arrow(plain.x + plain.w * 0.14);
    arrow(plain.x + plain.w * 0.22);
    setFont(ctx, plain.h * 0.07, displayFamily());
    setTracking(ctx, plain.h * 0.01);
    ctx.textBaseline = "middle";
    ctx.fillText("THIS SIDE UP", plain.x + plain.w * 0.3, plain.y + plain.h * 0.55);
    ctx.restore();

    return { texture: toTexture(canvas), regions: CARDBOARD_REGIONS };
}

export interface DividerPrint {
    texture: CanvasTexture;
    /** One per section, in the order given: the card seen from the front */
    rects: AtlasRect[];
    /** The same cards seen from behind: tab on the mirrored side, label still reading right */
    backRects: AtlasRect[];
}

/**
 * The crate's divider cards: chipboard with a tab along the top, staggered left / middle /
 * right like a record shop's, the section's name printed on both sides of the tab. Each card
 * gets two rows, its front and its back. Transparent outside the card, so the material needs
 * alphaTest.
 */
export function drawDividerCards(sections: ReadonlyArray<{ label: string; accent: string }>, cellWidth = 256, aspect = 1.125): DividerPrint {
    const cw = Math.round(cellWidth);
    const ch = Math.round(cellWidth * aspect);
    const rows = Math.max(1, sections.length * 2);
    const [canvas, ctx] = makeCanvas(cw, ch * rows);
    const display = displayFamily();
    const rectAt = (row: number): AtlasRect => [0, 1 - ((row + 1) * ch) / (ch * rows), 1, ch / (ch * rows)];
    const rects: AtlasRect[] = [];
    const backRects: AtlasRect[] = [];

    const card = (row: number, index: number, label: string, accent: string, mirrored: boolean) => {
        const y = row * ch;
        const tabH = ch * 0.15;
        const tabW = cw * 0.5;
        const frontX = cw * [0.03, 0.25, 0.47][index % 3];
        const tabX = mirrored ? cw - frontX - tabW : frontX;
        const r = tabH * 0.35;
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(1, y + tabH);
        ctx.lineTo(tabX, y + tabH);
        ctx.lineTo(tabX, y + r);
        ctx.quadraticCurveTo(tabX, y + 1, tabX + r, y + 1);
        ctx.lineTo(tabX + tabW - r, y + 1);
        ctx.quadraticCurveTo(tabX + tabW, y + 1, tabX + tabW, y + r);
        ctx.lineTo(tabX + tabW, y + tabH);
        ctx.lineTo(cw - 1, y + tabH);
        ctx.lineTo(cw - 1, y + ch - 1);
        ctx.lineTo(1, y + ch - 1);
        ctx.closePath();
        ctx.fillStyle = mirrored ? "#cfc8b7" : "#d8d1c1";
        ctx.fill();
        ctx.clip();
        grain(ctx, 0, y, cw, ch, 900 + row, 0.01, 0.2);
        ctx.fillStyle = accent;
        ctx.fillRect(tabX, y + tabH * 0.82, tabW, tabH * 0.18);
        ctx.fillStyle = "rgba(0,0,0,0.06)";
        ctx.fillRect(0, y + ch * 0.55, cw, ch * 0.45);
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillStyle = "#141414";
        setTracking(ctx, cw * 0.004);
        ctx.fillText(fitLine(ctx, label, tabW * 0.9, tabH * 0.6, display, 400, 0.5), tabX + tabW / 2, y + tabH * 0.47);
        ctx.restore();
    };

    sections.forEach((section, index) => {
        card(index * 2, index, section.label, section.accent, false);
        card(index * 2 + 1, index, section.label, section.accent, true);
        rects.push(rectAt(index * 2));
        backRects.push(rectAt(index * 2 + 1));
    });
    return { texture: toTexture(canvas), rects, backRects };
}
