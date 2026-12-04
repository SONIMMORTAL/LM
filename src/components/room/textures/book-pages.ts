"use client";
"use no memo";

import { CanvasTexture, SRGBColorSpace } from "three";
import { marker } from "@/components/gallery/materials";
import type { GalleryPrint } from "@/components/gallery/prints";
import { isLandscape, spreadPages, type BlackBook, type BookPage } from "@/lib/room/blackbook";
import { loadImage } from "./cover-atlas";
import { bodyFamily, whenInsertFontsReady } from "./insert-canvas";
import { optimizedUrl, type OptimizedWidth } from "./optimized-url";
import { seededRandom } from "./procedural";

/**
 * The black book's pages, drawn on canvases: one canvas per spread, the left page on its left
 * half and the right page on its right half (the spine down the middle), and under them a
 * strip of page edges that the paper stacks' sides read. Prints are the gallery's own files
 * through /_next/image, taped in with a photo border, the caption in marker underneath; a
 * landscape print runs across the gutter. Nothing here is invented: the words on the pages are
 * the prints' captions and the book's title page.
 *
 * Also the paper itself (cream stock with fibres) that the magazine's pages share in white.
 */

export type Ctx = CanvasRenderingContext2D;

export interface PageFormat {
    /** One page, px */
    pageW: number;
    pageH: number;
    /** The page-edge strip under the pages, px */
    edge: number;
    /** The whole canvas: two pages wide, the pages plus the strip high */
    width: number;
    height: number;
    /** v where the pages start (the strip lies below it) */
    vFrom: number;
}

/** A spread canvas for pages `pageW` px wide whose width / height is `aspect` */
export function pageFormat(pageW: number, aspect: number): PageFormat {
    const pageH = Math.round(pageW / aspect);
    const edge = Math.max(8, Math.round(pageW / 32));
    return { pageW, pageH, edge, width: pageW * 2, height: pageH + edge, vFrom: edge / (pageH + edge) };
}

export function makeCanvas(width: number, height: number): [HTMLCanvasElement, Ctx] {
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width));
    canvas.height = Math.max(1, Math.round(height));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("2D canvas unavailable");
    return [canvas, ctx];
}

export function canvasTexture(canvas: HTMLCanvasElement, anisotropy = 1): CanvasTexture {
    const texture = new CanvasTexture(canvas);
    texture.colorSpace = SRGBColorSpace;
    texture.anisotropy = anisotropy;
    return texture;
}

// ── Paper ──────────────────────────────────────────────────────────────────────

export interface PaperTone {
    /** Base colour, 0…255 */
    rgb: [number, number, number];
    /** Per-pixel grain amplitude, 0…255 */
    grain: number;
    /** Long fibres drawn over the grain */
    fibres: number;
    seed: number;
}

/** The sketchbook's heavy cream cartridge paper */
export const CREAM: PaperTone = { rgb: [236, 228, 207], grain: 7, fibres: 260, seed: 11 };
/** The magazine's coated white stock */
export const COATED: PaperTone = { rgb: [246, 244, 239], grain: 3, fibres: 0, seed: 29 };

const paperCache = new Map<string, HTMLCanvasElement>();

