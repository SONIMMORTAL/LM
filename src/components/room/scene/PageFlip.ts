"use client";
"use no memo";

import { BufferAttribute, BufferGeometry, Float32BufferAttribute, Plane, Raycaster, Vector2, Vector3, type Camera, type Object3D } from "three";
import { bendPoint, dragProgress, pageCurl, settleTurn } from "@/lib/room/blackbook";

/**
 * The page-flip engine the black book and the magazine share. Three parts:
 *
 *  - LeafSurface: one leaf of paper as a grid of vertices, bent on the CPU each frame it moves
 *    (a few hundred vertices, cheaper than a skinned mesh and the same to look at). The bend is
 *    lib/room/blackbook's: pageCurl gives the turn angle and how much the paper bends, bendPoint
 *    wraps it round a cylinder without stretching it. The dragged corner leads and the far one
 *    lags, and on the way down the free edge trails instead of leading, as paper does. Front and
 *    back are two geometries sharing positions and normals, each with its own uvs, so the two
 *    sides of a leaf can show two pages (a FrontSide and a BackSide mesh).
 *  - FlipRig: what is showing and what moves, frame by frame: the move from where the thing
 *    lies on the table to the reading pose (`p`), the left bundle folding open or shut (`o`:
 *    the book's front board with the pages read so far, or a magazine opened straight at a
 *    page), the book's back board folding over at the end (`q`), and one leaf turning at a
 *    time toward the store's spread (riffling when it's several away). A drag takes a leaf by
 *    its corner; a hovered corner peels up a little.
 *  - Small helpers: the pointer on the book's plane, slabs with rounded corners.
 *
 * Nothing here reads the store: the components feed it targets and render what it says.
 */

export function clamp01(x: number): number {
    return x < 0 ? 0 : x > 1 ? 1 : x;
}

export function smooth01(x: number): number {
    const t = clamp01(x);
    return t * t * (3 - 2 * t);
}

/** Move `value` toward `to` by at most `step` */
export function approach(value: number, to: number, step: number): number {
    if (value < to) return Math.min(to, value + step);
    if (value > to) return Math.max(to, value - step);
    return value;
}

// ── Leaf surface ───────────────────────────────────────────────────────────────

/** A horizontal span of a texture: a whole page (0…1) or half of a two-page spread */
export interface UvSpan {
    u0: number;
    u1: number;
}

export const FULL_SPAN: UvSpan = { u0: 0, u1: 1 };

export interface LeafShape {
    /** 0 lying on the right of the spine … 1 lying on the left */
    f: number;
    /** Which way it's travelling: +1 forward (right to left), −1 back */
    dir: 1 | -1;
    /** The corner being led by: +1 the near one (toward the reader), −1 the far one, 0 neither */
    corner: number;
    /** Spine height while it lies on the right (f = 0) and on the left (f = 1) */
    y0: number;
    y1: number;
    /** Never below these (the stacks' tops), right and left of the spine */
    floorRight: number;
    floorLeft: number;
    /** How much it bends: 1 a sketchbook leaf, more for a magazine's thin coated paper */
    floppy?: number;
    /**
     * Bound pages dip into the gutter: with `gutter` (m) the leaf hinges at `base` (the boards'
     * top) and rises over its first `gutter` metres past `hinge` to the stack it lies on, as the
     * stacks' own tops do (gutterRise)
     */
    base?: number;
    gutter?: number;
    hinge?: number;
}

/** How far up its stack a bound page is, `d` metres out from the spine: 0 at the hinge, 1 past the gutter */
export function gutterRise(d: number, hinge: number, gutter: number): number {
    if (gutter <= 0) return 1;
    const t = Math.min(1, Math.max(0, (d - hinge) / gutter));
    return 1 - (1 - t) * (1 - t);
}

/** gutterRise's slope (per metre) */
export function gutterSlope(d: number, hinge: number, gutter: number): number {
    if (gutter <= 0) return 0;
    const t = (d - hinge) / gutter;
    if (t <= 0 || t >= 1) return 0;
    return (2 * (1 - t)) / gutter;
}

