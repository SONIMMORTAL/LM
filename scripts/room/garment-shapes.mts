/**
 * Shape fields for the 3D room's clothing rack: one small picture per garment that tells the
 * cloth shader how to give the flat product renders their volume, and how to throw a soft
 * shadow on the wall behind them. Made only from the renders' own transparency (their
 * outline); nothing is drawn or invented.
 *
 * For every garment in src/lib/room/garment-shots.ts:
 *  - the outline: the union of every colour's front (720 × 800), so the front and back sheets
 *    of the cloth meet on one outline whichever colour is shown (the rail draws both sheets
 *    with the front picture; close up, where a back picture reaches past it, it lies flat);
 *  - R: how far inside that outline each point is (a Euclidean distance transform), in tenths
 *    of the frame's width, clamped at 1: the cloth keeps a thin flat seam along its edge, so
 *    its front and back sheets close exactly where the picture's outline cuts them;
 *  - G: the volume: the square root of the solution of a Poisson equation over the outline
 *    (∇²h = −1, zero on the edge), as a fraction of its deepest point. Its square root is a
 *    round tube across any strip and a dome over a disc, with no crease along the middle the
 *    way a plain distance field has. The hem is open (a garment hangs as a tube), so the
 *    body's bottom edge is a mirror, not an edge, and the body keeps its depth down to it;
 *  - B: the outline blurred, for the drop shadow on the wall.
 * Written to public/room/merch/<syncProductId>/shape.png at 180 × 200 (a quarter of the rail
 * frame), with the measurements in src/lib/room/garment-shapes.ts.
 *
 * usage: node --experimental-strip-types scripts/room/garment-shapes.mts [--only=<syncProductId>,…]
 *
 * New files only: it reads the merch renders and never writes over them.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { GARMENT_FRAME, GARMENT_SHOTS } from "../../src/lib/room/garment-shots.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const PUBLIC_DIR = path.join(ROOT, "public");
const MANIFEST = path.join(ROOT, "src/lib/room/garment-shapes.ts");

/** The field's size: a quarter of the 720 × 800 rail frame */
export const FIELD = { width: 180, height: 200 } as const;
const SCALE = GARMENT_FRAME.width / FIELD.width;
/** Room round the field for the distance transform, so the frame's edge isn't an edge */
const PAD = 24;

export interface ShapeMeasure {
    /** The outline's box in the frame, as fractions (top-left origin) */
    top: number;
    bottom: number;
    left: number;
    right: number;
    /** Where the shoulders (or a hood's base) are, as a fraction of the frame from its top */
    shoulder: number;
    /** Half the width of the part above the shoulders (collar or hood), as a fraction of the frame width */
    neckHalf: number;
    /** Half the body's width at the chest, as a fraction of the frame width */
    chestHalf: number;
    /** The deepest point's distance from the outline, as a fraction of the frame width */
    maxDist: number;
    /** The distance R reads 1 at, as a fraction of the frame width */
    distScale: number;
    /** A hood stands above the shoulders */
    hood: boolean;
}

// ── Small image maths ──────────────────────────────────────────────────────────

/** The alpha of a picture at the full frame size, 0…1, optionally mirrored left to right */
async function alphaOf(file: string, mirror: boolean): Promise<Float32Array> {
    let image = sharp(file).ensureAlpha();
    if (mirror) image = image.flop();
    const { data, info } = await image.resize(GARMENT_FRAME.width, GARMENT_FRAME.height, { fit: "fill" }).extractChannel(3).raw().toBuffer({ resolveWithObject: true });
    if (info.width !== GARMENT_FRAME.width || info.height !== GARMENT_FRAME.height) throw new Error(`${file}: unexpected size ${info.width}×${info.height}`);
    const out = new Float32Array(data.length);
    for (let i = 0; i < data.length; i++) out[i] = data[i] / 255;
    return out;
}

/** Box-average a frame-size map down to the field */
export function downsample(full: Float32Array, width: number, height: number, factor: number): Float32Array {
    const w = Math.floor(width / factor);
    const h = Math.floor(height / factor);
    const out = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            let sum = 0;
            for (let dy = 0; dy < factor; dy++) {
                const row = (y * factor + dy) * width;
                for (let dx = 0; dx < factor; dx++) sum += full[row + x * factor + dx];
            }
            out[y * w + x] = sum / (factor * factor);
        }
    }
    return out;
}

