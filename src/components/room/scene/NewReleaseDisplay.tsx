"use client";
"use no memo";

import { useFrame, useThree, type ThreeEvent } from "@react-three/fiber";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
    AdditiveBlending,
    BoxGeometry,
    BufferGeometry,
    Color,
    ExtrudeGeometry,
    Float32BufferAttribute,
    Group,
    InstancedBufferAttribute,
    InstancedMesh,
    Matrix4,
    MeshBasicMaterial,
    MeshStandardMaterial,
    PlaneGeometry,
    Shape,
    Vector3,
    type ColorRepresentation,
    type Material,
} from "three";
import { crateItemBySlug, type CrateItem, type CrateKind, type NewRelease } from "@/lib/room/catalog";
import { damp, settled } from "@/lib/room/crate-math";
import { NEW_RELEASE_DISPLAY, displayFrontZ, type Vec3 } from "@/lib/room/stations";
import type { QualityTier } from "@/lib/room/tier";
import { COVER_RECT_ATTRIBUTE, createCoverInstancedMaterial } from "../materials/coverInstanced";
import { FACE_SOURCE_ATTRIBUTE, createNewReleaseFacesMaterial } from "../materials/newreleaseFaces";
import { newReleaseHoverId, selectBakedPart, selectNewReleases, selectShelfWide, useRoomStore, type RoomState } from "../store";
import type { AtlasRect } from "../textures/cover-atlas";
import { createNewReleasePrint, type NewReleasePrint } from "../textures/newrelease-print";
import { Cassette } from "./Cassette";
import { useCrateCoverAtlas } from "./Crate";
import { Hotspot } from "./Hotspot";
import { Html } from "./Html";
import { CASE_SIZES, FACE_SIZES, JewelCase, shadeBox } from "./JewelCase";
import { PartBuilder, propShade, type VertexShade } from "./Shell";

/**
 * The new releases on the counter: a mini point-of-sale stand beside the till
 * (lib/room/stations NEW_RELEASE_DISPLAY). Two S-curved side panels printed with the label's
 * tiger camo, a curved header card ("LOAF RECORDS · NEW RELEASES" with the deck), a deep
 * green back and four green shelves with gold lips. The newest albums stand on the top shelf
 * in their jewel cases with a NEW sticker, the mixtapes face out on the next one with a second
 * facing under it, and the albums' stock lies in shrink-wrapped stacks on the base.
 *
 * Draws: the stand is one baked mesh reading one printed canvas (textures/newrelease-print);
 * the cases are one InstancedMesh; their covers and the NEW stickers one more
 * (materials/newreleaseFaces: the covers from the crate's own atlas, Crate useCrateCoverAtlas,
 * the stickers from the print); on Mid and High the shrink-wrap glint one more. Four at most,
 * three on Low.
 *
 * From elsewhere the stand is one hotspot that glides to its station. At the station the
 * pointer (or ←/→, store.stepShelf) nudges an item forward and up, and a click (or Enter)
 * lifts it into the same inspect hero the crate uses (JewelCase / Cassette and the
 * ReleaseCard), with store.inspect(slug, "shelf"). Esc puts it back, then leaves. The stand
 * itself takes the pointer too, so a tap in a gap between cases never falls through to the
 * clothing rack's hotspot behind it.
 *
 * A portrait phone arrives at the station's counter shot (the stand with the cashier beside it,
 * store selectShelfWide), where the stand is about a third of the screen wide: too small to pick
 * a release from. There the whole stand is one hotspot again ("Tap to browse") and a tap steps in
 * to the close-up (store.stepIntoShelf), where everything above works as it always has.
 */

const D = NEW_RELEASE_DISPLAY;
const HALF_W = D.width / 2;
const INNER = D.width - D.panel * 2;
const BACK_Z = -D.depth / 2;
const BACK_BOARD = 0.006;
const LIP_THICKNESS = 0.006;
const HEADER_THICKNESS = 0.008;

const COLORS = {
    body: "#1a1d1a",
    edge: "#2b302b",
    back: "#243b2a",
    shelf: "#33603d",
    lip: "#e3ae38",
    header: "#151815",
    headerEdge: "#c9a14a",
    cd: "#26272c",
    tape: "#34343a",
} as const;

/** How far a hovered item comes forward and up */
const NUDGE_OUT = 0.024;
const NUDGE_UP = 0.012;

/** How far back the cases lean against the shelf behind their lip */
const LEAN: Record<CrateKind, number> = { cd: 0.2, tape: 0.2, book: 0.14 };

const STICKER_SIZE = 0.03;

/**
 * A lifted item's flight leaves its shelf (and comes home) out toward the room first, world
 * space, rather than up out of it as from the crate: up would go through the shelf above
 */
const FLIGHT_ARC: Vec3 = [Math.sin(D.yaw) * 0.24, 0.01, Math.cos(D.yaw) * 0.24];

// ── Layout ──────────────────────────────────────────────────────────────────

interface Copy {
    /** Its release, an index into selectNewReleases */
    entry: number;
    kind: CrateKind;
    /** Its pose on the display (local frame), at rest */
    pose: Matrix4;
    /** The copy a pointer on this one moves and lifts: itself, or the top of its stack */
    handle: number;
    /** The release's front-facing copy: what ←/→ and Enter (and deep links) use */
    primary: boolean;
}

