"use client";
"use no memo";

import { useEffect, useMemo, useRef } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import {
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
    MeshStandardMaterial,
    PlaneGeometry,
    RepeatWrapping,
    SRGBColorSpace,
    Texture,
    Vector3,
    type ColorRepresentation,
    type Material,
} from "three";
import { ANCHORS, COUNTER, CRATE_YAW, CRT, DVD_TOWER, REGISTER_SIZE, ROOM, type Vec3 } from "@/lib/room/stations";
import { TIER_BUDGETS, type QualityTier } from "@/lib/room/tier";
import { useRoomStore } from "../store";
import { brickTexture, concreteTexture, seededRandom, walnutTextures } from "../textures/procedural";
import { optimizedUrl, widthFor } from "../textures/optimized-url";
import { textureCache } from "../textures/texture-cache";
import {
    BULB_COLOR,
    NEON,
    NEON_COLOR,
    PENDANT_BULB,
    TUBE_COLOR,
    TUBE_FIXTURES,
    TUBE_LENGTH,
    TUBE_SPACING,
    noRaycast,
} from "./Lights";

/**
 * The procedural 9 × 7 × 3.2 m basement shop (lib/room/stations ROOM): poured concrete floor,
 * painted brick under a white tiger-camo wash with a full-strength camo band at dado height,
 * the shutter opening with its rolled drum, exposed joists and pipes, fixture housings,
 * wheat-pasted posters from the site's own art, and the fixed furniture: the stereo cabinet,
 * the couch and rug, the coffee table, the counter, the crate's pallet table and some storage.
 *
 * Light is baked into vertex colours from the fixtures in Lights (plus floor contact shadows
 * and corner occlusion), so floor, walls, ceiling, band and posters are MeshBasic on every
 * tier. Furniture and metal are baked MeshBasic on Low and MeshStandard (albedo × occlusion,
 * lit by Lights' real lights and environment) on Mid+. Six draw calls in all, nothing raycasts.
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
    samples.push({
        position: new Vector3(NEON.centre[0], NEON.centre[1], NEON.centre[2] + 0.25),
        color: NEON_COLOR,
        intensity: 0.55,
        radius: 0.95,
        inside: true,
    });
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

type PosterId =
    | "crew"
    | "blackbook"
    | "bk"
    | "gig"
    | "lostCity"
    | "moreLife"
    | "commission"
    | "face"
    | "outline"
    | "badge"
    | "throwup"
    | "shadow"
    | "packs";

interface PosterCell {
    /** Pixel rect in a 2048² atlas (scaled down on Low) */
    rect: readonly [number, number, number, number];
    /** Art from public/, or drawn */
    src?: string;
    /** Paper with torn edges (wheat-paste), or a bare decal (paint straight on the wall) */
    paper: boolean;
}

const ATLAS_BASE = 2048;

const POSTER_CELLS: Record<PosterId, PosterCell> = {
    crew: { rect: [0, 0, 1024, 512], src: "/brand/loaf-crew-16x9.jpg", paper: true },
    blackbook: { rect: [1024, 0, 700, 512], src: "/gallery/blackbook-spread.jpg", paper: true },
    bk: { rect: [1724, 0, 324, 324], paper: false },
    gig: { rect: [0, 512, 512, 512], src: "/god-is-good-cover.jpg", paper: true },
    lostCity: { rect: [512, 512, 512, 512], src: "/LC1.jpg", paper: true },
    moreLife: { rect: [1024, 512, 512, 512], src: "/more-life-cover-hd.jpg", paper: true },
    commission: { rect: [1536, 512, 512, 512], src: "/THE COMMISSION.png", paper: true },
    face: { rect: [0, 1024, 384, 512], src: "/gallery/loaf-face-sketch.jpg", paper: true },
    outline: { rect: [384, 1024, 384, 512], src: "/gallery/loaf-outline-sketch.jpg", paper: true },
    badge: { rect: [768, 1024, 512, 512], src: "/LRL.png", paper: false },
    throwup: { rect: [1280, 1024, 768, 384], paper: false },
    shadow: { rect: [1280, 1408, 768, 256], paper: false },
    packs: { rect: [0, 1536, 512, 320], paper: true },
};