/** One page of blank paper, cached by size and tone (drawn once, copied onto every page) */
export function paperSheet(width: number, height: number, tone: PaperTone): HTMLCanvasElement {
    const key = `${width}x${height}:${tone.rgb.join(",")}:${tone.seed}`;
    const hit = paperCache.get(key);
    if (hit) return hit;
    const [canvas, ctx] = makeCanvas(width, height);
    const image = ctx.createImageData(canvas.width, canvas.height);
    const data = image.data;
    const random = seededRandom(tone.seed);
    const [r, g, b] = tone.rgb;
    // Grain, plus a slow blotchy variation in the size of a thumbprint
    const blotch = new Float32Array(17 * 17);
    for (let i = 0; i < blotch.length; i++) blotch[i] = random() - 0.5;
    for (let y = 0; y < canvas.height; y++) {
        const by = (y / canvas.height) * 16;
        const y0 = Math.floor(by);
        const ty = by - y0;
        for (let x = 0; x < canvas.width; x++) {
            const bx = (x / canvas.width) * 16;
            const x0 = Math.floor(bx);
            const tx = bx - x0;
            const a = blotch[y0 * 17 + x0];
            const bb = blotch[y0 * 17 + x0 + 1];
            const c = blotch[(y0 + 1) * 17 + x0];
            const d = blotch[(y0 + 1) * 17 + x0 + 1];
            const slow = (a + (bb - a) * tx + (c - a) * ty + (a - bb - c + d) * tx * ty) * 5;
            const n = (random() - 0.5) * tone.grain + slow;
            const i = (y * canvas.width + x) * 4;
            data[i] = r + n;
            data[i + 1] = g + n;
            data[i + 2] = b + n * 1.1;
            data[i + 3] = 255;
        }
    }
    ctx.putImageData(image, 0, 0);
    // Fibres: short faint curved hairs, a few darker
    ctx.lineCap = "round";
    for (let i = 0; i < tone.fibres; i++) {
        const x = random() * canvas.width;
        const y = random() * canvas.height;
        const length = (0.004 + random() * 0.012) * canvas.width;
        const angle = random() * Math.PI * 2;
        const bend = (random() - 0.5) * length;
        const dark = random() < 0.25;
        ctx.strokeStyle = dark ? `rgba(120,100,70,${0.08 + random() * 0.1})` : `rgba(255,252,240,${0.18 + random() * 0.2})`;
        ctx.lineWidth = Math.max(0.6, canvas.width / 1400);
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.quadraticCurveTo(
            x + Math.cos(angle) * length * 0.5 - Math.sin(angle) * bend,
            y + Math.sin(angle) * length * 0.5 + Math.cos(angle) * bend,
            x + Math.cos(angle) * length,
            y + Math.sin(angle) * length
        );
        ctx.stroke();
    }
    paperCache.set(key, canvas);
    return canvas;
}

/** Forget the cached paper (the room unmounting) */
export function clearPaperCache(): void {
    paperCache.clear();
}

/** The strip of page edges below the pages: fine horizontal lines, a sheet each */
export function drawEdgeStrip(ctx: Ctx, fmt: PageFormat, tone: PaperTone, sheets = 12): void {
    const y0 = fmt.pageH;
    const [r, g, b] = tone.rgb;
    ctx.fillStyle = `rgb(${r - 6},${g - 7},${b - 9})`;
    ctx.fillRect(0, y0, fmt.width, fmt.edge);
    const random = seededRandom(tone.seed + 3);
    for (let i = 0; i < sheets; i++) {
        const y = y0 + ((i + 0.5) / sheets) * fmt.edge;
        ctx.fillStyle = `rgba(70,55,35,${0.18 + random() * 0.22})`;
        ctx.fillRect(0, y, fmt.width, Math.max(0.7, fmt.edge / sheets / 3));
        ctx.fillStyle = `rgba(255,253,245,${0.25 + random() * 0.25})`;
        ctx.fillRect(0, y - fmt.edge / sheets / 2.5, fmt.width, Math.max(0.6, fmt.edge / sheets / 4));
    }
}

/** The page curving down into the gutter, and a touch of shade at the outer edge */
export function drawGutter(ctx: Ctx, fmt: PageFormat, strength = 1): void {
    const { pageW, pageH } = fmt;
    for (const side of [-1, 1]) {
        const spine = pageW;
        const far = spine + side * pageW * 0.1;
        const gradient = ctx.createLinearGradient(spine, 0, far, 0);
        gradient.addColorStop(0, `rgba(48,34,18,${0.34 * strength})`);
        gradient.addColorStop(0.35, `rgba(48,34,18,${0.12 * strength})`);
        gradient.addColorStop(1, "rgba(48,34,18,0)");
        ctx.fillStyle = gradient;
        ctx.fillRect(Math.min(spine, far), 0, Math.abs(far - spine), pageH);
        const outer = side < 0 ? 0 : pageW * 2;
        const inner = outer - side * pageW * 0.035;
        const edge = ctx.createLinearGradient(outer, 0, inner, 0);
        edge.addColorStop(0, `rgba(60,45,25,${0.12 * strength})`);
        edge.addColorStop(1, "rgba(60,45,25,0)");
        ctx.fillStyle = edge;
        ctx.fillRect(Math.min(outer, inner), 0, Math.abs(inner - outer), pageH);
    }
}

