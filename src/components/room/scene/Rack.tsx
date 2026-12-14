"use client";
"use no memo";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useFrame, useThree, type ThreeEvent } from "@react-three/fiber";
import { Html } from "./Html";
import { useGesture } from "@use-gesture/react";
import {
    BoxGeometry,
    Euler,
    Group,
    InstancedBufferAttribute,
    InstancedMesh,
    Matrix4,
    MeshBasicMaterial,
    PerspectiveCamera,
    Quaternion,
    Sphere,
    Vector3,
    type Mesh,
    type ShaderMaterial,
} from "three";
import {
    BROWSE_SIDE_ANGLE,
    BUNCHED_SIDE_ANGLE,
    END_VIEW,
    FRAME_ASPECT,
    carouselLayout,
    garmentForm,
    nearestAngle,
    nearestIndex,
    squashFor,
    yawToward,
    type GarmentForm,
} from "@/lib/room/garment-rail";
import { GARMENT_SHAPES } from "@/lib/room/garment-shapes";
import type { RoomColourShots } from "@/lib/room/garment-shots";
import type { RoomGarment } from "@/lib/room/rack";
import type { QualityTier } from "@/lib/room/tier";
import { DESKTOP_STATIONS, RACK_RAIL, ROOM, ZONE_BOXES, boxCentre, clamp, type Vec3 } from "@/lib/room/stations";
import { createRackLight } from "../materials/garment-cloth";
import { createGarmentGeometry, createGarmentMaterial, createShadowGeometry, createShadowMaterial, garmentGrid } from "../materials/garment-inflate";
import { createGrainTexture, createPropMaterial } from "../materials/garment-props";
import { useRoomStore } from "../store";
import { railColour } from "../textures/garment-images";
import { createRailTextures, sampleShape, type RailTextures } from "../textures/garment-stream";
import { buildTagAtlas, TAG_SIZE, type TagAtlas } from "../textures/tag-atlas";
import { GarmentBay } from "./GarmentBay";
import { GarmentCloseup, type CloseupState } from "./GarmentCloseup";
import { HOOK_SHIFT, hangerSetGeometry } from "./HangerParts";
import { Hotspot } from "./Hotspot";
import { noRaycast } from "./Lights";
import { setContinuous } from "./Ticker";

/**
 * The clothing rail: every Printful garment on a light wooden hanger with a chrome hook, riding
 * a steel cable in front of a whitewashed display bay (GarmentBay), each with a kraft price
 * tag on a string at its neck showing its real price range. After a premium shop app's wire
 * rail: the garments hang side-on, about 70° from facing you, so you see their depth; the row
 * slides along the cable past a camera that stays square on to the bay (lib/room/garment-rail
 * carouselLayout: the one in focus at the middle, three either side spaced out, the rest
 * bunched toward the cable's ends the way a full rail bunches).
 *
 * The garments are the merch renders given volume (materials/garment-inflate: two sheets
 * lifted apart by each garment's shape field), shaded by their own photographs, with soft
 * shadows on the wall behind (one instanced quad each). Pictures stream (textures/garment-
 * stream): every garment's 256 px render from the start, the 720 px render for the ones near
 * the middle (a handful of layers, reused), and the picked one's 1440 px front and back
 * (GarmentCloseup).
 *
 * Motion, all springs on the frame's own clock (no frames at rest; reduced motion cuts):
 *  - Browse: drag or swipe the row (with a flick), the wheel over the rail, ←/→: the focus
 *    spring slides the row; every garment swings on its hook from its own acceleration along
 *    the cable (a damped pendulum that settles in about a second and a half), twists a little
 *    with the swing and its hem lags. Hover turns a garment toward you.
 *  - Tap (or Enter): it swings round to face you (a spring with a little overshoot) and its
 *    neighbours part. Tap again: the camera pushes in (stations rack-closeup), the others fade,
 *    and the card opens (hud/GarmentPanel). Drag it there to turn it round on its hook through
 *    its side to the back, snapping to front or back. Esc steps back out a level at a time.
 *
 * Draw calls: the bay's wall and its steel (2), the shadows (1), the garments in two
 * instanced meshes (near, finely gridded, and the bunch, coarse), the hangers with their hooks
 * (1), the tags (1), and the close-up (1).
 */

/** The camera the garments turn toward: the rack station's (portrait phones look along the same line from further back) */
const CAMERA: Vec3 = DESKTOP_STATIONS.rack.position;
/** The bay's light for the wood, chrome and tags: from up in front, where the room's light comes from */
const KEY_LIGHT: Vec3 = [-3.0, 2.75, RACK_RAIL.bayZ + 0.4];
const HIDDEN = new Matrix4().makeScale(0, 0, 0);
/** The wall the shadows fall on, and the way the light throws them (down and a little to the right) */
const SHADOW_WALL_X = ROOM.min[0] + 0.006;
const SHADOW_DROP = 0.36;
const SHADOW_SIDE = -0.1;
/** Radians of turn per pixel dragged close up (a half turn over ~300 px) */
const TURN_PER_PX = Math.PI / 300;
/** Without a picture of the back, a garment turns no further than this */
const TURN_LIMIT = 1.0;
/** A static bound round the whole rail, for culling the instanced meshes */
const RAIL_SPHERE = new Sphere(new Vector3(RACK_RAIL.x, 1.25, (RACK_RAIL.zFrom + RACK_RAIL.zTo) / 2), 2.6);
/** Pendulum: effective length, damping, and how much of the hook's acceleration reaches the garment */
const SWING_LENGTH = 0.38;
/** Settles a swing in about two seconds (a hem's last millimetre of sway isn't worth a frame) */
const SWING_DAMPING = 3.0;
const SWING_DRIVE = 0.3;
const SWING_LIMIT = 0.22;
const GRAVITY = 9.81;

const _m = new Matrix4();
const _n = new Matrix4();
const _a = new Matrix4();
const _q = new Quaternion();
const _e = new Euler(0, 0, 0, "XYZ");
const _p = new Vector3();
const _s = new Vector3();
const _one = new Vector3(1, 1, 1);

function setCursor(element: HTMLElement, cursor: string): void {
    if (element.style.cursor !== cursor) element.style.cursor = cursor;
}

const BLOCKING_TARGETS = "button, a, input, select, textarea, label, [role='dialog'], [data-room-ui]";
function blocked(target: EventTarget | null): boolean {
    return target instanceof Element && target.closest(BLOCKING_TARGETS) !== null;
}

/** Framerate-independent approach */
function damp(current: number, target: number, lambda: number, dt: number): number {
    return current + (target - current) * (1 - Math.exp(-lambda * dt));
}

