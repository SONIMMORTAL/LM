import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
    CASHIER_CONFIG,
    CASHIER_INITIAL,
    cashierAim,
    cashierSaying,
    stepCashier,
    type CashierEffect,
    type CashierEvent,
    type CashierState,
} from '../src/lib/room/cashier.ts';
import { CASHIER_ANNOUNCEMENT, CASHIER_LABEL, CASHIER_LINE } from '../src/lib/room/cashier/line.ts';
import { CASHIER_MUTTERS, MUTTERS_AT, pickMutter, type MutterPlace } from '../src/lib/room/cashier/mutters.ts';
import type { StationId } from '../src/lib/room/stations.ts';

const cfg = CASHIER_CONFIG;
const STEP = 1 / 30;
const ROOT = path.resolve(import.meta.dirname, '..');

/** The owner's lines, typed out here a second time on purpose: the test is that the module says these, character for character */
const OWNERS_COUNTER_LINE = 'You buying something, or you just wasting my time?';
const OWNERS_POOL = [
    'God is good all the time.',
    'I wonder what time Skinnymayne gon get here...',
    "Dang, I'm hungry...",
    'Somebody turn that TV up.',
    'I been standing here all day.',
    "Don't touch the records with greasy fingers.",
    'Loudest Loaf out now. Just saying.',
];

function send(state: CashierState, event: CashierEvent, effects: CashierEffect[] = []): CashierState {
    const step = stepCashier(state, event);
    effects.push(...step.effects);
    return step.state;
}

/** A seeded source of rolls */
function dice(seed: number): () => number {
    let value = seed;
    return () => {
        value = (value * 1664525 + 1013904223) % 4294967296;
        return value / 4294967296;
    };
}

interface Heard {
    state: CashierState;
    effects: CashierEffect[];
    /** Every mutter said: its index and the clock when it came */
    said: Array<{ index: number; at: number; place: string }>;
}

/** Tick for `seconds`, noting every mutter */
function listen(from: CashierState, seconds: number, options: { roll?: () => number; seen?: boolean; awakeLeft?: number } = {}): Heard {
    const roll = options.roll ?? dice(11);
    const heard: Heard = { state: from, effects: [], said: [] };
    for (let t = 0; t < seconds - 1e-9; t += STEP) {
        const effects: CashierEffect[] = [];
        heard.state = send(heard.state, { type: 'tick', dt: STEP, roll: roll(), seen: options.seen, awakeLeft: options.awakeLeft ?? Infinity }, effects);
        if (effects.includes('mutter')) {
            assert.ok(heard.state.spoken !== null);
            heard.said.push({ index: heard.state.spoken, at: heard.state.clock, place: heard.state.away ? heard.state.away.mode : heard.state.post });
        }
        heard.effects.push(...effects);
    }
    return heard;
}

const spawn = (station: StationId, onScreen: boolean, now = 0): CashierEvent => ({ type: 'spawn', station, onScreen, now });

/** At rest at his room post at the overview, greeted, his glance at the room done */
function atHome(): CashierState {
    let state = send(CASHIER_INITIAL, spawn('overview', true));
    for (let t = 0; t < 12 && state.phase !== 'rest'; t += STEP) state = send(state, { type: 'tick', dt: STEP, roll: 0.5 });
    assert.equal(state.phase, 'rest');
    assert.equal(state.post, 'room');
    return state;
}

