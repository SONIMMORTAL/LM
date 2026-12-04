"use client";
"use no memo";

import { CanvasTexture, LinearMipmapLinearFilter, SRGBColorSpace } from "three";

/**
 * The rack's hang tags: small kraft-card swing tags, one cell per product, with the house mark,
 * the real price range large and the product's short name small (lib/room/rack priceRange: Printful's retail prices,
 * as given). Cell 0 is the tags' plain back, with a strip of string colour in its corner for
 * the string. Drawn once per product list on a canvas; the price tag shader reads a cell per
 * instance.
 */

export interface TagEntry {
    id: number;
    name: string;
    price: string;
}

export interface TagAtlas {
    texture: CanvasTexture;
    /** Product id → [u, v, width, height] of its front, uv units, v from the bottom */
    rects: Map<number, readonly [number, number, number, number]>;
    back: readonly [number, number, number, number];
    /** A uv on the string strip */
    string: readonly [number, number];
    dispose(): void;
}

/** The tag card, metres: 4.2 × 6.8 cm with the string hole near the top */
export const TAG_SIZE = { width: 0.046, height: 0.072, string: 0.042 } as const;

const CELL_W = 168;
const CELL_H = 272;
const COLS = 8;

function rounded(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r * 0.4);
    ctx.lineTo(x + w - r * 0.4, y + h);
    ctx.lineTo(x + r * 0.4, y + h);
    ctx.lineTo(x, y + h - r * 0.4);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
}

/** Deterministic noise so every tag's fibres stay put */
function fibres(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, seed: number): void {
    let s = seed * 9301 + 49297;
    const rand = () => {
        s = (s * 9301 + 49297) % 233280;
        return s / 233280;
    };
    for (let i = 0; i < 260; i++) {
        const px = x + rand() * w;
        const py = y + rand() * h;
        const dark = rand() < 0.55;
        ctx.fillStyle = dark ? `rgba(74, 48, 22, ${0.05 + rand() * 0.12})` : `rgba(255, 236, 200, ${0.05 + rand() * 0.1})`;
        ctx.fillRect(px, py, 1 + rand() * 5, 1);
    }
}