/** A printed front that shows: a standing copy's cover, or the top of a stack's */
interface Face {
    /** The copies it can sit on, bottom to top: one for a standing case, the stack for a pile */
    copies: number[];
    entry: number;
    sticker: boolean;
}

interface DisplayLayout {
    copies: Copy[];
    faces: Face[];
    /** Each release's front-facing copy */
    primary: number[];
}

/** A case standing on a shelf: its bottom front edge against the lip, leaning back by `lean` */
function standing(x: number, shelfY: number, kind: CrateKind): Matrix4 {
    const size = CASE_SIZES[kind];
    const lipBack = displayFrontZ(shelfY) - 0.002 - LIP_THICKNESS - 0.0008;
    return new Matrix4()
        .makeTranslation(x, shelfY, lipBack)
        .multiply(new Matrix4().makeRotationX(-LEAN[kind]))
        .multiply(new Matrix4().makeTranslation(0, size.height / 2, -size.depth / 2));
}

/** The `level`th case up a stack lying front-up on a shelf, a little askew */
function lying(x: number, shelfY: number, kind: CrateKind, level: number, seed: number): Matrix4 {
    const size = CASE_SIZES[kind];
    const lipBack = displayFrontZ(shelfY) - 0.002 - LIP_THICKNESS - 0.004;
    const jitter = Math.sin(seed * 12.9898 + level * 78.233) * 0.5;
    return new Matrix4()
        .makeTranslation(x + jitter * 0.003, shelfY + size.depth * (level + 0.5), lipBack - size.height / 2 + jitter * 0.002)
        .multiply(new Matrix4().makeRotationY(jitter * 0.05))
        .multiply(new Matrix4().makeRotationX(-Math.PI / 2));
}

/** Evenly across the inside of the stand: the middle of each of `count` cases `width` wide */
function columns(count: number, width: number): number[] {
    const gap = Math.max(0.004, (INNER - count * width) / (count + 1));
    const span = count * width + (count - 1) * gap;
    return Array.from({ length: count }, (_, i) => -span / 2 + width / 2 + i * (width + gap));
}

const STACK_HEIGHT = 4;

/**
 * Where every copy goes: the albums (shelf 0) stand on the top shelf, the tapes (shelf 1) on
 * the next with a second facing under them, and each album's stock lies in a stack on the base
 * under its own column
 */
function layoutDisplay(entries: ReadonlyArray<NewRelease>): DisplayLayout {
    const [top, tapes, stock, base] = D.shelves;
    const copies: Copy[] = [];
    const faces: Face[] = [];
    const primary: number[] = new Array(entries.length).fill(-1);
    const add = (entry: NewRelease, pose: Matrix4, isPrimary: boolean, handle?: number) => {
        const index = copies.length;
        copies.push({ entry: entry.index, kind: entry.item.kind, pose, handle: handle ?? index, primary: isPrimary });
        if (isPrimary) primary[entry.index] = index;
        return index;
    };

    const albums = entries.filter((entry) => entry.shelf === 0);
    const albumX = columns(albums.length, CASE_SIZES.cd.width);
    albums.forEach((entry, i) => {
        const copy = add(entry, standing(albumX[i], top, entry.item.kind), true);
        faces.push({ copies: [copy], entry: entry.index, sticker: entry.isNew });
    });

    const tapeEntries = entries.filter((entry) => entry.shelf === 1);
    const tapeX = columns(tapeEntries.length, CASE_SIZES.tape.width);
    tapeEntries.forEach((entry, i) => {
        const copy = add(entry, standing(tapeX[i], tapes, "tape"), true);
        faces.push({ copies: [copy], entry: entry.index, sticker: entry.isNew });
    });
    tapeEntries.forEach((entry, i) => {
        const copy = add(entry, standing(tapeX[i], stock, "tape"), false);
        faces.push({ copies: [copy], entry: entry.index, sticker: false });
    });

    albums.forEach((entry, i) => {
        if (entry.item.kind !== "cd") return;
        const stack: number[] = [];
        // Every case in the pile lifts its top one
        const topIndex = copies.length + STACK_HEIGHT - 1;
        for (let level = 0; level < STACK_HEIGHT; level++) stack.push(add(entry, lying(albumX[i], base, "cd", level, i + 1), false, topIndex));
        faces.push({ copies: stack, entry: entry.index, sticker: false });
    });
    return { copies, faces, primary };
}

// ── The stand ───────────────────────────────────────────────────────────────

function setPlain(geometry: BufferGeometry, uv: readonly [number, number], color: ColorRepresentation): BufferGeometry {
    const count = geometry.getAttribute("position").count;
    const uvs = new Float32Array(count * 2);
    const colors = new Float32Array(count * 3);
    const c = new Color(color);
    for (let i = 0; i < count; i++) {
        uvs[i * 2] = uv[0];
        uvs[i * 2 + 1] = uv[1];
        c.toArray(colors, i * 3);
    }
    geometry.setAttribute("uv", new Float32BufferAttribute(uvs, 2));
    geometry.setAttribute("color", new Float32BufferAttribute(colors, 3));
    return geometry;
}

