/**
 * The crate flip, as numbers: where each case sits and how far it leans for a given
 * (damped, fractional) browse position. The scene calls these every frame from refs, so
 * they allocate nothing on the hot path except stockOffsets, which runs once.
 *
 * Conventions: `i` is an item's index in the crate, `s` the browse position (a float while
 * it glides, an integer at rest). Items before `s` are flipped forward toward the viewer;
 * the one at `s` stands up; the rest lean back a little more the further behind they are.
 * Angles are radians, negative toward the viewer.
 */

export interface LeanOptions {
    /** How far a flipped case falls toward the viewer, default ~58° */
    forward?: number;
    /** The furthest a case behind the current one leans back, default ~9° */
    back?: number;
}

const DEFAULT_FORWARD = 1.02;
const DEFAULT_BACK = 0.16;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const smoothstep = (t: number) => t * t * (3 - 2 * t);

/** 0 for items at or behind `s`, rising smoothly to 1 for items a whole step or more in front */
export function flipAmount(i: number, s: number): number {
    return smoothstep(clamp(s - i, 0, 1));
}

/**
 * The lean of item `i` at browse position `s`. `k` sets how quickly the cases behind the
 * current one reach the full back lean (in items); it is continuous everywhere, so a
 * damped `s` never makes a case jump.
 */
export function lean(i: number, s: number, k = 1.5, options: LeanOptions = {}): number {
    const forward = options.forward ?? DEFAULT_FORWARD;
    const back = options.back ?? DEFAULT_BACK;
    const d = i - s;
    if (d < 0) return -forward * flipAmount(i, s);
    return back * (1 - Math.exp(-d / Math.max(k, 1e-3)));
}

/**
 * How far along the crate's row (metres from the front wall) item `i` sits: its slot, less
 * a gap that opens in front of the current case so its cover can be seen.
 */
export function rowOffset(i: number, s: number, pitch: number, gap: number): number {
    return i * pitch - gap * flipAmount(i, s);
}

/** A whole index inside the crate */
export function clampIndex(index: number, count: number): number {
    if (count <= 0 || !Number.isFinite(index)) return 0;
    return clamp(Math.round(index), 0, count - 1);
}

/** Framerate-independent exponential approach, the same curve as maath's damp */
export function damp(current: number, target: number, lambda: number, dt: number): number {
    return current + (target - current) * (1 - Math.exp(-lambda * dt));
}

/** Whether a damped value is close enough to stop animating (and stop rendering) */
export function settled(current: number, target: number, epsilon = 1e-3): boolean {
    return Math.abs(current - target) < epsilon;
}

export interface FlickOptions {
    /** Seconds of travel a flick carries, default 0.25 */
    carry?: number;
    /** The most items one flick can travel, default 4 */
    maxStep?: number;
}

/**
 * Where a drag release lands. `velocity` is in items per second, positive toward the back
 * of the crate; a slow release settles on the nearest case.
 */
export function flickTarget(current: number, velocity: number, count: number, options: FlickOptions = {}): number {
    const carry = options.carry ?? 0.25;
    const maxStep = options.maxStep ?? 4;
    const travel = clamp(velocity * carry, -maxStep, maxStep);
    return clampIndex(current + travel, count);
}

/** The fractional browse position while dragging: `dx` pixels moved since `start`, `pxPerItem` pixels per case */
export function dragPosition(start: number, dx: number, pxPerItem: number, count: number): number {
    const raw = start + dx / Math.max(pxPerItem, 1);
    // A little rubber band past either end
    if (raw < 0) return raw * 0.25;
    if (raw > count - 1) return count - 1 + (raw - (count - 1)) * 0.25;
    return raw;
}

/** One wheel notch (or trackpad burst) is one case; returns the new target index */
export function wheelStep(current: number, deltaY: number, count: number): number {
    if (deltaY === 0) return clampIndex(current, count);
    return clampIndex(current + Math.sign(deltaY), count);
}

/** An extra copy standing behind a front copy: offsets from the front copy's slot */
export interface StockOffset {
    /** Metres further back along the row */
    row: number;
    /** Metres sideways and up, so the stack looks hand-filed */
    side: number;
    up: number;
    /** Radians of twist about the vertical axis */
    yaw: number;
}

