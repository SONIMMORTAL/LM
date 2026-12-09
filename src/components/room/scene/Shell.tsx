"use client";
"use no memo";

import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useFrame, useThree, type ThreeEvent } from "@react-three/fiber";
import {
    Box3,
    BoxGeometry,
    BufferGeometry,
    CanvasTexture,
    Color,
    CylinderGeometry,
    Euler,
    Float32BufferAttribute,
    Group,
    Matrix4,
    MeshBasicMaterial,
    Quaternion,
    MeshStandardMaterial,
    PlaneGeometry,
    Ray,
    RepeatWrapping,
    SRGBColorSpace,
    Texture,
    Vector3,
    type ColorRepresentation,
    type Material,
    type Object3D,
    type Scene,
} from "three";
import {
    ANCHORS,
    COUNTER,
    COUNTER_TOP_Y,
    CRATE_YAW,
    CRT,
    DVD_TOWER,
    PHONE_FRAMES,
    REGISTER_SIZE,
    ROOM,
    WALL_SCREEN,
    ZONE_BOXES,
    wallScreenBounds,
    type OrientedBox,
    type Vec3,
} from "@/lib/room/stations";
import { TIER_BUDGETS, tierDpr, type QualityTier } from "@/lib/room/tier";
import { BAKE_SHARED, bakeManifest } from "@/lib/room/bake/manifest";
import { disposeBake, loadBakedRoom, peekBakedRoom, setCutoutCoverage, type BakedRoom } from "../bake/baked-room";
import { bakedCuller } from "../bake/cull";
import { applyBakeTier, disposeBakeUpgrades, scheduleBakeUpgrades } from "../bake/upgrades";
import { deviceRatio, selectBaked, useRoomStore } from "../store";
import { msaaSamples } from "../materials/postfxPolicy";
import { useFilmLookActive } from "../materials/postfxSettings";
import { brickTexture, concreteTexture, seededRandom, walnutTextures } from "../textures/procedural";
import { optimizedUrl } from "../textures/optimized-url";
import { POSTER_ATLAS, POSTER_CELLS, POSTER_PLACEMENTS, type PosterPlacement } from "../textures/poster-layout";
import { textureCache } from "../textures/texture-cache";
import { openPosterLightbox } from "../hud/PosterLightbox";
import {
    BULB_COLOR,
    PENDANT_BULB,
    SCREEN_LIGHT_AT,
    SCREEN_STILL_TINT,
    TUBE_COLOR,
    TUBE_FIXTURES,
    TUBE_LENGTH,
    TUBE_SPACING,
    noRaycast,
} from "./Lights";

/**
 * The procedural 9 × 7 × 3.2 m basement shop (lib/room/stations ROOM): poured concrete floor,
 * painted brick under a white tiger-camo wash with a full-strength camo band at dado height,
 * the shutter opening with its rolled drum, exposed joists and pipes, fixture housings, the
 * poster walls (a paste-up of the label's own art, built by scripts/room/posters.mts), and the
 * fixed furniture: the stereo cabinet, the wall screen's body over it (its glass is
 * StereoScreen's), the couch and rug, the coffee table, the counter, the crate's pallet table and
 * some storage.
 *
 * Light is baked into vertex colours from the fixtures in Lights (plus floor contact shadows
 * and corner occlusion), so floor, walls, ceiling, band and posters are MeshBasic on every
 * tier. Furniture and metal are baked MeshBasic on Low and MeshStandard (albedo × occlusion,
 * lit by Lights' real lights and environment) on Mid+. Six draw calls in all; only the posters
 * raycast (a click opens the piece in hud/PosterLightbox).
 */

// ── Geometry kit (also used by the zones and the counter display) ─────────────

/** Writes the light reaching a vertex into `out` (multiplied into the vertex albedo) */
export type VertexShade = (position: Vector3, normal: Vector3, out: Color) => void;

/**
 * Collects many small parts (boxes, cylinders, quads, grids) into one non-indexed geometry
 * with position, normal, uv and a per-vertex albedo `color`, so a whole set of props is one
 * draw call. `build(shade)` multiplies a baked light term into the colours.
 */
export class PartBuilder {
    private positions: number[] = [];
    private normals: number[] = [];
    private uvs: number[] = [];
    private colors: number[] = [];
    private readonly color = new Color();

    /**
     * Any geometry: transformed by `matrix`, coloured `color` (times its own vertex colours, if
     * it has them, so built geometries keep their bake), uvs scaled by `uvScale`
     */
    add(geometry: BufferGeometry, matrix: Matrix4 | null, color: ColorRepresentation, uvScale: readonly [number, number] = [1, 1]): this {
        const source = geometry.index ? geometry.toNonIndexed() : geometry;
        if (matrix) source.applyMatrix4(matrix);
        const position = source.getAttribute("position");
        const normal = source.getAttribute("normal");
        const uv = source.getAttribute("uv");
        const vertexColor = source.getAttribute("color");
        this.color.set(color);
        for (let i = 0; i < position.count; i++) {
            this.positions.push(position.getX(i), position.getY(i), position.getZ(i));
            if (normal) this.normals.push(normal.getX(i), normal.getY(i), normal.getZ(i));
            else this.normals.push(0, 1, 0);
            if (uv) this.uvs.push(uv.getX(i) * uvScale[0], uv.getY(i) * uvScale[1]);
            else this.uvs.push(0, 0);
            if (vertexColor) {
                this.colors.push(this.color.r * vertexColor.getX(i), this.color.g * vertexColor.getY(i), this.color.b * vertexColor.getZ(i));
            } else this.colors.push(this.color.r, this.color.g, this.color.b);
        }
        if (source !== geometry) source.dispose();
        geometry.dispose();
        return this;
    }

    /**
     * A box of `size` centred at `centre`, turned `yaw` about y (or by the Euler angles `turn`,
     * about its own centre); `frame` then places the whole thing, as a parent transform would
     */
    box(
        size: Vec3,
        centre: Vec3,
        color: ColorRepresentation,
        options: { yaw?: number; turn?: Vec3; frame?: Matrix4; uvScale?: readonly [number, number] } = {}
    ): this {
        const rotation = options.turn ? new Euler(options.turn[0], options.turn[1], options.turn[2]) : new Euler(0, options.yaw ?? 0, 0);
        const matrix = new Matrix4().makeRotationFromEuler(rotation).setPosition(centre[0], centre[1], centre[2]);
        if (options.frame) matrix.premultiply(options.frame);
        return this.add(new BoxGeometry(size[0], size[1], size[2]), matrix, color, options.uvScale);
    }

    /** A box from its min and max corners (handy for architecture) */
    span(min: Vec3, max: Vec3, color: ColorRepresentation, frame?: Matrix4): this {
        return this.box(
            [max[0] - min[0], max[1] - min[1], max[2] - min[2]],
            [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2],
            color,
            { frame }
        );
    }

    /** A cylinder along `axis`, centred at `centre` */
    cylinder(
        radius: number,
        length: number,
        centre: Vec3,
        color: ColorRepresentation,
        options: { axis?: "x" | "y" | "z"; segments?: number; radiusBottom?: number; frame?: Matrix4 } = {}
    ): this {
        const geometry = new CylinderGeometry(radius, options.radiusBottom ?? radius, length, options.segments ?? 12);
        const matrix = new Matrix4();
        if (options.axis === "x") matrix.makeRotationZ(Math.PI / 2);
        else if (options.axis === "z") matrix.makeRotationX(Math.PI / 2);
        matrix.setPosition(centre[0], centre[1], centre[2]);
        if (options.frame) matrix.premultiply(options.frame);
        return this.add(geometry, matrix, color);
    }

    /**
     * A flat rectangle subdivided into roughly `cell`-metre squares (so baked light has vertices
     * to land on): it starts at `origin`, spans `uLength` along `uDir` and `vLength` along
     * `vDir`, faces uDir × vDir, and takes world-space uvs from `uvAt`
     */
    grid(
        origin: Vector3,
        uDir: Vector3,
        vDir: Vector3,
        uLength: number,
        vLength: number,
        cell: number,
        color: ColorRepresentation,
        uvAt: (point: Vector3) => [number, number]
    ): this {
        if (uLength <= 0 || vLength <= 0) return this;
        const nu = Math.max(1, Math.round(uLength / cell));
        const nv = Math.max(1, Math.round(vLength / cell));
        const normal = new Vector3().crossVectors(uDir, vDir).normalize();
        this.color.set(color);
        const corner = (i: number, j: number) =>
            origin
                .clone()
                .addScaledVector(uDir, (uLength * i) / nu)
                .addScaledVector(vDir, (vLength * j) / nv);
        for (let i = 0; i < nu; i++) {
            for (let j = 0; j < nv; j++) {
                const a = corner(i, j);
                const b = corner(i + 1, j);
                const c = corner(i + 1, j + 1);
                const d = corner(i, j + 1);
                for (const p of [a, b, c, a, c, d]) {
                    this.positions.push(p.x, p.y, p.z);
                    this.normals.push(normal.x, normal.y, normal.z);
                    const [u, v] = uvAt(p);
                    this.uvs.push(u, v);
                    this.colors.push(this.color.r, this.color.g, this.color.b);
                }
            }
        }
        return this;
    }

