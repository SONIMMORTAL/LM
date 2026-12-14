/**
 * The cashier's outings: now and then he leaves the counter, strolls to a spot in the room, does
 * what fits it (a groove at the stereo, a look at the TV and a head scratch or a shrug, a dig
 * behind the crate, a sit on the couch) and strolls home. Pure (no three, no DOM): lib/room/cashier
 * owns when an outing starts and what interrupts it; this owns the map and one outing's steps.
 *
 * Metres, the room's axes (x left to right, z from the back wall at −3.5 to the shutter at +3.5).
 * He faces +z at yaw 0; yaw grows toward +x.
 *
 * The map is a small graph of waypoints with straight edges, every one of which keeps his radius
 * (CASHIER.radius, 0.22) off every piece of furniture (tests/room-cashier-wander). The one tight
 * place is the 0.44 m gap between the coffee table and the couch, where he stands to sit down.
 *
 * He only ever wanders while the visitor is at the overview (every stop and every stretch of every
 * route is in some other station's shot: the second plan, section 1.5); what happens when the
 * visitor leaves is lib/room/cashier's.
 */

import { CASHIER } from "../stations.ts";
import { CLIP_CHEST, CLIP_FEET, isSeatClip, stanceFromRoot, turned, wrapAngle, type AnyClip, type Placed, type Point } from "./feet.ts";
import type { MutterPlace } from "./mutters.ts";
import { CASHIER_MANIFEST } from "./manifest.generated.ts";
import { CASHIER_MOVES, type CashierMove } from "./moves.generated.ts";

const DEG = Math.PI / 180;

// ── The couch ──────────────────────────────────────────────────────────────────

/**
 * Where he sits: the right-hand cushion, his hips joint at (x, z) (the cushion's front edge: he
 * perches, because the clips tuck his feet under his knees and any deeper his calves are in the
 * couch front), facing the stereo wall (yaw 180°: the couch's back is to the overview camera).
 * The clips sit at chair height (hips 0.445 m) and the cushion's top is 0.56 m, so seated he is
 * lifted `lift`, his seat a couple of centimetres into the cushion, and his feet hang 0.22 m off
 * the floor: the true fit of a 1.45 m kid on a full-size couch. `sitDownShort`: sitting down lands
 * this far short of the seat point and the fade into the seated idle scoots him back.
 */
export const SEAT = { x: 0.55, z: 1.0, lift: 0.24, yaw: Math.PI, sitDownShort: 0.05 } as const;

/** The lift for a height of his hips joint over his root: none standing, all of it seated (he hops back onto a seat that is high for him) */
export function seatLift(hipsHeight: number): number {
    const { standing, seated } = CASHIER_MOVES.hips;
    return SEAT.lift * Math.min(1, Math.max(0, (standing - hipsHeight) / (standing - seated)));
}

/** The hips joint each sitting clip is hung on the seat by, in his own frame [x, z]: sitDown's last frame, the others' first */
export function seatPelvis(clip: CashierMove): Point {
    const pelvis = CASHIER_MOVES.pelvis[clip];
    const at = clip === "sitDown" ? pelvis.end : pelvis.start;
    return [at[0], at[2]];
}

/** Where that hips joint is put: the seat point, sitDown `sitDownShort` in front of it */
export function seatPoint(clip: CashierMove): Point {
    const short = clip === "sitDown" ? SEAT.sitDownShort : 0;
    return [SEAT.x + Math.sin(SEAT.yaw) * short, SEAT.z + Math.cos(SEAT.yaw) * short];
}

/** Where a sitting clip's root is in the room: the sitting twin of the feet tables (cashier/feet) */
export function seatRoot(clip: CashierMove): Placed {
    const [px, pz] = seatPoint(clip);
    const [dx, dz] = turned(seatPelvis(clip), SEAT.yaw);
    return { x: px - dx, z: pz - dz, yaw: SEAT.yaw };
}

/** Where his hips joint is in the room at a sitting clip's first or last frame */
export function seatedPelvis(clip: CashierMove, at: "start" | "end"): Point {
    const root = seatRoot(clip);
    const pelvis = CASHIER_MOVES.pelvis[clip][at];
    const [dx, dz] = turned([pelvis[0], pelvis[2]], root.yaw);
    return [root.x + dx, root.z + dz];
}

/**
 * Where he stands to sit down: the stance whose feet are exactly where sitDown's first frame has
 * them, so the fade from the calm stand into it moves no shoe. The couch stop's waypoint is this
 * point.
 */
export const SIT_STANCE: Placed = stanceFromRoot(seatRoot("sitDown"), CLIP_FEET.sitDown);

