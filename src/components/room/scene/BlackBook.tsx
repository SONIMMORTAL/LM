"use client";
"use no memo";

import { useCallback, useEffect, useMemo, useRef } from "react";
import { useThree } from "@react-three/fiber";
import { BackSide, BufferAttribute, BufferGeometry, FrontSide, type Color, type Material, type Mesh } from "three";
import { stackThickness, type BlackBook as BlackBookData } from "@/lib/room/blackbook";
import { BLACK_BOOK } from "@/lib/room/stations";
import { roomTextureSizes } from "@/lib/room/texture-sizes";
import { TIER_BUDGETS } from "@/lib/room/tier";
import { createBindingMaterial, createPaperMaterial, fibreNormal } from "../materials/paper";
import { useRoomStore, type RoomState } from "../store";
import { COVER_REGIONS, drawBookCover } from "../textures/book-cover";
import { CREAM, canvasTexture, drawBlankSpread, drawBookSpread, loadSpreadImages, pageFormat, whenBookFontsReady } from "../textures/book-pages";
import { Hotspot } from "./Hotspot";
import { noRaycast } from "./Lights";
import { FlipRig, SlabBuilder, gutterRise, roundedOutline, smooth01 } from "./PageFlip";
import { usePageFlipBridge } from "./PageFlipBridge";
import { SpreadTextures } from "./PageFlipTextures";
import { PageFlipView, applyEnvironment, type FlipDims, type FlipFrame, type FlipInput, type FlipPlacement } from "./PageFlipView";

/**
 * The black book on the coffee table: a black hardcover sketchbook, 21.5 × 30 cm and 21 mm
 * thick, pebbled cloth over 3 mm boards with rounded fore-edge corners, cream cartridge
 * pages, a black elastic band and a red ribbon marker. Its pages are store.blackbook
 * (lib/room/blackbook: the gallery's prints, taped in and captioned in marker).
 *
 *  - At the table: hover lifts it a little and cracks the cover against the band; click opens
 *    it (store.openBook): it slides round to face the couch, the band slips off and the cover
 *    swings open (PageFlip's rig).
 *  - Open: drag a page's outer edge across to turn it (it curls; let go past halfway or flick),
 *    click the edge, or use ←/→ and BookPanel's buttons (store.turnBookPage). Clicking a print
 *    opens it in the gallery's lightbox. The paper stacks either side thicken and thin as you
 *    read; the last spread closes the back board over.
 *  - Pages are drawn a spread at a time at 1024 px a page (768 desktop Mid, 512 Low desktops and
 *    Mid phones, 384 Low phones), prints at w=640 through /_next/image (heroCoverWidth for a
 *    print across both pages); only the open spread and its neighbours are held.
 * Reads the store; takes no props. Mounted by TableProps.
 */

const { width: W, depth: D, board: B, cornerRadius: R, position, yaw, openSpine } = BLACK_BOOK;
/** Closed thickness: boards and paper (a real 24-leaf sketchbook block) */
const T = 0.021;
const HINGE = 0.004;
/** The paper block sits this far inside the boards at the fore edge, head and tail */
const SQUARE = 0.003;

const DIMS: FlipDims = {
    leaf: W - SQUARE,
    // The sewn block meets in the middle; the boards' hinges (HINGE) sit under it
    hinge: 0,
    depth: D - SQUARE * 2,
    paper: T - B * 2,
    board: B,
    corner: R * 0.7,
    floppy: 1,
    gutter: 0.02,
};

const PLACEMENT: FlipPlacement = {
    rest: { position, yaw, width: W, depth: D },
    spine: openSpine,
    arc: 0.045,
    hoverLift: 0.006,
    hoverCrack: 0.022,
};

const HOTSPOT_ID = "black-book";

function readInput(state: RoomState): FlipInput {
    return { open: state.book.open, target: state.book.spread, reduced: state.reducedMotion, hovered: state.hoveredId === HOTSPOT_ID };
}