    get vertexCount(): number {
        return this.positions.length / 3;
    }

    /** One geometry from everything added; `shade` bakes light into the colours */
    build(shade?: VertexShade): BufferGeometry {
        const colors = Float32Array.from(this.colors);
        if (shade) {
            const p = new Vector3();
            const n = new Vector3();
            const light = new Color();
            for (let i = 0; i < colors.length; i += 3) {
                p.fromArray(this.positions, i);
                n.fromArray(this.normals, i);
                shade(p, n, light);
                colors[i] *= light.r;
                colors[i + 1] *= light.g;
                colors[i + 2] *= light.b;
            }
        }
        const geometry = new BufferGeometry();
        geometry.setAttribute("position", new Float32BufferAttribute(this.positions, 3));
        geometry.setAttribute("normal", new Float32BufferAttribute(this.normals, 3));
        geometry.setAttribute("uv", new Float32BufferAttribute(this.uvs, 2));
        geometry.setAttribute("color", new Float32BufferAttribute(colors, 3));
        geometry.computeBoundingSphere();
        geometry.computeBoundingBox();
        return geometry;
    }
}

// ── Baked light ────────────────────────────────────────────────────────────────

interface LightSample {
    position: Vector3;
    color: Color;
    intensity: number;
    /** Distance at which the light has fallen to half */
    radius: number;
    /** Inside lights only reach outdoors through the shutter opening, and vice versa */
    inside: boolean;
}

const OPENING_HALF_WIDTH = ROOM.shutter.width / 2;
const OPENING_TOP = ROOM.shutter.centre[1] + ROOM.shutter.height / 2;
const FRONT_Z = ROOM.max[2];

function lightSamples(): LightSample[] {
    const samples: LightSample[] = [];
    for (const fixture of TUBE_FIXTURES) {
        // Three points along each fixture stand in for the tube's length
        for (const t of [-0.4, 0, 0.4]) {
            const [x, y, z] = fixture.centre;
            const along = t * TUBE_LENGTH;
            samples.push({
                position: new Vector3(fixture.axis === "x" ? x + along : x, y - 0.03, fixture.axis === "z" ? z + along : z),
                color: TUBE_COLOR,
                intensity: fixture.channel === 1 ? 0.34 : 0.42,
                radius: 1.4,
                inside: true,
            });
        }
    }
    samples.push({ position: new Vector3(...PENDANT_BULB), color: BULB_COLOR, intensity: 0.8, radius: 1.15, inside: true });
    // The wall screen over the stereo, at its still's tint: it lights the room in front of it
    // (the cabinet, the floor) more than the wall round it. Lights adds the picture's changing
    // colour on top (its glow quads, and High's point light)
    samples.push({ position: new Vector3(...SCREEN_LIGHT_AT), color: SCREEN_STILL_TINT, intensity: 0.26, radius: 1.2, inside: true });
    // A sodium streetlight somewhere up the block, for the sidewalk and the facade
    samples.push({ position: new Vector3(-2.5, 4.2, 7.5), color: new Color(1, 0.6, 0.3), intensity: 0.5, radius: 3.2, inside: false });
    return samples;
}

/** How much of an inside light reaches `p` (1 inside; a spill through the opening outside) */
function spill(p: Vector3, inside: boolean): number {
    const outdoors = p.z > FRONT_Z + 0.01;
    if (outdoors === !inside) return 1;
    const across = Math.max(0, Math.min(1, (OPENING_HALF_WIDTH + 0.2 - Math.abs(p.x)) / 0.6));
    const depth = Math.abs(p.z - FRONT_Z);
    const below = p.y < OPENING_TOP ? 1 : 0.3;
    return across * below * Math.exp(-depth / 2.2) * 0.8;
}

const SAMPLES = lightSamples();
const toLight = new Vector3();

/** Hemisphere fill plus every sample: soft wrapped Lambert with an inverse-square-ish falloff */
export function bakeLight(p: Vector3, n: Vector3, out: Color, ambient = 1): void {
    const up = n.y * 0.5 + 0.5;
    out.setRGB((0.045 + 0.02 * up) * ambient, (0.045 + 0.024 * up) * ambient, (0.047 + 0.032 * up) * ambient);
    for (const sample of SAMPLES) {
        toLight.subVectors(sample.position, p);
        const distance = toLight.length();
        if (distance < 1e-4) continue;
        toLight.divideScalar(distance);
        const facing = Math.max(0, (n.dot(toLight) + 0.15) / 1.15);
        if (facing <= 0) continue;
        const falloff = 1 / (1 + (distance / sample.radius) ** 2);
        const k = sample.intensity * facing * falloff * spill(p, sample.inside);
        out.r += sample.color.r * k;
        out.g += sample.color.g * k;
        out.b += sample.color.b * k;
    }
}

/** Darkening where the floor meets a wall, and in the corners (inside the room only) */
function wallProximity(p: Vector3): number {
    if (p.z > FRONT_Z + 0.01) return 1;
    const dx = Math.min(p.x - ROOM.min[0], ROOM.max[0] - p.x);
    const dz = Math.min(p.z - ROOM.min[2], ROOM.max[2] - p.z);
    return (1 - 0.42 * Math.exp(-dx / 0.32)) * (1 - 0.42 * Math.exp(-dz / 0.32));
}

/** A footprint on the floor that casts a soft contact shadow: centre, half sizes, yaw */
interface Footprint {
    x: number;
    z: number;
    hx: number;
    hz: number;
    yaw: number;
    strength: number;
}

const FOOTPRINTS: Footprint[] = [
    { x: 0, z: 1.4, hx: 1.05, hz: 0.45, yaw: 0, strength: 0.72 }, // couch
    { x: 0, z: 0.2, hx: 0.6, hz: 0.3, yaw: 0, strength: 0.4 }, // coffee table
    { x: ANCHORS.stereoCabinet[0], z: ANCHORS.stereoCabinet[2], hx: 0.55, hz: 0.25, yaw: 0, strength: 0.7 },
    { x: ANCHORS.speakerLeft[0], z: ANCHORS.speakerLeft[2], hx: 0.2, hz: 0.2, yaw: 0, strength: 0.65 },
    { x: ANCHORS.speakerRight[0], z: ANCHORS.speakerRight[2], hx: 0.2, hz: 0.2, yaw: 0, strength: 0.65 },
    { x: ANCHORS.crate[0], z: ANCHORS.crate[2], hx: 0.4, hz: 0.6, yaw: CRATE_YAW, strength: 0.7 },
    { x: -3.45, z: 1.6, hx: 1.05, hz: 0.3, yaw: 0, strength: 0.75 }, // counter, front leg
    { x: -2.65, z: 0.8, hx: 0.25, hz: 0.5, yaw: 0, strength: 0.75 }, // counter, side leg
    { x: 3.75, z: 3.22, hx: 0.6, hz: 0.22, yaw: 0, strength: 0.5 }, // storage shelf
    { x: DVD_TOWER.base[0], z: DVD_TOWER.base[2], hx: DVD_TOWER.baseRadius * 0.8, hz: DVD_TOWER.baseRadius * 0.8, yaw: 0, strength: 0.6 }, // DVD tower
    { x: CRT.base[0], z: CRT.base[2], hx: CRT.size[0] / 2, hz: CRT.size[2] / 2 - 0.05, yaw: CRT.yaw, strength: 0.6 }, // TV stand
    { x: -2.15, z: 3.15, hx: 0.3, hz: 0.25, yaw: 0, strength: 0.6 }, // boxes by the shutter
    { x: 4.05, z: 1.8, hx: 0.3, hz: 0.25, yaw: 0, strength: 0.6 }, // boxes by the crate
];

function contactShadow(p: Vector3): number {
    let shade = 1;
    for (const f of FOOTPRINTS) {
        const dx = p.x - f.x;
        const dz = p.z - f.z;
        const c = Math.cos(-f.yaw);
        const s = Math.sin(-f.yaw);
        // Into the footprint's own frame
        const lx = Math.abs(dx * c + dz * s) - f.hx;
        const lz = Math.abs(-dx * s + dz * c) - f.hz;
        const outside = Math.hypot(Math.max(lx, 0), Math.max(lz, 0));
        shade *= 1 - f.strength * Math.exp(-outside / 0.16);
    }
    return shade;
}

/** Shade for the floor: light × wall/corner occlusion × contact shadows */
const floorShade: VertexShade = (p, n, out) => {
    bakeLight(p, n, out);
    out.multiplyScalar(wallProximity(p) * contactShadow(p));
};

/** Shade for walls and ceiling: light × occlusion near the floor, ceiling and corners */
const wallShade: VertexShade = (p, n, out) => {
    bakeLight(p, n, out);
    const floor = 1 - 0.38 * Math.exp(-p.y / 0.28);
    const ceiling = 1 - 0.3 * Math.exp(-(ROOM.max[1] - p.y) / 0.22);
    // Distance to the walls this surface doesn't lie on gives the corner darkening
    const dx = Math.abs(n.x) > 0.5 ? Infinity : Math.min(p.x - ROOM.min[0], ROOM.max[0] - p.x);
    const dz = Math.abs(n.z) > 0.5 ? Infinity : Math.min(p.z - ROOM.min[2], ROOM.max[2] - p.z);
    const corner = (1 - 0.35 * Math.exp(-dx / 0.3)) * (1 - 0.35 * Math.exp(-dz / 0.3));
    const outdoors = p.z > FRONT_Z + 0.01;
    out.multiplyScalar(outdoors ? floor : floor * ceiling * corner);
};

