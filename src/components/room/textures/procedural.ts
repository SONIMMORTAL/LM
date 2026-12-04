"use client";
"use no memo";

import { CanvasTexture, NoColorSpace, RepeatWrapping, SRGBColorSpace } from "three";

/**
 * Surface textures drawn at runtime instead of downloaded. Seeded, so they look the same
 * every visit, and tileable (RepeatWrapping), sRGB. The slow part, fractal noise, is computed
 * on a small grid and scaled up; per-pixel grain is added at full size. Callers dispose the
 * texture (or hand it to texture-cache). `size` should stay within the tier's maxTextureSize.
 */

/** Small fast seeded PRNG (mulberry32): the same seed always draws the same room */
export function seededRandom(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

type Noise2 = (u: number, v: number) => number;

/** Value noise on a `period`² lattice that wraps, sampled with u, v in [0, 1) */
function tileNoise(period: number, random: () => number): Noise2 {
    const lattice = new Float32Array(period * period);
    for (let i = 0; i < lattice.length; i++) lattice[i] = random();
    return (u, v) => {
        const x = u * period;
        const y = v * period;
        const xi = Math.floor(x);
        const yi = Math.floor(y);
        const tx = x - xi;
        const ty = y - yi;
        const sx = tx * tx * (3 - 2 * tx);
        const sy = ty * ty * (3 - 2 * ty);
        const x0 = ((xi % period) + period) % period;
        const y0 = ((yi % period) + period) % period;
        const x1 = (x0 + 1) % period;
        const y1 = (y0 + 1) % period;
        const a = lattice[y0 * period + x0];
        const b = lattice[y0 * period + x1];
        const c = lattice[y1 * period + x0];
        const d = lattice[y1 * period + x1];
        return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
    };
}

/** Tileable fractal noise in [0, 1]: `octaves` layers from `basePeriod` cells, each twice as fine */
function tileFbm(basePeriod: number, octaves: number, random: () => number): Noise2 {
    const layers = Array.from({ length: octaves }, (_, i) => tileNoise(basePeriod * 2 ** i, random));
    let norm = 0;
    for (let i = 0; i < octaves; i++) norm += 0.5 ** i;
    return (u, v) => {
        let sum = 0;
        for (let i = 0; i < octaves; i++) sum += layers[i](u, v) * 0.5 ** i;
        return sum / norm;
    };
}

function makeCanvas(size: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("2D canvas unavailable");
    return [canvas, context];
}

/**
 * A noise field computed at `grid`² and blown up smoothly to `size`²: `shade` maps the cell's
 * coordinates to RGBA. The blow-up samples a 3 × 3 wrap, so the edges still tile.
 */
function fieldCanvas(
    size: number,
    grid: number,
    shade: (u: number, v: number) => readonly [number, number, number, number]
): HTMLCanvasElement {
    const [small, smallContext] = makeCanvas(grid);
    const pixels = smallContext.createImageData(grid, grid);
    for (let y = 0; y < grid; y++) {
        for (let x = 0; x < grid; x++) {
            const [r, g, b, a] = shade(x / grid, y / grid);
            const i = (y * grid + x) * 4;
            pixels.data[i] = r;
            pixels.data[i + 1] = g;
            pixels.data[i + 2] = b;
            pixels.data[i + 3] = a;
        }
    }
    smallContext.putImageData(pixels, 0, 0);
    const [wrap, wrapContext] = makeCanvas(grid * 3);
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) wrapContext.drawImage(small, i * grid, j * grid);
    const [out, outContext] = makeCanvas(size);
    outContext.imageSmoothingEnabled = true;
    outContext.imageSmoothingQuality = "high";
    outContext.drawImage(wrap, grid, grid, grid, grid, 0, 0, size, size);
    return out;
}

function paintField(
    context: CanvasRenderingContext2D,
    size: number,
    grid: number,
    shade: (u: number, v: number) => readonly [number, number, number]
): void {
    context.drawImage(
        fieldCanvas(size, grid, (u, v) => [...shade(u, v), 255]),
        0,
        0
    );
}