/** A board: cloth outside and round its edges, endpaper inside (atlas regions) */
function boardGeometry(side: 1 | -1): BufferGeometry {
    const x0 = side > 0 ? HINGE : -W;
    const x1 = side > 0 ? W : -HINGE;
    const radii: [number, number, number, number] = side > 0 ? [0, R, R, 0] : [R, 0, 0, R];
    const outline = roundedOutline(x0, -D / 2, x1, D / 2, radii, 6);
    const wb = W - HINGE;
    const [ou0, ov0, ou1, ov1] = COVER_REGIONS.outer;
    const [iu0, iv0, iu1, iv1] = COVER_REGIONS.inner;
    /** 0 at the spine … 1 at the fore edge */
    const across = (x: number) => Math.min(1, Math.max(0, (Math.abs(x) - HINGE) / wb));
    const down = (z: number) => 1 - (z + D / 2) / D;
    let perimeter = 0;
    for (let i = 0; i < outline.length; i++) {
        const a = outline[i];
        const b = outline[(i + 1) % outline.length];
        perimeter += Math.hypot(b.x - a.x, b.z - a.z);
    }
    // Group 1, the endpaper inside the board, takes the pages' own paper material (lit like the
    // paper beside it); group 0, the cloth outside and round the edges, the binding's
    return new SlabBuilder(2)
        .cap(1, outline, B, true, (x, z) => [iu0 + (iu1 - iu0) * across(x), iv0 + (iv1 - iv0) * down(z)])
        // Outside: the front board reads spine-first once it's shut over the pages; the back board
        // reads the same way up once it's turned over at the end
        .cap(0, outline, 0, false, (x, z) => [ou0 + (ou1 - ou0) * (side > 0 ? 1 - across(x) : across(x)), ov0 + (ov1 - ov0) * down(z)])
        .sides(0, outline, 0, B, (s) => [ou0 + 0.04 + 0.4 * (s / perimeter), 0.5])
        .build();
}

// ── The binding: spine cloth, elastic band, ribbon ─────────────────────────────

const SPINE_SEGMENTS = 8;
const BAND_POINTS = 26;
const RIBBON_POINTS = 14;
const BAND_WIDTH = 0.007;
const RIBBON_WIDTH = 0.0045;
/** Where the elastic runs, in from the fore edge */
const BAND_X = W - 0.024;

type V3 = [number, number, number];

interface PathPoint {
    p: V3;
    /** The surface's normal */
    n: V3;
    /** Across the strip */
    w: V3;
}

function rotate2(x: number, y: number, angle: number): [number, number] {
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    return [x * c - y * s, x * s + y * c];
}

function normalize(v: V3): V3 {
    const l = Math.hypot(v[0], v[1], v[2]) || 1;
    return [v[0] / l, v[1] / l, v[2] / l];
}

