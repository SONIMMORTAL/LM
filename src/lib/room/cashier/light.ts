/**
 * The room's light on the cashier: the baked probes (probes.generated, 252 of them on a 0.5 m
 * grid at chest height, six directions each) sampled where he stands, with the room's live light
 * states applied as the lightmaps apply them, and shaped into six colours his ink material mixes
 * into his shading (cashier/material: +x, −x, up, down, +z, −z). Pure: no three, no DOM.
 *
 * Why "shaped": the room's real light is five times brighter from above than from the side and
 * falls to under half at the couch. Put on him as it is, his inked drawing would go muddy. So the
 * level, the direction and the colour each come through by a fixed part (SHAPE), and one dial,
 * CASHIER_LIGHT, mixes the result with the flat ink shading he had: 0 is the first build's picture
 * exactly. At the stand post the up face is exactly 1 whatever the dial says, so at the counter he
 * looks as he always did.
 *
 * Imported only by the cashier's own lazy code (the probes are 12 KB of base64): never by anything
 * the room loads first.
 */

import { BAKE_SHARED } from "../bake/manifests.generated.ts";
import { CASHIER } from "../stations.ts";
import { CASHIER_PROBES } from "./probes.generated.ts";

/**
 * THE DIAL: how much of the room's light he takes, 0…1. 0 is his flat ink shading (the first
 * build's picture, bit for bit); 1 is the shaped room light alone. Shipped at 1: at the plan's 0.6
 * the room's light on him could not be told from the first build's picture from the visitor's own
 * camera (look QA, second build: 1 to 7 levels of 255 changed, the couch alone just visible), and
 * the owner asked to see it. Every limit of the shaping (LIGHT_SHAPE) still holds at 1: the tee
 * stays white, a dim corner never makes him a silhouette, colour casts are halved.
 */
export const CASHIER_LIGHT: number = 1;

/** Fixed shaping, not dials: how much of the room's level, of its direction and of its colour comes through, and the limits */
export const LIGHT_SHAPE = {
    /** Exponent on the place's mean light against the stand post's: 1 would be physical, 0 flat */
    level: 0.6,
    /** Exponent on a face's light against the place's mean: physical light is 5:1 top to side, ink is 1:0.86 */
    direction: 0.12,
    /** Exponent on a face's colour (its channels over its luminance): 0.5 halves a colour cast */
    colour: 0.5,
    /** A face's luminance is never under this, and no channel over this (the side facing the TV, a metre away) */
    min: 0.5,
    max: 1.3,
} as const;

/**
 * The ink shading's own numbers (cashier/material's uniforms are made from these): a face looking
 * down is `low` of one looking up, blended by the normal's y over ±`wrap`; and the whole of him is
 * tinted `room` away from the counter (where the first build matched him to the room's level) and
 * `stand` behind it.
 */
export const INK_SHADE = {
    low: [0.74, 0.72, 0.7],
    wrap: 0.9,
    stand: [1, 1, 1],
    room: [0.9 * 0.96, 0.9 * 0.98, 0.9],
} as const;

const LUMA = [0.2126, 0.7152, 0.0722] as const;

export function luminance(r: number, g: number, b: number): number {
    return r * LUMA[0] + g * LUMA[1] + b * LUMA[2];
}

export interface ProbeGrid {
    origin: readonly [number, number];
    step: number;
    nx: number;
    nz: number;
    emax: number;
    /** Bytes a probe: 18 of rest (six faces of r, g, b), then six each of L1, L2, L3 */
    stride: number;
    bytes: Uint8Array;
}

/** The live light states, as the lightmaps' shared uniforms hold them: the failing tube's gain, the pendant's, the wall screen's colour */
export interface LightGains {
    g1: number;
    g2: number;
    c3: readonly [number, number, number];
}

export interface LightConstants {
    c1: readonly number[];
    c2: readonly number[];
    c3rest: readonly number[];
}

/** The room at rest: what Low draws, and any tier with the dynamic layers off */
export const LIGHT_AT_REST: LightGains = { g1: 1, g2: 1, c3: BAKE_SHARED.constants.c3rest as unknown as [number, number, number] };