/** Occlusion for props: darker low down, near the walls and on undersides */
export function propOcclusion(p: Vector3, n: Vector3): number {
    const height = 0.68 + 0.32 * Math.min(1, Math.max(0, p.y / 0.7));
    const under = n.y < -0.5 ? 0.6 : 1;
    return height * under * (0.55 + 0.45 * wallProximity(p));
}

/** Baked light for props on Low; occlusion only on Mid+, where real lights do the rest */
export function propShade(tier: QualityTier): VertexShade {
    return tier === "low"
        ? (p, n, out) => {
              bakeLight(p, n, out, 1.15);
              out.multiplyScalar(propOcclusion(p, n));
          }
        : (p, n, out) => {
              out.setScalar(propOcclusion(p, n));
          };
}

/** The furniture materials: one rough, one metal */
export function createPropMaterial(tier: QualityTier, kind: "matte" | "metal"): Material {
    if (tier === "low") return new MeshBasicMaterial({ vertexColors: true });
    return kind === "metal"
        ? new MeshStandardMaterial({ vertexColors: true, metalness: 0.72, roughness: 0.36, envMapIntensity: 1.2 })
        : new MeshStandardMaterial({ vertexColors: true, metalness: 0, roughness: 0.78, envMapIntensity: 0.6 });
}

// ── Palette ────────────────────────────────────────────────────────────────────

export const PALETTE = {
    leather: "#25252a",
    laminate: "#1d1c1b",
    walnut: "#4c3424",
    oak: "#7a5636",
    plywood: "#b08a58",
    pallet: ["#a88a5d", "#97784f", "#b49568"],
    joist: "#202022",
    enamel: "#d9dad5",
    steel: "#8c9096",
    galvanised: "#9aa0a3",
    copper: "#b0693a",
    brass: "#a8873f",
    kraft: "#a77c4c",
    kraftDark: "#8c6640",
    rug: "#3b1417",
    rugInner: "#5b2125",
    red: "#a8231c",
    black: "#121213",
} as const;

// ── Posters ────────────────────────────────────────────────────────────────────

/**
 * The poster walls: a dense paste-up of the label's own art (covers, crew art, the archive,
 * and the snipes, flyers, stickers and tags drawn for the room), laid out, worn and packed into
 * one atlas by scripts/room/posters.mts from art/posters.yaml, the rights manifest
 * (textures/poster-layout). Each placement is one quad of a single mesh, in paint order; the
 * atlas carries the tears, tape, glue and shadows in its alpha. The build keeps the collage off
 * the furniture, the arcade cabinet's spot on the back wall and the graffiti wall on the right.
 * Clicking a piece opens hud/PosterLightbox with its credit.
 */

const ATLAS_BASE = POSTER_ATLAS.size;
/** Off the wall, and each layer a hair nearer the room than the one under it (a ray meets the top one first) */
const POSTER_INSET = 0.006;
const POSTER_LAYER_STEP = 0.00001;

function posterMatrix(placement: PosterPlacement, layer: number): Matrix4 {
    const tilt = new Matrix4().makeRotationZ((placement.tilt * Math.PI) / 180);
    const inset = POSTER_INSET + layer * POSTER_LAYER_STEP;
    let face: Matrix4;
    switch (placement.wall) {
        case "back":
            face = new Matrix4().makeTranslation(placement.along, placement.y, ROOM.min[2] + inset);
            break;
        case "left":
            face = new Matrix4().makeRotationY(Math.PI / 2).setPosition(ROOM.min[0] + inset, placement.y, placement.along);
            break;
        case "right":
            face = new Matrix4().makeRotationY(-Math.PI / 2).setPosition(ROOM.max[0] - inset, placement.y, placement.along);
            break;
        case "counter":
            // Over the camo panel on the counter front
            face = new Matrix4().makeTranslation(placement.along, placement.y, COUNTER.front + 0.008 + inset);
            break;
    }
    return face.multiply(tilt);
}

function posterGeometry(tier: QualityTier): BufferGeometry {
    const builder = new PartBuilder();
    POSTER_PLACEMENTS.forEach((placement, layer) => {
        const [x, y, w, h] = POSTER_CELLS[placement.cell];
        const plane = new PlaneGeometry(placement.w, placement.h);
        // Remap the plane's 0…1 uvs into the cell (v runs bottom-up, the atlas top-down)
        const uv = plane.getAttribute("uv");
        for (let i = 0; i < uv.count; i++) {
            uv.setXY(i, (x + uv.getX(i) * w) / ATLAS_BASE, 1 - (y + (1 - uv.getY(i)) * h) / ATLAS_BASE);
        }
        builder.add(plane, posterMatrix(placement, layer), "#ffffff");
    });
    return builder.build((p, n, out) => {
        bakeLight(p, n, out, 1.1);
        if (tier === "low") out.multiplyScalar(1.02);
    });
}

/** Each placement's plane for picking: its centre, facing (into the room) and half size, a little in from the quad's edge (tape and shadow margins) */
interface PosterFrame {
    centre: Vector3;
    normal: Vector3;
    right: Vector3;
    up: Vector3;
    halfW: number;
    halfH: number;
}

const POSTER_FRAMES: PosterFrame[] = POSTER_PLACEMENTS.map((placement, layer) => {
    const matrix = posterMatrix(placement, layer);
    return {
        centre: new Vector3().setFromMatrixPosition(matrix),
        normal: new Vector3(0, 0, 1).transformDirection(matrix),
        right: new Vector3(1, 0, 0).transformDirection(matrix),
        up: new Vector3(0, 1, 0).transformDirection(matrix),
        halfW: (placement.w / 2) * 0.9,
        halfH: (placement.h / 2) * 0.88,
    };
});

/** A box a click on the walls has to get past: axis-aligned, or turned (then `toLocal` takes a ray into its frame) */
interface Occluder {
    box: Box3;
    toLocal: Matrix4 | null;
}

const box3 = (min: Vec3, max: Vec3) => new Box3(new Vector3(min[0], min[1], min[2]), new Vector3(max[0], max[1], max[2]));
const occluder = (min: Vec3, max: Vec3): Occluder => ({ box: box3(min, max), toLocal: null });
const turnedOccluder = ({ centre, half, yaw }: OrientedBox): Occluder => ({
    box: box3([-half[0], -half[1], -half[2]], [half[0], half[1], half[2]]),
    toLocal: new Matrix4().makeRotationY(yaw).setPosition(centre[0], centre[1], centre[2]).invert(),
});

/**
 * What a click on the walls has to get past: the shell's furniture and the zones' props don't
 * raycast (noRaycast), so without these a click on the couch would open the poster behind it.
 * The counter display and the crate are turned toward their cameras, so they get turned boxes
 * (their axis-aligned zone boxes reach well past them and would hide the posters beside them)
 */
const POSTER_OCCLUDERS: Occluder[] = [
    ...(Object.entries(ZONE_BOXES) as Array<[keyof typeof ZONE_BOXES, (typeof ZONE_BOXES)[keyof typeof ZONE_BOXES]]>)
        .filter(([zone]) => zone !== "shelf" && zone !== "crate")
        .map(([, zone]) => occluder(zone.min, zone.max)),
    ...(PHONE_FRAMES.shelf ? [turnedOccluder(PHONE_FRAMES.shelf)] : [occluder(ZONE_BOXES.shelf.min, ZONE_BOXES.shelf.max)]),
    // The crate turned to its camera, from its base to over the CDs (its zone box reaches over
    // the whole pallet top and higher, and would hide the wall seen over its flaps)
    ...(PHONE_FRAMES.crate ? [turnedOccluder(PHONE_FRAMES.crate)] : [occluder(ZONE_BOXES.crate.min, ZONE_BOXES.crate.max)]),
    occluder([-1.1, 0, 0.92], [1.1, 0.86, 1.88]), // couch
    occluder([-0.62, 0, -0.12], [0.62, 0.48, 0.52]), // coffee table
    occluder([COUNTER.xWall, 0, COUNTER.back - COUNTER.overhang], [COUNTER.xEnd + COUNTER.overhang, COUNTER_TOP_Y, COUNTER.front + COUNTER.overhang]),
    occluder([COUNTER.returnX - COUNTER.overhang, 0, COUNTER.returnZ], [COUNTER.xEnd + COUNTER.overhang, COUNTER_TOP_Y, COUNTER.back]),
    occluder([-4.06, 2.02, 1.57], [-2.94, 2.58, 1.63]), // menu board
    occluder([2.7, 0, -0.12], [4.1, ANCHORS.crate[1], 1.32]), // pallet table
    occluder([3.13, 0, 2.98], [4.37, 1.9, 3.48]), // wire shelving
    occluder([-2.5, 0, 2.85], [-1.8, 0.82, 3.45]), // boxes by the shutter
    occluder([3.7, 0, 1.5], [4.4, 0.82, 2.1]), // boxes by the crate
];

