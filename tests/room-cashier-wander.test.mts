import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { CLIP_CHEST, CLIP_FEET, CLIP_FEET_END, CLIP_STANCE, MOVE_CLIPS, clipAnkles, rootFromStance, stanceFromRoot, turned, type Point } from '../src/lib/room/cashier/feet.ts';
import { CASHIER_MANIFEST } from '../src/lib/room/cashier/manifest.generated.ts';
import { CASHIER_MOVES } from '../src/lib/room/cashier/moves.generated.ts';
import {
    headHome,
    homeNode,
    legSeconds,
    lineLength,
    outingFits,
    OUTINGS,
    outingsFor,
    pathLength,
    scriptFor,
    SEAT,
    seatedPelvis,
    seatLift,
    seatPoint,
    seatRoot,
    shortestPath,
    SIT_STANCE,
    startOuting,
    STEP_PASSING,
    stepPhaseDebt,
    stepPhaseStart,
    stepWander,
    stopYaw,
    strollClipTime,
    WANDER_CONFIG,
    WANDER_EDGES,
    WANDER_NODES,
    WANDER_STOPS,
    wanderAt,
    wanderClipTime,
    wanderHomeDistance,
    wanderHurry,
    wanderLegLeft,
    wanderMoving,
    wanderMutterPlace,
    wanderPlay,
    wanderPoint,
    wanderSeated,
    wanderYaw,
    wedgeSees,
    type NodeId,
    type OutingId,
    type StopId,
    type WanderState,
} from '../src/lib/room/cashier/wander.ts';
import { CASHIER, PHONE_MAP_POSE } from '../src/lib/room/stations.ts';

const DEG = Math.PI / 180;
const STEP = 1 / 30;

/**
 * The furniture's footprints, [x from, x to, z from, z to], metres: the second plan's section 1.2
 * (measured from the Blender scene's bounding boxes and the couch builder in scene/Shell)
 */
const FURNITURE: Record<string, readonly [number, number, number, number]> = {
    'counter slab': [-4.5, -2.35, 1.3, 1.95],
    'counter return': [-2.9, -2.35, 0.3, 1.3],
    rack: [-4.5, -3.63, -3.5, 0.32],
    'accessory wall': [-3.32, -1.78, -3.5, -3.18],
    stereo: [-1.2, 1.2, -3.5, -2.87],
    'reserved spot': [1.64, 2.46, -3.48, -2.56],
    tv: [2.75, 3.99, -3.4, -2.46],
    pallet: [2.68, 4.12, -0.07, 1.27],
    'coffee table': [-0.62, 0.62, -0.12, 0.52],
    couch: [-1.05, 1.05, 0.96, 1.85],
    'boxes by the crate': [3.7, 4.4, 1.5, 2.1],
    'wire shelving': [3.13, 4.37, 2.98, 3.48],
    'boxes by the shutter': [-2.5, -1.8, 2.85, 3.45],
};
const ROOM = [-4.5, 4.5, -3.5, 3.5] as const;
/** Storage by the shutter: nothing of his goes past this */
const NO_GO_Z = 2.3;

function clearance(point: Point, box: readonly [number, number, number, number]): number {
    return Math.hypot(Math.max(box[0] - point[0], 0, point[0] - box[1]), Math.max(box[2] - point[1], 0, point[1] - box[3]));
}

function nearest(point: Point): { distance: number; thing: string } {
    let best = { distance: Infinity, thing: '' };
    for (const [thing, box] of Object.entries(FURNITURE)) {
        const distance = clearance(point, box);
        if (distance < best.distance) best = { distance, thing };
    }
    return best;
}

function along(a: Point, b: Point, every = 0.01): Point[] {
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const count = Math.max(1, Math.ceil(length / every));
    return Array.from({ length: count + 1 }, (_, i) => [a[0] + ((b[0] - a[0]) * i) / count, a[1] + ((b[1] - a[1]) * i) / count] as Point);
}

/** How far a point is from the nearest edge of the map */
function offMap(point: Point): number {
    let best = Infinity;
    for (const [a, b] of WANDER_EDGES) {
        const from = WANDER_NODES[a];
        const to = WANDER_NODES[b];
        const dx = to[0] - from[0];
        const dz = to[1] - from[1];
        const t = Math.min(1, Math.max(0, ((point[0] - from[0]) * dx + (point[1] - from[1]) * dz) / (dx * dx + dz * dz)));
        best = Math.min(best, Math.hypot(point[0] - from[0] - dx * t, point[1] - from[1] - dz * t));
    }
    return best;
}

interface Trip {
    visited: StopId[];
    clips: string[];
    seconds: number;
    metres: number;
    states: WanderState[];
}

/** A whole outing, ticked to its end */
function run(outing: OutingId, tight: boolean, options: { roll?: number; awakeLeft?: number; limit?: number; homeYaw?: number | null } = {}): Trip {
    let state: WanderState | null = startOuting(outing, tight, options.homeYaw ?? null);
    const trip: Trip = { visited: [], clips: [], seconds: 0, metres: 0, states: [] };
    while (state && trip.seconds < (options.limit ?? 200)) {
        trip.states.push(state);
        const at = wanderAt(state);
        if (at && trip.visited[trip.visited.length - 1] !== at) trip.visited.push(at);
        const clip = wanderPlay(state).clip;
        if (trip.clips[trip.clips.length - 1] !== clip) trip.clips.push(clip);
        const step = stepWander(state, STEP, { awakeLeft: options.awakeLeft ?? Infinity, roll: options.roll ?? 0.3, yawError: 0 });
        trip.metres += step.walked;
        trip.seconds += STEP;
        state = step.next;
    }
    assert.equal(state, null, `${outing}: he is home within ${options.limit ?? 200} s`);
    return trip;
}