/** One stored byte back to E ("what a white wall facing that way shows") */
export function decodeByte(byte: number, emax: number): number {
    return (emax * byte * byte) / 65025;
}

function fromBase64(text: string): Uint8Array {
    const binary = atob(text);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
}

let shipped: ProbeGrid | null = null;

/** The shipped probes, decoded once */
export function cashierProbes(): ProbeGrid {
    if (!shipped) {
        const bytes = fromBase64(CASHIER_PROBES.data);
        const { nx, nz, stride } = CASHIER_PROBES;
        if (bytes.length !== nx * nz * stride) throw new Error(`the cashier's probes are ${bytes.length} bytes, not ${nx * nz * stride}`);
        shipped = { origin: CASHIER_PROBES.origin, step: CASHIER_PROBES.step, nx, nz, emax: CASHIER_PROBES.emax, stride, bytes };
    }
    return shipped;
}

/**
 * The probes' layers at (x, z), blended from the four probes round it (clamped to the grid's
 * edge): `out` gets `stride` numbers of E, in the stored order.
 */
export function sampleProbes(grid: ProbeGrid, x: number, z: number, out: Float32Array | number[]): Float32Array | number[] {
    const fx = Math.min(grid.nx - 1, Math.max(0, (x - grid.origin[0]) / grid.step));
    const fz = Math.min(grid.nz - 1, Math.max(0, (z - grid.origin[1]) / grid.step));
    const ix = Math.min(grid.nx - 2, Math.floor(fx));
    const iz = Math.min(grid.nz - 2, Math.floor(fz));
    const tx = fx - ix;
    const tz = fz - iz;
    const { stride, bytes, emax } = grid;
    const a = (iz * grid.nx + ix) * stride;
    const b = a + stride;
    const c = a + grid.nx * stride;
    const d = c + stride;
    const wa = (1 - tx) * (1 - tz);
    const wb = tx * (1 - tz);
    const wc = (1 - tx) * tz;
    const wd = tx * tz;
    for (let k = 0; k < stride; k++) {
        out[k] = wa * decodeByte(bytes[a + k], emax) + wb * decodeByte(bytes[b + k], emax) + wc * decodeByte(bytes[c + k], emax) + wd * decodeByte(bytes[d + k], emax);
    }
    return out;
}

/**
 * The lightmaps' own formula on a probe's layers: six E colours (18 numbers: r, g, b a face).
 *   E = rest + (g1 − 1) · L1 · c1 + (g2 − 1) · L2 · c2 + L3 · (c3 − c3rest)
 */
export function probeE(layers: ArrayLike<number>, gains: LightGains, out: Float32Array | number[], constants: LightConstants = BAKE_SHARED.constants): Float32Array | number[] {
    for (let face = 0; face < 6; face++) {
        const l1 = layers[18 + face] * (gains.g1 - 1);
        const l2 = layers[24 + face] * (gains.g2 - 1);
        const l3 = layers[30 + face];
        for (let k = 0; k < 3; k++) {
            out[face * 3 + k] = Math.max(0, layers[face * 3 + k] + l1 * constants.c1[k] + l2 * constants.c2[k] + l3 * (gains.c3[k] - constants.c3rest[k]));
        }
    }
    return out;
}

/** The mean luminance of six E colours */
export function meanE(e: ArrayLike<number>): number {
    let sum = 0;
    for (let face = 0; face < 6; face++) sum += luminance(e[face * 3], e[face * 3 + 1], e[face * 3 + 2]);
    return sum / 6;
}

/**
 * Six E colours into the six colours his material uses. `m0` is the mean light at the stand post
 * and `k` the scale that makes the stand post's up face 1 (lightReference).
 */