/** The front wall and facade, while they're drawn (cut away for the phone's look-in pose); made on first use, after the layout constants */
let frontOccluders: Occluder[] | null = null;
function getFrontOccluders(): Occluder[] {
    const z = ROOM.max[2];
    frontOccluders ??= [
        occluder([-6, 0, z], [-OPENING_HALF_WIDTH, 4, z + WALL_THICKNESS]),
        occluder([OPENING_HALF_WIDTH, 0, z], [6, 4, z + WALL_THICKNESS]),
        occluder([-OPENING_HALF_WIDTH, OPENING_TOP, z], [OPENING_HALF_WIDTH, 4, z + WALL_THICKNESS]),
    ];
    return frontOccluders;
}

const _toCentre = new Vector3();
const _onPlane = new Vector3();
const _blocked = new Vector3();
const _localRay = new Ray();

/** The placement a ray meets first (the top layer where pieces overlap), or null if furniture is in the way */
function pickPoster(ray: Ray, frontDrawn: boolean): number | null {
    let best = -1;
    let bestDistance = Infinity;
    // Top layer first: an earlier (lower) layer only wins when it's clearly nearer (another wall)
    for (let i = POSTER_FRAMES.length - 1; i >= 0; i--) {
        const frame = POSTER_FRAMES[i];
        const facing = ray.direction.dot(frame.normal);
        if (facing > -1e-4) continue;
        const distance = _toCentre.subVectors(frame.centre, ray.origin).dot(frame.normal) / facing;
        if (distance <= 0 || distance >= bestDistance - 0.02) continue;
        _onPlane.copy(ray.direction).multiplyScalar(distance).add(ray.origin).sub(frame.centre);
        if (Math.abs(_onPlane.dot(frame.right)) > frame.halfW || Math.abs(_onPlane.dot(frame.up)) > frame.halfH) continue;
        best = i;
        bestDistance = distance;
    }
    if (best < 0) return null;
    for (const { box, toLocal } of frontDrawn ? [...POSTER_OCCLUDERS, ...getFrontOccluders()] : POSTER_OCCLUDERS) {
        // A turned box: test in its own frame (a rigid move keeps distances)
        const local = toLocal ? _localRay.copy(ray).applyMatrix4(toLocal) : ray;
        if (local.intersectBox(box, _blocked) && _blocked.distanceTo(local.origin) < bestDistance - 0.03) return null;
    }
    return best;
}

/** Pointer travel (px) past which a press is a drag, not a click (as Hotspot) */
const POSTER_CLICK_SLOP = 8;

/** The pointer cursor goes on the stage, which owns the pointer stream (as Hotspot) */
function styleStageCursor(stage: HTMLElement | undefined, pointer: boolean): void {
    if (stage) stage.style.cursor = pointer ? "pointer" : "";
}

type LoadedImage = HTMLImageElement;

function loadImage(src: string): Promise<LoadedImage> {
    return new Promise((resolve, reject) => {
        const image = new Image();
        image.decoding = "async";
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error(`Could not load ${src}`));
        image.src = src;
    });
}


// ── Wall surface: painted brick with the camo washed over it ───────────────────

/** Metres of wall one repeat of the wall texture covers: eight bricks by sixteen courses */
const WALL_TILE: readonly [number, number] = [1.8, 1.2];
const CONCRETE_TILE = 2;
const CAMO_TILE = 0.9;
/** The full-strength camo band, like the site's .tiger-camo-strip */
const BAND: readonly [number, number] = [1.02, 1.2];

function paintWall(canvas: HTMLCanvasElement, brick: HTMLCanvasElement, camo: LoadedImage | null): void {
    const context = canvas.getContext("2d");
    if (!context) return;
    const size = canvas.width;
    // The brick canvas is one 0.9 × 0.6 m patch; the wall texture is 2 × 2 of them
    for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) context.drawImage(brick, (i * size) / 2, (j * size) / 2, size / 2, size / 2);
    if (camo) {
        // The site's white camo: the pattern under a cream wash (globals.css .tiger-camo-surface)
        context.globalCompositeOperation = "multiply";
        context.globalAlpha = 0.24;
        context.drawImage(camo, 0, 0, size, size);
        context.globalAlpha = 1;
        context.globalCompositeOperation = "source-over";
    }
}

// ── Layout constants ───────────────────────────────────────────────────────────

const WALL_THICKNESS = 0.25;

const CABINET = { width: 1.1, depth: 0.5, height: ANCHORS.stereoUnit[1] } as const;

// ── Building the room ──────────────────────────────────────────────────────────

export interface ShellGeometry {
    concrete: BufferGeometry;
    wall: BufferGeometry;
    camo: BufferGeometry;
    posters: BufferGeometry;
    matte: BufferGeometry;
    metal: BufferGeometry;
    /** The coffee table's top, under the book and the magazine: walnut grain (one draw call) */
    tableTop: BufferGeometry;
    /** The front wall, facade and shutter: cut away when the camera looks in from above the opening */
    front: BufferGeometry;
    frontMetal: BufferGeometry;
}

function buildArchitecture(): { concrete: BufferGeometry; wall: BufferGeometry; front: BufferGeometry; camo: BufferGeometry } {
    const [x0, , z0] = ROOM.min;
    const [x1, y1, z1] = ROOM.max;
    const X = new Vector3(1, 0, 0);
    const Y = new Vector3(0, 1, 0);
    const Z = new Vector3(0, 0, 1);
    const negX = X.clone().negate();
    const negZ = Z.clone().negate();

    // Floor inside and the sidewalk out front, then the ceiling
    const floor = new PartBuilder();
    const floorUv = (p: Vector3): [number, number] => [p.x / CONCRETE_TILE, -p.z / CONCRETE_TILE];
    floor.grid(new Vector3(x0, 0, z1), X, negZ, x1 - x0, z1 - z0, 0.2, "#e4e0d8", floorUv);
    floor.grid(new Vector3(-6, 0, 8), X, negZ, 12, 8 - z1, 0.4, "#9c9890", floorUv);
    const ceiling = new PartBuilder();
    ceiling.grid(new Vector3(x0, y1, z0), X, Z, x1 - x0, z1 - z0, 0.3, "#3d3c39", (p) => [p.x / 2.5, p.z / 2.5]);
    const concrete = mergeBuilt([floor.build(floorShade), ceiling.build(wallShade)]);

    // Walls: dark wainscot below the band, cream paint above it
    const walls = new PartBuilder();
    const front = new PartBuilder();
    const band = new PartBuilder();
    const lower = "#4f524b";
    const upper = "#dedad1";
    const wallUv = (horizontal: (p: Vector3) => number) => (p: Vector3): [number, number] => [horizontal(p) / WALL_TILE[0], p.y / WALL_TILE[1]];
    const bandUv = (horizontal: (p: Vector3) => number) => (p: Vector3): [number, number] => [horizontal(p) / CAMO_TILE, (p.y - BAND[0]) / CAMO_TILE];

    /**
     * One wall's inside face from `start` along `dir`, skipping an optional opening. The front
     * wall goes into its own builder (so it can be cut away) and skips the camo band.
     */
    const insideWall = (
        start: Vector3,
        dir: Vector3,
        length: number,
        horizontal: (p: Vector3) => number,
        opening?: { from: number; to: number; top: number }
    ) => {
        const target = opening ? front : walls;
        const runs: Array<[number, number, number]> = opening
            ? [
                  [0, opening.from, 0],
                  [opening.to, length, 0],
              ]
            : [[0, length, 0]];
        for (const [a, b] of runs) {
            const origin = start.clone().addScaledVector(dir, a);
            const span = b - a;
            if (opening) target.grid(origin, dir, Y, span, BAND[1], 0.25, lower, wallUv(horizontal));
            else {
                target.grid(origin, dir, Y, span, BAND[0], 0.25, lower, wallUv(horizontal));
                band.grid(origin.clone().setY(BAND[0]), dir, Y, span, BAND[1] - BAND[0], 0.25, "#ffffff", bandUv(horizontal));
            }
            target.grid(origin.clone().setY(BAND[1]), dir, Y, span, y1 - BAND[1], 0.25, upper, wallUv(horizontal));
        }
        if (opening) {
            const origin = start.clone().addScaledVector(dir, opening.from).setY(opening.top);
            target.grid(origin, dir, Y, opening.to - opening.from, y1 - opening.top, 0.25, upper, wallUv(horizontal));
        }
    };

    insideWall(new Vector3(x0, 0, z0), X, x1 - x0, (p) => p.x); // back, facing +z
    insideWall(new Vector3(x0, 0, z1), negZ, z1 - z0, (p) => -p.z); // left, facing +x
    insideWall(new Vector3(x1, 0, z0), Z, z1 - z0, (p) => p.z); // right, facing −x
    insideWall(new Vector3(x1, 0, z1), negX, x1 - x0, (p) => -p.x, {
        from: x1 - OPENING_HALF_WIDTH,
        to: x1 + OPENING_HALF_WIDTH,
        top: OPENING_TOP,
    }); // front, facing −z, with the shutter opening

    // The street face and the opening's reveals, painted a dirtier tone
    const facade = "#7d746c";
    const outerZ = z1 + WALL_THICKNESS;
    const facadeUv = wallUv((p) => p.x);
    front.grid(new Vector3(-6, 0, outerZ), X, Y, 6 - OPENING_HALF_WIDTH, 4, 0.5, facade, facadeUv);
    front.grid(new Vector3(OPENING_HALF_WIDTH, 0, outerZ), X, Y, 6 - OPENING_HALF_WIDTH, 4, 0.5, facade, facadeUv);
    front.grid(new Vector3(-OPENING_HALF_WIDTH, OPENING_TOP, outerZ), X, Y, OPENING_HALF_WIDTH * 2, 4 - OPENING_TOP, 0.5, facade, facadeUv);
    const revealUv = wallUv((p) => p.z);
    front.grid(new Vector3(-OPENING_HALF_WIDTH, 0, outerZ), negZ, Y, WALL_THICKNESS, OPENING_TOP, 0.25, facade, revealUv); // left reveal faces +x
    front.grid(new Vector3(OPENING_HALF_WIDTH, 0, z1), Z, Y, WALL_THICKNESS, OPENING_TOP, 0.25, facade, revealUv); // right reveal faces −x
    front.grid(new Vector3(-OPENING_HALF_WIDTH, OPENING_TOP, z1), X, Z, OPENING_HALF_WIDTH * 2, WALL_THICKNESS, 0.25, facade, (p) => [p.x / WALL_TILE[0], p.z / WALL_TILE[1]]); // head faces −y

    return { concrete, wall: walls.build(wallShade), front: front.build(wallShade), camo: band.build(wallShade) };
}

