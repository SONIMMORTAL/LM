/**
 * The cashier's routine: where he is, what he is doing and what he does next. Pure (no three, no
 * DOM), so node --test walks every flow; scene/Cashier feeds it events and draws what it says.
 *
 * He has two posts (lib/room/stations CASHIER). While the visitor is at New releases he is at the
 * stand, behind the counter's return; anywhere else he is at the open end of the counter by the
 * clothing rack. Walking between them is his "walk up to the releases" and his "go back to looking
 * at the clothes". He moves in short bursts started by the visitor (arriving, tapping him) and
 * then holds still: every phase has a fixed length, so every flow ends in "rest" in bounded time,
 * and at rest nothing of his runs.
 *
 * A portrait phone is the exception ("tight"): its screen is too narrow for the room post (the
 * accessory wall's shot there stands right behind it, and from the overview the counter is off
 * the left edge), so on one he stays behind the counter at the stand whatever the station, and a
 * visitor who comes back to New releases finds him there: he looks the releases over and turns
 * to them again.
 *
 * The flows (lengths with CASHIER_CONFIG, the walk at full speed):
 *  - The visitor arrives at New releases: walk to the stand (1.7 s) → browse: look the releases
 *    over (2.2) → face: turn to the camera (0.5) → talk: the line, with its bubble (4.8) →
 *    settle: back to the releases (2.5) → rest. 11.7 s.
 *  - The same with the line on its cooldown: … face → gesture: a hand held out (3.2) →
 *    settle → rest. 10.1 s.
 *  - The visitor leaves: the bubble goes at once → walk back from wherever he is (a walk under way
 *    turns round) → stare: a look round, then off to the TV, or at the clothes (4 or 3) → rest.
 *  - The room opens with him in the picture at his room post: browse: a glance at the stand (1.2)
 *    → face → talk → stare → rest. 10.5 s. Once a visit.
 *  - A tap on him (or the room map's button): face (0.3) → talk → settle → rest. 7.6 s. While he
 *    walks it is kept and plays when he arrives; while the bubble is up it is ignored.
 *  - Now and then while the visitor is active (the scene rolls the dice: "nudge"): one gesture at
 *    the stand, or one look round at the room post. 4.5 s at most.
 *  - The visitor comes back to New releases and he is already at the stand (a portrait phone):
 *    browse → face → the line, or on its cooldown a gesture → settle → rest. 10 s.
 *
 * The line is the owner's and the only one. He says it by himself on arriving at the stand and in
 * the room greeting, never within `cooldown` of the last time, and `maxAutoLines` times a visit at
 * most. A tap always gets it.
 *
 * The second build adds, on top of that and without changing it:
 *  - Living rest. At rest he is no longer a still picture: the calm stand loops, and now and then
 *    one fidget plays and fades back (the look over both shoulders, or a shrug). A sub-state of
 *    "rest", so everything that waits for rest still does.
 *  - Outings ("away": lib/room/cashier/wander). Only while the visitor is at the overview, and
 *    only once his second file (the moves) is in: every so often he strolls to a spot, does what
 *    fits it, and strolls home. If the visitor leaves the overview meanwhile he walks home when he
 *    is within `nearHome` of it along his path, and otherwise is cut there ("cut": his dither fade
 *    out, placed at home, fade in, during the camera's glide), then the first build's routine runs
 *    (to the stand and the counter line for New releases). A portrait phone's outing starts and
 *    ends just outside its picture.
 *  - Mutters. While he rests or is out, and only in the picture: one of the owner's seven other
 *    lines in the bubble now and then, never the same twice in a row, never announced to a screen
 *    reader, slower the longer the visitor does nothing. The counter line wins over one that is up.
 *  - He never starts a leg of an outing that does not fit in what is left of the awake window
 *    (the tick's `awakeLeft`), so the room falls asleep on him standing calmly or seated.
 * Randomness is injected: every tick carries a `roll`, the routine has no source of its own.
 *
 * "still" (prefers-reduced-motion): no walk, no wander and no clips. He stands at the post
 * for the station in a held pose, and the bubble shows on a tap (and for a mutter).
 * "frozen" (the room asleep or not drawing: a hidden tab, a dialog, the bag): the bubble goes, he
 * holds the pose he is in and asks for no more frames; "wake" carries on from there.
 */

import { CLIP_CHEST as ALL_CHEST, CLIP_FEET as ALL_FEET, CLIP_STANCE as ALL_STANCE, isMove, wrapAngle, type AnyClip, type FeetTable, type Point } from "./cashier/feet.ts";
import { CASHIER_LINE } from "./cashier/line.ts";
import { CASHIER_MUTTERS, pickMutter, type MutterPlace } from "./cashier/mutters.ts";
import { CASHIER_MANIFEST, type CashierClip } from "./cashier/manifest.generated.ts";
import { CASHIER_MOVES } from "./cashier/moves.generated.ts";
import {
    headHome,
    outingFits,
    outingsFor,
    startOuting,
    stepWander,
    wanderAt,
    wanderHomeDistance,
    wanderHurry,
    wanderMoving,
    wanderMutterPlace,
    wanderPlay,
    wanderPoint,
    wanderYaw,
    type OutingId,
    type WanderState,
} from "./cashier/wander.ts";
import { CASHIER, NEW_RELEASE_DISPLAY, cashierStepHeight, displayToWorld, type StationId, type Vec3 } from "./stations.ts";

export { CASHIER_ANNOUNCEMENT, CASHIER_LABEL, CASHIER_LINE } from "./cashier/line.ts";
export { CASHIER_MUTTERS } from "./cashier/mutters.ts";
export { clipAnkles } from "./cashier/feet.ts";
export type { AnyClip } from "./cashier/feet.ts";

const DEG = Math.PI / 180;

/**
 * Whether his 3D hit box takes a pointer tap while he is out on a wander. Off (shipped): the box
 * still follows him (seated included) but is live only at his two counter posts, so a tap on him
 * out in the room goes to whatever is behind him: at his stops his head and chest lie over 11 to
 * 25 % of a zone's own hit box on screen (the second plan, section 1.5), and he must never eat a
 * tap meant for a product. On: the box takes taps wherever he is. Either way a `tap` event (the
 * room map's button, the keyboard) makes him say the counter line from where he is.
 */
export const CASHIER_TAP_AWAY: boolean = false;

// ── The path ───────────────────────────────────────────────────────────────────

/** Room post → the corner round the end of the return → stand post, [x, z] */
export const CASHIER_PATH: ReadonlyArray<Point> = [CASHIER.roomPost, CASHIER.waypoint, CASHIER.standPost];

const SEGMENTS = CASHIER_PATH.slice(1).map((to, i) => {
    const from = CASHIER_PATH[i];
    return { from, to, length: Math.hypot(to[0] - from[0], to[1] - from[1]) };
});

/** Metres from the room post (s = 0) to the stand post */
export const CASHIER_PATH_LENGTH = SEGMENTS.reduce((sum, segment) => sum + segment.length, 0);

export interface PathPoint {
    x: number;
    z: number;
    /** The way the path runs here toward the stand, as a turn about +y (0 faces +z) */
    heading: number;
}

/** The point `s` metres along the path from the room post (clamped to its ends) */
export function cashierPathPoint(s: number): PathPoint {
    let left = Math.min(CASHIER_PATH_LENGTH, Math.max(0, s));
    for (let i = 0; i < SEGMENTS.length; i++) {
        const { from, to, length } = SEGMENTS[i];
        if (left <= length || i === SEGMENTS.length - 1) {
            const t = length > 0 ? Math.min(1, left / length) : 0;
            return { x: from[0] + (to[0] - from[0]) * t, z: from[1] + (to[1] - from[1]) * t, heading: Math.atan2(to[0] - from[0], to[1] - from[1]) };
        }
        left -= length;
    }
    const last = CASHIER_PATH[CASHIER_PATH.length - 1];
    return { x: last[0], z: last[1], heading: 0 };
}