describe("the cashier's walk map", () => {
    test('the waypoints are the plan\'s, with the three the build moved, and the first build\'s three are untouched', () => {
        assert.deepEqual(WANDER_NODES.S, CASHIER.standPost);
        assert.deepEqual(WANDER_NODES.W, CASHIER.waypoint);
        assert.deepEqual(WANDER_NODES.R, CASHIER.roomPost);
        assert.deepEqual(WANDER_NODES.A, [-1.6, -1.05]);
        assert.deepEqual(WANDER_NODES.ST, [0.85, -2.25]);
        assert.deepEqual(WANDER_NODES.B, [1.75, -1.55]);
        assert.deepEqual(WANDER_NODES.TV, [2.3, -1.45]);
        assert.deepEqual(WANDER_NODES.C0, [2.35, -0.55]);
        assert.deepEqual(WANDER_NODES.D, [1.05, -0.5]);
        // E: 0.13 further out and 0.04 back from the plan's (1.02, 0.70), where a stride toward the couch put his toes in its arm's front corner (measured in the room)
        assert.deepEqual(WANDER_NODES.E, [1.15, 0.66]);
        // X: further left than the plan's (-2.0, -0.95), which an iPad held upright sees (code review, second build): outside
        // the portrait overview's picture for any portrait screen up to 0.82 wide for its height (scratch projection, fixer)
        assert.deepEqual(WANDER_NODES.X, [-2.8, -0.9]);
        // The crate stop: behind the crate itself as the overview sees it (its box spans x 3.01…3.87), not behind the pallet's
        // far corner where the plan's x 3.35 had him bending to the floor (look QA, second build); and further back than the
        // plan's -0.50 (the packed clip's fingertips reach 0.56 m, not 0.44: see the dig test below)
        assert.equal(WANDER_NODES.CR[0], 3.8);
        assert.ok(WANDER_NODES.CR[1] <= -0.62 && WANDER_NODES.CR[1] >= -0.75);
        // The couch stop is where sitting down's first frame has his feet, not the plan's (0.64, 0.74): within 12 cm of it
        assert.deepEqual(WANDER_NODES.CA, [SIT_STANCE.x, SIT_STANCE.z]);
        assert.ok(Math.hypot(WANDER_NODES.CA[0] - 0.64, WANDER_NODES.CA[1] - 0.74) < 0.12);
        assert.equal(WANDER_EDGES.length, 16);
    });

    test('every waypoint is inside the room, on the open floor, and short of the storage by the shutter', () => {
        for (const [id, point] of Object.entries(WANDER_NODES) as Array<[NodeId, Point]>) {
            assert.ok(point[0] > ROOM[0] + CASHIER.radius && point[0] < ROOM[1] - CASHIER.radius, `${id} x`);
            assert.ok(point[1] > ROOM[2] + CASHIER.radius && point[1] < NO_GO_Z, `${id} z`);
            const { distance, thing } = nearest(point);
            // CA is the one tight place (below)
            if (id !== 'CA') assert.ok(distance >= CASHIER.radius, `${id} is ${distance.toFixed(3)} m from the ${thing}`);
        }
    });

    test('every edge keeps his radius off every piece of furniture', () => {
        for (const [a, b] of WANDER_EDGES) {
            if ((a === 'E' && b === 'CA') || (a === 'CA' && b === 'E')) continue;
            for (const point of along(WANDER_NODES[a], WANDER_NODES[b])) {
                const { distance, thing } = nearest(point);
                assert.ok(distance >= CASHIER.radius, `${a}-${b} passes ${distance.toFixed(3)} m from the ${thing}`);
            }
        }
    });

    test('the one tight place: the 0.44 m gap between the coffee table and the couch, where he stands to sit', () => {
        // His stance point there is not the middle of the gap (the plan's 0.22 either side) but where
        // the sit-down clip needs his feet: 0.16 from the couch front, 0.28 from the table's top
        for (const point of along(WANDER_NODES.E, WANDER_NODES.CA)) {
            assert.ok(clearance(point, FURNITURE.couch) >= 0.16, 'the couch');
            assert.ok(clearance(point, FURNITURE['coffee table']) >= CASHIER.radius, 'the table');
        }
        // What matters there is his shoes. Standing, about to sit: both ankles inside the gap, with
        // room for a heel (0.07 behind the ankle, toward the couch) and for his toes (0.17 ahead,
        // toward the table, whose frame at floor level ends at z 0.46: the top overhangs them)
        const root = seatRoot('sitDown');
        for (const side of ['left', 'right'] as const) {
            const [dx, dz] = turned(CASHIER_MOVES.ankles.sitDown.start[side], root.yaw);
            const ankle = root.z + dz;
            assert.ok(ankle + 0.07 < FURNITURE.couch[2], `${side} heel clear of the couch front (ankle z ${ankle.toFixed(3)})`);
            assert.ok(ankle - 0.17 > 0.46, `${side} toes clear of the table's frame`);
            assert.ok(root.x + dx > FURNITURE['coffee table'][0] && root.x + dx < 0.88, `${side} foot between the couch's arms`);
        }
        // …and where getting up leaves them
        const up = seatRoot('standUp');
        for (const side of ['left', 'right'] as const) {
            const [, dz] = turned(CASHIER_MOVES.ankles.standUp.end[side], up.yaw);
            assert.ok(up.z + dz + 0.07 < FURNITURE.couch[2] && up.z + dz - 0.17 > 0.46, `${side} foot after getting up`);
        }
    });

    test('routes are the shortest paths on the map, and their lengths', () => {
        const routes: Array<[NodeId, NodeId, NodeId[], number]> = [
            ['R', 'ST', ['R', 'A', 'ST'], 4.05],
            ['R', 'TV', ['R', 'A', 'B', 'TV'], 5.27],
            // (the crate stop is 0.18 further back than the plan's and 0.45 further along x, the couch stop 0.11 from the plan's)
            ['R', 'CR', ['R', 'A', 'D', 'C0', 'CR'], 6.785],
            // (E stands further from the couch's arm than the plan's: 0.10 m more to walk; see lib wander WANDER_NODES)
            ['R', 'CA', ['R', 'A', 'D', 'E', 'CA'], 5.82],
            ['ST', 'TV', ['ST', 'B', 'TV'], 1.7],
            ['CR', 'CA', ['CR', 'C0', 'D', 'E', 'CA'], 4.545],
            ['X', 'ST', ['X', 'A', 'ST'], 3.937],
            ['ST', 'CA', ['ST', 'D', 'E', 'CA'], 3.55],
            ['S', 'R', ['S', 'W', 'R'], 1.53],
        ];
        for (const [from, to, path, length] of routes) {
            assert.deepEqual(shortestPath(from, to), path);
            assert.deepEqual(shortestPath(to, from), [...path].reverse());
            assert.ok(Math.abs(pathLength(path) - length) < 0.01, `${from}-${to}: ${pathLength(path).toFixed(3)} m`);
        }
        assert.deepEqual(shortestPath('A', 'A'), ['A']);
        // Nobody walks the gap along the table: the couch stop has one way in and out
        assert.deepEqual(WANDER_EDGES.filter(([a, b]) => a === 'CA' || b === 'CA'), [['E', 'CA']]);
    });

    test('a portrait phone\'s wedge sees the stereo stop and the seat, and none of his home, the TV, the crate or where he is placed', () => {
        for (const id of ['ST', 'D', 'E', 'CA'] as const) assert.ok(wedgeSees(...WANDER_NODES[id]), id);
        assert.ok(wedgeSees(SEAT.x, SEAT.z));
        // (B, at 1.75 m out, has a hand's swing at the picture's edge: no portrait outing goes there)
        for (const id of ['S', 'W', 'R', 'TV', 'CR', 'X', 'C0'] as const) assert.ok(!wedgeSees(...WANDER_NODES[id]), id);
        // The wedge is the portrait overview camera's: it stands at PHONE_MAP_POSE and nothing behind it shows
        assert.ok(!wedgeSees(0, PHONE_MAP_POSE.position[2] + 0.1));
        assert.ok(wedgeSees(0, 0));
    });
});

