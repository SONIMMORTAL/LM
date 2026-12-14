import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
    CASHIER_ANNOUNCEMENT,
    CASHIER_CONFIG,
    CASHIER_INITIAL,
    CASHIER_LINE,
    CASHIER_PATH,
    CASHIER_PATH_LENGTH,
    CASHIER_RELEASES_TARGET,
    CLIP_STANCE,
    ROOM_FEET,
    CASHIER_TAP_AWAY,
    cashierAim,
    cashierBusy,
    cashierFade,
    cashierMoving,
    cashierOnScreen,
    cashierPathPoint,
    cashierPlay,
    cashierPosition,
    cashierSaying,
    cashierSpot,
    cashierStepClip,
    cashierTappable,
    cashierWalkYaw,
    cashierWalking,
    cashierWant,
    clipAnkles,
    stepCashier,
    walkClipTime,
    type CashierEffect,
    type CashierEvent,
    type CashierState,
} from '../src/lib/room/cashier.ts';
import { CASHIER_MUTTERS } from '../src/lib/room/cashier/mutters.ts';
import type { OutingId } from '../src/lib/room/cashier/wander.ts';
import { CASHIER_MANIFEST, type CashierClip } from '../src/lib/room/cashier/manifest.generated.ts';
import { CASHIER_MOVES } from '../src/lib/room/cashier/moves.generated.ts';
import { softImport } from '../src/lib/room/cashier/soft-import.ts';
import {
    ANCHORS,
    CAMERA_BOUNDARY,
    CASHIER,
    COUNTER,
    COUNTER_TOP_Y,
    DESKTOP_STATIONS,
    LIVE_ZONES,
    NEW_RELEASE_DISPLAY,
    PHONE_FIT_PADDING,
    PHONE_MAP_POSE,
    RACK_RAIL,
    REGISTER_SIZE,
    SHELF_COUNTER_FRAME,
    SHELF_COUNTER_POSE,
    cashierStepHeight,
    fovFor,
    zoneShot,
    type PhonePadding,
    type ShotRequest,
    type StationId,
    type Vec3,
} from '../src/lib/room/stations.ts';

const cfg = CASHIER_CONFIG;
const DEG = Math.PI / 180;
const STEP = 1 / 60;

interface Run {
    state: CashierState;
    effects: CashierEffect[];
    /** Seconds ticked until he came to rest (or the limit) */
    seconds: number;
}

function send(state: CashierState, event: CashierEvent, effects: CashierEffect[] = []): CashierState {
    const step = stepCashier(state, event);
    effects.push(...step.effects);
    return step.state;
}

/** Tick until he is no longer busy, or `limit` seconds */
function settle(state: CashierState, limit = 30, effects: CashierEffect[] = []): Run {
    let seconds = 0;
    let current = state;
    while (cashierBusy(current) && seconds < limit) {
        current = send(current, { type: 'tick', dt: STEP }, effects);
        seconds += STEP;
    }
    return { state: current, effects, seconds };
}

function ticks(state: CashierState, seconds: number, effects: CashierEffect[] = []): CashierState {
    let current = state;
    for (let t = 0; t < seconds - 1e-9; t += STEP) current = send(current, { type: 'tick', dt: STEP }, effects);
    return current;
}

const at = (station: StationId, onScreen: boolean, now = 0): CashierEvent => ({ type: 'station', station, onScreen, now });
const spawn = (station: StationId, onScreen: boolean, now = 0): CashierEvent => ({ type: 'spawn', station, onScreen, now });
const count = (effects: CashierEffect[], effect: CashierEffect) => effects.filter((e) => e === effect).length;

/** At rest at the stand, greeted, with the line said at `clock` 0 */
function restingAtStand(): CashierState {
    const run = settle(send(CASHIER_INITIAL, spawn('shelf', true)));
    assert.equal(run.state.phase, 'rest');
    assert.equal(run.state.post, 'stand');
    return run.state;
}

describe('the cashier: his line', () => {
    test("is the owner's, word for word, and is what the live region reads", () => {
        assert.equal(CASHIER_LINE, 'You buying something, or you just wasting my time?');
        assert.equal(CASHIER_ANNOUNCEMENT, 'The cashier: "You buying something, or you just wasting my time?"');
    });
});

describe('the cashier: flows', () => {
    test('the visitor arrives at New releases: walk, look the releases over, turn, the line, back to the releases (11.7 s)', () => {
        const effects: CashierEffect[] = [];
        let state = send(CASHIER_INITIAL, spawn('shelf', true), effects);
        assert.equal(state.phase, 'walk');
        assert.equal(state.s, 0, 'he appears at his room post and walks in');
        const seen: string[] = [state.phase];
        let seconds = 0;
        while (cashierBusy(state) && seconds < 30) {
            state = send(state, { type: 'tick', dt: STEP }, effects);
            seconds += STEP;
            if (seen[seen.length - 1] !== state.phase) seen.push(state.phase);
        }
        assert.deepEqual(seen, ['walk', 'browse', 'face', 'talk', 'settle', 'rest']);
        assert.ok(seconds > 11.2 && seconds < 11.9, `took ${seconds.toFixed(2)} s`);
        assert.equal(count(effects, 'say'), 1);
        assert.equal(count(effects, 'hush'), 1);
        assert.equal(state.post, 'stand');
        assert.ok(Math.abs(state.s - CASHIER_PATH_LENGTH) < 1e-9);
        assert.ok(state.greetedStand && !state.greetedRoom);
        assert.equal(state.autoLines, 1);
    });

    test('the bubble is up for 4.5 s of the line', () => {
        const effects: CashierEffect[] = [];
        let state = send(CASHIER_INITIAL, spawn('shelf', true), effects);
        let saidAt = -1;
        let hushedAt = -1;
        for (let t = 0; t < 15; t += STEP) {
            const before = effects.length;
            state = send(state, { type: 'tick', dt: STEP }, effects);
            for (const effect of effects.slice(before)) {
                if (effect === 'say') saidAt = t;
                if (effect === 'hush') hushedAt = t;
            }
        }
        assert.ok(saidAt > 0 && hushedAt > saidAt);
        assert.ok(Math.abs(hushedAt - saidAt - cfg.bubble) < 0.05, `${(hushedAt - saidAt).toFixed(2)} s`);
        assert.ok(cfg.bubble <= cfg.talk, 'the bubble is gone before the talking clip ends');
    });

    test('with the line on its cooldown he gestures instead (10.1 s): the hand held out, never the hand to his brow', () => {
        let state = restingAtStand();
        const gestures: string[] = [];
        for (let visit = 0; visit < 2; visit++) {
            state = settle(send(state, at('overview', true, state.clock + 1))).state;
            const effects: CashierEffect[] = [];
            state = send(state, at('shelf', true, state.clock + 1), effects);
            const seen: string[] = [state.phase];
            let seconds = 0;
            while (cashierBusy(state) && seconds < 30) {
                state = send(state, { type: 'tick', dt: STEP }, effects);
                seconds += STEP;
                if (seen[seen.length - 1] !== state.phase) seen.push(state.phase);
                if (state.phase === 'gesture') gestures[visit] = cashierPlay(state).clip;
            }
            assert.deepEqual(seen, ['walk', 'browse', 'face', 'gesture', 'settle', 'rest']);
            assert.ok(seconds > 9.6 && seconds < 10.3, `took ${seconds.toFixed(2)} s`);
            assert.equal(count(effects, 'say'), 0);
        }
        // "hip" takes his hand through his locks and over his face (look QA finding 15): the routine never asks for it
        assert.deepEqual(gestures, ['checkout', 'checkout']);
    });

    test('the visitor leaves mid-line: the bubble goes at once and he walks back from where he is, then stares', () => {
        let state = send(CASHIER_INITIAL, spawn('shelf', true));
        state = ticks(state, 6);
        assert.equal(state.phase, 'talk');
        assert.ok(state.bubble);
        const effects: CashierEffect[] = [];
        state = send(state, at('overview', true, state.clock), effects);
        assert.deepEqual(effects, ['hush']);
        assert.equal(state.phase, 'walk');
        assert.ok(!state.bubble);
        assert.ok(Math.abs(state.s - CASHIER_PATH_LENGTH) < 1e-9, 'no teleport');
        const run = settle(state);
        assert.equal(run.state.phase, 'rest');
        assert.equal(run.state.post, 'room');
        assert.equal(run.state.s, 0);
        assert.ok(run.seconds < 6.2, `took ${run.seconds.toFixed(2)} s`);
        assert.equal(run.state.stareAt, 'tv', 'the first stare is the TV');
    });

    test('back at his room post he stares at the TV and at the clothes in turn', () => {
        let state = restingAtStand();
        const stares: string[] = [];
        for (let i = 0; i < 4; i++) {
            state = settle(send(state, at('overview', true, state.clock + 1))).state;
            stares.push(state.stareAt);
            state = settle(send(state, at('shelf', true, state.clock + 1))).state;
        }
        assert.deepEqual(stares, ['tv', 'rack', 'tv', 'rack']);
    });

    test('a walk under way turns round where it is: no jump, and the feet keep stepping', () => {
        let state = send(CASHIER_INITIAL, spawn('shelf', true));
        state = ticks(state, 0.8);
        const mid = state.s;
        assert.ok(mid > 0.3 && mid < CASHIER_PATH_LENGTH - 0.3);
        state = send(state, at('crate', false, state.clock));
        assert.equal(state.phase, 'walk');
        assert.equal(state.s, mid);
        assert.equal(state.post, 'room');
        let previous = state;
        for (let t = 0; t < 5 && state.phase === 'walk'; t += STEP) {
            state = send(state, { type: 'tick', dt: STEP });
            assert.ok(Math.abs(state.s - previous.s) < cfg.walkSpeed * STEP + 1e-9, 'never faster than his walk');
            assert.ok(state.s <= previous.s + 1e-9, 'heading back');
            assert.ok(state.odometer >= previous.odometer, 'the odometer only goes up');
            previous = state;
        }
        assert.equal(state.s, 0);
        // And back again before he gets there
        state = send(CASHIER_INITIAL, spawn('shelf', true));
        state = ticks(state, 0.8);
        state = send(state, at('crate', false, state.clock));
        state = ticks(state, 0.3);
        state = send(state, at('shelf', true, state.clock));
        assert.equal(state.post, 'stand');
        const run = settle(state);
        assert.equal(run.state.post, 'stand');
        assert.ok(run.state.greetedStand, 'he greets only once he has arrived with the visitor still there');
    });

    test('the room opens with him in the picture: a glance at the stand, the line, then the stare (10.5 s), once a visit', () => {
        const effects: CashierEffect[] = [];
        let state = send(CASHIER_INITIAL, spawn('overview', true), effects);
        const seen: string[] = [state.phase];
        let seconds = 0;
        while (cashierBusy(state) && seconds < 30) {
            state = send(state, { type: 'tick', dt: STEP }, effects);
            seconds += STEP;
            if (seen[seen.length - 1] !== state.phase) seen.push(state.phase);
        }
        assert.deepEqual(seen, ['browse', 'face', 'talk', 'stare', 'rest']);
        assert.ok(seconds > 10.3 && seconds < 10.7, `took ${seconds.toFixed(2)} s`);
        assert.equal(count(effects, 'say'), 1);
        assert.ok(state.greetedRoom);
        // Leaving for the crate and coming back does not set him off again, even past the cooldown
        state = send(state, at('crate', false, state.clock + 200));
        const again: CashierEffect[] = [];
        state = send(state, at('overview', true, state.clock + 1), again);
        assert.equal(state.phase, 'rest');
        assert.deepEqual(again, []);
    });

    test('off the picture at spawn (a deep link to the crate) he just stands at his room post', () => {
        const effects: CashierEffect[] = [];
        const state = send(CASHIER_INITIAL, spawn('crate', false), effects);
        assert.equal(state.phase, 'rest');
        assert.ok(!cashierBusy(state));
        assert.deepEqual(effects, []);
        // …and greets when the visitor first comes to the overview
        const later = send(state, at('overview', true, 30));
        assert.equal(later.phase, 'browse');
        assert.ok(later.line);
    });

    test('a tap: he turns, says the line and goes back to what he was at (7.6 s)', () => {
        let state = restingAtStand();
        const effects: CashierEffect[] = [];
        state = send(state, { type: 'tap', now: state.clock + 3 }, effects);
        assert.equal(state.phase, 'face');
        const run = settle(state, 30, effects);
        assert.ok(run.seconds > 7.4 && run.seconds < 7.8, `took ${run.seconds.toFixed(2)} s`);
        assert.equal(count(effects, 'say'), 1, 'a tap gets the line whatever the cooldown');
        assert.equal(run.state.autoLines, 1, 'and does not count as one he said by himself');
        assert.equal(run.state.phase, 'rest');
    });

    test('a tap while he walks plays when he arrives; a tap while the bubble is up is ignored', () => {
        let state = restingAtStand();
        state = settle(send(state, at('overview', true, state.clock + 1))).state;
        state = send(state, at('shelf', true, state.clock + 1));
        state = ticks(state, 0.5);
        const walking = send(state, { type: 'tap', now: state.clock });
        assert.equal(walking.phase, 'walk');
        assert.ok(walking.pendingTap);
        const effects: CashierEffect[] = [];
        let arrived = walking;
        while (arrived.phase === 'walk') arrived = send(arrived, { type: 'tick', dt: STEP }, effects);
        assert.equal(arrived.phase, 'browse');
        assert.ok(arrived.line && !arrived.lineAuto && !arrived.pendingTap);
        arrived = ticks(arrived, 2, effects);
        assert.equal(arrived.phase, 'talk');
        assert.equal(count(effects, 'say'), 1);
        const during = send(arrived, { type: 'tap', now: arrived.clock }, effects);
        assert.equal(during, arrived, 'unchanged');
        assert.equal(count(effects, 'say'), 1);
    });

    test('by himself he never says it within the cooldown, and three times a visit at most', () => {
        assert.equal(cfg.cooldown, 120);
        assert.equal(cfg.maxAutoLines, 3);
        let state = restingAtStand();
        let said = 1;
        for (let visit = 0; visit < 6; visit++) {
            state = settle(send(state, at('overview', true, state.clock + 1))).state;
            const effects: CashierEffect[] = [];
            // Half the visits come back too soon
            const gap = visit % 2 === 0 ? 20 : cfg.cooldown + 5;
            state = settle(send(state, at('shelf', true, state.clock + gap), effects), 30, effects).state;
            const lines = count(effects, 'say');
            if (visit % 2 === 0) assert.equal(lines, 0, `visit ${visit}: too soon`);
            said += lines;
        }
        assert.equal(said, 3);
        assert.equal(state.autoLines, 3);
    });

    test('an occasional nudge: one gesture at the stand, one look round at the room post, 4.5 s at most, and only at rest in the picture', () => {
        const stand = restingAtStand();
        for (const [roll, clip] of [
            [0.1, 'checkout'],
            [0.9, 'checkout'],
        ] as const) {
            const effects: CashierEffect[] = [];
            const started = send(stand, { type: 'nudge', roll, now: stand.clock + 40 }, effects);
            assert.equal(started.phase, 'gesture');
            assert.equal(cashierPlay(started).clip, clip);
            const run = settle(started, 30, effects);
            assert.ok(run.seconds <= 4.5 + 1e-6, `took ${run.seconds.toFixed(2)} s`);
            assert.deepEqual(effects, [], 'no line');
        }
        const room = settle(send(stand, at('overview', true, stand.clock + 1))).state;
        const glance = send(room, { type: 'nudge', roll: 0.5, now: room.clock + 40 });
        assert.equal(glance.phase, 'stare');
        assert.equal(cashierPlay(glance).clip, 'idle');
        assert.ok(settle(glance).seconds <= 4.5 + 1e-6);
        // Not while he is busy, off the picture, frozen or still
        const busy = send(stand, { type: 'tap', now: stand.clock + 1 });
        assert.equal(send(busy, { type: 'nudge', roll: 0.2 }), busy);
        const away = send(room, at('crate', false, room.clock + 1));
        assert.equal(send(away, { type: 'nudge', roll: 0.2 }).phase, 'rest');
        const frozen = send(stand, { type: 'freeze' });
        assert.equal(send(frozen, { type: 'nudge', roll: 0.2 }).phase, 'rest');
    });

    test("off the picture he changes post without a greeting (a phone's close-up of the stand, a zone elsewhere)", () => {
        const effects: CashierEffect[] = [];
        let state = send(CASHIER_INITIAL, spawn('shelf', false), effects);
        // Nobody sees the walk: he is simply at the stand, one held pose drawn
        const run = settle(state, 30, effects);
        assert.equal(run.state.post, 'stand');
        assert.equal(run.state.s, CASHIER_PATH_LENGTH);
        assert.equal(run.seconds, 0);
        assert.deepEqual(effects, ['pose']);
        assert.ok(!run.state.greetedStand);
        // Stepping back out to the counter shot, he is owed his greeting
        state = send(run.state, at('shelf', true, run.state.clock + 2), effects);
        assert.equal(state.phase, 'browse');
        assert.equal(count(settle(state, 30, effects).effects, 'say'), 1);
    });

    test('stepping in to the close-up mid-greeting: the bubble goes and he eases back to rest in under half a second', () => {
        let state = send(CASHIER_INITIAL, spawn('shelf', true));
        state = ticks(state, 6);
        assert.ok(state.bubble);
        const effects: CashierEffect[] = [];
        state = send(state, at('shelf', false, state.clock), effects);
        assert.deepEqual(effects, ['hush']);
        assert.equal(state.phase, 'settle');
        assert.ok(settle(state).seconds <= cfg.settleShort + STEP);
    });
});

