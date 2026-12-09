"use client";
"use no memo";

import { useEffect, useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import { useFrame, useThree, type ThreeEvent } from "@react-three/fiber";
import {
    BufferGeometry,
    CanvasTexture,
    CustomBlending,
    DoubleSide,
    Float32BufferAttribute,
    MeshBasicMaterial,
    OneFactor,
    OneMinusSrcAlphaFactor,
    PlaneGeometry,
    SRGBColorSpace,
    ShaderMaterial,
    SrcAlphaFactor,
    type Group,
    type Material,
    type Mesh,
    type Texture,
} from "three";
import type { Vec3 } from "@/lib/room/stations";
import { useRoomStore, type RoomState } from "../store";
import { noRaycast } from "./Lights";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { DRAG_SLOP, FlipRig, LeafSurface, SlabBuilder, clamp01, dragProgress, gutterRise, gutterSlope, layoutKey, pointerOnPlane, roundedOutline, smooth01, type FlipLayout } from "./PageFlip";
import type { SpreadTextures } from "./PageFlipTextures";
import { setContinuous } from "./Ticker";

/**
 * A book or magazine you can pick up, open and page through, drawn from PageFlip's rig. The
 * object's own frame ("the open frame") has its spine on the z axis at the origin, the table
 * at y = 0, +x to the right page and +z toward the reader:
 *
 *  - the right bundle (back board, the unread paper) lies on x > 0 and folds over to the left
 *    by the rig's `q`; the left bundle (front board, the pages read) lies on x < 0 and folds
 *    over to the right by `1 − o`, both about (0, total thickness / 2), so a bundle lands on
 *    top of the other one;
 *  - each paper stack is one slab whose top face shows its page (a half of a spread texture)
 *    and whose sides read the page-edge strip under it; its height follows the spread;
 *  - one leaf (PageFlip LeafSurface) turns in the air at a time, its two faces showing the
 *    pages either side of it.
 * The whole frame moves from where the object rests on the table to the reading pose with the
 * rig's `p`, on a small arc. Hovering the closed object lifts it a few millimetres.
 *
 * Input: a page's outer edge peels up under the pointer; drag it across to turn (release past
 * halfway, or flick); click the outer edge to turn; click inside the page for `onPageClick`.
 * Reduced motion: no drags or peels, every move is a cut (the rig's `reduced`).
 *
 * Draw calls: two stacks, plus the leaf's two faces and its shadow only while one is in the air,
 * plus the contact shadow. Nothing renders continuously: frames are requested only while
 * something moves.
 *
 * Draw order, not height, keeps the two shadows off the paper (DRAW): both are blended in the
 * opaque pass without writing depth, the contact shadow before the paper and the turn shadow
 * between the paper and the leaf, so the pages always paint over the table's shadow and a leaf
 * over its own. Heights can't do it: a magazine's pages read so far are a few tenths of a
 * millimetre of paper over the table (less still where they dip into the gutter), below the
 * contact shadow, which floats 0.8 mm up with a polygon offset to win against the table.
 */

export interface FlipDims {
    /** A paper leaf, spine to fore edge: the width one page of the texture covers */
    leaf: number;
    /** Where the paper block starts out from the spine */
    hinge: number;
    /** The paper's depth, far edge to near edge */
    depth: number;
    /** All the paper together */
    paper: number;
    /** Each board (0 for a magazine) */
    board: number;
    /** The paper block's fore-edge corners */
    corner: number;
    /** How much a leaf bends (1 sketchbook stock, more for thin coated paper) */
    floppy: number;
    /** How far out from the hinge the bound pages climb from the boards to the top of their stack */
    gutter: number;
}

export interface FlipPlacement {
    /** Lying closed: the middle of its underside, its yaw, its width (spine to fore edge) and depth */
    rest: { position: Vec3; yaw: number; width: number; depth: number };
    /** The spine while it lies open in front of the reader */
    spine: Vec3;
    /** The arc's height on the way (m) */
    arc: number;
    /** Hover lift (m) and the cover's crack open (radians) */
    hoverLift: number;
    hoverCrack: number;
}

export interface FlipInput {
    open: boolean;
    target: number;
    reduced: boolean;
    /** The pointer is over the closed object's hotspot */
    hovered: boolean;
}

/** What the per-frame hook gets, after the rig has moved */
export interface FlipFrame {
    rig: FlipRig;
    layout: FlipLayout;
    thickness: { left: number; right: number };
    /** 0…1 hover lift */
    hover: number;
    /** Something changed this frame */
    moved: boolean;
}

export interface PageFlipViewProps {
    /** setContinuous key */
    name: string;
    rig: FlipRig;
    dims: FlipDims;
    placement: FlipPlacement;
    textures: SpreadTextures;
    /** Where the pages start on the texture (the edge strip lies below) */
    vFrom: number;
    /** What a page that isn't drawn yet shows */
    placeholder: Texture;
    /** The page-material factory for this tier ("back" for the leaf's back face) */
    makeMaterial: (side: "front" | "back") => Material;
    /** Paper thickness either side of the spine at a pair of spreads */
    stacks: (leftSpread: number, rightSpread: number) => { left: number; right: number };
    readInput: (state: RoomState) => FlipInput;
    /** A drag finished a turn: the store's spread becomes `to` */
    onTurn: (to: number) => void;
    /** A click on a page's outer edge */
    onStep: (dir: 1 | -1) => void;
    /** A click inside a page (not on its turning edge) */
    onPageClick?: (page: number) => void;
    /** Cursor over the inside of a page */
    pageCursor?: (page: number) => string;
    /** A sheet under the left bundle showing this page while it folds (the magazine's cover) */
    underLeftPage?: number | null;
    /** Extra parts in the left and right bundles and the open frame (boards, spine, band) */
    left?: ReactNode;
    right?: ReactNode;
    frame?: ReactNode;
    onFrame?: (frame: FlipFrame) => void;
    /** Spreads to keep drawn while it lies shut on the table (the magazine's cover) */
    restSpreads?: number[];
}

/** The outer part of a page that turns it (fraction of the page width from the spine) */
const TURN_ZONE = 0.6;

/**
 * Render orders in the opaque pass, after the room's own (0, where the boards and other parts
 * stay): the contact shadow, the paper (stacks and the sheet under the left bundle), the turn
 * shadow on the page under a turning leaf, the leaf
 */
const DRAW = { contact: 1, paper: 2, turnShadow: 3, leaf: 4 } as const;

/**
 * Blend a shadow (black, its strength in alpha) in the opaque pass, as NormalBlending would in
 * the transparent one, so it keeps its place in DRAW instead of going after everything opaque
 */
function blendInOpaquePass(material: Material): void {
    material.transparent = false;
    material.blending = CustomBlending;
    material.blendSrc = SrcAlphaFactor;
    material.blendDst = OneMinusSrcAlphaFactor;
    material.blendSrcAlpha = OneFactor;
    material.blendDstAlpha = OneMinusSrcAlphaFactor;
    material.depthWrite = false;
}

/**
 * Paper slab of unit height (scaled to the stack's thickness): top shows the page, sides the
 * edge strip. Bound pages dip into the gutter: over the first `gutter` metres past the hinge
 * the top climbs from the boards (gutterRise), so there's no cliff of paper at the spine.
 */
function stackGeometry(dims: FlipDims, side: 1 | -1, vFrom: number): BufferGeometry {
    const { leaf, hinge, depth, corner, gutter } = dims;
    const g = Math.min(gutter, (leaf - hinge) * 0.4);
    const flatFrom = hinge + g;
    const x0 = side > 0 ? flatFrom : -leaf;
    const x1 = side > 0 ? leaf : -flatFrom;
    const r = Math.min(corner, depth / 4);
    const radii: [number, number, number, number] = side > 0 ? [0, r, r, 0] : [r, 0, 0, r];
    const outline = roundedOutline(x0, -depth / 2, x1, depth / 2, radii, 5);
    let perimeter = 0;
    for (let i = 0; i < outline.length; i++) {
        const a = outline[i];
        const b = outline[(i + 1) % outline.length];
        perimeter += Math.hypot(b.x - a.x, b.z - a.z);
    }
    const topUv = (x: number, z: number): [number, number] => [0.5 + (0.5 * x) / leaf, vFrom + (1 - vFrom) * (1 - (z + depth / 2) / depth)];
    const sideV = (y: number) => vFrom * (0.12 + 0.76 * y);
    const flat = new SlabBuilder(1)
        .cap(0, outline, 1, true, topUv)
        .sides(0, outline, 0, 1, (s, y) => [0.2 + (0.6 * s) / perimeter, sideV(y)])
        .build();
    if (g <= 0) return flat;

    // The gutter: a curved strip of top from the hinge to where the flat part starts, and its head and tail walls
    const steps = 8;
    const positions: number[] = [];
    const normals: number[] = [];
    const uvs: number[] = [];
    const push = (x: number, y: number, z: number, n: [number, number, number], uv: [number, number]) => {
        positions.push(x, y, z);
        normals.push(n[0], n[1], n[2]);
        uvs.push(uv[0], uv[1]);
    };
    const z0 = -depth / 2;
    const z1 = depth / 2;
    for (let i = 0; i < steps; i++) {
        const da = hinge + (g * i) / steps;
        const db = hinge + (g * (i + 1)) / steps;
        const xa = side * da;
        const xb = side * db;
        const ya = gutterRise(da, hinge, g);
        const yb = gutterRise(db, hinge, g);
        const na = normal2(side * gutterSlope(da + 1e-6, hinge, g));
        const nb = normal2(side * gutterSlope(db - 1e-6, hinge, g));
        // Top, facing up: (xa, z0) → (xa, z1) → (xb, z0) is counter-clockwise from above when side > 0
        const quad: Array<[number, number, number, [number, number, number]]> =
            side > 0
                ? [
                      [xa, ya, z0, na],
                      [xa, ya, z1, na],
                      [xb, yb, z0, nb],
                      [xb, yb, z0, nb],
                      [xa, ya, z1, na],
                      [xb, yb, z1, nb],
                  ]
                : [
                      [xa, ya, z0, na],
                      [xb, yb, z0, nb],
                      [xa, ya, z1, na],
                      [xb, yb, z0, nb],
                      [xb, yb, z1, nb],
                      [xa, ya, z1, na],
                  ];
        for (const [x, y, z, n] of quad) push(x, y, z, n, topUv(x, z));
        // Head (z0, facing −z) and tail (z1, facing +z) walls under the curve
        for (const [z, facing] of [
            [z0, -1],
            [z1, 1],
        ] as const) {
            const n: [number, number, number] = [0, 0, facing];
            const ccw = (facing > 0) === (side > 0);
            const wall: Array<[number, number]> = ccw
                ? [
                      [xa, 0],
                      [xb, 0],
                      [xb, yb],
                      [xa, 0],
                      [xb, yb],
                      [xa, ya],
                  ]
                : [
                      [xa, 0],
                      [xb, yb],
                      [xb, 0],
                      [xa, 0],
                      [xa, ya],
                      [xb, yb],
                  ];
            for (const [x, y] of wall) push(x, y, z, n, [0.5, sideV(y)]);
        }
    }
    const curve = new BufferGeometry();
    curve.setAttribute("position", new Float32BufferAttribute(positions, 3));
    curve.setAttribute("normal", new Float32BufferAttribute(normals, 3));
    curve.setAttribute("uv", new Float32BufferAttribute(uvs, 2));
    flat.clearGroups();
    const merged = mergeGeometries([flat, curve]) ?? flat;
    if (merged !== flat) flat.dispose();
    curve.dispose();
    merged.computeBoundingSphere();
    return merged;
}

/** The up-facing normal of a slope dy/dx = `slope` (in the x–y plane) */
function normal2(slope: number): [number, number, number] {
    const l = Math.hypot(slope, 1);
    return [-slope / l, 1 / l, 0];
}

/** The sheet under the left bundle, facing down, read as the right half of its texture */
function underGeometry(dims: FlipDims, vFrom: number): BufferGeometry {
    const { leaf, depth } = dims;
    const geometry = new BufferGeometry();
    const z0 = -depth / 2;
    const z1 = depth / 2;
    // Facing down: counter-clockwise seen from below
    const positions = [-leaf, 0, z0, 0, 0, z0, -leaf, 0, z1, 0, 0, z0, 0, 0, z1, -leaf, 0, z1];
    const uv = (x: number, z: number) => [0.5 + 0.5 * (-x / leaf), vFrom + (1 - vFrom) * (1 - (z + depth / 2) / depth)];
    const uvs = [...uv(-leaf, z0), ...uv(0, z0), ...uv(-leaf, z1), ...uv(0, z0), ...uv(0, z1), ...uv(-leaf, z1)];
    geometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
    geometry.setAttribute("normal", new Float32BufferAttribute(Array.from({ length: 6 }, () => [0, -1, 0]).flat(), 3));
    geometry.setAttribute("uv", new Float32BufferAttribute(uvs, 2));
    return geometry;
}

let shadowTexture: CanvasTexture | null = null;
let shadowUsers = 0;

/** A soft rounded-rectangle contact shadow, shared by everything on the table */
function acquireShadowTexture(): CanvasTexture {
    shadowUsers++;
    if (shadowTexture) return shadowTexture;
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 128;
    const ctx = canvas.getContext("2d");
    if (ctx) {
        try {
            ctx.filter = "blur(9px)";
        } catch {
            /* no filters: a harder edge */
        }
        ctx.fillStyle = "#000";
        ctx.beginPath();
        ctx.roundRect(24, 24, 80, 80, 10);
        ctx.fill();
    }
    shadowTexture = new CanvasTexture(canvas);
    shadowTexture.colorSpace = SRGBColorSpace;
    return shadowTexture;
}

function releaseShadowTexture(): void {
    shadowUsers = Math.max(0, shadowUsers - 1);
    if (shadowUsers === 0 && shadowTexture) {
        shadowTexture.dispose();
        shadowTexture = null;
    }
}

/** The shared texture on `material` while it's mounted: returns the let-go */
function holdShadowTexture(material: MeshBasicMaterial): () => void {
    material.map = acquireShadowTexture();
    material.needsUpdate = true;
    return () => {
        material.map = null;
        releaseShadowTexture();
    };
}

/**
 * The contact shadow's quad: 128 px texture with 24 px of blur margin round an 80 px body.
 * Blended in the opaque pass (render it at DRAW.contact): what it lies under must draw after it
 * to cover it, since it floats over the table and is pulled toward the camera to beat it.
 *
 * The shared texture is held from a layout effect (before the first frame draws it), never from
 * render: a render that doesn't commit (a sibling suspends, React starts over) would take a hold
 * nobody gives back, and the texture, never disposed, would keep every renderer that drew it
 * (and its WebGL context) alive, one more each visit to the room
 */
export function useContactShadow(opacity = 0.55): { geometry: PlaneGeometry; material: MeshBasicMaterial } {
    const parts = useMemo(() => {
        const geometry = new PlaneGeometry(1, 1);
        geometry.rotateX(-Math.PI / 2);
        const material = new MeshBasicMaterial({ color: 0x000000, opacity, toneMapped: false });
        blendInOpaquePass(material);
        material.name = "table-contact-shadow";
        material.polygonOffset = true;
        material.polygonOffsetFactor = -2;
        material.polygonOffsetUnits = -2;
        return { geometry, material };
    }, [opacity]);
    useLayoutEffect(() => {
        const release = holdShadowTexture(parts.material);
        return () => {
            parts.geometry.dispose();
            parts.material.dispose();
            release();
        };
    }, [parts]);
    return parts;
}

/** The shadow quad's scale for a footprint w × d (the texture's body is 80 of 128 px) */
export const SHADOW_SCALE = 128 / 80;

interface DragState {
    pointerId: number;
    side: 1 | -1;
    startX: number;
    startY: number;
    localX: number;
    corner: number;
    s: number;
    page: number;
    dragging: boolean;
    at: number;
}

/**
 * The shadow a turning leaf throws on the page under it: a dark film over that page from the
 * gutter out to just past where the leaf's free edge hangs over it, fading over the last few
 * centimetres, strongest while the leaf is low over the page. One quad, drawn only mid-turn
 */
function createTurnShadow(): { geometry: PlaneGeometry; material: ShaderMaterial } {
    // Unit quad lying flat, x 0 … 1 out from the spine, z −0.5 … 0.5
    const geometry = new PlaneGeometry(1, 1);
    geometry.rotateX(-Math.PI / 2);
    geometry.translate(0.5, 0, 0);
    const material = new ShaderMaterial({
        uniforms: { uFrom: { value: 0 }, uTo: { value: 1 }, uEdge: { value: 0.5 }, uFade: { value: 0.03 }, uStrength: { value: 0 } },
        vertexShader: /* glsl */ `
            uniform float uFrom;
            uniform float uTo;
            varying float vX;
            void main() {
                vX = mix(uFrom, uTo, position.x);
                gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
            }
        `,
        fragmentShader: /* glsl */ `
            uniform float uFrom;
            uniform float uEdge;
            uniform float uFade;
            uniform float uStrength;
            varying float vX;
            void main() {
                // Darkest under the leaf, easing off past its edge; a little lighter by the gutter
                float a = 1.0 - smoothstep(uEdge - uFade * 0.25, uEdge + uFade, vX);
                a *= mix(0.7, 1.0, smoothstep(uFrom, uFrom + 0.03, vX));
                gl_FragColor = vec4(0.0, 0.0, 0.0, a * uStrength);
            }
        `,
        side: DoubleSide,
        toneMapped: false,
    });
    // Under the leaf in the draw order (DRAW.turnShadow): it darkens the page, never the leaf lying down onto it
    blendInOpaquePass(material);
    material.name = "page-turn-shadow";
    return { geometry, material };
}

export function PageFlipView(props: PageFlipViewProps) {
    const { rig, dims, placement, textures, vFrom, placeholder, name } = props;
    const camera = useThree((state) => state.camera);
    const scene = useThree((state) => state.scene);
    const gl = useThree((state) => state.gl);
    const invalidate = useThree((state) => state.invalidate);
    const stage = useThree((state) => state.events.connected) as HTMLElement | undefined;

    const total = dims.paper + dims.board * 2;
    const latest = useRef(props);
    useEffect(() => {
        latest.current = props;
    });

    const parts = useMemo(() => {
        const leaf = new LeafSurface(dims.leaf, dims.depth, 22, 10, vFrom);
        leaf.setSpans({ u0: 0.5, u1: 1 }, { u0: 0, u1: 0.5 });
        return {
            leaf,
            leftStack: stackGeometry(dims, -1, vFrom),
            rightStack: stackGeometry(dims, 1, vFrom),
            under: underGeometry(dims, vFrom),
        };
    }, [dims, vFrom]);
    useEffect(
        () => () => {
            parts.leaf.dispose();
            parts.leftStack.dispose();
            parts.rightStack.dispose();
            parts.under.dispose();
        },
        [parts]
    );

    const makeMaterial = props.makeMaterial;
    const materials = useMemo(
        () => ({
            left: makeMaterial("front"),
            right: makeMaterial("front"),
            leafFront: makeMaterial("front"),
            leafBack: makeMaterial("back"),
            under: makeMaterial("front"),
        }),
        [makeMaterial]
    );
    useEffect(() => () => Object.values(materials).forEach((material) => material.dispose()), [materials]);

    const shadow = useContactShadow(0.5);
    const turnShadow = useMemo(() => createTurnShadow(), []);
    useEffect(
        () => () => {
            turnShadow.geometry.dispose();
            turnShadow.material.dispose();
        },
        [turnShadow]
    );

    const place = useRef<Group>(null);
    const lift = useRef<Group>(null);
    const leftPivot = useRef<Group>(null);
    const rightPivot = useRef<Group>(null);
    const leftStack = useRef<Mesh>(null);
    const rightStack = useRef<Mesh>(null);
    const under = useRef<Mesh>(null);
    const leafFront = useRef<Mesh>(null);
    const leafBack = useRef<Mesh>(null);
    const shadowMesh = useRef<Mesh>(null);
    const turnShadowMesh = useRef<Mesh>(null);

    const motion = useRef({ hover: 0, key: "", moving: false, first: true, cursor: "" });
    const drag = useRef<DragState | null>(null);
    /** Takes the drag's window listeners off (set while a drag is live) */
    const detachDrag = useRef<(() => void) | null>(null);

    const setCursor = (cursor: string) => {
        if (motion.current.cursor === cursor) return;
        motion.current.cursor = cursor;
        styleCursor(stage, cursor);
    };

    // Leaving: no stranded cursor, drag listeners or continuous flag
    useEffect(
        () => () => {
            if (motion.current.cursor) styleCursor(stage, "");
            setContinuous(name, false);
        },
        [stage, name]
    );

    const assign = (material: Material, page: number | null) => {
        const map = page === null || page < 0 ? placeholder : (textures.get(spreadOfPage(page)) ?? placeholder);
        const m = material as Material & { map: Texture | null; emissiveMap?: Texture | null };
        if (m.map !== map) {
            m.map = map;
            if ("emissiveMap" in m) m.emissiveMap = map;
        }
    };

    useFrame((_, delta) => {
        const p = latest.current;
        const dt = Math.min(delta, 1 / 20);
        const input = p.readInput(useRoomStore.getState());
        const m = motion.current;
        let moved = rig.update(dt, input);
        if (m.first) {
            m.first = false;
            moved = true;
        }

        // Hover: only while it rests closed on the table
        const hoverTo = input.hovered && !input.open && rig.p === 0 && rig.closed ? 1 : 0;
        const hover = input.reduced ? hoverTo : approachTo(m.hover, hoverTo, dt * 7);
        if (hover !== m.hover) {
            m.hover = hover;
            moved = true;
        }

        const layout = rig.layout();
        const resting = !input.open && rig.closed && rig.p === 0;
        const key = `${layoutKey(layout)}|${resting}|${input.open ? Math.round(input.target) : -1}`;
        const thickness = p.stacks(layout.leftSpread, layout.rightSpread);

        if (key !== m.key) {
            m.key = key;
            moved = true;
            // The spreads on show and any a turn is about to need (the next one each way); shut on
            // the table, only what its outside shows
            const wanted = new Set<number>(resting ? (p.restSpreads ?? []) : [layout.leftSpread, layout.rightSpread]);
            if (!resting) {
                if (layout.leaf) wanted.add(layout.leaf.index).add(layout.leaf.index + 1);
                if (input.open) {
                    const target = Math.round(input.target);
                    for (const s of [target - 1, target, target + 1]) if (s >= 0 && s < rig.config.spreads) wanted.add(s);
                }
                if (p.underLeftPage !== undefined && p.underLeftPage !== null) wanted.add(spreadOfPage(p.underLeftPage));
            }
            textures.keep(wanted);
        }

        // Placement: from the table to the reading pose
        const g = place.current;
        if (g) {
            const { rest, spine, arc } = placement;
            const cos = Math.cos(rest.yaw);
            const sin = Math.sin(rest.yaw);
            const ox = rest.position[0] - (rest.width / 2) * cos;
            const oz = rest.position[2] + (rest.width / 2) * sin;
            const k = smooth01(rig.p);
            const arcY = arc * Math.sin(Math.PI * rig.p);
            g.position.set(ox + (spine[0] - ox) * k, rest.position[1] + (spine[1] - rest.position[1]) * k + arcY, oz + (spine[2] - oz) * k);
            g.rotation.set(0, rest.yaw * (1 - k), 0);
            const s = shadowMesh.current;
            if (s) {
                const leftOut = dims.board > 0 ? rig.o : thickness.left > 0 ? rig.o : layout.leaf ? clamp01(layout.leaf.f * 2) : 0;
                const rightOut = dims.board > 0 ? 1 - rig.q : 1;
                const width = rest.width;
                const x0 = -width * leftOut;
                const x1 = Math.max(width * rightOut, x0 + 0.02);
                s.position.set((x0 + x1) / 2, 0.0008 - arcY, 0);
                s.scale.set((x1 - x0) * SHADOW_SCALE, 1, rest.depth * SHADOW_SCALE);
                (s.material as MeshBasicMaterial).opacity = 0.5 * (1 - 0.35 * m.hover) * (1 - 0.5 * Math.sin(Math.PI * rig.p));
            }
        }
        if (lift.current) lift.current.position.y = m.hover * placement.hoverLift;
        if (leftPivot.current) leftPivot.current.rotation.z = -Math.PI * (1 - rig.o) + m.hover * placement.hoverCrack;
        if (rightPivot.current) rightPivot.current.rotation.z = Math.PI * rig.q;

        // Stacks: height and the page on top
        const ls = leftStack.current;
        if (ls) {
            ls.visible = thickness.left > 1e-5;
            ls.scale.y = Math.max(thickness.left, 1e-5);
            ls.position.y = dims.board + 0.0001;
            assign(ls.material as Material, layout.leftPage);
        }
        const rs = rightStack.current;
        if (rs) {
            rs.visible = thickness.right > 1e-5;
            rs.scale.y = Math.max(thickness.right, 1e-5);
            rs.position.y = dims.board + 0.0001;
            assign(rs.material as Material, layout.rightPage);
        }
        const us = under.current;
        if (us) {
            const page = p.underLeftPage;
            us.visible = page !== undefined && page !== null && thickness.left > 0 && rig.o < 0.999;
            if (us.visible) assign(us.material as Material, page as number);
        }

        // The leaf in the air
        const lf = leafFront.current;
        const lb = leafBack.current;
        if (lf && lb) {
            const leaf = layout.leaf;
            lf.visible = lb.visible = leaf !== null;
            if (leaf) {
                const y0 = dims.board + thickness.right + 0.0004;
                const y1 = dims.board + thickness.left + 0.0004;
                parts.leaf.shape({
                    f: leaf.f,
                    dir: leaf.dir,
                    corner: leaf.corner,
                    y0,
                    y1,
                    floorRight: y0 - 0.0002,
                    floorLeft: y1 - 0.0002,
                    floppy: dims.floppy,
                    base: dims.board + 0.0004,
                    gutter: Math.min(dims.gutter, (dims.leaf - dims.hinge) * 0.4),
                    hinge: dims.hinge,
                });
                assign(lf.material as Material, leaf.front);
                assign(lb.material as Material, leaf.back);
            }
            // Its shadow on the page under it: on the right page until it stands up, then the left
            const ts = turnShadowMesh.current;
            if (ts) {
                const angle = leaf ? Math.PI * smooth01(leaf.f) : 0;
                const over = Math.cos(angle);
                const lift = Math.sin(angle);
                ts.visible = leaf !== null && lift > 0.02;
                if (ts.visible) {
                    const side = over >= 0 ? 1 : -1;
                    const from = dims.hinge + Math.min(dims.gutter, (dims.leaf - dims.hinge) * 0.4);
                    const fade = 0.03;
                    const edge = Math.max(from, dims.leaf * Math.abs(over));
                    const to = Math.min(dims.leaf, edge + fade);
                    const u = (ts.material as ShaderMaterial).uniforms;
                    u.uFrom.value = from;
                    u.uTo.value = Math.max(to, from + 0.001);
                    u.uEdge.value = edge;
                    u.uFade.value = fade;
                    // Up to a quarter darker, most while the leaf is low over the page; nothing at all
                    // by the time it's hidden (lift 0.02), so it fades out as the leaf lands instead of popping
                    u.uStrength.value = 0.25 * clamp01((lift - 0.02) * 2.25) * (0.55 + 0.45 * Math.abs(over));
                    ts.position.set(side * from, dims.board + (side > 0 ? thickness.right : thickness.left) + 0.0003, 0);
                    ts.scale.set(side * Math.max(to - from, 0.001), 1, dims.depth);
                }
            }
        }

        // The room's environment at each material's own strength (not the scene's dim default)
        if (scene.environment) applyEnvironment(Object.values(materials), scene.environment);

        p.onFrame?.({ rig, layout, thickness, hover: m.hover, moved });

        if (moved) invalidate();
        if (moved !== m.moving) {
            m.moving = moved;
            setContinuous(name, moved);
        }
    });

    // ── Pointer ────────────────────────────────────────────────────────────────

    const pageInfo = (event: ThreeEvent<PointerEvent>, side: 1 | -1) => {
        const group = lift.current;
        if (!group) return null;
        const local = group.worldToLocal(event.point.clone());
        const layout = rig.layout();
        return {
            local,
            s: Math.abs(local.x) / dims.leaf,
            corner: Math.max(-1, Math.min(1, local.z / (dims.depth / 2))),
            page: side > 0 ? layout.rightPage : layout.leftPage,
        };
    };

    const interactive = () => {
        const input = latest.current.readInput(useRoomStore.getState());
        return input.open && rig.p >= 1 && !rig.busy;
    };

    const onMove = (side: 1 | -1) => (event: ThreeEvent<PointerEvent>) => {
        if (drag.current) return;
        const info = pageInfo(event, side);
        if (!info || !interactive()) {
            rig.setPeek(side, 0, false);
            setCursor("");
            return;
        }
        event.stopPropagation();
        const reduced = useRoomStore.getState().reducedMotion;
        const edge = info.s > TURN_ZONE && rig.canTurn(side);
        if (edge) {
            if (!reduced) rig.setPeek(side, info.corner, true);
            setCursor("grab");
        } else {
            rig.setPeek(side, 0, false);
            setCursor(latest.current.pageCursor?.(info.page) ?? "");
        }
        invalidate();
    };

    const onOut = (side: 1 | -1) => () => {
        if (drag.current) return;
        rig.setPeek(side, 0, false);
        setCursor("");
        invalidate();
    };

    const onDown = (side: 1 | -1) => (event: ThreeEvent<PointerEvent>) => {
        // One drag at a time: a second finger doesn't start another (or strand the first one's listeners)
        if (drag.current || !interactive() || event.nativeEvent.button !== 0) return;
        const info = pageInfo(event, side);
        if (!info) return;
        event.stopPropagation();
        const native = event.nativeEvent;
        drag.current = {
            pointerId: native.pointerId,
            side,
            startX: native.clientX,
            startY: native.clientY,
            localX: info.local.x,
            corner: info.corner,
            s: info.s,
            page: info.page,
            dragging: false,
            at: performance.now(),
        };
        const element = gl.domElement;
        const move = (e: PointerEvent) => {
            const d = drag.current;
            if (!d || e.pointerId !== d.pointerId) return;
            const now = performance.now();
            const dt = Math.max(1e-3, (now - d.at) / 1000);
            d.at = now;
            if (!d.dragging) {
                if (Math.hypot(e.clientX - d.startX, e.clientY - d.startY) < DRAG_SLOP) return;
                if (useRoomStore.getState().reducedMotion || !rig.beginDrag(d.side, d.corner)) return;
                d.dragging = true;
                setCursor("grabbing");
                setContinuous(name, true);
            }
            const group = lift.current;
            if (!group) return;
            const point = pointerOnPlane(e.clientX, e.clientY, element, camera, group, total);
            if (!point) return;
            rig.dragTo(dragProgress(point.x - d.localX, dims.leaf, d.side), dt);
            invalidate();
        };
        const up = (e: PointerEvent) => {
            const d = drag.current;
            if (!d || e.pointerId !== d.pointerId) return;
            detach();
            drag.current = null;
            if (d.dragging) {
                const result = rig.endDrag();
                if (result?.complete) latest.current.onTurn(result.to);
                setCursor("");
            } else if (e.type === "pointerup") {
                if (d.s > TURN_ZONE && rig.canTurn(d.side)) latest.current.onStep(d.side);
                else latest.current.onPageClick?.(d.page);
            }
            invalidate();
        };
        const detach = () => {
            window.removeEventListener("pointermove", move, true);
            window.removeEventListener("pointerup", up, true);
            window.removeEventListener("pointercancel", up, true);
            if (detachDrag.current === detach) detachDrag.current = null;
        };
        detachDrag.current?.();
        detachDrag.current = detach;
        window.addEventListener("pointermove", move, true);
        window.addEventListener("pointerup", up, true);
        window.addEventListener("pointercancel", up, true);
    };

    // A drag in progress when this unmounts: let it go, listeners and all
    useEffect(
        () => () => {
            detachDrag.current?.();
            if (drag.current?.dragging) rig.endDrag();
            drag.current = null;
        },
        [rig]
    );

    return (
        <group ref={place}>
            <mesh ref={shadowMesh} geometry={shadow.geometry} material={shadow.material} raycast={noRaycast} renderOrder={DRAW.contact} />
            <group ref={lift}>
                <group ref={leftPivot} position={[0, total / 2, 0]}>
                    <group position={[0, -total / 2, 0]}>
                        <mesh
                            ref={leftStack}
                            geometry={parts.leftStack}
                            material={materials.left}
                            renderOrder={DRAW.paper}
                            onPointerMove={onMove(-1)}
                            onPointerOut={onOut(-1)}
                            onPointerDown={onDown(-1)}
                        />
                        <mesh ref={under} geometry={parts.under} material={materials.under} renderOrder={DRAW.paper} raycast={noRaycast} visible={false} />
                        {props.left}
                    </group>
                </group>
                <group ref={rightPivot} position={[0, total / 2, 0]}>
                    <group position={[0, -total / 2, 0]}>
                        <mesh
                            ref={rightStack}
                            geometry={parts.rightStack}
                            material={materials.right}
                            renderOrder={DRAW.paper}
                            onPointerMove={onMove(1)}
                            onPointerOut={onOut(1)}
                            onPointerDown={onDown(1)}
                        />
                        {props.right}
                    </group>
                </group>
                <mesh ref={leafFront} geometry={parts.leaf.front} material={materials.leafFront} renderOrder={DRAW.leaf} raycast={noRaycast} visible={false} />
                <mesh ref={leafBack} geometry={parts.leaf.back} material={materials.leafBack} renderOrder={DRAW.leaf} raycast={noRaycast} visible={false} />
                <mesh ref={turnShadowMesh} geometry={turnShadow.geometry} material={turnShadow.material} renderOrder={DRAW.turnShadow} raycast={noRaycast} visible={false} />
                {props.frame}
            </group>
        </group>
    );
}

/** Give lit materials the room's environment map directly, so their own envMapIntensity applies */
export function applyEnvironment(materials: Material[], environment: Texture): void {
    for (const material of materials) {
        const standard = material as Material & { isMeshStandardMaterial?: boolean; envMap?: Texture | null };
        if (standard.isMeshStandardMaterial && standard.envMap !== environment) standard.envMap = environment;
    }
}

/** The cursor goes on the stage, which owns the pointer stream (as Hotspot's does) */
function styleCursor(stage: HTMLElement | undefined, cursor: string): void {
    if (stage) stage.style.cursor = cursor;
}

function approachTo(value: number, to: number, step: number): number {
    if (value < to) return Math.min(to, value + step);
    if (value > to) return Math.max(to, value - step);
    return value;
}

/** The spread a page is seen on: page 0 on spread 0, then two pages a spread */
export function spreadOfPage(page: number): number {
    return page <= 0 ? 0 : Math.floor((page + 1) / 2);
}
