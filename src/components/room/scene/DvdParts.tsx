"use client";
"use no memo";

import { BufferGeometry, CylinderGeometry, Float32BufferAttribute, LatheGeometry, Matrix4, Quaternion, Vector2, Vector3, type ColorRepresentation } from "three";
import { DVD_TOWER, type Vec3 } from "@/lib/room/stations";
import { towerSlots, type RoomVideo } from "@/lib/room/videos";
import { seededRandom } from "../textures/procedural";
import { CASE_SIZE } from "../materials/amarayCase";
import type { PartBuilder } from "./Shell";

/**
 * The DVD power tower's build and where every case sits in it, in the tower's own frame:
 * origin on the floor under its axis, +z out of face 0 (which looks the way the TV does at
 * towerTurn 0), faces 1…3 a quarter turn each about +y.
 *
 * The rack is the classic spinning tower: a square of four corner posts on a bottom plate,
 * a cap with a T carry handle, cases lying flat in slots with their spines out. Faces 0 and 2
 * take the even levels and faces 1 and 3 the odd ones, so the cases cross in the middle
 * without touching: each face shows a column of spines with the neighbours' case edges
 * recessed between them. Every video is one case: the first few stand fanned on the cap,
 * covers out; the rest fill the faces from the top (lib/room/videos towerSlots, so a turn
 * walks the list in order). The slots below them hold blank cases (bare black plastic, no
 * print) and a few empty ones, as a tower in use does. Blank cases stand for nothing.
 */

/** Half the square between the posts' outer faces (DVD_TOWER.faceWidth) */
export const TOWER_HALF = DVD_TOWER.faceWidth / 2;
const POST = 0.022;
/** Where a racked case's spine sits: just proud of the posts, the case reaching back to the axis */
export const SPINE_Z = TOWER_HALF + 0.024;
const PLATE_TOP = 0.07;
export const CAP_BOTTOM = DVD_TOWER.slotsTo + 0.028;
export const CAP_TOP = CAP_BOTTOM + 0.034;
/** Level pitch when there's room: a 14 mm case and a 4 mm rail */
const PITCH = 0.018;
const MIN_PITCH = 0.0146;
/** Cases standing fanned on the cap */
export const FAN_COUNT = 3;

export const TOWER_COLORS = {
    plastic: "#1e1f22",
    post: "#18191b",
    cap: "#222327",
    base: "#141416",
    ring: "#0b0b0c",
    handle: "#1a1b1e",
} as const;

export type CaseKind = "video" | "fan" | "blank";

export interface TowerCase {
    kind: CaseKind;
    /** Index into the videos list; -1 for a blank case */
    video: number;
    face: number;
    /** 0 is the top level */
    level: number;
    /** The case's resting pose in the tower's frame (its own frame: see materials/amarayCase) */
    rest: Matrix4;
    /** Which way it slides out (a unit vector in the tower's frame): its spine's outward normal */
    out: Vector3;
    /** A small per-case shade variation, for blank plastic */
    shade: number;
}

export interface TowerLayout {
    cases: TowerCase[];
    /** Instance index for each video, by YouTube id */
    byId: Map<string, number>;
    pitch: number;
    levels: number;
}

/** The face's turn about +y */
function faceRotation(face: number): Matrix4 {
    return new Matrix4().makeRotationY((face * 2 * Math.PI) / DVD_TOWER.faces);
}

/** A case lying flat on `face` at `level`, spine out, nudged by `jitter` */
function rackedPose(face: number, y: number, jitterOut: number, jitterYaw: number): Matrix4 {
    const local = new Matrix4().makeRotationY(jitterYaw).setPosition(0, y, SPINE_Z - CASE_SIZE.width / 2 + jitterOut);
    return local.premultiply(faceRotation(face));
}

/**
 * A case standing on the cap, cover toward face 0's side: the case's own axes turned so its
 * top points up, its sleeve faces +z and its spine is on the left as you look at it
 */
const STANDING = new Matrix4().makeBasis(new Vector3(0, -1, 0), new Vector3(0, 0, 1), new Vector3(-1, 0, 0));

function fanPose(index: number, count: number): Matrix4 {
    const spread = count > 1 ? (index / (count - 1)) * 2 - 1 : 0;
    const lean = 0.24;
    const pivot = new Matrix4().makeTranslation(spread * 0.022, CAP_TOP, 0.052 - index * 0.017);
    const tilt = new Matrix4().makeRotationX(-lean);
    const fan = new Matrix4().makeRotationZ(-spread * 0.26);
    const lift = new Matrix4().makeTranslation(0, CASE_SIZE.length / 2 + 0.002, CASE_SIZE.thickness / 2);
    return pivot.multiply(tilt).multiply(fan).multiply(lift).multiply(STANDING);
}

/**
 * Every case's place for `videos`: the first FAN_COUNT on the cap, the rest racked face by
 * face (lib/room/videos towerSlots, so a turn walks the list in order), each face's videos
 * spread down its whole height in order from the top, with unmarked black cases in most of
 * the slots between them, as a collection that's mostly other people's discs looks. Seeded,
 * the same every visit. Blank cases are never a video and never answer the pointer.
 */
