import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { BAKE_SHARED } from '../src/lib/room/bake/manifests.generated.ts';
import {
    CASHIER_LIGHT,
    FACE_UP,
    INK_SHADE,
    LIGHT_AT_REST,
    LIGHT_SHAPE,
    cashierLight,
    cashierProbes,
    decodeByte,
    inkShade,
    lightReference,
    luminance,
    meanE,
    mixLight,
    probeE,
    probeShade,
    sampleProbes,
    shapeLight,
    type LightGains,
    type ProbeGrid,
} from '../src/lib/room/cashier/light.ts';
import { CASHIER_PROBES } from '../src/lib/room/cashier/probes.generated.ts';
import { SEAT, WANDER_NODES } from '../src/lib/room/cashier/wander.ts';
import { CASHIER } from '../src/lib/room/stations.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const FACES: ReadonlyArray<readonly [number, number, number]> = [
    [1, 0, 0],
    [-1, 0, 0],
    [0, 1, 0],
    [0, -1, 0],
    [0, 0, 1],
    [0, 0, -1],
];

/** What his texture is multiplied by for a surface facing `normal`, as a luminance: the material's own arithmetic (mix(ink, probe, dial)) */
function multiplier(normal: readonly [number, number, number], colours: ArrayLike<number>, tint: readonly number[], dial: number): number {
    const rgb = [0, 1, 2].map((channel) => mixLight(inkShade(normal[1], tint[channel], INK_SHADE.low[channel], INK_SHADE.wrap), probeShade(normal, colours, channel), dial));
    return luminance(rgb[0], rgb[1], rgb[2]);
}

/** The average of that over a ball (a Fibonacci sphere of normals) */
function whole(colours: ArrayLike<number>, tint: readonly number[], dial: number): number {
    const count = 4000;
    let sum = 0;
    for (let i = 0; i < count; i++) {
        const y = 1 - (2 * (i + 0.5)) / count;
        const radius = Math.sqrt(1 - y * y);
        const angle = i * Math.PI * (3 - Math.sqrt(5));
        sum += multiplier([Math.cos(angle) * radius, y, Math.sin(angle) * radius], colours, tint, dial);
    }
    return sum / count;
}

const at = (x: number, z: number, gains: LightGains = LIGHT_AT_REST) => Array.from(cashierLight(x, z, gains, new Array<number>(18).fill(0)));

/** A made-up grid of 2 × 2 probes: every number of probe i is byte i × 60 + its own offset k */
function tinyGrid(): ProbeGrid {
    const bytes = new Uint8Array(4 * 36);
    for (let probe = 0; probe < 4; probe++) for (let k = 0; k < 36; k++) bytes[probe * 36 + k] = probe * 60 + k;
    return { origin: [10, 20], step: 2, nx: 2, nz: 2, emax: 8, stride: 36, bytes };
}