/** The angle nearest `from` that shows `side` (front: even multiples of π, back: odd) */
function sideAngle(from: number, side: "front" | "back"): number {
    const parity = side === "back" ? 1 : 0;
    let k = Math.round(from / Math.PI);
    if (Math.abs(k % 2) !== parity) k += from / Math.PI >= k ? 1 : -1;
    return k * Math.PI;
}

/** The hook frame: hook top at (x, y, z), swung `swing` about the world x axis (along the wall), turned `yaw` */
function hookFrame(x: number, y: number, z: number, yaw: number, swing: number, out: Matrix4): Matrix4 {
    _e.set(swing, yaw, 0, "XYZ");
    _q.setFromEuler(_e);
    return out.compose(_p.set(x, y, z), _q, _one);
}

interface Motion {
    count: number;
    z: Float32Array;
    zV: Float32Array;
    y: Float32Array;
    yaw: Float32Array;
    yawV: Float32Array;
    swing: Float32Array;
    swingV: Float32Array;
    squash: Float32Array;
    opacity: Float32Array;
    mix: Float32Array;
    focus: number;
    focusV: number;
    parting: number;
    partingV: number;
    turn: number;
    turnV: number;
    turnDrag: { start: number } | null;
    pickedId: number | null;
    drag: { start: number; last: number } | null;
    dragMode: "rail" | "turn" | null;
    overRack: boolean;
    wheelAcc: number;
    wheelAt: number;
    wheelStepAt: number;
    initialised: boolean;
    /** The hero was asked to go (it's back in the row and its wipe is done) */
    heroLeaving: boolean;
}

function newMotion(count: number): Motion {
    return {
        count,
        z: new Float32Array(count),
        zV: new Float32Array(count),
        y: new Float32Array(count),
        yaw: new Float32Array(count),
        yawV: new Float32Array(count),
        swing: new Float32Array(count),
        swingV: new Float32Array(count),
        squash: new Float32Array(count).fill(1),
        opacity: new Float32Array(count),
        mix: new Float32Array(count),
        focus: 0,
        focusV: 0,
        parting: 0,
        partingV: 0,
        turn: 0,
        turnV: 0,
        turnDrag: null,
        pickedId: null,
        drag: null,
        dragMode: null,
        overRack: false,
        wheelAcc: 0,
        wheelAt: 0,
        wheelStepAt: 0,
        initialised: false,
        heroLeaving: false,
    };
}

/** A damped spring step: returns [value, velocity] */
function spring(value: number, velocity: number, target: number, omega: number, zeta: number, dt: number): [number, number] {
    const accel = omega * omega * (target - value) - 2 * zeta * omega * velocity;
    const v = velocity + accel * dt;
    return [value + v * dt, v];
}

interface ClothBuffers {
    formA: InstancedBufferAttribute;
    formB: InstancedBufferAttribute;
    motion: InstancedBufferAttribute;
    tex: InstancedBufferAttribute;
}

function clothBuffers(count: number): ClothBuffers {
    const n = Math.max(1, count);
    return {
        formA: new InstancedBufferAttribute(new Float32Array(n * 4), 4),
        formB: new InstancedBufferAttribute(new Float32Array(n * 4), 4),
        motion: new InstancedBufferAttribute(new Float32Array(n * 4), 4),
        tex: new InstancedBufferAttribute(new Float32Array(n * 4), 4),
    };
}

/**
 * How many garments near the middle get a sharp 720 px layer: 9 on a desktop at Mid and High,
 * 6 on Low, 4 on a phone (it frames about three across), none on a Low phone (its DPR 1 render
 * of a 390 px screen shows a garment at about the 256 px atlas's own size)
 */
function sharpSlots(tier: QualityTier, isPhone: boolean): number {
    if (isPhone) return tier === "low" ? 0 : 4;
    return tier === "low" ? 6 : 9;
}

/** How long the sharp garment layers outlive a visit to the rack */
const SHARP_RELEASE_MS = 15_000;