/** Where his origin (between his feet) is at `s`: on the floor, or up the step behind the return */
export function cashierPosition(s: number): Vec3 {
    const { x, z } = cashierPathPoint(s);
    return [x, cashierStepHeight(z), z];
}

/**
 * The walk clip's time for `odometer` metres walked. The walk is in place and is never advanced
 * by time: its time comes from the distance covered, so a planted foot goes back exactly as fast
 * as he goes forward at any speed, the ease at each end included. Zero is a passing pose (one foot
 * under him, the other swinging by), and the path is three half strides, so he sets off and
 * arrives in one.
 */
export function walkClipTime(odometer: number): number {
    const { cycleSeconds, strideMetres } = CASHIER_MANIFEST.walk;
    const cycles = odometer / strideMetres;
    return (cycles - Math.floor(cycles)) * cycleSeconds;
}

// ── State ──────────────────────────────────────────────────────────────────────

export type CashierPost = "room" | "stand";
export type CashierPhase = "absent" | "rest" | "walk" | "browse" | "face" | "talk" | "gesture" | "settle" | "stare" | "away" | "cut";
/** What he does now and then at rest, once, before the calm stand takes over again */
export type CashierFidget = "idle" | "shrug";
export type CashierStare = "tv" | "rack";
export type CashierGesture = "checkout" | "hip";

export interface CashierState {
    phase: CashierPhase;
    /** Seconds in this phase */
    t: number;
    /** This phase's length, seconds (Infinity for the ones that end on an event or an arrival) */
    dur: number;
    /** Where he is, or is heading */
    post: CashierPost;
    /** Metres along the path: 0 the room post, CASHIER_PATH_LENGTH the stand post */
    s: number;
    /** Metres walked in all (the walk clip's time comes from it) */
    odometer: number;
    /** Where the visitor's station wants him */
    want: CashierPost;
    station: StationId;
    /** He is in the picture: New releases (not a phone's close-up, where the stand hides him), or the overview off a portrait phone */
    onScreen: boolean;
    /** A portrait phone: he keeps to the stand, whatever the station (cashierWant) */
    tight: boolean;
    bubble: boolean;
    /** Seconds the bubble has left */
    bubbleLeft: number;
    /** The clock when he last said the line (−Infinity: not yet) */
    lastLineAt: number;
    /** Lines said without being asked */
    autoLines: number;
    greetedRoom: boolean;
    greetedStand: boolean;
    /** A tap that came while he walked (or while frozen): it plays when he gets there */
    pendingTap: boolean;
    /** What he stares off at from his room post, and how many times he has gone back to staring */
    stareAt: CashierStare;
    stares: number;
    /** The gesture a "gesture" phase plays (the routine only uses "checkout": in "hip" his hand goes through his locks and over his face) */
    gesture: CashierGesture;
    /** The flow under way says the line when it reaches "talk"; `lineAuto`: by himself, not for a tap */
    line: boolean;
    lineAuto: boolean;
    /** What follows "talk" and "gesture" */
    after: "settle" | "stare";
    /** How long the "settle" after a gesture is */
    settleFor: number;
    /** Seconds: the events' `now` (wall time), moved on by ticks between them */
    clock: number;
    still: boolean;
    frozen: boolean;
    /** The outing under way ("away", and through a cut's fade out), else null */
    away: WanderState | null;
    /** Where a cut puts him: his home for this screen */
    cutTo: CashierPost;
    /** His second file (the moves) is in: he may go out */
    wanderReady: boolean;
    /** The clock when the next outing may start; null: not armed (he is not at home at rest at the overview) */
    nextOutingAt: number | null;
    lastOuting: OutingId | null;
    /** Outings since the visitor last came to the overview */
    outings: number;
    /** The fidget playing at rest, and the clock when the next one may */
    fidget: { clip: CashierFidget; t: number; dur: number } | null;
    fidgetAt: number | null;
    lastFidget: CashierFidget | null;
    /** Goes up whenever a clip should start afresh: a phase entered, a fidget begun */
    playKey: number;
    /** The mutter in the bubble (an index into CASHIER_MUTTERS); null: the counter line, or no bubble */
    spoken: number | null;
    mutterLast: number | null;
    /** The clock when the next mutter may come; null: not armed yet */
    mutterAt: number | null;
    /** Mutters since the visitor last did anything: each one slows the next */
    mutterCount: number;
    /** The clock when the counter line's bubble last went, and when the visitor last changed station */
    lineQuietAt: number;
    stationAt: number;
}

export type CashierEvent =
    /** His files are in: he appears at his room post (or, still, at the station's post) */
    | { type: "spawn"; station: StationId; onScreen: boolean; tight?: boolean; now?: number }
    | { type: "station"; station: StationId; onScreen: boolean; tight?: boolean; now?: number }
    | { type: "tap"; now?: number }
    /** The scene's occasional dice roll, 0…1 */
    | { type: "nudge"; roll: number; now?: number }
    /**
     * `yawError`: how far his body still has to turn to face the way he should, radians (he walks
     * slowly while he turns, and waits to speak until he has turned round). `roll`: 0…1 from the
     * injected random source. `awakeLeft`: seconds until the room may sleep (Infinity: never).
     * `seen`: he is in the picture (the station's own rule, and on a portrait phone's overview its
     * narrow wedge); default: the station's rule
     */
    | { type: "tick"; dt: number; yawError?: number; roll?: number; awakeLeft?: number; seen?: boolean }
    /** His second file arrived (or could not be had: he never goes out) */
    | { type: "moves"; ready: boolean }
    /** The visitor did something: mutters stop slowing down */
    | { type: "input"; now?: number }
    /** A mutter by a timer (still mode, where nothing ticks) or by hand (?debug=room, `force`: whatever the timing; `index`: that one) */
    | { type: "mutter"; roll: number; seen?: boolean; force?: boolean; index?: number; now?: number }
    /** ?debug=room: an outing now, whatever the timers and the awake window say (still only from rest at home at the overview) */
    | { type: "outing"; id?: OutingId; roll?: number; now?: number }
    /** ?debug=room: get up, or leave the stop, now */
    | { type: "hurry" }
    | { type: "freeze" }
    | { type: "wake"; now?: number }
    /** The bubble's time is up (the scene's timer in still mode, where nothing ticks) */
    | { type: "quiet" }
    | { type: "mode"; still: boolean };

/**
 * "say": show the bubble with the counter line and announce it; "mutter": show the bubble with the
 * mutter `state.spoken` names, announced to nobody; "hush": the bubble goes; "pose": a held pose
 * changed, draw it once; "snap": he was put somewhere else at once (a cut, or unseen on a portrait
 * phone), so nothing eases from where he was
 */
export type CashierEffect = "say" | "mutter" | "hush" | "pose" | "snap";