describe("the cashier's stops", () => {
    test('each stop stands at its waypoint and faces what the plan says', () => {
        assert.equal(WANDER_STOPS.stereo.node, 'ST');
        assert.equal(WANDER_STOPS.tv.node, 'TV');
        assert.equal(WANDER_STOPS.crate.node, 'CR');
        assert.equal(WANDER_STOPS.couch.node, 'CA');
        assert.ok(Math.abs(WANDER_STOPS.stereo.facing - -10 * DEG) < 1e-9);
        assert.ok(Math.abs(WANDER_STOPS.tv.facing - 150 * DEG) < 1e-9);
        assert.equal(WANDER_STOPS.crate.facing, 0);
        // His chest faces there in the stop's own clip: the stance is turned back by the clip's chest
        for (const stop of ['stereo', 'tv', 'crate'] as const) {
            const { facing, clip } = WANDER_STOPS[stop];
            assert.ok(Math.abs(stopYaw(stop) + CLIP_CHEST[clip] - facing) < 1e-9, stop);
        }
        // The couch: his back to it, within a degree of square
        assert.equal(stopYaw('couch'), SIT_STANCE.yaw);
        assert.ok(Math.abs(Math.atan2(Math.sin(SIT_STANCE.yaw - Math.PI), Math.cos(SIT_STANCE.yaw - Math.PI))) < 2 * DEG);
        // At the TV he faces the screen (it is at (3.37, -2.93), turned 30°)
        const toScreen = Math.atan2(3.0 - WANDER_NODES.TV[0], -2.7 - WANDER_NODES.TV[1]);
        assert.ok(Math.abs(toScreen - WANDER_STOPS.tv.facing) < 12 * DEG);
    });

    test('behind the crate his hands stay short of the pallet wherever they are under its top', () => {
        // The dig's root for the stop's stance, and the furthest ahead of it that anything of his
        // arms is lower than the pallet's top (0.55): the packer's table of the lowest point beyond
        // each reach
        const root = rootFromStance({ x: WANDER_NODES.CR[0], z: WANDER_NODES.CR[1], yaw: stopYaw('crate') }, CLIP_FEET.dig);
        const under = CASHIER_MOVES.dig.lowestBeyond.filter(([, lowest]) => lowest !== null && lowest < 0.55).map(([reach]) => reach);
        const reach = Math.max(...under) + 0.02;
        assert.ok(reach >= 0.5 && reach <= CASHIER_MOVES.dig.fingersAhead + 0.02);
        const tip = root.z + Math.cos(root.yaw) * reach;
        assert.ok(tip < FURNITURE.pallet[2] - 0.01, `his fingers reach z ${tip.toFixed(3)} under the pallet's top; its edge is at ${FURNITURE.pallet[2]}`);
        // …and his fingertips at their furthest stop short of the crate itself (z 0.15)
        assert.ok(root.z + CASHIER_MOVES.dig.fingersAhead < 0.15);
        // His head never dips under the crate's rim there (he stays readable over it)
        assert.ok(CASHIER_MOVES.dig.headTopMin > 0.8);
    });

    test('what he does at each stop, by the dice', () => {
        const clips = (stop: StopId, roll: number) => scriptFor(stop, roll).map((act) => act.clip);
        assert.deepEqual(clips('stereo', 0.2), ['groove']);
        assert.equal(scriptFor('stereo', 0.2)[0].dur, 2 * CASHIER_MOVES.clips.groove.duration);
        assert.equal(scriptFor('stereo', 0.8)[0].dur, 3 * CASHIER_MOVES.clips.groove.duration);
        assert.deepEqual(clips('tv', 0.2), ['look', 'scratch']);
        assert.deepEqual(clips('tv', 0.8), ['look', 'shrug']);
        assert.equal(scriptFor('tv', 0.2)[0].dur, 4);
        assert.deepEqual(clips('crate', 0.5), ['dig', 'look']);
        assert.equal(scriptFor('crate', 0.5)[1].dur, 2);
        assert.deepEqual(clips('couch', 0.8), ['sitDown', 'sitIdle', 'standUp']);
        assert.deepEqual(clips('couch', 0.2), ['sitDown', 'sitIdle', 'sitStretch', 'sitIdle', 'standUp']);
        // The stretch holds his hands on his head for 3 s at the clip's hold point
        const stretch = scriptFor('couch', 0.2)[2];
        assert.deepEqual(stretch.hold, [CASHIER_MOVES.sitStretchHold, 3]);
        assert.equal(stretch.dur, CASHIER_MOVES.clips.sitStretch.duration + 3);
        // Every clip named exists, and every one-shot is given its whole length
        for (const stop of ['stereo', 'tv', 'crate', 'couch'] as const) {
            for (const roll of [0.1, 0.9]) {
                for (const act of scriptFor(stop, roll)) {
                    if (act.clip === 'look') continue;
                    const clip = CASHIER_MOVES.clips[act.clip as keyof typeof CASHIER_MOVES.clips];
                    assert.ok(clip, act.clip);
                    if (!clip.loop && !act.hold) assert.equal(act.dur, clip.duration, act.clip);
                }
            }
        }
    });
});

