"use client";
"use no memo";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useFrame, useThree, type ThreeEvent } from "@react-three/fiber";
import { Html } from "./Html";
import {
    BoxGeometry,
    BufferGeometry,
    CanvasTexture,
    Float32BufferAttribute,
    Euler,
    Group,
    InstancedBufferAttribute,
    InstancedMesh,
    Matrix4,
    MeshBasicMaterial,
    PlaneGeometry,
    Quaternion,
    SRGBColorSpace,
    Vector3,
    type Mesh,
} from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { accessorySlots, pickVariant, type RoomAccessory } from "@/lib/room/rack";
import { ACCESSORY_WALL, ZONE_BOXES, boxCentre, inspectAnchor, type Vec3 } from "@/lib/room/stations";
import { clothShape, createClothGeometry, createClothMaterial, createRackLight, shapeVectors, type ClothShape } from "../materials/garment-cloth";
import { selectBaked, useRoomStore } from "../store";
import { loadGarmentStock, stockCell, type GarmentStock } from "../textures/garment-atlas";
import { estimatedPrepared, railColour } from "../textures/garment-images";
import { useBakedParts } from "./baked";
import { ACCESSORY_LED_COLOR, ACCESSORY_LED_GAIN, accessoryLedBoxes } from "./accessory-leds";
import { GarmentHero } from "./GarmentHero";
import { Hotspot } from "./Hotspot";
import { noRaycast } from "./Lights";
import { PALETTE } from "./Shell";
import { setContinuous } from "./Ticker";

/**
 * The lit accessory wall on the back wall, left of the stereo (ACCESSORY_WALL): a dark
 * pegboard washed by a warm LED frame, two oak shelves with LED strips under their lips, and
 * the six accessories standing on them at lib/room/rack accessorySlots: the two pairs of
 * canvas shoes and the pillow below, the backpack and the two phone cases (on clear acrylic
 * easels) above. Each is its own Printful picture as a puffed cloth card (the rack's cloth,
 * one texture-array layer each), with a soft contact shadow.
 *
 *  - Away from the wall: one Hotspot over ZONE_BOXES.accessories → goTo("accessories").
 *  - There: hover nudges a piece forward and labels it; a tap → pickProduct (straight to
 *    "closeup": the piece floats off its shelf to the inspect anchor in front of the camera,
 *    at full resolution, and GarmentPanel opens). Back puts it on its shelf again.
 * Draw calls: the board with its LEDs, shelves, shadows, the pieces, the picked hero (5).
 */

const HIDDEN = new Matrix4().makeScale(0, 0, 0);
/** The LED bar over the wall, where its light comes from */
const KEY_LIGHT: Vec3 = [(ACCESSORY_WALL.xFrom + ACCESSORY_WALL.xTo) / 2, ACCESSORY_WALL.top - 0.05, ACCESSORY_WALL.z + 0.55];
/** The longest side of a piece held up close, metres */
const CLOSEUP_SIZE = 0.27;

const _m = new Matrix4();
const _a = new Matrix4();
const _b = new Matrix4();
const _q = new Quaternion();
const _qTarget = new Quaternion();
const _e = new Euler();
const _s = new Vector3();
const _camQ = new Quaternion();
const _anchor = new Vector3();
const _offset = new Vector3();
const _scale = new Vector3();

function damp(current: number, target: number, lambda: number, dt: number): number {
    return current + (target - current) * (1 - Math.exp(-lambda * dt));
}

function setCursor(element: HTMLElement, cursor: string): void {
    if (element.style.cursor !== cursor) element.style.cursor = cursor;
}

/** How each kind leans on its shelf (radians back toward the wall) */
function leanFor(item: RoomAccessory): number {
    switch (item.accessory) {
        case "phone-case":
            return 0.24;
        case "shoes":
            return 0.08;
        case "pillow":
            return 0.12;
        default:
            return 0.06;
    }
}

interface Motion {
    pos: Float32Array;
    quat: Float32Array;
    scale: Float32Array;
    reveal: Float32Array;
    initialised: boolean;
    dirtyShapes: boolean;
    meshes: string;
}

function newMotion(count: number): Motion {
    const quat = new Float32Array(count * 4);
    for (let i = 0; i < count; i++) quat[i * 4 + 3] = 1;
    return {
        pos: new Float32Array(count * 3),
        quat,
        scale: new Float32Array(count).fill(1),
        reveal: new Float32Array(count),
        initialised: false,
        dirtyShapes: true,
        meshes: "",
    };
}

