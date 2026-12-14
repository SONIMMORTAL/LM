"use client";
"use no memo";

import { useEffect, useMemo, useRef, useState } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import { BufferAttribute, BufferGeometry, CanvasTexture, Color, MathUtils, Mesh, MeshBasicMaterial, Quaternion, Sphere, Vector3, type Camera, type Group, type PerspectiveCamera } from "three";
import {
    CASHIER_CONFIG,
    CASHIER_INITIAL,
    CASHIER_PATH_LENGTH,
    CASHIER_RELEASES_TARGET,
    CLIP_CHEST,
    CLIP_FEET,
    cashierAim,
    cashierBusy,
    cashierFade,
    cashierMoving,
    cashierOnScreen,
    cashierPlay,
    cashierPosition,
    cashierSaying,
    cashierStepClip,
    cashierTappable,
    cashierWalkYaw,
    cashierWalking,
    stepCashier,
    walkClipTime,
    type CashierEvent,
    type CashierLook,
    type CashierState,
} from "@/lib/room/cashier";
import { ALL_CLIPS, CLIP_FEET_END, CLIP_STANCE, SEAT_CLIPS, isMove, isSeatClip, isStepClip, rootFromStance, stanceFromRoot, turned, type AnyClip, type Placed } from "@/lib/room/cashier/feet";
import { CASHIER_LIGHT, LIGHT_AT_REST, cashierLight } from "@/lib/room/cashier/light";
import { CASHIER_LABEL } from "@/lib/room/cashier/line";
import { CASHIER_MANIFEST, type CashierClip } from "@/lib/room/cashier/manifest.generated";
import { CASHIER_MOVES } from "@/lib/room/cashier/moves.generated";
import { CASHIER_AWAKE_MS, cashierAwakeLeft, cashierAwakeMs, cashierFps } from "@/lib/room/cashier/pace";
import { SEAT, WANDER_CONFIG, WANDER_STOPS, WEDGE, seatLift, seatRoot, stepPhaseDebt, stepPhaseStart, strollClipTime, wanderLegLeft, wanderPoint, wanderSeated, type OutingId } from "@/lib/room/cashier/wander";
import { CASHIER, cashierStepHeight, type Vec3 } from "@/lib/room/stations";
import { bakeUniforms } from "../bake/baked-room";
import { cashierTextureSize, disposeCashier, loadCashier, loadCashierMoves, peekCashier, releaseCashierGpu, type CashierAsset } from "../cashier/assets";
import { writeCashierHead } from "../cashier/bubble-bridge";
import { registerCashierDisposer } from "../cashier/lifecycle";
import { INK_LEVEL, createInkMaterial, createInkUniforms, type InkUniforms } from "../cashier/material";
import { useRoomStore, type RoomState } from "../store";
import { textureCache } from "../textures/texture-cache";
import { Hotspot } from "./Hotspot";
import { awakeHoldMs, idleMs, midMove, paceFps, setAwakeHold, setMidMove, setPace } from "./pace";
import { compileScene, onZonesWarm } from "./ZoneLoader";

/**
 * The cashier: the owner's character, live in the room (he moves, so he is lit at run time, not
 * baked). His routine is lib/room/cashier (pure); this component loads him after the room is
 * ready, feeds the routine the visitor's moves, and draws what it says:
 *
 *  - Loading: never in the first frame. This component is its own chunk, mounted at the first
 *    idle moment after the room is ready (RoomScene); it fetches his glb and texture then, and he
 *    appears once they are parsed and the lazy zones are warm (or 2.5 s on), compiled and
 *    uploaded while still hidden. A failed load leaves the room without him, with one warning.
 *  - Frames: the canvas draws on demand, and he never invalidates it himself. While he is in the
 *    picture (or mid-flow, or out on a wander) he is alive: he asks the room's clock (scene/pace,
 *    scene/Ticker) for frames at his own rate, 15 to 30 a second while he only breathes and
 *    glances and the tier's ambient rate while he moves, and for the room to stay awake for the
 *    awake window after the visitor's last touch (lib/room/cashier/pace CASHIER_AWAKE_MS). Out of
 *    the picture and at rest nothing of his runs: no mixer, no bone writes, no frames. Asleep or
 *    paused, the routine is frozen in the same store write and he asks for nothing: 0 frames, 0
 *    draws, wherever he is (seated, mid-stride, mid-mutter). Reduced motion never runs a flow:
 *    one pose when his post changes, the bubble on a tap or for a mutter (by a timer: nothing
 *    ticks). The Low tier lives like the others, at its own rates.
 *  - Motion: his position is a point on a path (root motion in code): the counter path, or a leg
 *    of an outing (lib/room/cashier/wander). The walk's and the stroll's time is set from the
 *    distance walked, so his feet can't slide at any speed; the moves of his second file are
 *    never run by the clock either, the routine says where in them he is. Clips crossfade by
 *    weights that always sum to one (no T-pose leaking in; all fifteen clips drive the same 23
 *    tracks). After the mixer, his neck and head are turned toward what he looks at (the
 *    visitor's camera while he speaks), within what a neck does.
 *  - The couch: the four sitting clips are not placed by his feet but hung on the seat by his
 *    hips joint (lib wander SEAT), and lifted as his hips come down (the couch is high for him).
 *    A clip that ends standing somewhere else than it began (getting up, the head scratch) hands
 *    his stance over to where his feet now are, and the difference from the outing's own line is
 *    walked off over the next steps.
 *  - The room's light: the baked probes sampled where he stands (lib/room/cashier/light), six
 *    colours written into his material only when he has moved a centimetre or a light changed.
 *  - His feet: `yaw` is the yaw of his stance (where his feet point), not of his root. Each
 *    standing clip plants its feet differently, so his root is turned and moved per clip
 *    (lib CLIP_FEET, blended with the clips' weights) to keep his shoes where they are through a
 *    crossfade. At the room post, where his legs show, the stance holds still (lib ROOM_FEET) and
 *    his head does the looking; he changes stance on his way in from the stand, turning as he
 *    takes his last steps, and when he has to turn on the spot (a tap while he looks at the
 *    clothes) he steps round: the walk is blended in and timed by how far he has turned.
 *  - The look: cashier/material's ink material (which undoes the High look's grade and tone
 *    curve for him, so his colours are the texture's on every tier), a soft shadow on the floor
 *    under his two feet on Mid and High, and a quarter-second dither fade when he first appears.
 *  - Kept across canvas remounts (tier switch, context-loss ladder, film-look rebuild): his files
 *    and mixer (cashier/assets) and the routine's state (below), so he neither downloads nor
 *    greets again. The cleanup frees what the dying renderer holds; the next one uploads again.
 *
 * The speech bubble is DOM (hud/CashierBubble); this writes where his head is (bubble-bridge).
 * Taps: a hotspot over his head and chest that follows him (seated too: it hangs from his head
 * joint while he is out; lib CASHIER_TAP_AWAY), and the room map's button (store.tapCashier).
 */

const DEG = Math.PI / 180;
/** How fast his body turns, at most */
const TURN_RATE = 240 * DEG;
/**
 * A turn on the spot where his legs show: past STEP_FROM of turn left he steps round (the walk
 * blended in at STEP_WEIGHT, its time moved on by STEP_RADIUS metres per radian turned: a quarter
 * turn is about one step), more slowly than a turn behind the counter
 */
const STEP_FROM = 8 * DEG;
const STEP_RATE = 170 * DEG;
const STEP_WEIGHT = 0.6;
const STEP_RADIUS = 0.33;
const STEP_FADE = 0.14;
/** Stepping round, the blend of the stand and the step dips a toe up to 3 cm under the floor (measured): he is lifted this much, by how far the step is blended in */
const STEP_LIFT = 0.015;
/** Strolling, he turns into a new heading at his own pace (a walk between his posts, or home in a hurry, turns at TURN_RATE) */
const STROLL_TURN_RATE = 120 * DEG;
/**
 * A leg of an outing begins and ends with a foot under him (lib STEP_PASSING), so no crossfade
 * shuffles his feet: it begins there outright, and over the leg his stride is let out or taken
 * in by at most this share of the distance to end there too
 */
const STRIDE_GIVE = 0.12;
/**
 * Turning as he strolls, he turns about the foot that is on the floor, not about his middle (a
 * planted shoe a foot's length from his middle swept 20 to 30 cm over the floor through a corner:
 * measured). That takes his stance off the outing's line by at most PIVOT_REACH metres, walked
 * off like a hand-over's (DRIFT_OVER); over the last PIVOT_UNTIL metres of a leg he turns about
 * his middle again, so he arrives on the stop itself
 */
const PIVOT_REACH = 0.14;
const PIVOT_UNTIL = 0.6;
/** A shoe is on the floor while its toe joint is under this and its ankle under that, metres over the floor */
const PLANTED_TOE = 0.035;
const PLANTED_ANKLE = 0.165;
/** Seconds of the fade-in when he first appears */
const FADE_IN = 0.25;
/** His head turns this far from his chest, and tilts this far, at most */
const HEAD_YAW_LIMIT = 60 * DEG;
const HEAD_PITCH_LIMIT = 25 * DEG;
/** The head's ease toward what it looks at, and how fast the look takes over from the clip */
const LOOK_EASE = 0.18;
const LOOK_FADE = 0.3;
/** How the turn is shared: the head follows more than the neck */
const NECK_SHARE = 0.4;
/** The bubble's tail points a little over his hair */
const HEAD_CLEARANCE = 0.1;
/** The occasional gesture: this long after he comes to rest, if the visitor did something in the last while */
const NUDGE_MIN_MS = 30_000;
const NUDGE_SPAN_MS = 15_000;
const ACTIVE_WITHIN_MS = 10_000;
/** He appears once the lazy zones are warm, or this long after this chunk mounts (sooner when he is only coming back on a new canvas) */
const ZONES_WAIT_MS = 2500;
const ZONES_WAIT_BACK_MS = 600;