/**
 * One leaf: `width` from the spine (local x = 0 … width) by `depth` (z −depth/2 far edge …
 * +depth/2 near edge), turning about the z axis. Lying flat on the right its front faces up.
 */
export class LeafSurface {
    readonly front = new BufferGeometry();
    readonly back = new BufferGeometry();
    private readonly positions: Float32Array;
    private readonly normals: Float32Array;
    private readonly uvFront: Float32Array;
    private readonly uvBack: Float32Array;
    private readonly position: BufferAttribute;
    private readonly normal: BufferAttribute;
    private readonly frontUv: BufferAttribute;
    private readonly backUv: BufferAttribute;
    private spans: [UvSpan, UvSpan] = [FULL_SPAN, FULL_SPAN];

    constructor(
        readonly width: number,
        readonly depth: number,
        readonly cols: number,
        readonly rows: number,
        /** Where the page starts up the texture: the bottom strip below it holds the page edges */
        readonly vFrom = 0
    ) {
        const count = (cols + 1) * (rows + 1);
        this.positions = new Float32Array(count * 3);
        this.normals = new Float32Array(count * 3);
        this.uvFront = new Float32Array(count * 2);
        this.uvBack = new Float32Array(count * 2);
        const index: number[] = [];
        for (let j = 0; j < rows; j++) {
            for (let i = 0; i < cols; i++) {
                const a = j * (cols + 1) + i;
                const b = a + cols + 1;
                // Counter-clockwise seen from above while it lies flat on the right
                index.push(a, b, a + 1, a + 1, b, b + 1);
            }
        }
        // BufferAttribute keeps the array (Float32BufferAttribute would copy it, and the writes below would go nowhere)
        this.position = new BufferAttribute(this.positions, 3);
        this.normal = new BufferAttribute(this.normals, 3);
        this.frontUv = new BufferAttribute(this.uvFront, 2);
        this.backUv = new BufferAttribute(this.uvBack, 2);
        this.position.setUsage(35048); // DynamicDrawUsage
        this.normal.setUsage(35048);
        for (const geometry of [this.front, this.back]) {
            geometry.setIndex(index);
            geometry.setAttribute("position", this.position);
            geometry.setAttribute("normal", this.normal);
        }
        this.front.setAttribute("uv", this.frontUv);
        this.back.setAttribute("uv", this.backUv);
        this.writeUvs();
        this.shape({ f: 0, dir: 1, corner: 0, y0: 0, y1: 0, floorLeft: -1, floorRight: -1 });
    }

    /** Which part of each texture the front and the back show */
    setSpans(front: UvSpan, back: UvSpan): void {
        if (this.spans[0] === front && this.spans[1] === back) return;
        this.spans = [front, back];
        this.writeUvs();
    }

    private writeUvs(): void {
        const { cols, rows } = this;
        const [front, back] = this.spans;
        for (let j = 0; j <= rows; j++) {
            for (let i = 0; i <= cols; i++) {
                const k = (j * (cols + 1) + i) * 2;
                const s = i / cols;
                const v = this.vFrom + (1 - this.vFrom) * (1 - j / rows);
                // The front reads from the spine outward; the back (a left-hand page) has its spine on the right
                this.uvFront[k] = front.u0 + (front.u1 - front.u0) * s;
                this.uvFront[k + 1] = v;
                this.uvBack[k] = back.u0 + (back.u1 - back.u0) * (1 - s);
                this.uvBack[k + 1] = v;
            }
        }
        this.frontUv.needsUpdate = true;
        this.backUv.needsUpdate = true;
    }