describe('the cashier: he never keeps the room awake', () => {
    test('every phase has an end: from anywhere in any flow, left alone, he is at rest within 12 s', () => {
        // A seeded walk through random events, then silence
        let seed = 7;
        const random = () => {
            seed = (seed * 1664525 + 1013904223) % 4294967296;
            return seed / 4294967296;
        };
        const stations: StationId[] = ['overview', 'shelf', 'crate', 'rack', 'accessories', 'table'];
        for (let trial = 0; trial < 200; trial++) {
            let state = send(CASHIER_INITIAL, spawn(stations[Math.floor(random() * stations.length)], random() < 0.5));
            for (let i = 0; i < 12; i++) {
                state = ticks(state, random() * 3);
                const roll = random();
                const now = state.clock + random() * 60;
                if (roll < 0.45) {
                    const station = stations[Math.floor(random() * stations.length)];
                    state = send(state, at(station, (station === 'shelf' || station === 'overview') && random() < 0.8, now));
                } else if (roll < 0.7) state = send(state, { type: 'tap', now });
                else if (roll < 0.8) state = send(state, { type: 'nudge', roll: random(), now });
                else if (roll < 0.9) state = send(send(state, { type: 'freeze' }), { type: 'wake', now });
                else state = send(state, { type: 'quiet' });
                assert.ok(state.s >= 0 && state.s <= CASHIER_PATH_LENGTH + 1e-9);
            }
            const run = settle(state, 30);
            assert.equal(run.state.phase, 'rest', `trial ${trial}`);
            assert.ok(run.seconds <= 12, `trial ${trial}: ${run.seconds.toFixed(2)} s`);
            // (the second build: a mutter may be up at rest, it is no part of a flow; the counter line's bubble is what must be down)
            assert.ok(!run.state.bubble || run.state.spoken !== null, `trial ${trial}: the counter line's bubble is down at rest`);
            assert.ok(Math.abs(run.state.s - (run.state.want === 'stand' ? CASHIER_PATH_LENGTH : 0)) < 1e-9, `trial ${trial}: at the post the station wants`);
        }
    });

    test('freeze (the room asleep or not drawing): not busy in the same step, the bubble down; ticks do nothing; wake carries on', () => {
        let state = send(CASHIER_INITIAL, spawn('shelf', true));
        state = ticks(state, 6);
        assert.ok(cashierBusy(state) && state.bubble);
        const effects: CashierEffect[] = [];
        const frozen = send(state, { type: 'freeze' }, effects);
        assert.ok(!cashierBusy(frozen));
        assert.deepEqual(effects, ['hush']);
        assert.equal(send(frozen, { type: 'tick', dt: 1 }), frozen);
        const awake = send(frozen, { type: 'wake', now: frozen.clock + 30 });
        assert.equal(awake.phase, 'settle', 'what he was in the middle of is let go');
        assert.ok(settle(awake).seconds <= cfg.settleShort + STEP);
        // Frozen mid-walk, he finishes the walk on waking
        let walking = send(CASHIER_INITIAL, spawn('shelf', true));
        walking = ticks(walking, 0.7);
        const held = send(walking, { type: 'freeze' });
        assert.equal(held.s, walking.s);
        const resumed = send(held, { type: 'wake', now: held.clock + 5 });
        assert.equal(resumed.phase, 'walk');
        assert.equal(settle(resumed).state.post, 'stand');
        // At rest, freezing and waking change nothing and start nothing
        const rest = restingAtStand();
        const cycled = send(send(rest, { type: 'freeze' }), { type: 'wake', now: rest.clock + 60 });
        assert.equal(cycled.phase, 'rest');
        assert.ok(!cashierBusy(cycled));
    });

    test('frozen, a station change and a tap wait for the wake', () => {
        const rest = restingAtStand();
        let state = send(rest, { type: 'freeze' });
        state = send(state, at('overview', true, state.clock + 1));
        assert.equal(state.phase, 'rest');
        assert.equal(state.want, 'room');
        state = send(state, { type: 'tap', now: state.clock + 1 });
        assert.ok(state.pendingTap && !cashierBusy(state));
        state = send(state, { type: 'wake', now: state.clock + 1 });
        assert.equal(state.phase, 'walk');
        const effects: CashierEffect[] = [];
        const run = settle(state, 30, effects);
        assert.equal(run.state.post, 'room');
        assert.equal(count(effects, 'say'), 1, 'the tap plays when he gets there');
    });

    test('still (reduced motion, the Low tier): never a walk, a clip or a busy step; the post follows the station; the bubble on a tap', () => {
        const still = send(CASHIER_INITIAL, { type: 'mode', still: true });
        const effects: CashierEffect[] = [];
        let state = send(still, spawn('shelf', true), effects);
        assert.equal(state.phase, 'rest');
        assert.equal(state.post, 'stand');
        assert.ok(Math.abs(state.s - CASHIER_PATH_LENGTH) < 1e-9, 'he is simply there');
        assert.deepEqual(effects, ['pose']);
        assert.ok(!cashierBusy(state));
        const ticked = send(state, { type: 'tick', dt: 1 });
        assert.equal(ticked, state);
        // No greeting by himself; the station moves him in one pose
        effects.length = 0;
        state = send(state, at('overview', true, 5), effects);
        assert.equal(state.post, 'room');
        assert.equal(state.s, 0);
        assert.deepEqual(effects, ['pose']);
        // A tap: the bubble, his head to the camera; the scene's timer ends it
        effects.length = 0;
        state = send(state, { type: 'tap', now: 6 }, effects);
        assert.deepEqual(effects, ['pose', 'say']);
        assert.ok(state.bubble && !cashierBusy(state));
        assert.equal(cashierAim(state).look, 'camera');
        const second: CashierEffect[] = [];
        const tappedAgain = send(state, { type: 'tap', now: 7 }, second);
        assert.deepEqual(second, [], 'a second tap changes nothing while it is up');
        assert.equal(tappedAgain.bubbleLeft, state.bubbleLeft);
        effects.length = 0;
        state = send(state, { type: 'quiet' }, effects);
        assert.deepEqual(effects, ['pose', 'hush']);
        assert.ok(!state.bubble);
        assert.notEqual(cashierAim(state).look, 'camera');
        // A nudge does nothing
        assert.equal(send(state, { type: 'nudge', roll: 0.3 }), state);
        // Leaving with the bubble up takes it down
        effects.length = 0;
        state = send(state, { type: 'tap', now: 20 }, effects);
        state = send(state, at('shelf', true, 21), effects);
        assert.ok(!state.bubble);
        assert.ok(effects.includes('hush'));
        for (let i = 0; i < 20; i++) assert.ok(!cashierBusy(state));
    });

    test('switching to still mid-flow stops it at once, at the post the station wants', () => {
        let state = send(CASHIER_INITIAL, spawn('shelf', true));
        state = ticks(state, 0.6);
        const effects: CashierEffect[] = [];
        state = send(state, { type: 'mode', still: true }, effects);
        assert.ok(!cashierBusy(state));
        assert.equal(state.post, 'stand');
        assert.ok(Math.abs(state.s - CASHIER_PATH_LENGTH) < 1e-9);
        assert.ok(effects.includes('pose'));
        const moving = send(state, { type: 'mode', still: false });
        assert.equal(moving.phase, 'rest');
        assert.ok(!cashierBusy(moving));
    });

    test('an event never mutates the state it was given', () => {
        const state = restingAtStand();
        const copy = JSON.stringify(state);
        send(state, { type: 'tap', now: state.clock + 1 });
        send(state, at('overview', true, state.clock + 1));
        send(state, { type: 'tick', dt: 0.1 });
        assert.equal(JSON.stringify(state), copy);
    });
});