export interface CashierConfig {
    /** Metres a second: the walk clip's own speed, so it plays as it was made */
    walkSpeed: number;
    /** Seconds to reach it, and metres-wise the same again to stop */
    ease: number;
    browse: number;
    /** The glance at the stand in the room greeting, and before a tap's line on arriving */
    browseRoom: number;
    browseTap: number;
    face: number;
    faceTap: number;
    talk: number;
    /** How long the bubble stays up */
    bubble: number;
    gesture: number;
    settle: number;
    /** The settle after an occasional gesture */
    settleNudge: number;
    /** The tail that eases an interrupted pose back to rest */
    settleShort: number;
    /** The look round and off to the TV (the idle clip, once), and the turn to the clothes */
    stareTv: number;
    stareRack: number;
    /** Seconds between lines he says by himself */
    cooldown: number;
    maxAutoLines: number;
    /** How long a mutter's bubble stays up */
    mutterBubble: number;
    /** Seconds from one mutter to the next: `mutterGap` + `mutterSpan` × roll, + `mutterSlow` for each one since the visitor last did anything, `mutterMaxGap` at most */
    mutterGap: number;
    mutterSpan: number;
    mutterSlow: number;
    mutterMaxGap: number;
    /** No mutter within this of the counter line's bubble going, of the visitor arriving at the station, of the room waking */
    mutterAfterLine: number;
    mutterAfterStation: number;
    mutterAfterWake: number;
    /** …nor in his first moments back at rest after a flow of the counter routine */
    mutterAfterRest: number;
    /** Seconds at rest at home before the first outing of a visit to the overview [from, to], and between outings */
    outingFirst: readonly [number, number];
    outingRest: readonly [number, number];
    /** Seconds before he looks again when no outing fitted the awake window */
    outingRetry: number;
    /** A cut: seconds of the fade out where he is, and of the fade in at home */
    cutOut: number;
    cutIn: number;
    /** Metres of path from home within which he walks back instead */
    nearHome: number;
    /** Seconds of the calm stand between fidgets [from, to]: two to three of its loops */
    fidgetGap: readonly [number, number];
    fidgetFade: number;
}

export const CASHIER_CONFIG: CashierConfig = {
    walkSpeed: CASHIER_MANIFEST.walk.strideMetres / CASHIER_MANIFEST.walk.cycleSeconds,
    ease: 0.15,
    browse: 2.2,
    browseRoom: 1.2,
    browseTap: 0.4,
    face: 0.5,
    faceTap: 0.3,
    talk: CASHIER_MANIFEST.clips.talk.duration,
    bubble: 4.5,
    gesture: 3.2,
    settle: 2.5,
    settleNudge: 1.2,
    settleShort: 0.4,
    stareTv: CASHIER_MANIFEST.clips.idle.duration,
    stareRack: 3,
    cooldown: 120,
    maxAutoLines: 3,
    mutterBubble: 4,
    mutterGap: 18,
    mutterSpan: 14,
    mutterSlow: 6,
    mutterMaxGap: 90,
    mutterAfterLine: 6,
    mutterAfterStation: 12,
    mutterAfterWake: 6,
    mutterAfterRest: 4,
    outingFirst: [8, 14],
    outingRest: [12, 22],
    outingRetry: 4,
    cutOut: 0.18,
    cutIn: 0.22,
    nearHome: 1.6,
    fidgetGap: [2 * CASHIER_MANIFEST.clips.look.duration, 3 * CASHIER_MANIFEST.clips.look.duration],
    fidgetFade: 0.25,
};

export const CASHIER_INITIAL: CashierState = {
    phase: "absent",
    t: 0,
    dur: Infinity,
    post: "room",
    s: 0,
    odometer: 0,
    want: "room",
    station: "entrance",
    onScreen: false,
    tight: false,
    bubble: false,
    bubbleLeft: 0,
    lastLineAt: -Infinity,
    autoLines: 0,
    greetedRoom: false,
    greetedStand: false,
    pendingTap: false,
    stareAt: "tv",
    stares: 0,
    gesture: "checkout",
    line: false,
    lineAuto: false,
    after: "settle",
    settleFor: 0,
    clock: 0,
    still: false,
    frozen: false,
    away: null,
    cutTo: "room",
    wanderReady: false,
    nextOutingAt: null,
    lastOuting: null,
    outings: 0,
    fidget: null,
    fidgetAt: null,
    lastFidget: null,
    playKey: 0,
    spoken: null,
    mutterLast: null,
    mutterAt: null,
    mutterCount: 0,
    lineQuietAt: -Infinity,
    stationAt: -Infinity,
};

export interface CashierStep {
    state: CashierState;
    effects: CashierEffect[];
}

/**
 * Which post a station wants him at: the stand at New releases, the room post elsewhere. `tight`
 * (a portrait phone) keeps him at the stand everywhere: there the accessory wall's camera stands
 * half a metre behind his room post, with him filling a third of the screen in front of the
 * products, and from the phone's overview the room post is off the screen anyway.
 */
export function cashierWant(station: StationId, tight = false): CashierPost {
    return station === "shelf" || tight ? "stand" : "room";
}

/**
 * Whether he is in the picture. At New releases, unless a portrait phone has stepped in to the
 * close-up (the stand hides him there) or a release is lifted (its card and the item cover him);
 * at the overview, except on a portrait phone, where the counter is off the left of the screen.
 */
export function cashierOnScreen(view: { station: StationId; shelfNear: boolean; isPhone: boolean; portrait: boolean; inspecting: boolean }): boolean {
    const portraitPhone = view.isPhone && view.portrait;
    if (view.inspecting) return false;
    if (view.station === "shelf") return !(portraitPhone && view.shelfNear);
    if (view.station === "overview") return !portraitPhone;
    return false;
}

/** Whether he is in the middle of something (a flow of the counter routine, an outing, a cut), and neither still nor frozen. Rest is not busy, fidget or no */
export function cashierBusy(state: CashierState): boolean {
    return !state.still && !state.frozen && state.phase !== "rest" && state.phase !== "absent";
}

/**
 * Whether he is moving or only idling: what sets his frame rate, and what the room waits for
 * before it sleeps. Idling is the calm stand (at a post, or at a stop on an outing), the seated
 * idle, and his hands held on his head; everything else is a move.
 */
export function cashierMoving(state: CashierState): boolean {
    if (state.still || state.frozen || state.phase === "absent") return false;
    if (state.phase === "rest") return state.fidget !== null;
    if (state.phase === "away") return state.away ? wanderMoving(state.away) : false;
    return true;
}

/** He is taking steps across the floor: the first build's walk, or a leg of an outing */
export function cashierWalking(state: CashierState): boolean {
    return state.phase === "walk" || (state.phase === "away" && state.away?.mode === "walk");
}

/** The clip his steps are (and the one a turn on the spot is stepped with): the stroll on an outing, else the walk */
export function cashierStepClip(state: CashierState): "walk" | "stroll" {
    return (state.phase === "away" || state.phase === "cut") && state.away && !state.away.fast ? "stroll" : "walk";
}

/** Whether his 3D hit box takes a pointer tap where he is: always at his posts; on an outing by CASHIER_TAP_AWAY; never mid-cut */
export function cashierTappable(state: CashierState): boolean {
    if (state.phase === "cut") return false;
    return state.away === null || CASHIER_TAP_AWAY;
}

/** What is in his bubble: the words, and whether a screen reader hears them (the counter line: yes; a mutter: never) */
export function cashierSaying(state: CashierState): { text: string; announce: boolean } | null {
    if (!state.bubble) return null;
    return state.spoken === null ? { text: CASHIER_LINE, announce: true } : { text: CASHIER_MUTTERS[state.spoken], announce: false };
}

/** 0…1: how much of him is drawn through a cut (his dither fade): out where he was, in at home */
export function cashierFade(state: CashierState, cfg: CashierConfig = CASHIER_CONFIG): number {
    if (state.phase !== "cut") return 1;
    if (state.away) return Math.max(0, 1 - state.t / cfg.cutOut);
    return Math.min(1, Math.max(0, (state.t - cfg.cutOut) / cfg.cutIn));
}

/** Where his stance is: a point on his counter path (up the step behind the return), or on an outing's leg */
export function cashierSpot(state: CashierState): Vec3 {
    if (state.away) {
        const { x, z } = wanderPoint(state.away);
        return [x, 0, z];
    }
    return cashierPosition(state.s);
}