/** His second file is asked for this long after he first shows (it is 158 KB, and he does not go out for 8 s) */
const MOVES_AFTER_MS = 1200;
/** A gap between two of his frames longer than this is not a slow frame but a pause (he was out of the picture): the next step is one frame's */
const GAP_S = 0.25;
const GAP_STEP_S = 1 / 30;
const LONGEST_STEP_S = 0.1;
/** What is left of a handed-over stance's offset from the outing's line halves every this many metres walked, times ln 2 */
const DRIFT_OVER = 0.45;
/** The light on him is sampled again once he has moved this far, metres */
const RELIGHT_AFTER = 0.01;
/**
 * On the floor, a camera this close (metres, over the floor) dithers him out: gone within
 * NEAR_GONE, whole from NEAR_FULL. The clothing rack's camera stands 1.17 m from his room post, and
 * a phone held sideways (its picture is wider) had his dreads and shoulder in the left edge of the
 * settled rack shot; and the rack's and the accessories' flights pass by the room post, where his
 * face filled a corner mid-glide (look QA, second build; at 1.3 to 1.9 m his dithered face still
 * filled a quarter of the glide). Nothing shows him on the floor from under 3.6 m (the overviews:
 * the couch seat from a portrait phone's is the nearest). Up on his step behind the counter the
 * first build's CASHIER.cameraClearance holds (New releases films him there from 2.4 m).
 */
const NEAR_GONE = 1.7;
const NEAR_FULL = 2.8;
/**
 * How far the soles of each clip's planted foot sit under his origin, metres: his root is lifted
 * by it. The walk's and the stroll's are on it; every other clip's are CASHIER.lift under unless
 * listed here. Measured in the room (__roomCashier.pose, the lowest vertex of his shoes over the
 * floor, sixteen moments a clip): with these every standing clip's soles are within a
 * centimetre of the floor. The sitting clips' are for their standing ends; seated it is taken
 * back out (settle), so his hips sit SEAT.lift over the clips' own, no more
 */
const SEAT_SOLE = 0.01;
const SOLE: Partial<Record<AnyClip, number>> = { walk: 0, stroll: 0, sitDown: SEAT_SOLE, sitIdle: SEAT_SOLE, sitStretch: SEAT_SOLE, standUp: SEAT_SOLE };
/** The hit box hangs this far under his head joint while he is out, so standing it is where the box at his posts is (his head joint stands 1.10 to 1.14 m up) */
const HOT_HEAD = 1.12;
const HOT_CENTRE = 0.78 + 0.67 / 2;

const FIRST = Object.keys(CASHIER_MANIFEST.clips) as CashierClip[];
const CLIPS = ALL_CLIPS;
/** Where each sitting clip's root is in the room (fixed: the seat does not move) */
const SEAT_ROOT = Object.fromEntries(SEAT_CLIPS.map((clip) => [clip, seatRoot(clip)])) as Record<string, Placed>;

/** What survives a canvas remount: the routine and how he stands */
interface Runtime {
    state: CashierState;
    /** The yaw of his stance now: the way his feet point (his root is turned from it by the clips' own stances, CLIP_FEET) */
    yaw: number;
    /** Metres the walk clip has been moved on by turning (on top of the routine's odometer), and how far the stepping turn is blended in, 0…1 */
    turned: number;
    stepping: number;
    /** 0…1 as he fades in; 1 once he has appeared this visit (and again from 0 if he is placed somewhere in view at once) */
    fade: number;
    /** 0…1: how much of him a camera close by leaves drawn (NEAR_GONE) */
    close: number;
    /** ?debug=room: no close-camera fade (close-ups taken with __roomBake.pose; also while held) */
    nearOff: boolean;
    /** How far his body still had to turn last frame (the walk slows while it is large) */
    yawError: number;
    /** The clip the routine last asked for, and each clip's raw weight (drawn normalised) */
    playing: AnyClip;
    weights: Record<AnyClip, number>;
    /** The clips whose root stays where it was when they handed over (they ended standing somewhere else than they began), until they start afresh */
    pinned: Partial<Record<AnyClip, Placed>>;
    /** Out on a wander: how far his stance is from the outing's own line (a clip handed it over somewhere else), metres; walked off */
    drift: { x: number; z: number };
    /** How much of him is in a sitting clip now, 0…1 (set by place) */
    seat: number;
    /** He was put somewhere else at once: the next step eases nothing from where he was */
    snap: boolean;
    /** The routine's play key last frame: a new one starts a one-shot clip over */
    lastKey: number;
    /** The leg of an outing he is walking (its stop and pace), to know when a new one begins */
    leg: string | null;
    /** His routine runs on the frames that are drawn (set by sync: in the room, awake, not still), and when he last took a step, performance.now() */
    alive: boolean;
    lastStep: number;
    /** ?debug=room: the light dial, the awake window (ms) and a seed for his dice; null: the shipped ones */
    lightDial: number | null;
    /** ?debug=room: sample the room's light here [x, z] instead of where he stands (close-ups taken away from his post); null: where he stands */
    lightAt: readonly [number, number] | null;
    awake: number | null;
    seed: number | null;
    /** The head's aim (world yaw and pitch), eased, and how much of it shows */
    aimYaw: number;
    aimPitch: number;
    aimValid: boolean;
    lookWeight: number;
    /**
     * The clip's own pose of his neck and head, and what was last written over it. The mixer only
     * writes a bone when its value changed, so over a held or finished clip last frame's turned
     * head would still be there, and the look would be added to it again every frame
     */
    look: Record<"neck" | "Head", { base: Quaternion; written: Quaternion; valid: boolean }>;
    /** A held pose must be set and drawn once (still mode, or a remount) */
    poseDirty: boolean;
    /** ?debug=room: the routine advances only by __roomCashier.seek */
    hold: boolean;
}

function freshRuntime(): Runtime {
    return {
        state: CASHIER_INITIAL,
        yaw: 0,
        turned: 0,
        stepping: 0,
        fade: 0,
        close: 1,
        nearOff: false,
        yawError: 0,
        playing: "look",
        weights: Object.fromEntries(CLIPS.map((clip) => [clip, clip === "look" ? 1 : 0])) as Record<AnyClip, number>,
        pinned: {},
        drift: { x: 0, z: 0 },
        seat: 0,
        snap: false,
        lastKey: -1,
        leg: null,
        alive: false,
        lastStep: 0,
        lightDial: null,
        lightAt: null,
        awake: null,
        seed: null,
        aimYaw: 0,
        aimPitch: 0,
        aimValid: false,
        lookWeight: 0,
        look: {
            neck: { base: new Quaternion(), written: new Quaternion(), valid: false },
            Head: { base: new Quaternion(), written: new Quaternion(), valid: false },
        },
        poseDirty: true,
        hold: false,
    };
}

let runtime: Runtime = freshRuntime();
/** One warning a visit when his files can't be had */
let warned = false;

registerCashierDisposer(() => {
    runtime = freshRuntime();
    warned = false;
    disposeCashier();
});

/** The shortest turn from 0 to `angle`, −π…π */
function wrap(angle: number): number {
    return Math.atan2(Math.sin(angle), Math.cos(angle));
}

/** Only a visitor who asked for less motion gets the held pose (the Low tier lives like the others since the second build) */
function isStill(state: RoomState): boolean {
    return state.reducedMotion;
}

const _seen = new Vector3();
/** Round him for the picture test: his radius and a hand's swing, at his feet, his middle and over his hair */
const SEEN_REACH = CASHIER.radius + WEDGE.reach;
const SEEN_HEIGHTS = [0.03, 0.75, 1.5] as const;
const SEEN_CORNERS = [
    [0, 0],
    [SEEN_REACH, 0],
    [-SEEN_REACH, 0],
    [0, SEEN_REACH],
    [0, -SEEN_REACH],
] as const;

/**
 * Whether any of him standing at (x, z) is in the camera's picture now (its last drawn pose). For
 * a portrait screen's overview, whose picture is narrow and leaves him out of it most of the time:
 * the live camera, so an iPad held upright (it sees more of the room than a phone) is judged by
 * what it really shows (lib wander WEDGE is the 393 × 852 design check)
 */
function cameraSees(view: Camera, x: number, z: number): boolean {
    for (const [dx, dz] of SEEN_CORNERS) {
        for (const y of SEEN_HEIGHTS) {
            _seen.set(x + dx, y, z + dz).project(view);
            if (_seen.z > -1 && _seen.z < 1 && Math.abs(_seen.x) <= 1 && Math.abs(_seen.y) <= 1) return true;
        }
    }
    return false;
}

function isPaused(state: RoomState): boolean {
    return state.renderPaused || state.asleep;
}

function viewOf(state: RoomState): { station: RoomState["station"]; onScreen: boolean; tight: boolean } {
    return {
        station: state.station,
        onScreen: cashierOnScreen({ station: state.station, shelfNear: state.shelfNear, isPhone: state.isPhone, portrait: state.portrait, inspecting: state.inspectSlug !== null }),
        // A portrait phone: he keeps to the stand (lib cashierWant)
        tight: state.isPhone && state.portrait,
    };
}

function seconds(): number {
    return performance.now() / 1000;
}

function lookPoint(look: CashierLook, camera: Vector3, out: Vector3): Vector3 {
    if (look === "camera") return out.copy(camera);
    const point: Vec3 = look === "releases" ? CASHIER_RELEASES_TARGET : look === "tv" ? CASHIER.stareTv : CASHIER.stareRack;
    return out.set(point[0], point[1], point[2]);
}