/** Per-pixel grain at full resolution: brightness jitter of ±amount */
function addGrain(context: CanvasRenderingContext2D, size: number, amount: number, random: () => number): void {
    const image = context.getImageData(0, 0, size, size);
    const data = image.data;
    for (let i = 0; i < data.length; i += 4) {
        const n = (random() - 0.5) * 2 * amount;
        data[i] = Math.max(0, Math.min(255, data[i] + n));
        data[i + 1] = Math.max(0, Math.min(255, data[i + 1] + n));
        data[i + 2] = Math.max(0, Math.min(255, data[i + 2] + n));
    }
    context.putImageData(image, 0, 0);
}

function finish(canvas: HTMLCanvasElement): CanvasTexture {
    const texture = new CanvasTexture(canvas);
    texture.wrapS = texture.wrapT = RepeatWrapping;
    texture.colorSpace = SRGBColorSpace;
    texture.anisotropy = 4;
    return texture;
}

/** Draw a line that wraps around the tile edges, so cracks and fibres tile too */
function wrappedStroke(context: CanvasRenderingContext2D, size: number, draw: (ctx: CanvasRenderingContext2D) => void): void {
    for (const dx of [-size, 0, size]) {
        for (const dy of [-size, 0, size]) {
            context.save();
            context.translate(dx, dy);
            draw(context);
            context.restore();
        }
    }
}

/**
 * Poured basement concrete, one tile = 2 m: mottled grey with darker stains, fine aggregate,
 * hairline cracks and a saw-cut control joint along two edges (so the floor reads in a 2 m grid)
 */
export function concreteTexture(size = 512, seed = 7): CanvasTexture {
    const random = seededRandom(seed);
    const [canvas, context] = makeCanvas(size);
    const mottle = tileFbm(4, 5, random);
    const stains = tileFbm(3, 3, random);
    paintField(context, size, Math.min(256, size), (u, v) => {
        const m = mottle(u, v);
        const s = Math.max(0, stains(u, v) - 0.55) * 2.2;
        const base = 150 + (m - 0.5) * 44 - s * 42;
        return [base * 1.0, base * 0.985, base * 0.95];
    });
    addGrain(context, size, 14, random);

    // Aggregate: a scatter of small light and dark flecks
    const flecks = Math.round(size * size * 0.0025);
    for (let i = 0; i < flecks; i++) {
        const light = random() > 0.55;
        context.fillStyle = light ? "rgba(210,205,195,0.35)" : "rgba(40,38,35,0.35)";
        const r = 0.4 + random() * 1.2 * (size / 512);
        context.beginPath();
        context.arc(random() * size, random() * size, r, 0, Math.PI * 2);
        context.fill();
    }

    // Hairline cracks: short random walks
    context.lineCap = "round";
    for (let c = 0; c < 4; c++) {
        let x = random() * size;
        let y = random() * size;
        let angle = random() * Math.PI * 2;
        const points: Array<[number, number]> = [[x, y]];
        const steps = 10 + Math.floor(random() * 14);
        for (let s = 0; s < steps; s++) {
            angle += (random() - 0.5) * 0.9;
            const step = (size / 512) * (6 + random() * 10);
            x += Math.cos(angle) * step;
            y += Math.sin(angle) * step;
            points.push([x, y]);
        }
        wrappedStroke(context, size, (ctx) => {
            ctx.strokeStyle = "rgba(30,28,26,0.45)";
            ctx.lineWidth = Math.max(0.6, size / 900);
            ctx.beginPath();
            points.forEach(([px, py], i) => (i ? ctx.lineTo(px, py) : ctx.moveTo(px, py)));
            ctx.stroke();
        });
    }

    // Control joint on the top and left edge: a dark cut with a lighter chipped lip
    const joint = Math.max(1.5, size / 340);
    context.fillStyle = "rgba(22,21,20,0.85)";
    context.fillRect(0, 0, size, joint);
    context.fillRect(0, 0, joint, size);
    context.fillStyle = "rgba(190,185,176,0.25)";
    context.fillRect(0, joint, size, joint * 0.6);
    context.fillRect(joint, 0, joint * 0.6, size);

    return finish(canvas);
}