describe("the cashier's outings", () => {
    test('the outings: six from the room post on a wide screen, three from outside the picture on a portrait phone', () => {
        assert.deepEqual(outingsFor(false), ['stereo', 'tv', 'crate', 'couch', 'stereo+tv', 'crate+couch']);
        assert.deepEqual(outingsFor(true), ['stereo', 'couch', 'stereo+couch']);
        assert.equal(homeNode(false), 'R');
        assert.equal(homeNode(true), 'X');
        // A portrait phone never goes where its picture does not reach
        for (const stops of Object.values(OUTINGS.tight)) for (const stop of stops ?? []) assert.ok(wedgeSees(...WANDER_NODES[WANDER_STOPS[stop].node]), stop);
        assert.throws(() => startOuting('tv', true));
    });

    test('every outing visits its stops in order and ends at home, never leaving the map, for either roll of the dice', () => {
        for (const tight of [false, true]) {
            for (const outing of outingsFor(tight)) {
                for (const roll of [0.2, 0.8]) {
                    const trip = run(outing, tight, { roll });
                    const stops = (tight ? OUTINGS.tight : OUTINGS.wide)[outing] ?? [];
                    assert.deepEqual(trip.visited, [...stops], `${outing} (${tight ? 'portrait' : 'wide'})`);
                    const home = WANDER_NODES[homeNode(tight)];
                    const last = wanderPoint(trip.states[trip.states.length - 1]);
                    assert.ok(Math.hypot(last.x - home[0], last.z - home[1]) < 0.03, `${outing}: ends at home`);
                    let worst = 0;
                    for (const state of trip.states) {
                        const { x, z } = wanderPoint(state);
                        worst = Math.max(worst, offMap([x, z]));
                    }
                    assert.ok(worst < 1e-6, `${outing}: ${worst.toFixed(4)} m off the map`);
                    assert.ok(trip.seconds < 90, `${outing}: ${trip.seconds.toFixed(1)} s`);
                }
            }
        }
    });

    test('an outing takes about as long as the plan reckoned', () => {
        const seconds = (outing: OutingId, tight: boolean, roll: number) => run(outing, tight, { roll }).seconds;
        // (the plan: stereo 22, tv 30, crate 31, couch 38 to 44, stereo+tv 38, crate+couch 57; portrait stereo 21, couch 44, stereo+couch 50)
        const near = (value: number, plan: number, slack: number, what: string) => assert.ok(Math.abs(value - plan) <= slack, `${what}: ${value.toFixed(1)} s against the plan's ${plan}`);
        near(seconds('stereo', false, 0.2), 22, 4, 'stereo');
        near(seconds('tv', false, 0.2), 30, 4, 'tv');
        near(seconds('crate', false, 0.2), 31, 5, 'crate');
        near(seconds('couch', false, 0.8), 38, 5, 'couch');
        near(seconds('couch', false, 0.2), 44, 8, 'couch with the stretch');
        near(seconds('stereo+tv', false, 0.2), 38, 6, 'stereo+tv');
        near(seconds('crate+couch', false, 0.8), 57, 7, 'crate+couch');
        near(seconds('stereo', true, 0.2), 21, 4, 'portrait stereo');
        near(seconds('stereo+couch', true, 0.8), 50, 8, 'portrait stereo+couch');
    });

    test('his clips through an outing: the stroll between stops, the calm stand to turn, the stop\'s own', () => {
        assert.deepEqual(run('stereo', false).clips, ['stroll', 'look', 'groove', 'stroll']);
        assert.deepEqual(run('tv', false, { roll: 0.2 }).clips, ['stroll', 'look', 'scratch', 'stroll']);
        assert.deepEqual(run('tv', false, { roll: 0.8 }).clips, ['stroll', 'look', 'shrug', 'stroll']);
        assert.deepEqual(run('crate', false).clips, ['stroll', 'look', 'dig', 'look', 'stroll']);
        assert.deepEqual(run('couch', false, { roll: 0.8 }).clips, ['stroll', 'look', 'sitDown', 'sitIdle', 'standUp', 'stroll']);
        assert.deepEqual(run('couch', false, { roll: 0.2 }).clips, ['stroll', 'look', 'sitDown', 'sitIdle', 'sitStretch', 'sitIdle', 'standUp', 'stroll']);
    });

    test('he strolls at the clip\'s own stride, eased in and out, and slows while his body turns', () => {
        assert.ok(Math.abs(WANDER_CONFIG.strollSpeed - (CASHIER_MOVES.stroll.strideMetres / CASHIER_MOVES.stroll.cycleSeconds) * 1.25) < 1e-12);
        assert.ok(WANDER_CONFIG.strollSpeed > 0.58 && WANDER_CONFIG.strollSpeed < 0.63);
        assert.ok(Math.abs(WANDER_CONFIG.walkSpeed - CASHIER_MANIFEST.walk.strideMetres / CASHIER_MANIFEST.walk.cycleSeconds) < 1e-12);
        let state = startOuting('stereo', false);
        let fastest = 0;
        let first = 0;
        for (let i = 0; i < 90; i++) {
            const step = stepWander(state, STEP, { awakeLeft: Infinity, roll: 0, yawError: 0 });
            if (i === 0) first = step.walked / STEP;
            fastest = Math.max(fastest, step.walked / STEP);
            assert.ok(step.next);
            state = step.next;
        }
        assert.ok(first < 0.25 * WANDER_CONFIG.strollSpeed, 'he starts slowly');
        assert.ok(Math.abs(fastest - WANDER_CONFIG.strollSpeed) < 1e-9, 'and reaches the stroll\'s speed, never more');
        const turning = stepWander(state, STEP, { awakeLeft: Infinity, roll: 0, yawError: 120 * DEG });
        assert.ok(turning.walked / STEP < 0.2 * WANDER_CONFIG.strollSpeed, 'he all but stops while he turns round');
        // He arrives at walking pace no more: the last steps slow down
        const trip = run('stereo', false);
        const arriving = trip.states.findIndex((s) => s.mode === 'turn');
        const before = trip.states[arriving - 2];
        const after = trip.states[arriving - 1];
        assert.ok((after.s - before.s) / STEP < 0.5 * WANDER_CONFIG.strollSpeed);
    });

    test('the stroll\'s clip time is the distance\'s: a planted foot goes back exactly as fast as he goes forward', () => {
        const { strideMetres, cycleSeconds } = CASHIER_MOVES.stroll;
        const duration = CASHIER_MOVES.clips.stroll.duration;
        // The clip holds three cycles
        assert.ok(Math.abs(duration - 3 * cycleSeconds) < 0.001);
        assert.equal(strollClipTime(0), 0);
        // One stride of distance is one cycle of the clip, at any speed
        assert.ok(Math.abs(strollClipTime(strideMetres) - cycleSeconds) < 0.001);
        assert.ok(Math.abs(strollClipTime(2.5 * strideMetres) - 2.5 * cycleSeconds) < 0.001);
        // …and it wraps after three
        assert.ok(Math.abs(strollClipTime(3.25 * strideMetres) - 0.25 * cycleSeconds) < 0.001);
        // Clip cycles × stride = distance, over a long walk in small uneven steps
        let odometer = 0;
        let cycles = 0;
        let last = 0;
        for (let i = 0; i < 2000; i++) {
            odometer += 0.002 + 0.004 * ((i * 7919) % 13) / 13;
            const now = strollClipTime(odometer);
            cycles += (now >= last ? now - last : now + duration - last) / cycleSeconds;
            last = now;
        }
        assert.ok(Math.abs(cycles * strideMetres - odometer) < 1e-6);
    });

    test('he turns on the spot at a stop, for as long as the turn takes, and waits for his body', () => {
        const trip = run('tv', false);
        const turn = trip.states.filter((s) => s.mode === 'turn');
        assert.ok(turn.length > 0);
        const first = turn[0];
        // The way he walked in against the way he will stand, at 180° a second
        const expected = Math.abs(Math.atan2(Math.sin(stopYaw('tv') - first.turnFrom), Math.cos(stopYaw('tv') - first.turnFrom))) / WANDER_CONFIG.turnRate;
        assert.ok(Math.abs(first.dur - Math.max(0.2, expected)) < 1e-9);
        assert.equal(wanderYaw(first), stopYaw('tv'));
        // A body still turning holds him in the turn, 2.5 s at most
        let state: WanderState = { ...first, t: first.dur };
        let held = 0;
        while (state.mode === 'turn' && held < 10) {
            const step = stepWander(state, STEP, { awakeLeft: Infinity, roll: 0, yawError: 40 * DEG });
            assert.ok(step.next);
            state = step.next;
            held += STEP;
        }
        assert.ok(Math.abs(held - WANDER_CONFIG.turnWait) < 0.1, `held ${held.toFixed(2)} s`);
    });

    test('coming home he turns into his stance over the last steps, and a portrait phone\'s outing just walks out', () => {
        const homeYaw = 64 * DEG;
        const trip = run('stereo', false, { homeYaw });
        const last = trip.states[trip.states.length - 1];
        assert.ok(Math.abs(wanderYaw(last) - homeYaw) < 2 * DEG);
        const far = trip.states.filter((s) => s.stop >= s.stops.length).find((s) => lineLength(s.leg) - s.s > 1);
        assert.ok(far);
        assert.equal(wanderYaw(far), wanderPoint(far).heading);
        const out = run('stereo', true, { homeYaw });
        const end = out.states[out.states.length - 1];
        assert.equal(end.homeYaw, null);
        assert.equal(wanderYaw(end), wanderPoint(end).heading);
    });

    test('he never starts a leg that does not fit in the awake window: he stays in a pose the room can sleep on', () => {
        // Nothing fits: no outing is offered
        for (const outing of outingsFor(false)) {
            assert.ok(!outingFits(outing, false, 3), outing);
            assert.ok(outingFits(outing, false, Infinity), outing);
        }
        // The first leg's own time, the settling at its end and a second to spare
        const toStereo = legSeconds(pathLength(shortestPath('R', 'ST'))) + 1 + WANDER_CONFIG.fitMargin;
        assert.ok(outingFits('stereo', false, toStereo + 0.01));
        assert.ok(!outingFits('stereo', false, toStereo - 0.01));
        // Sitting down is part of getting to the couch
        const toCouch = legSeconds(pathLength(shortestPath('R', 'CA'))) + 1 + CASHIER_MOVES.clips.sitDown.duration + WANDER_CONFIG.fade.seated + WANDER_CONFIG.fitMargin;
        assert.ok(outingFits('couch', false, toCouch + 0.01));
        assert.ok(!outingFits('couch', false, toCouch - 0.01));

        // Standing at a stop with too little left: the calm stand, for as long as it takes
        let state: WanderState | null = startOuting('stereo', false);
        let seconds = 0;
        while (state && seconds < 60) {
            // The window runs out while he grooves
            state = stepWander(state, STEP, { awakeLeft: state.mode === 'walk' && state.stop === 0 ? Infinity : 2, roll: 0, yawError: 0 }).next;
            seconds += STEP;
        }
        assert.ok(state, 'he is still out');
        assert.equal(state.mode, 'act');
        assert.ok(state.waiting);
        assert.equal(wanderPlay(state).clip, 'look');
        assert.ok(!wanderMoving({ ...state, t: 5 }), 'and not moving: the room may sleep on him');
        assert.equal(wanderAt(state), 'stereo');
        // The visitor touches something: the window is back, and he leaves for home
        const left = stepWander(state, STEP, { awakeLeft: 120, roll: 0, yawError: 0 }).next;
        assert.ok(left);
        assert.equal(left.mode, 'walk');
        assert.ok(left.stop >= left.stops.length);

        // Seated with too little left: he stays seated, in the seated idle
        state = startOuting('couch', false);
        seconds = 0;
        while (state && seconds < 90) {
            state = stepWander(state, STEP, { awakeLeft: state.mode === 'walk' || state.mode === 'turn' ? Infinity : 4, roll: 0.8, yawError: 0 }).next;
            seconds += STEP;
        }
        assert.ok(state);
        assert.equal(state.mode, 'seated');
        assert.ok(state.waiting);
        assert.equal(wanderPlay(state).clip, 'sitIdle');
        assert.ok(!wanderMoving(state));
        // The window is back: he gets up once the seated idle has him upright, and goes home
        let up = state;
        seconds = 0;
        while (up.mode === 'seated' && seconds < 12) {
            const next = stepWander(up, STEP, { awakeLeft: 120, roll: 0.8, yawError: 0 }).next;
            assert.ok(next);
            up = next;
            seconds += STEP;
        }
        assert.equal(up.mode, 'standUp');
    });

    test('he gets up only from the upright part of the seated idle', () => {
        const trip = run('couch', false, { roll: 0.8 });
        const rising = trip.states.findIndex((s) => s.mode === 'standUp');
        const seated = trip.states[rising - 1];
        assert.equal(seated.mode, 'seated');
        const duration = CASHIER_MOVES.clips.sitIdle.duration;
        const at = wanderClipTime(seated);
        assert.ok(at <= 3.2 + STEP || at >= duration - 0.6 - STEP, `he rose from ${at.toFixed(2)} s into the seated idle`);
    });

    test('moving or idling: the calm stand and the seated idle are idle (after their crossfade), everything else is a move', () => {
        const trip = run('couch', false, { roll: 0.2 });
        const seen = new Map<string, Set<boolean>>();
        for (const state of trip.states) {
            const key = state.mode === 'walk' || state.mode === 'turn' ? state.mode : `${state.mode}:${wanderPlay(state).clip}`;
            if (!seen.has(key)) seen.set(key, new Set());
            seen.get(key)?.add(wanderMoving(state));
        }
        assert.deepEqual([...(seen.get('walk') ?? [])], [true]);
        assert.deepEqual([...(seen.get('turn') ?? [])], [true]);
        assert.deepEqual([...(seen.get('sitDown:sitDown') ?? [])], [true]);
        assert.deepEqual([...(seen.get('standUp:standUp') ?? [])], [true]);
        // The seated idle: a move while it fades in, idle after
        assert.deepEqual([...(seen.get('seated:sitIdle') ?? [])].sort(), [false, true]);
        // The stretch: idle only while his hands are held on his head
        assert.deepEqual([...(seen.get('seated:sitStretch') ?? [])].sort(), [false, true]);
        const stretch = trip.states.filter((s) => s.mode === 'seated' && wanderPlay(s).clip === 'sitStretch');
        for (const state of stretch) assert.equal(wanderMoving(state), !(state.t >= CASHIER_MOVES.sitStretchHold && state.t < CASHIER_MOVES.sitStretchHold + 3) || state.t < WANDER_CONFIG.fade.stretch + 0.1);
        // The groove and the dig are moves throughout
        for (const state of run('stereo', false).states) if (state.mode === 'act') assert.ok(wanderMoving(state));
        for (const state of run('crate', false).states) if (state.mode === 'act' && wanderPlay(state).clip === 'dig') assert.ok(wanderMoving(state));
    });

    test('where a mutter may be said from: walking (not hurrying), at a stop, seated; never turning, sitting down or getting up', () => {
        const places = new Map<string, Set<string | null>>();
        for (const state of run('crate+couch', false, { roll: 0.2 }).states) {
            if (!places.has(state.mode)) places.set(state.mode, new Set());
            places.get(state.mode)?.add(wanderMutterPlace(state));
        }
        assert.deepEqual([...(places.get('walk') ?? [])], ['walking']);
        assert.deepEqual([...(places.get('turn') ?? [])], [null]);
        assert.deepEqual([...(places.get('act') ?? [])], ['crate']);
        assert.deepEqual([...(places.get('sitDown') ?? [])], [null]);
        assert.deepEqual([...(places.get('seated') ?? [])], ['couch']);
        assert.deepEqual([...(places.get('standUp') ?? [])], [null]);
        const walking = startOuting('stereo', false);
        assert.equal(wanderMutterPlace({ ...walking, fast: true }), null);
    });

    test('how far from home: his first leg out and his last leg back, and nowhere else', () => {
        const trip = run('stereo', false);
        for (const state of trip.states) {
            const distance = wanderHomeDistance(state);
            if (state.mode !== 'walk') assert.equal(distance, Infinity);
            else if (state.stop === 0) assert.ok(Math.abs(distance - state.s) < 1e-9);
            else assert.ok(Math.abs(distance - (lineLength(state.leg) - state.s)) < 1e-9);
        }
        // Between two stops he is far from home whatever the metres
        const between = run('stereo+tv', false).states.find((s) => s.mode === 'walk' && s.stop === 1);
        assert.ok(between);
        assert.equal(wanderHomeDistance(between), Infinity);
        // A portrait phone's home is behind the counter: always a cut
        for (const state of run('stereo', true).states) assert.equal(wanderHomeDistance(state), Infinity);
    });

    test('heading home early: back the way he came, briskly, from where he is', () => {
        let state = startOuting('tv', false);
        // 2.0 m out: past the aisle waypoint (1.32 m), on the second edge
        while (state.s < 2.0) {
            const next = stepWander(state, STEP, { awakeLeft: Infinity, roll: 0, yawError: 0 }).next;
            assert.ok(next);
            state = next;
        }
        const here = wanderPoint(state);
        const home = headHome(state, 64 * DEG);
        assert.ok(home.fast);
        assert.equal(home.mode, 'walk');
        assert.ok(home.stop >= home.stops.length);
        assert.equal(wanderPlay(home).clip, 'walk');
        const start = wanderPoint(home);
        assert.ok(Math.hypot(start.x - here.x, start.z - here.z) < 1e-9, 'he turns round where he is');
        assert.deepEqual(home.leg[home.leg.length - 1], WANDER_NODES.R);
        assert.ok(Math.abs(lineLength(home.leg) - state.s) < 1e-6, 'the way back is the way he came');
        // …and he is home in about the distance at the walk's speed
        let seconds = 0;
        let back: WanderState | null = home;
        while (back && seconds < 10) {
            back = stepWander(back, STEP, { awakeLeft: 0, roll: 0, yawError: 0 }).next;
            seconds += STEP;
        }
        assert.equal(back, null);
        assert.ok(seconds < state.s / WANDER_CONFIG.walkSpeed + 1);
        // On his last leg already: he only speeds up
        const trip = run('stereo', false);
        const returning = trip.states.find((s) => s.stop >= s.stops.length && s.s > 1);
        assert.ok(returning);
        const hurried = headHome(returning, null);
        assert.ok(hurried.fast);
        assert.equal(hurried.s, returning.s);
        assert.deepEqual(hurried.leg, returning.leg);
    });

    test('?debug=room: "stand" gets him up from the couch, or away from a stop, at once', () => {
        const trip = run('couch', false, { roll: 0.8 });
        const seated = trip.states.find((s) => s.mode === 'seated' && s.t > 1);
        assert.ok(seated);
        assert.equal(wanderHurry(seated).mode, 'standUp');
        const grooving = run('stereo', false).states.find((s) => s.mode === 'act' && s.t > 1);
        assert.ok(grooving);
        const next = stepWander(wanderHurry(grooving), STEP, { awakeLeft: Infinity, roll: 0, yawError: 0 }).next;
        assert.ok(next);
        assert.equal(next.mode, 'walk');
        // Walking, turning, sitting down and getting up are left alone
        const walking = startOuting('stereo', false);
        assert.equal(wanderHurry(walking), walking);
    });
});

