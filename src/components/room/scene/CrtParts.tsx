"use client";
"use no memo";

import {
    BufferGeometry,
    CylinderGeometry,
    ExtrudeGeometry,
    Float32BufferAttribute,
    Matrix4,
    Path,
    PlaneGeometry,
    Shape,
    SphereGeometry,
    Color,
    Vector3,
    type ColorRepresentation,
} from "three";
import { CRT, crtToWorld } from "@/lib/room/stations";
import type { QualityTier } from "@/lib/room/tier";
import { decalRect, type DecalId } from "../textures/crt-canvas";
import { propShade, type PartBuilder, type VertexShade } from "./Shell";

/**
 * The CRT and its stand as geometry, all in the TV's own frame (lib/room/stations CRT: origin
 * at the middle of the shell's underside on the stand top, +x to the viewer's right, +z out
 * of the screen). CrtTv places the frame and bakes the parts into one draw call; the glass,
 * the printed decals and the light pool are separate meshes.
 *
 * A 27-inch set of the late '90s: a moulded charcoal bezel with a chamfered lip round the
 * picture, a deep cabinet that tapers into the tube's rear housing with vent slots, a chin
 * with two speaker grilles, the badge, a row of buttons and a power LED, rabbit ears on top.
 * It stands on a low walnut TV stand with a DVD player on its shelf and tapes under it.
 */

const [TV_W, TV_H] = CRT.size;
/** The shell's vertical middle; the screen sits a little above it */
const SHELL_CY = 0.28;
/** The bezel's front face */
export const BEZEL_FRONT = 0.262;
const BEZEL_DEPTH = 0.045;
const BEZEL_BEVEL = 0.006;

export const COLORS = {
    bezel: "#27282c",
    cabinet: "#202124",
    rear: "#1b1c1f",
    grillePanel: "#18191c",
    slot: "#050506",
    button: "#1c1d20",
    power: "#2d2e33",
    walnut: "#3e2a1d",
    walnutDark: "#2c1e15",
    shelfBack: "#17110c",
    player: "#141416",
    playerTray: "#24252a",
    caseBlack: "#0e0e10",
    vhs: "#121214",
    vhsLabel: "#d9d6cc",
    antenna: "#c3c7cc",
    antennaBase: "#18181a",
} as const;

// ── Shapes ────────────────────────────────────────────────────────────────────

function roundedRect(path: Shape | Path, cx: number, cy: number, w: number, h: number, r: number): void {
    const x0 = cx - w / 2;
    const y0 = cy - h / 2;
    path.moveTo(x0 + r, y0);
    path.lineTo(x0 + w - r, y0);
    path.quadraticCurveTo(x0 + w, y0, x0 + w, y0 + r);
    path.lineTo(x0 + w, y0 + h - r);
    path.quadraticCurveTo(x0 + w, y0 + h, x0 + w - r, y0 + h);
    path.lineTo(x0 + r, y0 + h);
    path.quadraticCurveTo(x0, y0 + h, x0, y0 + h - r);
    path.lineTo(x0, y0 + r);
    path.quadraticCurveTo(x0, y0, x0 + r, y0);
}

interface LoftSection {
    z: number;
    w: number;
    h: number;
    r: number;
    cy: number;
}

/** Points round a rounded rectangle, counter-clockwise seen from +z, starting at the right edge's middle */
function sectionPoints(section: LoftSection, perCorner: number): Array<[number, number]> {
    const { w, h, r, cy } = section;
    const hx = w / 2 - r;
    const hy = h / 2 - r;
    const points: Array<[number, number]> = [];
    const corners: Array<[number, number, number]> = [
        [hx, hy, 0],
        [-hx, hy, Math.PI / 2],
        [-hx, -hy, Math.PI],
        [hx, -hy, (3 * Math.PI) / 2],
    ];
    for (const [ox, oy, start] of corners) {
        for (let i = 0; i <= perCorner; i++) {
            const a = start + (i / perCorner) * (Math.PI / 2);
            points.push([ox + Math.cos(a) * r, cy + oy + Math.sin(a) * r]);
        }
    }
    return points;
}

/**
 * A shell lofted through rounded-rectangle sections (front first), smooth-shaded, with the
 * last section capped: the cabinet tapering into the tube's housing
 */