function mergeBuilt(geometries: BufferGeometry[]): BufferGeometry {
    const builder = new PartBuilder();
    for (const geometry of geometries) builder.add(geometry, null, "#ffffff");
    return builder.build();
}

/** Three stacked pallets, square to the crate, the top deck at the crate's base */
function addPalletTable(matte: PartBuilder): void {
    const [cx, top, cz] = ANCHORS.crate;
    const frame = new Matrix4().makeRotationY(CRATE_YAW).setPosition(cx, 0, cz);
    const length = 1.2;
    const palletHeight = top / 3;
    const board = 0.022;
    const random = seededRandom(13);
    for (let level = 0; level < 3; level++) {
        const base = level * palletHeight;
        const wood = PALETTE.pallet[level];
        // Bottom boards and the three stringers
        for (const x of [-0.35, 0, 0.35]) {
            matte.box([0.1, board, length], [x, base + board / 2, 0], wood, { frame });
            matte.box([0.09, palletHeight - board * 2, length - 0.02], [x, base + palletHeight / 2, 0], PALETTE.pallet[(level + 1) % 3], { frame });
        }
        // Top deck: seven boards with gaps, each a slightly different weathering
        for (let i = 0; i < 7; i++) {
            const x = -0.35 + (i * 0.7) / 6;
            matte.box([0.088, board, length], [x, base + palletHeight - board / 2, 0], PALETTE.pallet[Math.floor(random() * 3)], { frame });
        }
    }
}

function addCouch(matte: PartBuilder, camo: PartBuilder, metal: PartBuilder): void {
    const [cx, , cz] = ANCHORS.couch;
    const seatFront = cz - 0.45;
    // Upholstered in the camo, with black leather arms
    camo.box([2.1, 0.32, 0.88], [cx, 0.26, cz], "#ffffff", { uvScale: [2.2, 0.36] });
    camo.box([2.1, 0.42, 0.2], [cx, 0.63, cz + 0.35], "#ffffff", { uvScale: [2.2, 0.46] });
    for (const side of [-1, 1]) {
        matte.box([0.17, 0.26, 0.88], [cx + side * 0.965, 0.55, cz], PALETTE.leather);
        for (const z of [cz - 0.38, cz + 0.38]) metal.box([0.05, 0.1, 0.05], [cx + side * 0.98, 0.05, z], PALETTE.black);
    }
    for (const x of [-0.6, 0, 0.6]) {
        camo.box([0.58, 0.14, 0.66], [cx + x, 0.49, seatFront + 0.38], "#ffffff", { uvScale: [0.62, 0.7] });
        camo.box([0.56, 0.34, 0.12], [cx + x, 0.67, cz + 0.19], "#ffffff", { uvScale: [0.6, 0.38] });
    }
}

function addTable(matte: PartBuilder, metal: PartBuilder, wood: PartBuilder): void {
    const [tx, top, tz] = ANCHORS.table;
    // The top is its own mesh with a walnut grain picture (white: the picture is the colour)
    wood.span([tx - 0.6, top - 0.04, tz - 0.3], [tx + 0.6, top, tz + 0.3], "#ffffff");
    matte.span([tx - 0.54, 0.11, tz - 0.25], [tx + 0.54, 0.13, tz + 0.25], PALETTE.walnut);
    for (const x of [-0.54, 0.54]) for (const z of [-0.25, 0.25]) metal.cylinder(0.012, top - 0.04, [tx + x, (top - 0.04) / 2, tz + z], PALETTE.black, { segments: 6 });
    // The rug under the table and the couch's front legs
    matte.span([-1.3, 0, -0.45], [1.3, 0.008, 1.45], PALETTE.rug);
    matte.span([-1.15, 0.008, -0.3], [1.15, 0.009, 1.3], PALETTE.rugInner);
}

/**
 * The counter (lib/room/stations COUNTER), the till on it and the menu board hung over it. The
 * new-release display that stands beside the till is its own component (NewReleaseDisplay)
 */
function addCounter(matte: PartBuilder, camo: PartBuilder, metal: PartBuilder): void {
    const { front, back, xWall, xEnd, returnX, returnZ, height, top, overhang } = COUNTER;
    matte.span([xWall, 0, back], [xEnd, height, front], PALETTE.laminate);
    matte.span([returnX, 0, returnZ], [xEnd, height, back], PALETTE.laminate);
    // Kick plate and the camo front panel
    matte.span([xWall, 0, front], [xEnd, 0.1, front + 0.01], PALETTE.black);
    camo.span([xWall + 0.12, 0.2, front], [xEnd - 0.12, 0.88, front + 0.008], "#ffffff");
    // Butcher-block top with a lip
    matte.span([xWall, height, back - overhang], [xEnd + overhang, height + top, front + overhang], PALETTE.oak);
    matte.span([returnX - overhang, height, returnZ], [xEnd + overhang, height + top, back - overhang], PALETTE.oak);

    // The till: its body, and the customer display tilted toward the front
    const [rx, ry, rz] = ANCHORS.register;
    matte.box([REGISTER_SIZE.width, 0.12, REGISTER_SIZE.depth], [rx, ry + 0.06, rz], "#2a2a2c");
    matte.box([0.3, 0.17, 0.035], [rx, ry + 0.2, rz + 0.02], "#1a1a1b", { turn: [-0.35, 0, 0] });
    matte.box([0.26, 0.12, 0.004], [rx, ry + 0.205, rz + 0.04], "#1f3a36", { turn: [-0.35, 0, 0] });
    // The menu board hung over the counter on two wires, facing the customers
    const board: Vec3 = [-3.5, 2.3, 1.6];
    matte.box([1.1, 0.52, 0.03], board, "#161617");
    for (let i = 0; i < 5; i++) {
        matte.box(
            [i === 0 ? 0.5 : 0.8, i === 0 ? 0.06 : 0.025, 0.004],
            [board[0] - (i === 0 ? 0.2 : 0.05), board[1] + 0.17 - i * 0.085, board[2] + 0.017],
            "#e9e4d6"
        );
    }
    for (const dx of [-0.45, 0.45]) metal.cylinder(0.003, 0.62, [board[0] + dx, 2.87, board[2]], PALETTE.steel, { segments: 4 });
}

function addCabinet(matte: PartBuilder, metal: PartBuilder): void {
    const [cx, , cz] = ANCHORS.stereoCabinet;
    const { width, depth, height } = CABINET;
    matte.span([cx - width / 2, 0.06, cz - depth / 2], [cx + width / 2, height - 0.03, cz + depth / 2], PALETTE.laminate);
    matte.span([cx - width / 2 - 0.015, height - 0.03, cz - depth / 2 - 0.01], [cx + width / 2 + 0.015, height, cz + depth / 2 + 0.015], "#2a2724");
    // Smoked glass doors with a centre split
    matte.span([cx - width / 2 + 0.04, 0.12, cz + depth / 2], [cx - 0.006, height - 0.08, cz + depth / 2 + 0.008], "#0f1214");
    matte.span([cx + 0.006, 0.12, cz + depth / 2], [cx + width / 2 - 0.04, height - 0.08, cz + depth / 2 + 0.008], "#0f1214");
    for (const x of [-0.03, 0.03]) metal.box([0.012, 0.12, 0.016], [cx + x, height / 2, cz + depth / 2 + 0.014], PALETTE.steel);
    for (const x of [-1, 1]) for (const z of [-1, 1]) metal.box([0.04, 0.06, 0.04], [cx + x * (width / 2 - 0.05), 0.03, cz + z * (depth / 2 - 0.05)], PALETTE.black);
}

