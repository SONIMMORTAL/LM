"use client";
"use no memo";

import { BoxGeometry, BufferGeometry, CatmullRomCurve3, CylinderGeometry, Float32BufferAttribute, Matrix4, SphereGeometry, TubeGeometry, Vector3 } from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { RACK_RAIL } from "@/lib/room/stations";
import { TAG_SIZE } from "../textures/tag-atlas";

/**
 * The rack's hardware, as geometry in a garment's hook frame (metres; origin at the top of the
 * hook where it sits on the rail, +y up, the garment's front +z, the hanger bar along x):
 *  - a contoured wooden hanger, built at unit span (x −0.5…0.5) and stretched per garment to
 *    its shoulders: arms that slope and wrap back round the body, thin at the neck, fuller at
 *    the shoulder ends, with rounded tips
 *  - a clip hanger (shorts): a flat bar, unit span, with two chrome clips (one geometry)
 *  - the chrome hook (in the hanger set below): a 5.2 mm wire up from the hanger's middle,
 *    curling over the cable, with a collar where it enters the wood; it turns with the hanger
 *  - the swing tag: a kraft card on a string, its own frame at the tie point (aPart: 0 front,
 *    1 back, 2 string)
 *  - `hangerSetGeometry`: what the cable rail hangs, as one instanced geometry: a chrome hook
 *    sized for a thin cable (its curl rests on the cable, the frame's origin at that contact),
 *    both hangers and the price tag, marked by `aVariant` (0 the hook, 1 the contoured bar, 2 the
 *    clip bar and its clips, 3 the tag) and `aMetal`; the prop shader keeps the instance's own
 *    hanger, stretches the bar to the instance's span, leaves the hook its real size and hangs
 *    the tag at the neck
 */

const HOOK_DROP = RACK_RAIL.hookDrop;
/** The bar's middle sits this far under the hook top (the shoulder line, HOOK_DROP, at its top) */
export const HANGER_CENTRE_Y = -HOOK_DROP - 0.008;

const superellipse = (value: number, power: number) => Math.sign(value) * Math.abs(value) ** (2 / power);

interface SweepProfile {
    /** Centre of the cross-section at s (−1…1 along the bar) */
    centre: (s: number) => [number, number, number];
    /** Half height (y) and half depth (z) at s */
    half: (s: number) => [number, number];
    /** Rings along the bar and points round each ring */
    rings: number;
    around: number;
    /** Superellipse power of the section (2 an ellipse, higher squarer) */
    power: number;
    /** Length of the rounded tip beyond s = ±1, in the same units as x */
    tip: number;
}

/** A bar swept along x with rounded tips; smooth normals; u along the bar for the grain */
function sweep(profile: SweepProfile): BufferGeometry {
    const { rings, around, power, tip } = profile;
    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];
    // Ring stations: tip cap rings, the body, the other tip
    const stations: Array<{ s: number; scale: number; extra: number }> = [];
    const capRings = 5;
    for (let k = capRings; k >= 1; k--) {
        const t = k / (capRings + 1);
        stations.push({ s: -1, scale: Math.sqrt(1 - t * t), extra: -tip * t });
    }
    for (let i = 0; i <= rings; i++) stations.push({ s: -1 + (2 * i) / rings, scale: 1, extra: 0 });
    for (let k = 1; k <= capRings; k++) {
        const t = k / (capRings + 1);
        stations.push({ s: 1, scale: Math.sqrt(1 - t * t), extra: tip * t });
    }
    const length = stations.length;
    stations.forEach((station, j) => {
        const [cx, cy, cz] = profile.centre(station.s);
        const [hy, hz] = profile.half(station.s);
        for (let i = 0; i <= around; i++) {
            const phi = (i / around) * Math.PI * 2;
            const y = superellipse(Math.sin(phi), power) * hy * station.scale;
            const z = superellipse(Math.cos(phi), power) * hz * station.scale;
            positions.push(cx + station.extra, cy + y, cz + z);
            uvs.push(j / (length - 1), i / around);
        }
    });
    const row = around + 1;
    for (let j = 0; j < length - 1; j++) {
        for (let i = 0; i < around; i++) {
            const a = j * row + i;
            const b = a + 1;
            const c = a + row;
            const d = c + 1;
            indices.push(a, c, b, b, c, d);
        }
    }
    // Close the tips with a fan to their middle
    const tipPoint = (index: number, sign: number) => {
        const [cx, cy, cz] = profile.centre(sign);
        positions.push(cx + sign * tip, cy, cz);
        uvs.push(index === 0 ? 0 : 1, 0.5);
        return positions.length / 3 - 1;
    };
    const first = tipPoint(0, -1);
    for (let i = 0; i < around; i++) indices.push(first, i, i + 1);
    const last = tipPoint(1, 1);
    const lastRing = (length - 1) * row;
    for (let i = 0; i < around; i++) indices.push(last, lastRing + i + 1, lastRing + i);

    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
    geometry.setAttribute("uv", new Float32BufferAttribute(uvs, 2));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    return geometry;
}