describe("the room's light on the cashier: the probes", () => {
    test('the dial is one number, 1 (raised from the plan\'s 0.6, which looked the same as the first build in the room: look QA), and the shaping is fixed', () => {
        assert.equal(CASHIER_LIGHT, 1);
        assert.deepEqual({ ...LIGHT_SHAPE }, { level: 0.6, direction: 0.12, colour: 0.5, min: 0.5, max: 1.3 });
    });

    test('a stored byte decodes to E = emax × (byte / 255)²', () => {
        assert.equal(decodeByte(0, 8), 0);
        assert.equal(decodeByte(255, 8), 8);
        assert.ok(Math.abs(decodeByte(128, 8) - 8 * (128 / 255) ** 2) < 1e-12);
        assert.ok(Math.abs(decodeByte(51, 4) - 4 * 0.04) < 1e-12);
        // The square keeps the dark end fine: one step of the byte near black is a 65,025th of the top
        assert.ok(decodeByte(1, 8) < 0.0002);
    });

    test('the shipped probes decode to their grid: 18 × 14 of 36 bytes, the room\'s own bake', () => {
        const grid = cashierProbes();
        assert.equal(grid.bytes.length, 18 * 14 * 36);
        assert.equal(grid.nx, CASHIER_PROBES.nx);
        assert.equal(grid.nz, CASHIER_PROBES.nz);
        assert.equal(grid.emax, CASHIER_PROBES.emax);
        assert.deepEqual(grid.origin, CASHIER_PROBES.origin);
        assert.equal(cashierProbes(), grid, 'decoded once');
        assert.equal(CASHIER_PROBES.bakeHash, BAKE_SHARED.bakeHash);
        // The grid covers everywhere he goes, with a probe's spacing to spare on no side he reaches
        for (const [id, [x, z]] of Object.entries(WANDER_NODES)) {
            assert.ok(x >= grid.origin[0] && x <= grid.origin[0] + (grid.nx - 1) * grid.step, `${id} x`);
            assert.ok(z >= grid.origin[1] && z <= grid.origin[1] + (grid.nz - 1) * grid.step, `${id} z`);
        }
    });

    test('a sample is the four probes round the point, blended; past the grid\'s edge it is the edge', () => {
        const grid = tinyGrid();
        const e = (byte: number) => decodeByte(byte, 8);
        const out = new Array<number>(36).fill(0);
        // On a probe: that probe
        sampleProbes(grid, 10, 20, out);
        assert.ok(Math.abs(out[5] - e(5)) < 1e-12);
        sampleProbes(grid, 12, 22, out);
        assert.ok(Math.abs(out[5] - e(3 * 60 + 5)) < 1e-12);
        // A quarter of the way along x, three quarters along z
        sampleProbes(grid, 10.5, 21.5, out);
        const by = (k: number) => 0.75 * 0.25 * e(k) + 0.25 * 0.25 * e(60 + k) + 0.75 * 0.75 * e(120 + k) + 0.25 * 0.75 * e(180 + k);
        for (const k of [0, 7, 18, 35]) assert.ok(Math.abs(out[k] - by(k)) < 1e-12, `layer ${k}`);
        // In the middle: the mean of the four
        sampleProbes(grid, 11, 21, out);
        assert.ok(Math.abs(out[0] - (e(0) + e(60) + e(120) + e(180)) / 4) < 1e-12);
        // Outside: clamped to the edge, never extrapolated
        const edge = new Array<number>(36).fill(0);
        sampleProbes(grid, -50, 20, edge);
        sampleProbes(grid, 10, 20, out);
        assert.deepEqual(edge, out);
        sampleProbes(grid, 99, 99, edge);
        sampleProbes(grid, 12, 22, out);
        assert.deepEqual(edge, out);
    });

    test('the layers go through the lightmaps\' own formula: rest + (g1 − 1)·L1·c1 + (g2 − 1)·L2·c2 + L3·(c3 − c3rest)', () => {
        const layers = new Array<number>(36).fill(0);
        // One face (+z, the fifth): rest (0.5, 0.4, 0.3), L1 0.2, L2 0.1, L3 0.05
        layers.splice(4 * 3, 3, 0.5, 0.4, 0.3);
        layers[18 + 4] = 0.2;
        layers[24 + 4] = 0.1;
        layers[30 + 4] = 0.05;
        const constants = { c1: [1, 2, 3], c2: [4, 5, 6], c3rest: [1, 1, 1] };
        const out = probeE(layers, { g1: 0.5, g2: 2, c3: [3, 1, 0] }, new Array<number>(18).fill(0), constants);
        assert.ok(Math.abs(out[12] - (0.5 + -0.5 * 0.2 * 1 + 1 * 0.1 * 4 + 0.05 * 2)) < 1e-12);
        assert.ok(Math.abs(out[13] - (0.4 + -0.5 * 0.2 * 2 + 1 * 0.1 * 5 + 0.05 * 0)) < 1e-12);
        assert.ok(Math.abs(out[14] - (0.3 + -0.5 * 0.2 * 3 + 1 * 0.1 * 6 + 0.05 * -1)) < 1e-12);
        // The other faces had nothing: nothing
        assert.deepEqual(out.slice(0, 12), new Array<number>(12).fill(0));
        // At rest the layers add nothing: E is the rest layer
        const rest = probeE(layers, { g1: 1, g2: 1, c3: constants.c3rest as [number, number, number] }, new Array<number>(18).fill(0), constants);
        assert.deepEqual(rest.slice(12, 15), [0.5, 0.4, 0.3]);
        // A light switched off cannot take a face below black
        const dark = probeE(layers, { g1: -50, g2: 1, c3: [1, 1, 1] }, new Array<number>(18).fill(0), constants);
        assert.equal(dark[14], 0);
        // The room's own constants are the lightmaps'
        assert.deepEqual(LIGHT_AT_REST, { g1: 1, g2: 1, c3: BAKE_SHARED.constants.c3rest });
    });
});