function loft(sections: LoftSection[], perCorner = 4): BufferGeometry {
    const rings = sections.map((section) => sectionPoints(section, perCorner));
    const count = rings[0].length;
    const positions: number[] = [];
    rings.forEach((ring, s) => ring.forEach(([x, y]) => positions.push(x, y, sections[s].z)));
    const index: number[] = [];
    for (let s = 0; s < rings.length - 1; s++) {
        for (let i = 0; i < count; i++) {
            const j = (i + 1) % count;
            const a = s * count + i;
            const b = s * count + j;
            const c = (s + 1) * count + j;
            const d = (s + 1) * count + i;
            // Facing outward: the rings run counter-clockwise seen from the front, and z decreases
            index.push(a, d, b, b, d, c);
        }
    }
    // Back cap on its own vertices, so its normals don't smear into the walls
    const last = sections[sections.length - 1];
    const capStart = positions.length / 3;
    rings[rings.length - 1].forEach(([x, y]) => positions.push(x, y, last.z));
    const centre = positions.length / 3;
    positions.push(0, last.cy, last.z);
    for (let i = 0; i < count; i++) index.push(centre, capStart + ((i + 1) % count), capStart + i);
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
    geometry.setIndex(index);
    geometry.computeVertexNormals();
    return geometry;
}

// ── The set ─────────────────────────────────────────────────────────────────────

/** The bezel: the front moulding, chamfered outside and round the picture, as one extrusion */
function bezelGeometry(): BufferGeometry {
    const outer = new Shape();
    roundedRect(outer, 0, SHELL_CY, TV_W - BEZEL_BEVEL * 2, TV_H - BEZEL_BEVEL * 2, 0.03);
    const hole = new Path();
    // The bevel shrinks the hole by its size at the front: the lip lands on the picture's edge
    const [, sy] = CRT.screen.centre;
    roundedRect(hole, 0, sy, CRT.screen.width + BEZEL_BEVEL * 2, CRT.screen.height + BEZEL_BEVEL * 2, CRT.screen.cornerRadius + BEZEL_BEVEL);
    outer.holes.push(hole);
    const geometry = new ExtrudeGeometry(outer, {
        depth: BEZEL_DEPTH,
        bevelEnabled: true,
        bevelThickness: BEZEL_BEVEL,
        bevelSize: BEZEL_BEVEL,
        bevelSegments: 2,
        curveSegments: 5,
    });
    geometry.translate(0, 0, BEZEL_FRONT - BEZEL_DEPTH - BEZEL_BEVEL);
    return geometry;
}

function rodMatrix(base: Vector3, tiltX: number, tiltZ: number, length: number): Matrix4 {
    // A y-axis cylinder of `length`, its bottom at `base`, leaning by the two angles
    const matrix = new Matrix4().makeRotationZ(tiltZ).multiply(new Matrix4().makeRotationX(tiltX));
    const up = new Vector3(0, length / 2, 0).applyMatrix4(new Matrix4().extractRotation(matrix));
    matrix.setPosition(base.x + up.x, base.y + up.y, base.z + up.z);
    return matrix;
}

