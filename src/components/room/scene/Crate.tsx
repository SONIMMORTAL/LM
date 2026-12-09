"use client";
"use no memo";

import { useFrame, useThree, type ThreeEvent } from "@react-three/fiber";
import { useGesture } from "@use-gesture/react";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
    BoxGeometry,
    BufferAttribute,
    Color,
    Euler,
    Group,
    InstancedBufferAttribute,
    InstancedMesh,
    Matrix4,
    MeshBasicMaterial,
    PlaneGeometry,
    Quaternion,
    Vector3,
    type BufferGeometry,
} from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { crateItemBySlug, crateSections, type CrateItem, type CrateSection } from "@/lib/room/catalog";
import { boundsDelta, crateBoxBounds, damp, dragPosition, flickTarget, flipAmount, lean, settled, stockOffsets, wheelStep } from "@/lib/room/crate-math";
import { BAKE_SHARED } from "@/lib/room/bake/manifest";
import { ANCHORS, CRATE_YAW } from "@/lib/room/stations";
import { roomTextureSizes } from "@/lib/room/texture-sizes";
import type { QualityTier } from "@/lib/room/tier";
import { COVER_RECT_ATTRIBUTE, createCoverInstancedMaterial } from "../materials/coverInstanced";
import { peekBakedRoom } from "../bake/baked-room";
import { playRoomSfx, selectBakedPart, useRoomStore } from "../store";
import { buildCoverAtlas, type AtlasRect, type CoverAtlas } from "../textures/cover-atlas";
import { CARDBOARD_REGIONS, drawCrateCardboard, drawDividerCards, type CardboardPrint } from "../textures/insert-canvas";
import { Cassette } from "./Cassette";
import { Hotspot } from "./Hotspot";
import { CASE_SIZES, FACE_SIZES, heroInput, JewelCase } from "./JewelCase";

// ── The box, in its own frame: base centre at the origin, front (+z) toward the crate camera ──

/** Single-wall corrugated board */
const WALL = 0.005;
/**
 * Two lanes side by side, split by a cardboard partition: the CDs on the left, the audio book
 * and the tapes on the right. Each lane is a jewel case wide plus a finger's slack.
 */
const LANE_WIDTH = 0.156;
const PARTITION = 0.004;
const PARTITION_HEIGHT = 0.085;
const INNER_WIDTH = LANE_WIDTH * 2 + PARTITION;
const OUTER_WIDTH = INNER_WIDTH + WALL * 2;
const LANE_X = [-(LANE_WIDTH + PARTITION) / 2, (LANE_WIDTH + PARTITION) / 2];
const WALL_HEIGHT = 0.115;
/** Floor in front of the first case for the flipped ones to lie on */
const FRONT_ROOM = 0.155;
/** Behind the last case, for its lean */
const BACK_ROOM = 0.025;
const COPY_CLEARANCE = 0.0012;
const ITEM_SPACING = 0.003;
const DIVIDER_ROOM = 0.01;
/** How far the flipped cases move forward so the current cover can be seen */
const GAP = 0.045;
const HOVER_LIFT = 0.028;
const DIVIDER_WIDTH = LANE_WIDTH - 0.006;
const DIVIDER_HEIGHT = 0.15;
/** Where a divider flips relative to its section's first item: mostly down once that item is current */
const DIVIDER_LEAD = 0.75;
/** A flipped divider stops shallower than the cases so its top clears the front wall */
const DIVIDER_LEAN = { forward: 0.9 };

/** Baked key light per box face (px, nx, py, ny, pz, nz): from above, front-left, warm */
const FACE_LIGHT = [0.62, 0.8, 1, 0.32, 0.88, 0.52];
const WARM = new Color(1, 0.95, 0.87);

type Face = "px" | "nx" | "py" | "ny" | "pz" | "nz";
const FACES: Face[] = ["px", "nx", "py", "ny", "pz", "nz"];

// ── Layout ──────────────────────────────────────────────────────────────────

/** The box length the crate last laid out (bake/bounds-check compares it with the glb's) */
let lastCrateOuterLength = 0;
export function crateOuterLength(): number {
    return lastCrateOuterLength;
}

interface Slot {
    item: number;
    /** 0 the CD lane (left), 1 the tapes-and-books lane */
    lane: number;
    /** 0 for the front copy, 1… for stock behind it */
    copy: number;
    /** Metres from the front of the row to this copy's front face, at rest */
    row: number;
    side: number;
    up: number;
    yaw: number;
}

interface Divider {
    section: CrateSection;
    lane: number;
    row: number;
    /** The fractional item index it flips at */
    at: number;
}

interface CrateLayout {
    slots: Slot[];
    /** Each item's front-copy slot, and the copy behind it (the same slot when there's no stock) */
    front: number[];
    second: number[];
    dividers: Divider[];
    outerLength: number;
    /** Local z of the row's front */
    zFront: number;
}

/** Which lane an item stands in */
const laneOf = (item: CrateItem) => (item.section === "tapes-books" ? 1 : 0);

/**
 * Every case and divider in the box. Each lane fills from the front; the browse order still
 * runs through both, so while the CDs are being dug the right lane stands untouched, and
 * once the dig moves into it the CD lane lies flipped forward.
 */