    /** Bend and turn the leaf */
    shape(leaf: LeafShape): void {
        const { width, depth, cols, rows, positions, normals } = this;
        const { f, dir, corner } = leaf;
        const floppy = leaf.floppy ?? 1;
        // How far along its own journey it is: forward from the right, or back from the left
        const m = dir > 0 ? f : 1 - f;
        const curl = pageCurl(m);
        const angle = Math.PI * smooth01(f);
        // The free edge leads on the way up and trails on the way down
        const lead = dir * (1 - 2 * smooth01((m - 0.3) / 0.5));
        const bend = curl.curl * lead * floppy;
        const twist = 0.26 * Math.sin(Math.PI * m) * dir;
        const gutter = leaf.gutter ?? 0;
        const hinge = leaf.hinge ?? 0;
        const base = gutter > 0 ? (leaf.base ?? 0) : 0;
        const w = smooth01(f);
        const pivot = gutter > 0 ? base : leaf.y0 + (leaf.y1 - leaf.y0) * w;
        /** How high the stack it's leaving / landing on stands over the base */
        const rise = gutter > 0 ? (leaf.y0 - base) * (1 - w) + (leaf.y1 - base) * w : 0;
        const lift = curl.lift * width;
        for (let j = 0; j <= rows; j++) {
            const t = (j / rows) * 2 - 1;
            const k = corner * t;
            const rowBend = bend * (1 + 0.5 * k);
            const a = Math.min(Math.PI, Math.max(0, angle + twist * k));
            const ca = Math.cos(a);
            const sa = Math.sin(a);
            const z = -depth / 2 + (depth * j) / rows;
            for (let i = 0; i <= cols; i++) {
                const u = (width * i) / cols;
                const [bx, by] = bendPoint(u, rowBend, width);
                const theta = Math.abs(rowBend) < 1e-6 ? 0 : (u * rowBend) / width;
                let x = bx * ca - by * sa;
                let y = bx * sa + by * ca + pivot + lift * smooth01(u / (0.2 * width)) + rise * gutterRise(u, hinge, gutter);
                let nx = -Math.sin(theta + a);
                let ny = Math.cos(theta + a);
                const top = x >= 0 ? leaf.floorRight : leaf.floorLeft;
                const floor = gutter > 0 ? base + (top - base) * gutterRise(Math.abs(x), hinge, gutter) : top;
                if (y < floor) {
                    y = floor;
                    nx = 0;
                    ny = a > Math.PI / 2 ? -1 : 1;
                }
                if (!Number.isFinite(x)) x = 0;
                const p = (j * (cols + 1) + i) * 3;
                positions[p] = x;
                positions[p + 1] = y;
                positions[p + 2] = z;
                normals[p] = nx;
                normals[p + 1] = ny;
                normals[p + 2] = 0;
            }
        }
        this.position.needsUpdate = true;
        this.normal.needsUpdate = true;
    }

    dispose(): void {
        this.front.dispose();
        this.back.dispose();
    }
}

// ── The rig: placement, bundles, turns ─────────────────────────────────────────

export interface FlipTurn {
    /** The spread it started from */
    from: number;
    dir: 1 | -1;
    /** 0 where it started … 1 landed on the other side */
    m: number;
    /** Where it's heading: 1 on over, 0 back where it came from */
    heading: 0 | 1;
    dragging: boolean;
    corner: number;
    /** m per second while it moves on its own */
    speed: number;
    /** m per second the hand was moving at release */
    velocity: number;
}

export interface FlipRigConfig {
    /** Spreads 0 (closed on the front) … spreads − 1 */
    spreads: number;
    /**
     * The book: spread 0 is the front board folded over the pages (`o` = 0), and the last spread
     * is the back board folded over (`q` = 1); paper turns stay between them. A magazine: the
     * cover is a leaf like any other, turned from spread 0.
     */
    boards: boolean;
}

export interface FlipRigInput {
    /** Taken up to the reading pose */
    open: boolean;
    /** The store's spread */
    target: number;
    reduced: boolean;
}