/** The set itself: bezel, cabinet and rear housing, chin details, vents and rabbit ears */
export function addCrtSet(parts: PartBuilder, frame: Matrix4): void {
    const put = (geometry: BufferGeometry, matrix: Matrix4 | null, color: ColorRepresentation) =>
        parts.add(geometry, matrix ? matrix.clone().premultiply(frame) : frame.clone(), color);
    const box = (size: [number, number, number], centre: [number, number, number], color: ColorRepresentation, turn?: [number, number, number]) =>
        parts.box(size, centre, color, { frame, turn });

    put(bezelGeometry(), null, COLORS.bezel);

    // The cabinet behind the bezel, then the shoulder and the tube's housing
    put(
        loft([
            { z: BEZEL_FRONT - BEZEL_DEPTH - BEZEL_BEVEL + 0.004, w: TV_W - 0.014, h: TV_H - 0.014, r: 0.028, cy: SHELL_CY },
            { z: 0.08, w: TV_W - 0.016, h: TV_H - 0.016, r: 0.03, cy: SHELL_CY },
            { z: 0.04, w: TV_W - 0.05, h: TV_H - 0.05, r: 0.05, cy: SHELL_CY + 0.003 },
            { z: -0.04, w: 0.56, h: 0.45, r: 0.075, cy: SHELL_CY + 0.01 },
            { z: -0.22, w: 0.4, h: 0.33, r: 0.065, cy: SHELL_CY + 0.02 },
            { z: -0.255, w: 0.35, h: 0.29, r: 0.055, cy: SHELL_CY + 0.02 },
        ]),
        null,
        COLORS.cabinet
    );

    // Feet
    for (const x of [-0.26, 0.26]) for (const z of [-0.0, 0.16]) box([0.06, 0.008, 0.04], [x, 0.004, z], COLORS.slot);

    // Vent slots across the housing's sloping top (between the z −0.04 and −0.22 sections)
    const topAt = (z: number) => SHELL_CY + 0.01 + 0.225 + ((z + 0.04) / 0.18) * 0.05;
    const slope = Math.atan2(0.05, 0.18);
    for (let i = 0; i < 9; i++) {
        const z = -0.065 - i * 0.016;
        box([0.24 - i * 0.008, 0.0024, 0.0055], [0, topAt(z) + 0.0006, z], COLORS.slot, [-slope, 0, 0]);
    }

    // The chin: two speaker grilles, buttons, the power button
    const chinY = 0.05;
    for (const side of [-1, 1]) {
        const cx = side * 0.208;
        box([0.19, 0.058, 0.0016], [cx, chinY, BEZEL_FRONT + 0.0002], COLORS.grillePanel);
        for (let i = 0; i < 7; i++) box([0.178, 0.0026, 0.0012], [cx, chinY - 0.0225 + i * 0.0075, BEZEL_FRONT + 0.0012], COLORS.slot);
    }
    put(new CylinderGeometry(0.0068, 0.0072, 0.006, 16), new Matrix4().makeRotationX(Math.PI / 2).setPosition(-0.058, 0.034, BEZEL_FRONT + 0.003), COLORS.power);
    for (const x of [-0.026, -0.008, 0.018, 0.036]) box([0.014, 0.0065, 0.004], [x, 0.034, BEZEL_FRONT + 0.002], COLORS.button);

    // Rabbit ears on the flat of the top
    const top = SHELL_CY + (TV_H - 0.016) / 2;
    box([0.09, 0.016, 0.06], [0.16, top + 0.008, 0.13], COLORS.antennaBase);
    put(new CylinderGeometry(0.012, 0.014, 0.012, 12), new Matrix4().setPosition(0.16, top + 0.022, 0.13), COLORS.antennaBase);
    const pivot = new Vector3(0.16, top + 0.026, 0.13);
    for (const [tiltX, tiltZ, length] of [
        [-0.18, 0.5, 0.42],
        [-0.12, -0.42, 0.38],
    ] as const) {
        put(new CylinderGeometry(0.0022, 0.003, length, 6), rodMatrix(pivot, tiltX, tiltZ, length), COLORS.antenna);
        const tip = new Vector3(0, length, 0).applyMatrix4(new Matrix4().makeRotationZ(tiltZ).multiply(new Matrix4().makeRotationX(tiltX))).add(pivot);
        put(new SphereGeometry(0.0045, 8, 6), new Matrix4().setPosition(tip.x, tip.y, tip.z), COLORS.antenna);
    }
}