function plainBox(size: Vec3, centre: Vec3, uv: readonly [number, number], color: ColorRepresentation): BufferGeometry {
    const box = new BoxGeometry(size[0], size[1], size[2]).toNonIndexed();
    box.translate(centre[0], centre[1], centre[2]);
    return setPlain(box, uv, color);
}

/**
 * A side panel: the S-curve outline extruded `panel` thick. Its outer face carries a strip of
 * the camo print (undistorted: a slice of the print as tall as the panel's aspect needs), the
 * inner face and the back plain, and the curved front edge gold
 */
function sidePanel(print: NewReleasePrint, side: -1 | 1, samples: number): BufferGeometry {
    const shape = new Shape();
    shape.moveTo(BACK_Z, 0);
    for (let i = 0; i <= samples; i++) {
        const y = (i / samples) * D.height;
        shape.lineTo(displayFrontZ(y), y);
    }
    const corner = 0.03;
    shape.lineTo(BACK_Z + corner, D.height);
    shape.quadraticCurveTo(BACK_Z, D.height, BACK_Z, D.height - corner);
    shape.lineTo(BACK_Z, 0);
    const geometry = new ExtrudeGeometry(shape, { depth: D.panel, bevelEnabled: false, curveSegments: 3 });
    // The outline is drawn in (depth, height); turned a quarter about +y the extrusion runs along −x
    geometry.applyMatrix4(new Matrix4().makeRotationY(-Math.PI / 2).setPosition(side < 0 ? -HALF_W + D.panel : HALF_W, 0, 0));

    const position = geometry.getAttribute("position");
    const normal = geometry.getAttribute("normal");
    const count = position.count;
    const uvs = new Float32Array(count * 2);
    const colors = new Float32Array(count * 3);
    const [cu, cv, cw, ch] = print.regions.camo;
    // The camo region is 2:1; a panel is 0.22 × 0.62, so it takes a slice that wide for its height
    const sliceW = (ch * (D.depth / D.height)) / 2;
    const sliceU = cu + (side < 0 ? 0.02 : cw * 0.55);
    const body = new Color(COLORS.body);
    const edge = new Color(COLORS.edge);
    const printed = new Color(0.92, 0.92, 0.92);
    for (let i = 0; i < count; i++) {
        const nx = normal.getX(i);
        const nz = normal.getZ(i);
        let color = body;
        let u = print.plainUv[0];
        let v = print.plainUv[1];
        if (Math.abs(nx) > 0.9) {
            if (Math.sign(nx) === side) {
                u = sliceU + ((position.getZ(i) - BACK_Z) / D.depth) * sliceW;
                v = cv + (position.getY(i) / D.height) * ch;
                color = printed;
            }
        } else if (nz > 0.15 && position.getY(i) > 0.0005) {
            color = edge;
        }
        uvs[i * 2] = u;
        uvs[i * 2 + 1] = v;
        color.toArray(colors, i * 3);
    }
    geometry.setAttribute("uv", new Float32BufferAttribute(uvs, 2));
    geometry.setAttribute("color", new Float32BufferAttribute(colors, 3));
    return geometry;
}

/**
 * The header card: a slab bowed forward across the full width, standing just in front of the
 * panels' top edges. Its face is the printed header; its back plain, its top and bottom edges gold
 */