// ── The map ────────────────────────────────────────────────────────────────────

export type NodeId = "S" | "W" | "R" | "A" | "ST" | "B" | "TV" | "C0" | "CR" | "D" | "E" | "CA" | "X";

/**
 * Waypoints, [x, z]. S, W and R are the first build's (the stand post, the corner, the room post).
 * CR stands 0.61 m behind the pallet's edge: the bend-over's fingertips reach 0.56 m ahead of his
 * root and are under the pallet's top there (CASHIER_MOVES.dig), so any closer they would go into
 * it. Along x it is behind the crate itself as the overview sees it (the crate's box spans x 3.01
 * to 3.87): from x 3.35 the overview saw him beside the pallet's far corner, bending to the floor,
 * not digging behind the crate (look QA, second build). X is where a portrait phone's outing
 * starts and ends: outside the picture on the left for any portrait screen up to 0.82 wide for
 * its height (an iPad held upright is 0.75), where the first X (-2.0, -0.95) was in view on
 * tablets (code review, second build).
 * E stands off the couch's right arm (its outer face is at x 1.05): he comes down to it walking
 * straight at the couch, and a stride lands a foot 0.36 m ahead of him, so at the plan's
 * (1.02, 0.70) his toes went 13 cm into the arm's front corner (measured in the room).
 */
export const WANDER_NODES: Record<NodeId, Point> = {
    S: CASHIER.standPost,
    W: CASHIER.waypoint,
    R: CASHIER.roomPost,
    A: [-1.6, -1.05],
    ST: [0.85, -2.25],
    B: [1.75, -1.55],
    TV: [2.3, -1.45],
    C0: [2.35, -0.55],
    CR: [3.8, -0.68],
    D: [1.05, -0.5],
    E: [1.15, 0.66],
    CA: [SIT_STANCE.x, SIT_STANCE.z],
    X: [-2.8, -0.9],
};

export const WANDER_EDGES: ReadonlyArray<readonly [NodeId, NodeId]> = [
    ["S", "W"],
    ["W", "R"],
    ["R", "A"],
    ["A", "ST"],
    ["A", "B"],
    ["A", "D"],
    ["ST", "B"],
    ["ST", "D"],
    ["B", "TV"],
    ["B", "D"],
    ["TV", "C0"],
    ["C0", "CR"],
    ["C0", "D"],
    ["D", "E"],
    ["E", "CA"],
    ["X", "A"],
];

function distance(a: Point, b: Point): number {
    return Math.hypot(b[0] - a[0], b[1] - a[1]);
}

/** The shortest way from one waypoint to another along the edges (Dijkstra over 13 nodes), both ends included */
export function shortestPath(from: NodeId, to: NodeId): NodeId[] {
    const ids = Object.keys(WANDER_NODES) as NodeId[];
    const best = new Map<NodeId, number>(ids.map((id) => [id, id === from ? 0 : Infinity]));
    const before = new Map<NodeId, NodeId>();
    const open = new Set<NodeId>(ids);
    while (open.size > 0) {
        let at: NodeId | null = null;
        for (const id of open) if (at === null || (best.get(id) ?? Infinity) < (best.get(at) ?? Infinity)) at = id;
        if (at === null || at === to || !Number.isFinite(best.get(at) ?? Infinity)) break;
        open.delete(at);
        for (const [a, b] of WANDER_EDGES) {
            const other = a === at ? b : b === at ? a : null;
            if (other === null || !open.has(other)) continue;
            const reach = (best.get(at) ?? Infinity) + distance(WANDER_NODES[at], WANDER_NODES[other]);
            if (reach < (best.get(other) ?? Infinity)) {
                best.set(other, reach);
                before.set(other, at);
            }
        }
    }
    const path: NodeId[] = [to];
    while (path[0] !== from) {
        const previous = before.get(path[0]);
        if (!previous) throw new Error(`no way from ${from} to ${to}`);
        path.unshift(previous);
    }
    return path;
}

export function pathPoints(path: readonly NodeId[]): Point[] {
    return path.map((id) => WANDER_NODES[id]);
}

/** Metres along a line of points */
export function lineLength(points: readonly Point[]): number {
    let sum = 0;
    for (let i = 1; i < points.length; i++) sum += distance(points[i - 1], points[i]);
    return sum;
}

export function pathLength(path: readonly NodeId[]): number {
    return lineLength(pathPoints(path));
}

