"use client";
"use no memo";

import { CanvasTexture, NoColorSpace, SRGBColorSpace, type Texture } from "three";
import { makeCanvas, type Ctx } from "./book-pages";
import { bodyFamily, displayFamily } from "./insert-canvas";
import { seededRandom } from "./procedural";

/**
 * The spray cans' printed tinplate, one atlas cell per colourway, unwrapped the way the can is
 * turned (u round the can from the side seam, v up the profile by arc length: the bottom dome,
 * the body, the shoulder, the curl and valve cup). Each cell has:
 *  - the body lithographed in the paint colour with an invented Loaf label: a big LOAF
 *    wordmark, the colour's name, 400 ml, a swatch dot; round the back, the usual small print
 *    and two hazard diamonds (generic pictograms, no other maker's marks or trade dress);
 *  - bare tinplate at the bottom, the curl and the valve cup, a welded side seam;
 *  - paint run down from the valve over the shoulder, scuffs and a worn ring at the base.
 * A second texture, same layout, carries clearcoat (R), roughness (G) and metalness (B) for
 * the physical material on Mid and High.
 */

export interface CanColour {
    name: string;
    hex: string;
    /** Label type on this colour: light or dark */
    ink: "light" | "dark";
}

/** The colourways (the site's palette, invented colour names) */
export const CAN_COLOURS: ReadonlyArray<CanColour> = [
    { name: "Brooklyn Red", hex: "#b3241d", ink: "light" },
    { name: "Dungeon Black", hex: "#17171a", ink: "light" },
    { name: "Bone", hex: "#e7e2d3", ink: "dark" },
    { name: "Camo Green", hex: "#3d5a36", ink: "light" },
    { name: "Subway Blue", hex: "#1d4e9a", ink: "light" },
    { name: "Gold Tooth", hex: "#d9a321", ink: "dark" },
    { name: "Bushwick Cyan", hex: "#0a8fb0", ink: "light" },
    { name: "Grape Soda", hex: "#6c3496", ink: "light" },
];

export const ATLAS_COLS = 4;
export const ATLAS_ROWS = 2;

/** Where the profile's parts fall along v (arc length, 0 the middle of the base … 1 the stem) */
export interface CanBands {
    /** The base dome and chime end, the body starts */
    body0: number;
    /** The body's top, the shoulder starts */
    body1: number;
    /** The shoulder ends at the curl */
    shoulder1: number;
}

type Orm = [number, number, number];

const METAL: Orm = [0, 0.3, 1];
const PRINT: Orm = [0.9, 0.42, 0.22];
const GLOSS_PAINT: Orm = [1, 0.14, 0];
const WORN: Orm = [0, 0.45, 1];
/** The base's bead and dome: duller tinplate, no lacquer */
const BASE_METAL: Orm = [0, 0.48, 0.9];

function ormStyle(orm: Orm, alpha = 1): string {
    return `rgba(${Math.round(orm[0] * 255)},${Math.round(orm[1] * 255)},${Math.round(orm[2] * 255)},${alpha})`;
}

function shade(hex: string, amount: number): string {
    const n = parseInt(hex.slice(1), 16);
    const r = Math.max(0, Math.min(255, ((n >> 16) & 255) * (1 + amount)));
    const g = Math.max(0, Math.min(255, ((n >> 8) & 255) * (1 + amount)));
    const b = Math.max(0, Math.min(255, (n & 255) * (1 + amount)));
    return `rgb(${Math.round(r)},${Math.round(g)},${Math.round(b)})`;
}

/** A painter that draws the same shape into the colour map and the ORM map */
class Pair {
    constructor(
        readonly c: Ctx,
        readonly o: Ctx
    ) {}

    rect(x: number, y: number, w: number, h: number, color: string, orm: Orm): void {
        this.c.fillStyle = color;
        this.c.fillRect(x, y, w, h);
        this.o.fillStyle = ormStyle(orm);
        this.o.fillRect(x, y, w, h);
    }