function layoutCrate(items: ReadonlyArray<CrateItem>): CrateLayout {
    const sections = crateSections(items);
    const slots: Slot[] = [];
    const front: number[] = [];
    const second: number[] = [];
    const dividers: Divider[] = [];
    const rows = [0, 0];
    items.forEach((item, index) => {
        const lane = laneOf(item);
        const section = sections.find((entry) => entry.start === index);
        if (section) {
            dividers.push({ section, lane, row: rows[lane] + DIVIDER_ROOM / 2, at: index - DIVIDER_LEAD });
            rows[lane] += DIVIDER_ROOM;
        }
        const row = rows[lane];
        const pitch = CASE_SIZES[item.kind].depth + COPY_CLEARANCE;
        const stock = stockOffsets(item.slug, pitch);
        front.push(slots.length);
        second.push(stock.length > 0 ? slots.length + 1 : slots.length);
        slots.push({ item: index, lane, copy: 0, row, side: 0, up: 0, yaw: 0 });
        stock.forEach((offset, copy) =>
            slots.push({ item: index, lane, copy: copy + 1, row: row + offset.row, side: offset.side, up: offset.up, yaw: offset.yaw })
        );
        rows[lane] = row + pitch * (stock.length + 1) + ITEM_SPACING;
    });
    const length = Math.max(0, Math.max(...rows) - ITEM_SPACING);
    const outerLength = length + FRONT_ROOM + BACK_ROOM + WALL * 2;
    return { slots, front, second, dividers, outerLength, zFront: outerLength / 2 - WALL - FRONT_ROOM };
}

// ── Geometry ────────────────────────────────────────────────────────────────

const smoothstep = (t: number) => {
    const c = Math.min(1, Math.max(0, t));
    return c * c * (3 - 2 * c);
};

/**
 * A box with its light baked into vertex colours (the crate is unlit, like the shell), darker
 * toward the floor; each face's uv squeezed into a region of the sheet when given
 */
function bakedBox(
    size: readonly [number, number, number],
    centre: readonly [number, number, number],
    color: Color,
    options: { regions?: Partial<Record<Face, AtlasRect>>; inner?: Face; floor?: number } = {}
): BoxGeometry {
    const geometry = new BoxGeometry(size[0], size[1], size[2]);
    geometry.translate(centre[0], centre[1], centre[2]);
    const position = geometry.getAttribute("position");
    const uv = geometry.getAttribute("uv");
    const colors = new Float32Array(position.count * 3);
    const perFace = position.count / 6;
    const floor = options.floor ?? 0;
    for (let i = 0; i < position.count; i++) {
        const face = FACES[Math.floor(i / perFace)];
        const region = options.regions?.[face];
        if (region) uv.setXY(i, region[0] + uv.getX(i) * region[2], region[1] + uv.getY(i) * region[3]);
        const ao = 0.58 + 0.42 * smoothstep((position.getY(i) - floor) / WALL_HEIGHT);
        const shade = FACE_LIGHT[FACES.indexOf(face)] * ao * (face === options.inner ? 0.8 : 1);
        colors[i * 3] = color.r * WARM.r * shade;
        colors[i * 3 + 1] = color.g * WARM.g * shade;
        colors[i * 3 + 2] = color.b * WARM.b * shade;
    }
    geometry.setAttribute("color", new BufferAttribute(colors, 3));
    return geometry;
}

function mergeAll(parts: BufferGeometry[]): BufferGeometry {
    const merged = mergeGeometries(parts);
    parts.forEach((part) => part.dispose());
    if (!merged) throw new Error("crate geometry failed to merge");
    return merged;
}

/** The open box: floor and four walls, merged into one draw */
function buildBox(print: CardboardPrint, length: number): BufferGeometry {
    const { front, plain, inside, edge } = print.regions;
    const white = new Color(1, 1, 1);
    const h = WALL_HEIGHT;
    const half = length / 2;
    const sideX = OUTER_WIDTH / 2 - WALL / 2;
    return mergeAll([
        bakedBox([OUTER_WIDTH, WALL, length], [0, WALL / 2, 0], white, {
            regions: { py: inside, ny: plain, px: edge, nx: edge, pz: edge, nz: edge },
            inner: "py",
            floor: -0.05,
        }),
        bakedBox([OUTER_WIDTH, h, WALL], [0, h / 2, half - WALL / 2], white, {
            regions: { pz: front, nz: inside, py: edge, ny: edge, px: edge, nx: edge },
            inner: "nz",
        }),
        bakedBox([OUTER_WIDTH, h, WALL], [0, h / 2, -half + WALL / 2], white, {
            regions: { nz: plain, pz: inside, py: edge, ny: edge, px: edge, nx: edge },
            inner: "pz",
        }),
        bakedBox([WALL, h, length - WALL * 2], [sideX, h / 2, 0], white, {
            regions: { px: plain, nx: inside, py: edge, ny: edge, pz: edge, nz: edge },
            inner: "nx",
        }),
        bakedBox([WALL, h, length - WALL * 2], [-sideX, h / 2, 0], white, {
            regions: { nx: plain, px: inside, py: edge, ny: edge, pz: edge, nz: edge },
            inner: "px",
        }),
        // The partition between the lanes, a cut-down strip of the same board
        bakedBox([PARTITION, PARTITION_HEIGHT, length - WALL * 2], [0, WALL + PARTITION_HEIGHT / 2, 0], white, {
            regions: { px: inside, nx: inside, py: edge, ny: edge, pz: edge, nz: edge },
            floor: 0,
        }),
    ]);
}