/** The point `s` metres along a line of points (clamped to its ends), and the way the line runs there */
export function linePoint(points: readonly Point[], s: number): { x: number; z: number; heading: number } {
    let left = Math.max(0, s);
    for (let i = 1; i < points.length; i++) {
        const from = points[i - 1];
        const to = points[i];
        const length = distance(from, to);
        if (left <= length || i === points.length - 1) {
            const t = length > 0 ? Math.min(1, left / length) : 0;
            return { x: from[0] + (to[0] - from[0]) * t, z: from[1] + (to[1] - from[1]) * t, heading: length > 0 ? Math.atan2(to[0] - from[0], to[1] - from[1]) : 0 };
        }
        left -= length;
    }
    const only = points[0] ?? [0, 0];
    return { x: only[0], z: only[1], heading: 0 };
}

// ── The stops ──────────────────────────────────────────────────────────────────

export type StopId = "stereo" | "tv" | "crate" | "couch";

/**
 * Where he stops and which way his chest faces there (radians). His feet are planted for the
 * clip named (the stance's yaw is the facing less that clip's own chest, cashier/feet CLIP_CHEST).
 *  - stereo: toward the room and the visitor, grooving
 *  - tv: at the screen
 *  - crate: behind the pallet, over the crate toward the visitor (the crate hides his hands)
 *  - couch: in the gap, his back to the couch (SIT_STANCE)
 */
export const WANDER_STOPS: Record<StopId, { node: NodeId; facing: number; clip: AnyClip }> = {
    stereo: { node: "ST", facing: -10 * DEG, clip: "groove" },
    tv: { node: "TV", facing: 150 * DEG, clip: "look" },
    crate: { node: "CR", facing: 0, clip: "dig" },
    couch: { node: "CA", facing: SIT_STANCE.yaw + CLIP_CHEST.look, clip: "look" },
};

/** The yaw of his stance (where his feet point) at a stop */
export function stopYaw(stop: StopId): number {
    if (stop === "couch") return SIT_STANCE.yaw;
    const { facing, clip } = WANDER_STOPS[stop];
    return facing - CLIP_CHEST[clip];
}

export type OutingId = "stereo" | "tv" | "crate" | "couch" | "stereo+tv" | "crate+couch" | "stereo+couch";

/**
 * The outings: the stops in order. A desktop or a phone held sideways starts and ends at the room
 * post (R). A portrait phone's overview is a narrow wedge that never holds the counter, the TV or
 * the crate: its outings start and end at X, just outside the picture (he is placed there unseen
 * and walks in), and keep to the stereo and the couch.
 */
export const OUTINGS: { wide: Partial<Record<OutingId, readonly StopId[]>>; tight: Partial<Record<OutingId, readonly StopId[]>> } = {
    wide: { stereo: ["stereo"], tv: ["tv"], crate: ["crate"], couch: ["couch"], "stereo+tv": ["stereo", "tv"], "crate+couch": ["crate", "couch"] },
    tight: { stereo: ["stereo"], couch: ["couch"], "stereo+couch": ["stereo", "couch"] },
};

export function outingsFor(tight: boolean): OutingId[] {
    return Object.keys(tight ? OUTINGS.tight : OUTINGS.wide) as OutingId[];
}

export function homeNode(tight: boolean): NodeId {
    return tight ? "X" : "R";
}

// ── One outing ─────────────────────────────────────────────────────────────────

export interface WanderConfig {
    /** Metres a second: the stroll clip's own speed played 1.25 times faster (its time follows the distance, so no foot slides) */
    strollSpeed: number;
    /** Metres a second: the first build's walk, for going home with a purpose */
    walkSpeed: number;
    /** Seconds to reach speed, and metres-wise the same again to stop */
    ease: number;
    /** Radians a second: how long a turn on the spot is given */
    turnRate: number;
    /** A turn ends once his body is within this of where it should point, or this long after its time */
    turnWithin: number;
    turnWait: number;
    /** Seconds: the calm look at the TV before the scratch or the shrug, and over the crate after the dig */
    lookTv: number;
    lookCrate: number;
    /** Seconds his hands stay on his head in the seated stretch */
    stretchHold: number;
    /** Seconds of the seated idle after the stretch, before he gets up */
    sitAfterStretch: number;
    /** Seconds: a leg is only started if it (and settling in at its end) fits in the awake window with this to spare */
    fitMargin: number;
    /** Seconds allowed for the turns of a leg, on top of its length at the stroll's speed */
    turnAllowance: number;
    /** Metres from the room post over which he turns, as he steps, from the way he walks to the way he will stand */
    arriveTurn: number;
    /** Crossfades, seconds */
    fade: { walk: number; stand: number; sitDown: number; seated: number; stretch: number; standUp: number };
}