    path(build: (ctx: Ctx) => void, color: string, orm: Orm, alpha = 1): void {
        for (const [ctx, style] of [
            [this.c, color],
            [this.o, ormStyle(orm, alpha)],
        ] as const) {
            ctx.beginPath();
            build(ctx);
            ctx.fillStyle = style;
            ctx.fill();
        }
    }
}

function hazardDiamond(ctx: Ctx, cx: number, cy: number, size: number, symbol: "flame" | "mark"): void {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(Math.PI / 4);
    ctx.fillStyle = "#fff";
    ctx.fillRect(-size / 2, -size / 2, size, size);
    ctx.strokeStyle = "#c4161c";
    ctx.lineWidth = size * 0.1;
    ctx.strokeRect(-size / 2 + size * 0.05, -size / 2 + size * 0.05, size * 0.9, size * 0.9);
    ctx.restore();
    ctx.fillStyle = "#111";
    if (symbol === "flame") {
        const s = size * 0.32;
        ctx.beginPath();
        ctx.moveTo(cx, cy - s);
        ctx.quadraticCurveTo(cx + s * 0.9, cy, cx + s * 0.35, cy + s * 0.75);
        ctx.lineTo(cx - s * 0.35, cy + s * 0.75);
        ctx.quadraticCurveTo(cx - s * 0.9, cy - s * 0.1, cx, cy - s);
        ctx.fill();
        ctx.fillRect(cx - s * 0.6, cy + s * 0.8, s * 1.2, s * 0.14);
    } else {
        ctx.fillRect(cx - size * 0.045, cy - size * 0.28, size * 0.09, size * 0.36);
        ctx.fillRect(cx - size * 0.045, cy + size * 0.14, size * 0.09, size * 0.09);
    }
}

