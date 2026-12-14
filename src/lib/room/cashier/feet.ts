/**
 * Where each of the cashier's clips plants his feet, and what that asks of his root. Pure.
 *
 * The clips were animated one by one and each stands its own way: the big look round ("idle") has
 * the whole stance turned 50° and wider, the line's ("talk") is narrower, the groove starts turned
 * 20°. Blending two of them with his root held still drags his shoes across the floor by up to
 * 22 cm (measured in the room, look QA finding 10). So his place in the room is kept as a
 * "stance" (a point and a yaw: where his feet are and the way they point, in the frame of the calm
 * stand, "look"), and each clip has a table that says how his root is turned and moved from the
 * stance so that the line between his ankles and its middle are where "look" has them. The scene
 * blends the roots by the clips' weights, so a crossfade leaves his shoes where they are (what is
 * left is the difference in how wide each clip stands, a few centimetres a foot).
 *
 * The four sitting clips are not placed by their feet (they hang over the floor) but by the hips
 * joint, on the seat: lib/room/cashier/wander SEAT.
 */

import type { CashierClip } from "./manifest.generated.ts";
import { CASHIER_MOVES, type CashierMove } from "./moves.generated.ts";

export type Point = readonly [number, number];
/** Every clip he has: the six of his first file and the nine of his second */
export type AnyClip = CashierClip | CashierMove;

const DEG = Math.PI / 180;

export interface Ankles {
    left: Point;
    right: Point;
}

/** How a clip's root sits on a stance: turned by `turn` (radians, about +y) and moved by `shift` ([x, z] metres in the stance's frame) */
export interface FeetTable {
    turn: number;
    shift: Point;
}

/** A place on the floor and a facing: a stance, or a root */
export interface Placed {
    x: number;
    z: number;
    yaw: number;
}

export const FIRST_CLIPS = ["idle", "walk", "talk", "look", "checkout", "hip"] as const satisfies readonly CashierClip[];
export const MOVE_CLIPS = Object.keys(CASHIER_MOVES.clips) as CashierMove[];
export const ALL_CLIPS: readonly AnyClip[] = [...FIRST_CLIPS, ...MOVE_CLIPS];

/** The clips that step in place: their time comes from the distance walked, and they have no planted stance */
export const STEP_CLIPS: readonly AnyClip[] = ["walk", "stroll"];
/** The clips that are placed by the hips joint on the seat */
export const SEAT_CLIPS: readonly CashierMove[] = ["sitDown", "sitIdle", "sitStretch", "standUp"];

export function isMove(clip: AnyClip): clip is CashierMove {
    return clip in CASHIER_MOVES.clips;
}

export function isSeatClip(clip: AnyClip): boolean {
    return (SEAT_CLIPS as readonly AnyClip[]).includes(clip);
}

export function isStepClip(clip: AnyClip): boolean {
    return STEP_CLIPS.includes(clip);
}

/**
 * How far each clip's stance turns his chest from his own forward (+ to his left), about its
 * middle, radians. The first six measured from the clips' hips in the room (the first plan's
 * section 1); the nine moves by the packer, the same measure (CASHIER_MOVES.stanceMid, degrees).
 */
export const CLIP_STANCE: Record<AnyClip, number> = {
    look: -12 * DEG,
    idle: -43 * DEG,
    talk: -4 * DEG,
    checkout: -30 * DEG,
    hip: 10 * DEG,
    walk: 0,
    ...(Object.fromEntries(MOVE_CLIPS.map((clip) => [clip, CASHIER_MOVES.stanceMid[clip] * DEG])) as Record<CashierMove, number>),
};

/**
 * Where each standing clip of his first file plants his ankles, in his root's own frame, [x, z]
 * metres (he faces +z, +x is his left). Measured from the packed glb with ?debug=room
 * (__roomCashier.pose(clip, t), the ankles read back in the root's frame; "checkout" over the
 * stretch the routine plays). The moves' ankles are the packer's (CASHIER_MOVES.ankles).
 */
const FIRST_ANKLES: Record<Exclude<CashierClip, "walk">, Ankles> = {
    look: { left: [0.14, 0.134], right: [-0.117, 0.041] },
    talk: { left: [0.096, 0.046], right: [-0.118, 0.021] },
    idle: { left: [0.07, 0.266], right: [-0.058, -0.078] },
    checkout: { left: [0.144, 0.14], right: [-0.083, -0.009] },
    hip: { left: [0.089, 0.118], right: [-0.07, 0.019] },
};