function lerp3(a: V3, b: V3, t: number): V3 {
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

/** The band hooked round the shut book, in the right bundle's frame */
function bandWrapped(): PathPoint[] {
    const points: PathPoint[] = [];
    const e = 0.0007;
    const z0 = -D / 2 - e;
    const z1 = D / 2 + e;
    const top = T + e;
    const across: V3 = [1, 0, 0];
    for (let i = 0; i < BAND_POINTS; i++) {
        const t = i / (BAND_POINTS - 1);
        // Down the far edge (4 points), over the top, down the near edge (4 points)
        if (i < 4) points.push({ p: [BAND_X, (top * i) / 3, z0], n: [0, 0, -1], w: across });
        else if (i >= BAND_POINTS - 4) points.push({ p: [BAND_X, (top * (BAND_POINTS - 1 - i)) / 3, z1], n: [0, 0, 1], w: across });
        else points.push({ p: [BAND_X, top, z0 + (z1 - z0) * ((t * (BAND_POINTS - 1) - 3) / (BAND_POINTS - 7))], n: [0, 1, 0], w: across });
    }
    return points;
}

/** Slipped off: a slack loop lying on the table past the fore edge */
function bandLoose(): PathPoint[] {
    const points: PathPoint[] = [];
    for (let i = 0; i < BAND_POINTS; i++) {
        const t = i / (BAND_POINTS - 1);
        const out = Math.pow(Math.sin(Math.PI * t), 0.55);
        const x = BAND_X + (W + 0.014 - BAND_X) * out + 0.003 * Math.sin(t * 9);
        const z = -(D / 2 + 0.002) * Math.cos(Math.PI * t);
        const y = i === 0 || i === BAND_POINTS - 1 ? B * 0.5 : 0.0011;
        points.push({ p: [x, y, z], n: [0, 1, 0], w: [0, 0, 0] });
    }
    // Across the strip: perpendicular to the path, in the table plane
    for (let i = 0; i < points.length; i++) {
        const a = points[Math.max(0, i - 1)].p;
        const b = points[Math.min(points.length - 1, i + 1)].p;
        points[i].w = normalize([-(b[2] - a[2]), 0, b[0] - a[0]]);
    }
    return points;
}

const BAND_WRAPPED = bandWrapped();
const BAND_LOOSE = bandLoose();

function rotateAboutPivot(p: V3, angle: number): V3 {
    const [x, y] = rotate2(p[0], p[1] - T / 2, angle);
    return [x, y + T / 2, p[2]];
}

function rotateDir(v: V3, angle: number): V3 {
    const [x, y] = rotate2(v[0], v[1], angle);
    return [x, y, v[2]];
}

class Binding {
    readonly geometry = new BufferGeometry();
    private readonly positions: Float32Array;
    private readonly normals: Float32Array;
    private readonly uvs: Float32Array;
    private cursor = 0;

    constructor() {
        const strips = SPINE_SEGMENTS + (BAND_POINTS - 1) + (RIBBON_POINTS - 1);
        // Two faces of six vertices per strip segment
        const count = strips * 12;
        this.positions = new Float32Array(count * 3);
        this.normals = new Float32Array(count * 3);
        this.uvs = new Float32Array(count * 2);
        // BufferAttribute keeps these arrays (Float32BufferAttribute would copy them)
        this.geometry.setAttribute("position", new BufferAttribute(this.positions, 3).setUsage(35048));
        this.geometry.setAttribute("normal", new BufferAttribute(this.normals, 3).setUsage(35048));
        this.geometry.setAttribute("uv", new BufferAttribute(this.uvs, 2).setUsage(35048));
    }

    private vertex(p: V3, n: V3, u: number, v: number): void {
        const i = this.cursor++;
        this.positions.set(p, i * 3);
        this.normals.set(n, i * 3);
        this.uvs[i * 2] = u;
        this.uvs[i * 2 + 1] = v;
    }

    /** A two-faced strip along `path`, `width` across, uv u along it from u0 to u1 and v across from v0 to v1 */
    private strip(path: PathPoint[], width: number, u0: number, u1: number, v0: number, v1: number): void {
        for (let i = 0; i < path.length - 1; i++) {
            const a = path[i];
            const b = path[i + 1];
            const ua = u0 + ((u1 - u0) * i) / (path.length - 1);
            const ub = u0 + ((u1 - u0) * (i + 1)) / (path.length - 1);
            const h = width / 2;
            const a0: V3 = [a.p[0] - a.w[0] * h, a.p[1] - a.w[1] * h, a.p[2] - a.w[2] * h];
            const a1: V3 = [a.p[0] + a.w[0] * h, a.p[1] + a.w[1] * h, a.p[2] + a.w[2] * h];
            const b0: V3 = [b.p[0] - b.w[0] * h, b.p[1] - b.w[1] * h, b.p[2] - b.w[2] * h];
            const b1: V3 = [b.p[0] + b.w[0] * h, b.p[1] + b.w[1] * h, b.p[2] + b.w[2] * h];
            // Wind each face so it faces along its normal: (b − a) × (w) gives the strip's own normal
            const t: V3 = [b.p[0] - a.p[0], b.p[1] - a.p[1], b.p[2] - a.p[2]];
            const cross: V3 = [t[1] * a.w[2] - t[2] * a.w[1], t[2] * a.w[0] - t[0] * a.w[2], t[0] * a.w[1] - t[1] * a.w[0]];
            const facing = cross[0] * a.n[0] + cross[1] * a.n[1] + cross[2] * a.n[2] >= 0;
            const front = facing ? [a0, b0, b1, a0, b1, a1] : [a0, b1, b0, a0, a1, b1];
            const uvFront = facing
                ? [ [ua, v0], [ub, v0], [ub, v1], [ua, v0], [ub, v1], [ua, v1] ]
                : [ [ua, v0], [ub, v1], [ub, v0], [ua, v0], [ua, v1], [ub, v1] ];
            const nA = a.n;
            const nB = b.n;
            for (let k = 0; k < 6; k++) {
                const p = front[k] as V3;
                const useB = p === b0 || p === b1;
                this.vertex(p, useB ? nB : nA, uvFront[k][0], uvFront[k][1]);
            }
            // The other face, wound the other way
            const back = facing ? [a0, b1, b0, a0, a1, b1] : [a0, b0, b1, a0, b1, a1];
            const uvBack = facing
                ? [ [ua, v0], [ub, v1], [ub, v0], [ua, v0], [ua, v1], [ub, v1] ]
                : [ [ua, v0], [ub, v0], [ub, v1], [ua, v0], [ub, v1], [ua, v1] ];
            for (let k = 0; k < 6; k++) {
                const p = back[k] as V3;
                const useB = p === b0 || p === b1;
                const n = useB ? nB : nA;
                this.vertex(p, [-n[0], -n[1], -n[2]], uvBack[k][0], uvBack[k][1]);
            }
        }
    }

    update(frame: FlipFrame): void {
        const { rig, thickness } = frame;
        this.cursor = 0;
        const angleL = -Math.PI * (1 - rig.o) + frame.hover * PLACEMENT.hoverCrack;
        const angleR = Math.PI * rig.q;

        // Spine cloth: from the front board's spine edge round to the back board's
        const a = rotateAboutPivot([-HINGE, B / 2, 0], angleL);
        const b = rotateAboutPivot([HINGE, B / 2, 0], angleR);
        const out = rotateDir([0, -1, 0], (angleL + angleR) / 2);
        const mid: V3 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, 0];
        const control: V3 = [mid[0] + out[0] * (T * 0.62 + HINGE * 0.5), Math.max(0.0004, mid[1] + out[1] * (T * 0.62 + HINGE * 0.5)), 0];
        const spine: PathPoint[] = [];
        for (let i = 0; i <= SPINE_SEGMENTS; i++) {
            const t = i / SPINE_SEGMENTS;
            const p: V3 = [
                (1 - t) * (1 - t) * a[0] + 2 * (1 - t) * t * control[0] + t * t * b[0],
                Math.max(0.0003, (1 - t) * (1 - t) * a[1] + 2 * (1 - t) * t * control[1] + t * t * b[1]),
                0,
            ];
            const tangent: V3 = [2 * (1 - t) * (control[0] - a[0]) + 2 * t * (b[0] - control[0]), 2 * (1 - t) * (control[1] - a[1]) + 2 * t * (b[1] - control[1]), 0];
            let n = normalize([tangent[1], -tangent[0], 0]);
            if (n[0] * out[0] + n[1] * out[1] < 0) n = [-n[0], -n[1], 0];
            spine.push({ p, n, w: [0, 0, 1] });
        }
        const [ou0] = COVER_REGIONS.outer;
        this.strip(spine, D, ou0 + 0.02, ou0 + 0.08, 0.02, 0.98);

        // The elastic: hooked round the shut book, slack once the cover opens, hooked again over the back
        const wrapped = Math.max(1 - smooth01(rig.o * 4), smooth01(rig.q));
        const band: PathPoint[] = BAND_WRAPPED.map((w, i) => {
            const l = BAND_LOOSE[i];
            const p = lerp3(l.p, w.p, wrapped);
            const n = normalize(lerp3(l.n, w.n, wrapped));
            const across = normalize(lerp3(l.w, w.w, wrapped));
            return { p: rotateAboutPivot(p, angleR), n: rotateDir(n, angleR), w: rotateDir(across, angleR) };
        });
        const [bu0, bv0, bu1, bv1] = COVER_REGIONS.band;
        this.strip(band, BAND_WIDTH, bu0 + 0.005, bu1 - 0.005, bv0 + 0.004, bv1 - 0.004);

        // The ribbon: down the gutter of the open spread (a slight S as it settles, lying on the
        // paper as it dips into the binding), over the tail edge and out across the table
        const gutterWidth = Math.min(DIMS.gutter, (DIMS.leaf - DIMS.hinge) * 0.4);
        const surface = (at: number) => B + 0.0001 + thickness.right * gutterRise(at, DIMS.hinge, gutterWidth) + 0.0003;
        const head = -(D / 2 - SQUARE) + 0.012;
        const tail = D / 2 - SQUARE;
        const x = 0.0045;
        const top = surface(x);
        const ribbon: PathPoint[] = [];
        for (let i = 0; i < RIBBON_POINTS; i++) {
            const t = i / (RIBBON_POINTS - 1);
            let p: V3;
            if (t <= 0.55) {
                const along = t / 0.55;
                const sx = x + 0.0025 * Math.sin(along * Math.PI * 1.6 + 0.4) * Math.sin(along * Math.PI);
                p = [sx, surface(sx), head + (tail - head) * along];
            } else if (t <= 0.7) {
                const k = (t - 0.55) / 0.15;
                p = [x + 0.002 * k, top * (1 - k) + 0.0007 * k, tail + 0.006 * Math.sin((k * Math.PI) / 2)];
            } else {
                const k = (t - 0.7) / 0.3;
                p = [x + 0.002 + 0.012 * k * k, 0.0007, tail + 0.006 + 0.05 * k];
            }
            ribbon.push({ p, n: [0, 1, 0], w: [1, 0, 0] });
        }
        if (rig.q > 0.01)
            for (const point of ribbon) {
                point.p = rotateAboutPivot(point.p, angleR);
                point.n = rotateDir(point.n, angleR);
            }
        const [ru0, rv0, ru1, rv1] = COVER_REGIONS.ribbon;
        this.strip(ribbon, RIBBON_WIDTH, ru0 + 0.02, ru1 - 0.02, rv0 + 0.003, rv1 - 0.003);

        const position = this.geometry.getAttribute("position");
        const normal = this.geometry.getAttribute("normal");
        const uv = this.geometry.getAttribute("uv");
        position.needsUpdate = true;
        normal.needsUpdate = true;
        uv.needsUpdate = true;
        this.geometry.setDrawRange(0, this.cursor);
        this.geometry.computeBoundingSphere();
    }

    dispose(): void {
        this.geometry.dispose();
    }
}