// ── Fonts ──────────────────────────────────────────────────────────────────────

const MARKER_FALLBACK = `"Permanent Marker", "Marker Felt", "Comic Sans MS", cursive`;

/** next/font's Permanent Marker (the gallery's marker hand) */
export function markerFamily(): string {
    const family = marker.style?.fontFamily;
    return family ? `${family}, ${MARKER_FALLBACK}` : MARKER_FALLBACK;
}

let bookFonts: Promise<void> | null = null;

/** The marker and the body face, or 1.5 s, whichever comes first */
export function whenBookFontsReady(): Promise<void> {
    if (typeof document === "undefined" || !document.fonts) return Promise.resolve();
    bookFonts ??= Promise.all([
        whenInsertFontsReady(),
        Promise.race([
            document.fonts.load(`48px ${markerFamily()}`).then(
                () => undefined,
                () => undefined
            ),
            new Promise<void>((resolve) => setTimeout(resolve, 1500)),
        ]),
    ]).then(() => undefined);
    return bookFonts;
}

function fitFontSize(ctx: Ctx, text: string, family: string, size: number, maxWidth: number, weight = 400): number {
    let s = size;
    for (let i = 0; i < 12; i++) {
        ctx.font = `${weight} ${s}px ${family}`;
        if (ctx.measureText(text).width <= maxWidth) break;
        s *= 0.9;
    }
    return s;
}

// ── Prints ─────────────────────────────────────────────────────────────────────

export interface BookImages {
    get(id: string): HTMLImageElement | undefined;
}

/** The prints a spread shows, through the optimizer: a page-sized print at 640, a spread at `spreadWidth` */
export async function loadSpreadImages(book: BlackBook, spread: number, spreadWidth: OptimizedWidth): Promise<Map<string, HTMLImageElement>> {
    const { left, right } = spreadPages(book, spread);
    const prints = new Map<string, GalleryPrint>();
    for (const page of [left, right]) if (page?.print) prints.set(page.print.id, page.print);
    const images = new Map<string, HTMLImageElement>();
    await Promise.all(
        [...prints.values()].map(async (print) => {
            const width: OptimizedWidth = isLandscape(print) ? spreadWidth : 640;
            try {
                images.set(print.id, await loadImage(optimizedUrl(print.src, width, 80)));
            } catch {
                /* drawn as an empty mount */
            }
        })
    );
    return images;
}

function hashString(text: string): number {
    let h = 2166136261;
    for (let i = 0; i < text.length; i++) {
        h ^= text.charCodeAt(i);
        h = Math.imul(h, 16777619);
    }
    return h >>> 0;
}

/** A length of masking tape centred at (x, y), `angle` radians */
function tape(ctx: Ctx, x: number, y: number, length: number, width: number, angle: number, random: () => number): void {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    ctx.beginPath();
    const steps = 6;
    // Torn ends: a jagged run of points across each end
    ctx.moveTo(-length / 2, -width / 2);
    ctx.lineTo(length / 2, -width / 2);
    for (let i = 1; i <= steps; i++) ctx.lineTo(length / 2 + (random() - 0.5) * width * 0.25, -width / 2 + (width * i) / steps);
    ctx.lineTo(-length / 2, width / 2);
    for (let i = steps - 1; i >= 0; i--) ctx.lineTo(-length / 2 + (random() - 0.5) * width * 0.25, -width / 2 + (width * i) / steps);
    ctx.closePath();
    ctx.shadowColor = "rgba(0,0,0,0.22)";
    ctx.shadowBlur = width * 0.12;
    ctx.shadowOffsetY = width * 0.04;
    ctx.fillStyle = "rgba(217,206,176,0.86)";
    ctx.fill();
    ctx.shadowColor = "transparent";
    // Crepe texture along the tape
    ctx.globalAlpha = 0.12;
    ctx.strokeStyle = "#8f8160";
    ctx.lineWidth = Math.max(0.5, width / 40);
    for (let i = 0; i < 10; i++) {
        const lx = -length / 2 + (length * (i + random())) / 10;
        ctx.beginPath();
        ctx.moveTo(lx, -width / 2);
        ctx.lineTo(lx + width * 0.15, width / 2);
        ctx.stroke();
    }
    ctx.restore();
}