export const WANDER_CONFIG: WanderConfig = {
    strollSpeed: (CASHIER_MOVES.stroll.strideMetres / CASHIER_MOVES.stroll.cycleSeconds) * 1.25,
    walkSpeed: CASHIER_MANIFEST.walk.strideMetres / CASHIER_MANIFEST.walk.cycleSeconds,
    ease: 0.3,
    turnRate: 180 * DEG,
    turnWithin: 8 * DEG,
    turnWait: 2.5,
    lookTv: 4,
    lookCrate: 2,
    stretchHold: 3,
    sitAfterStretch: 3,
    fitMargin: 1,
    turnAllowance: 1.5,
    arriveTurn: 0.6,
    fade: { walk: 0.25, stand: 0.3, sitDown: 0.35, seated: 0.5, stretch: 0.4, standUp: 0.4 },
};

/**
 * The stroll clip's time for `odometer` metres walked. Like the walk's (lib/room/cashier
 * walkClipTime) it is never advanced by the clock: the clip holds three strides, and the distance
 * covered says where in them he is, so a planted foot goes back exactly as fast as he goes
 * forward, at any speed.
 */
export function strollClipTime(odometer: number): number {
    const cycles = odometer / CASHIER_MOVES.stroll.strideMetres;
    const clip = cycles / 3;
    return (clip - Math.floor(clip)) * CASHIER_MOVES.clips.stroll.duration;
}

/**
 * Where in a stride cycle (0…1) each step clip passes closest to how he stands: one foot under
 * him, the other swinging by. Measured in the room against the calm stand, both ankles together:
 * 11 to 14 cm off it there, 33 (the stroll) to 41 cm (the walk) at the far end of a stride. A leg
 * that begins and ends at one of these has no shuffle of the feet in the crossfade.
 */
export const STEP_PASSING = { stroll: [0.38, 0.936], walk: [0.032, 0.484] } as const;

function stepStride(clip: "stroll" | "walk"): number {
    return clip === "stroll" ? CASHIER_MOVES.stroll.strideMetres : CASHIER_MANIFEST.walk.strideMetres;
}

/** Metres to add to a distance walked so the step clip stands at a passing pose there: to the nearest one, signed */
export function stepPhaseDebt(clip: "stroll" | "walk", metres: number): number {
    const stride = stepStride(clip);
    const cycles = metres / stride;
    const phase = cycles - Math.floor(cycles);
    let best = Infinity;
    for (const target of STEP_PASSING[clip]) {
        const off = target - phase - Math.round(target - phase);
        if (Math.abs(off) < Math.abs(best)) best = off;
    }
    return best * stride;
}

/**
 * A leg begins, `left` metres long, the step clip not yet showing: metres to add to the distance
 * walked so it starts from a passing pose, the one of the two that leaves least to make up by the
 * leg's end (stepPhaseDebt there; the scene lets his stride out or takes it in a little as he goes)
 */
export function stepPhaseStart(clip: "stroll" | "walk", metres: number, left: number): number {
    const stride = stepStride(clip);
    const cycles = metres / stride;
    const phase = cycles - Math.floor(cycles);
    let best = 0;
    let least = Infinity;
    for (const target of STEP_PASSING[clip]) {
        const off = (target - phase - Math.round(target - phase)) * stride;
        const debt = Math.abs(stepPhaseDebt(clip, metres + off + left));
        if (debt < least) {
            least = debt;
            best = off;
        }
    }
    return best;
}

/** Metres of the leg he is walking still ahead of him (0 when he is not walking) */
export function wanderLegLeft(w: WanderState): number {
    return w.mode === "walk" ? Math.max(0, lineLength(w.leg) - w.s) : 0;
}

export type WanderMode = "walk" | "turn" | "act" | "sitDown" | "seated" | "standUp";

/** One thing he does at a stop */
export interface WanderAct {
    mode: Exclude<WanderMode, "walk" | "turn">;
    clip: AnyClip;
    /** Seconds it lasts (Infinity: until the next leg fits) */
    dur: number;
    /** Crossfade into it, seconds */
    fade: number;
    /** A pause inside the clip: [seconds into the clip, seconds held] */
    hold?: readonly [number, number];
}