/** How long the moves take, seconds */
const PLACE_TIME = 0.6;
const FOLD_TIME = 0.62;
const TURN_TIME = 0.78;
const RIFFLE_TIME = 0.3;
/** More than this many leaves away, the rest is a cut */
const MAX_RIFFLE = 4;
/** A drag's release finishes at this rate (m per second) */
const SETTLE_SPEED = 2.4;
/** How far a hovered corner peels up (m) */
export const PEEK = 0.045;

export class FlipRig {
    /** 0 lying where it rests on the table … 1 at the reading pose */
    p = 0;
    /** The left bundle: 1 lying open on the left … 0 folded over onto the right */
    o = 1;
    /** The book's back board: 0 lying on the right … 1 folded over onto the left */
    q = 0;
    /** The spread the pages lie open at (between turns) */
    shown = 0;
    turn: FlipTurn | null = null;
    /** A fold in progress */
    fold: { which: "o" | "q"; to: 0 | 1; then?: () => void } | null = null;
    /** A corner peeled up under the pointer: which way, which corner, how far (0 … 1 of PEEK) */
    peek = { dir: 1 as 1 | -1, corner: 0, amount: 0, want: 0 };
    /** Bumped whenever what lies where changes (stacks, page textures) */
    version = 0;

    constructor(readonly config: FlipRigConfig) {
        if (config.boards) {
            this.o = 0;
            this.shown = 1;
        }
    }

    get last(): number {
        return this.config.spreads - 1;
    }

    /** The lowest and highest spread a paper turn reaches */
    get paperMin(): number {
        return this.config.boards ? 1 : 0;
    }

    get paperMax(): number {
        return this.config.boards ? this.last - 1 : this.last;
    }

    /** The spread a visitor sees right now (between moves) */
    get displayed(): number {
        if (this.config.boards) {
            if (this.o < 1) return 0;
            if (this.q > 0) return this.last;
        }
        return this.shown;
    }

    /** Lying shut, so it can go back to its place on the table */
    get closed(): boolean {
        if (this.turn || this.fold) return false;
        return this.config.boards ? this.o === 0 && this.q === 0 : this.shown === 0 && this.o === 1;
    }

    get busy(): boolean {
        return this.turn !== null || this.fold !== null;
    }

    private touch(): void {
        this.version++;
    }

    /** Snap to a state with no animation (first mount) */
    snap(open: boolean, target: number): void {
        const t = Math.min(this.last, Math.max(0, Math.round(target)));
        this.turn = null;
        this.fold = null;
        this.p = open ? 1 : 0;
        if (this.config.boards) {
            const shut = !open || t === 0;
            this.o = shut ? 0 : 1;
            this.q = open && t === this.last ? 1 : 0;
            this.shown = Math.min(this.paperMax, Math.max(this.paperMin, t));
        } else {
            this.o = 1;
            this.shown = open ? t : 0;
        }
        this.touch();
    }

    /** One frame. Returns whether anything moved */
    update(dt: number, input: FlipRigInput): boolean {
        const { reduced } = input;
        const open = input.open;
        const target = open ? Math.min(this.last, Math.max(0, Math.round(input.target))) : 0;
        let moving = false;

        // Placement: out to the reading pose first; back to the table only once it's shut
        const pTo = open ? 1 : this.closed ? 0 : this.p;
        const p = reduced ? pTo : approach(this.p, pTo, dt / PLACE_TIME);
        if (p !== this.p) {
            this.p = p;
            moving = true;
        }

        // The peel under the pointer
        const peekTo = this.turn || this.fold || reduced ? 0 : this.peek.want;
        const amount = reduced ? peekTo : approach(this.peek.amount, peekTo, dt * 5);
        if (amount !== this.peek.amount) {
            this.peek.amount = amount;
            moving = true;
            if (amount === 0 || this.peek.amount === peekTo) this.touch();
        }

        // Contents move once it's mostly in front of the reader (or straight away when putting it down)
        if (open && this.p < 0.6 && !reduced) return moving;

        if (this.fold) {
            const fold = this.fold;
            const value = fold.which === "o" ? this.o : this.q;
            const next = reduced ? fold.to : approach(value, fold.to, dt / FOLD_TIME);
            if (fold.which === "o") this.o = next;
            else this.q = next;
            moving = true;
            if (next === fold.to) {
                this.fold = null;
                fold.then?.();
                this.touch();
            }
            return moving;
        }

        if (this.turn) {
            const turn = this.turn;
            if (turn.dragging) return true;
            const paperTarget = this.config.boards ? Math.min(this.paperMax, Math.max(this.paperMin, target)) : target;
            const onward = turn.dir > 0 ? paperTarget > turn.from : paperTarget < turn.from;
            turn.heading = onward ? 1 : 0;
            turn.m = reduced ? turn.heading : approach(turn.m, turn.heading, dt * turn.speed);
            moving = true;
            if (turn.m === turn.heading) {
                if (turn.heading === 1) this.shown = turn.from + turn.dir;
                this.turn = null;
                this.touch();
            }
            return moving;
        }

        this.plan(target, open, reduced);
        if (this.fold || this.turn) moving = true;
        return moving;
    }