interface PosterPlacement {
    id: PosterId;
    /** Which wall (its inward normal), or "counter" for the counter's front */
    wall: "back" | "left" | "right" | "counter";
    /** Position along the wall (x on back/counter, z on the sides) and height of the centre */
    along: number;
    y: number;
    /** Width in metres; height follows the cell's aspect */
    width: number;
    /** Slight hand-pasted tilt, degrees */
    tilt: number;
}

const POSTERS: PosterPlacement[] = [
    // Back wall: a 2 × 2 wheat-paste run of God Is Good, the face sketch, tags above the stereo
    { id: "gig", wall: "back", along: 1.72, y: 2.53, width: 0.52, tilt: -1.2 },
    { id: "gig", wall: "back", along: 2.27, y: 2.52, width: 0.52, tilt: 0.8 },
    { id: "gig", wall: "back", along: 1.71, y: 1.98, width: 0.52, tilt: 0.6 },
    { id: "gig", wall: "back", along: 2.28, y: 1.97, width: 0.52, tilt: -0.7 },
    { id: "face", wall: "back", along: -1.55, y: 1.95, width: 0.42, tilt: 1.5 },
    { id: "throwup", wall: "back", along: -2.55, y: 2.6, width: 1.3, tilt: -2 },
    { id: "shadow", wall: "back", along: 3.45, y: 2.7, width: 1.0, tilt: -3 },
    { id: "bk", wall: "back", along: 3.72, y: 1.95, width: 0.5, tilt: 4 },
    // Left wall: the crew carrying the letters, high over the rack's whitewashed bay; the badge behind the counter
    { id: "crew", wall: "left", along: -1.35, y: 2.75, width: 1.78, tilt: 0.4 },
    { id: "outline", wall: "left", along: -2.95, y: 2.66, width: 0.36, tilt: -1.4 },
    { id: "badge", wall: "left", along: 0.85, y: 2.05, width: 0.72, tilt: 0 },
    // Right wall, between the DVD rack and the shelf: the black book and three covers
    { id: "blackbook", wall: "right", along: -0.85, y: 1.72, width: 0.7, tilt: 1 },
    { id: "lostCity", wall: "right", along: -0.58, y: 2.46, width: 0.46, tilt: -1.6 },
    { id: "moreLife", wall: "right", along: -1.12, y: 2.47, width: 0.46, tilt: 1.1 },
    { id: "commission", wall: "right", along: -1.66, y: 2.45, width: 0.46, tilt: -0.5 },
    // Taped to the counter front
    { id: "packs", wall: "counter", along: -3.45, y: 0.62, width: 0.5, tilt: -3 },
];

function posterMatrix(placement: PosterPlacement): Matrix4 {
    const tilt = new Matrix4().makeRotationZ((placement.tilt * Math.PI) / 180);
    const inset = 0.006;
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
    for (const placement of POSTERS) {
        const [x, y, w, h] = POSTER_CELLS[placement.id].rect;
        const plane = new PlaneGeometry(placement.width, (placement.width * h) / w);
        // Remap the plane's 0…1 uvs into the cell (v runs bottom-up, the canvas top-down)
        const uv = plane.getAttribute("uv");
        for (let i = 0; i < uv.count; i++) {
            uv.setXY(i, (x + uv.getX(i) * w) / ATLAS_BASE, 1 - (y + (1 - uv.getY(i)) * h) / ATLAS_BASE);
        }
        builder.add(plane, posterMatrix(placement), "#ffffff");
    }
    return builder.build((p, n, out) => {
        bakeLight(p, n, out, 1.1);
        if (tier === "low") out.multiplyScalar(1.02);
    });
}