/** The contoured hanger at unit span; scale x by the garment's span. `low`: fewer facets */
export function contouredHangerGeometry(low = false): BufferGeometry {
    return sweep({
        rings: low ? 14 : 22,
        around: low ? 7 : 10,
        power: 2.6,
        // In unit span the tips are 0.5 from the middle; a 40 cm hanger scales this by 0.4
        tip: 0.03,
        centre: (s) => {
            const a = Math.abs(s);
            // Arms slope down from the neck and wrap back round the body
            return [s * 0.5, HANGER_CENTRE_Y - 0.046 * a ** 1.7, -0.009 * a * a];
        },
        half: (s) => {
            const a = Math.abs(s);
            const shoulder = Math.min(1, Math.max(0, (a - 0.35) / 0.5));
            const ease = shoulder * shoulder * (3 - 2 * shoulder);
            return [0.0085 + 0.0035 * ease, 0.0055 + 0.0055 * ease];
        },
    });
}

/** A clip hanger's flat bar at unit span */
function clipBarGeometry(): BufferGeometry {
    return sweep({
        rings: 6,
        around: 8,
        power: 5,
        tip: 0.025,
        centre: (s) => [s * 0.5, HANGER_CENTRE_Y, 0],
        half: () => [0.011, 0.006],
    });
}

/** The two spring clips of a clip hanger, at unit span (they sit at ±0.4 of it) */
function clipsGeometry(): BufferGeometry {
    const parts: BufferGeometry[] = [];
    for (const side of [-1, 1]) {
        const x = side * 0.4;
        // The jaws: two thin plates hanging under the bar, and the spring ring that holds them
        for (const z of [-0.0042, 0.0042]) {
            const plate = new BoxGeometry(0.07, 0.034, 0.0014);
            plate.applyMatrix4(new Matrix4().makeTranslation(x, HANGER_CENTRE_Y - 0.03, z));
            parts.push(plate.toNonIndexed());
            plate.dispose();
        }
        const ring = new CylinderGeometry(0.0055, 0.0055, 0.014, 10, 1, true);
        ring.applyMatrix4(new Matrix4().makeRotationX(Math.PI / 2).setPosition(x, HANGER_CENTRE_Y - 0.014, 0));
        parts.push(ring.toNonIndexed());
        ring.dispose();
    }
    const merged = mergeGeometries(parts.map((part) => stripToBasics(part)));
    parts.forEach((part) => part.dispose());
    if (!merged) throw new Error("clips geometry");
    return merged;
}

/**
 * A clip hanger (shorts): the wooden bar and its two chrome clips as one geometry, at unit
 * span; `aMetal` marks the clips so the prop shader draws them as chrome (one draw call)
 */
export function clipHangerGeometry(): BufferGeometry {
    const bar = clipBarGeometry().toNonIndexed();
    const clips = clipsGeometry();
    const withMetal = (geometry: BufferGeometry, metal: number) => {
        const out = stripToBasics(geometry);
        out.setAttribute("aMetal", new Float32BufferAttribute(new Array(geometry.getAttribute("position").count).fill(metal), 1));
        return out;
    };
    const merged = mergeGeometries([withMetal(bar, 0), withMetal(clips, 1)]);
    bar.dispose();
    clips.dispose();
    if (!merged) throw new Error("clip hanger geometry");
    return merged;
}

function stripToBasics(geometry: BufferGeometry): BufferGeometry {
    const out = new BufferGeometry();
    out.setAttribute("position", geometry.getAttribute("position"));
    out.setAttribute("normal", geometry.getAttribute("normal"));
    out.setAttribute("uv", geometry.getAttribute("uv"));
    const metal = geometry.getAttribute("aMetal");
    if (metal) out.setAttribute("aMetal", metal);
    return out;
}

// ── The cable rail's hanger set ────────────────────────────────────────────────

/** The cable hook's curl: radius to the wire's centre, and the wire's radius */
export const CABLE_HOOK = { curl: 0.0115, wire: 0.0026 } as const;
/**
 * The hook's shank (and so the hanger and the garment) sits this far along the hanger's −x from
 * the point where the curl rests on the cable: a hanger hook's curl is beside its shank
 */
export const HOOK_SHIFT = CABLE_HOOK.curl;

/** The hook in the hook frame: the origin is where the curl's inside rests on the cable's top */
function cableHookGeometry(low: boolean): BufferGeometry {
    const { curl, wire } = CABLE_HOOK;
    const cy = wire - curl;
    const points: Vector3[] = [new Vector3(-curl, HANGER_CENTRE_Y + 0.004, 0), new Vector3(-curl, (HANGER_CENTRE_Y + cy) / 2, 0)];
    const steps = 12;
    for (let k = 0; k <= steps; k++) {
        const theta = Math.PI - (k / steps) * (Math.PI + 0.95);
        points.push(new Vector3(curl * Math.cos(theta), cy + curl * Math.sin(theta), 0));
    }
    const curve = new CatmullRomCurve3(points, false, "centripetal");
    // Low: 18 × 5 facets, which keeps the overview under Low's triangle budget with all 21 hooks in view
    const tube = new TubeGeometry(curve, low ? 18 : 40, wire, low ? 5 : 8, false);
    // The tip's rounded end, and the collar where the shank enters the wood
    const tipPoint = points[points.length - 1];
    const tip = new SphereGeometry(wire, low ? 6 : 8, low ? 4 : 6);
    tip.translate(tipPoint.x, tipPoint.y, tipPoint.z);
    const collar = new CylinderGeometry(0.0052, 0.0062, 0.009, low ? 10 : 14, 1);
    collar.translate(-curl, HANGER_CENTRE_Y + 0.011, 0);
    const parts = [tube, tip, collar].map((part) => stripToBasics(part.index ? part.toNonIndexed() : part));
    const merged = mergeGeometries(parts);
    tube.dispose();
    tip.dispose();
    collar.dispose();
    if (!merged) throw new Error("cable hook geometry");
    return merged;
}