    private plan(target: number, open: boolean, reduced: boolean): void {
        if (this.config.boards) {
            const last = this.last;
            if (this.q > 0 && target !== last) return this.startFold("q", 0);
            if (this.o === 0) {
                if (target >= 1) {
                    // Opened straight at a page: the split moves while it's shut
                    const at = Math.min(this.paperMax, Math.max(this.paperMin, target));
                    if (at !== this.shown) {
                        this.shown = at;
                        this.touch();
                    }
                    this.startFold("o", 1);
                }
                return;
            }
            if (target === 0) return this.startFold("o", 0);
            if (target === last) {
                if (this.shown < this.paperMax) return this.startTurn(this.paperMax, reduced);
                if (this.q < 1) return this.startFold("q", 1);
                return;
            }
            if (target !== this.shown) this.startTurn(target, reduced);
            return;
        }
        // The magazine
        if (target === this.shown) return;
        if (target === 0 && (this.shown > 1 || !open)) {
            // Put down (or shut from deep inside): the left side folds over as one
            this.startFold("o", 0, () => {
                this.shown = 0;
                this.o = 1;
            });
            return;
        }
        if (this.shown === 0 && target > 1) {
            // Opened straight at an article: the pages fold open together
            this.shown = target;
            this.o = 0;
            this.touch();
            this.startFold("o", 1);
            return;
        }
        this.startTurn(target, reduced);
    }

    private startFold(which: "o" | "q", to: 0 | 1, then?: () => void): void {
        this.fold = { which, to, then };
        this.touch();
    }

    private startTurn(target: number, reduced: boolean): void {
        const dir: 1 | -1 = target > this.shown ? 1 : -1;
        let distance = Math.abs(target - this.shown);
        if (reduced) {
            this.shown = target;
            this.touch();
            return;
        }
        if (distance > MAX_RIFFLE) {
            this.shown = target - dir * MAX_RIFFLE;
            distance = MAX_RIFFLE;
        }
        const peeked = this.peek.dir === dir && this.peek.amount > 0 ? this.peek.amount * PEEK : 0;
        this.turn = {
            from: this.shown,
            dir,
            m: peeked,
            heading: 1,
            dragging: false,
            corner: this.peek.amount > 0 ? this.peek.corner : 0.6,
            speed: 1 / (distance > 1 ? RIFFLE_TIME : TURN_TIME),
            velocity: 0,
        };
        this.peek.amount = 0;
        this.peek.want = 0;
        this.touch();
    }

    /** Whether a leaf can be turned that way from where it lies open */
    canTurn(dir: 1 | -1): boolean {
        if (this.busy || this.p < 1) return false;
        if (this.config.boards && (this.o < 1 || this.q > 0)) return false;
        return dir > 0 ? this.shown < this.paperMax : this.shown > this.paperMin;
    }