/**
 * Painted brick, running bond: four bricks across, eight courses down (a 0.9 × 0.6 m patch at
 * real size). Cream masonry paint with per-brick tone, recessed mortar with a lit top edge, and
 * chips where the old red brick shows through.
 */
export function brickTexture(size = 512, seed = 23): CanvasTexture {
    const random = seededRandom(seed);
    const [canvas, context] = makeCanvas(size);
    const across = 4;
    const courses = 8;
    const brickW = size / across;
    const courseH = size / courses;
    const mortar = Math.max(2, courseH * 0.12);
    const paintNoise = tileFbm(6, 4, random);
    const chipNoise = tileFbm(10, 3, random);

    // Mortar first, everywhere
    context.fillStyle = "rgb(178,172,160)";
    context.fillRect(0, 0, size, size);

    // Bricks, painted, with a slight per-brick tone and soft relief
    for (let row = 0; row < courses; row++) {
        const offset = row % 2 ? brickW / 2 : 0;
        for (let col = -1; col < across; col++) {
            const x = col * brickW + offset + mortar / 2;
            const y = row * courseH + mortar / 2;
            const w = brickW - mortar;
            const h = courseH - mortar;
            const tone = 222 + (random() - 0.5) * 18;
            const gradient = context.createLinearGradient(0, y, 0, y + h);
            gradient.addColorStop(0, `rgb(${tone + 10},${tone + 7},${tone - 2})`);
            gradient.addColorStop(0.18, `rgb(${tone},${tone - 3},${tone - 12})`);
            gradient.addColorStop(1, `rgb(${tone - 22},${tone - 25},${tone - 32})`);
            context.fillStyle = gradient;
            for (const wrapX of [0, size]) {
                if (x + wrapX > size || x + w + wrapX < 0) continue;
                context.fillRect(x + wrapX, y, w, h);
            }
        }
    }

    // Uneven paint coverage (multiplied in) and chips where the old red brick shows through
    const grid = Math.min(256, size);
    context.globalCompositeOperation = "multiply";
    context.drawImage(
        fieldCanvas(size, grid, (u, v) => {
            const paint = 240 + (paintNoise(u, v) - 0.5) * 30;
            return [paint, paint, paint, 255];
        }),
        0,
        0
    );
    context.globalCompositeOperation = "source-over";
    context.drawImage(
        fieldCanvas(size, grid, (u, v) => {
            const chip = chipNoise(u, v);
            return [112, 78, 62, chip > 0.78 ? Math.min(150, (chip - 0.78) * 1500) : 0];
        }),
        0,
        0
    );
    addGrain(context, size, 7, random);
    return finish(canvas);
}

/**
 * Lacquered walnut for the coffee table's top, `width` × width/2 (the top is 1.2 × 0.6 m):
 * four glued boards (each its own tone and grain), long grain along u with uneven growth rings
 * (a darker late-wood line each, stronger in some rings than others), a cathedral figure or
 * two, fine fibre streaks and pores; plus a matching roughness map (green channel, as three
 * reads it): the lacquer a little duller along the dark grain and where it's been worn
 */