/** One can's unwrap into a cell `C` px square at (x0, y0) */
function drawCell(pair: Pair, x0: number, y0: number, C: number, colour: CanColour, bands: CanBands, seed: number): void {
    const { c, o } = pair;
    const random = seededRandom(seed);
    const yOf = (v: number) => y0 + (1 - v) * C;
    const bodyTop = yOf(bands.body1);
    const bodyBottom = yOf(bands.body0);
    const bodyH = bodyBottom - bodyTop;
    const light = colour.ink === "light";

    c.save();
    o.save();
    for (const ctx of [c, o]) {
        ctx.beginPath();
        ctx.rect(x0, y0, C, C);
        ctx.clip();
    }

    // Bare tinplate everywhere, brushed
    pair.rect(x0, y0, C, C, "#aeb2b6", METAL);
    for (let i = 0; i < C * 0.6; i++) {
        const y = y0 + random() * C;
        c.fillStyle = `rgba(${random() < 0.5 ? "255,255,255" : "40,44,50"},${0.05 + random() * 0.07})`;
        c.fillRect(x0, y, C, Math.max(1, C / 512));
    }

    // Shoulder: painted, darker toward the curl, a little overspray
    const shoulderTop = yOf(bands.shoulder1);
    const shoulder = c.createLinearGradient(0, bodyTop, 0, shoulderTop);
    shoulder.addColorStop(0, shade(colour.hex, -0.05));
    shoulder.addColorStop(1, shade(colour.hex, -0.3));
    c.fillStyle = shoulder;
    c.fillRect(x0, shoulderTop, C, bodyTop - shoulderTop);
    o.fillStyle = ormStyle([0.6, 0.38, 0.3]);
    o.fillRect(x0, shoulderTop, C, bodyTop - shoulderTop);

    // The body in the paint colour
    pair.rect(x0, bodyTop, C, bodyH, colour.hex, PRINT);
    const ink = light ? "#faf9f6" : "#141416";
    const panel = light ? "#141416" : "#faf9f6";

    // A dark band round the top with the swatch dot, a thin rule round the bottom
    pair.rect(x0, bodyTop + bodyH * 0.04, C, bodyH * 0.11, panel, PRINT);
    c.fillStyle = ink;
    c.textBaseline = "middle";
    c.textAlign = "center";
    const band = "LOAF  ·  SPRAY PAINT  ·  400 ML";
    let bandSize = bodyH * 0.055;
    for (let i = 0; i < 10; i++) {
        c.font = `700 ${bandSize}px ${bodyFamily()}`;
        if (c.measureText(band).width <= C * 0.42) break;
        bandSize *= 0.9;
    }
    for (const u of [0.25, 0.75]) c.fillText(band, x0 + C * u, bodyTop + bodyH * 0.095);
    pair.rect(x0, bodyBottom - bodyH * 0.07, C, bodyH * 0.018, panel, PRINT);

    // Front panel: the wordmark, the colour, the volume
    const front = x0 + C * 0.25;
    c.textAlign = "center";
    c.textBaseline = "alphabetic";
    c.fillStyle = ink;
    c.font = `400 ${bodyH * 0.42}px ${displayFamily()}`;
    c.fillText("LOAF", front, bodyTop + bodyH * 0.6);
    c.font = `700 ${bodyH * 0.07}px ${bodyFamily()}`;
    (c as Ctx & { letterSpacing?: string }).letterSpacing = `${bodyH * 0.01}px`;
    c.fillText(colour.name.toUpperCase(), front, bodyTop + bodyH * 0.74);
    c.font = `400 ${bodyH * 0.05}px ${bodyFamily()}`;
    c.fillText("400 ml  e  13.5 FL OZ", front, bodyTop + bodyH * 0.84);
    (c as Ctx & { letterSpacing?: string }).letterSpacing = "0px";
    // Swatch dot with a white ring
    c.fillStyle = "#fff";
    c.beginPath();
    c.arc(x0 + C * 0.43, bodyTop + bodyH * 0.3, bodyH * 0.06, 0, Math.PI * 2);
    c.fill();
    c.fillStyle = colour.hex;
    c.beginPath();
    c.arc(x0 + C * 0.43, bodyTop + bodyH * 0.3, bodyH * 0.045, 0, Math.PI * 2);
    c.fill();

    // Back panel: the small print and the hazard diamonds
    const bx = x0 + C * 0.56;
    const bw = C * 0.36;
    const by = bodyTop + bodyH * 0.2;
    const bh = bodyH * 0.68;
    pair.rect(bx, by, bw, bh, "#f4f2ec", PRINT);
    c.fillStyle = "#2a2a2c";
    c.textAlign = "left";
    c.font = `600 ${bodyH * 0.034}px ${bodyFamily()}`;
    const lines = [
        "DANGER: EXTREMELY FLAMMABLE AEROSOL.",
        "CONTENTS UNDER PRESSURE.",
        "Keep away from heat, sparks and open flame.",
        "Do not pierce or burn, even after use.",
        "Use only in a well-ventilated area.",
        "Keep out of reach of children.",
        "Shake well. Spray 20–30 cm from the surface.",
    ];
    lines.forEach((line, i) => c.fillText(line, bx + bw * 0.05, by + bh * 0.1 + i * bodyH * 0.05, bw * 0.9));
    hazardDiamond(c, bx + bw * 0.22, by + bh * 0.78, bodyH * 0.16, "flame");
    hazardDiamond(c, bx + bw * 0.5, by + bh * 0.78, bodyH * 0.16, "mark");
    // A batch code and a bar block (decorative bars, no number)
    for (let i = 0; i < 26; i++) {
        const w = (random() < 0.4 ? 2 : 1) * Math.max(1, C / 512);
        c.fillStyle = "#111";
        c.fillRect(bx + bw * 0.7 + i * (bw * 0.0105), by + bh * 0.66, w, bh * 0.22);
    }

    // The side seam: a welded line of bare metal at u = 0 (the label's overlap)
    pair.rect(x0, bodyTop, C * 0.006, bodyH, "#c2c5c9", METAL);
    pair.rect(x0 + C * 0.994, bodyTop, C * 0.006, bodyH, "#8d9196", METAL);

    // Bare rings where the body meets the base and the shoulder
    pair.rect(x0, bodyBottom - bodyH * 0.012, C, bodyH * 0.012, "#a9adb2", METAL);
    pair.rect(x0, bodyTop, C, bodyH * 0.01, "#b8bbbf", METAL);

    // Paint run down from the valve: over the curl, the shoulder and into the label
    const drips = 2 + Math.floor(random() * 3);
    for (let d = 0; d < drips; d++) {
        const u = x0 + C * (0.08 + random() * 0.84);
        const width = C * (0.012 + random() * 0.016);
        const length = bodyTop - shoulderTop + bodyH * (0.12 + random() * 0.6);
        const start = yOf(Math.min(0.985, bands.shoulder1 + 0.06));
        pair.path(
            (ctx) => {
                ctx.moveTo(u - width * 0.7, start);
                ctx.bezierCurveTo(u - width * 0.5, start + length * 0.4, u - width * 0.45, start + length * 0.8, u - width * 0.5, start + length);
                ctx.arc(u, start + length, width * 0.62, Math.PI, 0, true);
                ctx.bezierCurveTo(u + width * 0.45, start + length * 0.8, u + width * 0.5, start + length * 0.4, u + width * 0.7, start);
                ctx.closePath();
            },
            shade(colour.hex, light ? 0.12 : -0.18),
            GLOSS_PAINT
        );
        // The highlight down the run's ridge
        c.fillStyle = "rgba(255,255,255,0.18)";
        c.fillRect(u - width * 0.12, start, width * 0.16, length * 0.9);
    }
    // Overspray mist on the curl and the cup
    for (let i = 0; i < C * 1.2; i++) {
        const x = x0 + random() * C;
        const y = y0 + random() * (shoulderTop - y0 + (bodyTop - shoulderTop) * 0.4);
        const r = random() * C * 0.004 + 0.4;
        pair.path((ctx) => ctx.arc(x, y, r, 0, Math.PI * 2), colour.hex, GLOSS_PAINT, 0.9);
    }

    // Scuffs: bare metal showing through the print, more toward the base
    for (let i = 0; i < 40; i++) {
        const low = random() < 0.6;
        const x = x0 + random() * C;
        const y = low ? bodyBottom - bodyH * (0.02 + random() * 0.15) : bodyTop + bodyH * random();
        const length = C * (0.01 + random() * 0.05);
        const angle = (random() - 0.5) * 0.6;
        c.strokeStyle = `rgba(200,204,208,${0.5 + random() * 0.4})`;
        o.strokeStyle = ormStyle(WORN);
        for (const ctx of [c, o]) {
            ctx.lineWidth = Math.max(0.7, C / 600) * (1 + random());
            ctx.beginPath();
            ctx.moveTo(x, y);
            ctx.lineTo(x + Math.cos(angle) * length, y + Math.sin(angle) * length);
            ctx.stroke();
        }
    }
    // A worn ring at the base where it's been dragged about
    const wear = c.createLinearGradient(0, bodyBottom - bodyH * 0.06, 0, bodyBottom);
    wear.addColorStop(0, "rgba(170,174,178,0)");
    wear.addColorStop(1, "rgba(170,174,178,0.55)");
    c.fillStyle = wear;
    c.fillRect(x0, bodyBottom - bodyH * 0.06, C, bodyH * 0.06);
    // The base: the chime bead and the dome are plain tinplate, darker and duller than the
    // body's (handled, dragged about), so the bead reads as metal, not a pale glassy band
    pair.rect(x0, bodyBottom, C, y0 + C - bodyBottom, "#8a8d90", BASE_METAL);
    for (let i = 0; i < C * 0.08; i++) {
        c.fillStyle = `rgba(${random() < 0.5 ? "200,204,208" : "30,32,36"},${0.08 + random() * 0.1})`;
        c.fillRect(x0, bodyBottom + random() * (y0 + C - bodyBottom), C, Math.max(1, C / 512));
    }
    // Grime in the base's chime
    c.fillStyle = "rgba(30,26,20,0.45)";
    c.fillRect(x0, yOf(bands.body0 * 0.75), C, (bands.body0 * 0.25 * C));

    c.restore();
    o.restore();
}