describe("the cashier on the couch", () => {
    test('the seat: the right-hand cushion\'s front edge, facing the stereo wall, lifted 0.24', () => {
        assert.deepEqual({ ...SEAT }, { x: 0.55, z: 1.0, lift: 0.24, yaw: Math.PI, sitDownShort: 0.05 });
        // On the right-hand cushion (0.58 wide at x 0.6), between the couch's arms, at the cushions' front edge
        assert.ok(SEAT.x > 0.6 - 0.29 && SEAT.x < 0.6 + 0.29);
        assert.equal(SEAT.z, 1.0);
    });

    test('seated his hips joint is on the seat point, within 2 cm, through the seated idle and the stretch', () => {
        for (const clip of ['sitIdle', 'sitStretch'] as const) {
            for (const at of ['start', 'end'] as const) {
                const [x, z] = seatedPelvis(clip, at);
                assert.ok(Math.hypot(x - SEAT.x, z - SEAT.z) < 0.02, `${clip} ${at}: (${x.toFixed(3)}, ${z.toFixed(3)})`);
            }
        }
        // Sitting down lands a little short of it, and getting up starts on it
        const [dx, dz] = seatedPelvis('sitDown', 'end');
        assert.ok(Math.abs(dx - SEAT.x) < 1e-9 && Math.abs(dz - (SEAT.z - SEAT.sitDownShort)) < 1e-9);
        const [ux, uz] = seatedPelvis('standUp', 'start');
        assert.ok(Math.hypot(ux - SEAT.x, uz - SEAT.z) < 1e-9);
        assert.deepEqual(seatPoint('sitIdle'), [SEAT.x, SEAT.z]);
    });

    test('his hips do not jump across a sitting crossfade: 5 cm from sitting down (the scoot back), under 2 cm everywhere else', () => {
        const jump = (from: 'sitDown' | 'sitIdle' | 'sitStretch', to: 'sitIdle' | 'sitStretch' | 'standUp') => {
            const a = seatedPelvis(from, 'end');
            const b = seatedPelvis(to, 'start');
            const height = Math.abs(CASHIER_MOVES.pelvis[from].end[1] - CASHIER_MOVES.pelvis[to].start[1]);
            return Math.hypot(a[0] - b[0], a[1] - b[1], height);
        };
        // (the plan asked for under 2 cm at every fade; it also designed sitting down to land 5 cm short so the fade scoots him back: that one is tested as what it is)
        assert.ok(Math.abs(jump('sitDown', 'sitIdle') - SEAT.sitDownShort) < 0.002);
        assert.ok(jump('sitIdle', 'sitStretch') < 0.02);
        assert.ok(jump('sitStretch', 'sitIdle') < 0.02);
        assert.ok(jump('sitIdle', 'standUp') < 0.02);
    });

    test('the lift follows his hips down: none standing, all of it seated', () => {
        assert.equal(seatLift(CASHIER_MOVES.hips.standing), 0);
        assert.equal(seatLift(0.72), 0);
        assert.ok(Math.abs(seatLift(CASHIER_MOVES.hips.seated) - 0.24) < 1e-12);
        assert.ok(Math.abs(seatLift(0.4) - 0.24) < 1e-12);
        const half = seatLift((CASHIER_MOVES.hips.standing + CASHIER_MOVES.hips.seated) / 2);
        assert.ok(Math.abs(half - 0.12) < 1e-9);
        // Seated, his hips joint is 0.685 over the floor: 0.125 over the cushion's top (0.56), his seat a couple of centimetres into it
        assert.ok(Math.abs(CASHIER_MOVES.hips.seated + SEAT.lift - 0.685) < 0.001);
        for (const clip of ['sitDown', 'sitIdle', 'sitStretch', 'standUp'] as const) {
            const sink = 0.56 - (CASHIER_MOVES.seat[clip].under + SEAT.lift);
            assert.ok(sink >= 0 && sink <= 0.045, `${clip}: his seat is ${(sink * 100).toFixed(1)} cm into the cushion`);
        }
    });

    test('where he stands to sit is where sitting down\'s first frame has his feet', () => {
        const root = rootFromStance(SIT_STANCE, CLIP_FEET.sitDown);
        const seat = seatRoot('sitDown');
        assert.ok(Math.hypot(root.x - seat.x, root.z - seat.z) < 1e-9);
        assert.ok(Math.abs(root.yaw - seat.yaw) < 1e-9);
        const back = stanceFromRoot(seat, CLIP_FEET.sitDown);
        assert.ok(Math.hypot(back.x - SIT_STANCE.x, back.z - SIT_STANCE.z) < 1e-9);
        // The calm stand's shoes and sitting down's first frame's, in that stance: a few centimetres a foot
        const a = clipAnkles('look');
        const b = clipAnkles('sitDown');
        for (const side of ['left', 'right'] as const) assert.ok(Math.hypot(a[side][0] - b[side][0], a[side][1] - b[side][1]) < 0.06, side);
    });

    test('seated is seated: sitting down, the seated clips and getting up hang him on the seat', () => {
        const trip = run('couch', false, { roll: 0.2 });
        for (const state of trip.states) {
            const clip = wanderPlay(state).clip;
            assert.equal(wanderSeated(state), ['sitDown', 'sitIdle', 'sitStretch', 'standUp'].includes(clip), `${state.mode} ${clip}`);
        }
        // The seated idle's clip time runs round its loop; the stretch's stops for the hold
        const stretch = trip.states.filter((s) => wanderPlay(s).clip === 'sitStretch');
        const held = stretch.filter((s) => s.t >= 1 && s.t < 4);
        for (const state of held) assert.equal(wanderClipTime(state), CASHIER_MOVES.sitStretchHold);
        const last = stretch[stretch.length - 1];
        assert.ok(Math.abs(wanderClipTime(last) - CASHIER_MOVES.clips.sitStretch.duration) < 2 * STEP);
    });
});