describe("the cashier's lines: the owner's words", () => {
    test('the counter line and the seven others, character for character', () => {
        assert.equal(CASHIER_LINE, OWNERS_COUNTER_LINE);
        assert.deepEqual([...CASHIER_MUTTERS], OWNERS_POOL);
        assert.equal(CASHIER_MUTTERS.length, 7);
    });

    test('every pool line is exactly one of the seven, each once, and the counter line is never in the pool', () => {
        for (const line of CASHIER_MUTTERS) assert.equal(OWNERS_POOL.filter((owned) => owned === line).length, 1, line);
        assert.equal(new Set<string>(CASHIER_MUTTERS).size, 7);
        assert.ok(!(CASHIER_MUTTERS as readonly string[]).includes(CASHIER_LINE));
        // No look-alike either: nothing in the pool starts as the counter line does
        for (const line of CASHIER_MUTTERS) assert.ok(!line.startsWith('You buying'));
    });

    test('the counter line lives in cashier/line, the mutters in cashier/mutters, and nowhere else in the source', () => {
        const counter: string[] = [];
        const pool: string[] = [];
        const walk = (dir: string) => {
            for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
                const file = path.join(dir, entry.name);
                if (entry.isDirectory()) walk(file);
                else if (/\.tsx?$/.test(entry.name)) {
                    const source = fs.readFileSync(file, 'utf8');
                    if (source.includes(OWNERS_COUNTER_LINE)) counter.push(path.relative(ROOT, file));
                    if (OWNERS_POOL.some((line) => source.includes(line))) pool.push(path.relative(ROOT, file));
                }
            }
        };
        walk(path.join(ROOT, 'src'));
        assert.deepEqual(counter, ['src/lib/room/cashier/line.ts']);
        assert.deepEqual(pool, ['src/lib/room/cashier/mutters.ts']);
    });

    test('the mutters are not in the room\'s first download: only his lazy routine imports cashier/mutters', () => {
        const importers: string[] = [];
        const walk = (dir: string) => {
            for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
                const file = path.join(dir, entry.name);
                if (entry.isDirectory()) walk(file);
                else if (/\.tsx?$/.test(entry.name) && /from ["'][^"']*cashier\/mutters(\.ts)?["']/.test(fs.readFileSync(file, 'utf8'))) importers.push(path.relative(ROOT, file));
            }
        };
        walk(path.join(ROOT, 'src'));
        assert.deepEqual(importers, ['src/lib/room/cashier.ts']);
        assert.ok(!/cashier\/mutters/.test(fs.readFileSync(path.join(ROOT, 'src/lib/room/cashier/line.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')), 'line.ts does not re-export the mutters');
    });

    test('every mutter is shorter than the counter line: the balloon is never larger than the one fitted to every screen', () => {
        for (const line of CASHIER_MUTTERS) assert.ok(line.length < CASHIER_LINE.length, line);
        assert.equal(Math.max(...CASHIER_MUTTERS.map((line) => line.length)), 46);
    });

    test('which lines suit where: the plan\'s lists', () => {
        assert.deepEqual(MUTTERS_AT, {
            stand: [0, 1, 2, 4, 5, 6],
            room: [0, 1, 2, 3, 4, 5, 6],
            walking: [0, 1, 2, 6],
            stereo: [0, 1, 2, 6],
            tv: [0, 1, 2, 3],
            crate: [0, 2, 5, 6],
            couch: [0, 1, 2, 3, 6],
        });
        const places = Object.keys(MUTTERS_AT) as MutterPlace[];
        // Every line can be said somewhere, every index is one of the seven, and no list can be emptied by leaving one out
        for (let index = 0; index < 7; index++) assert.ok(places.some((place) => MUTTERS_AT[place].includes(index)), CASHIER_MUTTERS[index]);
        for (const place of places) {
            assert.ok(MUTTERS_AT[place].length >= 4, place);
            assert.equal(new Set(MUTTERS_AT[place]).size, MUTTERS_AT[place].length, place);
            for (const index of MUTTERS_AT[place]) assert.ok(Number.isInteger(index) && index >= 0 && index < 7);
        }
        // "I been standing here all day." only standing at the counter; the TV one only facing the TV; the records one only by records
        assert.deepEqual(places.filter((place) => MUTTERS_AT[place].includes(4)), ['stand', 'room']);
        assert.deepEqual(places.filter((place) => MUTTERS_AT[place].includes(3)), ['room', 'tv', 'couch']);
        assert.deepEqual(places.filter((place) => MUTTERS_AT[place].includes(5)), ['stand', 'room', 'crate']);
    });
});