function tagged(geometry: BufferGeometry, variant: number, metal: number | null): BufferGeometry {
    const source = geometry.index ? geometry.toNonIndexed() : geometry;
    const out = stripToBasics(source);
    const count = out.getAttribute("position").count;
    out.setAttribute("aVariant", new Float32BufferAttribute(new Array(count).fill(variant), 1));
    if (metal !== null) out.setAttribute("aMetal", new Float32BufferAttribute(new Array(count).fill(metal), 1));
    const part = source.getAttribute("aPart");
    out.setAttribute("aPart", part ? part.clone() : new Float32BufferAttribute(new Array(count).fill(-1), 1));
    return out;
}

/**
 * Hook + contoured hanger + clip hanger + price tag in one geometry (see the header): the bars
 * at unit span centred on x = 0 (the shader stretches them and moves them under the shank), the
 * tag in its own frame at its tie (the shader turns it and puts it at the neck)
 */
export function hangerSetGeometry(low = false): BufferGeometry {
    const hook = cableHookGeometry(low);
    const contoured = contouredHangerGeometry(low);
    const clips = clipHangerGeometry();
    const tag = tagGeometry();
    const parts = [tagged(hook, 0, 1), tagged(contoured, 1, 0), tagged(clips, 2, null), tagged(tag, 3, 0)];
    const merged = mergeGeometries(parts);
    hook.dispose();
    contoured.dispose();
    clips.dispose();
    tag.dispose();
    if (!merged) throw new Error("hanger set geometry");
    merged.computeBoundingSphere();
    return merged;
}

/**
 * The swing tag in its own frame: origin at the tie on the hanger, the string down to the
 * card's hole, the card hanging under it facing +z (its back faces −z)
 */
export function tagGeometry(): BufferGeometry {
    const { width, height, string } = TAG_SIZE;
    const positions: number[] = [];
    const normals: number[] = [];
    const uvs: number[] = [];
    const parts: number[] = [];
    const quad = (corners: number[][], normal: number[], uv: number[][], part: number) => {
        for (const index of [0, 1, 2, 0, 2, 3]) {
            positions.push(...corners[index]);
            normals.push(...normal);
            uvs.push(...uv[index]);
            parts.push(part);
        }
    };
    // The hole sits 26 px into a 272 px cell: the card's top is that far above the string's end
    const top = -string + height * (32 / 272);
    const bottom = top - height;
    const l = -width / 2;
    const r = width / 2;
    quad([[l, bottom, 0.0004], [r, bottom, 0.0004], [r, top, 0.0004], [l, top, 0.0004]], [0, 0, 1], [[0, 0], [1, 0], [1, 1], [0, 1]], 0);
    quad([[r, bottom, -0.0004], [l, bottom, -0.0004], [l, top, -0.0004], [r, top, -0.0004]], [0, 0, -1], [[0, 0], [1, 0], [1, 1], [0, 1]], 1);
    // The string: two thin crossed ribbons from the tie to the hole
    const w = 0.0006;
    quad([[-w, -string, 0], [w, -string, 0], [w, 0, 0], [-w, 0, 0]], [0, 0, 1], [[0, 0], [0, 0], [0, 0], [0, 0]], 2);
    quad([[w, -string, 0], [-w, -string, 0], [-w, 0, 0], [w, 0, 0]], [0, 0, -1], [[0, 0], [0, 0], [0, 0], [0, 0]], 2);
    quad([[0, -string, -w], [0, -string, w], [0, 0, w], [0, 0, -w]], [1, 0, 0], [[0, 0], [0, 0], [0, 0], [0, 0]], 2);
    quad([[0, -string, w], [0, -string, -w], [0, 0, -w], [0, 0, w]], [-1, 0, 0], [[0, 0], [0, 0], [0, 0], [0, 0]], 2);
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
    geometry.setAttribute("normal", new Float32BufferAttribute(normals, 3));
    geometry.setAttribute("uv", new Float32BufferAttribute(uvs, 2));
    geometry.setAttribute("aPart", new Float32BufferAttribute(parts, 1));
    return geometry;
}

/** Where a tag hangs from: its card's centre below the tie, for hit boxes and labels */
export const TAG_CARD_CENTRE_Y = -TAG_SIZE.string + TAG_SIZE.height * (32 / 272) - TAG_SIZE.height / 2;