/** One flap, hinged along its local x = 0 edge and reaching out along +x; scaled per instance */
function buildFlap(regions: CardboardPrint["regions"]): BufferGeometry {
    const { plain, inside, edge } = regions;
    const geometry = bakedBox([1, WALL, 1], [0.5, 0, 0], new Color(1, 1, 1), {
        regions: { py: inside, ny: plain, px: edge, nx: edge, pz: edge, nz: edge },
        floor: -WALL_HEIGHT,
    });
    return geometry;
}

/**
 * The unit case body every instance scales: light baked in, plus a per-vertex mask that says
 * where the printed insert shows (spines, and the back through the clear tray)
 */
function buildBody(count: number, items: ReadonlyArray<CrateItem>, slots: ReadonlyArray<Slot>): BufferGeometry {
    const geometry = new BoxGeometry(1, 1, 1);
    const position = geometry.getAttribute("position");
    const perFace = position.count / 6;
    const colors = new Float32Array(position.count * 3);
    const mask = new Float32Array(position.count);
    const maskByFace = [1, 1, 0, 0, 0, 0.45];
    for (let i = 0; i < position.count; i++) {
        const face = Math.floor(i / perFace);
        const ao = position.getY(i) < 0 ? 0.72 : 1;
        const shade = FACE_LIGHT[face] * ao;
        colors[i * 3] = WARM.r * shade;
        colors[i * 3 + 1] = WARM.g * shade;
        colors[i * 3 + 2] = WARM.b * shade;
        mask[i] = maskByFace[face];
    }
    geometry.setAttribute("color", new BufferAttribute(colors, 3));
    geometry.setAttribute("bodyMask", new BufferAttribute(mask, 1));

    const accents = new Float32Array(count * 3);
    const tints = new Float32Array(count * 3);
    const color = new Color();
    slots.forEach((slot, index) => {
        const item = items[slot.item];
        color.set(item.accent).toArray(accents, index * 3);
        if (item.kind === "book") color.set(item.accent).multiplyScalar(0.45);
        else color.set(item.kind === "tape" ? "#34343a" : "#26272c");
        color.toArray(tints, index * 3);
    });
    geometry.setAttribute("instanceAccent", new InstancedBufferAttribute(accents, 3));
    geometry.setAttribute("instanceTint", new InstancedBufferAttribute(tints, 3));
    return geometry;
}

/** Unlit plastic: the baked shade times a per-instance tint, or the insert's accent where the mask says */
function createBodyMaterial(): MeshBasicMaterial {
    const material = new MeshBasicMaterial({ vertexColors: true, toneMapped: false });
    material.onBeforeCompile = (shader) => {
        shader.vertexShader = shader.vertexShader
            .replace(
                "#include <common>",
                "#include <common>\nattribute float bodyMask;\nattribute vec3 instanceAccent;\nattribute vec3 instanceTint;"
            )
            .replace("#include <color_vertex>", "#include <color_vertex>\n\tvColor.rgb *= mix(instanceTint, instanceAccent, bodyMask);");
    };
    material.customProgramCacheKey = () => "loaf-crate-body";
    return material;
}

function rectAttribute(rects: ReadonlyArray<AtlasRect | undefined>): InstancedBufferAttribute {
    const data = new Float32Array(rects.length * 4);
    rects.forEach((rect, index) => data.set(rect ?? [0, 0, 0, 0], index * 4));
    return new InstancedBufferAttribute(data, 4);
}

interface CrateAssets {
    /** Null with the baked room: the glb draws the box */
    box: BufferGeometry | null;
    flap: BufferGeometry;
    body: BufferGeometry;
    divider: BufferGeometry;
    cardboard: MeshBasicMaterial;
    bodyMaterial: MeshBasicMaterial;
    dividerMaterial: MeshBasicMaterial;
    dispose(): void;
}

function buildAssets(
    items: ReadonlyArray<CrateItem>,
    layout: CrateLayout,
    tier: QualityTier,
    anisotropy: number,
    isPhone: boolean,
    baked: boolean
): CrateAssets {
    // The box's printed cardboard: 2048 wide on a desktop, 1024 on Low desktops and phones
    // (11 MB → 2.7 MB), 512 on Low phones; the divider cards 384, 256 on Low, 128 on Low phones.
    // With the baked room the glb draws the box, and the flaps read its picture (the exported
    // canvas, same regions): no canvas is painted here
    const sizes = roomTextureSizes(tier, isPhone);
    const print = baked ? null : drawCrateCardboard(sizes.crateCardboard);
    if (print) print.texture.anisotropy = anisotropy;
    const dividers = drawDividerCards(
        layout.dividers.map((divider) => ({ label: divider.section.label, accent: items[divider.section.start].accent })),
        sizes.dividerCard,
        DIVIDER_HEIGHT / DIVIDER_WIDTH
    );
    dividers.texture.anisotropy = anisotropy;

    const box = print ? buildBox(print, layout.outerLength) : null;
    const flap = buildFlap(print?.regions ?? CARDBOARD_REGIONS);
    const body = buildBody(layout.slots.length, items, layout.slots);
    // Two quads per card, back to back, so the label reads right from both sides
    const divider = new PlaneGeometry(1, 1);
    divider.setAttribute(
        COVER_RECT_ATTRIBUTE,
        rectAttribute(dividers.rects.flatMap((rect, index) => [rect, dividers.backRects[index]]))
    );

    const cardboard = new MeshBasicMaterial({ map: print?.texture ?? null, vertexColors: true, toneMapped: false });
    const bodyMaterial = createBodyMaterial();
    const dividerMaterial = createCoverInstancedMaterial(dividers.texture, { alphaTest: 0.5 });
    dividerMaterial.color.setScalar(0.74);

    return {
        box,
        flap,
        body,
        divider,
        cardboard,
        bodyMaterial,
        dividerMaterial,
        dispose() {
            [box, flap, body, divider].forEach((geometry) => geometry?.dispose());
            [cardboard, bodyMaterial, dividerMaterial].forEach((material) => material.dispose());
            print?.texture.dispose();
            dividers.texture.dispose();
        },
    };
}