/** A jagged rectangle: the edge of a wheat-pasted sheet that's been torn and weathered */
function tornPath(context: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, random: () => number): void {
    const jag = Math.min(w, h) * 0.018;
    const step = Math.max(6, Math.min(w, h) / 22);
    context.beginPath();
    const edge = (x0: number, y0: number, x1: number, y1: number, first: boolean) => {
        const length = Math.hypot(x1 - x0, y1 - y0);
        const count = Math.max(2, Math.round(length / step));
        for (let i = first ? 0 : 1; i <= count; i++) {
            const t = i / count;
            const nx = -(y1 - y0) / length;
            const ny = (x1 - x0) / length;
            const d = (random() - 0.35) * jag;
            const px = x0 + (x1 - x0) * t + nx * d;
            const py = y0 + (y1 - y0) * t + ny * d;
            if (i === 0) context.moveTo(px, py);
            else context.lineTo(px, py);
        }
    };
    const i = jag * 1.2;
    edge(x + i, y + i, x + w - i, y + i, true);
    edge(x + w - i, y + i, x + w - i, y + h - i, false);
    edge(x + w - i, y + h - i, x + i, y + h - i, false);
    edge(x + i, y + h - i, x + i, y + i, false);
    context.closePath();
}

/** Draw `image` to cover the rect (cropping, never stretching) */
function drawCover(context: CanvasRenderingContext2D, image: CanvasImageSource & { width: number; height: number }, x: number, y: number, w: number, h: number): void {
    const scale = Math.max(w / image.width, h / image.height);
    const sw = w / scale;
    const sh = h / scale;
    context.drawImage(image, (image.width - sw) / 2, (image.height - sh) / 2, sw, sh, x, y, w, h);
}

/** Wheat paste: paper, the art, then glue sheen, wrinkles and a grimy edge, all clipped to a torn outline */
function drawPaper(
    context: CanvasRenderingContext2D,
    rect: readonly [number, number, number, number],
    random: () => number,
    art: ((x: number, y: number, w: number, h: number) => void) | null
): void {
    const [x, y, w, h] = rect;
    context.save();
    tornPath(context, x, y, w, h, random);
    context.clip();
    context.fillStyle = "#ece6d8";
    context.fillRect(x, y, w, h);
    const m = Math.min(w, h) * 0.035;
    art?.(x + m, y + m, w - m * 2, h - m * 2);
    // Wrinkles: a few long soft diagonals, light on one side and dark on the other
    context.globalCompositeOperation = "multiply";
    for (let i = 0; i < 5; i++) {
        const x0 = x + random() * w;
        const tilt = (random() - 0.5) * w * 0.6;
        const gradient = context.createLinearGradient(x0 - 6, 0, x0 + 6, 0);
        gradient.addColorStop(0, "rgba(255,255,255,0)");
        gradient.addColorStop(0.5, "rgba(120,110,95,0.18)");
        gradient.addColorStop(1, "rgba(255,255,255,0)");
        context.strokeStyle = gradient;
        context.lineWidth = 3 + random() * 5;
        context.beginPath();
        context.moveTo(x0, y);
        context.lineTo(x0 + tilt, y + h);
        context.stroke();
    }
    // Grime creeping in from the edges, heavier at the bottom where the paste ran
    const vignette = context.createRadialGradient(x + w / 2, y + h * 0.45, Math.min(w, h) * 0.3, x + w / 2, y + h / 2, Math.max(w, h) * 0.75);
    vignette.addColorStop(0, "rgba(255,255,255,1)");
    vignette.addColorStop(1, "rgba(150,135,110,1)");
    context.fillStyle = vignette;
    context.fillRect(x, y, w, h);
    context.globalCompositeOperation = "source-over";
    context.restore();
}