export interface CanAtlas {
    map: Texture;
    orm: Texture;
    dispose(): void;
}

/**
 * Every colourway's cell, `cell` px square (512 on High desktop, 256 elsewhere). The ORM map
 * carries no type, only broad areas of paint, print and bare metal, so it's kept at
 * `ormScale` of the colour map's size (half by default: a quarter of the memory)
 */
export function drawCanAtlas(cell: number, bands: CanBands, anisotropy = 1, ormScale = 0.5): CanAtlas {
    const [mapCanvas, mapCtx] = makeCanvas(cell * ATLAS_COLS, cell * ATLAS_ROWS);
    const [ormCanvas, ormCtx] = makeCanvas(cell * ATLAS_COLS, cell * ATLAS_ROWS);
    const pair = new Pair(mapCtx, ormCtx);
    CAN_COLOURS.forEach((colour, i) => {
        const col = i % ATLAS_COLS;
        const row = Math.floor(i / ATLAS_COLS);
        drawCell(pair, col * cell, row * cell, cell, colour, bands, 101 + i * 17);
    });
    const map = new CanvasTexture(mapCanvas);
    map.colorSpace = SRGBColorSpace;
    let ormSource = ormCanvas;
    if (ormScale < 1) {
        const [small, smallCtx] = makeCanvas(ormCanvas.width * ormScale, ormCanvas.height * ormScale);
        smallCtx.imageSmoothingQuality = "high";
        smallCtx.drawImage(ormCanvas, 0, 0, small.width, small.height);
        ormCanvas.width = ormCanvas.height = 1;
        ormSource = small;
    }
    const orm = new CanvasTexture(ormSource);
    orm.colorSpace = NoColorSpace;
    map.anisotropy = orm.anisotropy = anisotropy;
    return {
        map,
        orm,
        dispose() {
            map.dispose();
            orm.dispose();
        },
    };
}