function goalOf(post: CashierPost): number {
    return post === "stand" ? CASHIER_PATH_LENGTH : 0;
}

function atGoal(state: CashierState): boolean {
    return Math.abs(state.s - goalOf(state.want)) < 1e-4;
}

function enter(state: CashierState, phase: CashierPhase, dur: number, patch: Partial<CashierState> = {}): CashierState {
    return { ...state, ...patch, phase, t: 0, dur, fidget: null, playKey: state.playKey + 1 };
}

/** `from` + (`to` − `from`) × roll */
function within(range: readonly [number, number], roll: number): number {
    return range[0] + (range[1] - range[0]) * Math.min(1, Math.max(0, roll));
}

/** A second number from one roll, for a tick that makes two choices */
function reroll(roll: number): number {
    const x = roll * 7.31 + 0.137;
    return x - Math.floor(x);
}

function autoLineAllowed(state: CashierState, cfg: CashierConfig): boolean {
    return state.autoLines < cfg.maxAutoLines && state.clock - state.lastLineAt >= cfg.cooldown;
}

function hush(state: CashierState, effects: CashierEffect[]): CashierState {
    if (!state.bubble) return state;
    effects.push("hush");
    return { ...state, bubble: false, bubbleLeft: 0, spoken: null, lineQuietAt: state.spoken === null ? state.clock : state.lineQuietAt };
}

/** Back at his room post: the TV the first time, the clothes the next, and so on in turn */
function startStare(state: CashierState, cfg: CashierConfig): CashierState {
    const stareAt: CashierStare = state.stares % 2 === 0 ? "tv" : "rack";
    return enter(state, "stare", stareAt === "tv" ? cfg.stareTv : cfg.stareRack, { stareAt, stares: state.stares + 1 });
}

function startWalk(state: CashierState): CashierState {
    return enter(state, "walk", Infinity, { post: state.want, line: false });
}

/**
 * A tap's flow: turn to the camera, the line, back to what he was at. At the room post he stays
 * turned to the room afterwards (if he was looking at the clothes it took most of a turn to face
 * the visitor: he does not turn straight back)
 */
function startTap(state: CashierState, cfg: CashierConfig): CashierState {
    return enter(state, "face", cfg.faceTap, { line: true, lineAuto: false, pendingTap: false, after: "settle", settleFor: cfg.settle, stareAt: state.post === "room" ? "tv" : state.stareAt });
}

/** The greeting he owes where he stands, if any: the stand's first, or the room's (once a visit) */
function dueGreeting(state: CashierState, cfg: CashierConfig): CashierState | null {
    if (!state.onScreen || !atGoal(state) || !autoLineAllowed(state, cfg)) return null;
    if (state.post === "stand" && !state.greetedStand) {
        return enter(state, "browse", cfg.browse, { line: true, lineAuto: true, after: "settle", settleFor: cfg.settle });
    }
    if (state.post === "room" && state.station === "overview" && !state.greetedRoom) {
        return enter(state, "browse", cfg.browseRoom, { line: true, lineAuto: true, after: "stare" });
    }
    return null;
}

/**
 * At the stand with the visitor looking: he looks the releases over, then turns to them with the
 * line, or (the line on its cooldown) with a gesture
 */
function tendStand(here: CashierState, cfg: CashierConfig): CashierState {
    return enter(here, "browse", cfg.browse, { line: autoLineAllowed(here, cfg), lineAuto: true, after: "settle", settleFor: cfg.settle });
}

function arrive(state: CashierState, cfg: CashierConfig): CashierState {
    const here: CashierState = { ...state, s: goalOf(state.want), post: state.want };
    if (here.post === "stand") {
        if (here.pendingTap) return enter(here, "browse", cfg.browseTap, { line: true, lineAuto: false, pendingTap: false, after: "settle", settleFor: cfg.settle });
        if (!here.onScreen) return enter(here, "settle", cfg.settleShort);
        return tendStand(here, cfg);
    }
    if (here.pendingTap) return startTap(here, cfg);
    if (!here.onScreen) return enter(here, "settle", cfg.settleShort);
    return startStare(here, cfg);
}

/** Still: he is simply at the post the station wants, at rest */
function snapStill(state: CashierState, effects: CashierEffect[]): CashierState {
    const moved = state.post !== state.want || !atGoal(state) || state.phase !== "rest" || state.away !== null;
    if (moved) effects.push("pose");
    return { ...state, post: state.want, s: goalOf(state.want), phase: "rest", t: 0, dur: Infinity, line: false, away: null, fidget: null, nextOutingAt: null };
}

/** The counter line. It wins: a mutter that is up goes first */
function say(from: CashierState, cfg: CashierConfig, effects: CashierEffect[]): CashierState {
    const state = hush(from, effects);
    effects.push("say");
    return {
        ...state,
        bubble: true,
        spoken: null,
        bubbleLeft: cfg.bubble,
        lastLineAt: state.clock,
        autoLines: state.autoLines + (state.lineAuto ? 1 : 0),
        greetedRoom: state.greetedRoom || state.post === "room",
        greetedStand: state.greetedStand || state.post === "stand",
        line: false,
    };
}

/** "face" ends once his body is within this of where it should point, or after this much longer */
const FACE_WITHIN = 30 * DEG;
const FACE_WAIT = 1.2;

// ── Mutters ────────────────────────────────────────────────────────────────────

/** Where a mutter would be said from; null where he does not mutter (mid-flow at the counter, turning, sitting down, getting up, a cut) */
function mutterPlace(state: CashierState): MutterPlace | null {
    if (state.phase === "rest") return atGoal(state) ? state.post : null;
    if (state.phase === "away" && state.away) return wanderMutterPlace(state.away);
    return null;
}

function mutterGap(roll: number, count: number, cfg: CashierConfig): number {
    return Math.min(cfg.mutterMaxGap, cfg.mutterGap + cfg.mutterSpan * roll + cfg.mutterSlow * count);
}

function sayMutter(state: CashierState, index: number, roll: number, cfg: CashierConfig, effects: CashierEffect[]): CashierState {
    effects.push("mutter");
    const count = state.mutterCount + 1;
    return { ...state, bubble: true, bubbleLeft: cfg.mutterBubble, spoken: index, mutterLast: index, mutterCount: count, mutterAt: state.clock + mutterGap(roll, count, cfg) };
}

/**
 * A tick's chance of a mutter: in the picture, no bubble up, somewhere he mutters, the gaps all
 * passed, and time left in the awake window for the bubble's whole showing (a line the room's
 * sleep would cut off half-read is not started)
 */
function maybeMutter(state: CashierState, roll: number, seen: boolean, awakeLeft: number, cfg: CashierConfig, effects: CashierEffect[]): CashierState {
    if (!seen || state.bubble || state.frozen || awakeLeft < cfg.mutterBubble) return state;
    const place = mutterPlace(state);
    if (!place) return state;
    if (state.mutterAt === null) return { ...state, mutterAt: state.clock + mutterGap(roll, state.mutterCount, cfg) };
    if (state.clock < state.mutterAt || state.clock - state.lineQuietAt < cfg.mutterAfterLine || state.clock - state.stationAt < cfg.mutterAfterStation) return state;
    if (state.phase === "rest" && state.t < cfg.mutterAfterRest) return state;
    return sayMutter(state, pickMutter(reroll(roll), state.mutterLast, place), roll, cfg, effects);
}

// ── Outings ────────────────────────────────────────────────────────────────────

/** At home, at rest, at the overview, with his moves in: outings are on the cards */
function wanderHome(state: CashierState): boolean {
    if (state.phase !== "rest" || !state.wanderReady || state.still || state.frozen) return false;
    if (state.station !== "overview" || !atGoal(state)) return false;
    // A portrait phone's home is behind the counter, off its overview: he is placed at the edge of the picture and walks in
    return state.tight ? state.post === "stand" : state.post === "room" && state.onScreen;
}