function headerSlab(print: NewReleasePrint, segments: number): BufferGeometry {
    const y0 = D.headerBottom;
    const y1 = D.height;
    const backAt = displayFrontZ(y1) + 0.002;
    const zAt = (x: number) => backAt + HEADER_THICKNESS + D.headerBow * (1 - (2 * x / D.width) ** 2);
    const slope = (x: number) => (-8 * D.headerBow * x) / (D.width * D.width);
    const [hu, hv, hw, hh] = print.regions.header;
    const plain = print.plainUv;
    const positions: number[] = [];
    const normals: number[] = [];
    const uvs: number[] = [];
    const colors: number[] = [];
    const c = new Color();
    const n = new Vector3();
    const vertex = (p: Vec3, normal: Vector3, uv: readonly [number, number], color: ColorRepresentation) => {
        positions.push(p[0], p[1], p[2]);
        normals.push(normal.x, normal.y, normal.z);
        uvs.push(uv[0], uv[1]);
        c.set(color);
        colors.push(c.r, c.g, c.b);
    };
    const quad = (a: Vec3, b: Vec3, cc: Vec3, d: Vec3, normalAt: (p: Vec3) => Vector3, uvAt: (p: Vec3) => readonly [number, number], color: ColorRepresentation) => {
        for (const p of [a, b, cc, a, cc, d]) vertex(p, normalAt(p), uvAt(p), color);
    };
    const frontNormal = (p: Vec3) => n.set(-slope(p[0]), 0, 1).normalize();
    const backNormal = (p: Vec3) => n.set(slope(p[0]), 0, -1).normalize();
    const faceUv = (p: Vec3) => [hu + ((p[0] + HALF_W) / D.width) * hw, hv + ((p[1] - y0) / (y1 - y0)) * hh] as const;
    const plainUv = () => plain;
    for (let i = 0; i < segments; i++) {
        const xa = -HALF_W + (i / segments) * D.width;
        const xb = -HALF_W + ((i + 1) / segments) * D.width;
        const fa = zAt(xa);
        const fb = zAt(xb);
        const ba = fa - HEADER_THICKNESS;
        const bb = fb - HEADER_THICKNESS;
        quad([xa, y0, fa], [xb, y0, fb], [xb, y1, fb], [xa, y1, fa], frontNormal, faceUv, "#ffffff");
        quad([xb, y0, bb], [xa, y0, ba], [xa, y1, ba], [xb, y1, bb], backNormal, plainUv, COLORS.header);
        quad([xa, y1, fa], [xb, y1, fb], [xb, y1, bb], [xa, y1, ba], () => n.set(0, 1, 0), plainUv, COLORS.headerEdge);
        quad([xa, y0, ba], [xb, y0, bb], [xb, y0, fb], [xa, y0, fa], () => n.set(0, -1, 0), plainUv, COLORS.headerEdge);
    }
    for (const side of [-1, 1] as const) {
        const x = side * HALF_W;
        const f = zAt(x);
        const b = f - HEADER_THICKNESS;
        const corners: [Vec3, Vec3, Vec3, Vec3] = side < 0 ? [[x, y0, b], [x, y0, f], [x, y1, f], [x, y1, b]] : [[x, y0, f], [x, y0, b], [x, y1, b], [x, y1, f]];
        quad(...corners, () => n.set(side, 0, 0), plainUv, COLORS.header);
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
    geometry.setAttribute("normal", new Float32BufferAttribute(normals, 3));
    geometry.setAttribute("uv", new Float32BufferAttribute(uvs, 2));
    geometry.setAttribute("color", new Float32BufferAttribute(colors, 3));
    return geometry;
}

/** The whole stand in the display's own frame, light baked for where it stands */
function buildStand(print: NewReleasePrint, tier: QualityTier): BufferGeometry {
    const parts = new PartBuilder();
    const samples = tier === "low" ? 14 : 28;
    const plain = print.plainUv;
    parts.add(sidePanel(print, -1, samples), null, "#ffffff");
    parts.add(sidePanel(print, 1, samples), null, "#ffffff");
    parts.add(headerSlab(print, tier === "low" ? 12 : 24), null, "#ffffff");
    // The back board, up behind the header
    parts.add(plainBox([INNER, D.height - 0.01, BACK_BOARD], [0, (D.height - 0.01) / 2, BACK_Z + BACK_BOARD / 2], plain, COLORS.back), null, "#ffffff");
    const base = D.shelves[D.shelves.length - 1];
    for (const y of D.shelves) {
        const front = displayFrontZ(y) - 0.002;
        const from = BACK_Z + BACK_BOARD;
        // The board stops at the lip's back, so their front faces never share a plane
        const boardTo = front - LIP_THICKNESS;
        if (y === base) {
            // The bottom shelf is the plinth itself
            parts.add(plainBox([INNER, y, boardTo - from], [0, y / 2, (boardTo + from) / 2], plain, COLORS.shelf), null, "#ffffff");
            parts.add(plainBox([INNER, y + D.lip, LIP_THICKNESS], [0, (y + D.lip) / 2, front - LIP_THICKNESS / 2], plain, COLORS.lip), null, "#ffffff");
            continue;
        }
        parts.add(plainBox([INNER, D.board, boardTo - from], [0, y - D.board / 2, (boardTo + from) / 2], plain, COLORS.shelf), null, "#ffffff");
        parts.add(
            plainBox([INNER, D.board + D.lip, LIP_THICKNESS], [0, y - D.board + (D.board + D.lip) / 2, front - LIP_THICKNESS / 2], plain, COLORS.lip),
            null,
            "#ffffff"
        );
    }
    // Bake in world space: the display's own frame turned and moved to where it stands
    const toWorld = new Matrix4().makeRotationY(D.yaw).setPosition(D.base[0], D.base[1], D.base[2]);
    const shade = propShade(tier);
    const p = new Vector3();
    const nn = new Vector3();
    const worldShade: VertexShade = (position, normal, out) => {
        p.copy(position).applyMatrix4(toWorld);
        nn.copy(normal).transformDirection(toWorld);
        shade(p, nn, out);
    };
    return parts.build(worldShade);
}

function createStandMaterial(tier: QualityTier, print: NewReleasePrint): Material {
    if (tier === "low") return new MeshBasicMaterial({ vertexColors: true, map: print.texture });
    return new MeshStandardMaterial({ vertexColors: true, map: print.texture, metalness: 0, roughness: 0.62, envMapIntensity: 0.7 });
}

// ── Per-frame transforms (no allocation) ────────────────────────────────────

const _matrix = new Matrix4();
const _base = new Matrix4();
const _wrap = new Matrix4();
const _step = new Matrix4();
const _nudge = new Matrix4();
const HIDDEN = new Matrix4().makeScale(0, 0, 0);

interface Motion {
    lifts: Float32Array;
    /** The copy under the pointer (−1: none), so a stock copy nudges itself rather than its front facing */
    pointerCopy: number;
    hidden: number;
    dirty: boolean;
}

/** A copy's pose now, with its hover nudge, into `out` */
function poseNow(layout: DisplayLayout, m: Motion, index: number, out: Matrix4): Matrix4 {
    const lift = m.lifts[index] ?? 0;
    _nudge.makeTranslation(0, lift * NUDGE_UP, lift * NUDGE_OUT);
    return out.multiplyMatrices(_nudge, layout.copies[index].pose);
}

/** The covers, then the stickers after them in the same mesh */
function writeInstances(layout: DisplayLayout, m: Motion, cases: InstancedMesh | null, faces: InstancedMesh | null, sheens: InstancedMesh | null): void {
    if (cases) {
        layout.copies.forEach((copy, index) => {
            if (index === m.hidden) {
                cases.setMatrixAt(index, HIDDEN);
                return;
            }
            const size = CASE_SIZES[copy.kind];
            cases.setMatrixAt(index, poseNow(layout, m, index, _matrix).multiply(_step.makeScale(size.width, size.height, size.depth)));
        });
        cases.instanceMatrix.needsUpdate = true;
        cases.computeBoundingSphere();
    }
    let sticker = layout.faces.length;
    layout.faces.forEach((face, index) => {
        // A pile shows the cover of whichever case is on top now
        let on = -1;
        for (let k = face.copies.length - 1; k >= 0 && on < 0; k--) if (face.copies[k] !== m.hidden) on = face.copies[k];
        const kind = layout.copies[face.copies[0]].kind;
        const size = CASE_SIZES[kind];
        const print = FACE_SIZES[kind];
        if (on < 0) {
            faces?.setMatrixAt(index, HIDDEN);
            sheens?.setMatrixAt(index, HIDDEN);
        } else {
            poseNow(layout, m, on, _base);
            faces?.setMatrixAt(
                index,
                _matrix.copy(_base).multiply(_step.makeTranslation(print.x, 0, size.depth / 2 + 0.0006)).multiply(_step.makeScale(print.width, print.height, 1))
            );
            sheens?.setMatrixAt(
                index,
                _wrap.copy(_base).multiply(_step.makeTranslation(0, 0, size.depth / 2 + 0.001)).multiply(_step.makeScale(size.width - 0.002, size.height - 0.002, 1))
            );
            if (face.sticker && faces) {
                faces.setMatrixAt(
                    sticker,
                    _base
                        .multiply(_step.makeTranslation(print.x + print.width / 2 - STICKER_SIZE * 0.4, print.height / 2 - STICKER_SIZE * 0.4, size.depth / 2 + 0.0016))
                        .multiply(_step.makeScale(STICKER_SIZE, STICKER_SIZE, 1))
                );
            }
        }
        if (face.sticker) {
            if (on < 0) faces?.setMatrixAt(sticker, HIDDEN);
            sticker += 1;
        }
    });
    for (const mesh of [faces, sheens]) {
        if (!mesh) continue;
        mesh.instanceMatrix.needsUpdate = true;
        mesh.computeBoundingSphere();
    }
}

function rectAttribute(rects: ReadonlyArray<AtlasRect | undefined>): InstancedBufferAttribute {
    const data = new Float32Array(Math.max(1, rects.length) * 4);
    rects.forEach((rect, index) => data.set(rect ?? [0, 0, 0, 0], index * 4));
    return new InstancedBufferAttribute(data, 4);
}

// ── The component ───────────────────────────────────────────────────────────

interface HeroState {
    item: CrateItem;
    from: Matrix4 | null;
    leaving: boolean;
    /** The copy it came off, hidden while it's out, and where it flies home to */
    copy: number;
}

const BLOCKING_TARGETS = "button, a, input, select, textarea, label, [role='dialog'], [data-room-ui]";

function setCursor(element: HTMLElement | undefined, cursor: string): void {
    if (element && element.style.cursor !== cursor) element.style.cursor = cursor;
}

/** Only items lifted off the display are its to fly; the crate flies its own */
function shelfHeld(state: Pick<RoomState, "inspectSlug" | "inspectFrom">): string | null {
    return state.inspectFrom === "shelf" ? state.inspectSlug : null;
}

export function NewReleaseDisplay() {
    const items = useRoomStore((state) => state.items);
    const entries = useRoomStore(selectNewReleases);
    const tier = useRoomStore((state) => state.tier);
    const isPhone = useRoomStore((state) => state.isPhone);
    const focus = useRoomStore((state) => state.focus);
    const station = useRoomStore((state) => state.station);
    /** A portrait phone at the counter shot: a tap steps in rather than lifting a release */
    const wide = useRoomStore(selectShelfWide);
    // Only this display's own hovers re-render it
    const hoveredId = useRoomStore((state) => (state.focus === "shelf" && state.hoveredId?.startsWith("release:") ? state.hoveredId : null));
    const gl = useThree((state) => state.gl);
    const invalidate = useThree((state) => state.invalidate);
    const stage = useThree((state) => state.events.connected) as HTMLElement | undefined;
    const atlas = useCrateCoverAtlas();
    const anisotropy = Math.min(tier === "low" ? 4 : 8, gl.capabilities.getMaxAnisotropy());

    const layout = useMemo(() => layoutDisplay(entries), [entries]);

    // ── The stand: one printed canvas, one baked mesh ──────────────────────
    // With the baked room the glb draws it (newrelease.stand): this mesh stays, invisible, for
    // the pointer (a ray still meets it), and its print still feeds the stickers and the sheen
    const bakedStand = useRoomStore(selectBakedPart("newrelease.stand"));
    const stand = useMemo(() => {
        const print = createNewReleasePrint(tier === "low" || isPhone ? 512 : 1024, anisotropy);
        return { print, geometry: buildStand(print, tier), material: createStandMaterial(tier, print) };
    }, [tier, isPhone, anisotropy]);
    useEffect(() => {
        let live = true;
        void stand.print.ready.then(() => {
            if (live) invalidate();
        });
        return () => {
            live = false;
            stand.geometry.dispose();
            stand.material.dispose();
            stand.print.dispose();
        };
    }, [stand, invalidate]);

    // ── The cases and the shrink-wrap ──────────────────────────────────────
    const parts = useMemo(() => {
        const caseGeometry = shadeBox(new BoxGeometry(1, 1, 1), new Color("#ffffff"));
        const caseMaterial = new MeshBasicMaterial({ vertexColors: true, toneMapped: false });
        // Each case's plastic, there from the first frame (so its program is the one compiled at load):
        // the jewel cases' black trays, the tapes' smoke grey
        const caseColors = new Float32Array(Math.max(1, layout.copies.length) * 3);
        const tint = new Color();
        layout.copies.forEach((copy, index) => tint.set(copy.kind === "tape" ? COLORS.tape : COLORS.cd).toArray(caseColors, index * 3));
        let sheen: { geometry: PlaneGeometry; material: MeshBasicMaterial } | null = null;
        if (tier !== "low") {
            const geometry = new PlaneGeometry(1, 1);
            geometry.setAttribute(COVER_RECT_ATTRIBUTE, rectAttribute(layout.faces.map(() => stand.print.regions.sheen)));
            // Added over the covers: black adds nothing, the glint brightens. Same program as the covers'
            const material = createCoverInstancedMaterial(stand.print.texture);
            material.transparent = true;
            material.blending = AdditiveBlending;
            material.depthWrite = false;
            material.opacity = 0.5;
            sheen = { geometry, material };
        }
        return { caseGeometry, caseMaterial, caseColors, sheen };
    }, [layout, stand, tier]);
    useEffect(
        () => () => {
            parts.caseGeometry.dispose();
            parts.caseMaterial.dispose();
            parts.sheen?.geometry.dispose();
            parts.sheen?.material.dispose();
        },
        [parts]
    );

    // ── The covers and the NEW stickers: one mesh over two textures ───────
    const covers = useMemo(() => {
        if (!atlas) return null;
        const stickers = layout.faces.filter((face) => face.sticker).length;
        const geometry = new PlaneGeometry(1, 1);
        geometry.setAttribute(
            COVER_RECT_ATTRIBUTE,
            rectAttribute([
                ...layout.faces.map((face) => atlas.rects.get(entries[face.entry]?.item.slug ?? "")),
                ...Array.from({ length: stickers }, () => stand.print.regions.sticker),
            ])
        );
        const source = new Float32Array(layout.faces.length + stickers);
        source.fill(1, layout.faces.length);
        geometry.setAttribute(FACE_SOURCE_ATTRIBUTE, new InstancedBufferAttribute(source, 1));
        // The atlas is the crate's and the print the stand's: only the material is ours to dispose here
        return { geometry, material: createNewReleaseFacesMaterial(atlas.texture, stand.print.texture), count: layout.faces.length + stickers };
    }, [atlas, layout, entries, stand]);
    useEffect(
        () => () => {
            covers?.geometry.dispose();
            covers?.material.dispose();
        },
        [covers]
    );

    const group = useRef<Group>(null);
    const caseMesh = useRef<InstancedMesh>(null);
    const coverMesh = useRef<InstancedMesh>(null);
    const sheenMesh = useRef<InstancedMesh>(null);
    const motion = useRef<Motion>({ lifts: new Float32Array(0), pointerCopy: -1, hidden: -1, dirty: true });
    /** The copy the last click picked, so the hero lifts off that one */
    const picked = useRef(-1);

    const latest = useRef({ layout, entries });
    useEffect(() => {
        latest.current = { layout, entries };
        if (motion.current.lifts.length !== layout.copies.length) motion.current.lifts = new Float32Array(layout.copies.length);
        motion.current.dirty = true;
        invalidate();
    }, [layout, entries, parts, covers, invalidate]);

    /** A copy's world pose now (no scale): where a hero leaves from or lands */
    const poseOf = useCallback((copy: number): Matrix4 | null => {
        const root = group.current;
        const { layout: current } = latest.current;
        if (!root || copy < 0 || copy >= current.copies.length) return null;
        root.updateWorldMatrix(true, false);
        return new Matrix4().multiplyMatrices(root.matrixWorld, poseNow(current, motion.current, copy, new Matrix4()));
    }, []);

    /** The copy a release's hero comes off: the one clicked, else its front facing */
    const copyFor = useCallback((item: CrateItem): number => {
        const { layout: current, entries: list } = latest.current;
        const entry = list.findIndex((candidate) => candidate.item.slug === item.slug);
        if (entry < 0) return -1;
        const clicked = picked.current;
        picked.current = -1;
        if (clicked >= 0 && current.copies[clicked]?.entry === entry) return clicked;
        return current.primary[entry] ?? -1;
    }, []);

    // ── The lifted item ─────────────────────────────────────────────────────
    const [hero, setHero] = useState<HeroState | null>(() => {
        const state = useRoomStore.getState();
        const item = crateItemBySlug(state.items, shelfHeld(state));
        if (!item) return null;
        const entry = selectNewReleases(state).findIndex((candidate) => candidate.item.slug === item.slug);
        return { item, from: null, leaving: false, copy: layout.primary[entry] ?? -1 };
    });

    useEffect(() => {
        const sync = (slug: string | null) => {
            const state = useRoomStore.getState();
            const item = crateItemBySlug(state.items, slug);
            // Out here, not in the updater: it takes the clicked copy once (an updater may run twice)
            const copy = item ? copyFor(item) : -1;
            const from = item && !state.reducedMotion ? poseOf(copy) : null;
            setHero((current) => {
                if (item) {
                    if (current?.item.slug === item.slug) return current.leaving ? { ...current, leaving: false } : current;
                    return { item, from, leaving: false, copy };
                }
                if (!current || state.reducedMotion) return null;
                return { ...current, leaving: true, from: poseOf(current.copy) };
            });
        };
        return useRoomStore.subscribe((state, previous) => {
            if (shelfHeld(state) !== shelfHeld(previous)) sync(shelfHeld(state));
            if (state.focus !== previous.focus && state.focus !== "shelf") {
                motion.current.pointerCopy = -1;
                setCursor(stage, "");
            }
            if (state.hoveredId !== previous.hoveredId || state.focus !== previous.focus || state.reducedMotion !== previous.reducedMotion) invalidate();
        });
    }, [invalidate, poseOf, copyFor, stage]);

    useEffect(() => {
        motion.current.hidden = hero ? hero.copy : -1;
        motion.current.dirty = true;
        invalidate();
    }, [hero, invalidate]);

    const onReturned = useCallback(() => {
        motion.current.hidden = -1;
        motion.current.dirty = true;
        invalidate();
        setHero((current) => (current?.leaving ? null : current));
    }, [invalidate]);

    // ── Per frame: damp the hover nudges; render again only while something moves ──
    useFrame((_, delta) => {
        const m = motion.current;
        const { layout: current, entries: list } = latest.current;
        if (current.copies.length === 0) return;
        if (m.lifts.length !== current.copies.length) m.lifts = new Float32Array(current.copies.length);
        const store = useRoomStore.getState();
        const dt = Math.min(delta, 1 / 20);
        const reduced = store.reducedMotion;
        const here = store.focus === "shelf";
        let moving = false;
        for (let i = 0; i < current.copies.length; i++) {
            const copy = current.copies[i];
            const hovered = here && store.hoveredId === newReleaseHoverId(list[copy.entry]?.item.slug ?? "");
            // The pointer nudges the copy it's on (a pile, its top); the keys nudge the front facing
            const want = hovered && (m.pointerCopy >= 0 ? current.copies[m.pointerCopy]?.handle === i : copy.primary) ? 1 : 0;
            const was = m.lifts[i];
            m.lifts[i] = reduced ? want : damp(was, want, 14, dt);
            if (settled(m.lifts[i], want, 1e-3)) m.lifts[i] = want;
            if (m.lifts[i] !== was) moving = true;
        }
        if (moving || m.dirty) {
            m.dirty = false;
            writeInstances(current, m, caseMesh.current, coverMesh.current, sheenMesh.current);
        }
        if (moving) invalidate();
    });

    // ── Pointer on the cases (at the station) ──────────────────────────────
    const entryOf = (instanceId: number | undefined): NewRelease | null => {
        if (instanceId === undefined) return null;
        const { layout: current, entries: list } = latest.current;
        const copy = current.copies[instanceId];
        return copy ? (list[copy.entry] ?? null) : null;
    };

    const onCaseMove = (event: ThreeEvent<PointerEvent>) => {
        const store = useRoomStore.getState();
        if (store.focus !== "shelf") return;
        if (event.nativeEvent.target instanceof Element && event.nativeEvent.target.closest(BLOCKING_TARGETS)) return;
        event.stopPropagation();
        const entry = entryOf(event.instanceId);
        if (!entry || event.instanceId === undefined) return;
        if (motion.current.pointerCopy !== event.instanceId) {
            motion.current.pointerCopy = event.instanceId;
            invalidate();
        }
        store.pointShelf(entry.index);
        setCursor(stage, "pointer");
    };

    const onCaseOut = () => {
        const store = useRoomStore.getState();
        motion.current.pointerCopy = -1;
        if (store.hoveredId?.startsWith("release:")) store.setHovered(null);
        setCursor(stage, "");
        invalidate();
    };

    const onCaseClick = (event: ThreeEvent<MouseEvent>) => {
        event.stopPropagation();
        if (event.delta > 6) return;
        const store = useRoomStore.getState();
        if (store.focus === "inspect") return;
        if (store.focus !== "shelf") {
            store.goTo("shelf");
            return;
        }
        // (the counter shot's hotspot stands in front of the cases; this is for a ray that slips past it)
        if (selectShelfWide(store)) {
            store.stepIntoShelf();
            return;
        }
        const entry = entryOf(event.instanceId);
        if (!entry || event.instanceId === undefined) return;
        picked.current = latest.current.layout.copies[event.instanceId]?.handle ?? -1;
        store.inspect(entry.item.slug, "shelf");
    };

    // ── The stand itself stops the pointer ─────────────────────────────────
    // A tap in a gap between two cases lands on the stand's back board, not on whatever hotspot
    // stands behind the display (the clothing rack): the display is a solid thing on the counter
    const onStandOver = (event: ThreeEvent<PointerEvent>) => {
        event.stopPropagation();
    };

    const onStandMove = (event: ThreeEvent<PointerEvent>) => {
        event.stopPropagation();
        const store = useRoomStore.getState();
        if (store.focus !== "shelf") return;
        // Off the cases, on the stand: nothing under the pointer to nudge
        if (motion.current.pointerCopy !== -1) {
            motion.current.pointerCopy = -1;
            invalidate();
        }
        if (store.hoveredId?.startsWith("release:")) store.setHovered(null);
        setCursor(stage, "");
    };

    const onStandClick = (event: ThreeEvent<MouseEvent>) => {
        event.stopPropagation();
        if (event.delta > 6) return;
        const store = useRoomStore.getState();
        if (store.focus === "inspect" || store.station === "entrance") return;
        // From elsewhere a click on the stand comes to it, as a click on its cases does
        if (store.station !== "shelf") store.goTo("shelf");
        else if (selectShelfWide(store)) store.stepIntoShelf();
    };

    if (items.length === 0 || entries.length === 0) return null;

    const here = station === "shelf";
    const hovered = hoveredId ? entries.find((entry) => newReleaseHoverId(entry.item.slug) === hoveredId) : undefined;
    const label = `New releases · ${entries.length} on the counter`;

    return (
        <>
            <group ref={group} position={D.base} rotation={[0, D.yaw, 0]}>
                <mesh
                    name="newrelease-stand"
                    geometry={stand.geometry}
                    material={stand.material}
                    visible={!bakedStand}
                    onPointerOver={onStandOver}
                    onPointerMove={onStandMove}
                    onClick={onStandClick}
                />
                <instancedMesh
                    key={`cases-${layout.copies.length}`}
                    ref={caseMesh}
                    args={[parts.caseGeometry, parts.caseMaterial, layout.copies.length]}
                    onPointerMove={onCaseMove}
                    onPointerOut={onCaseOut}
                    onClick={onCaseClick}
                    frustumCulled={false}
                >
                    <instancedBufferAttribute attach="instanceColor" args={[parts.caseColors, 3]} />
                </instancedMesh>
                {covers && (
                    <instancedMesh
                        key={`covers-${covers.count}`}
                        ref={coverMesh}
                        args={[covers.geometry, covers.material, covers.count]}
                        raycast={() => null}
                        frustumCulled={false}
                    />
                )}
                {parts.sheen && covers && (
                    <instancedMesh
                        key={`sheen-${layout.faces.length}`}
                        ref={sheenMesh}
                        args={[parts.sheen.geometry, parts.sheen.material, layout.faces.length]}
                        raycast={() => null}
                        frustumCulled={false}
                        renderOrder={1}
                    />
                )}
                {(!here || wide) && (
                    <Hotspot
                        id="shelf"
                        label={wide ? "Tap to browse" : label}
                        position={[0, D.height / 2, 0]}
                        size={[D.width + 0.04, D.height + 0.04, D.depth + 0.04]}
                        // Toward the room's middle: the counter sits at the overview's left edge. At the
                        // phone's counter shot the label sits on the stand's foot, clear of the header's print
                        labelOffset={wide ? [0, -D.height / 2 + 0.05, D.depth / 2 + 0.02] : [0.3, D.height / 2 + 0.12, 0]}
                        labelMode={wide ? "always" : "hover"}
                        onSelect={() => (wide ? useRoomStore.getState().stepIntoShelf() : useRoomStore.getState().goTo("shelf"))}
                        disabled={station === "entrance" || focus === "inspect"}
                    />
                )}
                {hovered && (
                    <Html position={[0, D.height + 0.06, 0.04]} center zIndexRange={[30, 0]} pointerEvents="none">
                        <span className="pointer-events-none block select-none whitespace-nowrap rounded-full border border-[#faf9f6] bg-[#faf9f6] px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.18em] text-[#141714] shadow-lg">
                            {hovered.item.title} · {hovered.item.artist}
                        </span>
                    </Html>
                )}
            </group>
            {hero &&
                (hero.item.kind === "tape" ? (
                    <Cassette key={hero.item.slug} item={hero.item} from={hero.from} leaving={hero.leaving} onReturned={onReturned} arc={FLIGHT_ARC} />
                ) : (
                    <JewelCase key={hero.item.slug} item={hero.item} from={hero.from} leaving={hero.leaving} onReturned={onReturned} arc={FLIGHT_ARC} />
                ))}
        </>
    );
}