/** Bubble-letter LOAF throw-up: silver fill, heavy black outline, 3D drop and drips */
function drawThrowUp(context: CanvasRenderingContext2D, rect: readonly [number, number, number, number], random: () => number): void {
    const [x, y, w, h] = rect;
    context.save();
    context.translate(x + w / 2, y + h * 0.5);
    context.rotate(-0.04);
    const size = h * 0.7;
    context.font = `900 ${size}px "Arial Rounded MT Bold", "Arial Black", "Helvetica Neue", Arial, sans-serif`;
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.lineJoin = "round";
    // 3D drop
    context.fillStyle = "#151515";
    context.strokeStyle = "#151515";
    context.lineWidth = size * 0.26;
    context.strokeText("LOAF", size * 0.07, size * 0.09);
    // Outline, then the silver fill with a chrome band
    context.strokeStyle = "#0d0d0d";
    context.lineWidth = size * 0.2;
    context.strokeText("LOAF", 0, 0);
    const chrome = context.createLinearGradient(0, -size / 2, 0, size / 2);
    chrome.addColorStop(0, "#f4f4f2");
    chrome.addColorStop(0.45, "#bfc2c4");
    chrome.addColorStop(0.55, "#8d9195");
    chrome.addColorStop(1, "#e2e3e1");
    context.fillStyle = chrome;
    context.fillText("LOAF", 0, 0);
    // Shine marks
    context.fillStyle = "rgba(255,255,255,0.9)";
    for (let i = 0; i < 4; i++) {
        context.beginPath();
        context.ellipse(-size * 1.05 + i * size * 0.7, -size * 0.18, size * 0.05, size * 0.02, -0.5, 0, Math.PI * 2);
        context.fill();
    }
    // Drips off the bottom
    context.fillStyle = "#0d0d0d";
    for (let i = 0; i < 6; i++) {
        const dx = (random() - 0.5) * w * 0.8;
        const length = size * (0.12 + random() * 0.3);
        context.fillRect(dx, size * 0.32, size * 0.025, length);
        context.beginPath();
        context.arc(dx + size * 0.0125, size * 0.32 + length, size * 0.022, 0, Math.PI * 2);
        context.fill();
    }
    context.restore();
}

/** A marker handstyle: tall slanted letters with a swoosh underline */
function drawHandstyle(context: CanvasRenderingContext2D, rect: readonly [number, number, number, number], text: string): void {
    const [x, y, w, h] = rect;
    context.save();
    context.translate(x + w / 2, y + h * 0.46);
    context.transform(1, 0, -0.32, 1, 0, 0);
    context.font = `italic 800 ${h * 0.5}px "Helvetica Neue", Arial, sans-serif`;
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.lineJoin = "round";
    context.strokeStyle = "rgba(14,14,14,0.92)";
    context.lineWidth = h * 0.035;
    context.strokeText(text, 0, 0);
    context.fillStyle = "rgba(14,14,14,0.15)";
    context.fillText(text, 0, 0);
    context.beginPath();
    context.moveTo(-w * 0.42, h * 0.3);
    context.quadraticCurveTo(0, h * 0.42, w * 0.4, h * 0.22);
    context.lineTo(w * 0.36, h * 0.16);
    context.moveTo(w * 0.4, h * 0.22);
    context.lineTo(w * 0.34, h * 0.29);
    context.lineWidth = h * 0.03;
    context.stroke();
    context.restore();
}