describe("the cashier's lines: the picker", () => {
    test('over 10,000 seeded rolls at every place: never the same twice in a row, only that place\'s lines, and every one of them comes up', () => {
        for (const place of Object.keys(MUTTERS_AT) as MutterPlace[]) {
            const roll = dice(place.length * 977 + 3);
            let last: number | null = null;
            const counts = new Map<number, number>();
            for (let i = 0; i < 10_000; i++) {
                const next = pickMutter(roll(), last, place);
                assert.notEqual(next, last, `${place}: the same line twice in a row`);
                assert.ok(MUTTERS_AT[place].includes(next), `${place}: ${next}`);
                counts.set(next, (counts.get(next) ?? 0) + 1);
                last = next;
            }
            assert.deepEqual([...counts.keys()].sort(), [...MUTTERS_AT[place]].sort(), place);
            // …about evenly
            for (const [index, count] of counts) assert.ok(count > (10_000 / MUTTERS_AT[place].length) * 0.8, `${place} ${index}: ${count}`);
        }
    });

    test('the roll is the choice: its ends and beyond them are safe', () => {
        assert.equal(pickMutter(0, null, 'room'), 0);
        assert.equal(pickMutter(0.999999, null, 'room'), 6);
        assert.equal(pickMutter(1, null, 'room'), 6);
        assert.equal(pickMutter(-1, null, 'room'), 0);
        assert.equal(pickMutter(0, 0, 'room'), 1);
        assert.equal(pickMutter(0.999999, 6, 'room'), 5);
        // A last line that this place never says leaves the whole list
        assert.equal(pickMutter(0.999999, 4, 'tv'), 3);
        // The same roll, the same line: the randomness is all in the roll
        for (let i = 0; i < 20; i++) assert.equal(pickMutter(i / 20, 2, 'couch'), pickMutter(i / 20, 2, 'couch'));
    });

    test('moving from place to place he still never repeats himself', () => {
        const roll = dice(5);
        const places = Object.keys(MUTTERS_AT) as MutterPlace[];
        let last: number | null = null;
        for (let i = 0; i < 5000; i++) {
            const place = places[Math.floor(roll() * places.length)];
            const next = pickMutter(roll(), last, place);
            assert.notEqual(next, last);
            last = next;
        }
    });
});