export function walnutTextures(width: number, seed = 23): { map: CanvasTexture; roughness: CanvasTexture } {
    const w = Math.round(width);
    const h = Math.round(width / 2);
    const random = seededRandom(seed);
    const colour = document.createElement("canvas");
    colour.width = w;
    colour.height = h;
    const rough = document.createElement("canvas");
    rough.width = w;
    rough.height = h;
    const c = colour.getContext("2d");
    const r = rough.getContext("2d");
    if (c && r) {
        const image = c.createImageData(w, h);
        const rImage = r.createImageData(w, h);
        const data = image.data;
        const rData = rImage.data;
        // A smooth 1D value noise (for fibre streaks and ring strength)
        const table = Float32Array.from({ length: 1024 }, () => random());
        const noise1 = (x: number) => {
            const i = Math.floor(x);
            const f = x - i;
            const a = table[((i % 1024) + 1024) % 1024];
            const b = table[(((i + 1) % 1024) + 1024) % 1024];
            return a + (b - a) * f * f * (3 - 2 * f);
        };
        const BOARDS = 4;
        const boards = Array.from({ length: BOARDS }, () => ({
            tone: 0.88 + random() * 0.24,
            warm: (random() - 0.5) * 0.06,
            density: 34 + random() * 26,
            phase: random() * 10,
            waves: Array.from({ length: 3 }, () => ({ k: 0.6 + random() * 2.4, phase: random() * Math.PI * 2, amp: 0.01 + random() * 0.025 })),
            arch: random() < 0.6 ? { x: 0.2 + random() * 0.6, s: 0.12 + random() * 0.14 } : null,
        }));
        for (let y = 0; y < h; y++) {
            const v = y / h;
            const boardIndex = Math.min(BOARDS - 1, Math.floor(v * BOARDS));
            const board = boards[boardIndex];
            const local = v * BOARDS - boardIndex;
            // A hairline glue joint between boards
            const joint = Math.min(local, 1 - local) * (h / BOARDS) < 0.8 ? 0.82 : 1;
            for (let x = 0; x < w; x++) {
                const u = x / w;
                let g = local;
                for (const wave of board.waves) g += wave.amp * Math.sin(u * Math.PI * 2 * wave.k + wave.phase);
                if (board.arch) {
                    const dx = (u - board.arch.x) / board.arch.s;
                    // Rings bowing round a cathedral figure
                    g += 0.09 * Math.exp(-dx * dx) * (0.5 - Math.abs(local - 0.5));
                }
                // Uneven ring spacing: the density drifts along the board
                const rings = g * board.density + 3 * noise1(g * 6 + board.phase) + board.phase;
                const ring = rings - Math.floor(rings);
                const ringStrength = 0.4 + 0.8 * noise1(Math.floor(rings) * 1.7 + 50);
                const late = Math.exp(-Math.pow((ring - 0.78) / 0.09, 2)) * ringStrength;
                const early = 0.5 + 0.5 * Math.cos(ring * Math.PI * 2);
                const fibre = noise1(u * 3 + g * 260 + board.phase * 13) - 0.5;
                const fleck = noise1(u * 90 + g * 900) - 0.5;
                const pore = random() < 0.008 ? 0.5 : 0;
                const tone = board.tone * joint * (1 + 0.05 * early - 0.24 * late + 0.09 * fibre + 0.04 * fleck - 0.22 * pore);
                const i = (y * w + x) * 4;
                // Walnut, #4c3424 at the middle of its range, warmer or cooler per board
                data[i] = Math.max(0, Math.min(255, 78 * tone * (1 + board.warm)));
                data[i + 1] = Math.max(0, Math.min(255, 53 * tone));
                data[i + 2] = Math.max(0, Math.min(255, 37 * tone * (1 - board.warm)));
                data[i + 3] = 255;
                const wear = Math.exp(-Math.pow((u - 0.45) / 0.22, 2) - Math.pow((v - 0.55) / 0.3, 2));
                const value = Math.max(0, Math.min(255, (0.4 + 0.18 * late + 0.06 * fibre + 0.12 * wear + 0.2 * pore) * 255));
                rData[i] = rData[i + 1] = rData[i + 2] = value;
                rData[i + 3] = 255;
            }
        }
        c.putImageData(image, 0, 0);
        r.putImageData(rImage, 0, 0);
    }
    const map = new CanvasTexture(colour);
    map.colorSpace = SRGBColorSpace;
    const roughness = new CanvasTexture(rough);
    roughness.colorSpace = NoColorSpace;
    return { map, roughness };
}