function addStorage(matte: PartBuilder, metal: PartBuilder): void {
    // Wire shelving against the front wall, right of the shutter, loaded with stock
    const [sx0, sx1, sz0, sz1] = [3.15, 4.35, 3.0, 3.46];
    for (const x of [sx0, sx1]) for (const z of [sz0, sz1]) metal.box([0.025, 1.9, 0.025], [x, 0.95, z], PALETTE.steel);
    for (const y of [0.15, 0.8, 1.4, 1.88]) metal.span([sx0, y - 0.012, sz0], [sx1, y, sz1], PALETTE.galvanised);
    const random = seededRandom(5);
    for (const y of [0.15, 0.8, 1.4]) {
        let x = sx0 + 0.04;
        while (x < sx1 - 0.25) {
            const w = 0.22 + random() * 0.18;
            const h = 0.18 + random() * 0.24;
            matte.box([w, h, 0.36], [x + w / 2, y + h / 2, (sz0 + sz1) / 2], random() > 0.4 ? PALETTE.kraft : PALETTE.kraftDark, { yaw: (random() - 0.5) * 0.08 });
            x += w + 0.03;
        }
    }
    // Box stacks: by the shutter and by the crate
    for (const [bx, bz, yaw] of [
        [-2.15, 3.15, 0.1],
        [4.05, 1.8, -0.15],
    ] as const) {
        matte.box([0.6, 0.42, 0.48], [bx, 0.21, bz], PALETTE.kraft, { yaw });
        matte.box([0.5, 0.36, 0.42], [bx + 0.03, 0.6, bz - 0.02], PALETTE.kraftDark, { yaw: yaw + 0.12 });
    }
    // Fire extinguisher by the door
    matte.cylinder(0.075, 0.46, [-1.9, 0.33, 3.4], PALETTE.red, { segments: 14 });
    metal.cylinder(0.02, 0.08, [-1.9, 0.6, 3.4], PALETTE.black, { segments: 8 });
}

function addCeiling(matte: PartBuilder, metal: PartBuilder): void {
    const [x0, , z0] = ROOM.min;
    const [x1, y1, z1] = ROOM.max;
    // Joists across the short span, painted out black
    for (let x = x0 + 0.3; x < x1 - 0.1; x += 0.6) matte.span([x - 0.035, y1 - 0.22, z0], [x + 0.035, y1, z1], PALETTE.joist);
    // Pipes along the back and a conduit down the middle
    metal.cylinder(0.055, x1 - x0, [0, 2.93, -3.15], PALETTE.steel, { axis: "x", segments: 14 });
    metal.cylinder(0.022, x1 - x0, [0, 2.97, -2.95], PALETTE.copper, { axis: "x", segments: 10 });
    metal.cylinder(0.014, z1 - z0, [0.6, 2.97, 0], PALETTE.galvanised, { axis: "z", segments: 8 });
    metal.cylinder(0.05, 2.93, [x0 + 0.13, 2.93 / 2, z0 + 0.13], PALETTE.steel, { segments: 14 });
    for (const x of [-3, -1.5, 0, 1.5, 3]) metal.box([0.03, 0.09, 0.14], [x, 3.01, -3.1], PALETTE.black);
    // Fixture housings, sockets and the pendant's cord and socket
    for (const fixture of TUBE_FIXTURES) {
        const [fx, fy, fz] = fixture.centre;
        const along = fixture.axis === "x";
        const housing: Vec3 = along ? [TUBE_LENGTH + 0.1, 0.05, 0.16] : [0.16, 0.05, TUBE_LENGTH + 0.1];
        matte.box(housing, [fx, 2.955, fz], PALETTE.enamel);
        for (const end of [-1, 1]) {
            for (const across of [-TUBE_SPACING, TUBE_SPACING]) {
                const offset = end * (TUBE_LENGTH / 2 + 0.015);
                matte.box([0.035, 0.04, 0.035], along ? [fx + offset, fy + 0.012, fz + across] : [fx + across, fy + 0.012, fz + offset], PALETTE.enamel);
            }
        }
    }
    const [px, py, pz] = PENDANT_BULB;
    metal.cylinder(0.004, y1 - (py + 0.1), [px, (y1 + py + 0.1) / 2, pz], PALETTE.black, { segments: 5 });
    metal.cylinder(0.018, 0.06, [px, py + 0.085, pz], PALETTE.brass, { segments: 10 });
}

/**
 * The wall screen's body over the stereo (lib/room/stations WALL_SCREEN): a slim black panel
 * on a flat wall mount, a dark metal bezel standing a few millimetres proud of the glass round
 * it (a deeper chin at the bottom), and its power cable running down the wall to behind the
 * cabinet. Baked with the rest of the furniture, so it costs no draw call of its own; the lit
 * glass is StereoScreen's
 */
function addWallScreen(matte: PartBuilder, metal: PartBuilder): void {
    const { centre, picture, border, standoff, glassZ, lip } = WALL_SCREEN;
    const { left, right, bottom, top } = wallScreenBounds();
    const wall = ROOM.min[2];
    const back = wall + standoff;
    // The panel itself, its face just behind the glass
    matte.span([left, bottom, back], [right, top, glassZ - 0.0008], "#0d0d0f");
    // The thicker electronics housing behind the lower half, and the mount's plate on the wall
    matte.span([left + 0.1, bottom + 0.06, back - 0.012], [right - 0.1, centre[1] + 0.12, back], "#121214");
    matte.span([centre[0] - 0.2, centre[1] - 0.16, wall], [centre[0] + 0.2, centre[1] + 0.14, back - 0.012], PALETTE.black);
    // The bezel: four strips round the glass, proud of it by the lip
    const glassLeft = centre[0] - picture.width / 2 - border;
    const glassRight = centre[0] + picture.width / 2 + border;
    const glassBottom = centre[1] - picture.height / 2 - border;
    const glassTop = centre[1] + picture.height / 2 + border;
    const front = glassZ + lip;
    const face = glassZ - 0.004;
    const trim = "#232427";
    metal.span([left, glassTop, face], [right, top, front], trim);
    metal.span([left, bottom, face], [right, glassBottom, front], trim);
    metal.span([left, glassBottom, face], [glassLeft, glassTop, front], trim);
    metal.span([glassRight, glassBottom, face], [right, glassTop, front], trim);
    // The power cable, in a flat cover strip screwed to the wall: out of the bottom right of the
    // set, down to behind the cabinet. 2.6 cm wide so it stays one unbroken line at Low's render
    // size on a phone (a bare 9 mm cable broke into dashes there), and a box is fewer triangles
    const cableX = centre[0] + 0.42;
    const cableTop = bottom + 0.02;
    const cableBottom = ANCHORS.stereoUnit[1] - 0.05;
    matte.span([cableX - 0.013, cableBottom, wall], [cableX + 0.013, cableTop, wall + 0.011], "#141416");
}

function addShutter(metal: PartBuilder): void {
    const [, , z1] = ROOM.max;
    const half = OPENING_HALF_WIDTH;
    // The rolled shutter on its drum above the opening, inside
    metal.cylinder(0.21, half * 2 + 0.2, [0, OPENING_TOP + 0.26, z1 - 0.24], PALETTE.galvanised, { axis: "x", segments: 20 });
    for (const side of [-1, 1]) metal.box([0.02, 0.5, 0.5], [side * (half + 0.11), OPENING_TOP + 0.26, z1 - 0.24], PALETTE.steel);
    // Guide rails down both sides, and the bottom bar tucked up at the head
    for (const side of [-1, 1]) {
        metal.box([0.07, OPENING_TOP, 0.09], [side * (half - 0.03), OPENING_TOP / 2, z1 + 0.05], PALETTE.steel);
        metal.box([0.05, OPENING_TOP, 0.05], [side * (half + 0.02), OPENING_TOP / 2, z1 + WALL_THICKNESS + 0.02], PALETTE.steel);
    }
    metal.box([half * 2 - 0.08, 0.07, 0.06], [0, OPENING_TOP - 0.035, z1 + 0.06], PALETTE.steel);
    for (let i = 0; i < 3; i++) metal.box([half * 2 - 0.08, 0.035, 0.022], [0, OPENING_TOP + 0.02 + i * 0.045, z1 + 0.06], PALETTE.galvanised);
}

/** The live shell's geometry (also built by bake/bounds-check, to compare with the glb's parts) */
export function buildShell(tier: QualityTier): ShellGeometry {
    const { concrete, wall, front, camo: band } = buildArchitecture();
    const matte = new PartBuilder();
    const metal = new PartBuilder();
    const camo = new PartBuilder();
    const tableTop = new PartBuilder();
    addPalletTable(matte);
    addCouch(matte, camo, metal);
    addTable(matte, metal, tableTop);
    addCounter(matte, camo, metal);
    addCabinet(matte, metal);
    addStorage(matte, metal);
    addCeiling(matte, metal);
    addWallScreen(matte, metal);
    const frontMetal = new PartBuilder();
    addShutter(frontMetal);
    const shade = propShade(tier);
    const camoProps = camo.build((p, n, out) => {
        bakeLight(p, n, out, 1.1);
        out.multiplyScalar(propOcclusion(p, n));
    });
    return {
        concrete,
        wall,
        camo: mergeBuilt([band, camoProps]),
        posters: posterGeometry(tier),
        matte: matte.build(shade),
        metal: metal.build(shade),
        tableTop: tableTop.build(shade),
        front,
        frontMetal: frontMetal.build(shade),
    };
}

// ── Textures ───────────────────────────────────────────────────────────────────

const KEYS = {
    concrete: "shell:concrete",
    wall: "shell:wall",
    camo: "shell:camo",
    posters: "shell:posters",
} as const;