describe("the cashier's feet tables for the new moves", () => {
    test('every clip has a stance, a table and a chest turn', () => {
        for (const clip of [...Object.keys(CASHIER_MANIFEST.clips), ...MOVE_CLIPS] as Array<keyof typeof CLIP_FEET>) {
            assert.ok(Number.isFinite(CLIP_STANCE[clip]), clip);
            assert.ok(Number.isFinite(CLIP_FEET[clip].turn) && Number.isFinite(CLIP_FEET[clip].shift[0]) && Number.isFinite(CLIP_FEET[clip].shift[1]), clip);
            assert.ok(Math.abs(CLIP_CHEST[clip] - (CLIP_STANCE[clip] + CLIP_FEET[clip].turn)) < 1e-12, clip);
        }
        // The walks step: no table
        assert.deepEqual(CLIP_FEET.walk, { turn: 0, shift: [0, 0] });
        assert.deepEqual(CLIP_FEET.stroll, { turn: 0, shift: [0, 0] });
    });

    test('a crossfade between the calm stand and each standing move leaves his shoes within a few centimetres', () => {
        const home = clipAnkles('look');
        const middle = (ankles: { left: Point; right: Point }): Point => [(ankles.left[0] + ankles.right[0]) / 2, (ankles.left[1] + ankles.right[1]) / 2];
        for (const clip of ['groove', 'scratch', 'shrug', 'dig'] as const) {
            const ankles = clipAnkles(clip);
            // The middle of his stance and the line between his ankles are the calm stand's; what is left is how wide the clip stands
            const [mx, mz] = middle(ankles);
            const [hx, hz] = middle(home);
            assert.ok(Math.hypot(mx - hx, mz - hz) < 1e-9, `${clip}: the middle`);
            for (const side of ['left', 'right'] as const) assert.ok(Math.hypot(ankles[side][0] - home[side][0], ankles[side][1] - home[side][1]) < 0.06, `${clip} ${side}`);
        }
    });

    test('the two clips that end somewhere else than they began have a table for where they end', () => {
        assert.deepEqual(Object.keys(CLIP_FEET_END).sort(), ['scratch', 'standUp']);
        // The head scratch shuffles: its last frame's stance is under 15 cm and 15° from its first's
        const first = stanceFromRoot({ x: 0, z: 0, yaw: 0 }, CLIP_FEET.scratch);
        const last = stanceFromRoot({ x: 0, z: 0, yaw: 0 }, CLIP_FEET_END.scratch ?? CLIP_FEET.scratch);
        assert.ok(Math.hypot(first.x - last.x, first.z - last.z) < 0.15);
        assert.ok(Math.abs(first.yaw - last.yaw) < 15 * DEG);
        assert.ok(Math.hypot(first.x - last.x, first.z - last.z) > 0.02, 'and it does move: without the hand-over his feet would slide back');
    });
});