// ── Per-frame transforms (no allocation) ────────────────────────────────────

const _pose = new Matrix4();
const _matrix = new Matrix4();
const _step = new Matrix4();
const _euler = new Euler();
const _quat = new Quaternion();
const _pos = new Vector3();
const _one = new Vector3(1, 1, 1);
const HIDDEN = new Matrix4().makeScale(0, 0, 0);

/** A case's centre pose at browse position `s`: pivoting on its bottom edge, leaning by distance from `s` */
function slotPose(layout: CrateLayout, slot: Slot, item: CrateItem, s: number, lift: number, out: Matrix4): Matrix4 {
    const size = CASE_SIZES[item.kind];
    const z = layout.zFront - (slot.row - GAP * flipAmount(slot.item, s)) - size.depth / 2;
    // lean() is negative toward the viewer; a positive x rotation tips the top toward +z
    _euler.set(-lean(slot.item, s), slot.yaw, 0, "YXZ");
    out.compose(_pos.set(LANE_X[slot.lane] + slot.side, WALL + slot.up, z), _quat.setFromEuler(_euler), _one);
    // A hovered case slides up along its own lean. Lifting it straight up instead would push a
    // leaning-back face forward by lift × tan(lean), about 4 mm, through the divider or the case
    // in front of it.
    return out.multiply(_step.makeTranslation(0, size.height / 2 + lift, 0));
}

/** How much of the shutter's counter the covers fill; RoomScene's readiness check does the rest */
const COVERS_SHARE = 0.85;

let coversReady: Promise<void> = Promise.resolve();

/** Settles once the current cover atlas has loaded (or failed: the cases still stand without art) */
export function whenCrateCoversReady(): Promise<void> {
    return coversReady;
}

// The crate's cover atlas, shared with the new-release display on the counter (its covers are crate items too)
let sharedAtlas: CoverAtlas | null = null;
const atlasListeners = new Set<() => void>();

function shareAtlas(atlas: CoverAtlas | null): void {
    if (sharedAtlas === atlas) return;
    sharedAtlas = atlas;
    atlasListeners.forEach((listener) => listener());
}

function subscribeAtlas(listener: () => void): () => void {
    atlasListeners.add(listener);
    return () => atlasListeners.delete(listener);
}

/** The crate's current cover atlas (null until it loads, or while a tier change rebuilds it). The crate owns and disposes it */
export function useCrateCoverAtlas(): CoverAtlas | null {
    return useSyncExternalStore(subscribeAtlas, () => sharedAtlas, () => null);
}

/** Only items lifted out of the crate are the crate's to fly; the counter display flies its own */
function crateHeld(state: { inspectSlug: string | null; inspectFrom: string }): string | null {
    return state.inspectFrom === "crate" ? state.inspectSlug : null;
}

interface HeroState {
    item: CrateItem;
    from: Matrix4 | null;
    leaving: boolean;
}

const BLOCKING_TARGETS = "button, a, input, select, textarea, label, [role='dialog'], [data-room-ui]";

/** Gestures that start on the HUD's own controls aren't the crate's */
function blocked(target: EventTarget | null): boolean {
    return target instanceof Element && target.closest(BLOCKING_TARGETS) !== null;
}

function setCursor(element: HTMLElement, cursor: string): void {
    if (element.style.cursor !== cursor) element.style.cursor = cursor;
}

/**
 * The crate: a cardboard box on the Shell's pallet table at ANCHORS.crate, flaps open, two
 * lanes with a divider card per section, every crate item standing in it with 2–3 stock copies
 * behind (one InstancedMesh of bodies, one of cover quads reading a runtime cover atlas).
 * Browse by wheel (only over the crate while it's focused), horizontal drag with flick, or the store's stepCrate (keyboard);
 * the cases lean by distance from a damped browse position and click on each step. Picking
 * the front case lifts a hero JewelCase / Cassette out on an arc while its instance hides;
 * closing flies it home. While something is held, drags turn it.
 */
