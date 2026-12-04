"use client";
"use no memo";

import { CanvasTexture, NoColorSpace, SRGBColorSpace, type Texture } from "three";
import { displayFamily } from "./insert-canvas";
import { makeCanvas } from "./book-pages";
import { seededRandom } from "./procedural";

/**
 * The black book's binding, one atlas for everything that isn't a page: the boards' black
 * pebbled cover cloth (outside, and round the board edges and the spine), the cream endpapers
 * glued inside the boards with the cloth turned in round them, the black elastic and the red
 * ribbon marker. Three textures share the layout: colour (sRGB), a tangent-space normal map
 * (the pebble grain, the paper's tooth) and roughness (green channel, as three reads it).
 *
 * The cover carries a small blind deboss of the label's name, "LOAF": no other brand's mark.
 */

/** Atlas regions in uv (u0, v0, u1, v1) */
export const COVER_REGIONS = {
    /** The cover cloth, from the spine (u0) to the fore edge (u1), near edge (v0) to far edge (v1) */
    outer: [0, 0, 0.5, 1] as const,
    /** An endpaper, spine (u0) to fore edge (u1) */
    inner: [0.5, 0.0625, 1, 1] as const,
    /** The ribbon marker: satin, along u */
    ribbon: [0.5, 0, 0.75, 0.0625] as const,
    /** The elastic: black woven band, ribs across it, along u */
    band: [0.75, 0, 1, 0.0625] as const,
} satisfies Record<string, readonly [number, number, number, number]>;

export interface CoverTextures {
    map: Texture;
    normal: Texture;
    roughness: Texture;
    dispose(): void;
}

function smoothstep(a: number, b: number, x: number): number {
    const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
}

/**
 * Leather-grain height over a w × h region: plateaus with crevices between them (F2 − F1 of
 * jittered points), every cell a slightly different size
 */
function pebbleHeights(w: number, h: number, cell: number, seed: number): Float32Array {
    const random = seededRandom(seed);
    const cols = Math.ceil(w / cell) + 2;
    const rows = Math.ceil(h / cell) + 2;
    const points = new Float32Array(cols * rows * 2);
    for (let j = 0; j < rows; j++)
        for (let i = 0; i < cols; i++) {
            const k = (j * cols + i) * 2;
            points[k] = (i - 1 + 0.15 + random() * 0.7) * cell;
            points[k + 1] = (j - 1 + 0.15 + random() * 0.7) * cell;
        }
    const heights = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
        const cj = Math.floor(y / cell) + 1;
        for (let x = 0; x < w; x++) {
            const ci = Math.floor(x / cell) + 1;
            let f1 = 1e9;
            let f2 = 1e9;
            for (let dj = -1; dj <= 1; dj++) {
                const jj = cj + dj;
                if (jj < 0 || jj >= rows) continue;
                for (let di = -1; di <= 1; di++) {
                    const ii = ci + di;
                    if (ii < 0 || ii >= cols) continue;
                    const k = (jj * cols + ii) * 2;
                    const dx = points[k] - x;
                    const dy = points[k + 1] - y;
                    const d = dx * dx + dy * dy;
                    if (d < f1) {
                        f2 = f1;
                        f1 = d;
                    } else if (d < f2) f2 = d;
                }
            }
            const edge = (Math.sqrt(f2) - Math.sqrt(f1)) / cell;
            heights[y * w + x] = Math.pow(smoothstep(0, 0.42, edge), 0.7) - Math.sqrt(f1) / cell * 0.18;
        }
    }
    return heights;
}

/** The text's coverage (0…1) over a w × h region, softened */
function textMask(w: number, h: number, draw: (ctx: CanvasRenderingContext2D) => void): Float32Array {
    const [canvas, ctx] = makeCanvas(w, h);
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, w, h);
    try {
        ctx.filter = `blur(${Math.max(1, w / 400)}px)`;
    } catch {
        /* no canvas filters: a sharper edge */
    }
    draw(ctx);
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    const mask = new Float32Array(w * h);
    for (let i = 0; i < mask.length; i++) mask[i] = data[i * 4] / 255;
    return mask;
}