describe("the cashier's steps begin and end with a foot under him", () => {
    const strides = { stroll: CASHIER_MOVES.stroll.strideMetres, walk: CASHIER_MANIFEST.walk.strideMetres };
    const phase = (clip: 'stroll' | 'walk', metres: number) => {
        const cycles = metres / strides[clip];
        return cycles - Math.floor(cycles);
    };
    const offPassing = (clip: 'stroll' | 'walk', metres: number) => Math.min(...STEP_PASSING[clip].map((target) => Math.abs(phase(clip, metres) - target - Math.round(phase(clip, metres) - target))));

    test('the passing poses: two a cycle for each step clip, about half a cycle apart', () => {
        assert.deepEqual({ ...STEP_PASSING }, { stroll: [0.38, 0.936], walk: [0.032, 0.484] });
        for (const clip of ['stroll', 'walk'] as const) {
            const [a, b] = STEP_PASSING[clip];
            assert.ok(b - a > 0.4 && b - a < 0.6, clip);
        }
    });

    test('the debt is the signed shortest way to a passing pose, never more than a third of a stride, and paying it lands on one', () => {
        for (const clip of ['stroll', 'walk'] as const) {
            for (let metres = 0; metres < 9; metres += 0.037) {
                const debt = stepPhaseDebt(clip, metres);
                assert.ok(Math.abs(debt) <= strides[clip] * 0.3, `${clip} at ${metres.toFixed(2)}: ${debt.toFixed(3)}`);
                assert.ok(offPassing(clip, metres + debt) < 1e-9);
            }
            // On a passing pose there is nothing to pay
            for (const target of STEP_PASSING[clip]) assert.ok(Math.abs(stepPhaseDebt(clip, (5 + target) * strides[clip])) < 1e-9);
        }
    });

    test('a leg starts on a passing pose, the one that leaves least to make up by its end: never more than a quarter of a stride over any leg of the map', () => {
        const legs = [1.7, 3.14, 3.55, 4.05, 4.1, 5.27, 5.82, 6.34, 0.3, 1.2, 2.5];
        for (const clip of ['stroll', 'walk'] as const) {
            let worst = 0;
            for (const left of legs) {
                for (let metres = 0; metres < 4; metres += 0.11) {
                    const start = stepPhaseStart(clip, metres, left);
                    assert.ok(Math.abs(start) <= strides[clip] / 2 + 1e-9);
                    assert.ok(offPassing(clip, metres + start) < 1e-9, 'it starts on a passing pose');
                    worst = Math.max(worst, Math.abs(stepPhaseDebt(clip, metres + start + left)));
                }
            }
            assert.ok(worst <= strides[clip] * 0.25 + 1e-9, `${clip}: ${worst.toFixed(3)} m`);
        }
    });

    test('what is left of the leg he walks', () => {
        let state: WanderState | null = startOuting('stereo', false, 0);
        assert.ok(Math.abs(wanderLegLeft(state) - 4.05) < 0.01);
        for (let i = 0; i < 60 && state; i++) state = stepWander(state, STEP, { awakeLeft: Infinity, roll: 0.5, yawError: 0 }).next;
        assert.ok(state && state.mode === 'walk');
        assert.ok(Math.abs(wanderLegLeft(state) + state.s - 4.05) < 0.01);
        while (state && state.mode === 'walk') state = stepWander(state, STEP, { awakeLeft: Infinity, roll: 0.5, yawError: 0 }).next;
        assert.ok(state);
        assert.equal(wanderLegLeft(state), 0);
    });
});