export function Rack() {
    const merch = useRoomStore((state) => state.merch);
    const station = useRoomStore((state) => state.station);
    const tier = useRoomStore((state) => state.tier);
    const isPhone = useRoomStore((state) => state.isPhone);
    const productId = useRoomStore((state) => state.rack.productId);
    const phase = useRoomStore((state) => state.rack.phase);
    const color = useRoomStore((state) => state.rack.color);
    const hoveredId = useRoomStore((state) => state.hoveredId);
    const inspecting = useRoomStore((state) => state.inspectSlug !== null);
    const railCount = useRoomStore((state) => state.rail.length);
    const gl = useThree((state) => state.gl);
    const camera = useThree((state) => state.camera);
    const invalidate = useThree((state) => state.invalidate);
    const connected = useThree((state) => state.events.connected) as HTMLElement | undefined;
    const element = connected ?? gl.domElement;

    const items: RoomGarment[] = useMemo(() => merch?.garments ?? [], [merch]);
    const forms: GarmentForm[] = useMemo(() => items.map((item) => garmentForm(item, GARMENT_SHAPES[item.id])), [items]);
    const here = station === "rack";
    const anisotropy = Math.min(tier === "low" ? 4 : 8, gl.capabilities.getMaxAnisotropy());

    // ── Light, materials and shared geometry ───────────────────────────────────
    const light = useMemo(() => {
        const rackLight = createRackLight(KEY_LIGHT, 1.35);
        rackLight.keyColor.value.setRGB(1.0, 0.96, 0.9);
        rackLight.sky.value.setRGB(0.62, 0.62, 0.6);
        rackLight.ground.value.setRGB(0.34, 0.32, 0.3);
        return rackLight;
    }, []);
    const shared = useMemo(() => {
        const grain = createGrainTexture();
        const [nearColumns, nearRows] = garmentGrid(tier, "near");
        const [farColumns, farRows] = garmentGrid(tier, "far");
        return {
            grain,
            near: createGarmentGeometry(nearColumns, nearRows),
            nearGrid: nearColumns,
            far: createGarmentGeometry(farColumns, farRows),
            farGrid: farColumns,
            hangers: hangerSetGeometry(tier === "low"),
            shadow: createShadowGeometry(),
            hit: new BoxGeometry(1, 1, 1),
            hitMaterial: new MeshBasicMaterial({ visible: false }),
        };
    }, [tier]);
    useEffect(
        () => () => {
            shared.grain.dispose();
            shared.near.dispose();
            shared.far.dispose();
            shared.hangers.dispose();
            shared.shadow.dispose();
            shared.hit.dispose();
            shared.hitMaterial.dispose();
        },
        [shared]
    );

    // ── The pictures ─────────────────────────────────────────────────────────
    const [textures, setTextures] = useState<RailTextures | null>(null);
    const texturesRef = useRef<RailTextures | null>(null);
    const motion = useRef<Motion>(newMotion(0));
    /** Each garment's price tag offset from its chest, measured from its shape once that lands */
    const tagZ = useRef<Float32Array>(new Float32Array(0));
    useEffect(() => {
        if (items.length === 0) return;
        const slots = sharpSlots(tier, isPhone);
        const built = createRailTextures(
            items.map((item) => {
                const colour = item.colours.find((c) => c.name === railColour(item)) as RoomColourShots | undefined;
                return { id: item.id, atlas: colour?.atlas ?? null, front: colour?.front ?? null, shape: GARMENT_SHAPES[item.id]?.shape ?? null };
            }),
            { slots, anisotropy, onChange: () => invalidate() }
        );
        texturesRef.current = built;
        let live = true;
        // Handed to React on the next tick (the loads have already started)
        queueMicrotask(() => {
            if (live) setTextures(built);
        });
        return () => {
            live = false;
            texturesRef.current = null;
            setTextures(null);
            built.dispose();
        };
    }, [items, tier, isPhone, anisotropy, invalidate]);

    // The sharp layers are for the rack itself: a while after the visitor leaves, give them back
    // (about 20 MB of GPU memory on Mid and High); the first frame back at the rack asks again
    useEffect(() => {
        if (here || !textures) return;
        const timer = window.setTimeout(() => {
            textures.releaseSharp();
            // (asleep, nothing is drawn: the next frame after waking draws without them. A room that
            // fell asleep before this timer, a phone at New releases, drew a frame here: the idle rule)
            if (!useRoomStore.getState().asleep) invalidate();
        }, SHARP_RELEASE_MS);
        return () => window.clearTimeout(timer);
    }, [here, textures, invalidate]);

    const materials = useMemo(() => {
        if (!textures) return null;
        const options = { hero: false, coverage: tier !== "low", atlas: textures.atlas, sharp: textures.sharpUniform, shape: textures.shape };
        return {
            near: createGarmentMaterial({ ...options, grid: shared.nearGrid }),
            far: createGarmentMaterial({ ...options, grid: shared.farGrid }),
            shadow: createShadowMaterial(textures.shape),
        };
    }, [textures, shared, tier]);
    useEffect(
        () => () => {
            materials?.near.dispose();
            materials?.far.dispose();
            materials?.shadow.dispose();
        },
        [materials]
    );

    // Per-instance data for the two cloth meshes and the shadows, sized to the product list
    // The tags: Printful's price range, as given
    // (a Low phone shows a card about 25 px wide: its smaller cells keep it inside Low's phone budget)
    const tagScale = tier === "low" && isPhone ? 0.45 : tier === "low" || isPhone ? 0.6 : 1;
    const tags = useMemo<TagAtlas | null>(
        () => (items.length ? buildTagAtlas(items.map((item) => ({ id: item.id, name: item.shortName, price: item.priceRange })), tagScale) : null),
        [items, tagScale]
    );
    const buffers = useMemo(
        () => ({
            near: clothBuffers(items.length),
            far: clothBuffers(items.length),
            shadow: new InstancedBufferAttribute(new Float32Array(Math.max(1, items.length) * 2), 2),
            tag: new InstancedBufferAttribute(new Float32Array(Math.max(1, items.length) * 4), 4),
            tagSide: new InstancedBufferAttribute(new Float32Array(Math.max(1, items.length) * 2).fill(1), 2),
        }),
        [items]
    );
    // The frame loop writes into these through a ref (they're replaced with the product list)
    const buffersRef = useRef(buffers);
    useEffect(() => {
        buffersRef.current = buffers;
    }, [buffers]);
    const geometries = useMemo(() => {
        const near = shared.near.clone();
        const far = shared.far.clone();
        for (const [geometry, b] of [
            [near, buffers.near],
            [far, buffers.far],
        ] as const) {
            geometry.setAttribute("aFormA", b.formA);
            geometry.setAttribute("aFormB", b.formB);
            geometry.setAttribute("aMotion", b.motion);
            geometry.setAttribute("aTex", b.tex);
        }
        const shadow = shared.shadow.clone();
        shadow.setAttribute("aShadow", buffers.shadow);
        const hangers = shared.hangers.clone();
        const spans = new Float32Array(Math.max(1, items.length) * 2);
        forms.forEach((form, index) => spans.set([form.span, form.clips ? 2 : 1], index * 2));
        hangers.setAttribute("aHanger", new InstancedBufferAttribute(spans, 2));
        const cells = new Float32Array(Math.max(1, items.length) * 4);
        items.forEach((item, index) => cells.set(tags?.rects.get(item.id) ?? [0, 0, 0, 0], index * 4));
        hangers.setAttribute("aCell", new InstancedBufferAttribute(cells, 4));
        hangers.setAttribute("aTag", buffers.tag);
        hangers.setAttribute("aTagSide", buffers.tagSide);
        return { near, far, shadow, hangers };
    }, [shared, buffers, items, forms, tags]);
    useEffect(
        () => () => {
            geometries.near.dispose();
            geometries.far.dispose();
            geometries.shadow.dispose();
            geometries.hangers.dispose();
        },
        [geometries]
    );

    // The hangers, hooks and tags: one instanced draw on the rack's prop shader
    const wood = useMemo(
        () =>
            createPropMaterial({
                kind: "hanger",
                light,
                grain: shared.grain,
                hookShift: HOOK_SHIFT,
                tagMap: tags?.texture,
                tagBack: tags?.back,
                tagString: tags?.string,
            }),
        [light, shared, tags]
    );
    useEffect(
        () => () => {
            tags?.dispose();
            wood.dispose();
        },
        [tags, wood]
    );

    // ── Meshes ───────────────────────────────────────────────────────────────
    const nearMesh = useRef<InstancedMesh>(null);
    const farMesh = useRef<InstancedMesh>(null);
    const shadowMesh = useRef<InstancedMesh>(null);
    const hangerMesh = useRef<InstancedMesh>(null);
    const hitMesh = useRef<InstancedMesh>(null);
    const label = useRef<Group>(null);

    // Fresh motion whenever the product list changes
    useEffect(() => {
        motion.current = newMotion(items.length);
        tagZ.current = new Float32Array(items.length).fill(-1);
        invalidate();
    }, [items, invalidate]);

    // ── The close-up ───────────────────────────────────────────────────────────
    const picked = here && productId !== null && phase !== "browse" && items.some((item) => item.id === productId) ? productId : null;
    const [heroId, setHeroId] = useState<number | null>(null);
    const hero = useRef<{ id: number | null; mesh: Mesh | null; state: CloseupState }>({ id: null, mesh: null, state: { ready: false, hasBack: false, wiping: false } });
    if (picked !== null && heroId !== picked) setHeroId(picked);
    useEffect(() => {
        if (picked !== null) motion.current.heroLeaving = false;
        invalidate();
    }, [picked, invalidate]);
    const heroItem = heroId === null ? null : (items.find((item) => item.id === heroId) ?? null);
    const heroIndex = heroItem ? items.indexOf(heroItem) : -1;
    const heroColor = heroItem ? (picked === heroItem.id ? color : railColour(heroItem)) : null;
    const getHeroShape = useCallback(() => (heroId !== null ? (texturesRef.current?.shapeOf(heroId) ?? null) : null), [heroId]);
    const onHeroMesh = useCallback(
        (mesh: Mesh | null) => {
            hero.current.mesh = mesh;
            invalidate();
        },
        [invalidate]
    );
    const onHeroState = useCallback(
        (state: CloseupState) => {
            hero.current.state = state;
            invalidate();
        },
        [invalidate]
    );
    useEffect(() => {
        hero.current.id = heroId;
        if (heroId === null) hero.current.state = { ready: false, hasBack: false, wiping: false };
    }, [heroId]);

    // Wake the frame loop on anything that moves the rail
    useEffect(
        () =>
            useRoomStore.subscribe((state, previous) => {
                if (
                    state.rail !== previous.rail ||
                    state.rack !== previous.rack ||
                    state.hoveredId !== previous.hoveredId ||
                    state.station !== previous.station ||
                    state.focus !== previous.focus ||
                    state.reducedMotion !== previous.reducedMotion
                ) {
                    invalidate();
                }
                if (state.focus !== previous.focus && (previous.focus === "rack" || previous.focus === "garment")) setCursor(element, "");
            }),
        [invalidate, element]
    );

    // The rail's order, recomputed only when the rail changes
    const orderCache = useRef<{ rail: RoomGarment[] | null; order: Map<number, number> }>({ rail: null, order: new Map() });

    // ── Per frame ────────────────────────────────────────────────────────────
    useFrame((_, delta) => {
        const m = motion.current;
        const count = items.length;
        const tex = texturesRef.current;
        const buffers = buffersRef.current;
        if (count === 0 || m.count !== count || !tex) return;
        const store = useRoomStore.getState();
        const dt = Math.min(delta, 1 / 20);
        const reduced = store.reducedMotion;
        const rail = store.rail;
        const atRack = store.station === "rack";
        const phase = store.rack.phase;
        if (orderCache.current.rail !== rail) {
            const order = new Map<number, number>();
            rail.forEach((garment, index) => order.set(garment.id, index));
            orderCache.current = { rail, order };
        }
        const order = orderCache.current.order;
        const railLength = rail.length;
        const pickedId = atRack && store.rack.productId !== null && phase !== "browse" && order.has(store.rack.productId) ? store.rack.productId : null;
        const pickedIndex = pickedId === null ? null : (order.get(pickedId) ?? null);
        const closeup = pickedId !== null && phase === "closeup";
        let moving = false;
        const snap = reduced || !m.initialised;

        // The row: the focus slides to the garment you're on (or the one you picked)
        const focusTarget = pickedIndex ?? clamp(store.rack.browseIndex, 0, Math.max(0, railLength - 1));
        if (m.drag) moving = true;
        else if (snap) {
            if (m.focus !== focusTarget) moving = true;
            m.focus = focusTarget;
            m.focusV = 0;
        } else if (Math.abs(m.focus - focusTarget) > 1e-4 || Math.abs(m.focusV) > 1e-3) {
            [m.focus, m.focusV] = spring(m.focus, m.focusV, focusTarget, 9.5, 0.9, dt);
            moving = true;
        } else {
            m.focus = focusTarget;
            m.focusV = 0;
        }
        const partTarget = pickedIndex !== null ? 1 : 0;
        if (snap) {
            if (m.parting !== partTarget) moving = true;
            m.parting = partTarget;
            m.partingV = 0;
        } else if (Math.abs(m.parting - partTarget) > 1e-4 || Math.abs(m.partingV) > 1e-3) {
            [m.parting, m.partingV] = spring(m.parting, m.partingV, partTarget, 11, 0.8, dt);
            moving = true;
        } else {
            m.parting = partTarget;
            m.partingV = 0;
        }
        // Near an end the row stops about a garment in from the edge of the view (narrower on a phone)
        const lens = camera as PerspectiveCamera;
        const halfView = Math.abs(lens.position.x - RACK_RAIL.x) * Math.tan(((lens.fov ?? 40) * Math.PI) / 360) * (lens.aspect || 1.6);
        const endView = clamp(halfView / RACK_RAIL.pitch - 0.8, 0, END_VIEW);
        const layout = railLength
            ? carouselLayout(railLength, m.focus, { picked: pickedIndex, parting: Math.max(0, m.parting), endStop: 1 - clamp(m.parting, 0, 1), endView })
            : [];

        // The close-up turn: front or back, the short way; no back picture, no turning past the side
        if (pickedId !== m.pickedId) {
            m.pickedId = pickedId;
            m.turn = 0;
            m.turnV = 0;
            m.turnDrag = null;
        }
        const heroUp = hero.current.mesh !== null && hero.current.state.ready && hero.current.id !== null;
        const canTurn = closeup && heroUp && hero.current.id === pickedId && hero.current.state.hasBack;
        if (closeup && store.rack.side === "back") {
            // A colour with no picture of its back stays on its front (the card offers no back view for it)
            const item = items.find((garment) => garment.id === pickedId);
            const colour = item?.colours.find((c) => c.name === store.rack.color) ?? item?.colours[0];
            if (item && !colour?.back) store.setRackSide("front");
        }
        if (!m.turnDrag) {
            const want = closeup && canTurn ? store.rack.side : "front";
            const target = sideAngle(m.turn, want);
            if (snap || !closeup) {
                if (m.turn !== target && closeup) moving = true;
                if (snap) {
                    m.turn = target;
                    m.turnV = 0;
                }
            }
            if (!snap) {
                if (Math.abs(m.turn - target) > 1e-4 || Math.abs(m.turnV) > 1e-3) {
                    [m.turn, m.turnV] = spring(m.turn, m.turnV, target, 10, 0.55, dt);
                    moving = true;
                } else {
                    m.turn = target;
                    m.turnV = 0;
                }
            }
        } else moving = true;

        // ── Each garment ──
        const hovered = atRack && !m.drag ? store.hoveredId : null;
        const browseFocusId = atRack && phase === "browse" && store.focus === "rack" ? (rail[store.rack.browseIndex]?.id ?? null) : null;
        const steps = Math.max(1, Math.ceil(dt / (1 / 120)));
        const h = dt / steps;
        for (let i = 0; i < count; i++) {
            const item = items[i];
            const form = forms[i];
            const slotIndex = order.get(item.id);
            const onRail = slotIndex !== undefined;
            const slot = onRail ? layout[slotIndex] : null;
            const isPicked = item.id === pickedId;
            const isHovered = hovered === `garment:${item.id}` && !isPicked;
            const tz = slot ? slot.z : m.z[i];
            const ty = slot ? slot.y : m.y[i];
            const open = slot ? slot.open : 0;
            const facing = yawToward([RACK_RAIL.x, ty, tz], CAMERA);
            const side = BUNCHED_SIDE_ANGLE + (BROWSE_SIDE_ANGLE - BUNCHED_SIDE_ANGLE) * open - (isHovered ? 0.34 : browseFocusId === item.id ? 0.12 : 0);
            let tyaw = isPicked ? facing + (closeup ? m.turn : 0) : facing - side;
            const depth = form.thickness * (1 + form.backRatio);
            const tSquash = isPicked ? 1 : slot ? squashFor(slot.gap, depth) : 1;
            const shown = onRail && tex.ready.has(item.id) && !(closeup && !isPicked);
            const tOpacity = shown ? 1 : 0;
            const tMix = tex.sharpSlot(item.id) >= 0 ? 1 : 0;

            if (snap) {
                // Not an exact compare: the targets come off the camera's pose, which wobbles in
                // the last float bits from frame to frame, and under reduced motion that alone
                // kept the rack (and so the whole room) drawing every frame
                if (Math.abs(m.z[i] - tz) > 1e-6 || Math.abs(m.yaw[i] - tyaw) > 1e-6) moving = true;
                m.z[i] = tz;
                m.zV[i] = 0;
                m.y[i] = ty;
                m.yaw[i] = tyaw;
                m.yawV[i] = 0;
                m.swing[i] = 0;
                m.swingV[i] = 0;
                m.squash[i] = tSquash;
                if (reduced) {
                    m.opacity[i] = tOpacity;
                    m.mix[i] = tMix;
                } else {
                    // The first frames: pictures still fade in as they land
                    m.opacity[i] = damp(m.opacity[i], tOpacity, 9, dt);
                    m.mix[i] = damp(m.mix[i], tMix, 10, dt);
                    if (Math.abs(m.opacity[i] - tOpacity) > 2e-3 || Math.abs(m.mix[i] - tMix) > 2e-3) moving = true;
                }
                continue;
            }
            tyaw = nearestAngle(tyaw, m.yaw[i]);
            const zeta = isPicked ? 0.42 : 0.62;
            const omega = isPicked ? 9.5 : 10;
            const omegaZ = 17;
            for (let k = 0; k < steps; k++) {
                // Along the cable: a stiff spring after the row, whose acceleration swings the garment
                const az = omegaZ * omegaZ * (tz - m.z[i]) - 2 * omegaZ * m.zV[i];
                m.zV[i] += az * h;
                m.z[i] += m.zV[i] * h;
                const theta = m.swing[i];
                const swingAccel = (SWING_DRIVE * az * Math.cos(theta) - GRAVITY * Math.sin(theta)) / SWING_LENGTH - SWING_DAMPING * m.swingV[i];
                m.swingV[i] += swingAccel * h;
                m.swing[i] = clamp(m.swing[i] + m.swingV[i] * h, -SWING_LIMIT, SWING_LIMIT);
                const ay = omega * omega * (tyaw - m.yaw[i]) - 2 * zeta * omega * m.yawV[i];
                m.yawV[i] += ay * h;
                m.yaw[i] += m.yawV[i] * h;
            }
            if (isPicked && m.turnDrag) {
                m.yaw[i] = tyaw;
                m.yawV[i] = 0;
            }
            m.y[i] = damp(m.y[i], ty, 14, dt);
            m.squash[i] = damp(m.squash[i], tSquash, 9, dt);
            m.opacity[i] = damp(m.opacity[i], tOpacity, closeup ? 7 : 9, dt);
            m.mix[i] = damp(m.mix[i], tMix, 10, dt);
            const settled =
                Math.abs(m.z[i] - tz) < 2e-4 &&
                Math.abs(m.zV[i]) < 2e-3 &&
                Math.abs(m.swing[i]) < 2e-3 &&
                Math.abs(m.swingV[i]) < 1e-2 &&
                Math.abs(m.yaw[i] - tyaw) < 6e-4 &&
                Math.abs(m.yawV[i]) < 3e-3 &&
                Math.abs(m.y[i] - ty) < 2e-4 &&
                Math.abs(m.squash[i] - tSquash) < 2e-3 &&
                Math.abs(m.opacity[i] - tOpacity) < 2e-3 &&
                Math.abs(m.mix[i] - tMix) < 2e-3;
            if (settled) {
                m.z[i] = tz;
                m.zV[i] = 0;
                m.swing[i] = 0;
                m.swingV[i] = 0;
                m.yaw[i] = tyaw;
                m.yawV[i] = 0;
                m.y[i] = ty;
                m.squash[i] = tSquash;
                m.opacity[i] = tOpacity;
                m.mix[i] = tMix;
            } else moving = true;
        }
        if (layout.length) m.initialised = true;

        // The close-up leaves once it's back in the row and its colour has wiped back
        const heroId = hero.current.id;
        if (heroId !== null && heroId !== pickedId && !m.heroLeaving) {
            const i = items.findIndex((item) => item.id === heroId);
            const facing = i >= 0 ? yawToward([RACK_RAIL.x, m.y[i], m.z[i]], CAMERA) : 0;
            const back = i < 0 || Math.abs(nearestAngle(m.yaw[i], facing) - facing) > 0.9;
            if (back && !hero.current.state.wiping) {
                m.heroLeaving = true;
                setHeroId(null);
            } else moving = true;
        }

        // ── Sharp pictures for the ones near the middle, only at the rack (the overview and
        // the other zones see the rail far enough off for the 256 px atlas) ──
        if (railLength && atRack) {
            const wantIds: number[] = [];
            const centre = nearestIndex(m.focus, railLength);
            const slots = sharpSlots(tier, isPhone);
            for (let d = 0; d <= railLength && wantIds.length < slots; d++) {
                if (centre + d < railLength) wantIds.push(rail[centre + d].id);
                if (d > 0 && centre - d >= 0 && wantIds.length < slots) wantIds.push(rail[centre - d].id);
            }
            tex.want(wantIds);
        }

        // ── Write the instances ──
        const heroShown = heroUp && heroId !== null;
        const camPos = camera.position;
        const nearList: number[] = [];
        const farList: number[] = [];
        const distance = new Float32Array(count);
        let hoveredLabel: Vec3 | null = null;
        const shadowData = buffers.shadow.array as Float32Array;
        const tagData = buffers.tag.array as Float32Array;
        const tagSideData = buffers.tagSide.array as Float32Array;
        let shadows = 0;
        for (let i = 0; i < count; i++) {
            const item = items[i];
            const form = forms[i];
            const onRail = order.has(item.id);
            const visible = m.opacity[i] > 0.003;
            const isHero = heroShown && item.id === heroId;
            hookFrame(RACK_RAIL.x, m.y[i], m.z[i], m.yaw[i] + m.swing[i] * 0.35, m.swing[i], _m);
            if (isHero && hero.current.mesh) {
                hero.current.mesh.matrix.copy(_m);
                hero.current.mesh.matrixWorld.copy(_m);
            }
            const centreY = (form.top + form.bottom) / 2;
            _p.set(-HOOK_SHIFT, centreY, 0).applyMatrix4(_m);
            distance[i] = _p.distanceToSquared(camPos);
            // Off the sides of the view (the bunch toward the cable's ends): not drawn at all
            const onScreen = Math.abs(_s.copy(_p).project(camera).x) < 1.3 || item.id === pickedId;
            if (visible && !isHero && onScreen) {
                const slotIndex = order.get(item.id);
                const open = slotIndex !== undefined ? (Math.abs(slotIndex - m.focus) < 4.2 ? 1 : 0) : 0;
                // Every tier splits the rail: the open window (and anything picked or hovered) on
                // the near grid, the bunch on the coarse far grid (on Low one more draw call, for
                // about 20k fewer triangles in the overview, its tight budget)
                if (open || item.id === pickedId || hoveredId === `garment:${item.id}`) nearList.push(i);
                else farList.push(i);
            }

            // Hanger and hook, and the tag at its neck
            const hardware = onRail && (m.opacity[i] > 0.35 || isHero) && onScreen;
            hangerMesh.current?.setMatrixAt(i, hardware ? _m : HIDDEN);
            if (hardware) {
                if (tagZ.current[i] < 0) {
                    const shape = tex.shapeOf(item.id);
                    if (shape) {
                        // In front of the chest where the card hangs: the front sheet's depth there, plus a little
                        const height = form.width * FRAME_ASPECT;
                        const cardY = form.shoulderY - 0.012 - TAG_SIZE.string - TAG_SIZE.height * 0.5;
                        const v = 1 - (form.frameTop - cardY) / height;
                        let deepest = 0;
                        for (const dv of [-0.04, 0, 0.04]) deepest = Math.max(deepest, sampleShape(shape, 0.5, v + dv, 1));
                        tagZ.current[i] = form.thickness * Math.pow(deepest, 0.72) + 0.012;
                    }
                }
                const facing = yawToward([RACK_RAIL.x, m.y[i], m.z[i]], CAMERA);
                const turnToCamera = clamp(nearestAngle(facing, m.yaw[i]) - m.yaw[i], -1.3, 1.3) * 0.82;
                // On the rail the card hangs at the chest. Turned toward you it's flipped over the
                // collar to hang down the back of the neck (the way a shop clears the print for a
                // look), its string still looped on the hook; close up (the card has the price)
                // it's tucked away
                const picked = item.id === pickedId;
                const behind = picked && phase === "turned";
                const tucked = picked && closeup;
                const tieZ = behind ? -(form.thickness * form.backRatio * 0.55 + 0.012) : Math.max(0.02, tagZ.current[i]);
                tagData.set([form.shoulderY - 0.012, tieZ, turnToCamera, -m.swing[i] * 0.7], i * 4);
                tagSideData.set([0, tucked ? 0 : 1], i * 2);
            }

            // The hit box over the garment
            if (hitMesh.current) {
                if (atRack && onRail && !closeup) {
                    _n.copy(_m)
                        .multiply(_a.makeTranslation(-HOOK_SHIFT, centreY + 0.03, 0))
                        .multiply(_a.makeScale(form.halfWidth * 1.8, form.top - form.bottom + 0.06, Math.max(0.2, form.thickness * 2 + 0.06)));
                    hitMesh.current.setMatrixAt(i, _n);
                } else if (atRack && item.id === pickedId) {
                    _n.copy(_m)
                        .multiply(_a.makeTranslation(-HOOK_SHIFT, centreY, 0))
                        .multiply(_a.makeScale(form.halfWidth * 1.9, form.top - form.bottom, form.thickness * 2 + 0.04));
                    hitMesh.current.setMatrixAt(i, _n);
                } else hitMesh.current.setMatrixAt(i, HIDDEN);
            }

            // Its shadow on the wall: the outline, as wide as the garment reads from the light, thrown down and along
            if (shadowMesh.current && visible && onScreen) {
                const yaw = m.yaw[i];
                const acrossZ = Math.abs(Math.sin(yaw));
                const deepZ = Math.abs(Math.cos(yaw));
                const garmentWidth = Math.max(0.1, form.halfWidth * 2);
                const stretch = clamp(acrossZ + (deepZ * depthOf(form) * m.squash[i]) / garmentWidth, 0.12, 1);
                const height = form.width * FRAME_ASPECT;
                _p.set(-HOOK_SHIFT, form.frameTop - height / 2, 0).applyMatrix4(_m);
                const away = Math.max(0, _p.x - SHADOW_WALL_X);
                const soften = 1 + away * 0.3;
                _s.set(1, height * soften, form.width * stretch * soften);
                _e.set(m.swing[i], 0, 0, "XYZ");
                _q.setFromEuler(_e);
                _n.compose(_p.set(SHADOW_WALL_X, _p.y - away * SHADOW_DROP, _p.z + away * SHADOW_SIDE), _q, _s);
                shadowMesh.current.setMatrixAt(shadows, _n);
                shadowData[shadows * 2] = tex.layerOf.get(item.id) ?? 0;
                shadowData[shadows * 2 + 1] = m.opacity[i] * 0.32 * clamp(1.15 - away * 0.6, 0.5, 1);
                shadows++;
            }

            if (hoveredId === `garment:${item.id}` && item.id !== pickedId) {
                _p.set(-HOOK_SHIFT, form.top + 0.06, 0.05).applyMatrix4(_m);
                hoveredLabel = [_p.x, _p.y, _p.z];
            }
        }

        // Cloth instances far to near, so the soft edges blend over what's behind them
        const writeCloth = (mesh: InstancedMesh | null, list: number[], b: ClothBuffers) => {
            if (!mesh) return;
            list.sort((a, c) => distance[c] - distance[a]);
            const formA = b.formA.array as Float32Array;
            const formB = b.formB.array as Float32Array;
            const motionData = b.motion.array as Float32Array;
            const texData = b.tex.array as Float32Array;
            list.forEach((i, k) => {
                const form = forms[i];
                const item = items[i];
                hookFrame(RACK_RAIL.x, m.y[i], m.z[i], m.yaw[i] + m.swing[i] * 0.35, m.swing[i], _m);
                mesh.setMatrixAt(k, _m);
                formA.set([form.width, form.frameTop, form.shoulder, form.thickness], k * 4);
                formB.set([form.neckHalf, form.hood ? 1 : 0, m.squash[i], form.backRatio], k * 4);
                // The hem lags the swing (in the garment's own front direction) and flares a touch
                const bend = clamp(-m.swingV[i] * 0.03, -0.035, 0.035) * Math.cos(m.yaw[i]);
                // The hanger's span, for the cloth to clear its arms (the clip bar sits under a waistband: none)
                motionData.set([bend, 0.03, m.opacity[i], form.clips ? 0 : form.span], k * 4);
                const layer = tex.layerOf.get(item.id) ?? 0;
                texData.set([layer, layer, tex.sharpSlot(item.id), m.mix[i]], k * 4);
            });
            mesh.count = list.length;
            mesh.instanceMatrix.needsUpdate = true;
            b.formA.needsUpdate = true;
            b.formB.needsUpdate = true;
            b.motion.needsUpdate = true;
            b.tex.needsUpdate = true;
        };
        writeCloth(nearMesh.current, nearList, buffers.near);
        writeCloth(farMesh.current, farList, buffers.far);
        if (shadowMesh.current) {
            shadowMesh.current.count = shadows;
            shadowMesh.current.instanceMatrix.needsUpdate = true;
            buffers.shadow.needsUpdate = true;
        }
        for (const mesh of [hangerMesh.current, hitMesh.current]) if (mesh) mesh.instanceMatrix.needsUpdate = true;
        buffers.tag.needsUpdate = true;
        buffers.tagSide.needsUpdate = true;

        // The close-up: its form, motion and visibility
        const heroMesh = hero.current.mesh;
        if (heroMesh) {
            heroMesh.visible = heroShown;
            const i = heroIndex;
            if (heroShown && i >= 0) {
                const uniforms = (heroMesh.material as ShaderMaterial).uniforms;
                const formB = uniforms.uFormB.value as number[];
                formB[2] = m.squash[i];
                const motionUniform = uniforms.uMotion.value as number[];
                motionUniform[0] = clamp(-m.swingV[i] * 0.03, -0.035, 0.035) * Math.cos(m.yaw[i]);
                motionUniform[1] = 0.03;
                motionUniform[2] = 1;
                motionUniform[3] = forms[i].clips ? 0 : forms[i].span;
            }
        }

        if (label.current) {
            label.current.visible = hoveredLabel !== null;
            if (hoveredLabel) label.current.position.set(hoveredLabel[0], hoveredLabel[1], hoveredLabel[2]);
        }

        setContinuous("rack", moving);
        if (moving) invalidate();
    });
    useEffect(() => () => setContinuous("rack", false), []);

    // Static culling bounds for the instanced meshes (the whole rail)
    const boundRef = useCallback((mesh: InstancedMesh | null) => {
        if (mesh) mesh.boundingSphere = RAIL_SPHERE.clone();
    }, []);
    const nearRef = useCallback(
        (mesh: InstancedMesh | null) => {
            nearMesh.current = mesh;
            boundRef(mesh);
        },
        [boundRef]
    );
    const farRef = useCallback(
        (mesh: InstancedMesh | null) => {
            farMesh.current = mesh;
            boundRef(mesh);
        },
        [boundRef]
    );
    const shadowRef = useCallback(
        (mesh: InstancedMesh | null) => {
            shadowMesh.current = mesh;
            boundRef(mesh);
        },
        [boundRef]
    );
    const hangerRef = useCallback(
        (mesh: InstancedMesh | null) => {
            hangerMesh.current = mesh;
            boundRef(mesh);
        },
        [boundRef]
    );
    const hitRef = useCallback(
        (mesh: InstancedMesh | null) => {
            hitMesh.current = mesh;
            boundRef(mesh);
        },
        [boundRef]
    );

    // ── Gestures on the stage ──────────────────────────────────────────────────
    /** Pixels of drag per garment along the rail: one pitch as the camera sees it */
    const pxPerGarment = () => {
        const cam = camera as PerspectiveCamera;
        const distanceToRail = Math.max(0.5, Math.abs(cam.position.x - RACK_RAIL.x));
        const visibleWidth = 2 * distanceToRail * Math.tan(((cam.fov ?? 40) * Math.PI) / 360) * (cam.aspect || 1.6);
        return Math.max(30, (RACK_RAIL.pitch / visibleWidth) * Math.max(1, element.clientWidth));
    };
    useGesture(
        {
            onDrag: ({ first, last, tap, movement: [mx], velocity: [vx], direction: [dx], event }) => {
                const m = motion.current;
                const store = useRoomStore.getState();
                if (tap) {
                    m.dragMode = null;
                    m.drag = null;
                    return;
                }
                if (first) {
                    m.dragMode = null;
                    if (blocked(event.target)) return;
                    if (store.focus === "garment" && store.station === "rack" && store.rack.productId !== null) {
                        m.dragMode = "turn";
                        m.turnDrag = { start: m.turn };
                        setCursor(element, "grabbing");
                    } else if (store.focus === "rack" && store.station === "rack" && store.rail.length > 0) {
                        m.dragMode = "rail";
                        m.drag = { start: m.focus, last: nearestIndex(m.focus, store.rail.length) };
                        m.focusV = 0;
                        store.setHovered(null);
                        setCursor(element, "grabbing");
                    }
                }
                if (m.dragMode === "turn" && m.turnDrag) {
                    const free = hero.current.state.hasBack;
                    let turn = m.turnDrag.start + mx * TURN_PER_PX;
                    if (!free) turn = clamp(turn, -TURN_LIMIT, TURN_LIMIT);
                    m.turn = turn;
                    if (last) {
                        const velocity = dx * Math.min(vx, 4) * 1000 * TURN_PER_PX;
                        const flung = free ? m.turn + velocity * 0.12 : 0;
                        const half = Math.round(flung / Math.PI);
                        const side = Math.abs(half % 2) === 1 ? "back" : "front";
                        m.turnDrag = null;
                        m.turnV = velocity * 0.5;
                        setCursor(element, "");
                        if (store.rack.side !== side) store.setRackSide(side);
                    }
                    invalidate();
                } else if (m.dragMode === "rail" && m.drag) {
                    const count = store.rail.length;
                    const px = pxPerGarment();
                    let focus = m.drag.start - mx / px;
                    // A little give past the ends
                    if (focus < 0) focus = -0.35 * (1 - Math.exp(focus / 0.35));
                    if (focus > count - 1) focus = count - 1 + 0.35 * (1 - Math.exp(-(focus - (count - 1)) / 0.35));
                    m.focus = focus;
                    const index = nearestIndex(focus, count);
                    if (index !== m.drag.last) {
                        m.drag.last = index;
                        store.browseRack(index);
                    }
                    if (last) {
                        const velocity = (-dx * Math.min(vx, 5) * 1000) / px;
                        const landing = nearestIndex(focus + velocity * 0.2, count);
                        m.focusV = velocity * 0.6;
                        m.drag = null;
                        setCursor(element, "");
                        if (landing !== store.rack.browseIndex) store.browseRack(landing);
                    }
                    invalidate();
                }
                if (last) m.dragMode = null;
            },
            onWheel: ({ event }) => {
                const m = motion.current;
                const store = useRoomStore.getState();
                if (store.focus !== "rack" || store.station !== "rack" || !m.overRack || blocked(event.target)) return;
                event.preventDefault();
                const wheel = event as WheelEvent;
                const unit = wheel.deltaMode === 1 ? 16 : wheel.deltaMode === 2 ? 400 : 1;
                const delta = (Math.abs(wheel.deltaY) >= Math.abs(wheel.deltaX) ? wheel.deltaY : wheel.deltaX) * unit;
                const now = performance.now();
                if (now - m.wheelAt > 220 || Math.sign(delta) !== Math.sign(m.wheelAcc)) m.wheelAcc = 0;
                m.wheelAt = now;
                m.wheelAcc += delta;
                if (Math.abs(m.wheelAcc) >= 50 && now - m.wheelStepAt > 110) {
                    store.stepRack(m.wheelAcc > 0 ? 1 : -1);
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

    // ── Pointer on the garments ────────────────────────────────────────────────
    const itemAt = (instanceId: number | undefined): RoomGarment | null => (instanceId === undefined ? null : (items[instanceId] ?? null));
    const onMove = (event: ThreeEvent<PointerEvent>) => {
        const store = useRoomStore.getState();
        if (store.station !== "rack" || motion.current.drag || motion.current.turnDrag) return;
        const item = itemAt(event.instanceId);
        if (!item) return;
        event.stopPropagation();
        const isPicked = store.rack.productId === item.id;
        if (store.rack.phase === "closeup" && isPicked) {
            if (store.hoveredId?.startsWith("garment:")) store.setHovered(null);
            setCursor(element, "grab");
            return;
        }
        if (isPicked && store.rack.phase === "turned") {
            if (store.hoveredId?.startsWith("garment:")) store.setHovered(null);
            setCursor(element, "zoom-in");
            return;
        }
        store.setHovered(`garment:${item.id}`);
        setCursor(element, "pointer");
    };
    const onOut = () => {
        const store = useRoomStore.getState();
        if (store.hoveredId?.startsWith("garment:") && items.some((item) => store.hoveredId === `garment:${item.id}`)) store.setHovered(null);
        if (!motion.current.turnDrag && !motion.current.drag) setCursor(element, "");
    };
    const onClick = (event: ThreeEvent<MouseEvent>) => {
        event.stopPropagation();
        if (event.delta > 6) return;
        const item = itemAt(event.instanceId);
        const store = useRoomStore.getState();
        if (!item || store.station !== "rack") return;
        if (store.rack.productId === item.id) {
            if (store.rack.phase === "turned") store.setRackPhase("closeup");
            return;
        }
        store.pickProduct(item.id);
    };

    const box = ZONE_BOXES.rack;
    const size: Vec3 = [box.max[0] - box.min[0], box.max[1] - box.min[1], box.max[2] - box.min[2]];
    const hoveredItem = hoveredId?.startsWith("garment:") ? items.find((item) => `garment:${item.id}` === hoveredId) : undefined;
    const count = items.length;

    return (
        <>
            <GarmentBay tier={tier} isPhone={isPhone} light={light} />
            {count > 0 && materials && (
                <>
                    <instancedMesh
                        key={`shadow-${count}-${materials.shadow.uuid}`}
                        ref={shadowRef}
                        args={[geometries.shadow, materials.shadow, count]}
                        raycast={noRaycast}
                        renderOrder={1}
                    />
                    <instancedMesh key={`far-${count}-${materials.far.uuid}`} ref={farRef} args={[geometries.far, materials.far, count]} raycast={noRaycast} renderOrder={2} />
                    <instancedMesh key={`near-${count}-${materials.near.uuid}`} ref={nearRef} args={[geometries.near, materials.near, count]} raycast={noRaycast} renderOrder={3} />
                </>
            )}
            {count > 0 && (
                <>
                    <instancedMesh key={`hangers-${count}-${wood.uuid}-${geometries.hangers.uuid}`} ref={hangerRef} args={[geometries.hangers, wood, count]} raycast={noRaycast} />
                    <instancedMesh
                        key={`hits-${count}`}
                        ref={hitRef}
                        args={[shared.hit, shared.hitMaterial, count]}
                        visible={here}
                        onPointerMove={onMove}
                        onPointerOut={onOut}
                        onClick={onClick}
                    />
                </>
            )}
            {heroItem && heroIndex >= 0 && (
                <GarmentCloseup
                    key={heroItem.id}
                    item={heroItem}
                    color={heroColor}
                    form={forms[heroIndex]}
                    getShape={getHeroShape}
                    tier={tier}
                    isPhone={isPhone}
                    onMesh={onHeroMesh}
                    onState={onHeroState}
                />
            )}
            {/* Wheel counts only while the pointer is over the rail */}
            {here && (
                <mesh
                    position={boxCentre(box)}
                    onPointerOver={() => (motion.current.overRack = true)}
                    onPointerOut={() => (motion.current.overRack = false)}
                    material={shared.hitMaterial}
                >
                    <boxGeometry args={[size[0] + 0.4, size[1], size[2]]} />
                </mesh>
            )}
            <group ref={label} visible={false}>
                {here && hoveredItem && (
                    <Html center zIndexRange={[30, 0]} pointerEvents="none">
                        <span className="pointer-events-none block w-max max-w-[15rem] select-none rounded-2xl border border-[#faf9f6] bg-[#faf9f6]/95 px-3 py-1.5 text-center text-[#141714] shadow-lg">
                            <span className="block text-[11px] font-semibold uppercase leading-tight tracking-[0.14em]">{hoveredItem.shortName}</span>
                            <span className="mt-0.5 block font-mono text-[11px]">{hoveredItem.priceRange}</span>
                        </span>
                    </Html>
                )}
            </group>
            {!here && (
                <Hotspot
                    id="rack"
                    label={railCount ? `Loaf Wear · ${railCount} pieces` : "Loaf Wear"}
                    position={boxCentre(box)}
                    size={size}
                    onSelect={() => useRoomStore.getState().goTo("rack")}
                    disabled={inspecting || station === "entrance"}
                />
            )}
        </>
    );
}

function depthOf(form: GarmentForm): number {
    return form.thickness * (1 + form.backRatio);
}