describe('the cashier: a portrait phone keeps him behind the counter (look QA finding 6)', () => {
    const tightAt = (station: StationId, onScreen: boolean, now = 0): CashierEvent => ({ type: 'station', station, onScreen, tight: true, now });
    const tightSpawn = (station: StationId, onScreen: boolean, now = 0): CashierEvent => ({ type: 'spawn', station, onScreen, tight: true, now });
    const elsewhere = ['overview', 'crate', 'rack', 'accessories', 'stereo', 'tv', 'dvd', 'table'] as const;

    test('he is wanted at the stand at every station', () => {
        for (const station of ['shelf', ...elsewhere, 'entrance'] as const) assert.equal(cashierWant(station, true), 'stand');
    });

    test('the visit opens at New releases: he walks in and greets; when the visitor moves on he stays where he is', () => {
        const effects: CashierEffect[] = [];
        const greeted = settle(send(CASHIER_INITIAL, tightSpawn('shelf', true), effects), 30, effects).state;
        assert.equal(greeted.post, 'stand');
        assert.equal(count(effects, 'say'), 1);
        for (const station of elsewhere) {
            const moved = send(greeted, tightAt(station, false, greeted.clock + 1));
            assert.equal(moved.phase, 'rest', station);
            assert.equal(moved.s, CASHIER_PATH_LENGTH, station);
            assert.ok(!cashierBusy(moved), station);
        }
        // Mid-line: the bubble goes at once and he eases to rest where he stands. No walk to the room post
        const talking = ticks(send(CASHIER_INITIAL, tightSpawn('shelf', true)), 6);
        assert.ok(talking.bubble);
        const fx: CashierEffect[] = [];
        let left = send(talking, tightAt('accessories', false, talking.clock), fx);
        assert.deepEqual(fx, ['hush']);
        const phases = new Set<string>();
        let seconds = 0;
        while (cashierBusy(left) && seconds < 30) {
            phases.add(left.phase);
            left = send(left, { type: 'tick', dt: STEP });
            seconds += STEP;
        }
        assert.deepEqual([...phases], ['settle']);
        assert.ok(seconds <= cfg.settleShort + STEP);
        assert.equal(left.s, CASHIER_PATH_LENGTH);
        // Mid-walk on arrival: he carries on to the stand, never back
        const walking = ticks(send(CASHIER_INITIAL, tightSpawn('shelf', true)), 0.6);
        const on = send(walking, tightAt('rack', false, walking.clock));
        assert.equal(on.phase, 'walk');
        assert.equal(on.want, 'stand');
        assert.equal(settle(on).state.s, CASHIER_PATH_LENGTH);
    });

    test('back at New releases he tends the stand for the visitor again: a gesture on the cooldown, the line after it', () => {
        const greeted = settle(send(CASHIER_INITIAL, tightSpawn('shelf', true))).state;
        const away = send(greeted, tightAt('rack', false, greeted.clock + 1));
        for (const [later, lines] of [
            [5, 0],
            [cfg.cooldown + 1, 1],
        ] as const) {
            const effects: CashierEffect[] = [];
            let state = send(away, tightAt('shelf', true, away.clock + later), effects);
            const seen: string[] = [state.phase];
            let seconds = 0;
            while (cashierBusy(state) && seconds < 30) {
                state = send(state, { type: 'tick', dt: STEP }, effects);
                seconds += STEP;
                if (seen[seen.length - 1] !== state.phase) seen.push(state.phase);
            }
            assert.deepEqual(seen, ['browse', 'face', lines ? 'talk' : 'gesture', 'settle', 'rest']);
            assert.equal(count(effects, 'say'), lines);
            assert.ok(seconds < 10.5, `took ${seconds.toFixed(2)} s`);
        }
        // Putting a lifted release down is not coming back: nothing starts
        const lifted = send(greeted, tightAt('shelf', false, greeted.clock + 1));
        assert.equal(send(lifted, tightAt('shelf', true, lifted.clock + 3)).phase, 'rest');
    });

    test('a phone that opens somewhere else (a deep link) finds him at the stand already: one held pose, no walk', () => {
        const effects: CashierEffect[] = [];
        const state = send(CASHIER_INITIAL, tightSpawn('accessories', false), effects);
        assert.equal(state.phase, 'rest');
        assert.equal(state.post, 'stand');
        assert.equal(state.s, CASHIER_PATH_LENGTH);
        assert.deepEqual(effects, ['pose']);
        // …and is owed his greeting when the visitor gets to New releases
        const there = send(state, tightAt('shelf', true, 20));
        assert.equal(there.phase, 'browse');
        assert.equal(count(settle(there, 30, effects).effects, 'say'), 1);
    });

    test('turning the phone sideways at another station sends him to his room post; upright again, back behind the counter', () => {
        const greeted = settle(send(CASHIER_INITIAL, tightSpawn('shelf', true))).state;
        const away = send(greeted, tightAt('tv', false, greeted.clock + 1));
        const sideways = send(away, { type: 'station', station: 'tv', onScreen: false, tight: false, now: away.clock + 1 });
        assert.equal(sideways.phase, 'walk');
        const room = settle(sideways).state;
        assert.equal(room.s, 0);
        const upright = send(room, tightAt('tv', false, room.clock + 1));
        assert.equal(upright.phase, 'walk');
        assert.equal(settle(upright).state.s, CASHIER_PATH_LENGTH);
    });

    test("no portrait phone's camera has him in its picture from under 1.5 m, at any station or closer shot", () => {
        const shots: ShotRequest[] = [...LIVE_ZONES.map((station): ShotRequest => ({ station })), { station: 'shelf', sub: 'shelf-near' }, { station: 'tv', sub: 'tv-watch' }, { station: 'table', sub: 'book' }, { station: 'table', sub: 'mag' }];
        const [x, z] = CASHIER.standPost;
        for (const [w, h] of [
            [393, 852],
            [440, 956],
            [360, 800],
            [375, 667],
            [360, 640],
        ]) {
            const cameras: Array<[string, ReturnType<typeof phoneCamera>]> = shots.map((request) => {
                const shot = zoneShot(request);
                return [`${request.station}${request.sub ? ` (${request.sub})` : ''}`, phoneCamera(shot.pose, shot.frame, shot.padding ?? PHONE_FIT_PADDING, w, h)];
            });
            for (const [name, camera] of cameras) {
                const gap = Math.hypot(camera.position[0] - x, camera.position[2] - z);
                if (gap >= 1.5) continue;
                // Closer than that he must be wholly outside the frame (the accessory wall's shot: he is behind its left shoulder)
                const inFrame = bodyPoints(CASHIER.standPost, CASHIER.step + CASHIER.lift, 0, 1.45).filter((point) => camera.sees(point, 0.25)).length;
                assert.equal(inFrame, 0, `${w}x${h} ${name}: ${gap.toFixed(2)} m away and in the picture`);
            }
            // The phone's whole-room view stands back by the shutter
            assert.ok(Math.hypot(PHONE_MAP_POSE.position[0] - x, PHONE_MAP_POSE.position[2] - z) > 1.5);
        }
        // The room post is what a portrait phone must never use: the accessory wall's shot stands 0.3 to 0.7 m from it
        const wall = zoneShot({ station: 'accessories' });
        const camera = phoneCamera(wall.pose, wall.frame, wall.padding ?? PHONE_FIT_PADDING, 393, 852).position;
        assert.ok(Math.hypot(camera[0] - CASHIER.roomPost[0], camera[2] - CASHIER.roomPost[1]) < 0.8);
    });
});

describe('the cashier: where he is in the picture', () => {
    test('the stations that want him at the stand, and when he counts as on screen', () => {
        assert.equal(cashierWant('shelf'), 'stand');
        for (const station of ['overview', 'crate', 'rack', 'accessories', 'stereo', 'tv', 'dvd', 'table', 'entrance'] as const) assert.equal(cashierWant(station), 'room');
        const view = { shelfNear: false, isPhone: false, portrait: false, inspecting: false };
        assert.ok(cashierOnScreen({ ...view, station: 'shelf' }));
        assert.ok(cashierOnScreen({ ...view, station: 'overview' }));
        assert.ok(!cashierOnScreen({ ...view, station: 'rack' }));
        assert.ok(!cashierOnScreen({ ...view, station: 'shelf', inspecting: true }), 'a lifted release and its card cover him');
        const phone = { ...view, isPhone: true, portrait: true };
        assert.ok(cashierOnScreen({ ...phone, station: 'shelf' }), "a phone's counter shot");
        assert.ok(!cashierOnScreen({ ...phone, station: 'shelf', shelfNear: true }), 'the close-up: the stand hides him');
        assert.ok(!cashierOnScreen({ ...phone, station: 'overview' }), "the counter is off the left of a portrait phone's overview");
        assert.ok(cashierOnScreen({ ...phone, portrait: false, station: 'overview' }), 'a phone held sideways sees the counter');
    });
});

// ── Geometry ──────────────────────────────────────────────────────────────────

interface Box2 {
    x0: number;
    x1: number;
    z0: number;
    z1: number;
}

/** The counter's two runs as seen from above, top overhang included */
const COUNTER_BOXES: Box2[] = [
    { x0: COUNTER.xWall, x1: COUNTER.xEnd + COUNTER.overhang, z0: COUNTER.back - COUNTER.overhang, z1: COUNTER.front + COUNTER.overhang },
    { x0: COUNTER.returnX - COUNTER.overhang, x1: COUNTER.xEnd + COUNTER.overhang, z0: COUNTER.returnZ - COUNTER.overhang, z1: COUNTER.back },
];

function distanceToBox(x: number, z: number, box: Box2): number {
    const dx = Math.max(box.x0 - x, 0, x - box.x1);
    const dz = Math.max(box.z0 - z, 0, z - box.z1);
    return Math.hypot(dx, dz);
}

describe('the cashier: his path', () => {
    test('runs from the room post round the end of the return to the stand post, three half strides long', () => {
        assert.deepEqual(CASHIER_PATH[0], CASHIER.roomPost);
        assert.deepEqual(CASHIER_PATH[CASHIER_PATH.length - 1], CASHIER.standPost);
        const halfStride = CASHIER_MANIFEST.walk.strideMetres / 2;
        assert.ok(Math.abs(CASHIER_PATH_LENGTH - 3 * halfStride) < 0.02, `${CASHIER_PATH_LENGTH.toFixed(3)} m against ${(3 * halfStride).toFixed(3)}`);
        const start = cashierPathPoint(0);
        const end = cashierPathPoint(CASHIER_PATH_LENGTH);
        assert.ok(Math.abs(start.x - CASHIER.roomPost[0]) < 1e-9 && Math.abs(start.z - CASHIER.roomPost[1]) < 1e-9);
        assert.ok(Math.abs(end.x - CASHIER.standPost[0]) < 1e-9 && Math.abs(end.z - CASHIER.standPost[1]) < 1e-9);
        assert.deepEqual(cashierPathPoint(-1), start);
        assert.deepEqual(cashierPathPoint(99), end);
    });

    test('keeps his body off the counter and off the clothes on the rail, and stays in the room', () => {
        const garments = RACK_RAIL.x + 0.36;
        for (let s = 0; s <= CASHIER_PATH_LENGTH + 1e-9; s += 0.01) {
            const { x, z } = cashierPathPoint(s);
            for (const box of COUNTER_BOXES) assert.ok(distanceToBox(x, z, box) > CASHIER.radius, `s ${s.toFixed(2)}: ${distanceToBox(x, z, box).toFixed(3)} m from the counter`);
            assert.ok(x - CASHIER.radius > garments, `s ${s.toFixed(2)}: into the garments`);
            assert.ok(x > -4.5 + CASHIER.radius && z > -3.5 && z < COUNTER.back - COUNTER.overhang - CASHIER.radius);
        }
        // The stand post is behind the return, between it and the wall; the room post is out in the open end
        const [sx, sz] = CASHIER.standPost;
        assert.ok(sx < COUNTER.returnX && sz > COUNTER.returnZ && sz < COUNTER.back);
        assert.ok(CASHIER.roomPost[1] < COUNTER.returnZ);
    });

    test('the step: floor level in the room, a milk crate high behind the return, never down on the way up', () => {
        assert.equal(cashierStepHeight(CASHIER.roomPost[1]), 0);
        assert.equal(cashierStepHeight(CASHIER.waypoint[1]), 0, 'he rounds the corner on the floor');
        assert.ok(Math.abs(cashierStepHeight(CASHIER.standPost[1]) - CASHIER.step) < 1e-12);
        assert.equal(CASHIER.step, 0.28);
        let previous = -1;
        for (let s = 0; s <= CASHIER_PATH_LENGTH + 1e-9; s += 0.01) {
            const [, y] = cashierPosition(s);
            assert.ok(y >= previous - 1e-12);
            previous = y;
        }
        // He climbs only where the return hides his legs from the room
        assert.ok(CASHIER.stepFrom >= CASHIER.waypoint[1]);
        assert.ok(CASHIER.stepTo < CASHIER.standPost[1]);
        // On the step his hands clear the counter top (they hang at about half his height), and his head stays under the ceiling
        assert.ok(CASHIER.step + CASHIER.height * 0.5 > COUNTER_TOP_Y - 0.05);
        assert.ok(CASHIER.step + CASHIER.height < 2.2);
    });

    test("the walk clip's time comes from the distance: continuous, periodic in one stride, a passing pose at each end", () => {
        const { cycleSeconds, strideMetres } = CASHIER_MANIFEST.walk;
        assert.equal(walkClipTime(0), 0);
        assert.ok(Math.abs(walkClipTime(strideMetres / 2) - cycleSeconds / 2) < 1e-9);
        for (let d = 0; d < 4; d += 0.013) {
            assert.ok(Math.abs(walkClipTime(d + strideMetres) - walkClipTime(d)) < 1e-9, 'periodic');
            const step = walkClipTime(d + 0.001) - walkClipTime(d);
            // 1 mm on is the same fraction of a cycle on (or the wrap back to 0)
            assert.ok(Math.abs(step - (0.001 / strideMetres) * cycleSeconds) < 1e-9 || Math.abs(step + cycleSeconds - (0.001 / strideMetres) * cycleSeconds) < 1e-9);
            assert.ok(walkClipTime(d) >= 0 && walkClipTime(d) < cycleSeconds);
        }
        // Arriving (three half strides) is half a cycle on from setting off: the other passing pose
        assert.ok(Math.abs(walkClipTime(CASHIER_PATH_LENGTH) - cycleSeconds / 2) < 0.02);
        // He walks at the clip's own speed, so it plays as it was made
        assert.ok(Math.abs(cfg.walkSpeed - strideMetres / cycleSeconds) < 1e-9);
        assert.ok(cfg.walkSpeed > 0.9 && cfg.walkSpeed < 1.1);
    });

    test('while his body still has to turn he walks slowly, and at full speed once he faces his way', () => {
        const start = send(CASHIER_INITIAL, spawn('shelf', true));
        const facing = ticks(start, 1);
        let turning = start;
        for (let t = 0; t < 1 - 1e-9; t += STEP) turning = send(turning, { type: 'tick', dt: STEP, yawError: 120 * DEG });
        assert.ok(turning.s > 0.05, 'he still makes way');
        assert.ok(turning.s < facing.s * 0.3, `${turning.s.toFixed(2)} against ${facing.s.toFixed(2)} m`);
    });
});