    /** Take a leaf by its corner. False when there's nothing to turn that way */
    beginDrag(dir: 1 | -1, corner: number): boolean {
        if (!this.canTurn(dir)) return false;
        const peeked = this.peek.dir === dir ? this.peek.amount * PEEK : 0;
        this.turn = { from: this.shown, dir, m: peeked, heading: 1, dragging: true, corner, speed: SETTLE_SPEED, velocity: 0 };
        this.peek.amount = 0;
        this.peek.want = 0;
        this.touch();
        return true;
    }

    /** The hand moved: `m` from lib/room/blackbook dragProgress */
    dragTo(m: number, dt: number): void {
        const turn = this.turn;
        if (!turn?.dragging) return;
        const next = clamp01(m);
        if (dt > 0) turn.velocity = turn.velocity * 0.6 + ((next - turn.m) / dt) * 0.4;
        turn.m = next;
    }

    /** Let go: true when the leaf goes on over (the caller then moves the store's spread) */
    endDrag(): { complete: boolean; to: number } | null {
        const turn = this.turn;
        if (!turn?.dragging) return null;
        turn.dragging = false;
        const complete = settleTurn(turn.m, turn.velocity);
        turn.heading = complete ? 1 : 0;
        turn.speed = SETTLE_SPEED;
        return { complete, to: turn.from + turn.dir };
    }

    /** Peel a corner up under the pointer (or let it down with want 0) */
    setPeek(dir: 1 | -1, corner: number, want: boolean): void {
        if (want && !this.canTurn(dir)) want = false;
        if (want) {
            if (this.peek.dir !== dir && this.peek.amount > 0) return;
            this.peek.dir = dir;
            this.peek.corner = corner;
        }
        this.peek.want = want ? 1 : 0;
    }

    /**
     * What lies where right now: the spreads whose stacks show on each side, the pages on top of
     * them, and the leaf in the air (a turn or a peel), if any.
     */
    layout(): FlipLayout {
        const turn = this.turn;
        const peeking = !turn && this.peek.amount > 0;
        if (turn || peeking) {
            const dir = turn ? turn.dir : this.peek.dir;
            const from = turn ? turn.from : this.shown;
            const lo = Math.min(from, from + dir);
            const m = turn ? turn.m : this.peek.amount * PEEK;
            return {
                leftSpread: lo,
                rightSpread: lo + 1,
                leftPage: 2 * lo - 1,
                rightPage: 2 * (lo + 1),
                leaf: { index: lo, front: 2 * lo, back: 2 * lo + 1, f: dir > 0 ? m : 1 - m, dir, corner: turn ? turn.corner : this.peek.corner },
            };
        }
        const s = this.shown;
        return { leftSpread: s, rightSpread: s, leftPage: 2 * s - 1, rightPage: 2 * s, leaf: null };
    }
}

export interface FlipLayout {
    /** The spreads whose stack heights the left and right sides show */
    leftSpread: number;
    rightSpread: number;
    /** The page lying on top of each side (−1: none) */
    leftPage: number;
    rightPage: number;
    leaf: { index: number; front: number; back: number; f: number; dir: 1 | -1; corner: number } | null;
}

/** A key that changes whenever the layout's pages or stacks change (not with the leaf's motion) */
export function layoutKey(layout: FlipLayout): string {
    return `${layout.leftSpread}|${layout.rightSpread}|${layout.leaf ? `${layout.leaf.index}` : "-"}`;
}

// ── The pointer on the page plane ──────────────────────────────────────────────

const raycaster = new Raycaster();
const ndc = new Vector2();
const plane = new Plane();
const hit = new Vector3();
const normal = new Vector3();

/**
 * Where a pointer at client (x, y) meets the horizontal plane at local height `y` of `object`,
 * in `object`'s local frame; null when the ray runs parallel to it
 */