/** 1D squared distance transform (Felzenszwalb & Huttenlocher) of `f` into `d` */
function edt1d(f: Float64Array, n: number, d: Float64Array, v: Int32Array, z: Float64Array): void {
    let k = 0;
    v[0] = 0;
    z[0] = -Infinity;
    z[1] = Infinity;
    for (let q = 1; q < n; q++) {
        let s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
        while (s <= z[k]) {
            k--;
            s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
        }
        k++;
        v[k] = q;
        z[k] = s;
        z[k + 1] = Infinity;
    }
    k = 0;
    for (let q = 0; q < n; q++) {
        while (z[k + 1] < q) k++;
        d[q] = (q - v[k]) * (q - v[k]) + f[v[k]];
    }
}

/**
 * Euclidean distance from every inside pixel to the nearest outside pixel (0 outside), in
 * pixels. `inside` is width × height
 */
export function distanceTransform(inside: Uint8Array, width: number, height: number): Float32Array {
    const INF = 1e12;
    const grid = new Float64Array(width * height);
    for (let i = 0; i < grid.length; i++) grid[i] = inside[i] ? INF : 0;
    const n = Math.max(width, height);
    const f = new Float64Array(n);
    const d = new Float64Array(n);
    const v = new Int32Array(n);
    const z = new Float64Array(n + 1);
    for (let x = 0; x < width; x++) {
        for (let y = 0; y < height; y++) f[y] = grid[y * width + x];
        edt1d(f, height, d, v, z);
        for (let y = 0; y < height; y++) grid[y * width + x] = d[y];
    }
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) f[x] = grid[y * width + x];
        edt1d(f, width, d, v, z);
        for (let x = 0; x < width; x++) grid[y * width + x] = d[x];
    }
    const out = new Float32Array(width * height);
    // From the pixel's centre to the outside pixel's near edge
    for (let i = 0; i < out.length; i++) out[i] = inside[i] ? Math.max(0, Math.sqrt(grid[i]) - 0.5) : 0;
    return out;
}

/** Separable Gaussian blur (edges clamp) */
export function gaussianBlur(src: Float32Array, width: number, height: number, sigma: number): Float32Array {
    const radius = Math.max(1, Math.ceil(sigma * 3));
    const kernel = new Float32Array(radius * 2 + 1);
    let total = 0;
    for (let i = -radius; i <= radius; i++) {
        kernel[i + radius] = Math.exp(-(i * i) / (2 * sigma * sigma));
        total += kernel[i + radius];
    }
    for (let i = 0; i < kernel.length; i++) kernel[i] /= total;
    const tmp = new Float32Array(src.length);
    const out = new Float32Array(src.length);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            let sum = 0;
            for (let k = -radius; k <= radius; k++) sum += src[y * width + Math.min(width - 1, Math.max(0, x + k))] * kernel[k + radius];
            tmp[y * width + x] = sum;
        }
    }
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            let sum = 0;
            for (let k = -radius; k <= radius; k++) sum += tmp[Math.min(height - 1, Math.max(0, y + k)) * width + x] * kernel[k + radius];
            out[y * width + x] = sum;
        }
    }
    return out;
}


/** Each row's opaque run (first, last) at alpha ≥ 0.5, or null */
function rowRuns(alpha: Float32Array, width: number, height: number): Array<[number, number] | null> {
    const runs: Array<[number, number] | null> = [];
    for (let y = 0; y < height; y++) {
        let first = -1;
        let last = -1;
        for (let x = 0; x < width; x++) {
            if (alpha[y * width + x] < 0.5) continue;
            if (first < 0) first = x;
            last = x;
        }
        runs.push(first < 0 ? null : [first, last]);
    }
    return runs;
}

/**
 * The three channels and the measurements from a field-size outline (alpha 0…1). Pure, so the
 * test can run it on a drawn shape.
 */