describe('the cashier: what the scene draws from the state', () => {
    test('each phase plays its clip, and the clips exist', () => {
        const names = Object.keys(CASHIER_MANIFEST.clips);
        let state = send(CASHIER_INITIAL, spawn('shelf', true));
        const played = new Map<string, string>();
        for (let t = 0; t < 13; t += STEP) {
            state = send(state, { type: 'tick', dt: STEP });
            const play = cashierPlay(state);
            assert.ok(names.includes(play.clip));
            assert.ok(play.fade >= 0.2 && play.fade <= 0.25);
            played.set(state.phase, play.clip);
            assert.ok(play.start < CASHIER_MANIFEST.clips[play.clip as CashierClip].duration);
        }
        assert.deepEqual(Object.fromEntries(played), { walk: 'walk', browse: 'look', face: 'look', talk: 'talk', settle: 'look', rest: 'look' });
        // The gestures' stretches fit inside their clips
        for (const gesture of ['checkout', 'hip'] as const) {
            const play = cashierPlay({ ...state, phase: 'gesture', gesture });
            assert.equal(play.clip, gesture);
            assert.ok(play.start + cfg.gesture <= CASHIER_MANIFEST.clips[gesture].duration);
        }
        assert.ok(cfg.talk <= CASHIER_MANIFEST.clips.talk.duration);
        assert.equal(cfg.stareTv, CASHIER_MANIFEST.clips.idle.duration);
        assert.deepEqual(Object.keys(CLIP_STANCE).sort(), [...names].sort());
    });

    test('he looks at the camera while he speaks, at the releases while he tends them, and off at the TV or the clothes from his room post', () => {
        let state = send(CASHIER_INITIAL, spawn('shelf', true));
        const looks = new Map<string, string>();
        for (let t = 0; t < 13; t += STEP) {
            state = send(state, { type: 'tick', dt: STEP });
            const aim = cashierAim(state);
            if (state.phase === 'walk') {
                assert.equal(aim.chest, null, 'walking, his body follows the path');
                assert.equal(aim.lookWeight, 0, "and his head is the clip's own");
            } else {
                assert.ok(aim.chest !== null);
                looks.set(state.phase, aim.look);
            }
            if (state.phase === 'talk' || state.phase === 'face') {
                assert.equal(aim.lookWeight, 1);
                assert.ok(aim.toCamera > 0.5, 'his body turns to the visitor too');
            }
        }
        assert.deepEqual(Object.fromEntries(looks), { browse: 'releases', face: 'camera', talk: 'camera', settle: 'releases', rest: 'releases' });
        const room = settle(send(state, at('overview', true, state.clock + 1))).state;
        assert.equal(cashierAim(room).look, 'tv');
        // The releases are in front of him at the stand, within what a neck turns
        const [x, z] = CASHIER.standPost;
        const toReleases = Math.atan2(CASHIER_RELEASES_TARGET[0] - x, CASHIER_RELEASES_TARGET[2] - z);
        assert.ok(Math.abs(toReleases - (cashierAim(state).chest ?? 0)) < 5 * DEG);
        // From the room post the TV is within 60° of his chest, and so are the clothes when he turns to them
        const [rx, rz] = CASHIER.roomPost;
        const toTv = Math.atan2(CASHIER.stareTv[0] - rx, CASHIER.stareTv[2] - rz);
        assert.ok(Math.abs(toTv - (cashierAim(room).chest ?? 0)) < 60 * DEG);
        const rack = cashierAim({ ...room, stareAt: 'rack' });
        const toRack = Math.atan2(CASHIER.stareRack[0] - rx, CASHIER.stareRack[2] - rz);
        const turn = Math.atan2(Math.sin(toRack - (rack.chest ?? 0)), Math.cos(toRack - (rack.chest ?? 0)));
        assert.ok(Math.abs(turn) < 70 * DEG);
    });
});

describe('the cashier: his feet at the room post, where his legs show (look QA finding 10)', () => {
    /** At rest at the room post after coming back from the stand: the first return stares at the TV */
    function restingInRoom(): CashierState {
        const stand = restingAtStand();
        const run = settle(send(stand, at('overview', true, stand.clock + 1)));
        assert.equal(run.state.phase, 'rest');
        assert.equal(run.state.s, 0);
        return run.state;
    }

    test('every flow that faces the visitor stands the same way: a tap, the look round and the greeting never turn his feet', () => {
        const room = restingInRoom();
        assert.equal(room.stareAt, 'tv');
        assert.equal(cashierAim(room).feet, ROOM_FEET.tv);
        const flows: CashierState[] = [send(room, { type: 'tap', now: room.clock + 1 }), send(room, { type: 'nudge', roll: 0.5, now: room.clock + 40 }), send(CASHIER_INITIAL, spawn('overview', true))];
        for (let state of flows) {
            assert.ok(cashierBusy(state));
            let seconds = 0;
            while (cashierBusy(state) && seconds < 30) {
                const aim = cashierAim(state);
                assert.equal(aim.feet, ROOM_FEET.tv, `${state.phase} at ${state.t.toFixed(2)} s`);
                assert.equal(aim.toCamera, 0, 'his head does the looking, not his body');
                state = send(state, { type: 'tick', dt: STEP });
                seconds += STEP;
            }
            assert.equal(cashierAim(state).feet, ROOM_FEET.tv);
        }
        // At the stand the counter hides his legs: there his body turns
        assert.equal(cashierAim(restingAtStand()).feet, null);
    });

    test('each standing clip is placed so its feet are where the calm stand has them: a crossfade moves an ankle 8 cm at most', () => {
        const clips = ['look', 'talk', 'idle', 'checkout'] as const;
        for (const a of clips) {
            for (const b of clips) {
                const from = clipAnkles(a);
                const to = clipAnkles(b);
                for (const foot of ['left', 'right'] as const) {
                    const moved = Math.hypot(from[foot][0] - to[foot][0], from[foot][1] - to[foot][1]);
                    assert.ok(moved < 0.08, `${a} → ${b}, ${foot}: ${(moved * 100).toFixed(1)} cm`);
                }
            }
        }
    });

    test('walking back he turns as he takes his last steps, and arrives standing the way he will stand', () => {
        const stand = restingAtStand();
        let state = send(stand, at('overview', true, stand.clock + 1));
        assert.equal(state.phase, 'walk');
        // Setting off behind the counter he faces along the path, back toward the room
        const along = cashierPathPoint(state.s).heading + Math.PI;
        assert.ok(Math.abs(Math.atan2(Math.sin(cashierWalkYaw(state) - along), Math.cos(cashierWalkYaw(state) - along))) < 1e-9);
        let last = cashierWalkYaw(state);
        let biggest = 0;
        let final = last;
        while (state.phase === 'walk') {
            final = cashierWalkYaw(state);
            // (the corner of the path is a step in heading; the scene eases it, at TURN_RATE at most)
            if (state.s < 0.55) biggest = Math.max(biggest, Math.abs(Math.atan2(Math.sin(final - last), Math.cos(final - last))));
            last = final;
            state = send(state, { type: 'tick', dt: STEP });
        }
        assert.ok(biggest < 6 * DEG, `the turn in is smooth: ${(biggest / DEG).toFixed(1)}° in a frame`);
        // The stance he walked into is the one the stare stands in
        const feet = cashierAim(state).feet ?? NaN;
        assert.equal(state.phase, 'stare');
        assert.ok(Math.abs(Math.atan2(Math.sin(final - feet), Math.cos(final - feet))) < 8 * DEG, `arrives ${(final / DEG).toFixed(0)}°, stands ${(feet / DEG).toFixed(0)}°`);
    });
});

describe('the cashier: canvas rebuilds and wakes (review findings 21 and 22)', () => {
    test('frozen before he ever appeared, he is still started: a wake first when the room is awake, or on the wake when it is not', () => {
        const frozen = send(CASHIER_INITIAL, { type: 'freeze' });
        assert.equal(frozen.phase, 'absent');
        // The room is awake: the scene wakes him before it spawns him (on an absent state a wake only clears the flag)
        const awake = send(frozen, { type: 'wake', now: 1 });
        assert.equal(awake.phase, 'absent');
        assert.ok(!awake.frozen);
        assert.equal(send(awake, spawn('shelf', true, 1)).phase, 'walk');
        // The room is asleep: he is placed, asks for nothing, and walks in when it wakes
        const placed = send(frozen, spawn('shelf', true, 1));
        assert.ok(!cashierBusy(placed));
        const woken = send(placed, { type: 'wake', now: 9 });
        assert.equal(woken.phase, 'walk');
        const run = settle(woken);
        assert.equal(run.state.post, 'stand');
        assert.equal(count(run.effects, 'say'), 1, 'and greets, as on any arrival');
    });

    test('a walk frozen before its first step, the visitor back where they were, then awake: he is where he stands', () => {
        const stand = restingAtStand();
        let state = send(stand, at('overview', true, stand.clock + 1));
        assert.equal(state.phase, 'walk');
        assert.equal(state.post, 'room', 'the walk has named the other post already');
        state = send(state, { type: 'freeze' });
        state = send(state, at('shelf', true, state.clock + 1));
        state = send(state, { type: 'wake', now: state.clock + 2 });
        assert.equal(state.post, 'stand');
        assert.equal(state.want, 'stand');
        assert.notEqual(state.phase, 'walk');
        const rest = settle(state).state;
        assert.equal(rest.s, CASHIER_PATH_LENGTH);
        // …so he faces the releases, as he does at the stand, and an occasional nudge plays the stand's gesture
        assert.equal(cashierAim(rest).feet, null);
        assert.equal(cashierAim(rest).look, 'releases');
        assert.equal(send(rest, { type: 'nudge', roll: 0.5, now: rest.clock + 40 }).phase, 'gesture');
    });
});

describe("the cashier: his code is allowed to be missing (review finding 18)", () => {
    test('a chunk that fails to download resolves to the fallback, and the failure is reported once', async () => {
        const failures: unknown[] = [];
        const Nothing = () => null;
        const Real = () => 'him';
        const ok = await softImport<() => unknown>(() => Promise.resolve({ default: Real }), Nothing, (error) => failures.push(error));
        assert.equal(ok.default, Real);
        const rejected = await softImport<() => unknown>(() => Promise.reject(new Error('ChunkLoadError')), Nothing, (error) => failures.push(error));
        assert.equal(rejected.default, Nothing);
        const thrown = await softImport<() => unknown>(
            () => {
                throw new Error('sync');
            },
            Nothing,
            (error) => failures.push(error),
        );
        assert.equal(thrown.default, Nothing);
        assert.deepEqual(
            failures.map((error) => (error as Error).message),
            ['ChunkLoadError', 'sync'],
        );
    });
});

// ── Sight lines ───────────────────────────────────────────────────────────────

interface Box3 {
    min: Vec3;
    max: Vec3;
}

const COUNTER_SOLIDS: Box3[] = COUNTER_BOXES.map((box) => ({ min: [box.x0, 0, box.z0], max: [box.x1, COUNTER_TOP_Y, box.z1] }));
const TILL: Box3 = {
    min: [ANCHORS.register[0] - REGISTER_SIZE.width / 2, COUNTER_TOP_Y, ANCHORS.register[2] - REGISTER_SIZE.depth / 2],
    max: [ANCHORS.register[0] + REGISTER_SIZE.width / 2, COUNTER_TOP_Y + 0.3, ANCHORS.register[2] + REGISTER_SIZE.depth / 2],
};

function segmentHitsBox(a: Vec3, b: Vec3, box: Box3): boolean {
    let t0 = 0;
    let t1 = 1;
    for (let i = 0; i < 3; i++) {
        const d = b[i] - a[i];
        if (Math.abs(d) < 1e-12) {
            if (a[i] < box.min[i] || a[i] > box.max[i]) return false;
            continue;
        }
        let u = (box.min[i] - a[i]) / d;
        let v = (box.max[i] - a[i]) / d;
        if (u > v) [u, v] = [v, u];
        t0 = Math.max(t0, u);
        t1 = Math.min(t1, v);
        if (t0 > t1) return false;
    }
    return true;
}