export function towerLayout(videos: ReadonlyArray<RoomVideo>): TowerLayout {
    const faces = DVD_TOWER.faces;
    const fan = videos.length > FAN_COUNT * 2 ? FAN_COUNT : 0;
    const racked = videos.length - fan;
    const slots = towerSlots(racked, faces);
    const perFace = new Array<number>(faces).fill(0);
    for (const slot of slots) perFace[slot.face] = Math.max(perFace[slot.face], slot.row + 1);
    const rowsNeeded = Math.max(1, ...perFace);
    const span = DVD_TOWER.slotsTo - DVD_TOWER.slotsFrom;
    const pitch = Math.max(MIN_PITCH, Math.min(PITCH, span / Math.max(1, rowsNeeded * 2 - 1)));
    const levels = Math.floor(span / pitch + 1e-6) + 1;
    const rowsPerFace = Math.floor((levels + 1) / 2);
    const random = seededRandom(2718);
    const cases: TowerCase[] = [];
    const byId = new Map<string, number>();

    const outward = (face: number) => new Vector3(0, 0, 1).applyMatrix4(faceRotation(face)).normalize();
    const levelOf = (face: number, row: number) => row * 2 + (face % 2);

    for (let i = 0; i < fan; i++) {
        byId.set(videos[i].youtubeId, cases.length);
        const rest = fanPose(i, fan);
        cases.push({ kind: "fan", video: i, face: 0, level: -1, rest, out: new Vector3(0, 0, 1), shade: 0 });
    }
    // Which row each video takes on its face: evenly down the face, the first at the top
    const taken: Array<Set<number>> = Array.from({ length: faces }, () => new Set<number>());
    slots.forEach((slot, i) => {
        const count = perFace[slot.face];
        const spacing = count > 1 ? Math.min(4, (rowsPerFace - 1) / (count - 1)) : 0;
        const row = Math.min(rowsPerFace - 1, Math.round(slot.row * spacing));
        taken[slot.face].add(row);
        const level = levelOf(slot.face, row);
        const y = DVD_TOWER.slotsTo - level * pitch;
        const video = fan + i;
        byId.set(videos[video].youtubeId, cases.length);
        const rest = rackedPose(slot.face, y, (random() - 0.5) * 0.003, (random() - 0.5) * 0.012);
        cases.push({ kind: "video", video, face: slot.face, level, rest, out: outward(slot.face), shade: 0 });
    });
    for (let face = 0; face < faces; face++) {
        for (let row = 0; row < rowsPerFace; row++) {
            const level = levelOf(face, row);
            if (level >= levels || taken[face].has(row)) continue;
            // Most slots hold someone else's disc; a few stand empty
            if (random() > 0.78) continue;
            const y = DVD_TOWER.slotsTo - level * pitch;
            const rest = rackedPose(face, y, (random() - 0.5) * 0.006, (random() - 0.5) * 0.024);
            cases.push({ kind: "blank", video: -1, face, level, rest, out: outward(face), shade: (random() - 0.5) * 0.9 });
        }
    }
    return { cases, byId, pitch, levels };
}

// ── The frame ─────────────────────────────────────────────────────────────────

/** The turning part: bottom plate, corner posts, the thin core, the cap and the T handle */
export function addTowerBody(parts: PartBuilder): void {
    const box = (size: Vec3, centre: Vec3, color: ColorRepresentation) => parts.box(size, centre, color);
    const top = CAP_BOTTOM;
    box([TOWER_HALF * 2 + 0.03, 0.022, TOWER_HALF * 2 + 0.03], [0, PLATE_TOP - 0.011, 0], TOWER_COLORS.cap);
    for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
            const x = sx * (TOWER_HALF - POST / 2);
            const z = sz * (TOWER_HALF - POST / 2);
            box([POST, top - PLATE_TOP, POST], [x, (top + PLATE_TOP) / 2, z], TOWER_COLORS.post);
            // A rail down each post's two inner faces, where the cases ride
            box([0.004, top - PLATE_TOP, 0.004], [x - sx * (POST / 2 + 0.002), (top + PLATE_TOP) / 2, z], TOWER_COLORS.plastic);
            box([0.004, top - PLATE_TOP, 0.004], [x, (top + PLATE_TOP) / 2, z - sz * (POST / 2 + 0.002)], TOWER_COLORS.plastic);
        }
    }
    box([0.01, top - PLATE_TOP, 0.01], [0, (top + PLATE_TOP) / 2, 0], TOWER_COLORS.post);
    // The cap: a slab with a slightly smaller lip on top
    box([TOWER_HALF * 2 + 0.036, CAP_TOP - CAP_BOTTOM - 0.008, TOWER_HALF * 2 + 0.036], [0, (CAP_BOTTOM + CAP_TOP - 0.008) / 2, 0], TOWER_COLORS.cap);
    box([TOWER_HALF * 2 + 0.02, 0.008, TOWER_HALF * 2 + 0.02], [0, CAP_TOP - 0.004, 0], TOWER_COLORS.plastic);
    // T handle behind the fanned cases
    const stemHeight = 0.17;
    parts.cylinder(0.011, stemHeight, [0, CAP_TOP + stemHeight / 2, -0.03], TOWER_COLORS.handle, { segments: 12 });
    parts.cylinder(0.015, 0.15, [0, CAP_TOP + stemHeight + 0.01, -0.03], TOWER_COLORS.handle, { axis: "x", segments: 14 });
    for (const sx of [-1, 1]) parts.cylinder(0.017, 0.012, [sx * 0.078, CAP_TOP + stemHeight + 0.01, -0.03], TOWER_COLORS.post, { axis: "x", segments: 14 });
}