/** A soft dark blob: the shadow's three patches each stretch one of these over the floor */
function blobTexture(): CanvasTexture {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 64;
    const context = canvas.getContext("2d");
    if (context) {
        const gradient = context.createRadialGradient(32, 32, 0, 32, 32, 32);
        gradient.addColorStop(0, "rgba(0,0,0,1)");
        gradient.addColorStop(0.55, "rgba(0,0,0,0.5)");
        gradient.addColorStop(1, "rgba(0,0,0,0)");
        context.fillStyle = gradient;
        context.fillRect(0, 0, 64, 64);
    }
    return new CanvasTexture(canvas);
}

/**
 * His shadow on the floor: one draw call, three soft patches whose corners are moved each frame
 * he moves. A wide faint one under his whole stance (his body's shade), and a small darker one
 * under each shoe, turned the way the shoe points, so a foot reads as standing on the floor
 * wherever the pose puts it (the one wide blob was centred on his root and had faded to nothing
 * under the shoe a visitor sees: look QA finding 9).
 */
const SHADOW_BODY = 0.46;
const SHADOW_FOOT = 0.9;
/** The body's patch reaches this far past the middle of each foot along the line between them, and is this deep across it, metres */
const SHADOW_REACH = 0.3;
const SHADOW_DEPTH = 0.62;
/** A shoe's patch: half its length (heel to toe, and a little over) and half its width, metres */
const SHADOW_SHOE_LENGTH = 0.25;
const SHADOW_SHOE_WIDTH = 0.16;
/** Just over the floor (and pulled toward the camera by the material's polygon offset) */
const SHADOW_Y = 0.012;

/** The shadow's geometry: three quads (body, left shoe, right shoe) in world space, each with the blob's whole texture and its own strength in the vertex alpha */
function shadowGeometry(): BufferGeometry {
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new BufferAttribute(new Float32Array(3 * 4 * 3), 3));
    const uv = new Float32Array(3 * 4 * 2);
    const color = new Float32Array(3 * 4 * 4);
    const index: number[] = [];
    for (let quad = 0; quad < 3; quad++) {
        uv.set([0, 0, 1, 0, 1, 1, 0, 1], quad * 8);
        for (let corner = 0; corner < 4; corner++) color.set([0, 0, 0, quad === 0 ? SHADOW_BODY : SHADOW_FOOT], (quad * 4 + corner) * 4);
        const first = quad * 4;
        index.push(first, first + 1, first + 2, first, first + 2, first + 3);
    }
    geometry.setAttribute("uv", new BufferAttribute(uv, 2));
    geometry.setAttribute("color", new BufferAttribute(color, 4));
    geometry.setIndex(index);
    // Never measured from its corners: it moves with him (placeShadow)
    geometry.boundingSphere = new Sphere(new Vector3(), 1);
    return geometry;
}

/** One quad of the shadow: centred on (x, z), `along` × `across` metres (half sizes), its long side pointing (dx, dz) */
function setShadowQuad(positions: Float32Array, quad: number, x: number, z: number, dx: number, dz: number, along: number, across: number): void {
    const length = Math.hypot(dx, dz) || 1;
    const ux = dx / length;
    const uz = dz / length;
    // Counter-clockwise seen from above (the quad faces up)
    const corners = [
        [-along, across],
        [along, across],
        [along, -across],
        [-along, -across],
    ];
    for (let corner = 0; corner < 4; corner++) {
        const [a, b] = corners[corner];
        const at = (quad * 4 + corner) * 3;
        positions[at] = x + ux * a - uz * b;
        positions[at + 1] = SHADOW_Y;
        positions[at + 2] = z + uz * a + ux * b;
    }
}

function noRaycast(): void {}

const _head = new Vector3();
const _front = new Vector3();
const _side = new Vector3();
const _target = new Vector3();
const _right = new Vector3();
const _up = new Vector3(0, 1, 0);
const _yawQ = new Quaternion();
const _pitchQ = new Quaternion();
const _deltaQ = new Quaternion();
const _parentQ = new Quaternion();
const _boneQ = new Quaternion();
const _point = new Vector3();
const _footA = new Vector3();
const _footB = new Vector3();
const _toeA = new Vector3();
const _toeB = new Vector3();
const _tint = new Color();

interface CashierDebug {
    state: () => unknown;
    clips: Record<string, number>;
    trigger: (name: string, arg?: number) => unknown;
    play: (name: string, arg?: number) => unknown;
    hold: (on: boolean) => void;
    seek: (time: number, all?: boolean) => Promise<unknown>;
    pose: (clip: AnyClip, t: number) => Promise<unknown>;
    cut: (height: number) => void;
    /** A wander now (a named outing, or one by the dice): only from rest at home at the overview, once his moves are in */
    outing: (id?: OutingId) => unknown;
    /** To a named stop and back: "stereo", "tv", "crate" or "couch" */
    goto: (stop: string) => unknown;
    /** To the couch to sit; and get up (or leave the stop he is at) now */
    sit: () => unknown;
    stand: () => unknown;
    /** One of the seven other lines now (0…6, or one by the dice) */
    mutter: (index?: number) => unknown;
    /** The light dial, 0…1 (no argument: back to the shipped one) */
    light: (dial?: number) => unknown;
    /** Sample the room's light at [x, z] whatever he is (no arguments: where he stands again) */
    lightAt: (x?: number, z?: number) => unknown;
    /** The awake window, ms (no argument: back to the shipped one; Infinity: never) */
    awake: (ms?: number) => unknown;
    /** Seed his dice (no argument: back to Math.random) */
    seed: (seed?: number) => void;
    /** The close-camera fade on (true, the default) or off, for close-ups with __roomBake.pose (it is off while he is held anyway) */
    near: (on?: boolean) => void;
}