/** …and he may go this moment: not in the middle of a fidget, not with a bubble up */
function canWander(state: CashierState): boolean {
    return wanderHome(state) && !state.fidget && !state.bubble && !state.pendingTap;
}

/** The stance he comes home to from an outing: the one his next stare will stand in */
function homeStance(state: CashierState): number {
    return ROOM_FEET[state.stares % 2 === 0 ? "tv" : "rack"];
}

function beginOuting(state: CashierState, id: OutingId, effects: CashierEffect[]): CashierState {
    const away = startOuting(id, state.tight, state.tight ? null : homeStance(state));
    // A portrait phone: he is put at the edge of the picture, unseen
    if (state.tight) effects.push("snap");
    return enter(hush(state, effects), "away", Infinity, { away, lastOuting: id, outings: state.outings + 1, nextOutingAt: null });
}

/** An outing that is not the last one and whose first leg fits in the awake window, by the roll; null: none */
function tryOuting(state: CashierState, roll: number, awakeLeft: number, effects: CashierEffect[]): CashierState | null {
    const ids = outingsFor(state.tight).filter((id) => id !== state.lastOuting && outingFits(id, state.tight, awakeLeft));
    if (ids.length === 0) return null;
    return beginOuting(state, ids[Math.min(ids.length - 1, Math.floor(reroll(roll) * ids.length))], effects);
}

/** At a post after a cut or a placing: on to where the station wants him, a tap that waited, a greeting he owes, the stand to tend, or rest */
function landed(state: CashierState, cfg: CashierConfig): CashierState {
    if (state.want !== state.post) return startWalk(state);
    if (state.post === "stand") {
        if (state.pendingTap) return enter(state, "browse", cfg.browseTap, { line: true, lineAuto: false, pendingTap: false, after: "settle", settleFor: cfg.settle });
        if (state.onScreen && state.station === "shelf") return tendStand(state, cfg);
        return enter(state, "rest", Infinity);
    }
    if (state.pendingTap) return startTap(state, cfg);
    return dueGreeting(state, cfg) ?? enter(state, "rest", Infinity);
}

/** Home from an outing */
function comeHome(state: CashierState, cfg: CashierConfig, effects: CashierEffect[]): CashierState {
    const tight = state.away?.tight ?? state.tight;
    if (tight) {
        // He has walked out of a portrait phone's picture: back behind the counter, unseen
        effects.push("snap");
        return landed({ ...state, away: null, post: "stand", s: goalOf("stand") }, cfg);
    }
    const here: CashierState = { ...state, away: null, post: "room", s: 0 };
    // The visitor is at New releases: straight on to the stand
    if (here.want !== "room") return startWalk(here);
    return arrive(here, cfg);
}

/**
 * Stations whose camera flies in over the aisle by his home (the rack's and the accessories'
 * cameras stand 0.6 to 1 m from it): walking home there, he fills the picture mid-flight, so for
 * these he is always cut (measured in the live room, desktop, 0.25 s into the glide)
 */
const FLY_OVER: readonly StationId[] = ["rack", "accessories"];

/**
 * The visitor left the overview with him out: he walks home if he is near it along his path
 * (and the camera's flight does not pass over that path), and is cut there otherwise (the fade
 * out where he is; the rest follows in the "cut" phase)
 */
function leaveOverview(state: CashierState, cfg: CashierConfig, effects: CashierEffect[]): CashierState {
    const quiet = hush(state, effects);
    const away = quiet.away;
    if (!away) return quiet;
    if (!quiet.tight && !away.tight && wanderHomeDistance(away) <= cfg.nearHome && !FLY_OVER.includes(quiet.station)) {
        // To the room post the way he came; if New releases wants him he keeps walking from there
        return { ...quiet, away: headHome(away, quiet.want === "stand" ? null : ROOM_FEET[quiet.stareAt]), playKey: quiet.playKey + 1 };
    }
    return enter(quiet, "cut", cfg.cutOut + cfg.cutIn, { cutTo: quiet.tight ? "stand" : "room" });
}

/** Rest, alive: the calm stand loops; now and then a fidget; at the overview, now and then an outing */
function tickRest(state: CashierState, dt: number, roll: number, awakeLeft: number, seen: boolean, cfg: CashierConfig, effects: CashierEffect[]): CashierState {
    let next = state;
    if (next.fidget) {
        const fidget = { ...next.fidget, t: next.fidget.t + dt };
        if (fidget.t < fidget.dur) return { ...next, fidget };
        return { ...next, fidget: null, fidgetAt: next.clock + within(cfg.fidgetGap, roll) };
    }
    if (!wanderHome(next)) {
        if (next.nextOutingAt !== null) next = { ...next, nextOutingAt: null };
    } else if (next.nextOutingAt === null) {
        next = { ...next, nextOutingAt: next.clock + within(next.outings === 0 ? cfg.outingFirst : cfg.outingRest, roll) };
    } else if (next.clock >= next.nextOutingAt && canWander(next)) {
        // (a bubble that is up, or a fidget, only makes him wait: the timer is not started again)
        const out = tryOuting(next, roll, awakeLeft, effects);
        if (out) return out;
        // Nothing fits in what is left of the awake window: he stays home and looks again shortly
        next = { ...next, nextOutingAt: next.clock + cfg.outingRetry };
    }
    if (!seen || !atGoal(next)) return next;
    if (next.fidgetAt === null) return { ...next, fidgetAt: next.clock + within(cfg.fidgetGap, roll) };
    if (next.clock < next.fidgetAt || next.bubble) return next;
    // Never the same fidget twice running (with only one to choose from, every other turn is skipped),
    // and none that would still be under way when the awake window ends (it would hold the room's sleep back)
    const all: CashierFidget[] = next.wanderReady ? ["idle", "shrug"] : ["idle"];
    const fresh = all.filter((clip) => clip !== next.lastFidget);
    if (fresh.length === 0) return { ...next, lastFidget: null, fidgetAt: next.clock + within(cfg.fidgetGap, roll) };
    const choices = fresh.filter((clip) => fidgetSeconds(clip) <= awakeLeft);
    if (choices.length === 0) return { ...next, fidgetAt: next.clock + within(cfg.fidgetGap, roll) };
    const clip = choices[Math.min(choices.length - 1, Math.floor(reroll(roll) * choices.length))];
    return { ...next, fidget: { clip, t: 0, dur: fidgetSeconds(clip) }, lastFidget: clip, playKey: next.playKey + 1 };
}

/** How long a fidget takes, seconds */
function fidgetSeconds(clip: CashierFidget): number {
    return clip === "idle" ? CASHIER_MANIFEST.clips.idle.duration : CASHIER_MOVES.clips.shrug.duration;
}

interface Tick {
    dt: number;
    yawError: number;
    roll: number;
    awakeLeft: number;
    seen: boolean;
}

function tick(state: CashierState, event: Tick, cfg: CashierConfig, effects: CashierEffect[]): CashierState {
    if (state.phase === "absent" || state.frozen || state.still || !(event.dt > 0)) return state;
    return maybeMutter(tickPhase(state, event, cfg, effects), event.roll, event.seen, event.awakeLeft, cfg, effects);
}