export function shapeField(alpha: Float32Array, width: number, height: number): { r: Uint8Array; g: Uint8Array; b: Uint8Array; measure: ShapeMeasure } {
    const runs = rowRuns(alpha, width, height);
    const rows = runs.map((run, y) => (run ? y : -1)).filter((y) => y >= 0);
    if (rows.length === 0) throw new Error("empty outline");
    const top = rows[0];
    const bottom = rows[rows.length - 1];
    let left = width;
    let right = -1;
    let maxWidth = 0;
    for (const run of runs) {
        if (!run) continue;
        left = Math.min(left, run[0]);
        right = Math.max(right, run[1]);
        maxWidth = Math.max(maxWidth, run[1] - run[0] + 1);
    }
    const widthAt = (y: number) => {
        const run = runs[Math.min(height - 1, Math.max(0, y))];
        return run ? run[1] - run[0] + 1 : 0;
    };
    // The shoulders: the first row (from the top) at more than 55% of the widest
    let shoulder = top;
    for (let y = top; y <= bottom; y++) {
        if (widthAt(y) >= maxWidth * 0.55) {
            shoulder = y;
            break;
        }
    }
    const garmentHeight = bottom - top + 1;
    const hood = (shoulder - top) / garmentHeight > 0.14;
    const neckRow = Math.round(top + (shoulder - top) * 0.35);
    const neckHalf = Math.max(widthAt(neckRow), widthAt(top + 1)) / 2;

    const centre = (left + right) / 2;
    const chestRow = Math.round(shoulder + (bottom - shoulder) * 0.3);
    const chestRun = runs[chestRow];
    const chestHalf = chestRun ? Math.min(centre - chestRun[0], chestRun[1] - centre) : maxWidth / 2;

    // Inside, and which columns are open at the hem
    const inside = new Uint8Array(width * height);
    for (let i = 0; i < inside.length; i++) inside[i] = alpha[i] >= 0.5 ? 1 : 0;
    const hemRow = bottom - Math.max(1, Math.round(height * 0.012));
    const open = new Uint8Array(width);
    for (let x = 0; x < width; x++) open[x] = inside[hemRow * width + x];

    // R: the distance to the outline (on a padded grid, so the frame's own edge isn't an edge)
    const pw = width + PAD * 2;
    const ph = height + PAD * 2;
    const padded = new Uint8Array(pw * ph);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) padded[(y + PAD) * pw + x + PAD] = inside[y * width + x];
    for (let x = 0; x < width; x++) {
        if (!open[x]) continue;
        for (let y = hemRow + PAD; y < ph; y++) padded[y * pw + x + PAD] = 1;
    }
    const distance = distanceTransform(padded, pw, ph);
    const distScale = width * 0.1;

    // G: the Poisson volume, solved by over-relaxed Gauss–Seidel; below an open column's hem the
    // neighbour mirrors the cell (no flux), everywhere else outside is zero
    const h = poissonVolume(inside, open, hemRow, width, height);
    let hMax = 0;
    for (let i = 0; i < h.length; i++) hMax = Math.max(hMax, h[i]);

    const shadow = gaussianBlur(alpha, width, height, 4.5);
    const r = new Uint8Array(width * height);
    const g = new Uint8Array(width * height);
    const b = new Uint8Array(width * height);
    let maxDist = 0;
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const i = y * width + x;
            const d = inside[i] ? distance[(y + PAD) * pw + x + PAD] : 0;
            if (y <= bottom) maxDist = Math.max(maxDist, d);
            r[i] = Math.round(255 * Math.min(1, d / distScale));
            g[i] = Math.round(255 * Math.sqrt(Math.max(0, h[i]) / Math.max(hMax, 1e-9)));
            b[i] = Math.round(255 * Math.min(1, shadow[i]));
        }
    }
    const round4 = (value: number) => Math.round(value * 10000) / 10000;
    return {
        r,
        g,
        b,
        measure: {
            top: round4(top / height),
            bottom: round4((bottom + 1) / height),
            left: round4(left / width),
            right: round4((right + 1) / width),
            shoulder: round4(shoulder / height),
            neckHalf: round4(neckHalf / width),
            chestHalf: round4(chestHalf / width),
            maxDist: round4(maxDist / width),
            distScale: round4(distScale / width),
            hood,
        },
    };
}

/**
 * Solve ∇²h = −1 inside the outline, h = 0 outside, except under an open column's hem where
 * the cell below mirrors the one above (∂h/∂y = 0). Grid units; over-relaxed Gauss–Seidel
 */
export function poissonVolume(inside: Uint8Array, open: Uint8Array, hemRow: number, width: number, height: number, iterations = 2500): Float32Array {
    const h = new Float32Array(width * height);
    const omega = 2 / (1 + Math.sin(Math.PI / Math.max(width, height)));
    for (let it = 0; it < iterations; it++) {
        let change = 0;
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                const i = y * width + x;
                if (!inside[i]) continue;
                let sum = 1;
                let weight = 4;
                sum += x > 0 && inside[i - 1] ? h[i - 1] : 0;
                sum += x < width - 1 && inside[i + 1] ? h[i + 1] : 0;
                sum += y > 0 && inside[i - width] ? h[i - width] : 0;
                if (y < height - 1 && inside[i + width]) sum += h[i + width];
                else if (open[x] && y >= hemRow) weight = 3;
                const next = h[i] + omega * (sum / weight - h[i]);
                change = Math.max(change, Math.abs(next - h[i]));
                h[i] = next;
            }
        }
        if (change < 1e-5) break;
    }
    return h;
}

// ── The run ────────────────────────────────────────────────────────────────────

interface Made {
    id: number;
    name: string;
    url: string;
    measure: ShapeMeasure;
}