export function Crate() {
    const items = useRoomStore((state) => state.items);
    const tier = useRoomStore((state) => state.tier);
    const focus = useRoomStore((state) => state.focus);
    const gl = useThree((state) => state.gl);
    const invalidate = useThree((state) => state.invalidate);
    const connected = useThree((state) => state.events.connected) as HTMLElement | undefined;
    const element = connected ?? gl.domElement;

    const layout = useMemo(() => layoutCrate(items), [items]);
    const anisotropy = Math.min(tier === "low" ? 4 : 8, gl.capabilities.getMaxAnisotropy());
    const isPhone = useRoomStore((state) => state.isPhone);
    // The baked room's box was exported at one length; the catalog sets it. Within 1 mm the glb
    // draws it, else this draws today's box and the glb's is hidden (store.bake.liveParts)
    const boxMatches = useMemo(() => {
        const part = BAKE_SHARED.parts.find((candidate) => candidate.name === "crate.box");
        return !!part && boundsDelta(crateBoxBounds(layout.outerLength, ANCHORS.crate, CRATE_YAW, OUTER_WIDTH, WALL_HEIGHT), part) <= 0.001;
    }, [layout]);
    const bakedPart = useRoomStore(selectBakedPart("crate.box"));
    const bakedBox = bakedPart && boxMatches;
    useEffect(() => {
        lastCrateOuterLength = layout.outerLength;
        if (bakedPart && !boxMatches) useRoomStore.getState().setBakePartLive("crate.box");
    }, [layout, bakedPart, boxMatches]);
    const assets = useMemo(
        () => buildAssets(items, layout, tier, anisotropy, isPhone, bakedBox),
        [items, layout, tier, anisotropy, isPhone, bakedBox]
    );
    useEffect(() => () => assets.dispose(), [assets]);
    // Baked: the flaps read the glb crate box's current picture (the first frame's, then the
    // tier's upgrade), again whenever the baked textures swap
    const bakeVersion = useRoomStore((state) => state.bake.version);
    useEffect(() => {
        if (!bakedBox) return;
        const map = peekBakedRoom()?.materials.get("crate-box")?.[0]?.map ?? null;
        const old = assets.cardboard.map;
        if (old === map) return;
        assets.cardboard.map = map;
        // The picture the glb box dropped (the first frame's, after an upgrade): no slot of the
        // room uses it any more, so a frame drawn before this swap must not keep its GPU copy
        old?.dispose();
        assets.cardboard.needsUpdate = true;
        invalidate();
    }, [bakedBox, assets, bakeVersion, invalidate]);

    // Covers arrive after the box: the atlas loads in the background
    const [atlas, setAtlas] = useState<CoverAtlas | null>(null);
    useEffect(() => {
        if (items.length === 0) return;
        let cancelled = false;
        let built: CoverAtlas | null = null;
        const job = buildCoverAtlas(items, roomTextureSizes(tier, isPhone).coverCell, (fraction) => {
            const store = useRoomStore.getState();
            const progress = fraction * COVERS_SHARE;
            if (!cancelled && !store.ready && progress > store.loadProgress) store.setLoadProgress(progress);
        });
        coversReady = job.then(
            () => undefined,
            () => undefined
        );
        job
            .then((result) => {
                if (cancelled) {
                    result.dispose();
                    return;
                }
                built = result;
                result.texture.anisotropy = anisotropy;
                setAtlas(result);
                shareAtlas(result);
            })
            .catch(() => {
                // No covers: the cases still stand and still open
            });
        return () => {
            cancelled = true;
            if (built && sharedAtlas === built) shareAtlas(null);
            built?.dispose();
        };
    }, [items, tier, isPhone, anisotropy]);

    const covers = useMemo(() => {
        if (!atlas) return null;
        const geometry = new PlaneGeometry(1, 1);
        geometry.setAttribute(COVER_RECT_ATTRIBUTE, rectAttribute(items.map((item) => atlas.rects.get(item.slug))));
        return { geometry, material: createCoverInstancedMaterial(atlas.texture) };
    }, [atlas, items]);
    useEffect(
        () => () => {
            covers?.geometry.dispose();
            covers?.material.dispose();
        },
        [covers]
    );

    const group = useRef<Group>(null);
    const bodies = useRef<InstancedMesh>(null);
    const coverMesh = useRef<InstancedMesh>(null);
    const dividerMesh = useRef<InstancedMesh>(null);
    const flapMesh = useRef<InstancedMesh>(null);

    /** Everything that moves per frame, outside React */
    const motion = useRef({
        s: useRoomStore.getState().crateIndex,
        drag: null as { start: number; pos: number } | null,
        dragMode: null as "crate" | "hero" | null,
        lifts: new Float32Array(0),
        flap: 0,
        hidden: -1,
        dirty: true,
        lastShown: useRoomStore.getState().crateIndex,
        soundAt: 0,
        overCrate: false,
        wheelAcc: 0,
        wheelAt: 0,
        wheelStepAt: 0,
    });

    const latest = useRef({ items, layout, element });
    useEffect(() => {
        latest.current = { items, layout, element };
        if (motion.current.lifts.length !== items.length) motion.current.lifts = new Float32Array(items.length);
        motion.current.dirty = true;
        invalidate();
    }, [items, layout, element, assets, covers, invalidate]);

    /** The world pose (no scale) of an item's front copy right now: where a hero starts or lands */
    const poseOf = useCallback((index: number): Matrix4 | null => {
        const root = group.current;
        const { items: list, layout: current } = latest.current;
        const slot = current.slots[current.front[index]];
        if (!root || !slot) return null;
        root.updateWorldMatrix(true, false);
        const local = slotPose(current, slot, list[index], motion.current.s, (motion.current.lifts[index] ?? 0) * HOVER_LIFT, new Matrix4());
        return new Matrix4().multiplyMatrices(root.matrixWorld, local);
    }, []);

    // ── The lifted item ─────────────────────────────────────────────────────
    const [hero, setHero] = useState<HeroState | null>(() => {
        const state = useRoomStore.getState();
        const item = crateItemBySlug(state.items, crateHeld(state));
        return item ? { item, from: null, leaving: false } : null;
    });

    useEffect(() => {
        const sync = (slug: string | null) => {
            const state = useRoomStore.getState();
            const item = crateItemBySlug(state.items, slug);
            const indexOf = (target: CrateItem) => state.items.indexOf(target);
            setHero((current) => {
                if (item) {
                    if (current?.item.slug === item.slug) return current.leaving ? { ...current, leaving: false } : current;
                    return { item, from: state.reducedMotion ? null : poseOf(indexOf(item)), leaving: false };
                }
                if (!current || state.reducedMotion) return null;
                return { ...current, leaving: true, from: poseOf(indexOf(current.item)) };
            });
        };
        return useRoomStore.subscribe((state, previous) => {
            if (crateHeld(state) !== crateHeld(previous)) sync(crateHeld(state));
            // Leaving the crate (lifting, or gliding away) drops the hover hand
            if (state.focus !== previous.focus && state.focus !== "crate") setCursor(latest.current.element, "");
            if (
                state.crateIndex !== previous.crateIndex ||
                state.hoveredId !== previous.hoveredId ||
                state.focus !== previous.focus ||
                state.reducedMotion !== previous.reducedMotion
            ) {
                invalidate();
            }
        });
    }, [invalidate, poseOf]);

    useEffect(() => {
        motion.current.hidden = hero ? latest.current.items.indexOf(hero.item) : -1;
        motion.current.dirty = true;
        invalidate();
    }, [hero, invalidate]);

    const onReturned = useCallback(() => {
        // Show the instance in the very next frame (this runs inside the hero's useFrame, so the
        // invalidate is guaranteed a frame); the hero unmounts on React's schedule, at the same pose
        motion.current.hidden = -1;
        motion.current.dirty = true;
        invalidate();
        setHero((current) => (current?.leaving ? null : current));
    }, [invalidate]);

    // ── Per frame: damp, lean, write the instances; render again only while something moves ──
    useFrame((_, delta) => {
        const m = motion.current;
        const { items: list, layout: current } = latest.current;
        const body = bodies.current;
        if (!body || list.length === 0) return;
        if (m.lifts.length !== list.length) m.lifts = new Float32Array(list.length);
        const store = useRoomStore.getState();
        const dt = Math.min(delta, 1 / 20);
        const reduced = store.reducedMotion;
        let moving = false;

        const target = m.drag ? m.drag.pos : store.crateIndex;
        const before = m.s;
        m.s = reduced && !m.drag ? target : damp(m.s, target, m.drag ? 24 : 9, dt);
        if (settled(m.s, target, 5e-4)) m.s = target;
        if (m.s !== before) moving = true;

        for (let i = 0; i < list.length; i++) {
            const want = store.focus === "crate" && !m.drag && store.hoveredId === list[i].slug ? 1 : 0;
            const was = m.lifts[i];
            m.lifts[i] = reduced ? want : damp(was, want, 14, dt);
            if (settled(m.lifts[i], want, 1e-3)) m.lifts[i] = want;
            if (m.lifts[i] !== was) moving = true;
        }

        const flapWant = store.hoveredId === "crate" && store.focus !== "crate" && store.focus !== "inspect" ? 1 : 0;
        const flapWas = m.flap;
        m.flap = reduced ? flapWant : damp(m.flap, flapWant, 8, dt);
        if (settled(m.flap, flapWant, 1e-3)) m.flap = flapWant;
        if (m.flap !== flapWas) moving = true;

        // One soft flip per case passed
        const shown = Math.round(m.s);
        if (shown !== m.lastShown) {
            m.lastShown = shown;
            const now = performance.now();
            const activated = !("userActivation" in navigator) || navigator.userActivation.hasBeenActive;
            if (activated && now - m.soundAt > 45 && store.focus !== "room") {
                m.soundAt = now;
                playRoomSfx("flip");
            }
        }

        if (moving || m.dirty) {
            m.dirty = false;
            writeInstances(current, list, m, body, coverMesh.current, dividerMesh.current, flapMesh.current);
        }
        if (moving) invalidate();
    });

    // ── Gestures: on the stage (the canvas itself has pointer-events off under eventSource) ──
    useGesture(
        {
            onDrag: ({ first, last, tap, movement: [mx, my], velocity: [vx], direction: [dx], event }) => {
                const m = motion.current;
                const store = useRoomStore.getState();
                const count = latest.current.items.length;
                if (tap) {
                    m.dragMode = null;
                    return;
                }
                if (first) {
                    m.dragMode = null;
                    if (blocked(event.target)) return;
                    if (store.focus === "inspect" && heroInput()) {
                        m.dragMode = "hero";
                        heroInput()?.drag(0, 0, "start");
                    } else if (store.focus === "crate" && count > 0) {
                        m.dragMode = "crate";
                        m.drag = { start: m.s, pos: m.s };
                        store.setHovered(null);
                    }
                }
                if (m.dragMode === "hero") {
                    heroInput()?.drag(mx, my, last ? "end" : "move");
                } else if (m.dragMode === "crate" && m.drag) {
                    const pxPerItem = Math.min(90, Math.max(40, element.clientWidth / 16));
                    m.drag.pos = dragPosition(m.drag.start, -mx, pxPerItem, count);
                    if (last) {
                        const itemsPerSecond = (-dx * vx * 1000) / pxPerItem;
                        const landing = flickTarget(m.drag.pos, itemsPerSecond, count);
                        m.drag = null;
                        store.browseCrate(landing);
                    }
                    invalidate();
                }
                if (last) m.dragMode = null;
            },
            onWheel: ({ event }) => {
                const m = motion.current;
                const store = useRoomStore.getState();
                if (store.focus !== "crate" || !m.overCrate || blocked(event.target)) return;
                event.preventDefault();
                const wheel = event as WheelEvent;
                const unit = wheel.deltaMode === 1 ? 16 : wheel.deltaMode === 2 ? 400 : 1;
                const delta = (Math.abs(wheel.deltaY) >= Math.abs(wheel.deltaX) ? wheel.deltaY : wheel.deltaX) * unit;
                const now = performance.now();
                // A trackpad sends a burst of small deltas: gather them into one case per notch
                if (now - m.wheelAt > 220 || Math.sign(delta) !== Math.sign(m.wheelAcc)) m.wheelAcc = 0;
                m.wheelAt = now;
                m.wheelAcc += delta;
                if (Math.abs(m.wheelAcc) >= 50 && now - m.wheelStepAt > 80) {
                    store.browseCrate(wheelStep(store.crateIndex, m.wheelAcc, latest.current.items.length));
                    m.wheelAcc = 0;
                    m.wheelStepAt = now;
                }
            },
        },
        {
            target: element,
            eventOptions: { passive: false },
            drag: { filterTaps: true, threshold: 6 },
        }
    );

    // ── Pointer on the cases and tabs ───────────────────────────────────────
    const itemAt = (instanceId: number | undefined): number | null => {
        if (instanceId === undefined) return null;
        const slot = latest.current.layout.slots[instanceId];
        return slot ? slot.item : null;
    };

    const onCaseMove = (event: ThreeEvent<PointerEvent>) => {
        const store = useRoomStore.getState();
        if (store.focus !== "crate" || motion.current.drag) return;
        event.stopPropagation();
        const index = itemAt(event.instanceId);
        if (index === null) return;
        store.setHovered(latest.current.items[index].slug);
        setCursor(element, "pointer");
    };

    const onCaseOut = () => {
        const store = useRoomStore.getState();
        if (store.hoveredId && latest.current.items.some((item) => item.slug === store.hoveredId)) store.setHovered(null);
        setCursor(element, "");
    };

    const onCaseClick = (event: ThreeEvent<MouseEvent>) => {
        event.stopPropagation();
        if (event.delta > 6) return;
        const store = useRoomStore.getState();
        if (store.focus === "inspect") return;
        if (store.focus !== "crate") {
            store.goTo("crate");
            return;
        }
        const index = itemAt(event.instanceId);
        if (index === null) return;
        // The front case lifts out; any other flips the crate to it first
        if (index === store.crateIndex) store.inspect(latest.current.items[index].slug);
        else store.browseCrate(index);
    };

    const onTabClick = (event: ThreeEvent<MouseEvent>) => {
        event.stopPropagation();
        if (event.delta > 6 || event.instanceId === undefined) return;
        const store = useRoomStore.getState();
        const divider = latest.current.layout.dividers[Math.floor(event.instanceId / 2)];
        if (!divider) return;
        if (store.focus !== "crate") store.goTo("crate");
        store.jumpToSection(divider.section.id);
    };

    if (items.length === 0) return null;
    const crateLabel = `Dig the crate · ${items.length} release${items.length === 1 ? "" : "s"}`;

    return (
        <>
            <group ref={group} position={ANCHORS.crate} rotation={[0, CRATE_YAW, 0]}>
                {assets.box && <mesh geometry={assets.box} material={assets.cardboard} raycast={() => null} />}
                <instancedMesh
                    ref={flapMesh}
                    args={[assets.flap, assets.cardboard, 3]}
                    raycast={() => null}
                    frustumCulled={false}
                />
                <instancedMesh
                    key={`dividers-${layout.dividers.length}`}
                    ref={dividerMesh}
                    args={[assets.divider, assets.dividerMaterial, layout.dividers.length * 2]}
                    onClick={onTabClick}
                />
                <instancedMesh
                    key={`bodies-${layout.slots.length}`}
                    ref={bodies}
                    args={[assets.body, assets.bodyMaterial, layout.slots.length]}
                    onPointerMove={onCaseMove}
                    onPointerOut={onCaseOut}
                    onClick={onCaseClick}
                />
                {covers && (
                    <instancedMesh
                        key={`covers-${items.length}`}
                        ref={coverMesh}
                        args={[covers.geometry, covers.material, items.length]}
                        raycast={() => null}
                    />
                )}
                {/* Wheel counts only while the pointer is over the crate */}
                <mesh
                    visible={false}
                    position={[0, 0.16, 0]}
                    onPointerOver={() => (motion.current.overCrate = true)}
                    onPointerOut={() => (motion.current.overCrate = false)}
                >
                    <boxGeometry args={[OUTER_WIDTH + 0.2, 0.4, layout.outerLength + 0.2]} />
                </mesh>
                {focus !== "crate" && focus !== "inspect" && (
                    <Hotspot
                        id="crate"
                        label={crateLabel}
                        position={[0, 0.15, 0]}
                        size={[OUTER_WIDTH + 0.08, 0.34, layout.outerLength + 0.08]}
                        labelOffset={[0, 0.3, 0]}
                        onSelect={() => useRoomStore.getState().goTo("crate")}
                    />
                )}
            </group>
            {hero &&
                (hero.item.kind === "tape" ? (
                    <Cassette key={hero.item.slug} item={hero.item} from={hero.from} leaving={hero.leaving} onReturned={onReturned} />
                ) : (
                    <JewelCase key={hero.item.slug} item={hero.item} from={hero.from} leaving={hero.leaving} onReturned={onReturned} />
                ))}
        </>
    );
}