/** The endpaper's colour scale, so the lit board matches the lit pages (see BlackBook) */
const ENDPAPER_SCALE = 0.55;
const ENDPAPER_SCALE_LOW = 0.66;

export function BlackBook() {
    const book = useRoomStore((state) => state.blackbook);
    const tier = useRoomStore((state) => state.tier);
    const isPhone = useRoomStore((state) => state.isPhone);
    const station = useRoomStore((state) => state.station);
    const open = useRoomStore((state) => state.book.open);
    const invalidate = useThree((state) => state.invalidate);
    const gl = useThree((state) => state.gl);

    const budget = TIER_BUDGETS[tier];
    const small = tier === "low" || isPhone;
    // Each page's texture width (lib/room/texture-sizes): 1024 on High, 768 on desktop Mid, 512 on
    // Low desktops and Mid phones, 384 on Low phones (a page shows about 150 px wide there)
    const pageW = roomTextureSizes(tier, isPhone).bookPage;
    const format = useMemo(() => pageFormat(pageW, DIMS.leaf / DIMS.depth), [pageW]);
    const anisotropy = Math.min(small ? 4 : 8, gl.capabilities.getMaxAnisotropy());

    const rig = useMemo(() => new FlipRig({ spreads: book.spreads, boards: true }), [book]);

    const textures = useMemo(
        () =>
            new SpreadTextures({
                prefix: `book:${format.pageW}`,
                anisotropy,
                onReady: () => invalidate(),
                draw: async (spread) => {
                    if (spread <= 0 || spread >= book.spreads - 1) return null;
                    const [images] = await Promise.all([loadSpreadImages(book, spread, budget.heroCoverWidth), whenBookFontsReady()]);
                    return drawBookSpread(book, spread, format, images);
                },
            }),
        [book, format, anisotropy, budget.heroCoverWidth, invalidate]
    );
    useEffect(() => () => textures.dispose(), [textures]);

    // Blank paper (with its page edges) for whatever isn't drawn yet
    const placeholder = useMemo(() => canvasTexture(drawBlankSpread(pageFormat(128, DIMS.leaf / DIMS.depth), CREAM)), []);
    useEffect(() => () => placeholder.dispose(), [placeholder]);

    const fibre = useMemo(() => (tier === "low" ? null : fibreNormal(256)), [tier]);
    useEffect(() => () => fibre?.dispose(), [fibre]);

    const makeMaterial = useCallback(
        (side: "front" | "back"): Material =>
            createPaperMaterial(tier, { placeholder, normal: fibre, side: side === "back" ? BackSide : FrontSide, bounce: 0.22, gutter: { strength: 0.16, width: 0.04, vFrom: format.vFrom } }),
        [tier, placeholder, fibre, format.vFrom]
    );

    // The binding atlas (colour, normal, roughness): 1024 px on a desktop, 512 on Low and phones
    const coverSize = tier === "low" || isPhone ? 512 : 1024;
    const cover = useMemo(() => drawBookCover(coverSize, anisotropy), [coverSize, anisotropy]);
    useEffect(() => () => cover.dispose(), [cover]);
    const binding = useMemo(() => createBindingMaterial(tier, cover), [tier, cover]);
    useEffect(() => () => binding.dispose(), [binding]);
    // The endpapers: the paper material over the binding atlas (its endpaper region), so the inside
    // boards read as the same cream stock as the pages instead of the cloth's brighter lit look
    const endpaper = useMemo(() => {
        const material = createPaperMaterial(tier, { placeholder: cover.map, normal: fibre, side: FrontSide, bounce: 0.22, gutter: { strength: 0.16, width: 0.04, vFrom: COVER_REGIONS.inner[1] } });
        // The boards are lit about twice as strongly as the page stacks (measured on Mid and High:
        // the stacks are drawn squashed to their paper's thickness), so the endpaper's colour is
        // scaled to land on the pages' cream instead of clipping to white
        const scale = tier === "low" ? ENDPAPER_SCALE_LOW : ENDPAPER_SCALE;
        const m = material as Material & { color?: Color; emissive?: Color };
        m.color?.setScalar(scale);
        m.emissive?.multiplyScalar(scale);
        return material;
    }, [tier, cover, fibre]);
    useEffect(() => () => endpaper.dispose(), [endpaper]);
    const boardMaterials = useMemo(() => [binding, endpaper], [binding, endpaper]);
    // Shut on the table nothing shows the endpapers: one material (one draw call per board, the
    // overview's budget) until the book starts to open
    const frontBoard = useRef<Mesh>(null);
    const backBoard = useRef<Mesh>(null);

    const boards = useMemo(() => ({ front: boardGeometry(-1), back: boardGeometry(1) }), []);
    useEffect(
        () => () => {
            boards.front.dispose();
            boards.back.dispose();
        },
        [boards]
    );

    const spine = useMemo(() => new Binding(), []);
    useEffect(() => () => spine.dispose(), [spine]);
    const spineMesh = useRef<Mesh>(null);
    const spineReady = useRef(false);

    const stacks = useCallback(
        (leftSpread: number, rightSpread: number) => ({
            left: stackThickness(book, leftSpread, DIMS.paper).left,
            right: stackThickness(book, rightSpread, DIMS.paper).right,
        }),
        [book]
    );

    const scene = useThree((state) => state.scene);
    const onFrame = useCallback(
        (frame: FlipFrame) => {
            if (scene.environment) applyEnvironment([binding, endpaper], scene.environment);
            const shut = frame.rig.closed && frame.rig.p === 0;
            for (const board of [frontBoard.current, backBoard.current]) {
                if (!board) continue;
                const want = shut ? binding : boardMaterials;
                if (board.material !== want) board.material = want;
            }
            if (!frame.moved && spineReady.current) return;
            spineReady.current = true;
            spine.update(frame);
        },
        [spine, binding, endpaper, boardMaterials, scene]
    );

    const onPageClick = useCallback((page: number) => openPrint(book, page), [book]);
    const pageCursor = useCallback((page: number) => (book.pages[page]?.print ? "zoom-in" : ""), [book]);

    return (
        <>
            <PageFlipView
                name="black-book"
                rig={rig}
                dims={DIMS}
                placement={PLACEMENT}
                textures={textures}
                vFrom={format.vFrom}
                placeholder={placeholder}
                makeMaterial={makeMaterial}
                stacks={stacks}
                readInput={readInput}
                onTurn={(to) => useRoomStore.getState().setBookSpread(to)}
                onStep={(dir) => useRoomStore.getState().turnBookPage(dir)}
                onPageClick={onPageClick}
                pageCursor={pageCursor}
                onFrame={onFrame}
                left={<mesh ref={frontBoard} geometry={boards.front} material={binding} raycast={noRaycast} />}
                right={<mesh ref={backBoard} geometry={boards.back} material={binding} raycast={noRaycast} />}
                frame={<mesh ref={spineMesh} geometry={spine.geometry} material={binding} raycast={noRaycast} frustumCulled={false} />}
            />
            {station === "table" && !open && (
                <Hotspot
                    id={HOTSPOT_ID}
                    label="Black book"
                    position={[position[0], position[1] + T / 2 + 0.004, position[2]]}
                    rotation={[0, yaw, 0]}
                    size={[W + 0.03, T + 0.02, D + 0.03]}
                    onSelect={() => useRoomStore.getState().openBook()}
                />
            )}
        </>
    );
}

/** A click on a page: its print, up in the lightbox */
function openPrint(book: BlackBookData, page: number): void {
    const print = book.pages[page]?.print;
    if (print) usePageFlipBridge.getState().openLightbox(print.id);
}