interface ShellTextures {
    concrete: Texture;
    wall: CanvasTexture;
    camo: Texture;
    /** The poster atlas: a clear 1 × 1 until the image arrives */
    posters: Texture;
    /** The brick patch the wall texture is painted from */
    brick: HTMLCanvasElement;
}

function canvasTexture(size: number): CanvasTexture {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size;
    const texture = new CanvasTexture(canvas);
    texture.colorSpace = SRGBColorSpace;
    return texture;
}

function createTextures(tier: QualityTier, anisotropy: number): ShellTextures {
    const budget = TIER_BUDGETS[tier];
    const surface = Math.min(budget.maxTextureSize, tier === "low" ? 512 : 1024);
    const concrete = concreteTexture(surface);
    const brickPatch = brickTexture(surface / 2);
    const brick = brickPatch.image as HTMLCanvasElement;
    brickPatch.dispose();

    const wall = canvasTexture(surface);
    paintWall(wall.image as HTMLCanvasElement, brick, null);

    // The camo tile starts as a flat olive until the art arrives
    const camo = canvasTexture(4);
    const camoContext = (camo.image as HTMLCanvasElement).getContext("2d");
    if (camoContext) {
        camoContext.fillStyle = "#6d7356";
        camoContext.fillRect(0, 0, 4, 4);
    }

    // The poster atlas, clear until it loads (loadArt swaps the picture in)
    const posters = canvasTexture(1);

    for (const texture of [concrete, wall, camo]) {
        texture.wrapS = texture.wrapT = RepeatWrapping;
        texture.anisotropy = anisotropy;
    }
    posters.anisotropy = anisotropy;

    textureCache.put(KEYS.concrete, concrete, { pinned: true });
    textureCache.put(KEYS.wall, wall, { pinned: true });
    textureCache.put(KEYS.camo, camo, { pinned: true });
    textureCache.put(KEYS.posters, posters, { pinned: true });
    return { concrete, wall, camo, posters, brick };
}

/** Swap the placeholders for the real art once it arrives; resolves when everything is in */
async function loadArt(tier: QualityTier, isPhone: boolean, textures: ShellTextures, isCurrent: () => boolean, onChange: () => void): Promise<void> {
    const camoWidth = tier === "low" ? 640 : 1080;
    const camoJob = loadImage(optimizedUrl("/brand/tiger-camo-tile.webp", camoWidth, 85)).then((image) => {
        if (!isCurrent()) return;
        const camoCanvas = textures.camo.image as HTMLCanvasElement;
        camoCanvas.width = camoCanvas.height = Math.min(camoWidth, TIER_BUDGETS[tier].maxTextureSize);
        camoCanvas.getContext("2d")?.drawImage(image, 0, 0, camoCanvas.width, camoCanvas.height);
        // A resized canvas needs a fresh GPU texture, not an update of the old 4 × 4 one
        textures.camo.dispose();
        textures.camo.needsUpdate = true;
        textureCache.touch(KEYS.camo);
        paintWall(textures.wall.image as HTMLCanvasElement, textures.brick, image);
        textures.wall.needsUpdate = true;
        onChange();
    });
    // The poster atlas: one prebuilt image, 2048² on a desktop, 1024² on Low and phones (a
    // phone's screen shows a wall of them at a few hundred pixels; 2048 would cost 21 MB of its
    // 128 MB budget). The same layout and cells at either size
    const size = Math.min(TIER_BUDGETS[tier].maxTextureSize, isPhone ? ATLAS_BASE / 2 : ATLAS_BASE);
    const atlas = await loadImage(size >= ATLAS_BASE ? POSTER_ATLAS.url2048 : POSTER_ATLAS.url1024)
        .then((image) => image.decode().then(() => image, () => image))
        .catch(() => null);
    if (atlas && isCurrent()) {
        textures.posters.image = atlas;
        // A new size needs a fresh GPU texture, not an update of the 1 × 1 placeholder
        textures.posters.dispose();
        textures.posters.needsUpdate = true;
        textureCache.touch(KEYS.posters);
        onChange();
    }
    await camoJob.catch(() => undefined);
}

interface ShellArt {
    promise: Promise<void>;
    resolve: () => void;
    done: boolean;
}

function newShellArt(): ShellArt {
    const art: ShellArt = { promise: Promise.resolve(), resolve: () => {}, done: false };
    art.promise = new Promise<void>((resolve) => {
        art.resolve = () => {
            art.done = true;
            resolve();
        };
    });
    return art;
}

let shellArt: ShellArt = newShellArt();
shellArt.resolve();

/**
 * The deferred a Shell mount resolves: a new one per canvas generation (the last one is
 * resolved), or the same one while it is still open. So a baked Shell that falls back to the
 * live room leaves its deferred to the LiveShell that replaces it, and Readiness waits on that.
 */
function startShellArt(): ShellArt {
    if (shellArt.done) shellArt = newShellArt();
    return shellArt;
}

/**
 * Resolves once the shell is ready to show: live, its downloaded art (camo, posters) painted in;
 * baked, the patched glb in the scene. For the loader (RoomScene Readiness)
 */
export function whenShellArtReady(): Promise<void> {
    return shellArt.promise;
}

// ── Posters pick and hover, and the front-wall cut-away (both variants) ───────

interface PosterPicking {
    onClick: (event: ThreeEvent<MouseEvent>) => void;
    onPointerMove: (event: ThreeEvent<PointerEvent>) => void;
    onPointerOut: () => void;
}

/** Click a piece on the walls to see it large, with its credit (hud/PosterLightbox) */
function usePosterPicking(front: RefObject<Group | null>): PosterPicking {
    const stage = useThree((state) => state.events.connected) as HTMLElement | undefined;
    const pointing = useRef(false);
    const setPointing = (on: boolean) => {
        if (pointing.current === on) return;
        pointing.current = on;
        styleStageCursor(stage, on);
    };
    const pickAt = (ray: Ray): number | null => {
        const room = useRoomStore.getState();
        if (!room.ready || room.station === "entrance") return null;
        return pickPoster(ray, front.current?.visible ?? true);
    };
    useEffect(
        () => () => {
            if (pointing.current) styleStageCursor(stage, false);
        },
        [stage]
    );
    return {
        onClick: (event) => {
            if (event.delta > POSTER_CLICK_SLOP) return;
            const index = pickAt(event.ray);
            if (index === null) return;
            event.stopPropagation();
            setPointing(false);
            openPosterLightbox(POSTER_PLACEMENTS[index].art);
        },
        onPointerMove: (event) => {
            if (event.nativeEvent.pointerType !== "mouse") return;
            setPointing(pickAt(event.ray) !== null);
        },
        onPointerOut: () => setPointing(false),
    };
}

/**
 * Cut the front wall away while the camera looks in over it (the phone map pose), so the room
 * shows like a dollhouse instead of the facade above the shutter
 */
function useFrontCutaway(): RefObject<Group | null> {
    const front = useRef<Group>(null);
    useFrame(({ camera }) => {
        if (!front.current) return;
        front.current.visible = !(camera.position.z > FRONT_Z && camera.position.y > OPENING_TOP - 0.05);
    });
    return front;
}

// ── Component ──────────────────────────────────────────────────────────────────

/**
 * The room's shell: the baked glb (bake.mode "baked") or today's procedural room ("live": ?bake=0,
 * or after the bake failed). Either way the same poster picking and front-wall cut-away.
 */
export function Shell() {
    return useRoomStore(selectBaked) ? <BakedShell /> : <LiveShell />;
}