/** The low walnut TV stand under the set (below the frame's origin), its DVD player and tapes */
export function addTvStand(parts: PartBuilder, frame: Matrix4): void {
    const box = (size: [number, number, number], centre: [number, number, number], color: ColorRepresentation) => parts.box(size, centre, color, { frame });
    const H = CRT.standTop;
    const W = 0.76;
    const D = 0.48;
    // Plinth, bottom board, sides, shelf, top, back
    box([W - 0.04, 0.03, D - 0.06], [0, -H + 0.015, -0.01], COLORS.walnutDark);
    box([W, 0.025, D], [0, -H + 0.0425, 0], COLORS.walnut);
    const sideH = H - 0.055 - 0.03;
    for (const side of [-1, 1]) box([0.03, sideH, D - 0.02], [side * (W / 2 - 0.015), -H + 0.055 + sideH / 2, 0], COLORS.walnut);
    box([W - 0.06, 0.02, D - 0.04], [0, -0.2, -0.005], COLORS.walnut);
    box([W, 0.03, D], [0, -0.015, 0], COLORS.walnut);
    box([W - 0.06, sideH, 0.01], [0, -H + 0.055 + sideH / 2, -D / 2 + 0.012], COLORS.shelfBack);

    // The DVD player on the shelf
    const py = -0.19 + 0.03;
    box([0.43, 0.058, 0.29], [0, py, 0.04], COLORS.player);
    box([0.42, 0.003, 0.28], [0, py + 0.0305, 0.04], "#1b1b1e");
    box([0.24, 0.012, 0.002], [-0.07, py + 0.006, 0.186], COLORS.playerTray);
    for (const x of [0.15, 0.168, 0.186]) box([0.012, 0.005, 0.003], [x, py - 0.014, 0.1865], COLORS.button);
    box([0.016, 0.016, 0.003], [-0.19, py + 0.004, 0.1865], COLORS.power);
    for (const x of [-0.16, 0.16]) for (const z of [-0.08, 0.15]) box([0.03, 0.006, 0.03], [x, py - 0.032, z], COLORS.slot);

    // Under it: a few blank cases and tapes on the bottom board
    const floorY = -H + 0.055;
    for (let i = 0; i < 3; i++) box([0.19, 0.014, 0.135], [-0.17 + (i % 2) * 0.006, floorY + 0.007 + i * 0.0145, 0.03 - i * 0.004], COLORS.caseBlack);
    for (let i = 0; i < 2; i++) {
        const y = floorY + 0.0125 + i * 0.026;
        box([0.188, 0.025, 0.104], [0.17, y, 0.05 + i * 0.006], COLORS.vhs);
        box([0.15, 0.016, 0.001], [0.17, y, 0.05 + i * 0.006 + 0.0525], COLORS.vhsLabel);
    }
}

// ── The glass ───────────────────────────────────────────────────────────────────

/**
 * The bulged face of the tube: a piece of a sphere whose sagitta at the picture's corners is
 * CRT.screen.bulge, a little bigger than the picture so its edge hides under the bezel. uv is
 * the picture's own (0…1 across it), in the screen's frame (origin at the picture's middle on
 * the glass's rim, +z toward the viewer)
 */