/** A small deterministic PRNG (mulberry32), so the stock looks the same on every visit */
function seeded(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** A stable number for a slug */
export function hashSlug(slug: string): number {
    let h = 2166136261;
    for (let i = 0; i < slug.length; i++) h = Math.imul(h ^ slug.charCodeAt(i), 16777619);
    return h >>> 0;
}

/** How many extra copies stand behind an item's front copy: 2 or 3 */
export function stockCount(slug: string): number {
    return 2 + (hashSlug(slug) % 2);
}

/** The extra copies behind an item, `copyPitch` metres apart */
export function stockOffsets(slug: string, copyPitch: number, count = stockCount(slug)): StockOffset[] {
    const random = seeded(hashSlug(slug));
    return Array.from({ length: count }, (_, index) => ({
        row: (index + 1) * copyPitch,
        side: (random() - 0.5) * 0.006,
        up: random() * 0.004,
        yaw: (random() - 0.5) * 0.05,
    }));
}

export interface CrateSlot {
    /** Index of the item it belongs to */
    item: number;
    /** 0 for the front copy, 1.. for stock copies behind it */
    copy: number;
    /** Metres along the row at rest (before any gap opens) */
    row: number;
    side: number;
    up: number;
    yaw: number;
}

export interface CrateLayout {
    slots: CrateSlot[];
    /** The row length the slots fill, metres */
    length: number;
    /** Where each item's front copy sits along the row, metres */
    starts: number[];
}

/**
 * Every instance in the crate, front copies and stock, in draw order. One item takes its
 * front copy plus its stock, `copyPitch` apart; items are `copyPitch * (stock + 1) + spacing` apart.
 */
export function crateLayout(slugs: ReadonlyArray<string>, copyPitch: number, spacing: number): CrateLayout {
    const slots: CrateSlot[] = [];
    const starts: number[] = [];
    let row = 0;
    slugs.forEach((slug, item) => {
        starts.push(row);
        slots.push({ item, copy: 0, row, side: 0, up: 0, yaw: 0 });
        const stock = stockOffsets(slug, copyPitch);
        stock.forEach((offset, index) =>
            slots.push({ item, copy: index + 1, row: row + offset.row, side: offset.side, up: offset.up, yaw: offset.yaw })
        );
        row += copyPitch * (stock.length + 1) + spacing;
    });
    return { slots, length: Math.max(0, row - spacing), starts };
}

/** A slot's place along the row at browse position `s`, with the gap open in front of the current item */
export function slotRow(slot: CrateSlot, s: number, gap: number): number {
    return slot.row - gap * flipAmount(slot.item, s);
}

// ── The box's footprint (the baked room's crate.box guard) ──────────────────

/** The box's outer width across its two lanes (two 156 mm lanes, a 4 mm partition, 5 mm walls) */
export const CRATE_OUTER_WIDTH = 0.156 * 2 + 0.004 + 0.005 * 2;
/** The box's wall height, from its base */
export const CRATE_WALL_HEIGHT = 0.115;

export interface Bounds3 {
    min: [number, number, number];
    max: [number, number, number];
}

/**
 * The crate box's world-space axis-aligned bounds for a box `outerLength` long: its base centre at
 * `anchor` (stations ANCHORS.crate), turned `yaw` about y (stations CRATE_YAW). The baked room's
 * crate.box was exported at one length; the catalog decides the length, so the scene compares
 * this with the glb part's bounds and draws the live box when they differ by more than 1 mm.
 */
export function crateBoxBounds(
    outerLength: number,
    anchor: readonly [number, number, number],
    yaw: number,
    width = CRATE_OUTER_WIDTH,
    height = CRATE_WALL_HEIGHT
): Bounds3 {
    const c = Math.abs(Math.cos(yaw));
    const s = Math.abs(Math.sin(yaw));
    const hx = (c * width) / 2 + (s * outerLength) / 2;
    const hz = (s * width) / 2 + (c * outerLength) / 2;
    return {
        min: [anchor[0] - hx, anchor[1], anchor[2] - hz],
        max: [anchor[0] + hx, anchor[1] + height, anchor[2] + hz],
    };
}

/** The largest difference (metres) between two bounds' corners */
export function boundsDelta(a: Bounds3, b: { min: readonly number[]; max: readonly number[] }): number {
    let worst = 0;
    for (let i = 0; i < 3; i++) worst = Math.max(worst, Math.abs(a.min[i] - b.min[i]), Math.abs(a.max[i] - b.max[i]));
    return worst;
}