export function pointerOnPlane(
    clientX: number,
    clientY: number,
    element: HTMLElement,
    camera: Camera,
    object: Object3D,
    y: number
): Vector3 | null {
    const rect = element.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    ndc.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    raycaster.setFromCamera(ndc, camera);
    object.updateWorldMatrix(true, false);
    const origin = new Vector3(0, y, 0).applyMatrix4(object.matrixWorld);
    normal.set(0, 1, 0).transformDirection(object.matrixWorld);
    plane.setFromNormalAndCoplanarPoint(normal, origin);
    if (!raycaster.ray.intersectPlane(plane, hit)) return null;
    return object.worldToLocal(hit.clone());
}

export { dragProgress };

/** Pointer travel (px) before a press on a page becomes a drag */
export const DRAG_SLOP = 6;

// ── Slabs with rounded corners ─────────────────────────────────────────────────

/** Maps a point on a cap (x, z) or a side (perimeter distance s, height y) to uv */
export type CapUv = (x: number, z: number) => [number, number];
export type SideUv = (s: number, y: number) => [number, number];

interface OutlinePoint {
    x: number;
    z: number;
    /** Outward normal at a rounded point; null at a sharp corner (each side uses its own) */
    n: [number, number] | null;
}

/**
 * A rectangle's outline from (x0, z0) to (x1, z1), counter-clockwise seen from above,
 * with each corner rounded by its own radius (0 for square): [x0z0, x1z0, x1z1, x0z1]
 */
export function roundedOutline(x0: number, z0: number, x1: number, z1: number, radii: [number, number, number, number], segments = 6): OutlinePoint[] {
    // Corners in CCW order seen from above (+y toward the eye, x right, z toward the viewer):
    // going (x0, z1) → (x1, z1) → (x1, z0) → (x0, z0) is counter-clockwise from above
    const corners: Array<{ x: number; z: number; r: number; start: number }> = [
        { x: x0, z: z1, r: radii[3], start: Math.PI / 2 },
        { x: x1, z: z1, r: radii[2], start: 0 },
        { x: x1, z: z0, r: radii[1], start: -Math.PI / 2 },
        { x: x0, z: z0, r: radii[0], start: Math.PI },
    ];
    const points: OutlinePoint[] = [];
    for (const corner of corners) {
        const sx = corner.x === x0 ? 1 : -1;
        const sz = corner.z === z0 ? 1 : -1;
        if (corner.r <= 0) {
            points.push({ x: corner.x, z: corner.z, n: null });
            continue;
        }
        const cx = corner.x + sx * corner.r;
        const cz = corner.z + sz * corner.r;
        // The arc runs from the edge before to the edge after, turning the same way as the outline
        for (let i = 0; i <= segments; i++) {
            const angle = corner.start + Math.PI / 2 + (-(Math.PI / 2) * i) / segments;
            const nx = Math.cos(angle);
            const nz = Math.sin(angle);
            points.push({ x: cx + nx * corner.r, z: cz + nz * corner.r, n: [nx, nz] });
        }
    }
    return points;
}

/** Collects slab triangles into flat arrays, with geometry groups (one per material) */
export class SlabBuilder {
    private groups: Array<{ positions: number[]; normals: number[]; uvs: number[] }> = [];

    constructor(groupCount: number) {
        for (let i = 0; i < groupCount; i++) this.groups.push({ positions: [], normals: [], uvs: [] });
    }

    private push(group: number, p: Vector3 | [number, number, number], n: [number, number, number], uv: [number, number]): void {
        const g = this.groups[group];
        if (Array.isArray(p)) g.positions.push(p[0], p[1], p[2]);
        else g.positions.push(p.x, p.y, p.z);
        g.normals.push(n[0], n[1], n[2]);
        g.uvs.push(uv[0], uv[1]);
    }