export function screenGlassGeometry(segmentsX = 24, segmentsY = 18): BufferGeometry {
    const { width, height, bulge } = CRT.screen;
    const reach = Math.hypot(width / 2, height / 2);
    const radius = (reach * reach + bulge * bulge) / (2 * bulge);
    const rim = Math.sqrt(radius * radius - reach * reach);
    const gw = width + 0.02;
    const gh = height + 0.02;
    const positions: number[] = [];
    const normals: number[] = [];
    const uvs: number[] = [];
    const index: number[] = [];
    for (let j = 0; j <= segmentsY; j++) {
        for (let i = 0; i <= segmentsX; i++) {
            const x = (i / segmentsX - 0.5) * gw;
            const y = (j / segmentsY - 0.5) * gh;
            const zs = Math.sqrt(radius * radius - x * x - y * y);
            positions.push(x, y, zs - rim);
            const n = new Vector3(x, y, zs).normalize();
            normals.push(n.x, n.y, n.z);
            uvs.push(x / width + 0.5, y / height + 0.5);
        }
    }
    const row = segmentsX + 1;
    for (let j = 0; j < segmentsY; j++) {
        for (let i = 0; i < segmentsX; i++) {
            const a = j * row + i;
            index.push(a, a + 1, a + row + 1, a, a + row + 1, a + row);
        }
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
    geometry.setAttribute("normal", new Float32BufferAttribute(normals, 3));
    geometry.setAttribute("uv", new Float32BufferAttribute(uvs, 2));
    geometry.setIndex(index);
    geometry.computeBoundingSphere();
    return geometry;
}

// ── Printed bits ──────────────────────────────────────────────────────────────────

export interface DecalState {
    led: "green" | "red";
    vfd: "idle" | "play";
}

interface DecalQuad {
    id: DecalId;
    /** Centre and size, in the TV's frame, on a plane facing +z */
    centre: [number, number, number];
    size: [number, number];
}

/** Where each decal sits on the set and the stand (all facing the room) */
function decalQuads(state: DecalState): DecalQuad[] {
    const z = BEZEL_FRONT + 0.0006;
    return [
        { id: "badge", centre: [0, 0.068, z], size: [0.118, 0.0208] },
        { id: state.led === "green" ? "ledGreen" : "ledRed", centre: [-0.082, 0.034, z + 0.0004], size: [0.016, 0.016] },
        { id: "labelChannel", centre: [-0.017, 0.0225, z], size: [0.042, 0.0059] },
        { id: "labelVolume", centre: [0.027, 0.0225, z], size: [0.042, 0.0059] },
        { id: "labelPower", centre: [-0.058, 0.0225, z], size: [0.026, 0.0065] },
        { id: state.vfd === "play" ? "vfdPlay" : "vfdIdle", centre: [0.09, -0.19 + 0.036, 0.1856], size: [0.07, 0.014] },
        { id: "standPlate", centre: [0, -0.015, 0.2406], size: [0.07, 0.0127] },
    ];
}

/** The decals as one geometry of textured quads (uv into the decal sheet), in the TV's frame */
export function decalGeometry(state: DecalState): BufferGeometry {
    const positions: number[] = [];
    const uvs: number[] = [];
    for (const quad of decalQuads(state)) {
        const [cx, cy, cz] = quad.centre;
        const [w, h] = quad.size;
        const [u, v, uw, vh] = decalRect(quad.id);
        const corners: Array<[number, number, number, number]> = [
            [cx - w / 2, cy - h / 2, u, v],
            [cx + w / 2, cy - h / 2, u + uw, v],
            [cx + w / 2, cy + h / 2, u + uw, v + vh],
            [cx - w / 2, cy + h / 2, u, v + vh],
        ];
        for (const i of [0, 1, 2, 0, 2, 3]) {
            positions.push(corners[i][0], corners[i][1], cz);
            uvs.push(corners[i][2], corners[i][3]);
        }
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
    geometry.setAttribute("uv", new Float32BufferAttribute(uvs, 2));
    geometry.computeBoundingSphere();
    return geometry;
}

/** A flat quad facing up for a light pool, in the frame's x/z plane at height y, `size` across */
export function poolGeometry(centre: [number, number, number], size: [number, number]): BufferGeometry {
    const geometry = new PlaneGeometry(size[0], size[1]);
    geometry.rotateX(-Math.PI / 2);
    geometry.translate(centre[0], centre[1], centre[2]);
    return geometry;
}

// ── Light in the corner ─────────────────────────────────────────────────────────

/** Where the room's light comes from, seen from the TV corner: the tubes and the pendant, up and to the front-left */
const KEY = new Vector3(-0.55, 0.75, 0.45).normalize();
/** The picture's own light, a little in front of the glass */
const GLOW_AT = new Vector3(...crtToWorld([0, 0.3, 0.55]));
const GLOW = new Color(0.55, 0.62, 0.85);

/**
 * The shell's prop shade (lib bake on Low, occlusion on Mid+) shaped for the TV corner, which
 * has no tube of its own over it: faces turned to the room's light come up and the rest fall
 * off, so bevels, chamfers and the tower's edges read; and a soft cool glow from the picture
 * on whatever faces it (the bezel's lip, the stand's front, the tower's near side)
 */
export function cornerShade(tier: QualityTier): VertexShade {
    const base = propShade(tier);
    const low = tier === "low";
    const toGlow = new Vector3();
    return (p, n, out) => {
        base(p, n, out);
        const key = Math.max(0, n.dot(KEY));
        const up = Math.max(0, n.y);
        out.multiplyScalar(low ? 0.95 + 0.85 * key + 0.15 * up : 0.78 + 0.6 * key + 0.1 * up);
        toGlow.subVectors(GLOW_AT, p);
        const distance = toGlow.length() || 1;
        toGlow.divideScalar(distance);
        const glow = (Math.max(0, n.dot(toGlow)) / (1 + (distance / 0.45) ** 2)) * (low ? 0.16 : 0.1);
        out.r += GLOW.r * glow;
        out.g += GLOW.g * glow;
        out.b += GLOW.b * glow;
    };
}