/** A small studio matcap for Low (no lights or environment there): soft top light, a hot spot, a rim */
export function drawCanMatcap(size = 256): Texture {
    const [canvas, ctx] = makeCanvas(size, size);
    const r = size / 2;
    ctx.fillStyle = "#101112";
    ctx.fillRect(0, 0, size, size);
    const body = ctx.createLinearGradient(0, 0, 0, size);
    body.addColorStop(0, "#c9cdd2");
    body.addColorStop(0.45, "#7d8187");
    body.addColorStop(1, "#24262a");
    ctx.fillStyle = body;
    ctx.beginPath();
    ctx.arc(r, r, r, 0, Math.PI * 2);
    ctx.fill();
    const rim = ctx.createRadialGradient(r, r, r * 0.7, r, r, r);
    rim.addColorStop(0, "rgba(0,0,0,0)");
    rim.addColorStop(0.85, "rgba(0,0,0,0.35)");
    rim.addColorStop(1, "rgba(255,240,220,0.35)");
    ctx.fillStyle = rim;
    ctx.fill();
    const spot = ctx.createRadialGradient(r * 0.72, r * 0.55, 0, r * 0.72, r * 0.55, r * 0.35);
    spot.addColorStop(0, "rgba(255,255,255,0.95)");
    spot.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = spot;
    ctx.fillRect(0, 0, size, size);
    const texture = new CanvasTexture(canvas);
    texture.colorSpace = SRGBColorSpace;
    return texture;
}