function tickPhase(state: CashierState, { dt, yawError, roll, awakeLeft, seen }: Tick, cfg: CashierConfig, effects: CashierEffect[]): CashierState {
    let next: CashierState = { ...state, clock: state.clock + dt, t: state.t + dt };
    if (next.bubble) {
        next.bubbleLeft -= dt;
        if (next.bubbleLeft <= 0) next = hush(next, effects);
    }
    switch (next.phase) {
        case "rest":
            return tickRest(next, dt, roll, awakeLeft, seen, cfg, effects);
        case "away": {
            if (!next.away) return enter(next, "rest", Infinity);
            const before = next.away;
            const step = stepWander(before, dt, { awakeLeft, roll, yawError });
            next.odometer += step.walked;
            if (!step.next) return comeHome(next, cfg, effects);
            next.away = step.next;
            // A new clip at a stop starts afresh
            if (step.next.mode !== before.mode || step.next.act !== before.act) next.playKey += 1;
            return next;
        }
        case "cut": {
            if (next.away && next.t >= cfg.cutOut) {
                // Gone from where he was: he is at home, and fades in there
                effects.push("snap");
                next = { ...next, away: null, post: next.cutTo, s: goalOf(next.cutTo) };
            }
            return next.t >= next.dur ? landed(next, cfg) : next;
        }
        case "walk": {
            const goal = goalOf(next.want);
            const left = Math.abs(goal - next.s);
            const direction = Math.sign(goal - next.s);
            // Up to speed over `ease` seconds, down again over the same distance, and slowly while
            // his body is still turning to face the way he goes
            const stopping = (cfg.walkSpeed * cfg.ease) / 2;
            const up = Math.min(1, next.t / cfg.ease);
            const down = left < stopping ? Math.max(0.12, Math.sqrt(left / stopping)) : 1;
            const turn = Math.abs(yawError);
            const turning = turn <= 30 * DEG ? 1 : Math.max(0.15, 1 - (turn - 30 * DEG) / (90 * DEG));
            const step = Math.min(left, cfg.walkSpeed * Math.min(up, down) * turning * dt);
            next.s += direction * step;
            next.odometer += step;
            if (left - step < 1e-4) next = arrive(next, cfg);
            return next;
        }
        case "browse":
            return next.t >= next.dur ? enter(next, "face", cfg.face) : next;
        case "face": {
            // He speaks once he has turned to the visitor (from the clothes it is most of the way round), within reason
            if (next.t < next.dur || (Math.abs(yawError) > FACE_WITHIN && next.t < next.dur + FACE_WAIT)) return next;
            if (next.line) return say(enter(next, "talk", cfg.talk), cfg, effects);
            return enter(next, "gesture", cfg.gesture, { gesture: "checkout", after: "settle", settleFor: cfg.settle });
        }
        case "talk": {
            if (next.t < next.dur) return next;
            next = hush(next, effects);
            return next.after === "stare" ? startStare(next, cfg) : enter(next, "settle", next.settleFor || cfg.settle);
        }
        case "gesture":
            return next.t >= next.dur ? enter(next, "settle", next.settleFor || cfg.settle) : next;
        case "settle":
        case "stare":
            return next.t >= next.dur ? enter(next, "rest", Infinity) : next;
        default:
            return next;
    }
}

/** One event in, the new state and what the scene must do about it out. Never mutates `state` */
export function stepCashier(state: CashierState, event: CashierEvent, cfg: CashierConfig = CASHIER_CONFIG): CashierStep {
    const effects: CashierEffect[] = [];
    const now = "now" in event && typeof event.now === "number" ? Math.max(state.clock, event.now) : state.clock;
    const base: CashierState = now === state.clock ? state : { ...state, clock: now };

    switch (event.type) {
        case "tick":
            return {
                state: tick(state, { dt: event.dt, yawError: event.yawError ?? 0, roll: event.roll ?? 0.5, awakeLeft: event.awakeLeft ?? Infinity, seen: event.seen ?? state.onScreen }, cfg, effects),
                effects,
            };

        case "spawn": {
            if (base.phase !== "absent") return { state: base, effects };
            const tight = event.tight ?? false;
            const placed: CashierState = { ...base, phase: "rest", t: 0, dur: Infinity, post: "room", s: 0, station: event.station, onScreen: event.onScreen, tight, want: cashierWant(event.station, tight), stationAt: now };
            // Still, or out of the picture (a portrait phone that opened elsewhere): he is simply where he belongs
            if (placed.still || (placed.want === "stand" && !placed.onScreen)) {
                effects.push("pose");
                return { state: { ...placed, post: placed.want, s: goalOf(placed.want) }, effects };
            }
            if (placed.frozen) return { state: placed, effects };
            if (placed.want === "stand") return { state: startWalk(placed), effects };
            return { state: dueGreeting(placed, cfg) ?? placed, effects };
        }

        case "station": {
            const tight = event.tight ?? base.tight;
            const arrived = event.station !== base.station;
            const moved: CashierState = {
                ...base,
                station: event.station,
                onScreen: event.onScreen,
                tight,
                want: cashierWant(event.station, tight),
                stationAt: arrived ? now : base.stationAt,
                // Back at the overview: the first outing comes sooner than the ones after it
                outings: arrived && event.station === "overview" ? 0 : base.outings,
                nextOutingAt: arrived ? null : base.nextOutingAt,
            };
            if (moved.phase === "absent" || moved.frozen) return { state: moved, effects };
            // A cut finishes, then he does what the station he lands in asks (tick)
            if (moved.phase === "cut") return { state: moved, effects };
            if (moved.phase === "away") {
                // Still at the overview on the same kind of screen: he carries on
                if (event.station === "overview" && tight === base.tight && !moved.still) return { state: moved, effects };
                if (!moved.still) return { state: leaveOverview(moved, cfg, effects), effects };
            }
            if (moved.still) {
                // The post changes: the bubble does not follow him across the room
                const quiet = moved.want !== base.post || !event.onScreen ? hush(moved, effects) : moved;
                return { state: snapStill(quiet, effects), effects };
            }
            if (moved.want !== base.want) return { state: startWalk(hush(moved, effects)), effects };
            if (moved.phase === "walk") return { state: moved, effects };
            // The same post, but he left the picture mid-flow: the bubble goes and he eases back to rest
            if (!moved.onScreen && base.onScreen && moved.phase !== "rest") return { state: enter(hush(moved, effects), "settle", cfg.settleShort, { line: false }), effects };
            if (moved.phase !== "rest") return { state: moved, effects };
            const greeting = dueGreeting(moved, cfg);
            if (greeting) return { state: greeting, effects };
            // Back at New releases and he never left the stand (a portrait phone): he tends it for the visitor again
            const back = event.station === "shelf" && base.station !== "shelf" && moved.onScreen && moved.post === "stand" && atGoal(moved);
            return { state: back ? tendStand(moved, cfg) : moved, effects };
        }

        case "tap": {
            if (base.phase === "absent") return { state: base, effects };
            if (base.still) {
                if (base.bubble && base.spoken === null) return { state: base, effects };
                effects.push("pose");
                return { state: say({ ...base, lineAuto: false }, cfg, effects), effects };
            }
            if (base.frozen || base.phase === "walk" || base.phase === "cut") return { state: { ...base, pendingTap: true }, effects };
            // Mid-line already (a mutter that is up gives way to the line)
            if ((base.bubble && base.spoken === null) || base.phase === "talk") return { state: base, effects };
            if (base.phase === "away") {
                // Out on a wander (the map's button or the keyboard; his 3D box only by CASHIER_TAP_AWAY): the line from where he is, and he carries on
                return { state: say({ ...base, lineAuto: false }, cfg, effects), effects };
            }
            return { state: startTap(base, cfg), effects };
        }

        case "nudge": {
            if (base.still || base.frozen || base.phase !== "rest" || !base.onScreen || !atGoal(base)) return { state: base, effects };
            if (base.post === "stand") {
                return { state: enter(base, "gesture", cfg.gesture, { gesture: "checkout", after: "settle", settleFor: cfg.settleNudge }), effects };
            }
            // At the room post: the look round again, ending on the TV (turned to the clothes he is left to them)
            if (base.stareAt !== "tv") return { state: base, effects };
            return { state: enter(base, "stare", cfg.stareTv, { stareAt: "tv" }), effects };
        }

        case "freeze": {
            if (base.frozen) return { state: base, effects };
            return { state: { ...hush(base, effects), frozen: true }, effects };
        }

        case "wake": {
            if (!base.frozen) return { state: base, effects };
            // No mutter the moment the room wakes
            const awake: CashierState = { ...base, frozen: false, mutterAt: base.mutterAt === null ? null : Math.max(base.mutterAt, now + cfg.mutterAfterWake) };
            if (awake.phase === "absent") return { state: awake, effects };
            if (awake.still) {
                const snapped = snapStill(awake, effects);
                if (!snapped.pendingTap) return { state: snapped, effects };
                effects.push("pose");
                return { state: say({ ...snapped, pendingTap: false, lineAuto: false }, cfg, effects), effects };
            }
            // A cut carries on; so does an outing, unless the visitor left the overview while the room was not drawing
            if (awake.phase === "cut") return { state: awake, effects };
            if (awake.phase === "away" && awake.away) {
                if (awake.station !== "overview" || awake.tight !== awake.away.tight) return { state: leaveOverview(awake, cfg, effects), effects };
                // A tap that woke the room (the map's button, the keyboard): the line from where he is, and he carries on
                if (!awake.pendingTap) return { state: awake, effects };
                return { state: say({ ...awake, pendingTap: false, lineAuto: false }, cfg, effects), effects };
            }
            if (!atGoal(awake)) return { state: startWalk(awake), effects };
            // Where he stands is where he is (a walk that froze before its first step had already named the other post)
            const here: CashierState = { ...awake, post: awake.want };
            if (here.pendingTap) return { state: startTap(here, cfg), effects };
            const greeting = dueGreeting(here, cfg);
            if (greeting) return { state: greeting, effects };
            // Whatever he was in the middle of is let go: he eases back to rest
            if (here.phase === "rest") return { state: here, effects };
            return { state: enter(here, "settle", cfg.settleShort, { line: false }), effects };
        }

        case "quiet": {
            if (!base.bubble) return { state: base, effects };
            if (base.still) effects.push("pose");
            return { state: hush(base, effects), effects };
        }

        case "mode": {
            if (base.still === event.still) return { state: base, effects };
            if (base.phase === "absent") return { state: { ...base, still: event.still }, effects };
            if (event.still) return { state: snapStill({ ...hush(base, effects), still: true, pendingTap: false }, effects), effects };
            // Moving again: from where he stands, at rest
            effects.push("pose");
            return { state: { ...base, still: false, phase: "rest", t: 0, dur: Infinity }, effects };
        }

        case "moves":
            return { state: base.wanderReady === event.ready ? base : { ...base, wanderReady: event.ready }, effects };

        case "input":
            return { state: base.mutterCount === 0 ? base : { ...base, mutterCount: 0 }, effects };

        case "mutter": {
            if (base.phase === "absent" || base.frozen) return { state: base, effects };
            const place = base.still ? (base.phase === "rest" ? base.post : null) : mutterPlace(base);
            if (event.force) {
                const index = event.index ?? pickMutter(event.roll, base.mutterLast, place ?? "room");
                if (base.still) effects.push("pose");
                return { state: sayMutter(hush(base, effects), index, event.roll, cfg, effects), effects };
            }
            // By the scene's timer in still mode, where nothing ticks: the same rules as a tick's
            if (!(event.seen ?? base.onScreen) || base.bubble || !place) return { state: base, effects };
            if (base.clock - base.lineQuietAt < cfg.mutterAfterLine || base.clock - base.stationAt < cfg.mutterAfterStation) return { state: base, effects };
            if (base.still) effects.push("pose");
            return { state: sayMutter(base, pickMutter(reroll(event.roll), base.mutterLast, place), event.roll, cfg, effects), effects };
        }

        case "outing": {
            if (base.phase !== "rest" || base.still || base.frozen || !base.wanderReady || base.station !== "overview" || !atGoal(base)) return { state: base, effects };
            if (base.tight ? base.post !== "stand" : base.post !== "room") return { state: base, effects };
            const ids = outingsFor(base.tight);
            const id = event.id && ids.includes(event.id) ? event.id : ids[Math.min(ids.length - 1, Math.floor((event.roll ?? 0) * ids.length))];
            return { state: beginOuting({ ...base, fidget: null }, id, effects), effects };
        }

        case "hurry": {
            if (base.phase !== "away" || !base.away) return { state: base, effects };
            return { state: { ...base, away: wanderHurry(base.away), playKey: base.playKey + 1 }, effects };
        }
    }
}