/**
 * A photo print mounted on the page: white border, a soft shadow, a slight tilt, two strips
 * of tape. Fitted inside the box (x, y, w, h). Returns the print's bottom edge.
 */
function mountPrint(ctx: Ctx, print: GalleryPrint, image: HTMLImageElement | undefined, box: { x: number; y: number; w: number; h: number }, unit: number): number {
    const random = seededRandom(hashString(print.id));
    const aspect = print.width / print.height;
    const border = unit * 0.016;
    let w = box.w;
    let h = w / aspect;
    if (h > box.h) {
        h = box.h;
        w = h * aspect;
    }
    const cx = box.x + box.w / 2;
    const cy = box.y + h / 2 + (box.h - h) * 0.3;
    const tilt = (random() - 0.5) * 0.035;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(tilt);
    ctx.shadowColor = "rgba(30,20,10,0.38)";
    ctx.shadowBlur = unit * 0.018;
    ctx.shadowOffsetX = unit * 0.004;
    ctx.shadowOffsetY = unit * 0.007;
    ctx.fillStyle = "#f7f5ef";
    ctx.fillRect(-w / 2 - border, -h / 2 - border, w + border * 2, h + border * 2);
    ctx.shadowColor = "transparent";
    if (image) ctx.drawImage(image, -w / 2, -h / 2, w, h);
    else {
        ctx.fillStyle = "#3b3833";
        ctx.fillRect(-w / 2, -h / 2, w, h);
    }
    // A faint sheen on the photo paper
    const sheen = ctx.createLinearGradient(-w / 2, -h / 2, w / 2, h / 2);
    sheen.addColorStop(0, "rgba(255,255,255,0.06)");
    sheen.addColorStop(0.5, "rgba(255,255,255,0)");
    sheen.addColorStop(1, "rgba(0,0,0,0.05)");
    ctx.fillStyle = sheen;
    ctx.fillRect(-w / 2, -h / 2, w, h);
    ctx.restore();
    // Tape across two corners
    const tapeL = unit * 0.15;
    const tapeW = unit * 0.042;
    const corners: Array<[number, number, number]> =
        random() < 0.5
            ? [
                  [-1, -1, -0.7],
                  [1, 1, -0.7],
              ]
            : [
                  [1, -1, 0.7],
                  [-1, 1, 0.7],
              ];
    for (const [sx, sy, angle] of corners) {
        const px = cx + sx * (w / 2) * Math.cos(tilt) - sy * (h / 2) * Math.sin(tilt);
        const py = cy + sx * (w / 2) * Math.sin(tilt) + sy * (h / 2) * Math.cos(tilt);
        tape(ctx, px, py, tapeL, tapeW, angle + (random() - 0.5) * 0.3, random);
    }
    return cy + h / 2 + border;
}