/** The stand, as a box in its own turned frame */
function segmentHitsStand(a: Vec3, b: Vec3): boolean {
    const D = NEW_RELEASE_DISPLAY;
    const local = (p: Vec3): Vec3 => {
        const x = p[0] - D.base[0];
        const z = p[2] - D.base[2];
        const cos = Math.cos(D.yaw);
        const sin = Math.sin(D.yaw);
        return [x * cos - z * sin, p[1] - D.base[1], x * sin + z * cos];
    };
    return segmentHitsBox(local(a), local(b), { min: [-D.width / 2, 0, -D.depth / 2], max: [D.width / 2, D.height, D.depth / 2] });
}

function hidden(camera: Vec3, point: Vec3): boolean {
    return COUNTER_SOLIDS.some((box) => segmentHitsBox(camera, point, box)) || segmentHitsBox(camera, point, TILL) || segmentHitsStand(camera, point);
}

function hiddenByCounter(camera: Vec3, point: Vec3): boolean {
    return COUNTER_SOLIDS.some((box) => segmentHitsBox(camera, point, box));
}

/** Where a portrait phone's camera stands for a shot (CameraRig fitZoneShot, focal offset included) */
function phoneCamera(pose: { position: Vec3; target: Vec3 }, frame: { centre: Vec3; corners: Vec3[] }, padding: PhonePadding, width: number, height: number): { position: Vec3; distance: number; sees: (point: Vec3, margin?: number) => boolean } {
    const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
    const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    const norm = (a: Vec3): Vec3 => {
        const l = Math.hypot(a[0], a[1], a[2]);
        return [a[0] / l, a[1] / l, a[2] / l];
    };
    const aspect = width / height;
    const forward = norm(sub(pose.target, pose.position));
    const right = norm(cross(forward, [0, 1, 0]));
    const up = cross(right, forward);
    const halfX = 1 - padding.paddingLeft - padding.paddingRight;
    const halfY = 1 - padding.paddingTop - padding.paddingBottom;
    const tanV = Math.tan((fovFor(true, aspect) * DEG) / 2);
    const tanH = tanV * aspect;
    let distance = 0.6;
    for (const corner of frame.corners) {
        const c = sub(corner, frame.centre);
        const along = dot(c, forward);
        distance = Math.max(distance, Math.abs(dot(c, right)) / (halfX * tanH) - along, Math.abs(dot(c, up)) / (halfY * tanV) - along);
    }
    const focalX = -(padding.paddingLeft - padding.paddingRight) * distance * tanH;
    const focalY = (padding.paddingBottom - padding.paddingTop) * distance * tanV;
    const position: Vec3 = [0, 1, 2].map((i) => frame.centre[i] - forward[i] * distance + right[i] * focalX - up[i] * focalY) as unknown as Vec3;
    /** Whether a point is inside the frame, widened by `margin` (a fraction of the half frame) */
    const sees = (point: Vec3, margin = 0): boolean => {
        const p = sub(point, position);
        const depth = dot(p, forward);
        if (depth <= 0.05) return false;
        return Math.abs(dot(p, right)) / (depth * tanH) < 1 + margin && Math.abs(dot(p, up)) / (depth * tanV) < 1 + margin;
    };
    return { position, distance, sees };
}

/** Points over his body at a post: [x, y, z] rows across his width at a height above his feet */
function bodyPoints(post: readonly [number, number], feet: number, from: number, to: number): Vec3[] {
    const points: Vec3[] = [];
    for (let h = from; h <= to + 1e-9; h += 0.05) {
        for (const dx of [-0.16, -0.08, 0, 0.08, 0.16]) for (const dz of [-0.1, 0, 0.1]) points.push([post[0] + dx, feet + h, post[1] + dz]);
    }
    return points;
}

describe('the cashier: sight lines', () => {
    const shot = zoneShot({ station: 'shelf' });
    const phones: Array<[number, number]> = [
        [393, 852],
        [440, 956],
        [360, 800],
    ];
    const releaseCameras: Array<[string, Vec3]> = [
        ['desktop counter shot', SHELF_COUNTER_POSE.position],
        ...phones.map(([w, h]): [string, Vec3] => [`phone ${w}x${h}`, phoneCamera(shot.pose, shot.frame, shot.padding as PhonePadding, w, h).position]),
    ];
    const standFeet = CASHIER.step + CASHIER.lift;

    test("New releases is the counter shot, and a phone frames the stand and him from inside the room", () => {
        assert.equal(shot.pose, SHELF_COUNTER_POSE);
        assert.equal(shot.frame, SHELF_COUNTER_FRAME);
        assert.equal(DESKTOP_STATIONS.shelf, SHELF_COUNTER_POSE);
        for (const [name, camera] of releaseCameras) {
            for (let i = 0; i < 3; i++) assert.ok(camera[i] > CAMERA_BOUNDARY.min[i] && camera[i] < CAMERA_BOUNDARY.max[i], `${name}: ${camera.map((v) => v.toFixed(2))}`);
        }
        for (const [w, h] of phones) {
            const { distance } = phoneCamera(shot.pose, shot.frame, shot.padding as PhonePadding, w, h);
            assert.ok(distance > 2 && distance < 3.4, `${w}x${h}: ${distance.toFixed(2)} m back`);
        }
    });

    test('from every New releases camera his head and chest at the stand are in the clear (the stand, the till and the counter are not in the way)', () => {
        for (const [name, camera] of releaseCameras) {
            const head = bodyPoints(CASHIER.standPost, standFeet, 1.12, 1.4);
            const chest = bodyPoints(CASHIER.standPost, standFeet, 0.9, 1.05);
            const headSeen = head.filter((point) => !hidden(camera, point)).length / head.length;
            const chestSeen = chest.filter((point) => !hidden(camera, point)).length / chest.length;
            // (the stand's side panel covers his right shoulder and a few locks on that side)
            assert.ok(headSeen > 0.8, `${name}: ${(headSeen * 100).toFixed(0)}% of his head`);
            assert.ok(chestSeen > 0.5, `${name}: ${(chestSeen * 100).toFixed(0)}% of his chest`);
        }
    });

    test('the step is never seen: from every New releases camera the counter hides him from the hips down', () => {
        for (const [name, camera] of releaseCameras) {
            assert.ok(camera[1] > COUNTER_TOP_Y, `${name} is above the counter top`);
            // Every point round his post below 0.8 m off the floor: the step, his feet on it (0.3 m up) and his legs to mid-thigh
            const [x, z] = CASHIER.standPost;
            for (let y = 0; y <= 0.8 + 1e-9; y += 0.05) {
                for (const dx of [-0.22, 0, 0.22]) {
                    for (const dz of [-0.22, 0, 0.22]) assert.ok(hiddenByCounter(camera, [x + dx, y, z + dz]), `${name}: sees (${(x + dx).toFixed(2)}, ${y.toFixed(2)}, ${(z + dz).toFixed(2)})`);
                }
            }
        }
        // …nor from the desktop overview, parallax included, while he climbs it behind the return
        for (const cameraX of [-0.33, 0, 0.33]) {
            const camera: Vec3 = [cameraX, DESKTOP_STATIONS.overview.position[1], 5.4];
            for (let s = 0; s <= CASHIER_PATH_LENGTH + 1e-9; s += 0.02) {
                const [x, y, z] = cashierPosition(s);
                if (y < 0.01) continue;
                // His soles and a hand's breadth of leg above them, where the step would show as floating feet
                for (const dx of [-0.15, 0, 0.15]) assert.ok(hiddenByCounter(camera, [x + dx, y + 0.02, z]) && hiddenByCounter(camera, [x + dx, y + 0.3, z]), `overview ${cameraX}: sees his feet at s ${s.toFixed(2)}`);
            }
        }
    });

    test("from the desktop overview his head and shoulders at the room post are in the clear (the counter's corner covers his right side below the chest)", () => {
        const camera: Vec3 = [0, DESKTOP_STATIONS.overview.position[1], 5.4];
        const upper = bodyPoints(CASHIER.roomPost, CASHIER.lift, 1.08, 1.4);
        assert.ok(upper.every((point) => !hidden(camera, point)));
        // The side of him away from the counter shows head to shoe
        const [x, z] = CASHIER.roomPost;
        for (let h = 0.05; h < 1.4; h += 0.1) assert.ok(!hidden(camera, [x + 0.16, h, z]), `his left side at ${h.toFixed(2)} m`);
    });

    test("the camera's clearance covers the accessory wall's shot, which stands beside his room post", () => {
        const [x, z] = CASHIER.roomPost;
        const camera = DESKTOP_STATIONS.accessories.position;
        const gap = Math.hypot(camera[0] - x, camera[2] - z);
        assert.ok(gap < 0.75, `${gap.toFixed(2)} m: close enough to need the rule`);
        assert.ok(CASHIER.cameraClearance >= 0.5 && CASHIER.cameraClearance < gap + 0.1);
        // No other station's desktop camera is that close to his path
        for (const [station, pose] of Object.entries(DESKTOP_STATIONS)) {
            if (station === 'accessories') continue;
            for (let s = 0; s <= CASHIER_PATH_LENGTH; s += 0.05) {
                const point = cashierPathPoint(s);
                assert.ok(Math.hypot(pose.position[0] - point.x, pose.position[2] - point.z) > CASHIER.cameraClearance + 0.2, `${station} at s ${s.toFixed(2)}`);
            }
        }
    });
});

// ── The second build: living rest, outings, cuts ─────────────────────────────────

/** A seeded source of rolls */
function dice(seed: number): () => number {
    let value = seed;
    return () => {
        value = (value * 1664525 + 1013904223) % 4294967296;
        return value / 4294967296;
    };
}

interface Drive {
    roll?: () => number;
    awakeLeft?: number | ((state: CashierState) => number);
    seen?: boolean;
    until?: (state: CashierState) => boolean;
    each?: (state: CashierState, effects: CashierEffect[]) => void;
}

/** Tick at 30 a second for `seconds`, or until `until` holds */
function drive(from: CashierState, seconds: number, options: Drive = {}): CashierState {
    const roll = options.roll ?? (() => 0.5);
    let state = from;
    for (let t = 0; t < seconds - 1e-9; t += 1 / 30) {
        if (options.until?.(state)) break;
        const effects: CashierEffect[] = [];
        const awakeLeft = typeof options.awakeLeft === 'function' ? options.awakeLeft(state) : (options.awakeLeft ?? Infinity);
        state = send(state, { type: 'tick', dt: 1 / 30, roll: roll(), awakeLeft, seen: options.seen }, effects);
        options.each?.(state, effects);
    }
    return state;
}

/** At rest at his room post at the overview, greeted, his moves in */
function homeAtOverview(tight = false): CashierState {
    let state = send(CASHIER_INITIAL, { type: 'moves', ready: true });
    state = send(state, { type: 'spawn', station: 'overview', onScreen: !tight, tight, now: 0 });
    state = drive(state, 14, { until: (s) => s.phase === 'rest' });
    assert.equal(state.phase, 'rest');
    assert.equal(state.post, tight ? 'stand' : 'room');
    assert.ok(state.wanderReady);
    return state;
}

/** Out on a named outing, ticked until `when` holds */
function outOn(outing: OutingId, when: (state: CashierState) => boolean, options: Drive & { tight?: boolean } = {}): CashierState {
    const home = homeAtOverview(options.tight ?? false);
    const started = send(home, { type: 'outing', id: outing, now: home.clock });
    assert.equal(started.phase, 'away', `the ${outing} outing started`);
    const state = drive(started, 120, { ...options, until: when });
    assert.ok(when(state), `the ${outing} outing reached the moment asked for`);
    return state;
}

const OTHER_STATIONS: StationId[] = ['shelf', 'crate', 'rack', 'accessories', 'table', 'stereo', 'tv', 'dvd'];
const onScreenAt = (station: StationId) => station === 'shelf' || station === 'overview';