// ── What the scene draws from the state ────────────────────────────────────────

export interface CashierPlay {
    clip: AnyClip;
    loop: boolean;
    /** Where in the clip it starts when it starts fresh, seconds */
    start: number;
    /** Crossfade into it, seconds */
    fade: number;
    /**
     * The clip's time, where the routine sets it itself (the moves of his second file: at a stop
     * of an outing, the shrug at rest). Undefined: a one-shot runs by the clock from `start`
     * (afresh whenever `key` changes), the calm stand carries on, a walk's time is the distance's
     */
    time?: number;
    /** state.playKey */
    key: number;
}

const STAND_FADE = 0.25;
const WALK_FADE = 0.2;

/**
 * The clip a phase plays. "look" is the calm breathe-and-glance stand (the true resting loop);
 * the first file's "idle" is a big look over both shoulders, used once as the stare's flourish; "hip" puts
 * a hand to his brow; "checkout" holds a hand out; "talk" is the open-palms shrug for the line.
 */
export function cashierPlay(state: CashierState, cfg: CashierConfig = CASHIER_CONFIG): CashierPlay {
    const key = state.playKey;
    // Out on a wander (and through the fade out of a cut from one): the outing's own clip
    if ((state.phase === "away" || state.phase === "cut") && state.away) return { ...wanderPlay(state.away), start: 0, key };
    switch (state.phase) {
        case "walk":
            return { clip: "walk", loop: true, start: 0, fade: WALK_FADE, key };
        case "talk":
            return { clip: "talk", loop: false, start: 0, fade: STAND_FADE, key };
        case "gesture":
            // The stretch of each clip where the hand goes out and comes back ("hip" is not asked for by the routine)
            return state.gesture === "checkout" ? { clip: "checkout", loop: false, start: 0.9, fade: STAND_FADE, key } : { clip: "hip", loop: false, start: 1.4, fade: STAND_FADE, key };
        case "stare":
            return state.stareAt === "tv" ? { clip: "idle", loop: false, start: 0, fade: STAND_FADE, key } : { clip: "look", loop: true, start: 0, fade: STAND_FADE, key };
        case "rest":
            // A fidget, once; its last moments fade back to the calm stand
            if (state.fidget && state.fidget.t < state.fidget.dur - cfg.fidgetFade) {
                const { clip, t } = state.fidget;
                return isMove(clip) ? { clip, loop: false, start: 0, fade: cfg.fidgetFade, time: t, key } : { clip, loop: false, start: 0, fade: cfg.fidgetFade, key };
            }
            return { clip: "look", loop: true, start: 0, fade: cfg.fidgetFade, key };
        default:
            return { clip: "look", loop: true, start: 0, fade: STAND_FADE, key };
    }
}

export type CashierLook = "camera" | "releases" | "tv" | "rack";