describe("the room's light on the cashier: the shaping", () => {
    test('at the stand post, the room at rest, a face looking up is exactly 1: at the counter he looks as he did', () => {
        const colours = at(CASHIER.standPost[0], CASHIER.standPost[1]);
        const up = luminance(colours[FACE_UP * 3], colours[FACE_UP * 3 + 1], colours[FACE_UP * 3 + 2]);
        assert.ok(Math.abs(up - 1) < 1e-6, `${up}`);
        // …whatever the dial: mixed with the ink's 1, it is 1
        for (const dial of [0, 0.3, 0.6, 1]) assert.ok(Math.abs(multiplier([0, 1, 0], colours, INK_SHADE.stand, dial) - 1) < 1e-6);
        const reference = lightReference(cashierProbes());
        assert.ok(reference.k > 0.8 && reference.k < 0.95, `K ${reference.k}`);
        assert.ok(reference.m0 > 0.5 && reference.m0 < 1, `M0 ${reference.m0}`);
    });

    test('the look in numbers, at the dial\'s 0.6: within 0.04 of the plan\'s table at eight places', () => {
        // Up, down, +x, −x, +z, −z, whole (the average over a ball): the second plan's section 3.5
        const table: Array<[string, readonly [number, number], readonly number[], number[]]> = [
            ['the stand post', CASHIER.standPost, INK_SHADE.stand, [1.0, 0.71, 0.81, 0.83, 0.85, 0.85, 0.84]],
            ['the room post', CASHIER.roomPost, INK_SHADE.room, [0.96, 0.7, 0.78, 0.83, 0.8, 0.84, 0.82]],
            ['the aisle', WANDER_NODES.A, INK_SHADE.room, [0.83, 0.64, 0.73, 0.77, 0.7, 0.76, 0.74]],
            ['the stereo stop', WANDER_NODES.ST, INK_SHADE.room, [0.91, 0.67, 0.77, 0.81, 0.71, 0.78, 0.77]],
            ['the TV stop', WANDER_NODES.TV, INK_SHADE.room, [0.83, 0.72, 0.82, 0.77, 0.76, 0.82, 0.79]],
            // (the plan's crate stop was 0.18 m nearer the pallet: the light is the same to two decimals)
            ['the crate stop', [3.35, -0.5], INK_SHADE.room, [0.83, 0.62, 0.64, 0.72, 0.74, 0.73, 0.71]],
            ['right of the table', WANDER_NODES.D, INK_SHADE.room, [0.74, 0.58, 0.68, 0.66, 0.65, 0.69, 0.67]],
            ['the couch seat', [SEAT.x, SEAT.z], INK_SHADE.room, [0.69, 0.55, 0.63, 0.6, 0.61, 0.63, 0.62]],
        ];
        const order = [2, 3, 0, 1, 4, 5];
        for (const [place, [x, z], tint, expected] of table) {
            const colours = at(x, z);
            const measured = [...order.map((face) => multiplier(FACES[face], colours, tint, 0.6)), whole(colours, tint, 0.6)];
            measured.forEach((value, i) => assert.ok(Math.abs(value - expected[i]) <= 0.04, `${place}, column ${i}: ${value.toFixed(3)} against the plan's ${expected[i]}`));
        }
    });

    test('the room\'s level comes through: he is dimmer on the couch than at the counter, and keeps his colours', () => {
        const stand = whole(at(...CASHIER.standPost), INK_SHADE.stand, CASHIER_LIGHT);
        const couch = whole(at(SEAT.x, SEAT.z), INK_SHADE.room, CASHIER_LIGHT);
        assert.ok(couch < stand - 0.15 && couch > stand - 0.3, `stand ${stand.toFixed(3)}, couch ${couch.toFixed(3)}`);
        // At the counter, the room post and the aisle no face is tinted far from neutral: every channel within 12 % of the
        // face's luminance. Toward the television (the stereo stop, the TV, the crate) the faces that look at the set carry
        // its blue, up to half as much again in the blue channel before the dial mixes it with the ink
        const cast = (x: number, z: number): [number, number] => {
            const colours = at(x, z);
            let low = Infinity;
            let high = 0;
            for (let face = 0; face < 6; face++) {
                const lum = luminance(colours[face * 3], colours[face * 3 + 1], colours[face * 3 + 2]);
                for (let k = 0; k < 3; k++) {
                    low = Math.min(low, colours[face * 3 + k] / lum);
                    high = Math.max(high, colours[face * 3 + k] / lum);
                }
            }
            return [low, high];
        };
        for (const id of ['S', 'W', 'R', 'A', 'X'] as const) {
            const [low, high] = cast(...WANDER_NODES[id]);
            assert.ok(low > 0.88 && high < 1.12, `${id}: ${low.toFixed(2)} to ${high.toFixed(2)}`);
        }
        for (const [id, [x, z]] of Object.entries(WANDER_NODES)) {
            const [low, high] = cast(x, z);
            assert.ok(low > 0.75 && high < 1.6, `${id}: ${low.toFixed(2)} to ${high.toFixed(2)}`);
        }
        const [, tv] = cast(...WANDER_NODES.TV);
        assert.ok(tv > 1.3, 'the television\'s blue is there at its stop');
    });

    test('the clamps hold everywhere on the grid, in every state of the lights', () => {
        const grid = cashierProbes();
        const states: LightGains[] = [
            LIGHT_AT_REST,
            { g1: 0, g2: 1, c3: LIGHT_AT_REST.c3 },
            { g1: 1.2, g2: 1.5, c3: LIGHT_AT_REST.c3 },
            { g1: 1, g2: 0, c3: [0, 0, 0] },
            { g1: 1, g2: 1, c3: [0.2, 0.6, 3.5] },
            { g1: 1, g2: 1, c3: [3, 3, 3] },
        ];
        for (const gains of states) {
            for (let iz = 0; iz < grid.nz; iz++) {
                for (let ix = 0; ix < grid.nx; ix++) {
                    const colours = at(grid.origin[0] + ix * grid.step + 0.21, grid.origin[1] + iz * grid.step + 0.13, gains);
                    for (let face = 0; face < 6; face++) {
                        const [r, g, b] = colours.slice(face * 3, face * 3 + 3);
                        assert.ok(Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b));
                        assert.ok(Math.max(r, g, b) <= LIGHT_SHAPE.max + 1e-9, `over the top at probe ${ix},${iz}`);
                        // (a face pulled down from over the top by a strong colour may then sit under the floor of luminance only if it was raised back: the floor is applied last)
                        assert.ok(luminance(r, g, b) >= LIGHT_SHAPE.min - 1e-9, `under the floor at probe ${ix},${iz}`);
                    }
                }
            }
        }
    });

    test('shaping by hand: level by 0.6, direction by 0.12, colour by 0.5', () => {
        // Six equal grey faces at the reference level: all 1 × K
        const flat = new Array<number>(18).fill(0.5);
        const even = shapeLight(flat, 0.5, 1, new Array<number>(18).fill(0));
        for (const value of even) assert.ok(Math.abs(value - 1) < 1e-9);
        // Half the light: 0.5^0.6 = 0.66, not 0.5
        const dim = shapeLight(new Array<number>(18).fill(0.25), 0.5, 1, new Array<number>(18).fill(0));
        assert.ok(Math.abs(dim[0] - Math.pow(0.5, 0.6)) < 1e-9);
        // One face five times the others (top to side, as in the room): it comes out 5^0.12 = 1.21 times them, not 5
        const top = new Array<number>(18).fill(0.2);
        top.splice(FACE_UP * 3, 3, 1, 1, 1);
        const shaped = shapeLight(top, meanE(top), 1, new Array<number>(18).fill(0));
        assert.ok(Math.abs(shaped[FACE_UP * 3] / shaped[0] - Math.pow(5, 0.12)) < 1e-9);
        // A coloured face keeps half its cast: channels (4, 1, 1)/lum → the square root of each ratio
        const cast = new Array<number>(18).fill(0.5);
        cast.splice(0, 3, 2, 0.5, 0.5);
        const tinted = shapeLight(cast, meanE(cast), 1, new Array<number>(18).fill(0));
        assert.ok(Math.abs(tinted[0] / tinted[1] - 2) < 1e-9, 'four times the red reads as twice');
        // The limits: nothing over 1.3, no face under 0.5
        const bright = shapeLight(new Array<number>(18).fill(40), 0.5, 1, new Array<number>(18).fill(0));
        assert.ok(Math.abs(Math.max(...bright) - 1.3) < 1e-9);
        const black = shapeLight(new Array<number>(18).fill(0), 0.5, 1, new Array<number>(18).fill(0));
        for (let face = 0; face < 6; face++) assert.ok(Math.abs(luminance(black[face * 3], black[face * 3 + 1], black[face * 3 + 2]) - 0.5) < 1e-6);
    });

    test('the lights\' live states move him as they move the room: the failing tube dims him at his room post, the stereo\'s display colours him at the stereo', () => {
        const [x, z] = CASHIER.roomPost;
        const rest = whole(at(x, z), INK_SHADE.room, CASHIER_LIGHT);
        const stutter = whole(at(x, z, { g1: 0.25, g2: 1, c3: LIGHT_AT_REST.c3 }), INK_SHADE.room, CASHIER_LIGHT);
        assert.ok(stutter < rest - 0.02 && stutter > rest * 0.75, `rest ${rest.toFixed(3)}, stutter ${stutter.toFixed(3)}`);
        // The third light (the wall screen by the stereo, whose colour changes): strongest on him at the stereo stop, weak at the counter
        const screen: LightGains = { g1: 1, g2: 1, c3: [0.3, 0.8, 3] };
        const moved = (x: number, z: number) => {
            const calm = at(x, z);
            const lit = at(x, z, screen);
            return Math.max(...calm.map((value, k) => Math.abs(lit[k] - value)));
        };
        const atStereo = moved(...WANDER_NODES.ST);
        const atStand = moved(...CASHIER.standPost);
        assert.ok(atStereo > 0.1, `the stereo stop: ${atStereo.toFixed(3)}`);
        assert.ok(atStand < 0.06 && atStand < atStereo / 2, `the stand post: ${atStand.toFixed(3)}`);
        // …and with every light at rest, asking twice gives the same six colours
        assert.deepEqual(at(...WANDER_NODES.ST), at(...WANDER_NODES.ST));
    });
});