export interface WanderState {
    outing: OutingId;
    /** A portrait phone's outing: from X and back to it */
    tight: boolean;
    stops: readonly StopId[];
    /** The stop he is heading for or at; stops.length: on his way home */
    stop: number;
    mode: WanderMode;
    /** The leg he is walking, or walked last: points [x, z], and metres along it */
    leg: readonly Point[];
    s: number;
    /** Seconds in this mode (in this act, at a stop) */
    t: number;
    /** This mode's length, seconds (Infinity: it ends on an arrival or when the next leg fits) */
    dur: number;
    /** What he does at this stop, and which of them he is at */
    script: readonly WanderAct[];
    act: number;
    /** He has done the stop and stays in its loop until the next leg fits in the awake window */
    waiting: boolean;
    /** Going home with a purpose: the first build's walk at its own speed (the visitor left the overview with him nearby) */
    fast: boolean;
    /** The yaw of the stance he arrives home in (he turns into it over his last steps); null: he keeps walking on from there */
    homeYaw: number | null;
    /** The way he faced when the turn on the spot began */
    turnFrom: number;
}

export interface WanderContext {
    /** Seconds of the awake window left (Infinity: the room never sleeps) */
    awakeLeft: number;
    /** 0…1 from the injected random source */
    roll: number;
    /** How far his body still has to turn to face the way he should, radians */
    yawError: number;
}

function legTo(from: NodeId, to: NodeId): Point[] {
    return pathPoints(shortestPath(from, to));
}

/** What he does at a stop. `roll` picks the variation */
export function scriptFor(stop: StopId, roll: number, cfg: WanderConfig = WANDER_CONFIG): WanderAct[] {
    const clips = CASHIER_MOVES.clips;
    switch (stop) {
        case "stereo":
            return [{ mode: "act", clip: "groove", dur: clips.groove.duration * (roll > 0.5 ? 3 : 2), fade: cfg.fade.stand }];
        case "tv":
            return [
                { mode: "act", clip: "look", dur: cfg.lookTv, fade: cfg.fade.stand },
                roll < 0.6 ? { mode: "act", clip: "scratch", dur: clips.scratch.duration, fade: cfg.fade.stand } : { mode: "act", clip: "shrug", dur: clips.shrug.duration, fade: cfg.fade.stand },
            ];
        case "crate":
            return [
                { mode: "act", clip: "dig", dur: clips.dig.duration, fade: cfg.fade.stand },
                { mode: "act", clip: "look", dur: cfg.lookCrate, fade: cfg.fade.stand },
            ];
        case "couch": {
            const stretch: WanderAct[] =
                roll < 0.5
                    ? [
                          { mode: "seated", clip: "sitStretch", dur: clips.sitStretch.duration + cfg.stretchHold, fade: cfg.fade.stretch, hold: [CASHIER_MOVES.sitStretchHold, cfg.stretchHold] },
                          { mode: "seated", clip: "sitIdle", dur: cfg.sitAfterStretch, fade: cfg.fade.stretch },
                      ]
                    : [];
            return [
                { mode: "sitDown", clip: "sitDown", dur: clips.sitDown.duration, fade: cfg.fade.sitDown },
                { mode: "seated", clip: "sitIdle", dur: clips.sitIdle.duration, fade: cfg.fade.seated },
                ...stretch,
                { mode: "standUp", clip: "standUp", dur: clips.standUp.duration, fade: cfg.fade.standUp },
            ];
        }
    }
}

/** Seconds a leg takes at the stroll's speed, its turns included */
export function legSeconds(length: number, cfg: WanderConfig = WANDER_CONFIG): number {
    return length / cfg.strollSpeed + cfg.turnAllowance;
}

/** Seconds from arriving at a stop until he is settled in something he can hold: seated, or standing */
function entrySeconds(stop: StopId, cfg: WanderConfig): number {
    return stop === "couch" ? 1 + CASHIER_MOVES.clips.sitDown.duration + cfg.fade.seated : 1;
}

/** Whether an outing's first leg (and settling in at its first stop) fits in the awake window */
export function outingFits(outing: OutingId, tight: boolean, awakeLeft: number, cfg: WanderConfig = WANDER_CONFIG): boolean {
    const stops = (tight ? OUTINGS.tight : OUTINGS.wide)[outing];
    if (!stops) return false;
    const first = stops[0];
    const need = legSeconds(pathLength(shortestPath(homeNode(tight), WANDER_STOPS[first].node)), cfg) + entrySeconds(first, cfg);
    return need <= awakeLeft - cfg.fitMargin;
}

/**
 * An outing begins: on his way to its first stop. `homeYaw`: the stance he will come home to
 * (lib/room/cashier ROOM_FEET), so he turns into it over his last steps; a portrait phone's has
 * none (he walks out of the picture).
 */