/** Write every instance for the current browse position, hover lifts, flap angle and the hidden (lifted) case */
function writeInstances(
    layout: CrateLayout,
    items: ReadonlyArray<CrateItem>,
    m: { s: number; lifts: Float32Array; flap: number; hidden: number },
    bodies: InstancedMesh,
    covers: InstancedMesh | null,
    dividers: InstancedMesh | null,
    flaps: InstancedMesh | null
): void {
    layout.slots.forEach((slot, index) => {
        const item = items[slot.item];
        if (!item) return;
        if (slot.copy === 0 && slot.item === m.hidden) {
            bodies.setMatrixAt(index, HIDDEN);
            return;
        }
        const size = CASE_SIZES[item.kind];
        const lift = slot.copy === 0 ? m.lifts[slot.item] * HOVER_LIFT : 0;
        slotPose(layout, slot, item, m.s, lift, _pose);
        bodies.setMatrixAt(index, _matrix.copy(_pose).multiply(_step.makeScale(size.width, size.height, size.depth)));
    });
    bodies.instanceMatrix.needsUpdate = true;
    bodies.computeBoundingSphere();

    if (covers) {
        items.forEach((item, index) => {
            // With the front copy lifted out, the stock copy behind it shows its cover
            const hidden = index === m.hidden;
            const slotIndex = hidden ? layout.second[index] : layout.front[index];
            if (hidden && slotIndex === layout.front[index]) {
                covers.setMatrixAt(index, HIDDEN);
                return;
            }
            const slot = layout.slots[slotIndex];
            const size = CASE_SIZES[item.kind];
            const face = FACE_SIZES[item.kind];
            const lift = slot.copy === 0 ? m.lifts[index] * HOVER_LIFT : 0;
            slotPose(layout, slot, item, m.s, lift, _pose);
            _matrix
                .copy(_pose)
                .multiply(_step.makeTranslation(face.x, 0, size.depth / 2 + 0.0006))
                .multiply(_step.makeScale(face.width, face.height, 1));
            covers.setMatrixAt(index, _matrix);
        });
        covers.instanceMatrix.needsUpdate = true;
        covers.computeBoundingSphere();
    }

    if (dividers) {
        layout.dividers.forEach((divider, index) => {
            const z = layout.zFront - (divider.row - GAP * flipAmount(divider.at, m.s));
            _euler.set(-lean(divider.at, m.s, 1.5, DIVIDER_LEAN), 0, 0, "YXZ");
            _matrix
                .compose(_pos.set(LANE_X[divider.lane], WALL, z), _quat.setFromEuler(_euler), _one)
                .multiply(_step.makeTranslation(0, DIVIDER_HEIGHT / 2, 0))
                .multiply(_step.makeScale(DIVIDER_WIDTH, DIVIDER_HEIGHT, 1));
            dividers.setMatrixAt(index * 2, _matrix);
            dividers.setMatrixAt(index * 2 + 1, _matrix.multiply(_step.makeRotationY(Math.PI)));
        });
        dividers.instanceMatrix.needsUpdate = true;
        dividers.computeBoundingSphere();
    }

    if (flaps) {
        // Side flaps droop outward at rest and lift when the crate is hovered; the back flap stands up
        const droop = 0.5 - 0.75 * m.flap;
        const back = 0.95 + 0.3 * m.flap;
        const half = layout.outerLength / 2;
        const sides: Array<[number, number]> = [
            [OUTER_WIDTH / 2, 0],
            [-OUTER_WIDTH / 2, Math.PI],
        ];
        sides.forEach(([x, turn], index) => {
            _euler.set(0, turn, -droop, "YXZ");
            _matrix
                .compose(_pos.set(x, WALL_HEIGHT, 0), _quat.setFromEuler(_euler), _one)
                .multiply(_step.makeScale(OUTER_WIDTH / 2 - 0.004, 1, layout.outerLength - 0.006));
            flaps.setMatrixAt(index, _matrix);
        });
        _euler.set(0, Math.PI / 2, back, "YXZ");
        _matrix
            .compose(_pos.set(0, WALL_HEIGHT, -half), _quat.setFromEuler(_euler), _one)
            .multiply(_step.makeScale(OUTER_WIDTH / 2 - 0.004, 1, OUTER_WIDTH - 0.004));
        flaps.setMatrixAt(2, _matrix);
        flaps.instanceMatrix.needsUpdate = true;
    }
}