describe('the cashier, second build: rest is alive', () => {
    test('at rest he fidgets now and then (the big look round, a shrug), never the same twice running, and comes back to the calm stand', () => {
        // (kept home: at the shelf he never goes out, and his line is said)
        let state = settle(send(send(CASHIER_INITIAL, { type: 'moves', ready: true }), spawn('shelf', true))).state;
        assert.equal(state.phase, 'rest');
        const fidgets: string[] = [];
        const clips = new Set<string>();
        const starts: number[] = [];
        let was: string | null = null;
        const roll = dice(9);
        state = drive(state, 300, {
            roll,
            each: (s) => {
                assert.equal(s.phase, 'rest', 'a fidget is part of rest');
                assert.ok(!cashierBusy(s), 'and never busy');
                const now = s.fidget?.clip ?? null;
                if (now && now !== was) {
                    fidgets.push(now);
                    starts.push(s.clock);
                }
                was = now;
                clips.add(cashierPlay(s).clip);
                assert.equal(cashierMoving(s), s.fidget !== null, 'moving while he fidgets, idle otherwise');
            },
        });
        assert.ok(fidgets.length >= 8, `${fidgets.length} fidgets in 300 s`);
        for (let i = 1; i < fidgets.length; i++) assert.notEqual(fidgets[i], fidgets[i - 1]);
        assert.deepEqual([...new Set(fidgets)].sort(), ['idle', 'shrug']);
        assert.deepEqual([...clips].sort(), ['idle', 'look', 'shrug']);
        // Two to three loops of the calm stand between them (and the fidget's own length)
        const loop = CASHIER_MANIFEST.clips.look.duration;
        for (let i = 1; i < starts.length; i++) {
            const gap = starts[i] - starts[i - 1];
            assert.ok(gap >= 2 * loop - 0.1 && gap <= 3 * loop + CASHIER_MANIFEST.clips.idle.duration + 0.2, `${gap.toFixed(1)} s between fidgets`);
        }
        assert.deepEqual(cfg.fidgetGap, [2 * loop, 3 * loop]);
    });

    test('the hand-on-hip clip is never a fidget, and without his second file the look round is the only one', () => {
        let state = settle(send(CASHIER_INITIAL, spawn('shelf', true))).state;
        assert.ok(!state.wanderReady);
        const fidgets: string[] = [];
        let was: string | null = null;
        state = drive(state, 200, {
            roll: dice(4),
            each: (s) => {
                const now = s.fidget?.clip ?? null;
                if (now && now !== was) fidgets.push(now);
                was = now;
                assert.notEqual(cashierPlay(s).clip, 'hip');
                assert.notEqual(cashierPlay(s).clip, 'shrug');
            },
        });
        assert.ok(fidgets.length >= 3);
        assert.deepEqual([...new Set(fidgets)], ['idle']);
    });

    test('a fidget plays its clip from the start, hands its time to the scene where it is a move, and fades back at its end', () => {
        const home = settle(send(send(CASHIER_INITIAL, { type: 'moves', ready: true }), spawn('shelf', true))).state;
        const calm = cashierPlay(home);
        assert.deepEqual({ clip: calm.clip, loop: calm.loop, time: calm.time }, { clip: 'look', loop: true, time: undefined });
        const key = home.playKey;
        const shrugging: CashierState = { ...home, fidget: { clip: 'shrug', t: 0.5, dur: 2 }, playKey: key + 1 };
        assert.deepEqual(cashierPlay(shrugging), { clip: 'shrug', loop: false, start: 0, fade: cfg.fidgetFade, time: 0.5, key: key + 1 });
        const looking: CashierState = { ...home, fidget: { clip: 'idle', t: 1, dur: 4 }, playKey: key + 1 };
        const play = cashierPlay(looking);
        assert.equal(play.clip, 'idle');
        assert.equal(play.time, undefined, 'a clip of his first file runs by the clock');
        // Its last quarter second is the calm stand's again
        assert.equal(cashierPlay({ ...looking, fidget: { clip: 'idle', t: 3.9, dur: 4 } }).clip, 'look');
        // His head: its own while he fidgets, the look returning at the end
        assert.equal(cashierAim({ ...home, fidget: { clip: 'idle', t: 1, dur: 4 } }).lookWeight, 0);
        assert.ok(cashierAim({ ...home, fidget: { clip: 'idle', t: 3.95, dur: 4 } }).lookWeight > 0.5 * cashierAim(home).lookWeight);
    });

    test('out of the picture he does not fidget', () => {
        const home = settle(send(send(CASHIER_INITIAL, { type: 'moves', ready: true }), spawn('shelf', true))).state;
        const state = drive(home, 200, { seen: false, each: (s) => assert.equal(s.fidget, null) });
        assert.equal(state.phase, 'rest');
    });

    test('anything the visitor does ends a fidget at once: the routine starts from rest as before', () => {
        const home = settle(send(send(CASHIER_INITIAL, { type: 'moves', ready: true }), spawn('shelf', true))).state;
        const fidgeting = drive(home, 60, { roll: dice(1), until: (s) => s.fidget !== null && s.fidget.t > 0.5 });
        assert.ok(fidgeting.fidget);
        const tapped = send(fidgeting, { type: 'tap', now: fidgeting.clock + 200 });
        assert.equal(tapped.fidget, null);
        assert.notEqual(tapped.phase, 'rest');
        const left = send(fidgeting, at('overview', true, fidgeting.clock));
        assert.equal(left.phase, 'walk');
        assert.equal(left.fidget, null);
    });
});

describe('the cashier, second build: going out', () => {
    test('only from rest at home at the overview, with his moves in, never still: and then 8 to 14 s after he comes to rest', () => {
        const home = homeAtOverview();
        const rested = home.clock;
        let left = -1;
        const out = drive(home, 20, { roll: dice(21), until: (s) => s.phase === 'away', each: (s) => (left = s.phase === 'away' && left < 0 ? s.clock : left) });
        assert.equal(out.phase, 'away');
        assert.ok(out.away);
        assert.ok(left - rested >= cfg.outingFirst[0] - 0.1 && left - rested <= cfg.outingFirst[1] + 0.1, `${(left - rested).toFixed(1)} s`);
        assert.deepEqual(cfg.outingFirst, [8, 14]);
        assert.deepEqual(cfg.outingRest, [12, 22]);

        // Without his second file: never
        const noMoves = drive(settle(send(CASHIER_INITIAL, spawn('overview', true))).state, 120, { roll: dice(2) });
        assert.equal(noMoves.phase, 'rest');
        assert.equal(noMoves.away, null);
        // It failed to load: never
        const failed = drive(send(homeAtOverview(), { type: 'moves', ready: false }), 120, { roll: dice(2) });
        assert.equal(failed.away, null);
        // Still (reduced motion): never, by the timer or by hand
        let still = send(send(send(CASHIER_INITIAL, { type: 'moves', ready: true }), { type: 'mode', still: true }), spawn('overview', true));
        still = send(still, { type: 'outing', id: 'stereo' });
        assert.equal(still.away, null);
        assert.equal(drive(still, 60).away, null);
        // At any other station: never (he is at his post there, as the first build has him)
        for (const station of OTHER_STATIONS) {
            const there = settle(send(send(CASHIER_INITIAL, { type: 'moves', ready: true }), spawn(station, onScreenAt(station)))).state;
            const stayed = drive(there, 60, { roll: dice(6), each: (s) => assert.equal(s.away, null, station) });
            assert.notEqual(stayed.phase, 'away');
            assert.equal(send(stayed, { type: 'outing', id: 'stereo' }).away, null, `${station}: not even by hand`);
        }
        // Asleep: time stops
        const asleep = drive(send(homeAtOverview(), { type: 'freeze' }), 60);
        assert.equal(asleep.away, null);
    });

    test('a whole visit left alone: he goes out, does his stops, comes home, rests 12 to 22 s and goes again, never the same outing twice running', () => {
        const home = homeAtOverview();
        const outings: string[] = [];
        const rests: number[] = [];
        let cameHome = -1;
        let was = home.phase;
        const end = drive(home, 1200, {
            roll: dice(77),
            each: (s) => {
                if (s.phase === 'away' && was !== 'away') {
                    assert.ok(s.away);
                    outings.push(s.away.outing);
                    if (cameHome > 0) rests.push(s.clock - cameHome);
                }
                // Home again, and at rest after his look round
                if (s.phase === 'rest' && was !== 'rest' && outings.length > 0) cameHome = s.clock;
                was = s.phase;
                assert.ok(s.phase === 'rest' || s.phase === 'away' || s.phase === 'stare', s.phase);
                assert.equal(s.station, 'overview');
            },
        });
        assert.ok(outings.length >= 12, `${outings.length} outings in 20 minutes`);
        for (let i = 1; i < outings.length; i++) assert.notEqual(outings[i], outings[i - 1]);
        // Every kind of outing comes up
        assert.deepEqual([...new Set(outings)].sort(), ['couch', 'crate', 'crate+couch', 'stereo', 'stereo+tv', 'tv']);
        // (a fidget or a mutter that is on when the time comes is let finish first: the timer is not started again)
        const slack = CASHIER_MANIFEST.clips.idle.duration + cfg.mutterBubble;
        for (const rest of rests) assert.ok(rest >= cfg.outingRest[0] - 0.1 && rest <= cfg.outingRest[1] + slack + 0.1, `${rest.toFixed(1)} s of rest`);
        assert.ok(rests.filter((rest) => rest <= cfg.outingRest[1] + 0.1).length >= rests.length / 2);
        assert.ok(end.odometer > 50, 'and he has walked');
        // He says nothing aloud by himself out there: no counter line
        assert.equal(end.autoLines, home.autoLines);
    });

    test('he never starts what does not fit in the awake window; with "never" everything fits', () => {
        const home = homeAtOverview();
        // 5 s left: nothing fits, he stays home and keeps looking
        const short = drive(home, 60, { roll: dice(3), awakeLeft: 5 });
        assert.equal(short.phase, 'rest');
        assert.equal(short.away, null);
        assert.ok(short.nextOutingAt !== null && short.nextOutingAt <= short.clock + cfg.outingRetry + 0.1);
        // The window comes back (a touch): out he goes
        const out = drive(short, 30, { roll: dice(3), awakeLeft: 120, until: (s) => s.phase === 'away' });
        assert.equal(out.phase, 'away');
        // 11 s left: only the stereo is near enough to reach and settle at (the two outings that start there)
        const near = new Set<string>();
        for (let seed = 1; seed <= 20; seed++) near.add(drive(home, 40, { roll: dice(seed), awakeLeft: 11, until: (s) => s.phase === 'away' }).away?.outing ?? 'none');
        assert.deepEqual([...near].sort(), ['stereo', 'stereo+tv']);
        // Never: any of the six, over a few seeds
        const picked = new Set<string>();
        for (let seed = 1; seed <= 40; seed++) picked.add(drive(home, 40, { roll: dice(seed), awakeLeft: Infinity, until: (s) => s.phase === 'away' }).away?.outing ?? 'none');
        assert.deepEqual([...picked].sort(), ['couch', 'crate', 'crate+couch', 'stereo', 'stereo+tv', 'tv']);
    });

    test('when the window runs out while he is out he stays where the room can sleep on him: standing calmly at a stop, or seated', () => {
        for (const [outing, mode, clip] of [
            ['tv', 'act', 'look'],
            ['couch', 'seated', 'sitIdle'],
        ] as const) {
            const home = homeAtOverview();
            const started = send(home, { type: 'outing', id: outing, now: home.clock });
            // The window is long enough to get there, then it is gone
            const stuck = drive(started, 120, { roll: dice(8), awakeLeft: (s) => (s.away?.mode === 'walk' && s.away.stop === 0 ? 60 : 0) });
            assert.equal(stuck.phase, 'away');
            assert.equal(stuck.away?.mode, mode);
            assert.ok(stuck.away?.waiting);
            assert.equal(cashierPlay(stuck).clip, clip);
            assert.ok(!cashierMoving(stuck), `${outing}: idle, so the room is free to sleep`);
            // Asleep and awake again with a fresh window: he finishes the outing and is home
            let woke = send(send(stuck, { type: 'freeze' }), { type: 'wake', now: stuck.clock + 600 });
            woke = drive(woke, 60, { roll: dice(8), until: (s) => s.phase !== 'away' });
            assert.notEqual(woke.phase, 'away');
            assert.equal(woke.away, null);
            assert.equal(woke.post, 'room');
            assert.equal(woke.s, 0);
        }
    });

    test('coming home he stands as his next look round will have him, looks round, and rests', () => {
        const home = homeAtOverview();
        const stares = home.stares;
        const started = send(home, { type: 'outing', id: 'stereo', now: home.clock });
        assert.equal(started.away?.homeYaw, ROOM_FEET[stares % 2 === 0 ? 'tv' : 'rack']);
        const back = drive(started, 60, { until: (s) => s.phase !== 'away' });
        assert.equal(back.phase, 'stare');
        assert.equal(back.stares, stares + 1);
        assert.equal(cashierAim(back).feet, started.away?.homeYaw, 'his feet are already where the look round plants them');
        assert.equal(back.s, 0);
        assert.equal(back.post, 'room');
        const rested = settle(back).state;
        assert.equal(rested.phase, 'rest');
        assert.equal(rested.lastOuting, 'stereo');
        assert.equal(rested.outings, 1);
    });

    test('back at the overview after a visit elsewhere the first outing comes at 8 to 14 s again', () => {
        const home = homeAtOverview();
        const after = settle(drive(send(home, { type: 'outing', id: 'stereo', now: home.clock }), 60, { until: (s) => s.phase !== 'away' })).state;
        assert.equal(after.outings, 1);
        const away = settle(send(after, at('rack', false, after.clock + 1))).state;
        const back = settle(send(away, at('overview', true, away.clock + 30))).state;
        assert.equal(back.outings, 0);
        assert.equal(back.nextOutingAt, null);
        const rested = back.clock;
        const out = drive(back, 20, { roll: dice(5), until: (s) => s.phase === 'away' });
        assert.equal(out.phase, 'away');
        assert.ok(out.clock - rested >= cfg.outingFirst[0] - 0.1 && out.clock - rested <= cfg.outingFirst[1] + 0.1);
    });

    test('what the scene draws while he is out: the outing\'s clip, his stance on its line, his head on the TV there', () => {
        const walking = outOn('tv', (s) => s.away?.mode === 'walk' && (s.away?.s ?? 0) > 1);
        assert.equal(cashierPlay(walking).clip, 'stroll');
        assert.equal(cashierPlay(walking).time, undefined, 'the stroll\'s time is the distance\'s');
        assert.ok(cashierWalking(walking));
        assert.equal(cashierStepClip(walking), 'stroll');
        assert.ok(cashierBusy(walking) && cashierMoving(walking));
        const spot = cashierSpot(walking);
        assert.equal(spot[1], 0, 'on the floor');
        assert.ok(spot[0] > CASHIER.roomPost[0] && spot[2] < CASHIER.roomPost[1]);
        const aim = cashierAim(walking);
        assert.equal(aim.lookWeight, 0);
        assert.ok(aim.feet !== null);

        const watching = outOn('tv', (s) => s.away?.mode === 'act' && (s.away?.t ?? 0) > 1);
        assert.equal(cashierPlay(watching).clip, 'look');
        assert.deepEqual([cashierAim(watching).look, cashierAim(watching).lookWeight], ['tv', 1]);
        assert.ok(!cashierMoving(watching), 'the calm look at the TV is idle');
        assert.ok(cashierBusy(watching), 'though he is in the middle of an outing');
        assert.deepEqual(cashierSpot(watching), [2.3, 0, -1.45]);

        const digging = outOn('crate', (s) => s.away?.mode === 'act' && (s.away?.t ?? 0) > 1);
        const play = cashierPlay(digging);
        assert.equal(play.clip, 'dig');
        assert.ok(play.time !== undefined && Math.abs(play.time - (digging.away?.t ?? 0)) < 1e-9);
        assert.equal(play.key, digging.playKey);
        assert.equal(cashierAim(digging).lookWeight, 0, 'the dig keeps its own head');
        // A new clip at a stop is a new key: the scene starts it afresh
        const turning = outOn('crate', (s) => s.away?.mode === 'turn');
        assert.ok(digging.playKey > turning.playKey);
        assert.equal(cashierFade(digging), 1);
    });

    test('a portrait phone: he is put outside the picture, walks in, and is put back behind the counter when he has walked out', () => {
        const home = homeAtOverview(true);
        assert.equal(home.post, 'stand');
        assert.ok(!home.onScreen);
        const effects: CashierEffect[] = [];
        let out = home;
        out = drive(home, 20, { roll: dice(13), until: (s) => s.phase === 'away', each: (_, now) => effects.push(...now) });
        assert.equal(out.phase, 'away');
        assert.ok(out.away?.tight);
        assert.ok(['stereo', 'couch', 'stereo+couch'].includes(out.away?.outing ?? ''));
        assert.deepEqual(effects.filter((effect) => effect === 'snap'), ['snap'], 'placed at once, unseen');
        assert.deepEqual(cashierSpot(out).map((value) => Math.round(value * 100) / 100), [-2.8, 0, -0.9]);
        const back: CashierEffect[] = [];
        const done = drive(out, 90, { roll: dice(13), until: (s) => s.phase !== 'away', each: (_, now) => back.push(...now) });
        assert.equal(done.phase, 'rest');
        assert.equal(done.post, 'stand');
        assert.equal(done.s, CASHIER_PATH_LENGTH);
        assert.ok(back.includes('snap'));
        assert.equal(done.away, null);
        // …and the wide outings are not his
        assert.equal(send(home, { type: 'outing', id: 'tv' }).away?.outing, 'stereo');
    });
});