export function startOuting(outing: OutingId, tight: boolean, homeYaw: number | null = null): WanderState {
    const stops = (tight ? OUTINGS.tight : OUTINGS.wide)[outing];
    if (!stops) throw new Error(`no outing ${outing} for ${tight ? "a portrait phone" : "a wide screen"}`);
    return {
        outing,
        tight,
        stops,
        stop: 0,
        mode: "walk",
        leg: legTo(homeNode(tight), WANDER_STOPS[stops[0]].node),
        s: 0,
        t: 0,
        dur: Infinity,
        script: [],
        act: 0,
        waiting: false,
        fast: false,
        homeYaw: tight ? null : homeYaw,
        turnFrom: 0,
    };
}

/** He has left for home (the last leg) */
export function wanderReturning(w: WanderState): boolean {
    return w.stop >= w.stops.length;
}

/**
 * Metres of path between him and home, when he is near enough the way he came to just walk back:
 * on his first leg out (the distance covered) or his last leg home (the distance left). Infinity
 * anywhere else, and always on a portrait phone (its home is behind the counter: he is cut there).
 */
export function wanderHomeDistance(w: WanderState): number {
    if (w.tight || w.mode !== "walk") return Infinity;
    if (wanderReturning(w)) return lineLength(w.leg) - w.s;
    if (w.stop === 0) return w.s;
    return Infinity;
}

/**
 * Turn for home, briskly: the way he came (the first leg, back from where he is) or on along the
 * last leg. Only where wanderHomeDistance is finite. `homeYaw` as startOuting's.
 */
export function headHome(w: WanderState, homeYaw: number | null): WanderState {
    if (wanderReturning(w)) return { ...w, fast: true, homeYaw, t: 0 };
    // The stretch of the first leg already covered, backwards from where he is
    const here = linePoint(w.leg, w.s);
    const back: Point[] = [[here.x, here.z]];
    let covered = 0;
    const passed: Point[] = [w.leg[0]];
    for (let i = 1; i < w.leg.length; i++) {
        const length = distance(w.leg[i - 1], w.leg[i]);
        if (covered + length >= w.s - 1e-6) break;
        covered += length;
        passed.push(w.leg[i]);
    }
    for (let i = passed.length - 1; i >= 0; i--) back.push(passed[i]);
    return { ...w, stop: w.stops.length, mode: "walk", leg: back, s: 0, t: 0, dur: Infinity, script: [], act: 0, waiting: false, fast: true, homeYaw };
}

function currentAct(w: WanderState): WanderAct | null {
    return w.mode === "walk" || w.mode === "turn" ? null : (w.script[w.act] ?? null);
}

/** The node he is at when he is at a stop */
function stopNode(w: WanderState): NodeId {
    return WANDER_STOPS[w.stops[Math.min(w.stop, w.stops.length - 1)]].node;
}

/** The leg after this stop, and the seconds it needs before he is settled again */
function nextLeg(w: WanderState, cfg: WanderConfig): { leg: Point[]; need: number } {
    const next = w.stop + 1;
    const to = next < w.stops.length ? WANDER_STOPS[w.stops[next]].node : homeNode(w.tight);
    const leg = legTo(stopNode(w), to);
    return { leg, need: legSeconds(lineLength(leg), cfg) + (next < w.stops.length ? entrySeconds(w.stops[next], cfg) : 0) };
}

/** The seated idle is upright near its ends (he leans forward on his knees through the middle): he gets up from there */
function upright(clipTime: number): boolean {
    const duration = CASHIER_MOVES.clips.sitIdle.duration;
    const at = clipTime - Math.floor(clipTime / duration) * duration;
    return at <= 3.2 || at >= duration - 0.6;
}

function beginAct(w: WanderState, index: number): WanderState {
    const act = w.script[index];
    return { ...w, mode: act.mode, act: index, t: 0, dur: act.dur, waiting: false };
}

function setOff(w: WanderState, leg: readonly Point[]): WanderState {
    return { ...w, stop: w.stop + 1, mode: "walk", leg, s: 0, t: 0, dur: Infinity, script: [], act: 0, waiting: false };
}

export interface WanderStep {
    /** The outing a tick later; null: he is home */
    next: WanderState | null;
    /** Metres walked in the tick */
    walked: number;
}