function LiveShell() {
    const tier = useRoomStore((state) => state.tier);
    const gl = useThree((state) => state.gl);
    const invalidate = useThree((state) => state.invalidate);

    const geometry = useMemo(() => buildShell(tier), [tier]);

    const anisotropy = Math.min(tier === "low" ? 2 : 8, gl.capabilities.getMaxAnisotropy());
    const isPhone = useRoomStore((state) => state.isPhone);
    const textures = useMemo(() => createTextures(tier, anisotropy), [tier, anisotropy]);
    // The table top's walnut: 1024 × 512 with a roughness map on Mid and High, 512 × 256 colour only on Low
    const walnut = useMemo(() => {
        const made = walnutTextures(tier === "low" ? 512 : 1024);
        made.map.anisotropy = anisotropy;
        made.roughness.anisotropy = anisotropy;
        const material =
            tier === "low"
                ? new MeshBasicMaterial({ map: made.map, vertexColors: true })
                : new MeshStandardMaterial({ map: made.map, roughnessMap: made.roughness, vertexColors: true, metalness: 0, roughness: 1, envMapIntensity: 0.7 });
        material.name = "table-walnut";
        return { ...made, material };
    }, [tier, anisotropy]);
    useEffect(
        () => () => {
            walnut.material.dispose();
            walnut.map.dispose();
            walnut.roughness.dispose();
        },
        [walnut]
    );

    const materials = useMemo(
        () => ({
            concrete: new MeshBasicMaterial({ map: textures.concrete, vertexColors: true }),
            wall: new MeshBasicMaterial({ map: textures.wall, vertexColors: true }),
            camo: new MeshBasicMaterial({ map: textures.camo, vertexColors: true }),
            posters: new MeshBasicMaterial({ map: textures.posters, vertexColors: true, transparent: true, depthWrite: false }),
            matte: createPropMaterial(tier, "matte"),
            metal: createPropMaterial(tier, "metal"),
        }),
        [textures, tier]
    );

    useEffect(() => {
        let current = true;
        const art = startShellArt();
        void loadArt(tier, isPhone, textures, () => current, invalidate)
            .catch(() => undefined)
            .then(() => art.resolve());
        return () => {
            current = false;
        };
    }, [tier, isPhone, textures, invalidate]);

    useEffect(() => () => Object.values(geometry).forEach((g) => g.dispose()), [geometry]);

    const front = useFrontCutaway();
    const picking = usePosterPicking(front);
    useEffect(
        () => () => {
            Object.values(materials).forEach((m) => m.dispose());
            // Release only what's still ours: a remount may already have put new textures under these keys
            (Object.keys(KEYS) as Array<keyof typeof KEYS>).forEach((name) => {
                if (textureCache.get(KEYS[name]) === textures[name]) textureCache.release(KEYS[name]);
                else textures[name].dispose();
            });
        },
        [materials, textures]
    );

    return (
        <group name="shell">
            <mesh geometry={geometry.concrete} material={materials.concrete} raycast={noRaycast} />
            <mesh geometry={geometry.wall} material={materials.wall} raycast={noRaycast} />
            <mesh geometry={geometry.camo} material={materials.camo} raycast={noRaycast} />
            <mesh geometry={geometry.matte} material={materials.matte} raycast={noRaycast} />
            <mesh geometry={geometry.metal} material={materials.metal} raycast={noRaycast} />
            <mesh geometry={geometry.tableTop} material={walnut.material} raycast={noRaycast} />
            <mesh
                geometry={geometry.posters}
                material={materials.posters}
                renderOrder={1}
                onClick={picking.onClick}
                onPointerMove={picking.onPointerMove}
                onPointerOut={picking.onPointerOut}
            />
            <group ref={front}>
                <mesh geometry={geometry.front} material={materials.wall} raycast={noRaycast} />
                <mesh geometry={geometry.frontMetal} material={materials.metal} raycast={noRaycast} />
            </group>
        </group>
    );
}

// ── The baked shell ────────────────────────────────────────────────────────────

/**
 * The baked room (bake/baked-room: the glb with its lightmaps), loaded once per visit and kept
 * across canvas remounts. Its objects are added imperatively to React-owned groups (never as
 * <primitive>: R3F would reuse a stale instance on a remount) and removed in the cleanup:
 * gltf.scene and the posters under the shell group, the front wall and the shutter under the
 * cut-away group. The posters are picked through an invisible hit mesh on the glb's own poster
 * geometry (the glb never raycasts), with today's handlers.
 *
 * On mount: the room for this tier (applyBakeTier: what's held for the tier, the rest from the
 * glb), status "first-frame", the art deferred resolved (Readiness compiles and lifts the shutter).
 * After `ready`: the tier's upgrades at idle. Any load error: the live room, for the visit.
 */
function BakedShell() {
    const tier = useRoomStore((state) => state.tier);
    const isPhone = useRoomStore((state) => state.isPhone);
    const ready = useRoomStore((state) => state.ready);
    const liveParts = useRoomStore((state) => state.bake.liveParts);
    const gl = useThree((state) => state.gl);
    const get = useThree((state) => state.get);
    const invalidate = useThree((state) => state.invalidate);

    const group = useRef<Group>(null);
    const front = useFrontCutaway();
    const [room, setRoom] = useState<BakedRoom | null>(null);
    const picking = usePosterPicking(front);

    useEffect(() => {
        const shell = group.current;
        const frontGroup = front.current;
        if (!shell || !frontGroup) return;
        const art = startShellArt();
        let alive = true;
        let added: BakedRoom | null = null;
        const cached = peekBakedRoom();
        (cached ? Promise.resolve(cached) : loadBakedRoom())
            .then((loaded) => {
                if (!alive || !selectBaked(useRoomStore.getState())) return;
                applyBakeTier(loaded, bakeManifest(tier, isPhone), gl);
                // The posters are see-through and double-sided: one pass, not two (their backs face the wall)
                const posterMaterial = loaded.posters.material as MeshStandardMaterial;
                posterMaterial.forceSinglePass = true;
                shell.add(loaded.root, loaded.posters);
                frontGroup.add(loaded.wallFront, loaded.shutter);
                added = loaded;
                const store = useRoomStore.getState();
                store.setBakeStatus("first-frame");
                // The crate's flaps and the DVD tower read the room's current textures
                store.bumpBakeVersion();
                setRoom(loaded);
                art.resolve();
                invalidate();
            })
            .catch((error: unknown) => {
                if (!alive) return;
                const message = error instanceof Error ? error.message : String(error);
                useRoomStore.getState().fallBackToLive(`load: ${message}`);
                disposeBake();
            });
        return () => {
            alive = false;
            const was = added;
            if (was) {
                for (const object of [was.root, was.posters]) if (object.parent === shell) shell.remove(object);
                for (const object of [was.wallFront, was.shutter]) if (object.parent === frontGroup) frontGroup.remove(object);
            }
            // Fallen back to live (a timeout, a failure): the bake is over for this visit
            if (!selectBaked(useRoomStore.getState())) disposeBake();
            // The room itself gone (teardown, fallback): its upgrade files go with it. A tier change keeps both
            window.setTimeout(() => {
                if (!peekBakedRoom()) disposeBakeUpgrades();
            }, 0);
        };
    }, [tier, isPhone, gl, invalidate, front]);

    // Cut-out edges (the whitewash's torn top) antialiased by alpha-to-coverage only where the
    // frame really is multisampled: the canvas's own MSAA, or the grade's buffer when the grade
    // draws the scene (its sample count falls to 0 on very large frames, postfxPolicy
    // msaaSamples). Without samples, alpha-to-coverage is driver-defined (dithered or hard)
    const filmActive = useFilmLookActive();
    const size = useThree((state) => state.size);
    useEffect(() => {
        if (!room) return;
        const state = useRoomStore.getState();
        const contextMsaa = gl.getContextAttributes()?.antialias === true;
        const fullDpr = tierDpr(tier, deviceRatio(state), isPhone)[1];
        const pixels = Math.floor(size.width * fullDpr) * Math.floor(size.height * fullDpr);
        setCutoutCoverage(room, contextMsaa || (filmActive && msaaSamples(tier, pixels, isPhone) > 0));
        invalidate();
    }, [room, filmActive, size.width, size.height, tier, isPhone, gl, invalidate]);

    // Parts drawn live while baked (the crate box when the catalog changed its length): hide their glb node
    useEffect(() => {
        if (!room) return;
        const hidden: Object3D[] = [];
        for (const name of liveParts) {
            const part = BAKE_SHARED.parts.find((candidate) => candidate.name === name);
            if (!part || BAKE_SHARED.parts.filter((candidate) => candidate.node === part.node).length !== 1) continue;
            const node = room.nodes.get(part.node);
            if (!node) continue;
            node.visible = false;
            hidden.push(node);
        }
        invalidate();
        return () => hidden.forEach((node) => (node.visible = true));
    }, [room, liveParts, invalidate]);

    // Skip the glb meshes with no pixel in the frame (bake/cull): out of view by their own box,
    // and the front wall's inside face while the camera is in front of the facade. Decided in
    // scene.onBeforeRender, so with the camera of the frame being drawn
    useEffect(() => {
        if (!room) return;
        const { scene } = get();
        const culler = bakedCuller([room.root, room.posters, room.wallFront, room.shutter], room.wallFront);
        const previous = scene.onBeforeRender;
        const onBeforeRender: Scene["onBeforeRender"] = (...args) => {
            previous.apply(scene, args);
            culler.update(args[2]);
        };
        scene.onBeforeRender = onBeforeRender;
        invalidate();
        return () => {
            if (scene.onBeforeRender === onBeforeRender) scene.onBeforeRender = previous;
            culler.restore();
        };
    }, [room, get, invalidate]);

    // The tier's later textures, at idle once the room is open and the zones are in
    useEffect(() => {
        if (!room || !ready) return;
        const { scene, camera } = get();
        return scheduleBakeUpgrades({ room, manifest: bakeManifest(tier, isPhone), gl, scene, camera, invalidate, isCancelled: () => false });
    }, [room, ready, tier, isPhone, gl, get, invalidate]);

    // The hit mesh takes the glb poster node's transform (every parent above it is identity)
    const hit = useMemo(() => {
        if (!room) return null;
        const position = new Vector3();
        const quaternion = new Quaternion();
        const scale = new Vector3();
        room.posters.updateMatrix();
        room.posters.matrix.decompose(position, quaternion, scale);
        return { geometry: room.posters.geometry, position, quaternion, scale };
    }, [room]);

    return (
        <group name="shell" ref={group}>
            {hit && (
                <mesh
                    geometry={hit.geometry}
                    position={hit.position}
                    quaternion={hit.quaternion}
                    scale={hit.scale}
                    visible={false}
                    dispose={null}
                    onClick={picking.onClick}
                    onPointerMove={picking.onPointerMove}
                    onPointerOut={picking.onPointerOut}
                />
            )}
            <group ref={front} />
        </group>
    );
}