/** The caption, in marker, under a print */
function caption(ctx: Ctx, text: string, cx: number, y: number, maxWidth: number, unit: number, seed: string): void {
    const random = seededRandom(hashString(`${seed}:caption`));
    const family = markerFamily();
    const size = fitFontSize(ctx, text, family, unit * 0.056, maxWidth);
    ctx.save();
    ctx.translate(cx, y + size);
    ctx.rotate((random() - 0.5) * 0.04);
    ctx.font = `400 ${size}px ${family}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";
    ctx.fillStyle = "rgba(24,22,22,0.9)";
    ctx.fillText(text, 0, 0);
    ctx.restore();
}

/** The book's title page: in marker, like the inside of any blackbook */
function titlePage(ctx: Ctx, x: number, fmt: PageFormat): void {
    const { pageW, pageH } = fmt;
    const family = markerFamily();
    const cx = x + pageW * 0.53;
    ctx.save();
    ctx.translate(cx, pageH * 0.38);
    ctx.rotate(-0.06);
    ctx.textAlign = "center";
    ctx.fillStyle = "rgba(18,18,20,0.92)";
    ctx.font = `400 ${pageW * 0.26}px ${family}`;
    ctx.fillText("LOAF", 0, 0);
    ctx.fillStyle = "rgba(168,35,28,0.9)";
    ctx.font = `400 ${pageW * 0.085}px ${family}`;
    ctx.fillText("BLACK BOOK", pageW * 0.02, pageW * 0.13);
    // An underline swash
    ctx.strokeStyle = "rgba(18,18,20,0.85)";
    ctx.lineWidth = pageW * 0.008;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(-pageW * 0.3, pageW * 0.18);
    ctx.quadraticCurveTo(0, pageW * 0.205, pageW * 0.31, pageW * 0.165);
    ctx.stroke();
    ctx.restore();
    ctx.save();
    ctx.textAlign = "center";
    ctx.fillStyle = "rgba(40,38,36,0.75)";
    ctx.font = `italic 400 ${pageW * 0.034}px ${bodyFamily()}`;
    ctx.fillText("Loaf Records · Brooklyn, NY", cx, pageH * 0.62);
    ctx.restore();
}

/** An endpaper as it shows on a spread (the inside of a board): darker stock, the cover turned in round its edges */
function endpaper(ctx: Ctx, x: number, fmt: PageFormat, left: boolean): void {
    const { pageW, pageH } = fmt;
    ctx.fillStyle = "rgba(120,100,70,0.12)";
    ctx.fillRect(x, 0, pageW, pageH);
    ctx.fillStyle = "#17171a";
    const turn = pageW * 0.022;
    ctx.fillRect(x, 0, pageW, turn);
    ctx.fillRect(x, pageH - turn, pageW, turn);
    ctx.fillRect(left ? x : x + pageW - turn, 0, turn, pageH);
}

/** Draws one spread of the book onto a new canvas */
export function drawBookSpread(book: BlackBook, spread: number, fmt: PageFormat, images: BookImages): HTMLCanvasElement {
    const [canvas, ctx] = makeCanvas(fmt.width, fmt.height);
    const { pageW, pageH } = fmt;
    const paper = paperSheet(pageW, pageH, CREAM);
    ctx.drawImage(paper, 0, 0);
    // The right page is the same sheet turned over, so it doesn't repeat the left one's grain
    ctx.save();
    ctx.translate(pageW * 2, pageH);
    ctx.rotate(Math.PI);
    ctx.drawImage(paper, 0, 0);
    ctx.restore();

    const { left, right } = spreadPages(book, spread);
    const drawn = new Set<string>();
    const pageAt = (page: BookPage | null, x: number, isLeft: boolean) => {
        if (!page) return;
        switch (page.kind) {
            case "title":
                titlePage(ctx, x, fmt);
                return;
            case "endpaper":
                endpaper(ctx, x, fmt, isLeft);
                return;
            case "print": {
                const print = page.print as GalleryPrint;
                const gutter = pageW * 0.11;
                const outer = pageW * 0.08;
                const box = { x: isLeft ? x + outer : x + gutter, y: pageH * 0.085, w: pageW - gutter - outer, h: pageH * 0.7 };
                const bottom = mountPrint(ctx, print, images.get(print.id), box, pageW);
                caption(ctx, print.caption, box.x + box.w / 2, bottom + pageH * 0.03, box.w, pageW, print.id);
                return;
            }
            case "spread-left":
            case "spread-right": {
                const print = page.print as GalleryPrint;
                if (drawn.has(print.id)) return;
                drawn.add(print.id);
                const box = { x: pageW * 0.08, y: pageH * 0.1, w: pageW * 1.84, h: pageH * 0.66 };
                const bottom = mountPrint(ctx, print, images.get(print.id), box, pageW);
                caption(ctx, print.caption, pageW * 1.5, bottom + pageH * 0.03, pageW * 0.8, pageW, print.id);
                return;
            }
            default:
                return;
        }
    };
    pageAt(left, 0, true);
    pageAt(right, pageW, false);
    drawGutter(ctx, fmt);
    drawEdgeStrip(ctx, fmt, CREAM);
    return canvas;
}

/** A blank spread (paper only): what shows while a spread's prints are still on their way */
export function drawBlankSpread(fmt: PageFormat, tone: PaperTone): HTMLCanvasElement {
    const [canvas, ctx] = makeCanvas(fmt.width, fmt.height);
    const paper = paperSheet(fmt.pageW, fmt.pageH, tone);
    ctx.drawImage(paper, 0, 0);
    ctx.drawImage(paper, fmt.pageW, 0);
    drawGutter(ctx, fmt, tone === CREAM ? 1 : 0.7);
    drawEdgeStrip(ctx, fmt, tone);
    return canvas;
}