/** A sprayed crown over BK, soft-edged red */
function drawCrownTag(context: CanvasRenderingContext2D, rect: readonly [number, number, number, number]): void {
    const [x, y, w, h] = rect;
    context.save();
    context.translate(x + w / 2, y + h / 2);
    context.strokeStyle = "#c5281f";
    context.fillStyle = "#c5281f";
    context.shadowColor = "rgba(197,40,31,0.85)";
    context.shadowBlur = w * 0.03;
    context.lineJoin = "round";
    context.lineCap = "round";
    context.lineWidth = w * 0.045;
    context.beginPath();
    context.moveTo(-w * 0.3, -h * 0.05);
    context.lineTo(-w * 0.32, -h * 0.34);
    context.lineTo(-w * 0.12, -h * 0.17);
    context.lineTo(0, -h * 0.4);
    context.lineTo(w * 0.12, -h * 0.17);
    context.lineTo(w * 0.32, -h * 0.34);
    context.lineTo(w * 0.3, -h * 0.05);
    context.closePath();
    context.stroke();
    context.font = `italic 900 ${h * 0.4}px "Arial Black", "Helvetica Neue", Arial, sans-serif`;
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.fillText("BK", 0, h * 0.22);
    context.restore();
}

/** A cardboard flap with marker lettering, taped up */
function drawPacksSign(context: CanvasRenderingContext2D, rect: readonly [number, number, number, number], random: () => number): void {
    const [x, y, w, h] = rect;
    context.save();
    tornPath(context, x, y, w, h, random);
    context.clip();
    context.fillStyle = "#b48552";
    context.fillRect(x, y, w, h);
    for (let i = 0; i < 40; i++) {
        context.fillStyle = `rgba(${random() > 0.5 ? "90,60,30" : "220,190,140"},0.12)`;
        context.fillRect(x, y + random() * h, w, 1 + random() * 2);
    }
    context.fillStyle = "#121212";
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.font = `900 ${h * 0.3}px "Arial Black", "Helvetica Neue", Arial, sans-serif`;
    context.fillText("PACKS", x + w / 2, y + h * 0.38);
    context.font = `700 ${h * 0.15}px "Helvetica Neue", Arial, sans-serif`;
    context.fillText("IN STOCK · ASK", x + w / 2, y + h * 0.7);
    context.restore();
    // Tape on two corners
    context.fillStyle = "rgba(226,214,180,0.75)";
    for (const [cx, cy, a] of [
        [x + w * 0.08, y + h * 0.08, -0.7],
        [x + w * 0.92, y + h * 0.08, 0.7],
    ] as const) {
        context.save();
        context.translate(cx, cy);
        context.rotate(a);
        context.fillRect(-w * 0.09, -h * 0.05, w * 0.18, h * 0.1);
        context.restore();
    }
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

/** Draw every poster cell; images that haven't loaded yet get plain paper */
function paintPosterAtlas(canvas: HTMLCanvasElement, images: Partial<Record<PosterId, LoadedImage>>): void {
    const context = canvas.getContext("2d");
    if (!context) return;
    const scale = canvas.width / ATLAS_BASE;
    const random = seededRandom(41);
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.save();
    context.scale(scale, scale);
    for (const [id, cell] of Object.entries(POSTER_CELLS) as Array<[PosterId, PosterCell]>) {
        const image = images[id];
        if (id === "throwup") drawThrowUp(context, cell.rect, random);
        else if (id === "shadow") drawHandstyle(context, cell.rect, "SHADOW THE GREAT");
        else if (id === "bk") drawCrownTag(context, cell.rect);
        else if (id === "packs") drawPacksSign(context, cell.rect, random);
        else if (cell.paper) drawPaper(context, cell.rect, random, image ? (x, y, w, h) => drawCover(context, image, x, y, w, h) : null);
        else if (image) {
            const [x, y, w, h] = cell.rect;
            context.drawImage(image, x, y, w, h);
        }
    }
    context.restore();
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

interface ShellGeometry {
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
    // The neon hangs on a black painted panel so it reads against the white wall
    matte.span([NEON.centre[0] - NEON.width / 2 - 0.12, NEON.centre[1] - NEON.height / 2 - 0.1, ROOM.min[2]], [NEON.centre[0] + NEON.width / 2 + 0.12, NEON.centre[1] + NEON.height / 2 + 0.08, ROOM.min[2] + 0.015], "#141414");
    // The neon's standoffs and transformer box
    for (const dx of [-0.55, 0.55]) metal.cylinder(0.01, 0.05, [NEON.centre[0] + dx, NEON.centre[1], -3.475], PALETTE.steel, { axis: "z", segments: 6 });
    matte.box([0.16, 0.1, 0.06], [NEON.centre[0] + 0.95, NEON.centre[1] - 0.35, -3.47], PALETTE.black);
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

function buildShell(tier: QualityTier): ShellGeometry {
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
    posters: CanvasTexture;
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

function createTextures(tier: QualityTier, anisotropy: number, isPhone: boolean): ShellTextures {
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

    // The pasted posters: 2048² on a desktop, 1024² on Low and phones (a phone's screen shows a
    // wall of them at a few hundred pixels; 2048 would cost 21 MB of its 128 MB budget)
    const posters = canvasTexture(Math.min(budget.maxTextureSize, isPhone ? ATLAS_BASE / 2 : ATLAS_BASE));
    paintPosterAtlas(posters.image as HTMLCanvasElement, {});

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
async function loadArt(tier: QualityTier, textures: ShellTextures, isCurrent: () => boolean, onChange: () => void): Promise<void> {
    const posterCanvas = textures.posters.image as HTMLCanvasElement;
    const scale = posterCanvas.width / ATLAS_BASE;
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
    const posterJobs = (Object.entries(POSTER_CELLS) as Array<[PosterId, PosterCell]>)
        .filter(([, cell]) => cell.src)
        .map(([id, cell]) =>
            loadImage(optimizedUrl(cell.src as string, widthFor(Math.max(cell.rect[2], cell.rect[3]) * scale), 80)).then(
                (image) => [id, image] as const
            )
        );
    const posters = await Promise.allSettled(posterJobs);
    if (isCurrent()) {
        const images: Partial<Record<PosterId, LoadedImage>> = {};
        for (const result of posters) if (result.status === "fulfilled") images[result.value[0]] = result.value[1];
        paintPosterAtlas(posterCanvas, images);
        textures.posters.needsUpdate = true;
        onChange();
    }
    await camoJob.catch(() => undefined);
}

let shellArt: Promise<void> = Promise.resolve();

/** Resolves once the shell's downloaded art (camo, posters) is painted in, for the loader */
export function whenShellArtReady(): Promise<void> {
    return shellArt;
}

// ── Component ──────────────────────────────────────────────────────────────────

export function Shell() {
    const tier = useRoomStore((state) => state.tier);
    const gl = useThree((state) => state.gl);
    const invalidate = useThree((state) => state.invalidate);

    const geometry = useMemo(() => buildShell(tier), [tier]);

    const anisotropy = Math.min(tier === "low" ? 2 : 8, gl.capabilities.getMaxAnisotropy());
    const isPhone = useRoomStore((state) => state.isPhone);
    const textures = useMemo(() => createTextures(tier, anisotropy, isPhone), [tier, anisotropy, isPhone]);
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
        shellArt = loadArt(tier, textures, () => current, invalidate).catch(() => undefined);
        return () => {
            current = false;
        };
    }, [tier, textures, invalidate]);

    useEffect(() => () => Object.values(geometry).forEach((g) => g.dispose()), [geometry]);

    // Cut the front wall away while the camera looks in over it (the phone map pose), so the
    // room shows like a dollhouse instead of the facade above the shutter
    const front = useRef<Group>(null);
    useFrame(({ camera }) => {
        if (!front.current) return;
        front.current.visible = !(camera.position.z > FRONT_Z && camera.position.y > OPENING_TOP - 0.05);
    });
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
            <mesh geometry={geometry.posters} material={materials.posters} raycast={noRaycast} renderOrder={1} />
            <group ref={front}>
                <mesh geometry={geometry.front} material={materials.wall} raycast={noRaycast} />
                <mesh geometry={geometry.frontMetal} material={materials.metal} raycast={noRaycast} />
            </group>
        </group>
    );
}