describe("the room's light on the cashier: the material's arithmetic", () => {
    test('the dial at 0 is the first build\'s shading exactly: the probes do not enter', () => {
        const wild = new Array<number>(18).fill(9);
        for (const ny of [-1, -0.5, 0, 0.3, 1]) {
            for (let channel = 0; channel < 3; channel++) {
                const ink = inkShade(ny, INK_SHADE.room[channel], INK_SHADE.low[channel], INK_SHADE.wrap);
                const normal: [number, number, number] = [Math.sqrt(1 - ny * ny), ny, 0];
                assert.equal(mixLight(ink, probeShade(normal, wild, channel), 0), ink);
            }
        }
        // The ink shading's own numbers: up 1, sideways 0.86, down 0.72 (of the tint)
        assert.equal(inkShade(1, 1, 0.72, 0.9), 1);
        assert.ok(Math.abs(inkShade(0, 1, 0.72, 0.9) - 0.86) < 1e-12);
        assert.equal(inkShade(-1, 1, 0.72, 0.9), 0.72);
        assert.deepEqual([...INK_SHADE.low], [0.74, 0.72, 0.7]);
        assert.equal(INK_SHADE.wrap, 0.9);
    });

    test('at 1 it is the room\'s light alone, and a normal picks its three faces by its squared parts', () => {
        const colours = Array.from({ length: 18 }, (_, i) => i + 1);
        for (let face = 0; face < 6; face++) for (let channel = 0; channel < 3; channel++) assert.equal(probeShade(FACES[face], colours, channel), colours[face * 3 + channel]);
        // A diagonal: a third of each of the three faces it leans toward (the weights sum to one for any unit normal)
        const d = 1 / Math.sqrt(3);
        assert.ok(Math.abs(probeShade([d, d, -d], colours, 0) - (colours[0] + colours[6] + colours[15]) / 3) < 1e-9);
        assert.equal(mixLight(0.3, 0.9, 1), 0.9);
        assert.ok(Math.abs(mixLight(0.3, 0.9, 0.6) - 0.66) < 1e-12);
    });

    test('the shader is that arithmetic, costs no texture and no draw call, and keeps the grade correction last', () => {
        const material = fs.readFileSync(path.join(ROOT, 'src/components/room/cashier/material.ts'), 'utf8');
        assert.match(material, /uniform vec3 uCashierProbe\[ 6 \];/);
        assert.match(material, /uniform float uCashierLight;/);
        // The ink term still reads the interpolated normal's y, as the first build did (so 0 changes nothing by a bit)
        assert.match(material, /smoothstep\( -uCashierWrap, uCashierWrap, vCashierN\.y \)/);
        assert.match(material, /diffuseColor\.rgb \*= mix\( cashierInk, cashierRoom, uCashierLight \);/);
        // …and the High look's grade is undone after it, last
        const mixAt = material.indexOf('mix( cashierInk, cashierRoom, uCashierLight )');
        const ungradeAt = material.indexOf('diffuseColor.rgb = cashierUngrade(');
        assert.ok(mixAt > 0 && ungradeAt > mixAt);
        // No sampler was added for it
        assert.ok(!/uniform sampler\w+ uCashier/.test(material));
        // The uniforms start at the dial and at white (the scene writes the six colours)
        assert.match(material, /uCashierLight: \{ value: CASHIER_LIGHT \}/);
    });
});