/** The weighted round base the tower turns on (it doesn't turn): placed with `frame` */
export function addTowerBase(parts: PartBuilder, frame: Matrix4): void {
    const r = DVD_TOWER.baseRadius;
    const h = DVD_TOWER.baseHeight;
    const profile = [
        new Vector2(0, 0),
        new Vector2(r - 0.004, 0),
        new Vector2(r, 0.004),
        new Vector2(r, h - 0.012),
        new Vector2(r - 0.004, h - 0.004),
        new Vector2(r - 0.014, h),
        new Vector2(0, h),
    ];
    parts.add(new LatheGeometry(profile, 40), frame.clone(), TOWER_COLORS.base);
    // The turntable bearing between the base and the plate
    parts.add(new CylinderGeometry(0.13, 0.13, PLATE_TOP - 0.022 - h + 0.002, 32).translate(0, (h + PLATE_TOP - 0.022) / 2, 0), frame.clone(), TOWER_COLORS.ring);
}

// ── Taking a case out ───────────────────────────────────────────────────────────

const _q0 = new Quaternion();
const _q1 = new Quaternion();
const _p0 = new Vector3();
const _p1 = new Vector3();
const _s = new Vector3();

/**
 * A case between its slot (t = 0) and where it's shown (t = 1): first straight out of the slot
 * along `out` (the first third), then over to `shown` and turned to it, eased. Both poses and
 * the result are in the same frame.
 */
export function pullPose(rest: Matrix4, out: Vector3, shown: Matrix4, t: number, target: Matrix4): Matrix4 {
    const slide = Math.min(1, t / 0.34);
    const travel = Math.max(0, (t - 0.34) / 0.66);
    const ease = travel * travel * (3 - 2 * travel);
    rest.decompose(_p0, _q0, _s);
    _p0.addScaledVector(out, slide * (CASE_SIZE.width + 0.012));
    if (travel <= 0) return target.compose(_p0, _q0, _s);
    shown.decompose(_p1, _q1, _s);
    _p0.lerp(_p1, ease);
    // A small arc up on the way over
    _p0.y += Math.sin(ease * Math.PI) * 0.05;
    _q0.slerp(_q1, ease);
    return target.compose(_p0, _q0, _s.set(1, 1, 1));
}

/** A case standing upright, its sleeve facing `toward` (world), at `position` (world) */
export function presentedPose(position: Vec3, toward: Vec3): Matrix4 {
    const facing = new Vector3(toward[0] - position[0], 0, toward[2] - position[2]).normalize();
    const yaw = Math.atan2(facing.x, facing.z);
    return new Matrix4()
        .makeRotationY(yaw)
        .multiply(new Matrix4().makeRotationX(-0.06))
        .multiply(STANDING)
        .setPosition(position[0], position[1], position[2]);
}

// ── The badge ────────────────────────────────────────────────────────────────

/**
 * The round "LOAF DVD TOWER" badge on each side of the cap, as one geometry of textured quads
 * in the tower's frame; uv is `rect` on the decal sheet (textures/crt-canvas towerBadge)
 */
export function towerBadgeGeometry(rect: readonly [number, number, number, number]): BufferGeometry {
    const [u, v, uw, vh] = rect;
    const size = 0.022;
    const y = (CAP_BOTTOM + CAP_TOP - 0.008) / 2;
    const z = TOWER_HALF + 0.018 + 0.0004;
    const positions: number[] = [];
    const uvs: number[] = [];
    const point = new Vector3();
    for (let face = 0; face < DVD_TOWER.faces; face++) {
        const turn = faceRotation(face);
        const corners: Array<[number, number, number, number]> = [
            [-size / 2, y - size / 2, u, v],
            [size / 2, y - size / 2, u + uw, v],
            [size / 2, y + size / 2, u + uw, v + vh],
            [-size / 2, y + size / 2, u, v + vh],
        ];
        for (const i of [0, 1, 2, 0, 2, 3]) {
            point.set(corners[i][0], corners[i][1], z).applyMatrix4(turn);
            positions.push(point.x, point.y, point.z);
            uvs.push(corners[i][2], corners[i][3]);
        }
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
    geometry.setAttribute("uv", new Float32BufferAttribute(uvs, 2));
    geometry.computeBoundingSphere();
    return geometry;
}