async function makeShape(id: number): Promise<Made> {
    const colours = GARMENT_SHOTS[id];
    const union = new Float32Array(GARMENT_FRAME.width * GARMENT_FRAME.height);
    for (const shot of Object.values(colours)) {
        // Fronts only: the rail draws both sheets with the front picture, so the sheets must close
        // on the front's outline (a back that reaches further just lies flat there, close up)
        const alpha = await alphaOf(path.join(PUBLIC_DIR, shot.front), false);
        for (let i = 0; i < union.length; i++) if (alpha[i] > union[i]) union[i] = alpha[i];
    }
    const field = downsample(union, GARMENT_FRAME.width, GARMENT_FRAME.height, SCALE);
    const { r, g, b, measure } = shapeField(field, FIELD.width, FIELD.height);
    const rgb = Buffer.alloc(FIELD.width * FIELD.height * 3);
    for (let i = 0; i < r.length; i++) {
        rgb[i * 3] = r[i];
        rgb[i * 3 + 1] = g[i];
        rgb[i * 3 + 2] = b[i];
    }
    const url = `/room/merch/${id}/shape.png`;
    await sharp(rgb, { raw: { width: FIELD.width, height: FIELD.height, channels: 3 } })
        .png({ compressionLevel: 9, palette: false })
        .toFile(path.join(PUBLIC_DIR, url));
    const firstFront = Object.values(colours)[0]?.front ?? "";
    return { id, name: firstFront, url, measure };
}

function manifest(made: Made[]): string {
    const lines = made
        .sort((a, b) => a.id - b.id)
        .map((m) => `    ${m.id}: ${JSON.stringify({ shape: m.url, ...m.measure })},`)
        .join("\n");
    return `/**
 * The rack's shape fields: one small picture per garment (public/room/merch/<id>/shape.png,
 * ${FIELD.width} × ${FIELD.height}, laid over the ${GARMENT_FRAME.width} × ${GARMENT_FRAME.height} render frame) made from the outline
 * of every colour's front render, and what was measured from it. Written by
 * scripts/room/garment-shapes.mts: change the script and run it again rather than editing
 * this file.
 *
 *  - R: the distance to the outline, 1 at \`distScale\` of the frame's width (clamped)
 *  - G: the volume: the square root of a Poisson solution over the outline (round across a
 *    strip, a dome over a disc), 1 at the deepest point; the hem is open, so the body keeps its
 *    depth down to it
 *  - B: the outline blurred, for the shadow the garment throws on the wall
 *
 * Fractions are of the frame (top-left origin): \`top\`/\`bottom\`/\`shoulder\` of its height,
 * the rest of its width. Pure data with relative imports, so node's test runner can load it.
 */

export interface GarmentShape {
    shape: string;
    top: number;
    bottom: number;
    left: number;
    right: number;
    shoulder: number;
    neckHalf: number;
    chestHalf: number;
    maxDist: number;
    distScale: number;
    hood: boolean;
}

/** The shape picture's size, in pixels */
export const SHAPE_FIELD = { width: ${FIELD.width}, height: ${FIELD.height} } as const;

export const GARMENT_SHAPES: Readonly<Record<number, GarmentShape>> = {
${lines}
};

export function garmentShape(productId: number): GarmentShape | null {
    return GARMENT_SHAPES[productId] ?? null;
}
`;
}

async function main(): Promise<void> {
    const only = process.argv.find((arg) => arg.startsWith("--only="))?.slice(7).split(",").map(Number);
    const ids = Object.keys(GARMENT_SHOTS).map(Number).filter((id) => !only || only.includes(id));
    const made: Made[] = [];
    for (const id of ids) {
        const result = await makeShape(id);
        made.push(result);
        console.log(`${id}: ${result.measure.hood ? "hood" : "collar"}, shoulders at ${result.measure.shoulder}, deepest ${result.measure.maxDist}`);
    }
    if (only) {
        // Keep the other products' entries as they were
        const existing = fs.existsSync(MANIFEST) ? fs.readFileSync(MANIFEST, "utf8") : "";
        for (const id of Object.keys(GARMENT_SHOTS).map(Number)) {
            if (only.includes(id)) continue;
            const match = existing.match(new RegExp(`\\n    ${id}: (\\{.*\\}),`));
            if (!match) continue;
            const parsed = JSON.parse(match[1]) as ShapeMeasure & { shape: string };
            made.push({ id, name: "", url: parsed.shape, measure: parsed });
        }
    }
    fs.writeFileSync(MANIFEST, manifest(made));
    console.log(`wrote ${made.length} shapes and ${path.relative(ROOT, MANIFEST)}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    await main();
}