/** A uv in the board texture's white corner (texture rows from the top: v near 1) */
/** The board texture: 768 px across, the board's own rows, then a white strip under them for the LEDs */
const BOARD_PX = 768;
const BOARD_ROWS = Math.round((BOARD_PX * (ACCESSORY_WALL.top - ACCESSORY_WALL.bottom)) / (ACCESSORY_WALL.xTo - ACCESSORY_WALL.xFrom));
const WHITE_ROWS = 32;
const BOARD_TEXTURE_ROWS = BOARD_ROWS + WHITE_ROWS;
/** Where the board's own picture sits in v (the white strip is below it), and a uv in the white strip */
const BOARD_V0 = WHITE_ROWS / BOARD_TEXTURE_ROWS;
const BOARD_WHITE_UV: readonly [number, number] = [0.5, WHITE_ROWS / 2 / BOARD_TEXTURE_ROWS];

/** The pegboard: dark painted hardboard with its hole grid, washed warm from the LED at the top and pooled over each slot */
function boardTexture(slots: ReadonlyArray<{ x: number; y: number }>): CanvasTexture {
    const { xFrom, xTo, bottom, top } = ACCESSORY_WALL;
    const width = BOARD_PX;
    const height = BOARD_ROWS;
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = BOARD_TEXTURE_ROWS;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("2D canvas unavailable");
    ctx.fillStyle = "#2a2724";
    ctx.fillRect(0, 0, width, height);
    // The wash from the LED bar along the top
    const wash = ctx.createLinearGradient(0, 0, 0, height);
    wash.addColorStop(0, "rgba(255, 214, 160, 0.42)");
    wash.addColorStop(0.35, "rgba(255, 200, 140, 0.12)");
    wash.addColorStop(1, "rgba(0, 0, 0, 0.25)");
    ctx.fillStyle = wash;
    ctx.fillRect(0, 0, width, height);
    // A pool of light behind each piece
    const toPx = (x: number, y: number): [number, number] => [((x - xFrom) / (xTo - xFrom)) * width, ((top - y) / (top - bottom)) * height];
    for (const slot of slots) {
        const [px, py] = toPx(slot.x, slot.y + 0.2);
        const pool = ctx.createRadialGradient(px, py, 4, px, py, width * 0.2);
        pool.addColorStop(0, "rgba(255, 226, 180, 0.32)");
        pool.addColorStop(1, "rgba(255, 226, 180, 0)");
        ctx.fillStyle = pool;
        ctx.fillRect(0, 0, width, height);
    }
    // The hole grid: 1 inch pitch, each hole a dark dot with a light lower lip
    const pitch = (0.0254 / (xTo - xFrom)) * width;
    for (let y = pitch / 2; y < height; y += pitch) {
        for (let x = pitch / 2; x < width; x += pitch) {
            ctx.fillStyle = "rgba(0, 0, 0, 0.75)";
            ctx.beginPath();
            ctx.arc(x, y, pitch * 0.14, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = "rgba(255, 230, 200, 0.07)";
            ctx.fillRect(x - pitch * 0.12, y + pitch * 0.14, pitch * 0.24, 1);
        }
    }
    // The white strip under the board, for the LED strips (BOARD_WHITE_UV)
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, height, width, WHITE_ROWS);
    const texture = new CanvasTexture(canvas);
    texture.colorSpace = SRGBColorSpace;
    texture.anisotropy = 4;
    return texture;
}

/** One soft round shadow, for every piece's contact shadow */
function shadowTexture(): CanvasTexture {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 64;
    const ctx = canvas.getContext("2d");
    if (ctx) {
        const g = ctx.createRadialGradient(32, 32, 2, 32, 32, 31);
        g.addColorStop(0, "rgba(0,0,0,0.7)");
        g.addColorStop(1, "rgba(0,0,0,0)");
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, 64, 64);
    }
    return new CanvasTexture(canvas);
}