describe("the cashier's lines: when he mutters", () => {
    test('left alone in the picture he mutters now and then: 4 s in the bubble, never the same twice running, never the counter line', () => {
        const effects: CashierEffect[] = [];
        // (his moves are not in: he stays home, so every one of these is said from his room post)
        const heard = listen(atHome(), 400, { roll: dice(3) });
        effects.push(...heard.effects);
        assert.ok(heard.said.length >= 5, `${heard.said.length} mutters in 400 s`);
        for (let i = 1; i < heard.said.length; i++) assert.notEqual(heard.said[i].index, heard.said[i - 1].index);
        for (const { index } of heard.said) assert.ok(MUTTERS_AT.room.includes(index));
        // No counter line among them: he says that for a visitor, not to himself
        assert.equal(heard.effects.filter((effect) => effect === 'say').length, 0);
        // Each bubble comes down again: as many hushes as mutters (give or take the one that may be up at the end)
        const hushes = heard.effects.filter((effect) => effect === 'hush').length;
        assert.ok(hushes === heard.said.length || hushes === heard.said.length - 1);
        assert.equal(cfg.mutterBubble, 4);
        assert.ok(cfg.mutterBubble < cfg.bubble);
    });

    test('a mutter stays up 4 s and is read to nobody; the counter line is announced as before', () => {
        let state = atHome();
        const effects: CashierEffect[] = [];
        state = send(state, { type: 'mutter', roll: 0.5, force: true, index: 2, now: state.clock }, effects);
        assert.deepEqual(effects, ['mutter']);
        assert.ok(state.bubble);
        assert.deepEqual(cashierSaying(state), { text: "Dang, I'm hungry...", announce: false });
        // 3.9 s on it is still up; at 4 it is gone
        const during: CashierEffect[] = [];
        for (let t = 0; t < 3.9; t += STEP) state = send(state, { type: 'tick', dt: STEP, roll: 0.5 }, during);
        assert.ok(state.bubble);
        assert.deepEqual(during, []);
        for (let t = 0; t < 0.2; t += STEP) state = send(state, { type: 'tick', dt: STEP, roll: 0.5 }, during);
        assert.ok(!state.bubble);
        assert.deepEqual(during, ['hush']);
        assert.equal(cashierSaying(state), null);

        // The counter line: announced, in the same words as ever
        const tapped: CashierEffect[] = [];
        let line = send(state, { type: 'tap', now: state.clock + 30 }, tapped);
        for (let t = 0; t < 6 && !line.bubble; t += STEP) line = send(line, { type: 'tick', dt: STEP, roll: 0.5 }, tapped);
        assert.deepEqual(cashierSaying(line), { text: CASHIER_LINE, announce: true });
        assert.equal(CASHIER_ANNOUNCEMENT, `${CASHIER_LABEL}: "${CASHIER_LINE}"`);
        // Every mutter, by its index
        for (let index = 0; index < 7; index++) {
            const said = send(atHome(), { type: 'mutter', roll: 0, force: true, index });
            assert.deepEqual(cashierSaying(said), { text: OWNERS_POOL[index], announce: false });
        }
    });

    test('the store announces only what it is told to: a mutter writes the bubble and leaves the live region alone', () => {
        // (the store is not importable here: it needs the browser. Its two lines are read as text)
        const store = fs.readFileSync(path.join(ROOT, 'src/components/room/store.ts'), 'utf8');
        assert.match(store, /cashierSpeak: \(text = CASHIER_LINE, announce = true\) =>/);
        assert.match(store, /cashier: \{ \.\.\.state\.cashier, bubble: true, line: text \}/);
        assert.match(store, /\.\.\.\(announce \? \{ announcement: /);
        const scene = fs.readFileSync(path.join(ROOT, 'src/components/room/scene/Cashier.tsx'), 'utf8');
        assert.match(scene, /store\.cashierSpeak\(saying\.text, saying\.announce\)/);
        // The balloon itself is hidden from screen readers, as it was
        const bubble = fs.readFileSync(path.join(ROOT, 'src/components/room/hud/CashierBubble.tsx'), 'utf8');
        assert.match(bubble, /aria-hidden/);
        assert.ok(!bubble.includes('CASHIER_LINE'), 'the balloon shows the store\'s line, not the constant');
    });

    test('never with a bubble up, out of the picture, asleep, or in the middle of the counter routine', () => {
        const home = atHome();
        // Out of the picture: 400 s of nothing
        assert.equal(listen(home, 400, { seen: false }).said.length, 0);
        // Asleep: time stops, nothing is said
        const asleep = send(home, { type: 'freeze' });
        assert.equal(listen(asleep, 400).said.length, 0);
        // A bubble up (the counter line): no mutter over it, and none for 6 s after it goes
        const effects: CashierEffect[] = [];
        let state = send(home, { type: 'tap', now: home.clock + 200 }, effects);
        // (a mutter is long overdue by now)
        state = { ...state, mutterAt: state.clock - 100 };
        let wentAt = -1;
        let first = -1;
        for (let t = 0; t < 40 && first < 0; t += STEP) {
            const now: CashierEffect[] = [];
            const before = state;
            state = send(state, { type: 'tick', dt: STEP, roll: 0.4 }, now);
            if (before.bubble && before.spoken === null && !state.bubble) wentAt = state.clock;
            if (now.includes('mutter')) {
                first = state.clock;
                assert.ok(!before.bubble, 'no mutter while a bubble is up');
                assert.equal(before.phase, 'rest', 'only from rest');
            }
        }
        assert.ok(wentAt > 0 && first > 0);
        assert.ok(first - wentAt >= cfg.mutterAfterLine - STEP, `${(first - wentAt).toFixed(2)} s after the counter line`);
        assert.equal(cfg.mutterAfterLine, 6);

        // Walking to the stand, tending the releases, turning, talking, a gesture: never
        let walking = send(home, { type: 'station', station: 'shelf', onScreen: true, now: home.clock + 300 });
        walking = { ...walking, mutterAt: walking.clock - 100, stationAt: walking.clock - 100 };
        const phases = new Set<string>();
        for (let t = 0; t < 14; t += STEP) {
            const now: CashierEffect[] = [];
            const before = walking.phase;
            walking = send(walking, { type: 'tick', dt: STEP, roll: 0.4 }, now);
            phases.add(before);
            if (now.includes('mutter')) assert.equal(before, 'rest', `a mutter in ${before}`);
        }
        for (const phase of ['walk', 'browse', 'talk']) assert.ok(phases.has(phase), phase);
    });

    test('not for 12 s after the visitor arrives at a station, nor 6 s after the room wakes', () => {
        const home = atHome();
        let state = send(home, { type: 'station', station: 'shelf', onScreen: true, now: home.clock + 500 });
        const arrived = state.clock;
        assert.equal(state.stationAt, arrived);
        state = { ...state, mutterAt: state.clock - 100, greetedStand: true, lastLineAt: state.clock };
        let first = -1;
        for (let t = 0; t < 60 && first < 0; t += STEP) {
            const now: CashierEffect[] = [];
            state = send(state, { type: 'tick', dt: STEP, roll: 0.4 }, now);
            if (now.includes('mutter')) first = state.clock;
        }
        assert.ok(first > 0);
        assert.ok(first - arrived >= cfg.mutterAfterStation - STEP, `${(first - arrived).toFixed(2)} s after arriving`);
        assert.equal(cfg.mutterAfterStation, 12);
        // The same station told again (a resize) is not an arrival
        const again = send(state, { type: 'station', station: 'shelf', onScreen: true, now: state.clock + 50 });
        assert.equal(again.stationAt, arrived);

        // Waking: a mutter that was due waits 6 s more
        let slept = send({ ...home, mutterAt: home.clock + 1 }, { type: 'freeze' });
        slept = send(slept, { type: 'wake', now: home.clock + 60 });
        assert.ok(slept.mutterAt !== null && slept.mutterAt >= home.clock + 60 + cfg.mutterAfterWake);
        assert.equal(cfg.mutterAfterWake, 6);
    });

    test('the gap: 18 to 32 s, 6 s longer for each mutter since the visitor last did anything, 90 s at most; a touch resets it', () => {
        assert.deepEqual([cfg.mutterGap, cfg.mutterSpan, cfg.mutterSlow, cfg.mutterMaxGap], [18, 14, 6, 90]);
        const home = atHome();
        const heard = listen(home, 1500, { roll: dice(17) });
        assert.ok(heard.said.length >= 12);
        const gaps = heard.said.slice(1).map((mutter, i) => mutter.at - heard.said[i].at);
        // The n-th gap (after n mutters without a touch) is 18 + 6n … 32 + 6n, capped at 90 (and a tick or two for the bubble's own rules)
        gaps.forEach((gap, i) => {
            const count = i + 1;
            const least = Math.min(cfg.mutterMaxGap, cfg.mutterGap + cfg.mutterSlow * count);
            const most = Math.min(cfg.mutterMaxGap, cfg.mutterGap + cfg.mutterSpan + cfg.mutterSlow * count);
            assert.ok(gap >= least - 2 * STEP && gap <= most + cfg.mutterBubble + 1, `gap ${count}: ${gap.toFixed(1)} s, expected ${least} to ${most}`);
        });
        assert.ok(gaps[gaps.length - 1] >= 90 - 2 * STEP && gaps[gaps.length - 1] <= 90 + 1, 'in the end one every 90 s, no slower');
        assert.ok(heard.state.mutterCount >= 12);
        // The visitor does something: back to the quick pace
        const touched = send(heard.state, { type: 'input', now: heard.state.clock });
        assert.equal(touched.mutterCount, 0);
        const after = listen({ ...touched, mutterAt: touched.clock + 1, bubble: false, spoken: null }, 80, { roll: dice(2) });
        assert.ok(after.said.length >= 2);
        assert.ok(after.said[1].at - after.said[0].at <= 32 + 6 + 1);
        // …and a touch with nothing to reset changes nothing
        const fresh = atHome();
        assert.equal(send(fresh, { type: 'input' }), fresh);
    });

    test('the counter line wins: a tap or the walk-up line takes a mutter\'s place at once', () => {
        const home = atHome();
        let state = send(home, { type: 'mutter', roll: 0.3, force: true, index: 0, now: home.clock + 50 });
        assert.deepEqual(cashierSaying(state), { text: OWNERS_POOL[0], announce: false });
        const effects: CashierEffect[] = [];
        state = send(state, { type: 'tap', now: state.clock + 1 }, effects);
        for (let t = 0; t < 6 && !(state.bubble && state.spoken === null); t += STEP) state = send(state, { type: 'tick', dt: STEP, roll: 0.5 }, effects);
        assert.deepEqual(cashierSaying(state), { text: CASHIER_LINE, announce: true });
        // The mutter came down before the line went up
        assert.ok(effects.indexOf('hush') >= 0 && effects.indexOf('hush') < effects.indexOf('say'));
        assert.equal(effects.filter((effect) => effect === 'say').length, 1);
    });

    test('he glances at the visitor while a mutter is up', () => {
        const home = atHome();
        const before = cashierAim(home);
        const saying = send(home, { type: 'mutter', roll: 0.3, force: true, index: 1 });
        const aim = cashierAim(saying);
        assert.equal(aim.look, 'camera');
        assert.ok(aim.lookWeight > 0.5 && aim.lookWeight < 1);
        // His feet stay planted: only his head turns
        assert.equal(aim.feet, before.feet);
    });

    test('reduced motion: mutters still show, by the scene\'s timer, with the same rules', () => {
        let state = send(send(CASHIER_INITIAL, { type: 'mode', still: true }), spawn('overview', true, 0));
        assert.ok(state.still);
        // Too soon after arriving
        const early: CashierEffect[] = [];
        state = send(state, { type: 'mutter', roll: 0.2, now: 5 }, early);
        assert.deepEqual(early, []);
        const effects: CashierEffect[] = [];
        state = send(state, { type: 'mutter', roll: 0.2, now: 30 }, effects);
        assert.deepEqual(effects, ['pose', 'mutter']);
        assert.equal(cashierSaying(state)?.announce, false);
        // One at a time
        const second: CashierEffect[] = [];
        state = send(state, { type: 'mutter', roll: 0.7, now: 31 }, second);
        assert.deepEqual(second, []);
        // The scene's timer takes it down
        const quiet: CashierEffect[] = [];
        state = send(state, { type: 'quiet' }, quiet);
        assert.ok(quiet.includes('hush'));
        // Out of the picture: nothing
        const unseen: CashierEffect[] = [];
        send(state, { type: 'mutter', roll: 0.2, seen: false, now: 90 }, unseen);
        assert.deepEqual(unseen, []);
        // Never the same twice running, here too
        let last = state.mutterLast;
        for (let i = 0; i < 50; i++) {
            state = send(send(state, { type: 'quiet' }), { type: 'mutter', roll: (i * 0.37) % 1, now: 100 + i * 40 });
            assert.notEqual(state.spoken, last);
            last = state.spoken;
        }
    });
});