describe('the cashier, second build: the visitor interrupts an outing', () => {
    /** Moments of an outing: each wander mode, near home and far */
    const moments: Array<[string, OutingId, (s: CashierState) => boolean, 'walk' | 'cut']> = [
        ['setting off, 1 m out', 'stereo', (s) => s.away?.mode === 'walk' && s.away.stop === 0 && s.away.s >= 1, 'walk'],
        ['1.5 m out', 'tv', (s) => s.away?.mode === 'walk' && s.away.stop === 0 && s.away.s >= 1.5, 'walk'],
        ['1.7 m out', 'tv', (s) => s.away?.mode === 'walk' && s.away.stop === 0 && s.away.s >= 1.7, 'cut'],
        ['3 m out', 'stereo', (s) => s.away?.mode === 'walk' && s.away.stop === 0 && s.away.s >= 3, 'cut'],
        ['turning at a stop', 'stereo', (s) => s.away?.mode === 'turn', 'cut'],
        ['grooving', 'stereo', (s) => s.away?.mode === 'act' && s.away.t > 1, 'cut'],
        ['between two stops', 'stereo+tv', (s) => s.away?.mode === 'walk' && s.away.stop === 1 && s.away.s > 0.5, 'cut'],
        ['digging', 'crate', (s) => s.away?.mode === 'act' && s.away.t > 2, 'cut'],
        ['sitting down', 'couch', (s) => s.away?.mode === 'sitDown' && s.away.t > 1, 'cut'],
        ['seated', 'couch', (s) => s.away?.mode === 'seated' && s.away.t > 2, 'cut'],
        ['getting up', 'couch', (s) => s.away?.mode === 'standUp' && s.away.t > 1, 'cut'],
        ['on his way home, far', 'stereo', (s) => s.away !== null && s.away.stop >= s.away.stops.length && s.away.s > 0.5, 'cut'],
        ['on his way home, 1.2 m to go', 'stereo', (s) => s.away !== null && s.away.stop >= s.away.stops.length && s.away.s > 2.85, 'walk'],
    ];

    test('leaving the overview with him out: he walks home within 1.6 m of path, and is cut home otherwise (always for the rack and the accessories, whose cameras fly over his way home), at every station and every moment', () => {
        assert.equal(cfg.nearHome, 1.6);
        for (const [what, outing, when, near] of moments) {
            const out = outOn(outing, when);
            for (const station of OTHER_STATIONS) {
                const expected = station === 'rack' || station === 'accessories' ? 'cut' : near;
                const effects: CashierEffect[] = [];
                // (the line he greeted the room with is past its two minutes: inside them the first build has him gesture instead)
                const left = send({ ...out, lastLineAt: out.clock - 200 }, at(station, onScreenAt(station), out.clock + 0.01), effects);
                const label = `${what}, to ${station}`;
                if (expected === 'walk') {
                    assert.equal(left.phase, 'away', label);
                    assert.ok(left.away?.fast, `${label}: briskly`);
                    assert.equal(cashierPlay(left).clip, 'walk', label);
                    assert.equal(cashierStepClip(left), 'walk', label);
                    assert.ok((left.away?.stop ?? 0) >= (left.away?.stops.length ?? 9), `${label}: on his way home`);
                    assert.ok(!effects.includes('snap'), label);
                } else {
                    assert.equal(left.phase, 'cut', label);
                    assert.equal(left.cutTo, 'room', label);
                    assert.ok(left.away, `${label}: still where he was while he fades out`);
                }
                // Either way: he is where the first build has him for that station, at rest, within 12 s
                const said: CashierEffect[] = [];
                const end = drive(left, 14, { until: (s) => s.phase === 'rest', each: (_, now) => said.push(...now) });
                assert.equal(end.phase, 'rest', label);
                assert.equal(end.away, null, label);
                assert.equal(end.post, station === 'shelf' ? 'stand' : 'room', label);
                assert.equal(end.s, station === 'shelf' ? CASHIER_PATH_LENGTH : 0, label);
                // At New releases he walks up and says the counter line, exactly as the first build
                assert.equal(count(said, 'say'), station === 'shelf' ? 1 : 0, label);
                if (station === 'shelf') assert.deepEqual(cashierSaying({ ...end, bubble: true, spoken: null }), { text: CASHIER_LINE, announce: true });
            }
        }
    });

    test('a cut: 0.18 s out where he is, placed at home in one go, 0.22 s in, then the first build\'s routine', () => {
        assert.deepEqual([cfg.cutOut, cfg.cutIn], [0.18, 0.22]);
        const out = outOn('couch', (s) => s.away?.mode === 'seated' && s.away.t > 2);
        const there = cashierSpot(out);
        const effects: CashierEffect[] = [];
        let state = send(out, at('rack', false, out.clock + 0.01), effects);
        assert.equal(state.phase, 'cut');
        assert.equal(cashierFade(state), 1);
        assert.ok(cashierBusy(state) && cashierMoving(state), 'a cut is a move: the room waits for it');
        assert.ok(!cashierTappable(state));
        // Fading out: still seated on the couch
        const fades: number[] = [];
        let swapped = -1;
        for (let t = 0; t < 0.6; t += 1 / 120) {
            const now: CashierEffect[] = [];
            const before = state;
            state = send(state, { type: 'tick', dt: 1 / 120 }, now);
            if (state.phase !== 'cut') break;
            fades.push(cashierFade(state));
            if (now.includes('snap')) {
                swapped = state.t;
                assert.ok(cashierFade(before) < 0.06, 'he is gone when he is moved');
                assert.deepEqual(cashierSpot(before), there);
                assert.deepEqual(cashierSpot(state), [CASHIER.roomPost[0], 0, CASHIER.roomPost[1]]);
                assert.equal(state.away, null);
            }
            if (state.away) assert.equal(cashierPlay(state).clip, 'sitIdle', 'he fades out as he was');
        }
        assert.ok(Math.abs(swapped - cfg.cutOut) < 0.01, `moved at ${swapped.toFixed(3)} s`);
        assert.ok(Math.min(...fades) < 0.05);
        // Out, then in: down and up once
        const lowest = fades.indexOf(Math.min(...fades));
        for (let i = 1; i <= lowest; i++) assert.ok(fades[i] <= fades[i - 1] + 1e-9);
        for (let i = lowest + 1; i < fades.length; i++) assert.ok(fades[i] >= fades[i - 1] - 1e-9);
        assert.equal(state.phase, 'rest');
        assert.equal(cashierFade(state), 1);
        assert.ok(state.clock - out.clock < cfg.cutOut + cfg.cutIn + 0.05);
    });

    test('a station change in the middle of a cut lets it finish, then he goes where the last station wants him', () => {
        const out = outOn('stereo', (s) => s.away?.mode === 'act' && s.away.t > 1);
        let state = send({ ...out, lastLineAt: out.clock - 200 }, at('rack', false, out.clock + 0.01));
        state = drive(state, 0.1);
        assert.equal(state.phase, 'cut');
        state = send(state, at('shelf', true, state.clock));
        assert.equal(state.phase, 'cut');
        const said: CashierEffect[] = [];
        state = drive(state, 14, { until: (s) => s.phase === 'rest', each: (_, now) => said.push(...now) });
        assert.equal(state.post, 'stand');
        assert.equal(count(said, 'say'), 1);
        // …and back to the overview mid-cut: he lands at home and rests, then goes out again later
        let again = send(out, at('rack', false, out.clock + 0.01));
        again = send(drive(again, 0.1), at('overview', true, again.clock + 0.1));
        again = drive(again, 6, { until: (s) => s.phase === 'rest' });
        assert.equal(again.phase, 'rest');
        assert.equal(again.post, 'room');
        assert.equal(drive(again, 30, { roll: dice(3), until: (s) => s.phase === 'away' }).phase, 'away');
    });

    test('walking home because the visitor left: he arrives at the walk\'s pace and the first build takes over; back at the overview meanwhile, he just comes home', () => {
        const out = outOn('stereo', (s) => s.away?.mode === 'walk' && (s.away?.s ?? 0) >= 1.2);
        const left = send(out, at('tv', false, out.clock + 0.01));
        assert.ok(left.away?.fast);
        // 1.2 m at 0.99 m/s, with the turn round and the easing: under 3.5 s
        let seconds = 0;
        const home = drive(left, 6, { until: (s) => s.phase !== 'away', each: () => (seconds += 1 / 30) });
        assert.equal(home.away, null);
        assert.ok(seconds < 3.5, `${seconds.toFixed(2)} s`);
        assert.equal(home.post, 'room');
        // The visitor comes back while he walks: nothing changes, he arrives and rests
        const back = send(drive(left, 0.5), at('overview', true, left.clock + 0.5));
        assert.equal(back.phase, 'away');
        assert.ok(back.away?.fast);
        const rested = settle(drive(back, 6, { until: (s) => s.phase !== 'away' })).state;
        assert.equal(rested.phase, 'rest');
        assert.equal(rested.post, 'room');
    });

    test('at the overview nothing the visitor does stops him: a touch only resets the mutters\' slow-down', () => {
        const out = outOn('couch', (s) => s.away?.mode === 'seated' && s.away.t > 2);
        const touched = send({ ...out, mutterCount: 3 }, { type: 'input', now: out.clock });
        assert.equal(touched.mutterCount, 0);
        assert.deepEqual(touched.away, out.away);
        // The overview told again (a resize, the picture's rule changing) changes nothing
        const same = send(out, at('overview', true, out.clock + 1));
        assert.deepEqual(same.away, out.away);
        assert.equal(same.phase, 'away');
        // A nudge is for rest only
        assert.deepEqual(send(out, { type: 'nudge', roll: 0.5, now: out.clock }).away, out.away);
    });

    test('a tap while he is out (the map button, the keyboard): the counter line from where he is, and he carries on; his 3D box lets pointer taps through (CASHIER_TAP_AWAY off)', () => {
        assert.equal(CASHIER_TAP_AWAY, false);
        for (const [what, outing, when] of moments.filter(([, , , kind]) => kind === 'cut')) {
            const out = outOn(outing, when);
            assert.ok(!cashierTappable(out), what);
            const effects: CashierEffect[] = [];
            const tapped = send(out, { type: 'tap', now: out.clock + 0.01 }, effects);
            assert.deepEqual(effects, ['say'], what);
            assert.deepEqual(cashierSaying(tapped), { text: CASHIER_LINE, announce: true }, what);
            // The outing itself is untouched: same place, same step, and it ends as it would have
            assert.deepEqual(tapped.away, out.away, what);
            assert.equal(tapped.phase, 'away', what);
            // He turns his head to the visitor while he speaks, as far as a neck goes: his feet do not move
            const aim = cashierAim(tapped);
            assert.deepEqual([aim.look, aim.lookWeight], ['camera', 1], what);
            assert.equal(aim.feet, cashierAim(out).feet, what);
            // A second tap while the line is up says nothing more
            const again: CashierEffect[] = [];
            send(tapped, { type: 'tap', now: tapped.clock + 0.5 }, again);
            assert.deepEqual(again, [], what);
            // The bubble comes down after its 4.5 s and he is still out, or home by his own road
            const later = drive(tapped, cfg.bubble + 0.2);
            assert.ok(!later.bubble, what);
            assert.notEqual(later.phase, 'cut', what);
        }
        // A mutter that is up gives way to the line
        const muttering = send(outOn('stereo', (s) => s.away?.mode === 'act' && s.away.t > 1), { type: 'mutter', roll: 0.2, force: true });
        assert.equal(cashierSaying(muttering)?.announce, false);
        const effects: CashierEffect[] = [];
        const tapped = send(muttering, { type: 'tap', now: muttering.clock + 1 }, effects);
        assert.deepEqual(effects, ['hush', 'say']);
        assert.equal(cashierSaying(tapped)?.text, CASHIER_LINE);
    });

    test('a tap in the middle of a cut waits: he says the line once he is home', () => {
        const out = outOn('stereo', (s) => s.away?.mode === 'act' && s.away.t > 1);
        let state = drive(send(out, at('rack', false, out.clock + 0.01)), 0.1);
        const tapped: CashierEffect[] = [];
        state = send(state, { type: 'tap', now: state.clock }, tapped);
        assert.equal(tapped.length, 0);
        assert.ok(state.pendingTap);
        const effects: CashierEffect[] = [];
        state = drive(state, 10, { until: (s) => s.phase === 'rest', each: (_, now) => effects.push(...now) });
        assert.equal(count(effects, 'say'), 1);
        assert.ok(!state.pendingTap);
        assert.equal(state.post, 'room');
    });

    test('asleep at any moment of an outing and awake again: it ends exactly as an outing that never slept', () => {
        for (const outing of ['stereo', 'tv', 'couch', 'crate+couch'] as const) {
            const home = homeAtOverview();
            const started = send(home, { type: 'outing', id: outing, now: home.clock });
            const through = drive(started, 120, { roll: dice(31), until: (s) => s.phase !== 'away' });
            assert.equal(through.away, null);
            const ticksToEnd = Math.round((through.clock - started.clock) * 30);
            // Freeze at a spread of ticks (every 37th), sleep an hour, wake, finish
            for (let at_ = 5; at_ < ticksToEnd; at_ += 37) {
                const roll = dice(31);
                let state = started;
                for (let i = 0; i < at_; i++) state = send(state, { type: 'tick', dt: 1 / 30, roll: roll(), awakeLeft: Infinity });
                const frozen = send(state, { type: 'freeze' });
                assert.ok(frozen.frozen);
                // Asleep, ticks do nothing
                assert.deepEqual(send(frozen, { type: 'tick', dt: 1, roll: 0.3 }), frozen);
                assert.ok(!cashierBusy(frozen) && !cashierMoving(frozen), 'asleep he asks for nothing');
                state = send(frozen, { type: 'wake', now: frozen.clock + 3600 });
                assert.deepEqual(state.away, frozen.away, `${outing} tick ${at_}: he wakes exactly where he froze`);
                for (let i = at_; i < ticksToEnd; i++) state = send(state, { type: 'tick', dt: 1 / 30, roll: roll(), awakeLeft: Infinity });
                assert.equal(state.phase, through.phase, `${outing} tick ${at_}`);
                assert.equal(state.away, null);
                assert.equal(state.post, through.post);
                assert.ok(Math.abs(state.odometer - through.odometer) < 1e-9, `${outing} tick ${at_}: the same distance walked`);
                assert.equal(state.stares, through.stares);
            }
        }
    });

    test('the visitor left the overview while the room was asleep: on waking he is walked or cut home as if they had just left', () => {
        const out = outOn('tv', (s) => s.away?.mode === 'act' && s.away.t > 1);
        let state = send(out, { type: 'freeze' });
        state = send(state, at('stereo', false, out.clock + 5));
        assert.equal(state.phase, 'away', 'asleep, nothing moves');
        const effects: CashierEffect[] = [];
        state = send(state, { type: 'wake', now: out.clock + 6 }, effects);
        assert.equal(state.phase, 'cut');
        const end = drive(state, 6, { until: (s) => s.phase === 'rest' });
        assert.equal(end.post, 'room');
        assert.equal(end.away, null);
    });

    test('a tap that wakes the room with him out: the line, and the outing carries on', () => {
        const out = outOn('couch', (s) => s.away?.mode === 'seated' && s.away.t > 2);
        let state = send(out, { type: 'freeze' });
        state = send(state, { type: 'tap', now: out.clock + 50 });
        assert.ok(state.pendingTap);
        const effects: CashierEffect[] = [];
        state = send(state, { type: 'wake', now: out.clock + 50 }, effects);
        assert.deepEqual(effects, ['say']);
        assert.ok(!state.pendingTap);
        assert.deepEqual(state.away, out.away);
    });

    test('reduced motion in the middle of an outing: he is home at once, still, and never leaves again', () => {
        for (const [what, outing, when] of moments) {
            const out = outOn(outing, when);
            const effects: CashierEffect[] = [];
            const still = send(out, { type: 'mode', still: true }, effects);
            assert.ok(still.still, what);
            assert.equal(still.phase, 'rest', what);
            assert.equal(still.away, null, what);
            assert.equal(still.post, 'room', what);
            assert.equal(still.s, 0, what);
            assert.ok(effects.includes('pose'), what);
            assert.ok(!cashierBusy(still) && !cashierMoving(still), what);
            assert.equal(cashierFade(still), 1, what);
            // Nothing ticks for him, and nothing takes him out
            assert.deepEqual(send(still, { type: 'tick', dt: 1, roll: 0.2 }), still, what);
            assert.equal(send(still, { type: 'outing', id: 'stereo' }).away, null, what);
        }
        // …and in the middle of a cut
        const cutting = drive(send(outOn('stereo', (s) => s.away?.mode === 'act' && s.away.t > 1), at('rack', false, 999)), 0.1);
        assert.equal(cutting.phase, 'cut');
        const still = send(cutting, { type: 'mode', still: true });
        assert.equal(still.phase, 'rest');
        assert.equal(still.away, null);
        assert.equal(cashierFade(still), 1);
    });

    test('a portrait phone turned sideways (or back) with him out: he is cut to that screen\'s home', () => {
        const out = outOn('stereo', (s) => s.away?.mode === 'act' && s.away.t > 1, { tight: true });
        assert.ok(out.away?.tight);
        const sideways = send(out, { type: 'station', station: 'overview', onScreen: true, tight: false, now: out.clock + 0.01 });
        assert.equal(sideways.phase, 'cut');
        assert.equal(sideways.cutTo, 'room');
        const end = drive(sideways, 12, { until: (s) => s.phase === 'rest' });
        assert.equal(end.post, 'room');
        // A portrait phone leaving the overview: cut to the stand, whatever the distance
        const walking = outOn('stereo', (s) => s.away?.mode === 'walk' && (s.away?.s ?? 0) > 0.2, { tight: true });
        const left = send(walking, { type: 'station', station: 'shelf', onScreen: true, tight: true, now: walking.clock + 0.01 });
        assert.equal(left.phase, 'cut');
        assert.equal(left.cutTo, 'stand');
        const stand = drive(left, 12, { until: (s) => s.phase === 'rest' });
        assert.equal(stand.post, 'stand');
        assert.equal(stand.s, CASHIER_PATH_LENGTH);
    });

    test('near the end of the awake window: no mutter the room\'s sleep would cut off, and no fidget still under way when it ends (code review, second build)', () => {
        const home = homeAtOverview();
        // A mutter overdue at home, at rest, in the picture: said with time in hand, not with less than its bubble left
        const due = { ...home, mutterAt: home.clock - 1, mutterCount: 0, lineQuietAt: -Infinity, stationAt: -Infinity, t: 60, nextOutingAt: Infinity, fidgetAt: Infinity };
        const tick = (state: CashierState, awakeLeft: number) => {
            const effects: CashierEffect[] = [];
            return { state: send(state, { type: 'tick', dt: 1 / 30, roll: 0.3, awakeLeft, seen: true }, effects), effects };
        };
        assert.ok(tick(due, CASHIER_CONFIG.mutterBubble + 1).effects.includes('mutter'));
        assert.ok(!tick(due, CASHIER_CONFIG.mutterBubble - 0.1).effects.includes('mutter'));
        assert.ok(!tick(due, 0).effects.includes('mutter'));
        // A fidget due: started only if it ends inside the window (the big look over his shoulders is the longest)
        const fidgety = { ...due, mutterAt: Infinity, fidgetAt: home.clock - 1, lastFidget: null };
        const longest = Math.max(CASHIER_MANIFEST.clips.idle.duration, CASHIER_MOVES.clips.shrug.duration);
        assert.ok(tick(fidgety, longest + 1).state.fidget !== null);
        const short = tick(fidgety, Math.min(CASHIER_MANIFEST.clips.idle.duration, CASHIER_MOVES.clips.shrug.duration) - 0.1).state;
        assert.equal(short.fidget, null);
        // …and he looks again later rather than forgetting which fidget came last
        assert.ok(short.fidgetAt !== null && short.fidgetAt > fidgety.clock);
        assert.equal(short.lastFidget, null);
    });

    test('his mutters out there: only what suits the place, never while he turns, sits down or gets up, and none the moment he is cut', () => {
        const home = homeAtOverview();
        const said: Array<{ index: number; mode: string; stop: string | null }> = [];
        let state = send(home, { type: 'outing', id: 'crate+couch', now: home.clock });
        // (overdue the whole way round, so that he mutters as often as the rules let him)
        for (let i = 0; i < 30 * 90 && state.phase === 'away'; i++) {
            const effects: CashierEffect[] = [];
            const before = state;
            state = send({ ...state, mutterAt: state.clock - 1, mutterCount: 0 }, { type: 'tick', dt: 1 / 30, roll: (i * 0.6180339) % 1, awakeLeft: Infinity }, effects);
            if (effects.includes('mutter')) {
                // (where he is once the tick is done: a mutter may come on the tick he sits down or sets off)
                const away = state.away;
                assert.ok(away && state.spoken !== null);
                said.push({ index: state.spoken, mode: away.mode, stop: away.mode === 'walk' ? null : (away.stops[away.stop] ?? null) });
                // One bubble at a time: the last one came down first (in this test the next is always overdue, so it may be the same tick)
                if (before.bubble) assert.deepEqual(effects, ['hush', 'mutter']);
            }
        }
        assert.ok(said.length >= 6, `${said.length} mutters`);
        for (let i = 1; i < said.length; i++) assert.notEqual(said[i].index, said[i - 1].index);
        for (const { index, mode, stop } of said) {
            assert.ok(!['turn', 'sitDown', 'standUp'].includes(mode), mode);
            const allowed = mode === 'walk' ? [0, 1, 2, 6] : stop === 'crate' ? [0, 2, 5, 6] : [0, 1, 2, 3, 6];
            assert.ok(allowed.includes(index), `${CASHIER_MUTTERS[index]} while ${mode} at ${stop}`);
        }
        assert.ok(said.some(({ mode }) => mode === 'walk') && said.some(({ mode }) => mode === 'seated'));
        // Cut with a mutter up: the bubble goes with him
        const muttering = send(outOn('stereo', (s) => s.away?.mode === 'act' && s.away.t > 1), { type: 'mutter', roll: 0.2, force: true });
        const effects: CashierEffect[] = [];
        const left = send(muttering, at('rack', false, muttering.clock + 1), effects);
        assert.deepEqual(effects, ['hush']);
        assert.ok(!left.bubble);
    });
});