/** `point` turned by `angle` about +y, as three turns an object: [x, z] */
export function turned(point: Point, angle: number): Point {
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    return [point[0] * cos + point[1] * sin, -point[0] * sin + point[1] * cos];
}

function line(ankles: Ankles): number {
    return Math.atan2(ankles.left[0] - ankles.right[0], ankles.left[1] - ankles.right[1]);
}

function middle(ankles: Ankles): Point {
    return [(ankles.left[0] + ankles.right[0]) / 2, (ankles.left[1] + ankles.right[1]) / 2];
}

const HOME = FIRST_ANKLES.look;

/** The table that puts ankles standing like `ankles` (in a root's own frame) where the calm stand has them */
export function feetTable(ankles: Ankles): FeetTable {
    const turn = line(HOME) - line(ankles);
    const at = turned(middle(ankles), turn);
    return { turn, shift: [middle(HOME)[0] - at[0], middle(HOME)[1] - at[1]] };
}

const NONE: FeetTable = { turn: 0, shift: [0, 0] };

/** A move's ankles at its first or last frame */
export function moveAnkles(clip: CashierMove, at: "start" | "end"): Ankles {
    return CASHIER_MOVES.ankles[clip][at];
}

/**
 * Each clip's table, from where it stands at its first frame. The walks step, so they have none;
 * the sitting clips are placed by the seat (theirs here is for the moment he stands: sitDown's
 * first frame, see CLIP_FEET_END for standUp's last).
 */
export const CLIP_FEET: Record<AnyClip, FeetTable> = (() => {
    const feet = { walk: NONE, stroll: NONE } as Record<AnyClip, FeetTable>;
    for (const clip of Object.keys(FIRST_ANKLES) as Array<keyof typeof FIRST_ANKLES>) feet[clip] = feetTable(FIRST_ANKLES[clip]);
    for (const clip of MOVE_CLIPS) if (clip !== "stroll") feet[clip] = feetTable(moveAnkles(clip, "start"));
    return feet;
})();

/**
 * The clips that end standing somewhere else than they began: the head scratch shuffles 10 cm,
 * and standing up ends on his feet. Their table at the last frame: when one of them hands over to
 * the next clip the scene moves his stance to where his feet now are (stanceFromRoot), so nothing
 * slides in the crossfade.
 */
export const CLIP_FEET_END: Partial<Record<AnyClip, FeetTable>> = {
    scratch: feetTable(moveAnkles("scratch", "end")),
    standUp: feetTable(moveAnkles("standUp", "end")),
};

/** Where a clip's root is for a stance (three's turn: x' = x cos + z sin) */
export function rootFromStance(stance: Placed, table: FeetTable): Placed {
    const [dx, dz] = turned(table.shift, stance.yaw);
    return { x: stance.x + dx, z: stance.z + dz, yaw: stance.yaw + table.turn };
}

/** The stance a root stands on, for the table its clip has there: rootFromStance backwards */
export function stanceFromRoot(root: Placed, table: FeetTable): Placed {
    const yaw = root.yaw - table.turn;
    const [dx, dz] = turned(table.shift, yaw);
    return { x: root.x - dx, z: root.z - dz, yaw };
}

/** Where a clip's ankles are in the frame of the stance (its table applied): the tests measure what a crossfade still moves */
export function clipAnkles(clip: Exclude<AnyClip, "walk" | "stroll">): Ankles {
    const ankles = isMove(clip) ? moveAnkles(clip, "start") : FIRST_ANKLES[clip as keyof typeof FIRST_ANKLES];
    const { turn, shift } = CLIP_FEET[clip];
    const place = (point: Point): Point => {
        const at = turned(point, turn);
        return [at[0] + shift[0], at[1] + shift[1]];
    };
    return { left: place(ankles.left), right: place(ankles.right) };
}

/**
 * Where each clip's chest faces over the stance's yaw (the yaw of his feet): the scene turns the
 * stance the other way by it, so a stop's `facing` is where his chest ends up
 */
export const CLIP_CHEST: Record<AnyClip, number> = Object.fromEntries(ALL_CLIPS.map((clip) => [clip, CLIP_STANCE[clip] + CLIP_FEET[clip].turn])) as Record<AnyClip, number>;

/** The shortest turn from 0 to `angle`, −π…π */
export function wrapAngle(angle: number): number {
    return Math.atan2(Math.sin(angle), Math.cos(angle));
}