export function AccessoryWall() {
    const accessories = useRoomStore((state) => state.merch?.accessories);
    const station = useRoomStore((state) => state.station);
    const tier = useRoomStore((state) => state.tier);
    const isPhone = useRoomStore((state) => state.isPhone);
    const productId = useRoomStore((state) => state.rack.productId);
    const color = useRoomStore((state) => state.rack.color);
    const size = useRoomStore((state) => state.rack.size);
    const hoveredId = useRoomStore((state) => state.hoveredId);
    const inspecting = useRoomStore((state) => state.inspectSlug !== null);
    const gl = useThree((state) => state.gl);
    const invalidate = useThree((state) => state.invalidate);
    const connected = useThree((state) => state.events.connected) as HTMLElement | undefined;
    const element = connected ?? gl.domElement;
    const anisotropy = Math.min(tier === "low" ? 4 : 8, gl.capabilities.getMaxAnisotropy());

    // The baked room draws the pegboard and the shelves' frame (its LED strips are in Lights' emitters)
    const baked = useRoomStore(selectBaked);
    const items: RoomAccessory[] = useMemo(() => accessories ?? [], [accessories]);
    const slots = useMemo(() => accessorySlots(items), [items]);
    const here = station === "accessories";
    const { xFrom, xTo, z, bottom, top, shelves, shelfDepth } = ACCESSORY_WALL;
    const cx = (xFrom + xTo) / 2;
    const width = xTo - xFrom;
    const height = top - bottom;

    // ── Shelves, brackets and easels: one baked draw call ────────────────────
    const shelvesPart = useBakedParts(
        (parts) => {
            if (baked) return;
            for (const y of shelves) {
                parts.box([width - 0.08, 0.026, shelfDepth], [cx, y - 0.013, z + shelfDepth / 2 + 0.004], PALETTE.oak);
                // The lip that hides the LED strip
                parts.box([width - 0.08, 0.014, 0.012], [cx, y - 0.033, z + shelfDepth - 0.002], PALETTE.walnut);
                for (const x of [xFrom + 0.12, xTo - 0.12]) {
                    parts.box([0.018, 0.12, 0.018], [x, y - 0.086, z + 0.012], PALETTE.black);
                    parts.box([0.018, 0.018, shelfDepth * 0.8], [x, y - 0.035, z + shelfDepth * 0.4], PALETTE.black, { turn: [0.0, 0, 0] });
                }
            }
            // A frame round the board
            parts.box([width + 0.04, 0.03, 0.04], [cx, top + 0.015, z + 0.006], PALETTE.black);
            parts.box([width + 0.04, 0.03, 0.04], [cx, bottom - 0.015, z + 0.006], PALETTE.black);
            for (const x of [xFrom - 0.005, xTo + 0.005]) parts.box([0.03, height + 0.06, 0.04], [x, bottom + height / 2, z + 0.006], PALETTE.black);
            // Clear acrylic easels under the phone cases
            items.forEach((item, i) => {
                const slot = slots[i]?.slot;
                if (!slot || item.accessory !== "phone-case") return;
                const frame = new Matrix4().makeRotationY(slot.yaw).setPosition(slot.position[0], slot.position[1], slot.position[2]);
                parts.box([0.07, 0.004, 0.05], [0, 0.002, 0], "#b8c6cc", { frame });
                parts.box([0.06, 0.09, 0.003], [0, 0.045, -0.02], "#b8c6cc", { turn: [-0.3, 0, 0], frame });
            });
        },
        `wall-shelves|${baked ? "baked" : "live"}|${items.map((item) => item.id).join(",")}`
    );

    // ── Board, LEDs and shadows ──────────────────────────────────────────────
    const decor = useMemo(() => {
        const shadowMap = shadowTexture();
        const shadowMaterial = new MeshBasicMaterial({ map: shadowMap, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 });
        if (baked) return { boardMap: null, boardAndLed: null, boardMaterial: null, shadowMap, shadowMaterial };
        const slotPoints = slots.flatMap(({ slot }) => (slot ? [{ x: slot.position[0], y: slot.position[1] }] : []));
        const boardMap = boardTexture(slotPoints);
        // The board and its LED strips are one mesh: the strips read the board texture's white
        // corner and are brightened by their vertex colour, past white (not tone mapped)
        const parts: BufferGeometry[] = [];
        const coloured = (geometry: BufferGeometry, brightness: number, whiteUv: boolean) => {
            const flat = geometry.index ? geometry.toNonIndexed() : geometry;
            const count = flat.getAttribute("position").count;
            if (whiteUv) {
                const uv = flat.getAttribute("uv");
                for (let i = 0; i < count; i++) uv.setXY(i, BOARD_WHITE_UV[0], BOARD_WHITE_UV[1]);
            }
            const warm = ACCESSORY_LED_COLOR.map((c) => c * brightness);
            flat.setAttribute("color", new Float32BufferAttribute(Array.from({ length: count }, () => warm).flat(), 3));
            const out = new BufferGeometry();
            for (const name of ["position", "normal", "uv", "color"]) out.setAttribute(name, flat.getAttribute(name));
            parts.push(out);
            if (flat !== geometry) geometry.dispose();
        };
        const board = new PlaneGeometry(width, height);
        board.translate(cx, bottom + height / 2, z);
        const boardUv = board.getAttribute("uv");
        for (let i = 0; i < boardUv.count; i++) boardUv.setY(i, BOARD_V0 + boardUv.getY(i) * (1 - BOARD_V0));
        coloured(board, 1 / 0.95, false);
        for (const { size: [sx, sy, sz], centre: [x, y, zz] } of accessoryLedBoxes()) {
            const box = new BoxGeometry(sx, sy, sz);
            box.translate(x, y, zz);
            coloured(box, ACCESSORY_LED_GAIN, true);
        }
        const boardAndLed = mergeGeometries(parts) ?? new BoxGeometry(0, 0, 0);
        parts.forEach((part) => part.dispose());
        const boardMaterial = new MeshBasicMaterial({ map: boardMap, vertexColors: true, toneMapped: false });
        return { boardMap, boardAndLed, boardMaterial, shadowMap, shadowMaterial };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [slots, baked]);
    useEffect(
        () => () => {
            decor.boardMap?.dispose();
            decor.boardAndLed?.dispose();
            decor.boardMaterial?.dispose();
            decor.shadowMap.dispose();
            decor.shadowMaterial.dispose();
        },
        [decor]
    );

    // ── The pieces ───────────────────────────────────────────────────────────
    const light = useMemo(() => createRackLight(KEY_LIGHT, 0.95), []);
    const [stock, setStock] = useState<GarmentStock | null>(null);
    const motion = useRef<Motion>(newMotion(0));
    const shapes = useRef<ClothShape[]>([]);
    useEffect(() => {
        if (items.length === 0) return;
        let cancelled = false;
        const built = loadGarmentStock(items, stockCell(tier, isPhone), {
            anisotropy,
            isCancelled: () => cancelled,
            colourOf: railColour,
            onLayer: () => {
                motion.current.dirtyShapes = true;
                invalidate();
            },
        });
        setStock(built);
        return () => {
            cancelled = true;
            setStock(null);
            built.dispose();
        };
    }, [items, tier, isPhone, anisotropy, invalidate]);

    const material = useMemo(
        () => (stock ? createClothMaterial({ tier, light, hero: false, placeholder: stock.texture, texel: 1.25 / stock.cell, thickLod: stock.thickLod }) : null),
        [stock, tier, light]
    );
    useEffect(() => () => material?.dispose(), [material]);

    const attributes = useMemo(() => {
        const n = Math.max(1, items.length);
        return {
            shape: new InstancedBufferAttribute(new Float32Array(n * 4), 4),
            misc: new InstancedBufferAttribute(new Float32Array(n * 4), 4),
            tint: new InstancedBufferAttribute(new Float32Array(n * 4), 4),
            layer: new InstancedBufferAttribute(new Float32Array(n), 1),
        };
    }, [items]);
    const geometry = useMemo(() => {
        const g = createClothGeometry(tier === "low" ? 10 : 20, tier === "low" ? 12 : 20);
        g.setAttribute("aShape", attributes.shape);
        g.setAttribute("aMisc", attributes.misc);
        g.setAttribute("aTint", attributes.tint);
        g.setAttribute("aLayer", attributes.layer);
        return g;
    }, [attributes, tier]);
    useEffect(() => () => geometry.dispose(), [geometry]);
    const attributesRef = useRef(attributes);
    useEffect(() => {
        attributesRef.current = attributes;
    }, [attributes]);
    const hitGeometry = useMemo(() => new BoxGeometry(1, 1, 1), []);
    const hitMaterial = useMemo(() => new MeshBasicMaterial({ visible: false }), []);
    const shadowGeometry = useMemo(() => {
        const g = new PlaneGeometry(1, 1);
        g.rotateX(-Math.PI / 2);
        return g;
    }, []);
    useEffect(
        () => () => {
            hitGeometry.dispose();
            hitMaterial.dispose();
            shadowGeometry.dispose();
        },
        [hitGeometry, hitMaterial, shadowGeometry]
    );

    useEffect(() => {
        motion.current = newMotion(items.length);
        shapes.current = items.map((item) => clothShape(item, estimatedPrepared(item)));
        invalidate();
    }, [items, invalidate]);

    useEffect(
        () =>
            useRoomStore.subscribe((state, previous) => {
                if (state.rack !== previous.rack || state.hoveredId !== previous.hoveredId || state.station !== previous.station || state.portrait !== previous.portrait) {
                    invalidate();
                }
            }),
        [invalidate]
    );

    const clothMesh = useRef<InstancedMesh>(null);
    const hitMesh = useRef<InstancedMesh>(null);
    const shadowMesh = useRef<InstancedMesh>(null);
    const label = useRef<Group>(null);
    const hero = useRef<Mesh | null>(null);

    useFrame(({ camera }, delta) => {
        const m = motion.current;
        const count = items.length;
        if (count === 0 || m.scale.length !== count) return;
        const store = useRoomStore.getState();
        const attributes = attributesRef.current;
        const dt = Math.min(delta, 1 / 20);
        const reduced = store.reducedMotion;
        const atWall = store.station === "accessories";
        const picked = atWall && store.rack.productId !== null && store.rack.phase === "closeup" ? store.rack.productId : null;

        if (m.dirtyShapes) {
            m.dirtyShapes = false;
            items.forEach((item, index) => {
                shapes.current[index] = clothShape(item, stock?.measured.get(item.id) ?? estimatedPrepared(item));
                const v = shapeVectors(shapes.current[index], 0, 0);
                attributes.shape.set(v.shape, index * 4);
                (attributes.misc.array as Float32Array).set(v.misc.slice(0, 3), index * 4);
                (attributes.tint.array as Float32Array).set(v.tint.slice(0, 3), index * 4);
                (attributes.layer.array as Float32Array)[index] = stock?.layerOf.get(item.id) ?? 0;
            });
            attributes.shape.needsUpdate = true;
            attributes.layer.needsUpdate = true;
        }

        // The close-up anchor, from the camera (it floats where the crate's held items do)
        const anchor = inspectAnchor(store.portrait);
        camera.updateMatrixWorld();
        const anchorWorld = _anchor.set(anchor[0], anchor[1], anchor[2]).applyMatrix4(camera.matrixWorld);
        camera.getWorldQuaternion(_camQ);

        let moving = false;
        let labelAt: Vec3 | null = null;
        const misc = attributes.misc.array as Float32Array;
        for (let i = 0; i < count; i++) {
            const item = items[i];
            const slot = slots[i]?.slot;
            const shape = shapes.current[i];
            const isPicked = item.id === picked;
            const hovered = atWall && store.hoveredId === `garment:${item.id}` && !isPicked && picked === null;
            const loaded = stock?.measured.has(item.id) ?? false;
            if (!slot && !isPicked) {
                clothMesh.current?.setMatrixAt(i, HIDDEN);
                hitMesh.current?.setMatrixAt(i, HIDDEN);
                shadowMesh.current?.setMatrixAt(i, HIDDEN);
                continue;
            }

            // Target pose
            let tx: number;
            let ty: number;
            let tz: number;
            let ts: number;
            if (isPicked) {
                const longest = Math.max(shape.width, shape.height, 0.05);
                ts = CLOSEUP_SIZE / longest;
                // The piece's own middle sits on the anchor, facing the lens
                _qTarget.copy(_camQ);
                _offset.set(shape.centre[0], shape.centre[1], 0).multiplyScalar(ts).applyQuaternion(_qTarget);
                tx = anchorWorld.x - _offset.x;
                ty = anchorWorld.y - _offset.y;
                tz = anchorWorld.z - _offset.z;
            } else {
                const s = slot as NonNullable<typeof slot>;
                const forward = hovered ? 0.035 : 0;
                tx = s.position[0] + Math.sin(s.yaw) * (0.03 + forward);
                ty = s.position[1] + (hovered ? 0.01 : 0);
                tz = s.position[2] + Math.cos(s.yaw) * (0.03 + forward) + 0.02;
                ts = 1;
                _e.set(-leanFor(item) * (hovered ? 0.5 : 1), s.yaw + (hovered ? 0.12 : 0), 0, "YXZ");
                _qTarget.setFromEuler(_e);
            }

            const pos = m.pos;
            const before = pos[i * 3] + pos[i * 3 + 1] + pos[i * 3 + 2] + m.scale[i] + m.reveal[i];
            _q.fromArray(m.quat, i * 4);
            const revealTarget = loaded ? 1 : 0;
            if (!m.initialised || reduced) {
                pos[i * 3] = tx;
                pos[i * 3 + 1] = ty;
                pos[i * 3 + 2] = tz;
                m.scale[i] = ts;
                _q.copy(_qTarget);
                m.reveal[i] = reduced ? revealTarget : m.reveal[i];
                if (!m.initialised) m.reveal[i] = revealTarget;
            } else {
                const lambda = isPicked ? 7 : 10;
                pos[i * 3] = damp(pos[i * 3], tx, lambda, dt);
                pos[i * 3 + 1] = damp(pos[i * 3 + 1], ty, lambda, dt);
                pos[i * 3 + 2] = damp(pos[i * 3 + 2], tz, lambda, dt);
                m.scale[i] = damp(m.scale[i], ts, lambda, dt);
                _q.slerp(_qTarget, 1 - Math.exp(-lambda * dt));
                m.reveal[i] = damp(m.reveal[i], revealTarget, 6, dt);
                if (Math.abs(pos[i * 3] - tx) < 2e-4 && Math.abs(pos[i * 3 + 1] - ty) < 2e-4 && Math.abs(pos[i * 3 + 2] - tz) < 2e-4) {
                    pos[i * 3] = tx;
                    pos[i * 3 + 1] = ty;
                    pos[i * 3 + 2] = tz;
                }
                if (Math.abs(m.scale[i] - ts) < 2e-4) m.scale[i] = ts;
                if (Math.abs(m.reveal[i] - revealTarget) < 4e-3) m.reveal[i] = revealTarget;
                if (_q.angleTo(_qTarget) < 1e-3) _q.copy(_qTarget);
                else moving = true;
            }
            _q.toArray(m.quat, i * 4);
            const after = pos[i * 3] + pos[i * 3 + 1] + pos[i * 3 + 2] + m.scale[i] + m.reveal[i];
            if (after !== before) moving = true;

            _m.compose(_s.set(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]), _q, _scale.setScalar(m.scale[i]));
            misc[i * 4 + 3] = m.reveal[i];
            const heroUp = isPicked && hero.current !== null;
            clothMesh.current?.setMatrixAt(i, m.reveal[i] > 0.002 && !heroUp ? _m : HIDDEN);
            if (isPicked && hero.current) {
                hero.current.matrix.copy(_m);
                hero.current.matrixWorld.copy(_m);
            }
            if (hitMesh.current) {
                if (atWall && slot && picked === null) {
                    _a.copy(_m).multiply(_b.makeTranslation(shape.centre[0], shape.centre[1], 0)).multiply(_b.makeScale(shape.width + 0.03, shape.height + 0.03, 0.1));
                    hitMesh.current.setMatrixAt(i, _a);
                } else hitMesh.current.setMatrixAt(i, HIDDEN);
            }
            if (shadowMesh.current) {
                // The contact shadow fades as the piece leaves its shelf
                const onShelf = slot ? Math.max(0, 1 - Math.abs(pos[i * 3 + 1] - slot.position[1]) / 0.05) : 0;
                if (slot && onShelf > 0.02) {
                    _a.compose(
                        _s.set(slot.position[0], slot.position[1] + 0.0015, slot.position[2] + 0.01),
                        _q.setFromEuler(_e.set(0, slot.yaw, 0)),
                        _scale.set((shape.width + 0.06) * onShelf, 1, Math.min(0.2, shape.width * 0.35 + 0.05) * onShelf)
                    );
                    shadowMesh.current.setMatrixAt(i, _a);
                } else shadowMesh.current.setMatrixAt(i, HIDDEN);
            }
            if (hovered) {
                _s.set(shape.centre[0], shape.centre[1] + shape.height / 2 + 0.04, 0).applyMatrix4(_m);
                labelAt = [_s.x, _s.y, _s.z];
            }
        }
        const first = !m.initialised;
        m.initialised = true;
        const meshes = [clothMesh.current, hitMesh.current, shadowMesh.current];
        for (const mesh of meshes) if (mesh) mesh.instanceMatrix.needsUpdate = true;
        attributes.misc.needsUpdate = true;
        // Instance bounds, for culling and the hit test: when anything moved or a mesh is new
        // (the hit boxes also change with the station and the pick)
        const signature = `${meshes.map((mesh) => mesh?.uuid ?? "").join()}|${atWall}|${picked}`;
        if (moving || first || signature !== m.meshes) {
            m.meshes = signature;
            for (const mesh of meshes) mesh?.computeBoundingSphere();
        }
        if (label.current && labelAt) label.current.position.set(labelAt[0], labelAt[1], labelAt[2]);
        setContinuous("accessory-wall", moving);
        if (moving) invalidate();
    });
    useEffect(() => () => setContinuous("accessory-wall", false), []);

    const onMove = (event: ThreeEvent<PointerEvent>) => {
        const store = useRoomStore.getState();
        if (store.station !== "accessories" || event.instanceId === undefined) return;
        const item = items[event.instanceId];
        if (!item) return;
        event.stopPropagation();
        store.setHovered(`garment:${item.id}`);
        setCursor(element, "pointer");
    };
    const onOut = () => {
        const store = useRoomStore.getState();
        if (store.hoveredId && items.some((item) => store.hoveredId === `garment:${item.id}`)) store.setHovered(null);
        setCursor(element, "");
    };
    const onClick = (event: ThreeEvent<MouseEvent>) => {
        event.stopPropagation();
        if (event.delta > 6 || event.instanceId === undefined) return;
        const item = items[event.instanceId];
        if (item) useRoomStore.getState().pickProduct(item.id);
    };

    const pickedItem = here && productId !== null ? items.find((item) => item.id === productId) ?? null : null;
    const variant = pickedItem ? pickVariant(pickedItem.variants, color, size) : null;
    const onHeroMesh = useCallback(
        (node: Mesh | null) => {
            hero.current = node;
            invalidate();
        },
        [invalidate]
    );
    const hoveredItem = hoveredId?.startsWith("garment:") ? items.find((item) => `garment:${item.id}` === hoveredId) : undefined;
    const box = ZONE_BOXES.accessories;
    const count = items.length;

    return (
        <>
            {decor.boardAndLed && decor.boardMaterial && <mesh geometry={decor.boardAndLed} material={decor.boardMaterial} raycast={noRaycast} />}
            {shelvesPart.geometry && <mesh geometry={shelvesPart.geometry} material={shelvesPart.material} raycast={noRaycast} />}
            {count > 0 && (
                <>
                    {material && (
                        <instancedMesh key={`wall-${count}-${material.uuid}`} ref={clothMesh} args={[geometry, material, count]} raycast={noRaycast} />
                    )}
                    <instancedMesh key={`wall-shadows-${count}`} ref={shadowMesh} args={[shadowGeometry, decor.shadowMaterial, count]} raycast={noRaycast} renderOrder={1} />
                    <instancedMesh
                        key={`wall-hits-${count}`}
                        ref={hitMesh}
                        args={[hitGeometry, hitMaterial, count]}
                        visible={here}
                        onPointerMove={onMove}
                        onPointerOut={onOut}
                        onClick={onClick}
                    />
                </>
            )}
            {/* A phone case shows the chosen model's own mockup; the pillow's size mockups are
                photos of a sofa, so it keeps the room's own picture of the pillow */}
            {pickedItem && (
                <GarmentHero
                    key={pickedItem.id}
                    item={pickedItem}
                    color={color}
                    variantImage={pickedItem.accessory === "phone-case" ? (variant?.image ?? null) : null}
                    light={light}
                    stock={stock}
                    tier={tier}
                    isPhone={isPhone}
                    onMesh={onHeroMesh}
                />
            )}
            <group ref={label}>
                {here && hoveredItem && !pickedItem && (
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
                    id="accessories"
                    label={count ? `Accessories · ${count} pieces` : "Accessories"}
                    position={boxCentre(box)}
                    size={[box.max[0] - box.min[0], box.max[1] - box.min[1], box.max[2] - box.min[2]]}
                    onSelect={() => useRoomStore.getState().goTo("accessories")}
                    disabled={inspecting || station === "entrance"}
                />
            )}
        </>
    );
}