/** One tick of an outing. Never mutates `w` */
export function stepWander(w: WanderState, dt: number, ctx: WanderContext, cfg: WanderConfig = WANDER_CONFIG): WanderStep {
    const t = w.t + dt;
    switch (w.mode) {
        case "walk": {
            const length = lineLength(w.leg);
            const left = Math.max(0, length - w.s);
            const speed = w.fast ? cfg.walkSpeed : cfg.strollSpeed;
            // Up to speed over `ease` seconds, down again over the same distance, and slowly while
            // his body is still turning to face the way he goes (as the first build's walk)
            const stopping = (speed * cfg.ease) / 2;
            const up = Math.min(1, Math.max(0.1, t / cfg.ease));
            const down = left < stopping ? Math.max(0.12, Math.sqrt(left / stopping)) : 1;
            const turn = Math.abs(ctx.yawError);
            const turning = w.fast
                ? turn <= 30 * DEG
                    ? 1
                    : Math.max(0.15, 1 - (turn - 30 * DEG) / (90 * DEG))
                : // Strolling he all but stops to turn a sharp corner (a shoe on the floor swept 20 to 30 cm through one at pace: measured)
                  turn <= 12 * DEG
                  ? 1
                  : Math.max(0.1, 1 - (turn - 12 * DEG) / (40 * DEG));
            const step = Math.min(left, speed * Math.min(up, down) * turning * dt);
            const moved: WanderState = { ...w, s: w.s + step, t };
            if (left - step >= 1e-4) return { next: moved, walked: step };
            if (wanderReturning(w)) return { next: null, walked: step };
            // At the stop: turn on the spot to the way he will stand
            const heading = linePoint(w.leg, length).heading;
            const stop = w.stops[w.stop];
            const angle = Math.abs(wrapAngle(stopYaw(stop) - heading));
            return { next: { ...moved, s: length, mode: "turn", t: 0, dur: Math.max(0.2, angle / cfg.turnRate), turnFrom: heading, script: scriptFor(stop, ctx.roll, cfg), act: 0 }, walked: step };
        }
        case "turn": {
            if (t < w.dur || (Math.abs(ctx.yawError) > cfg.turnWithin && t < w.dur + cfg.turnWait)) return { next: { ...w, t }, walked: 0 };
            return { next: beginAct(w, 0), walked: 0 };
        }
        default: {
            const here: WanderState = { ...w, t };
            if (!w.waiting && t < w.dur) return { next: here, walked: 0 };
            const following = w.script[w.act + 1];
            // More to do at this stop, and not yet the getting up
            if (!w.waiting && following && following.mode !== "standUp") return { next: beginAct(here, w.act + 1), walked: 0 };
            if (w.mode === "standUp") return { next: setOff(here, nextLeg(here, cfg).leg), walked: 0 };
            // The stop is done. He leaves only if the next leg fits in what is left of the awake
            // window: otherwise he stays in a pose the room can fall asleep on (the calm stand, or seated)
            const { leg, need } = nextLeg(here, cfg);
            if (following) {
                // Seated: getting up comes first
                const fits = following.dur + need <= ctx.awakeLeft - cfg.fitMargin;
                if (fits && (here.script[here.act].clip !== "sitIdle" || upright(wanderClipTime(here)))) return { next: beginAct(here, w.act + 1), walked: 0 };
                return { next: { ...here, waiting: true, dur: Infinity }, walked: 0 };
            }
            if (need <= ctx.awakeLeft - cfg.fitMargin) return { next: setOff(here, leg), walked: 0 };
            if (w.waiting) return { next: here, walked: 0 };
            // Standing: the calm stand while he waits
            const wait: WanderAct = { mode: "act", clip: "look", dur: Infinity, fade: cfg.fade.stand };
            return { next: { ...here, script: [...here.script, wait], act: here.script.length, mode: "act", t: 0, dur: Infinity, waiting: true }, walked: 0 };
        }
    }
}

/** The time in the clip he plays at a stop: the clock for a one-shot (a hold stops it), round and round for a loop */
export function wanderClipTime(w: WanderState): number {
    const act = currentAct(w);
    if (!act || !(act.clip in CASHIER_MOVES.clips)) return 0;
    const clip = CASHIER_MOVES.clips[act.clip as CashierMove];
    let at = w.t;
    if (act.hold) at = at < act.hold[0] ? at : at < act.hold[0] + act.hold[1] ? act.hold[0] : at - act.hold[1];
    if (clip.loop) return at - Math.floor(at / clip.duration) * clip.duration;
    return Math.min(at, clip.duration);
}

export interface WanderPlay {
    clip: AnyClip;
    loop: boolean;
    fade: number;
    /** The clip's time, where the routine sets it (the moves at a stop); undefined: the walk's comes from the distance, the calm stand's from the clock */
    time?: number;
}