export default function Cashier() {
    const gl = useThree((three) => three.gl);
    const scene = useThree((three) => three.scene);
    const camera = useThree((three) => three.camera);
    const invalidate = useThree((three) => three.invalidate);
    const tier = useRoomStore((state) => state.tier);
    const debug = useRoomStore((state) => state.debug);
    // While he moves or speaks his hover label and its brackets keep off him (they sat on his chest through the line)
    const quiet = useRoomStore((state) => state.cashier.busy || state.cashier.bubble);
    // Where a tap can reach him: in the picture (the overview, New releases before a phone's close-up), nothing lifted
    const inReach = useRoomStore((state) => viewOf(state).onScreen || (state.station === "overview" && state.inspectSlug === null));
    /** …and the routine lets one through where he is (not mid-cut; out on a wander by lib CASHIER_TAP_AWAY) */
    const [tappable, setTappable] = useState(true);
    const reachable = inReach && tappable;

    /** His files are in (they live in cashier/assets, outside React: the mount effect takes them from there) */
    const [filesIn, setFilesIn] = useState(false);
    const [zonesIn, setZonesIn] = useState(false);
    const [shown, setShown] = useState(false);

    const group = useRef<Group>(null);
    const hot = useRef<Group>(null);
    const shadow = useRef<Mesh>(null);
    /** What the frame loop needs of this mount */
    const live = useRef<{
        asset: CashierAsset;
        uniforms: InkUniforms;
        send: (event: CashierEvent) => void;
        advance: (dt: number) => void;
        pose: () => void;
        showClip: (clip: AnyClip, t: number) => void;
        refade: () => void;
        relight: () => void;
        sync: () => void;
        report: () => Record<string, unknown>;
    } | null>(null);

    // ── His files: the texture size follows the tier (the canvas remounts on a tier change) ──
    useEffect(() => {
        let cancelled = false;
        const store = useRoomStore.getState();
        if (store.cashier.status === "off") store.setCashierStatus("loading");
        loadCashier(cashierTextureSize(tier)).then(
            () => {
                if (!cancelled) setFilesIn(true);
            },
            (error: unknown) => {
                if (cancelled) return;
                if (!warned) {
                    warned = true;
                    console.warn("[room] no cashier this visit:", error instanceof Error ? error.message : error);
                }
                useRoomStore.getState().setCashierStatus("failed");
            },
        );
        return () => {
            cancelled = true;
        };
    }, [tier]);

    // ── …shown once the lazy zones are warm too (their download and compile come first), or soon after ──
    useEffect(() => {
        const timer = window.setTimeout(() => setZonesIn(true), peekCashier() ? ZONES_WAIT_BACK_MS : ZONES_WAIT_MS);
        const stop = onZonesWarm(() => setZonesIn(true));
        return () => {
            window.clearTimeout(timer);
            stop();
        };
    }, []);

    // ── The blob under his feet (Mid and High: Low has no draw call to spare for it) ──
    const blob = useMemo(() => {
        if (tier === "low") return null;
        const texture = blobTexture();
        const material = new MeshBasicMaterial({ map: texture, color: "#000000", vertexColors: true, transparent: true, opacity: 1, depthWrite: false, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
        return { texture, material, geometry: shadowGeometry() };
    }, [tier]);
    useEffect(
        () => () => {
            blob?.texture.dispose();
            blob?.material.dispose();
            blob?.geometry.dispose();
        },
        [blob],
    );

    // ── In the scene: his material, the compile while hidden, then the routine ──
    useEffect(() => {
        const holder = group.current;
        const asset = filesIn ? peekCashier() : null;
        if (!asset || !zonesIn || !holder) return;
        let cancelled = false;
        const rt = runtime;
        const uniforms = createInkUniforms();
        const material = createInkMaterial(asset.texture, uniforms, useRoomStore.getState().debug);
        const previous = asset.mesh.material;
        asset.mesh.material = material;
        for (const old of Array.isArray(previous) ? previous : [previous]) old.dispose();
        holder.add(asset.root);
        textureCache.put("cashier:base", asset.texture, { pinned: true });

        let quietTimer = 0;
        let nudgeTimer = 0;
        let mutterTimer = 0;
        let movesTimer = 0;
        let lastInput = performance.now();
        const onInput = () => {
            lastInput = performance.now();
            // The visitor is about again: his mutters stop slowing down
            if (rt.state.mutterCount > 0) send({ type: "input", now: seconds() });
        };

        /** His dice: Math.random, or a seeded run for QA */
        const random = (): number => {
            if (rt.seed === null) return Math.random();
            rt.seed = (rt.seed * 1664525 + 1013904223) % 4294967296;
            return rt.seed / 4294967296;
        };

        const actionOf = (clip: AnyClip) => (isMove(clip) ? (asset.moves?.[clip] ?? null) : asset.actions[clip]);

        /** The clips' shares of the pose, the stepping turn's steps included: they sum to one */
        const share = (clip: AnyClip, total: number, step: AnyClip): number => {
            const base = (rt.weights[clip] / total) * (1 - STEP_WEIGHT * rt.stepping);
            return clip === step ? base + STEP_WEIGHT * rt.stepping : base;
        };
        const totalWeight = () => CLIPS.reduce((sum, clip) => sum + rt.weights[clip], 0) || 1;

        /** Where his stance is: a point of the counter path (up the step behind the return), or of an outing's leg on the floor */
        const stancePoint = (): { x: number; y: number; z: number; floor: number } => {
            const away = rt.state.away;
            if (away) {
                const point = wanderPoint(away);
                return { x: point.x + rt.drift.x, y: 0, z: point.z + rt.drift.z, floor: 1 };
            }
            const [x, y, z] = cashierPosition(rt.state.s);
            // (the feet tables apply only on the real floor: behind the counter his feet are out of sight, and he keeps to the path's line)
            return { x, y, z, floor: 1 - cashierStepHeight(z) / CASHIER.step };
        };

        /** Whether he is in the picture: the station's own rule, and on a portrait phone's overview its narrow wedge */
        const seen = (store: RoomState): boolean => {
            const view = viewOf(store);
            if (view.onScreen) return true;
            if (store.station !== "overview" || store.inspectSlug !== null) return false;
            return cameraSees(camera, asset.root.position.x, asset.root.position.z);
        };
        const awakeLeft = (store: RoomState): number => cashierAwakeLeft(store.tier, idleMs(performance.now()), rt.awake ?? CASHIER_AWAKE_MS);

        /**
         * What he asks of the room's clock. In the picture: frames at his rate, and the room awake
         * for the awake window. Out of it he asks for nothing and his routine moves only on the
         * frames the room draws for its own reasons (that is how a portrait phone's outing starts,
         * and why the room is free to sleep once he has walked out of its picture), with one
         * exception, the first build's: a flow under way is finished (he is never left mid-stride
         * for the visitor to come back to). Still (reduced motion), asleep or paused: nothing.
         */
        const sync = () => {
            const store = useRoomStore.getState();
            const state = rt.state;
            rt.alive = state.phase !== "absent" && !state.frozen && !state.still && !rt.hold && !cancelled;
            const inPicture = rt.alive && seen(store);
            const paced = inPicture || (rt.alive && cashierBusy(state));
            setPace("cashier", paced ? cashierFps(store.tier, store.isPhone, cashierMoving(state)) : 0);
            setAwakeHold("cashier", inPicture ? cashierAwakeMs(store.tier, rt.awake ?? CASHIER_AWAKE_MS) : 0);
            setMidMove("cashier", rt.alive && cashierMoving(state));
        };

        // ── The room's light on him ──
        const light = new Float32Array(18);
        const lit = { x: NaN, z: NaN, g1: NaN, g2: NaN, r: NaN, g: NaN, b: NaN };
        const relight = () => {
            const dial = rt.lightDial ?? CASHIER_LIGHT;
            if (uniforms.uCashierLight.value !== dial) uniforms.uCashierLight.value = dial;
            if (dial <= 0) return;
            const bake = bakeUniforms();
            // The lights' live states only where the room draws them (the dynamic layer is bound); else the room at rest
            const moving = bake.uLmDyn.value !== null;
            const g1 = moving ? bake.uG1.value : LIGHT_AT_REST.g1;
            const g2 = moving ? bake.uG2.value : LIGHT_AT_REST.g2;
            const r = moving ? bake.uC3.value.x : LIGHT_AT_REST.c3[0];
            const g = moving ? bake.uC3.value.y : LIGHT_AT_REST.c3[1];
            const b = moving ? bake.uC3.value.z : LIGHT_AT_REST.c3[2];
            // Where his chest is: over his root, or (seated: a sitting clip's root is well off his body) on the seat
            const x = rt.lightAt ? rt.lightAt[0] : asset.root.position.x + (SEAT.x - asset.root.position.x) * rt.seat;
            const z = rt.lightAt ? rt.lightAt[1] : asset.root.position.z + (SEAT.z - asset.root.position.z) * rt.seat;
            if (Math.abs(x - lit.x) < RELIGHT_AFTER && Math.abs(z - lit.z) < RELIGHT_AFTER && g1 === lit.g1 && g2 === lit.g2 && r === lit.r && g === lit.g && b === lit.b) return;
            lit.x = x;
            lit.z = z;
            lit.g1 = g1;
            lit.g2 = g2;
            lit.r = r;
            lit.g = g;
            lit.b = b;
            cashierLight(x, z, { g1, g2, c3: [r, g, b] }, light);
            for (let face = 0; face < 6; face++) uniforms.uCashierProbe.value[face].setRGB(light[face * 3], light[face * 3 + 1], light[face * 3 + 2]);
        };

        /** How much of him is drawn: the first fade-in, and a cut's fade out and in */
        const refade = () => {
            uniforms.uCashierFade.value = rt.fade * cashierFade(rt.state) * rt.close;
        };

        const place = () => {
            const { x, y, z, floor } = stancePoint();
            const total = totalWeight();
            const step = cashierStepClip(rt.state);
            const cos = Math.cos(rt.yaw);
            const sin = Math.sin(rt.yaw);
            // Each standing clip plants its feet its own way: his root is turned and moved so they stay put (lib CLIP_FEET).
            // A sitting clip's root is on the seat, wherever the stance is
            let px = 0;
            let pz = 0;
            let turn = 0;
            let lift = 0;
            let seat = 0;
            for (const clip of CLIPS) {
                const weight = share(clip, total, step);
                if (weight <= 0) continue;
                const fixed = isSeatClip(clip) ? SEAT_ROOT[clip] : rt.pinned[clip];
                if (fixed) {
                    px += weight * fixed.x;
                    pz += weight * fixed.z;
                    turn += weight * wrap(fixed.yaw - rt.yaw);
                    if (isSeatClip(clip)) seat += weight;
                } else {
                    const feet = CLIP_FEET[clip];
                    px += weight * (x + (feet.shift[0] * cos + feet.shift[1] * sin) * floor);
                    pz += weight * (z + (-feet.shift[0] * sin + feet.shift[1] * cos) * floor);
                    turn += weight * feet.turn;
                }
                // The standing clips' soles sit a little under his origin; the walks' are on it
                lift += weight * (SOLE[clip] ?? CASHIER.lift);
            }
            rt.seat = seat;
            asset.root.position.set(px, y + lift + STEP_LIFT * rt.stepping, pz);
            asset.root.rotation.set(0, rt.yaw + turn, 0);
            uniforms.uCashierFeet.value = y;
            refade();
            uniforms.uCashierTint.value.copy(_tint.copy(INK_LEVEL.room).lerp(INK_LEVEL.stand, MathUtils.clamp(rt.state.s / CASHIER_PATH_LENGTH, 0, 1)));
            relight();
        };

        /** Seated he is lifted onto the cushion as his hips come down (the couch is high for him). Call right after the mixer */
        const settle = () => {
            if (rt.seat <= 0) return;
            asset.root.updateMatrixWorld(true);
            const hips = asset.joints.Hips.getWorldPosition(_point).y - asset.root.position.y;
            asset.root.position.y += seatLift(hips) * (1 - SEAT_SOLE / SEAT.lift) * rt.seat;
        };

        /** The hit box: at his posts where the first build had it; out on a wander it hangs from his head, seated or bent over the crate */
        const placeHot = () => {
            const box = hot.current;
            if (!box) return;
            if (rt.state.away) {
                asset.root.updateMatrixWorld(true);
                asset.joints.Head.getWorldPosition(_point);
                box.position.set(_point.x, _point.y - HOT_HEAD, _point.z);
            } else {
                const { x, y, z } = stancePoint();
                box.position.set(x, y, z);
            }
            box.rotation.y = asset.root.rotation.y;
        };

        /** The shadow on the floor: under his stance and under each shoe, wherever the pose has them. Call after the mixer */
        const placeShadow = () => {
            const blobMesh = shadow.current;
            if (!blobMesh || !blob) return;
            // On the real floor under him; gone as he climbs the step nobody can see
            const floorY = uniforms.uCashierFeet.value;
            const onStep = rt.state.away ? 0 : cashierStepHeight(asset.root.position.z);
            const fade = MathUtils.clamp(1 - onStep / 0.08, 0, 1) * uniforms.uCashierFade.value;
            blob.material.opacity = fade;
            blobMesh.visible = fade > 0.02;
            if (!blobMesh.visible) return;
            asset.root.updateMatrixWorld(true);
            const { LeftFoot, RightFoot, LeftToeBase, RightToeBase } = asset.joints;
            LeftFoot.getWorldPosition(_footA);
            LeftToeBase.getWorldPosition(_toeA);
            RightFoot.getWorldPosition(_footB);
            RightToeBase.getWorldPosition(_toeB);
            const attribute = blob.geometry.getAttribute("position") as BufferAttribute;
            const positions = attribute.array as Float32Array;
            // The middle of each shoe (ankle to toe), and the way it points
            const ax = (_footA.x + _toeA.x) / 2;
            const az = (_footA.z + _toeA.z) / 2;
            const bx = (_footB.x + _toeB.x) / 2;
            const bz = (_footB.z + _toeB.z) / 2;
            // A shoe in the air (a step, or hanging off the couch) throws less of a shadow, and a softer one
            // (an ankle stands 10 to 14 cm over the floor; in a stride it comes up to 26, seated to 34)
            const lifted = (ankle: number) => MathUtils.clamp((ankle - floorY - 0.17) / 0.1, 0, 1);
            const grow = (ankle: number) => 1 + 0.5 * lifted(ankle);
            setShadowQuad(positions, 0, (ax + bx) / 2, (az + bz) / 2, ax - bx, az - bz, Math.hypot(ax - bx, az - bz) / 2 + SHADOW_REACH, SHADOW_DEPTH / 2);
            setShadowQuad(positions, 1, ax, az, _toeA.x - _footA.x, _toeA.z - _footA.z, SHADOW_SHOE_LENGTH * grow(_footA.y), SHADOW_SHOE_WIDTH * grow(_footA.y));
            setShadowQuad(positions, 2, bx, bz, _toeB.x - _footB.x, _toeB.z - _footB.z, SHADOW_SHOE_LENGTH * grow(_footB.y), SHADOW_SHOE_WIDTH * grow(_footB.y));
            attribute.needsUpdate = true;
            const colors = blob.geometry.getAttribute("color") as BufferAttribute;
            const alphas = colors.array as Float32Array;
            for (let corner = 0; corner < 4; corner++) {
                // Seated, most of his body's shade is the couch's own (baked): what falls on the floor is his legs'
                alphas[corner * 4 + 3] = SHADOW_BODY * (1 - 0.45 * rt.seat);
                alphas[(4 + corner) * 4 + 3] = SHADOW_FOOT * (1 - 0.6 * lifted(_footA.y));
                alphas[(8 + corner) * 4 + 3] = SHADOW_FOOT * (1 - 0.6 * lifted(_footB.y));
            }
            colors.needsUpdate = true;
            blob.geometry.boundingSphere?.center.set((ax + bx) / 2, SHADOW_Y, (az + bz) / 2);
        };

        /** Where his stance should point: along the path while he walks, his planted feet at the room post and on an outing, else the routine's chest aim (turned by the clip's own chest) */
        const yawTarget = (): number => {
            const aim = cashierAim(rt.state);
            if (aim.feet !== null) return aim.feet;
            if (aim.chest === null) return cashierWalkYaw(rt.state);
            let chest = aim.chest;
            if (aim.toCamera > 0) {
                const toCamera = Math.atan2(camera.position.x - asset.root.position.x, camera.position.z - asset.root.position.z);
                chest += wrap(toCamera - chest) * aim.toCamera;
            }
            return chest - CLIP_CHEST[rt.state.still ? "look" : rt.playing];
        };

        /** Draw the weights: normalised, so they always sum to one (a shortfall would blend in the bind pose) */
        const applyWeights = () => {
            const total = totalWeight();
            const step = cashierStepClip(rt.state);
            for (const clip of CLIPS) actionOf(clip)?.setEffectiveWeight(share(clip, total, step));
        };

        /** Back to the clip's own neck and head (see Runtime.look), remembering them */
        const clipPose = () => {
            for (const name of ["neck", "Head"] as const) {
                const bone = asset.joints[name];
                const memo = rt.look[name];
                if (memo.valid && bone.quaternion.equals(memo.written)) bone.quaternion.copy(memo.base);
                else memo.base.copy(bone.quaternion);
                memo.valid = false;
            }
        };

        /** A turn about the world's up and a tilt about his head's own right, applied to one joint in world space */
        const turnJoint = (name: "neck" | "Head", turn: number, tilt: number) => {
            const bone = asset.joints[name];
            _yawQ.setFromAxisAngle(_up, turn);
            _pitchQ.setFromAxisAngle(_right, -tilt);
            _deltaQ.multiplyQuaternions(_yawQ, _pitchQ);
            if (bone.parent) bone.parent.getWorldQuaternion(_parentQ);
            else _parentQ.identity();
            bone.getWorldQuaternion(_boneQ);
            bone.quaternion.copy(_parentQ.invert()).multiply(_deltaQ).multiply(_boneQ);
            bone.updateMatrixWorld(true);
            rt.look[name].written.copy(bone.quaternion);
            rt.look[name].valid = true;
        };

        /** Turn his neck and head toward what he looks at, over the clip's own pose. Call right after the mixer */
        const applyLook = (dt: number, snap: boolean) => {
            clipPose();
            const aim = cashierAim(rt.state);
            rt.lookWeight = snap ? aim.lookWeight : rt.lookWeight + MathUtils.clamp(aim.lookWeight - rt.lookWeight, -dt / LOOK_FADE, dt / LOOK_FADE);
            if (rt.lookWeight < 1e-3) {
                rt.aimValid = false;
                return;
            }
            const { Head, headfront, LeftShoulder, RightShoulder } = asset.joints;
            asset.root.updateMatrixWorld(true);
            Head.getWorldPosition(_head);
            headfront.getWorldPosition(_front).sub(_head).normalize();
            const nowYaw = Math.atan2(_front.x, _front.z);
            const nowPitch = Math.asin(MathUtils.clamp(_front.y, -1, 1));
            // His chest's facing, from the shoulder line
            LeftShoulder.getWorldPosition(_side).sub(RightShoulder.getWorldPosition(_target));
            const chestYaw = Math.atan2(-_side.z, _side.x);
            lookPoint(aim.look, camera.position, _target).sub(_head);
            const wantYaw = chestYaw + MathUtils.clamp(wrap(Math.atan2(_target.x, _target.z) - chestYaw), -HEAD_YAW_LIMIT, HEAD_YAW_LIMIT);
            const wantPitch = MathUtils.clamp(Math.atan2(_target.y, Math.hypot(_target.x, _target.z)), -HEAD_PITCH_LIMIT, HEAD_PITCH_LIMIT);
            if (snap) {
                rt.aimYaw = wantYaw;
                rt.aimPitch = wantPitch;
            } else if (!rt.aimValid) {
                // Taking over from the clip: start from where the clip has his head
                rt.aimYaw = nowYaw;
                rt.aimPitch = nowPitch;
            } else {
                const ease = 1 - Math.exp(-dt / LOOK_EASE);
                rt.aimYaw += wrap(wantYaw - rt.aimYaw) * ease;
                rt.aimPitch += (wantPitch - rt.aimPitch) * ease;
            }
            rt.aimValid = true;
            const turn = wrap(rt.aimYaw - nowYaw) * rt.lookWeight;
            const tilt = (rt.aimPitch - nowPitch) * rt.lookWeight;
            if (Math.abs(turn) < 1e-4 && Math.abs(tilt) < 1e-4) return;
            _right.crossVectors(_up, _front).normalize();
            // The neck takes part of it; the head, its child, the rest
            turnJoint("neck", turn * NECK_SHARE, tilt * NECK_SHARE);
            turnJoint("Head", turn * (1 - NECK_SHARE), tilt * (1 - NECK_SHARE));
        };

        /** Only this clip shows, at once */
        const only = (clip: AnyClip) => {
            for (const name of CLIPS) rt.weights[name] = name === clip ? 1 : 0;
            rt.playing = clip;
            rt.stepping = 0;
            rt.pinned = {};
        };

        /** A held pose: the calm stand at its first frame, at his post, his head on what he looks at */
        const pose = () => {
            rt.poseDirty = false;
            rt.snap = false;
            only("look");
            rt.drift.x = rt.drift.z = 0;
            asset.actions.look.paused = true;
            if (rt.state.still) asset.actions.look.time = 0;
            applyWeights();
            place();
            rt.yaw = yawTarget();
            rt.yawError = 0;
            place();
            asset.mixer.update(0);
            settle();
            applyLook(0, true);
            placeHot();
            placeShadow();
        };

        /** ?debug=room: one clip at one time, where he is (a sitting clip: on the seat) */
        const showClip = (clip: AnyClip, t: number) => {
            const action = actionOf(clip);
            if (!action) return;
            only(clip);
            action.reset();
            action.paused = true;
            action.time = t;
            applyWeights();
            place();
            asset.mixer.update(0);
            settle();
            placeHot();
            placeShadow();
        };

        /**
         * A clip that ends standing somewhere else than it began (getting up, the head scratch) has
         * just handed over to `next`. The clip's root stays where it was through the crossfade, and
         * his stance moves to where he now is: for a standing clip, where the last frame has his
         * feet (so no shoe slides); for his first step, where his hips are, facing the way his chest
         * does (so he neither jumps nor twists as he sets off).
         */
        const handOver = (clip: AnyClip, next: AnyClip) => {
            const end = CLIP_FEET_END[clip];
            if (!end || rt.pinned[clip] || !rt.state.away || !isMove(clip)) return;
            const at = stancePoint();
            const root = isSeatClip(clip) ? SEAT_ROOT[clip] : rootFromStance({ x: at.x, z: at.z, yaw: rt.yaw }, CLIP_FEET[clip]);
            let stance: Placed;
            if (isStepClip(next)) {
                const yaw = root.yaw + CLIP_STANCE[clip] - CLIP_STANCE[next];
                const hips = CASHIER_MOVES.pelvis[clip].end;
                const steps = CASHIER_MOVES.pelvis.stroll.start;
                const [hx, hz] = turned([hips[0], hips[2]], root.yaw);
                const [sx, sz] = turned([steps[0], steps[2]], yaw);
                stance = { x: root.x + hx - sx, z: root.z + hz - sz, yaw };
            } else stance = stanceFromRoot(root, end);
            rt.pinned[clip] = root;
            rt.yaw = stance.yaw;
            // (the outing's own point has not moved: a leg starts where the stop was)
            rt.drift.x += stance.x - at.x;
            rt.drift.z += stance.z - at.z;
        };

        /**
         * Out strolling, a turn of `turn` radians goes about the shoe that is on the floor (as the
         * last frame drew it): his stance point is carried round it, `share` of the way
         */
        const pivot = (turn: number, share: number) => {
            if (share <= 0) return;
            const { LeftFoot, RightFoot, LeftToeBase, RightToeBase } = asset.joints;
            LeftToeBase.getWorldPosition(_toeA);
            RightToeBase.getWorldPosition(_toeB);
            const left = _toeA.y < PLANTED_TOE && LeftFoot.getWorldPosition(_footA).y < PLANTED_ANKLE;
            const right = _toeB.y < PLANTED_TOE && RightFoot.getWorldPosition(_footB).y < PLANTED_ANKLE;
            if (!left && !right) return;
            // Both down: the one that carries him (the lower ankle)
            const ball = left && (!right || _footA.y <= _footB.y) ? _toeA : _toeB;
            const at = stancePoint();
            const dx = at.x - ball.x;
            const dz = at.z - ball.z;
            const cos = Math.cos(turn);
            const sin = Math.sin(turn);
            const before = Math.hypot(rt.drift.x, rt.drift.z);
            // (a turn of θ about the world's up takes (x, z) to (x cos θ + z sin θ, −x sin θ + z cos θ))
            rt.drift.x += (dx * cos + dz * sin - dx) * share;
            rt.drift.z += (-dx * sin + dz * cos - dz) * share;
            // No further off the line than the reach (or than a hand-over had already left him)
            const far = Math.hypot(rt.drift.x, rt.drift.z);
            const most = Math.max(PIVOT_REACH, before);
            if (far > most) {
                rt.drift.x *= most / far;
                rt.drift.z *= most / far;
            }
        };

        /** One step of the routine and of everything that moves with it */
        const advance = (dt: number) => {
            const store = useRoomStore.getState();
            const odometer = rt.state.odometer;
            const inPicture = seen(store);
            send({ type: "tick", dt, yawError: rt.yawError, roll: random(), awakeLeft: awakeLeft(store), seen: inPicture });
            if (rt.state.still || rt.state.frozen) return;
            // Out of the picture and at rest (the room drawing for its own loops at a station that
            // doesn't show him): the routine's clock goes on, the mixer and the bones wait (performance QA)
            if (!inPicture && !cashierBusy(rt.state) && rt.leg === null) {
                sync();
                return;
            }
            const walked = Math.max(0, rt.state.odometer - odometer);
            // A leg of an outing: its steps begin from a passing pose (set while the step clip shows nothing yet)
            // and are paced to end in one
            const out = rt.state.away;
            const leg = out && out.mode === "walk" ? `${out.stop}/${out.fast ? "walk" : "stroll"}` : null;
            if (out && leg) {
                const clip = out.fast ? "walk" : "stroll";
                const left = wanderLegLeft(out);
                if (leg !== rt.leg && share(clip, totalWeight(), cashierStepClip(rt.state)) < 0.02) rt.turned += stepPhaseStart(clip, odometer + rt.turned, left + walked);
                rt.turned += MathUtils.clamp(stepPhaseDebt(clip, rt.state.odometer + rt.turned + left), -STRIDE_GIVE * walked, STRIDE_GIVE * walked);
            }
            rt.leg = leg;
            const play = cashierPlay(rt.state);
            const entered = play.key !== rt.lastKey;
            rt.lastKey = play.key;
            if (play.clip !== rt.playing) handOver(rt.playing, play.clip);
            if (!rt.state.away) rt.drift.x = rt.drift.z = 0;
            else if (walked > 0) {
                // What a hand-over left between his stance and the outing's line is walked off
                const keep = Math.exp(-walked / DRIFT_OVER);
                rt.drift.x *= keep;
                rt.drift.z *= keep;
            }
            const action = actionOf(play.clip);
            if (action) {
                if (entered) delete rt.pinned[play.clip];
                if (play.time !== undefined) {
                    // A move of his second file: the routine says where in it he is
                    action.paused = true;
                    action.time = play.time;
                } else if (!play.loop && entered) {
                    // A one-shot starts over at its own stretch each time it begins
                    action.reset();
                    action.time = play.start;
                } else if (play.loop && !isStepClip(play.clip)) action.paused = false;
                // (the calm stand carries on from where it was; a walk's time is set from the distance below)
            }
            rt.playing = play.clip;
            if (rt.snap) only(play.clip);
            const fade = play.fade > 0 ? dt / play.fade : 1;
            for (const clip of CLIPS) {
                const target = clip === play.clip ? 1 : 0;
                rt.weights[clip] += MathUtils.clamp(target - rt.weights[clip], -fade, fade);
                // What no longer shows stops where it is
                if (!isMove(clip) && clip !== "walk" && clip !== play.clip && rt.weights[clip] <= 0) asset.actions[clip].paused = true;
            }
            const walks = cashierWalking(rt.state);
            const seated = rt.state.away ? wanderSeated(rt.state.away) : false;
            let turn = 0;
            if (rt.snap) {
                rt.yaw = yawTarget();
                rt.yawError = 0;
            } else if (!seated) {
                const error = wrap(yawTarget() - rt.yaw);
                // On the spot, on the floor where his legs show, a real turn is stepped round
                const onFloor = rt.state.away !== null || cashierStepHeight(cashierPosition(rt.state.s)[2]) < CASHIER.step / 2;
                const steps = !walks && onFloor && Math.abs(error) > STEP_FROM;
                rt.stepping += MathUtils.clamp((steps ? 1 : 0) - rt.stepping, -dt / STEP_FADE, dt / STEP_FADE);
                const rate = !walks && onFloor ? STEP_RATE : rt.state.away && !rt.state.away.fast ? STROLL_TURN_RATE : TURN_RATE;
                turn = MathUtils.clamp(error * Math.min(1, 14 * dt), -rate * dt, rate * dt);
                if (walks && out && turn !== 0) pivot(turn, MathUtils.clamp(wanderLegLeft(out) / PIVOT_UNTIL, 0, 1));
                rt.yaw += turn;
                rt.yawError = wrap(yawTarget() - rt.yaw);
            } else {
                rt.stepping = Math.max(0, rt.stepping - dt / STEP_FADE);
                rt.yawError = 0;
            }
            // Turning moves the steps on as walking does (less so the faster he is already going, where his steps are the distance's)
            const pace = rt.state.away && !rt.state.away.fast ? WANDER_CONFIG.strollSpeed : CASHIER_CONFIG.walkSpeed;
            rt.turned += Math.abs(turn) * STEP_RADIUS * (walks ? Math.max(0, 1 - walked / dt / pace) : rt.stepping);
            asset.actions.walk.time = walkClipTime(rt.state.odometer + rt.turned);
            if (asset.moves) asset.moves.stroll.time = strollClipTime(rt.state.odometer + rt.turned);
            applyWeights();
            place();
            asset.mixer.update(dt);
            settle();
            applyLook(dt, rt.snap);
            rt.snap = false;
            placeHot();
            placeShadow();
            sync();
        };

        const armNudge = () => {
            window.clearTimeout(nudgeTimer);
            nudgeTimer = 0;
            const state = rt.state;
            if (state.phase !== "rest" || state.still || state.frozen || !state.onScreen) return;
            nudgeTimer = window.setTimeout(() => {
                nudgeTimer = 0;
                const store = useRoomStore.getState();
                // Only while the visitor is about: an idle room is left to go to sleep
                if (cancelled || isPaused(store) || performance.now() - lastInput > ACTIVE_WITHIN_MS) return;
                send({ type: "nudge", roll: random(), now: seconds() });
            }, NUDGE_MIN_MS + Math.random() * NUDGE_SPAN_MS);
        };

        /** Still, nothing ticks: his mutters come by a timer, at the routine's own pace */
        const armMutter = () => {
            window.clearTimeout(mutterTimer);
            mutterTimer = 0;
            const state = rt.state;
            if (!state.still || state.frozen || state.phase === "absent") return;
            const gap = Math.min(CASHIER_CONFIG.mutterMaxGap, CASHIER_CONFIG.mutterGap + CASHIER_CONFIG.mutterSpan * random() + CASHIER_CONFIG.mutterSlow * state.mutterCount);
            mutterTimer = window.setTimeout(() => {
                mutterTimer = 0;
                if (cancelled) return;
                const store = useRoomStore.getState();
                if (!isPaused(store)) send({ type: "mutter", roll: random(), seen: seen(store), now: seconds() });
                if (mutterTimer === 0) armMutter();
            }, gap * 1000);
        };

        const send = (event: CashierEvent) => {
            const wasPhase = rt.state.phase;
            const step = stepCashier(rt.state, event);
            rt.state = step.state;
            const store = useRoomStore.getState();
            for (const effect of step.effects) {
                if (effect === "say" || effect === "mutter") {
                    const saying = cashierSaying(rt.state);
                    if (!saying) continue;
                    // The counter line is announced; a mutter shows in the bubble and is read to nobody
                    store.cashierSpeak(saying.text, saying.announce);
                    window.clearTimeout(quietTimer);
                    // Still, nothing ticks: the bubble's time is a timer's
                    if (rt.state.still) quietTimer = window.setTimeout(() => send({ type: "quiet" }), (effect === "say" ? CASHIER_CONFIG.bubble : CASHIER_CONFIG.mutterBubble) * 1000);
                } else if (effect === "hush") {
                    window.clearTimeout(quietTimer);
                    store.hushCashier();
                } else if (effect === "snap") {
                    rt.snap = true;
                    // Put at once at the start of a portrait screen's outing: off its picture by design, but a
                    // wider portrait screen than X allows for sees it, and there he fades in rather than pops up
                    const away = rt.state.away;
                    if (away?.tight && rt.fade >= 1) {
                        const at = wanderPoint(away);
                        if (cameraSees(camera, at.x, at.z)) rt.fade = 0;
                    }
                } else rt.poseDirty = true;
            }
            const busy = cashierBusy(rt.state);
            if (store.cashier.busy !== busy) store.setCashierBusy(busy);
            const tap = cashierTappable(rt.state);
            if (tap !== tapNow) {
                tapNow = tap;
                setTappable(tap);
            }
            if (event.type === "tick") {
                if (rt.state.phase !== wasPhase && rt.state.phase === "rest") armNudge();
                return;
            }
            if (rt.state.phase === "rest") armNudge();
            else {
                window.clearTimeout(nudgeTimer);
                nudgeTimer = 0;
            }
            if (event.type !== "mutter" && event.type !== "quiet" && event.type !== "input") armMutter();
            sync();
            if (rt.alive || rt.poseDirty) invalidate();
        };
        let tapNow = true;

        /** ?debug=room: what he is asking of the room's clock, and the light on him */
        const report = () => {
            const store = useRoomStore.getState();
            return {
                seen: seen(store),
                alive: rt.alive,
                pace: paceFps(),
                holdMs: Number.isFinite(awakeHoldMs()) ? awakeHoldMs() : "never",
                midMove: midMove(),
                awakeLeft: Number.isFinite(awakeLeft(store)) ? Math.round(awakeLeft(store) * 10) / 10 : "never",
                idleMs: Math.round(idleMs(performance.now())),
                lightDial: uniforms.uCashierLight.value,
                light: Array.from(light, (value) => Math.round(value * 1000) / 1000),
                drift: [Math.round(rt.drift.x * 1000) / 1000, Math.round(rt.drift.z * 1000) / 1000],
                seat: Math.round(rt.seat * 1000) / 1000,
                moves: asset.moves !== null,
            };
        };

        live.current = { asset, uniforms, send, advance, pose, showClip, refade, relight, sync, report };

        // Compile and upload while he is still hidden (compile only walks what is visible), then show him
        holder.visible = true;
        asset.root.visible = true;
        const compiled = compileScene(gl, scene, camera, () => cancelled);
        holder.visible = false;
        gl.initTexture(asset.texture);

        /** His second file: once he is in the room, only for a visitor he will move for, and never while the room sleeps (it is asked for on waking) */
        let movesOwed = false;
        const fetchMoves = () => {
            if (cancelled || rt.state.still || rt.state.wanderReady) return;
            movesOwed = isPaused(useRoomStore.getState());
            if (movesOwed) return;
            void loadCashierMoves().then((ready) => {
                if (!cancelled) send({ type: "moves", ready });
            });
        };

        let unsubscribe = () => {};
        let unwait = () => {};
        /** He appears: the routine starts (or carries on), his first pose, the fade in */
        const appear = () => {
            const store = useRoomStore.getState();
            // No fade for a visitor who asked for less motion
            if (store.reducedMotion) rt.fade = 1;
            // His moves live with his files: a new canvas finds them already in
            send({ type: "moves", ready: asset.moves !== null });
            // The routine: a first appearance, or (a remount) carrying on from where he stood
            send({ type: "mode", still: isStill(store) });
            // (a canvas torn down in the instant before he first appeared left him frozen: the room is awake, so is he)
            send(isPaused(store) ? { type: "freeze" } : { type: "wake", now: seconds() });
            if (rt.state.phase === "absent") {
                send({ type: "spawn", ...viewOf(store), now: seconds() });
                rt.yaw = yawTarget();
            } else {
                send({ type: "station", ...viewOf(store), now: seconds() });
                if (!isPaused(store)) send({ type: "wake", now: seconds() });
            }
            // His first frame: a held pose, or mid-flow already, placed before he is seen
            if (cashierBusy(rt.state)) {
                rt.poseDirty = false;
                applyWeights();
                place();
                asset.mixer.update(0);
                settle();
                applyLook(0, false);
                placeHot();
                placeShadow();
            } else pose();
            holder.visible = true;
            setShown(true);
            store.setCashierStatus("ready");
            sync();
            invalidate();
            movesTimer = window.setTimeout(fetchMoves, MOVES_AFTER_MS);

            unsubscribe = useRoomStore.subscribe((state, before) => {
                const now = seconds();
                if (isStill(state) !== isStill(before)) {
                    send({ type: "mode", still: isStill(state) });
                    if (!isStill(state)) fetchMoves();
                }
                if (isPaused(state) !== isPaused(before)) {
                    send(isPaused(state) ? { type: "freeze" } : { type: "wake", now });
                    if (!isPaused(state) && movesOwed) fetchMoves();
                }
                const view = viewOf(state);
                const was = viewOf(before);
                if (view.station !== was.station || view.onScreen !== was.onScreen || view.tight !== was.tight) send({ type: "station", ...view, now });
                if (state.cashier.tapKey !== before.cashier.tapKey) send({ type: "tap", now });
            });
        };
        void compiled.then(() => {
            if (cancelled) return;
            if (!isPaused(useRoomStore.getState())) {
                appear();
                return;
            }
            // His files came in after the room fell asleep (a slow connection) or while it is paused:
            // he appears when it wakes, so nothing of his is drawn meanwhile (the idle rule)
            unwait = useRoomStore.subscribe((state) => {
                if (isPaused(state) || cancelled) return;
                unwait();
                unwait = () => {};
                appear();
            });
        });

        const options = { passive: true, capture: true } as const;
        const inputs = ["pointerdown", "pointermove", "keydown", "wheel", "touchstart"] as const;
        inputs.forEach((type) => window.addEventListener(type, onInput, options));

        return () => {
            cancelled = true;
            unsubscribe();
            unwait();
            inputs.forEach((type) => window.removeEventListener(type, onInput, options));
            window.clearTimeout(quietTimer);
            window.clearTimeout(nudgeTimer);
            window.clearTimeout(mutterTimer);
            window.clearTimeout(movesTimer);
            // He holds where he is until the next canvas (if there is one) wakes him. Not yet in the room, there is nothing to hold
            if (rt.state.phase !== "absent") rt.state = stepCashier(rt.state, { type: "freeze" }).state;
            if (useRoomStore.getState().cashier.bubble) useRoomStore.getState().hushCashier();
            useRoomStore.getState().setCashierBusy(false);
            // He asks nothing more of the room's clock
            rt.alive = false;
            setPace("cashier", 0);
            setAwakeHold("cashier", 0);
            setMidMove("cashier", false);
            live.current = null;
            writeCashierHead(0, 0, 0, false);
            holder.remove(asset.root);
            holder.visible = false;
            setShown(false);
            setTappable(true);
            // The dying renderer lets go of his buffers, bone texture and texture; the CPU data stays
            textureCache.release("cashier:base");
            material.dispose();
            releaseCashierGpu(asset);
        };
    }, [filesIn, zonesIn, gl, scene, camera, invalidate, blob]);

    /**
     * An error in his frame code must not reach R3F's loop: thrown before the render, it would leave
     * the room drawing nothing and asking for a frame every refresh (the idle rule broken with the
     * picture). He leaves the room instead, with one warning, as when his files can't be had
     */
    const leave = (error: unknown) => {
        live.current = null;
        runtime.alive = false;
        if (group.current) group.current.visible = false;
        setPace("cashier", 0);
        setAwakeHold("cashier", 0);
        setMidMove("cashier", false);
        writeCashierHead(0, 0, 0, false);
        if (!warned) {
            warned = true;
            console.warn("[room] no cashier this visit:", error instanceof Error ? error.message : error);
        }
        const store = useRoomStore.getState();
        if (store.cashier.bubble) store.hushCashier();
        store.setCashierBusy(false);
        store.setCashierStatus("failed");
        setShown(false);
    };

    /** One frame of him: the routine, the fade, the light, a close camera, where the bubble points */
    const frameStep = (mount: NonNullable<typeof live.current>, holder: Group, three: { camera: Camera; size: { width: number; height: number }; invalidate: () => void }, delta: number): void => {
        const rt = runtime;
        if (rt.alive && !rt.hold) {
            // His own clock: the time since his last step. After a pause (nothing was drawn, or the
            // room slept) the gap is not a frame's: the step is one frame's
            const now = performance.now();
            const gap = (now - rt.lastStep) / 1000;
            rt.lastStep = now;
            mount.advance(gap > GAP_S || gap <= 0 ? GAP_STEP_S : Math.min(gap, LONGEST_STEP_S));
        }
        // He fades in once, when he first appears (a dither in his material; the shadow with it)
        if (rt.fade < 1) {
            rt.fade = Math.min(1, rt.fade + Math.min(delta, 1 / 30) / FADE_IN);
            mount.refade();
            if (rt.fade < 1) three.invalidate();
        }
        if (rt.poseDirty) {
            if (rt.alive) rt.poseDirty = false;
            else mount.pose();
        }
        // The room's light on him follows the lights (a compare; six colours written only when something changed)
        mount.relight();

        // A camera close by dithers him out (NEAR_GONE: the rack's shot and the flights past his room
        // post); up on his step, the first build's clearance (the accessory wall's shot stands beside his room post)
        const root = mount.asset.root;
        const reach = Math.hypot(three.camera.position.x - root.position.x, three.camera.position.z - root.position.z);
        const onFloor = rt.state.away !== null || cashierStepHeight(root.position.z) <= 0.01;
        const close = rt.hold || rt.nearOff ? 1 : onFloor ? MathUtils.smoothstep(reach, NEAR_GONE, NEAR_FULL) : reach < CASHIER.cameraClearance ? 0 : 1;
        if (close !== rt.close) {
            rt.close = close;
            mount.refade();
        }
        const near = close <= 0.01;
        if (holder.visible === near) holder.visible = !near;

        // Where the bubble points: just over his hair
        mount.asset.joints.head_end.getWorldPosition(_point);
        _point.y += HEAD_CLEARANCE;
        const view = three.camera as PerspectiveCamera;
        const ahead = _front.copy(_point).sub(view.position).dot(view.getWorldDirection(_side)) > 0;
        _point.project(view);
        const x = (_point.x * 0.5 + 0.5) * three.size.width;
        const y = (-_point.y * 0.5 + 0.5) * three.size.height;
        // …and how big his head is on screen (the point down to the base of his skull), for a bubble that has to sit beside it
        mount.asset.joints.Head.getWorldPosition(_head).project(view);
        const chin = (-_head.y * 0.5 + 0.5) * three.size.height;
        writeCashierHead(x, y, Math.max(0, chin - y), ahead && !near && x >= 0 && x <= three.size.width && y >= 0 && y <= three.size.height);
    };

    // ── Per frame: the routine while he is alive, and always (cheaply) where his head is ──
    useFrame((three, delta) => {
        const mount = live.current;
        const holder = group.current;
        if (!mount || !holder || !shown) return;
        try {
            frameStep(mount, holder, three, delta);
        } catch (error) {
            leave(error);
        }
    });

    // ── ?debug=room: window.__roomCashier (and __cashier), for QA and the frame strips ──
    useEffect(() => {
        if (!debug || !shown) return;
        // ?cashierLight=0…1: the light dial from the address bar, for before and after pictures
        const asked = new URLSearchParams(window.location.search).get("cashierLight");
        if (asked !== null && asked !== "" && Number.isFinite(Number(asked))) {
            runtime.lightDial = MathUtils.clamp(Number(asked), 0, 1);
            live.current?.relight();
            invalidate();
        }
        const frame = () =>
            new Promise<void>((resolve) => {
                invalidate();
                requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
            });
        const round = (value: number) => Math.round(value * 1000) / 1000;
        const read = () => {
            const mount = live.current;
            const rt = runtime;
            if (!mount) return null;
            const { joints, root, actions, moves } = mount.asset;
            const at = (name: keyof typeof joints) => joints[name].getWorldPosition(new Vector3()).toArray().map(round);
            const head = joints.Head.getWorldPosition(new Vector3());
            const front = joints.headfront.getWorldPosition(new Vector3()).sub(head).normalize();
            const total = CLIPS.reduce((sum, clip) => sum + rt.weights[clip], 0) || 1;
            const finite = (value: number | null) => (value !== null && Number.isFinite(value) ? round(value) : null);
            const away = rt.state.away;
            return {
                ...rt.state,
                lastLineAt: finite(rt.state.lastLineAt),
                lineQuietAt: finite(rt.state.lineQuietAt),
                stationAt: finite(rt.state.stationAt),
                dur: finite(rt.state.dur),
                away: away ? { outing: away.outing, tight: away.tight, stop: away.stops[away.stop] ?? "home", mode: away.mode, s: round(away.s), t: round(away.t), dur: finite(away.dur), act: away.script[away.act]?.clip ?? null, waiting: away.waiting, fast: away.fast } : null,
                saying: cashierSaying(rt.state)?.text ?? null,
                busy: cashierBusy(rt.state),
                moving: cashierMoving(rt.state),
                held: rt.hold,
                shown: group.current?.visible ?? false,
                position: root.position.toArray().map(round),
                yawDeg: round(root.rotation.y / DEG),
                feetDeg: round(rt.yaw / DEG),
                stepping: round(rt.stepping),
                fade: round(mount.uniforms.uCashierFade.value),
                playing: rt.playing,
                weights: Object.fromEntries(CLIPS.filter((clip) => rt.weights[clip] > 0).map((clip) => [clip, round(rt.weights[clip] / total)])),
                // What the mixer is really blending: the fifteen actions' own weights (they must sum to one)
                mixed: round(CLIPS.reduce((sum, clip) => sum + ((isMove(clip) ? moves?.[clip] : actions[clip])?.getEffectiveWeight() ?? 0), 0)),
                times: Object.fromEntries(CLIPS.map((clip) => [clip, round((isMove(clip) ? moves?.[clip] : actions[clip])?.time ?? -1)])),
                lookWeight: round(rt.lookWeight),
                headYawDeg: round(Math.atan2(front.x, front.z) / DEG),
                headPitchDeg: round(Math.asin(MathUtils.clamp(front.y, -1, 1)) / DEG),
                head: head.toArray().map(round),
                hips: at("Hips"),
                ankles: { left: at("LeftFoot"), right: at("RightFoot") },
                toes: { left: at("LeftToeBase"), right: at("RightToeBase") },
                hands: { left: at("LeftHand"), right: at("RightHand") },
                hot: hot.current?.position.toArray().map(round) ?? null,
                texture: mount.asset.size,
                ...mount.report(),
            };
        };
        const trigger = (name: string, arg?: number) => {
            const mount = live.current;
            if (!mount) return null;
            const now = seconds();
            const store = useRoomStore.getState();
            if (name === "tap") store.tapCashier();
            else if (name === "nudge") mount.send({ type: "nudge", roll: arg ?? Math.random(), now });
            else if (name === "freeze") mount.send({ type: "freeze" });
            else if (name === "wake") mount.send({ type: "wake", now });
            else if (name === "forget") {
                // He has greeted nobody and said nothing yet
                runtime.state = { ...runtime.state, greetedRoom: false, greetedStand: false, lastLineAt: -Infinity, autoLines: 0 };
            } else if (name === "replay") {
                // The whole arrival again: back to his room post as if his files had just come in
                if (store.cashier.bubble) store.hushCashier();
                runtime.state = { ...CASHIER_INITIAL, still: runtime.state.still, frozen: runtime.state.frozen, wanderReady: runtime.state.wanderReady, playKey: runtime.state.playKey + 1, odometer: 0 };
                mount.send({ type: "spawn", ...viewOf(store), now });
                mount.pose();
                invalidate();
            } else return `unknown: ${name}`;
            return read();
        };
        const outing = (id?: OutingId) => {
            const mount = live.current;
            if (!mount) return null;
            mount.send({ type: "outing", id, roll: Math.random(), now: seconds() });
            return read();
        };
        const hook: CashierDebug = {
            state: read,
            clips: { ...Object.fromEntries(FIRST.map((clip) => [clip, CASHIER_MANIFEST.clips[clip].duration])), ...Object.fromEntries(Object.entries(CASHIER_MOVES.clips).map(([clip, { duration }]) => [clip, duration])) },
            trigger,
            play: trigger,
            hold: (on) => {
                runtime.hold = on;
                // Held for a look, the room is kept awake
                setAwakeHold("cashier-held", on ? Number.POSITIVE_INFINITY : 0);
                live.current?.sync();
                invalidate();
            },
            seek: async (time, all = false) => {
                const mount = live.current;
                if (!mount) return null;
                runtime.hold = true;
                setAwakeHold("cashier-held", Number.POSITIVE_INFINITY);
                mount.sync();
                const steps = Math.max(0, Math.round(time * 60));
                for (let i = 0; i < steps && (all || cashierBusy(runtime.state)); i++) mount.advance(1 / 60);
                await frame();
                return read();
            },
            pose: async (clip, t) => {
                const mount = live.current;
                if (!mount) return null;
                runtime.hold = true;
                setAwakeHold("cashier-held", Number.POSITIVE_INFINITY);
                mount.sync();
                mount.showClip(clip, t);
                await frame();
                return read();
            },
            cut: (height) => {
                const mount = live.current;
                if (mount) mount.uniforms.uCashierCut.value = height;
                invalidate();
            },
            outing,
            goto: (stop) => (stop in WANDER_STOPS ? outing(stop as OutingId) : `unknown stop: ${stop}`),
            sit: () => outing("couch"),
            stand: () => {
                live.current?.send({ type: "hurry" });
                return read();
            },
            mutter: (index) => {
                live.current?.send({ type: "mutter", roll: Math.random(), force: true, index, now: seconds() });
                return read();
            },
            light: (dial) => {
                runtime.lightDial = dial === undefined ? null : MathUtils.clamp(dial, 0, 1);
                live.current?.relight();
                invalidate();
                return live.current?.report() ?? null;
            },
            lightAt: (x, z) => {
                runtime.lightAt = x === undefined || z === undefined ? null : [x, z];
                live.current?.relight();
                invalidate();
                return live.current?.report() ?? null;
            },
            awake: (ms) => {
                runtime.awake = ms === undefined ? null : ms;
                live.current?.sync();
                return live.current?.report() ?? null;
            },
            seed: (seed) => {
                runtime.seed = seed === undefined ? null : Math.abs(Math.floor(seed)) % 4294967296;
            },
            near: (on = true) => {
                runtime.nearOff = !on;
                invalidate();
            },
        };
        const target = window as unknown as { __roomCashier?: CashierDebug; __cashier?: CashierDebug };
        target.__roomCashier = hook;
        target.__cashier = hook;
        return () => {
            setAwakeHold("cashier-held", 0);
            if (target.__roomCashier === hook) delete target.__roomCashier;
            if (target.__cashier === hook) delete target.__cashier;
        };
    }, [debug, shown, invalidate]);

    return (
        <>
            <group ref={group} visible={false}>
                {/* Placed, turned and stretched under his feet each frame he moves (placeShadow) */}
                {blob && <mesh ref={shadow} geometry={blob.geometry} material={blob.material} raycast={noRaycast} visible={false} />}
            </group>
            {/* The hit box follows him: his head and chest only, so at the stand it never reaches below the counter top */}
            <group ref={hot}>
                {shown && (
                    <Hotspot
                        id="cashier"
                        label={CASHIER_LABEL}
                        position={[0, HOT_CENTRE, 0.03]}
                        size={[0.5, 0.67, 0.4]}
                        // On his chest, clear of the bubble over his head
                        labelOffset={[0, -0.12, 0.22]}
                        onSelect={() => useRoomStore.getState().tapCashier()}
                        disabled={!reachable}
                        quiet={quiet}
                    />
                )}
            </group>
        </>
    );
}