function card(ctx: CanvasRenderingContext2D, x: number, y: number, seed: number): void {
    const inset = 6;
    rounded(ctx, x + inset, y + inset, CELL_W - inset * 2, CELL_H - inset * 2, 20);
    const gradient = ctx.createLinearGradient(x, y, x + CELL_W, y + CELL_H);
    gradient.addColorStop(0, "#c49a68");
    gradient.addColorStop(1, "#b0844f");
    ctx.fillStyle = gradient;
    ctx.fill();
    ctx.save();
    ctx.clip();
    fibres(ctx, x, y, CELL_W, CELL_H, seed);
    ctx.restore();
    // The punched hole and its reinforcing ring
    const hx = x + CELL_W / 2;
    const hy = y + inset + 26;
    ctx.beginPath();
    ctx.arc(hx, hy, 13, 0, Math.PI * 2);
    ctx.fillStyle = "#e9ddc4";
    ctx.fill();
    ctx.save();
    ctx.globalCompositeOperation = "destination-out";
    ctx.beginPath();
    ctx.arc(hx, hy, 6.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
}

/** Words onto at most `lines` lines inside `width`, the last one cut with an ellipsis */
function wrap(ctx: CanvasRenderingContext2D, text: string, width: number, lines: number): string[] {
    const words = text.split(/\s+/).filter(Boolean);
    const out: string[] = [];
    let line = "";
    for (const word of words) {
        const next = line ? `${line} ${word}` : word;
        if (ctx.measureText(next).width <= width || !line) line = next;
        else {
            out.push(line);
            line = word;
        }
    }
    if (line) out.push(line);
    if (out.length <= lines) return out;
    const kept = out.slice(0, lines);
    let last = kept[lines - 1];
    while (last.length > 1 && ctx.measureText(`${last}…`).width > width) last = last.slice(0, -1);
    kept[lines - 1] = `${last}…`;
    return kept;
}

/**
 * `scale` sizes the canvas (everything is drawn in the full-size cell's units): 1 is 1344 px
 * wide; Low and phones use 0.6 (806 px), inside Low's 1024 px texture limit and a third of
 * the memory, still sharp at the size a tag is ever seen
 */
export function buildTagAtlas(entries: ReadonlyArray<TagEntry>, scale = 1): TagAtlas {
    const cells = entries.length + 1;
    const rows = Math.ceil(cells / COLS);
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(CELL_W * COLS * scale);
    canvas.height = Math.round(CELL_H * rows * scale);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("2D canvas unavailable");
    ctx.scale(canvas.width / (CELL_W * COLS), canvas.height / (CELL_H * rows));
    // uv in the full-size cell's units (the scale above maps them onto the canvas)
    const W = CELL_W * COLS;
    const H = CELL_H * rows;
    const rectOf = (cell: number): readonly [number, number, number, number] => {
        const x = (cell % COLS) * CELL_W;
        const y = Math.floor(cell / COLS) * CELL_H;
        return [x / W, 1 - (y + CELL_H) / H, CELL_W / W, CELL_H / H];
    };

    // Cell 0: the plain back, with a "LOAF" stamp, and the string's colour in its corner
    card(ctx, 0, 0, 1);
    ctx.fillStyle = "rgba(40, 26, 12, 0.55)";
    ctx.font = `900 30px "Arial Black", "Helvetica Neue", Arial, sans-serif`;
    ctx.textAlign = "center";
    ctx.fillText("LOAF", CELL_W / 2, CELL_H * 0.62);
    ctx.fillStyle = "#efe7d6";
    ctx.fillRect(0, CELL_H - 6, 6, 6);

    const rects = new Map<number, readonly [number, number, number, number]>();
    entries.forEach((entry, index) => {
        const cell = index + 1;
        const x = (cell % COLS) * CELL_W;
        const y = Math.floor(cell / COLS) * CELL_H;
        card(ctx, x, y, entry.id % 997);
        const inner = CELL_W - 30;
        const cx = x + CELL_W / 2;
        ctx.textAlign = "center";
        ctx.textBaseline = "alphabetic";
        ctx.fillStyle = "#2a1b0c";
        // The house mark, then the price: Printful's retail price range, as given (a range splits over two lines)
        ctx.font = `800 17px "Helvetica Neue", Arial, sans-serif`;
        ctx.save();
        ctx.translate(cx, y + 86);
        ctx.fillText("L O A F", 0, 0);
        ctx.restore();
        ctx.fillRect(x + 40, y + 96, CELL_W - 80, 2);
        const parts = entry.price.split(/\s+[–-]\s+/);
        if (parts.length > 1) {
            ctx.font = `800 33px "Helvetica Neue", Arial, sans-serif`;
            ctx.fillText(parts[0], cx, y + 146);
            ctx.font = `700 24px "Helvetica Neue", Arial, sans-serif`;
            ctx.fillText(`– ${parts[1]}`, cx, y + 178);
        } else {
            ctx.font = `800 38px "Helvetica Neue", Arial, sans-serif`;
            ctx.fillText(parts[0], cx, y + 160);
        }
        // The name, small, at the foot of the card
        ctx.font = `600 13px "Helvetica Neue", Arial, sans-serif`;
        ctx.fillStyle = "rgba(42, 27, 12, 0.8)";
        wrap(ctx, entry.name, inner, 2).forEach((line, i) => ctx.fillText(line, cx, y + 214 + i * 16));
        rects.set(entry.id, rectOf(cell));
    });

    const texture = new CanvasTexture(canvas);
    texture.colorSpace = SRGBColorSpace;
    texture.generateMipmaps = true;
    texture.minFilter = LinearMipmapLinearFilter;
    texture.anisotropy = 4;
    return {
        texture,
        rects,
        back: rectOf(0),
        string: [3 / W, 1 - (CELL_H - 3) / H],
        dispose: () => texture.dispose(),
    };
}