export function shapeLight(e: ArrayLike<number>, m0: number, k: number, out: Float32Array | number[]): Float32Array | number[] {
    const mean = Math.max(meanE(e), 1e-4);
    const level = k * Math.pow(mean / m0, LIGHT_SHAPE.level);
    for (let face = 0; face < 6; face++) {
        const at = face * 3;
        const lum = Math.max(luminance(e[at], e[at + 1], e[at + 2]), 1e-4);
        const scalar = level * Math.pow(lum / mean, LIGHT_SHAPE.direction);
        let r = scalar * Math.pow(Math.max(e[at], 1e-4) / lum, LIGHT_SHAPE.colour);
        let g = scalar * Math.pow(Math.max(e[at + 1], 1e-4) / lum, LIGHT_SHAPE.colour);
        let b = scalar * Math.pow(Math.max(e[at + 2], 1e-4) / lum, LIGHT_SHAPE.colour);
        const top = Math.max(r, g, b);
        if (top > LIGHT_SHAPE.max) {
            const down = LIGHT_SHAPE.max / top;
            r *= down;
            g *= down;
            b *= down;
        }
        const low = luminance(r, g, b);
        if (low < LIGHT_SHAPE.min) {
            const up = LIGHT_SHAPE.min / low;
            r *= up;
            g *= up;
            b *= up;
        }
        out[at] = r;
        out[at + 1] = g;
        out[at + 2] = b;
    }
    return out;
}

export interface LightReference {
    /** The mean light at the stand post, the room at rest */
    m0: number;
    /** What makes the stand post's up face exactly 1 */
    k: number;
}

/** Index of the up face in the probes' order (+x, −x, +y, −y, +z, −z) */
export const FACE_UP = 2;

/** The reference a grid is shaped against: its light at the stand post, the room at rest */
export function lightReference(grid: ProbeGrid, post: readonly [number, number] = CASHIER.standPost): LightReference {
    const layers = sampleProbes(grid, post[0], post[1], new Array<number>(grid.stride).fill(0));
    const e = probeE(layers, LIGHT_AT_REST, new Array<number>(18).fill(0));
    const m0 = meanE(e);
    const unit = shapeLight(e, m0, 1, new Array<number>(18).fill(0));
    return { m0, k: 1 / luminance(unit[FACE_UP * 3], unit[FACE_UP * 3 + 1], unit[FACE_UP * 3 + 2]) };
}

let reference: LightReference | null = null;
const layerScratch = new Float32Array(36);
const eScratch = new Float32Array(18);

/**
 * The six colours for where he stands, from the shipped probes: 18 numbers into `out` (r, g, b
 * for +x, −x, up, down, +z, −z). About 300 float operations; the scene calls it only when he has
 * moved or a light has changed.
 */
export function cashierLight(x: number, z: number, gains: LightGains, out: Float32Array | number[]): Float32Array | number[] {
    const grid = cashierProbes();
    reference ??= lightReference(grid);
    sampleProbes(grid, x, z, layerScratch);
    probeE(layerScratch, gains, eScratch);
    return shapeLight(eScratch, reference.m0, reference.k, out);
}

// ── The same arithmetic as the material's fragment shader, for the tests and the report ──

/** The ink material's flat shading for a surface whose normal has this y: tint × mix(low, 1, smoothstep(−wrap, wrap, ny)), one channel */
export function inkShade(ny: number, tint: number, low: number, wrap: number): number {
    const t = Math.min(1, Math.max(0, (ny + wrap) / (2 * wrap)));
    const smooth = t * t * (3 - 2 * t);
    return tint * (low + (1 - low) * smooth);
}

/** The probe term of the material for a unit normal: the six colours weighted by the normal's squared parts, one channel (0 r, 1 g, 2 b) */
export function probeShade(normal: readonly [number, number, number], colours: ArrayLike<number>, channel: number): number {
    const [nx, ny, nz] = normal;
    return nx * nx * colours[(nx >= 0 ? 0 : 1) * 3 + channel] + ny * ny * colours[(ny >= 0 ? 2 : 3) * 3 + channel] + nz * nz * colours[(nz >= 0 ? 4 : 5) * 3 + channel];
}

/** What the material multiplies his texture by: mix(ink, probe, dial) */
export function mixLight(ink: number, probe: number, dial: number): number {
    return ink * (1 - dial) + probe * dial;
}