    /** A flat triangle fan over a convex outline at height y, facing up or down */
    cap(group: number, outline: OutlinePoint[], y: number, up: boolean, uv: CapUv): this {
        let cx = 0;
        let cz = 0;
        for (const point of outline) {
            cx += point.x;
            cz += point.z;
        }
        cx /= outline.length;
        cz /= outline.length;
        const n: [number, number, number] = [0, up ? 1 : -1, 0];
        for (let i = 0; i < outline.length; i++) {
            const a = outline[i];
            const b = outline[(i + 1) % outline.length];
            // The outline is counter-clockwise from above: centre, a, b faces up
            const tri = up ? [[cx, cz], [a.x, a.z], [b.x, b.z]] : [[cx, cz], [b.x, b.z], [a.x, a.z]];
            for (const [x, z] of tri) this.push(group, [x, y, z], n, uv(x, z));
        }
        return this;
    }

    /** The walls round an outline from y0 to y1, facing out */
    sides(group: number, outline: OutlinePoint[], y0: number, y1: number, uv: SideUv): this {
        if (y1 - y0 <= 1e-6) return this;
        let s = 0;
        for (let i = 0; i < outline.length; i++) {
            const a = outline[i];
            const b = outline[(i + 1) % outline.length];
            const dx = b.x - a.x;
            const dz = b.z - a.z;
            const length = Math.hypot(dx, dz);
            if (length < 1e-7) continue;
            // Outward for a counter-clockwise outline seen from above (x right, z toward the viewer):
            // in (x, z) itself that outline turns clockwise, so outward is (−dz, dx). (The walls'
            // winding already faces out; a sharp corner's wall takes this normal, and the other
            // sign lit the stretch from the spine's sharp corner as if it faced in: a grey bar
            // along the pages' and boards' front edges wherever point lights reach, Mid and High)
            const edge: [number, number] = [-dz / length, dx / length];
            const na = a.n ?? edge;
            const nb = b.n ?? edge;
            const s1 = s + length;
            const A0: [number, number, number] = [a.x, y0, a.z];
            const A1: [number, number, number] = [a.x, y1, a.z];
            const B0: [number, number, number] = [b.x, y0, b.z];
            const B1: [number, number, number] = [b.x, y1, b.z];
            const nA: [number, number, number] = [na[0], 0, na[1]];
            const nB: [number, number, number] = [nb[0], 0, nb[1]];
            this.push(group, A0, nA, uv(s, y0));
            this.push(group, B0, nB, uv(s1, y0));
            this.push(group, B1, nB, uv(s1, y1));
            this.push(group, A0, nA, uv(s, y0));
            this.push(group, B1, nB, uv(s1, y1));
            this.push(group, A1, nA, uv(s, y1));
            s = s1;
        }
        return this;
    }

    /** A flat quad strip from points along a path (each with a left and right edge), for bands and ribbons */
    strip(group: number, rails: Array<{ a: [number, number, number]; b: [number, number, number]; n: [number, number, number]; v: number }>, u0: number, u1: number): this {
        for (let i = 0; i < rails.length - 1; i++) {
            const p = rails[i];
            const q = rails[i + 1];
            this.push(group, p.a, p.n, [u0, p.v]);
            this.push(group, p.b, p.n, [u1, p.v]);
            this.push(group, q.b, q.n, [u1, q.v]);
            this.push(group, p.a, p.n, [u0, p.v]);
            this.push(group, q.b, q.n, [u1, q.v]);
            this.push(group, q.a, q.n, [u0, q.v]);
        }
        return this;
    }

    /** One non-indexed geometry with a group per material, in order */
    build(): BufferGeometry {
        const positions: number[] = [];
        const normals: number[] = [];
        const uvs: number[] = [];
        const geometry = new BufferGeometry();
        let start = 0;
        this.groups.forEach((group, index) => {
            positions.push(...group.positions);
            normals.push(...group.normals);
            uvs.push(...group.uvs);
            const count = group.positions.length / 3;
            geometry.addGroup(start, count, index);
            start += count;
        });
        geometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
        geometry.setAttribute("normal", new Float32BufferAttribute(normals, 3));
        geometry.setAttribute("uv", new Float32BufferAttribute(uvs, 2));
        geometry.computeBoundingSphere();
        return geometry;
    }
}