export interface CashierAim {
    /** The way his chest should face, a turn about +y in radians; null while he walks (the scene follows cashierWalkYaw) */
    chest: number | null;
    /**
     * At the room post, where his legs show: the way his feet stay planted (the yaw of his stance,
     * CLIP_FEET's frame). His chest is then wherever the clip puts it over those feet (`chest` says
     * where that is in the calm stand) and his head does the looking. Null at the stand, where the
     * counter hides his legs and his body turns to `chest`.
     */
    feet: number | null;
    /** 0…1: how far from `chest` toward the camera his body turns */
    toCamera: number;
    /** What his head turns to, and how much of the turn it takes over from the clip (0: the clip's own head) */
    look: CashierLook;
    lookWeight: number;
}

/**
 * How far each clip's stance turns his chest from his own forward, radians, for the six clips of
 * his first file (the nine moves' are with them in lib/room/cashier/feet, where the tables that
 * keep his shoes planted through a crossfade now live: CLIP_FEET, CLIP_CHEST)
 */
export const CLIP_STANCE: Record<CashierClip, number> = Object.fromEntries((Object.keys(CASHIER_MANIFEST.clips) as CashierClip[]).map((clip) => [clip, ALL_STANCE[clip]])) as Record<CashierClip, number>;

/** Every clip's feet table and chest turn (lib/room/cashier/feet) */
export const CLIP_FEET: Record<AnyClip, FeetTable> = ALL_FEET;
export const CLIP_CHEST: Record<AnyClip, number> = ALL_CHEST;

function yawTo(from: Point, to: Vec3): number {
    return Math.atan2(to[0] - from[0], to[2] - from[1]);
}

/** The top shelf's middle: what "looking the releases over" looks at */
export const CASHIER_RELEASES_TARGET: Vec3 = displayToWorld([0, NEW_RELEASE_DISPLAY.shelves[0] + 0.07, 0]);

/** Chest yaws at the stand, radians */
const CHEST = {
    /** Toward the stand's back, where the releases are from his side */
    stand: yawTo(CASHIER.standPost, CASHIER_RELEASES_TARGET),
};

/**
 * How his feet are planted at the room post (the yaw of his stance), where his legs show. Two
 * ways, and he changes between them only on his way in from the stand, or with a step:
 *  - "tv": three-quarters to the room. From here the calm stand's chest is at 52° (the TV within
 *    a neck's turn), the line's at 47° (the visitor's camera 18° to his right: his head turns to
 *    it) and the big look round swings about 71°. Every flow at the room post that faces the
 *    visitor stands like this, so none of them turns his feet.
 *  - "rack": toward the clothes on the rail, most of his back to the room. It is where he ends up
 *    walking back from the stand, a quarter turn to his right from the way he came.
 */
export const ROOM_FEET: Record<CashierStare, number> = { tv: 64 * DEG, rack: -138 * DEG };

/** Metres from the room post over which he turns, as he steps, from the way he walks to the way he will stand */
const ARRIVE_TURN = 0.6;

/** What he will stare at when a walk to the room post ends (arrive) */
function arrivalStare(state: CashierState): CashierStare {
    if (state.pendingTap) return "tv";
    if (!state.onScreen) return state.stareAt;
    return state.stares % 2 === 0 ? "tv" : "rack";
}

/**
 * The yaw of his stance while he walks: along the path, and over the last steps into the room
 * post round to the way he will stand there, so he arrives facing it instead of turning on the
 * spot afterwards (a turn on the spot swivels his shoes on the floor).
 */
export function cashierWalkYaw(state: CashierState): number {
    const { heading } = cashierPathPoint(state.s);
    if (state.want === "stand") return heading;
    const along = heading + Math.PI;
    const near = Math.min(1, Math.max(0, 1 - state.s / ARRIVE_TURN));
    const blend = near * near * (3 - 2 * near);
    return along + wrapAngle(ROOM_FEET[arrivalStare(state)] - along) * blend;
}

/** A mutter is to the room: he glances at the visitor while its bubble is up */
const MUTTER_GLANCE = 0.7;
/** How much of the look his head gives back to a fidget's own motion, and the seconds over which it returns as the fidget ends */
const FIDGET_TAIL = 0.7;

/** Where his chest faces and what his head does, for the phase he is in */
export function cashierAim(state: CashierState): CashierAim {
    if (state.away && (state.phase === "away" || state.phase === "cut")) {
        // Out on a wander: his feet go the way the outing says and the clip does the rest
        const away = state.away;
        const feet = wanderYaw(away);
        const aim: CashierAim = { chest: feet + ALL_CHEST.look, feet, toCamera: 0, look: "camera", lookWeight: 0 };
        // Speaking (a mutter, or the line for a tap): his head turns to the visitor as far as a neck goes, seated included
        if (state.bubble) return { ...aim, lookWeight: state.spoken === null ? 1 : MUTTER_GLANCE };
        // At the TV he looks at the screen (the scratch and the shrug keep most of their own head)
        if (wanderAt(away) === "tv" && away.mode === "act") return { ...aim, look: "tv", lookWeight: wanderPlay(away).clip === "look" ? 1 : 0.35 };
        return aim;
    }
    const aim = postAim(state);
    if (state.phase !== "rest" || state.still) return aim;
    if (state.bubble && state.spoken !== null) return { ...aim, look: "camera", lookWeight: MUTTER_GLANCE };
    if (state.fidget) {
        // The fidget's head is its own; the look comes back as it ends
        const tail = Math.min(1, Math.max(0, (state.fidget.t - (state.fidget.dur - FIDGET_TAIL)) / (FIDGET_TAIL - 0.1)));
        return { ...aim, lookWeight: aim.lookWeight * tail };
    }
    return aim;
}

/** The first build's aims: at his two posts and on the path between them */
function postAim(state: CashierState): CashierAim {
    if (state.post === "stand") {
        if (state.still) return { chest: CHEST.stand, feet: null, toCamera: 0, look: state.bubble ? "camera" : "releases", lookWeight: 1 };
        switch (state.phase) {
            case "walk":
                return { chest: null, feet: null, toCamera: 0, look: "releases", lookWeight: 0 };
            case "browse":
                return { chest: CHEST.stand, feet: null, toCamera: 0, look: "releases", lookWeight: 0.8 };
            case "face":
            case "talk":
                return { chest: CHEST.stand, feet: null, toCamera: 0.75, look: "camera", lookWeight: 1 };
            case "gesture":
                return { chest: CHEST.stand, feet: null, toCamera: 0.75, look: "camera", lookWeight: 0.7 };
            default:
                return { chest: CHEST.stand, feet: null, toCamera: 0, look: "releases", lookWeight: 1 };
        }
    }
    // The room post: his feet stay planted and his head looks
    const planted = (feet: number, look: CashierLook, lookWeight: number): CashierAim => ({ chest: feet + CLIP_CHEST.look, feet, toCamera: 0, look, lookWeight });
    const rest = ROOM_FEET[state.stareAt];
    if (state.still) return planted(state.bubble ? ROOM_FEET.tv : rest, state.bubble ? "camera" : state.stareAt, 1);
    switch (state.phase) {
        case "walk":
            return { chest: null, feet: null, toCamera: 0, look: state.stareAt, lookWeight: 0 };
        case "browse":
            // In the room greeting he glances over at the stand before he turns to the visitor
            return planted(rest, "releases", 0.8);
        case "face":
        case "talk":
            return planted(ROOM_FEET.tv, "camera", 1);
        case "gesture":
            return planted(ROOM_FEET.tv, "camera", 0.7);
        case "stare": {
            if (state.stareAt === "rack") return planted(ROOM_FEET.rack, "rack", 1);
            // The look round is the clip's own; his head comes to rest on the TV as it ends
            const tail = Math.min(1, Math.max(0, (state.t - (state.dur - 0.7)) / 0.6));
            return planted(ROOM_FEET.tv, "tv", tail);
        }
        default:
            return planted(rest, state.stareAt, 1);
    }
}