/** The clip an outing plays now */
export function wanderPlay(w: WanderState, cfg: WanderConfig = WANDER_CONFIG): WanderPlay {
    if (w.mode === "walk") return { clip: w.fast ? "walk" : "stroll", loop: true, fade: cfg.fade.walk };
    if (w.mode === "turn") return { clip: "look", loop: true, fade: cfg.fade.stand };
    const act = currentAct(w);
    if (!act || act.clip === "look") return { clip: "look", loop: true, fade: act?.fade ?? cfg.fade.stand };
    return { clip: act.clip, loop: CASHIER_MOVES.clips[act.clip as CashierMove].loop, fade: act.fade, time: wanderClipTime(w) };
}

/** Where his stance is on the floor, and the way the leg runs there */
export function wanderPoint(w: WanderState): { x: number; z: number; heading: number } {
    return linePoint(w.leg, w.s);
}

/** The yaw his stance should have: along the leg while he walks (round to his home stance over his last steps), the stop's while he is at one */
export function wanderYaw(w: WanderState, cfg: WanderConfig = WANDER_CONFIG): number {
    if (w.mode !== "walk") return stopYaw(w.stops[Math.min(w.stop, w.stops.length - 1)]);
    const { heading } = linePoint(w.leg, w.s);
    if (!wanderReturning(w) || w.homeYaw === null) return heading;
    const left = lineLength(w.leg) - w.s;
    const near = Math.min(1, Math.max(0, 1 - left / cfg.arriveTurn));
    const blend = near * near * (3 - 2 * near);
    return heading + wrapAngle(w.homeYaw - heading) * blend;
}

/** He is on the couch, or getting onto or off it: the scene hangs him on the seat by his hips */
export function wanderSeated(w: WanderState): boolean {
    return w.mode === "sitDown" || w.mode === "seated" || w.mode === "standUp";
}

/** The stop he is at (not on his way to), or null */
export function wanderAt(w: WanderState): StopId | null {
    return w.mode === "walk" || w.stop >= w.stops.length ? null : w.stops[w.stop];
}

/**
 * Whether he is moving (the tier's full frame rate, and the room waits for him before it sleeps)
 * or only idling (the calm stand at a stop, the seated idle, his hands held on his head)
 */
export function wanderMoving(w: WanderState): boolean {
    if (w.mode === "walk" || w.mode === "turn" || w.mode === "sitDown" || w.mode === "standUp") return true;
    const act = currentAct(w);
    if (!act) return true;
    // The crossfade into an idle is still a move
    if (w.t < act.fade + 0.1) return true;
    if (act.clip === "look" || act.clip === "sitIdle") return false;
    if (act.hold) return !(w.t >= act.hold[0] && w.t < act.hold[0] + act.hold[1]);
    return true;
}

/** Where a mutter would be said from, or null where he does not mutter (turning, sitting down, getting up, hurrying home) */
export function wanderMutterPlace(w: WanderState): MutterPlace | null {
    if (w.mode === "walk") return w.fast ? null : "walking";
    if (w.mode === "turn" || w.mode === "sitDown" || w.mode === "standUp") return null;
    return wanderAt(w);
}

/**
 * ?debug=room: get up now (seated), or leave the stop now (standing): skip to the end of what he is doing
 */
export function wanderHurry(w: WanderState): WanderState {
    if (w.mode === "walk" || w.mode === "turn" || w.mode === "standUp") return w;
    if (w.mode === "sitDown") return w;
    const up = w.script.findIndex((act) => act.mode === "standUp");
    if (up >= 0) return beginAct(w, up);
    return { ...w, act: w.script.length - 1, t: w.dur === Infinity ? 0 : w.dur, dur: 0, waiting: false };
}

// ── A portrait phone's overview ────────────────────────────────────────────────

/**
 * Whether any of him could be in a portrait phone's overview picture, standing at (x, z). That
 * camera (stations PHONE_MAP_POSE) stands at z 4.6 on the room's middle line and its picture is a
 * narrow wedge: half a width of 0.24 m for each metre of distance (55° tall, a 393 × 852 screen).
 * His own half width is added, and a hand's swing beyond it (`reach`: a walking hand passes up to
 * about 10 cm outside his body's radius), so "false" means none of him shows. Measured in the live
 * room: with the half width alone the room could fall asleep with a hand still at the edge.
 * This is the design check for a 393 × 852 phone (the outings' layout and their tests). The scene
 * itself (scene/Cashier) asks the live camera instead, so a taller or wider portrait screen (an
 * iPad held upright sees more of the room) is judged by what it really shows.
 */
export const WEDGE = { z: 4.6, slope: 0.24, reach: 0.1 } as const;

export function wedgeSees(x: number, z: number): boolean {
    const ahead = WEDGE.z - z;
    return ahead > 0 && Math.abs(x) - CASHIER.radius - WEDGE.reach < WEDGE.slope * ahead;
}

export { isSeatClip };