/** Writes a tangent-space normal for a height field into rgba at (ox, oy) of a canvas `stride` px wide */
function writeNormals(out: Uint8ClampedArray, stride: number, ox: number, oy: number, w: number, h: number, heights: Float32Array, strength: number): void {
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const l = heights[y * w + Math.max(0, x - 1)];
            const r = heights[y * w + Math.min(w - 1, x + 1)];
            const u = heights[Math.max(0, y - 1) * w + x];
            const d = heights[Math.min(h - 1, y + 1) * w + x];
            // Canvas +y runs down the texture's v; the normal's +y is +v
            let nx = -(r - l) * strength;
            let ny = (d - u) * strength;
            let nz = 1;
            const length = Math.hypot(nx, ny, nz);
            nx /= length;
            ny /= length;
            nz /= length;
            const i = ((oy + y) * stride + ox + x) * 4;
            out[i] = (nx * 0.5 + 0.5) * 255;
            out[i + 1] = (ny * 0.5 + 0.5) * 255;
            out[i + 2] = (nz * 0.5 + 0.5) * 255;
            out[i + 3] = 255;
        }
    }
}

/** The binding atlas at `size` px square (512 on Low, 1024 above) */
export function drawBookCover(size: number, anisotropy = 1): CoverTextures {
    const S = size;
    const half = S / 2;
    const ribbonH = Math.round(S * 0.0625);
    const innerH = S - ribbonH;
    const random = seededRandom(41);

    // ── Heights: pebble cloth with the deboss, paper tooth, satin weave ──
    const cell = Math.max(3, S / 190);
    const pebble = pebbleHeights(half, S, cell, 7);
    const debossFont = `400 ${S * 0.07}px ${displayFamily()}`;
    const deboss = textMask(half, S, (ctx) => {
        ctx.fillStyle = "#fff";
        ctx.font = debossFont;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText("LOAF", half * 0.55, S * 0.87);
    });
    for (let i = 0; i < pebble.length; i++) pebble[i] = pebble[i] * (1 - deboss[i] * 0.85) - deboss[i] * 1.4;
    const tooth = new Float32Array(half * innerH);
    for (let i = 0; i < tooth.length; i++) tooth[i] = random() * 0.5;
    // Satin: fine threads along the ribbon; the elastic: ribs across it every couple of pixels
    const quarter = Math.round(S / 4);
    const weave = new Float32Array(half * ribbonH);
    for (let y = 0; y < ribbonH; y++)
        for (let x = 0; x < half; x++)
            weave[y * half + x] = x < quarter ? 0.5 + 0.5 * Math.sin((y / ribbonH) * Math.PI * 18) + random() * 0.1 : 0.5 + 0.5 * Math.sin(x * 1.6) + random() * 0.15;

    // ── Colour ──
    const [mapCanvas, map] = makeCanvas(S, S);
    const colour = map.createImageData(S, S);
    const c = colour.data;
    for (let y = 0; y < S; y++) {
        for (let x = 0; x < half; x++) {
            const h = pebble[y * half + x];
            const d = deboss[y * half + x];
            // Lightly lit pebble tops, darker crevices; the deboss a touch darker and denser
            const v = 20 + h * 9 - d * 5 + (random() - 0.5) * 3;
            const i = (y * S + x) * 4;
            c[i] = v;
            c[i + 1] = v;
            c[i + 2] = v + 2;
            c[i + 3] = 255;
        }
    }
    map.putImageData(colour, 0, 0);
    // The endpaper: cream with the cloth turned in round three sides (fore edge, head, tail).
    // BlackBook draws it with the pages' paper material, so it sits a shade under the page stock
    const paper = map.createImageData(half, innerH);
    const p = paper.data;
    for (let i = 0; i < half * innerH; i++) {
        const n = (random() - 0.5) * 8;
        p[i * 4] = 230 + n;
        p[i * 4 + 1] = 221 + n;
        p[i * 4 + 2] = 198 + n;
        p[i * 4 + 3] = 255;
    }
    map.putImageData(paper, half, 0);
    const turnU = Math.round(half * 0.03);
    const turnV = Math.round(innerH * 0.02);
    map.fillStyle = "#151518";
    map.fillRect(S - turnU, 0, turnU, innerH);
    map.fillRect(half, 0, half, turnV);
    map.fillRect(half, innerH - turnV, half, turnV);
    // The endpaper's edge sits a hair proud of the cloth
    map.fillStyle = "rgba(0,0,0,0.25)";
    map.fillRect(S - turnU - 2, turnV, 2, innerH - turnV * 2);
    // Ribbon: deep red satin with a sheen down its middle
    const ribbon = map.createLinearGradient(0, innerH, 0, S);
    ribbon.addColorStop(0, "#4a0d10");
    ribbon.addColorStop(0.45, "#8d1d1f");
    ribbon.addColorStop(0.55, "#a32a2a");
    ribbon.addColorStop(1, "#4a0d10");
    map.fillStyle = ribbon;
    map.fillRect(half, innerH, quarter, ribbonH);
    // The elastic: near-black, a sheen down its middle, ribs
    const band = map.createLinearGradient(0, innerH, 0, S);
    band.addColorStop(0, "#0d0d0f");
    band.addColorStop(0.5, "#26262a");
    band.addColorStop(1, "#0d0d0f");
    map.fillStyle = band;
    map.fillRect(half + quarter, innerH, S - half - quarter, ribbonH);
    map.fillStyle = "rgba(0,0,0,0.45)";
    for (let x = half + quarter; x < S; x += 2) map.fillRect(x, innerH, 1, ribbonH);

    // ── Normals ──
    const [normalCanvas, normal] = makeCanvas(S, S);
    const nImage = normal.createImageData(S, S);
    writeNormals(nImage.data, S, 0, 0, half, S, pebble, 2.2);
    writeNormals(nImage.data, S, half, 0, half, innerH, tooth, 0.6);
    writeNormals(nImage.data, S, half, innerH, half, ribbonH, weave, 0.35);
    normal.putImageData(nImage, 0, 0);

    // ── Roughness (all channels; three reads green) ──
    const [roughCanvas, rough] = makeCanvas(S, S);
    const rImage = rough.createImageData(S, S);
    const r = rImage.data;
    const write = (x: number, y: number, value: number) => {
        const i = (y * S + x) * 4;
        const v = Math.max(0, Math.min(255, value * 255));
        r[i] = r[i + 1] = r[i + 2] = v;
        r[i + 3] = 255;
    };
    for (let y = 0; y < S; y++) {
        for (let x = 0; x < S; x++) {
            if (x < half) {
                const h = pebble[y * half + x];
                const d = deboss[y * half + x];
                // Worn shiny tops, matte crevices, the pressed letters smoother
                write(x, y, 0.78 - Math.max(0, h) * 0.22 - d * 0.25);
            } else if (y < innerH) write(x, y, 0.92);
            else if (x < half + quarter) write(x, y, 0.36 + (random() - 0.5) * 0.04);
            else write(x, y, 0.58 + (random() - 0.5) * 0.06);
        }
    }
    rough.putImageData(rImage, 0, 0);

    const mapTexture = new CanvasTexture(mapCanvas);
    mapTexture.colorSpace = SRGBColorSpace;
    const normalTexture = new CanvasTexture(normalCanvas);
    normalTexture.colorSpace = NoColorSpace;
    const roughTexture = new CanvasTexture(roughCanvas);
    roughTexture.colorSpace = NoColorSpace;
    for (const texture of [mapTexture, normalTexture, roughTexture]) texture.anisotropy = anisotropy;
    return {
        map: mapTexture,
        normal: normalTexture,
        roughness: roughTexture,
        dispose() {
            mapTexture.dispose();
            normalTexture.dispose();
            roughTexture.dispose();
        },
    };
}
