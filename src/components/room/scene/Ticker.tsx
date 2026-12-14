"use client";
"use no memo";

import { useEffect } from "react";
import { addAfterEffect, useFrame, useThree } from "@react-three/fiber";
import { ambientFps, TIER_BUDGETS } from "@/lib/room/tier";
import { frameStats, resetFrameStats } from "../frame-stats";
import { selectAmbientOn, useRoomStore, type RoomState } from "../store";
import { textureCache } from "../textures/texture-cache";
import { awakeHoldMs, idleMs, markInput, midMove, onPaceChange, paceFps } from "./pace";

/**
 * The render policy. The canvas runs frameloop="demand": nothing draws unless asked.
 *  - Ambient loops (flicker, EQ, idle sway) get a frame at ambientFps(tier, isPhone) while
 *    selectAmbientOn holds.
 *  - A pace (scene/pace): somebody wants frames at their own rate, whatever the station: the
 *    cashier, breathing at 15 to 30 a second and moving at the tier's ambient rate. The clock runs
 *    for either; its rate is the larger of the two until the room's own sleep timer would have
 *    come up, and the pace alone after that (the room is awake only for him: its own loops keep
 *    animating, at his rate).
 *  - Attention sleep: store.setAsleep(true) after TIER_BUDGETS[tier].sleepAfterMs without
 *    the visitor doing anything: pointer, wheel or touch on the stage, a press or a key anywhere
 *    on the page (the dock, the room map and the bar are outside the stage), or a move the store
 *    records (a station change, a tap on the cashier: a screen reader's or a script's click
 *    sends no pointer event). Any of them wakes it. Asleep, the GPU idles at 0 fps, whoever
 *    asked for what. An awake hold (scene/pace: the cashier while he is in the picture) makes
 *    that "the longer of the tier's time and the hold"; Infinity means never. And if the timer
 *    comes up while somebody is mid-move (the cashier walking, sitting down, in a gesture) the
 *    room waits for the move to end, SLEEP_GRACE_MS at most, so he is never left frozen in
 *    mid-stride: he only starts what fits in the window, so this is a margin.
 *  - Paused (tab hidden, stage off screen, a dialog or the cart up, context lost; RoomExperience
 *    writes those flags): the frame loop is switched to "never", so even stray invalidate()
 *    calls draw nothing.
 *  - Any store change gets one frame, so discrete changes (hover, selection) always show; except
 *    a change of nothing but the cashier's slice while the room is asleep (onlyCashier).
 *  - A pace of EVERY_FRAME_FPS or more (the cashier moving on a desktop) is drawn every display
 *    frame: each frame drawn asks for the next from inside R3F's loop (the bare rAF alone gave 30).
 *  - frame-stats.ts is written after every rendered frame, for the debug overlay.
 *
 * Things that animate on their own (camera glides, crate damping) keep invalidating from
 * their useFrame while they move; `setContinuous` tells the runtime monitor in RoomCanvas
 * that frames are back to back, so its fps sample means something.
 */

const continuous = new Set<string>();

/** Mark that `key` is invalidating every frame right now (glides, flips, drags) */
export function setContinuous(key: string, on: boolean): void {
    if (on) continuous.add(key);
    else continuous.delete(key);
}

let ambientHeld = false;

/**
 * Hold the ambient clock's frames (cadence.ts, for the few hundred milliseconds it measures the
 * bare frame cadence): a frame rendered in the middle of the measurement would stretch it on a
 * slow GPU and read as a frame cap. Idle loops just pause that long.
 */
export function holdAmbient(on: boolean): void {
    ambientHeld = on;
}

/**
 * How long past its time the attention sleep waits for a move under way to finish (the cashier's
 * longest stretch he cannot break off is a 6.4 m stroll, 10.5 s, and the 3.7 s of sitting down)
 */
const SLEEP_GRACE_MS = 16_000;
/** setTimeout's longest delay (a longer one fires at once) */
const LONGEST_TIMEOUT_MS = 2 ** 31 - 1;

/**
 * A pace at or over this asks for every display frame (the cashier moving on a desktop at Mid or
 * High: 60). The bare rAF below can't deliver that alone: R3F's demand loop stops after each frame
 * it draws, so an invalidate() made in the next rAF can only draw on the one after, and a 60 fps
 * request came out at 30 (performance QA, second build). So while such a pace is up, each frame
 * drawn asks for the next from inside R3F's own loop (see the useFrame in Ticker).
 */
const EVERY_FRAME_FPS = 50;

/**
 * A store change of nothing but the cashier's slice while the room sleeps draws nothing: his
 * status and bubble change as his files come in or he hushes, and none of that is in the picture
 * of a room asleep (the idle rule: 0 frames after the sleep timer, whatever he does)
 */
function onlyCashier(state: RoomState, previous: RoomState): boolean {
    if (state.cashier === previous.cashier) return false;
    for (const key in state) {
        if (key !== "cashier" && state[key as keyof RoomState] !== previous[key as keyof RoomState]) return false;
    }
    return true;
}

/** Frames are being requested back to back: what the runtime monitor measures */
export function isContinuous(): boolean {
    return continuous.size > 0;
}

export function Ticker() {
    const invalidate = useThree((state) => state.invalidate);
    const setFrameloop = useThree((state) => state.setFrameloop);
    const gl = useThree((state) => state.gl);
    const stage = useThree((state) => state.events.connected) as HTMLElement | undefined;

    // Frame stats after every rendered frame
    useEffect(() => {
        resetFrameStats();
        return addAfterEffect(() => {
            const info = gl.info;
            frameStats.frames++;
            frameStats.calls = info.render.calls;
            frameStats.triangles = info.render.triangles;
            frameStats.textures = info.memory.textures;
            frameStats.geometries = info.memory.geometries;
            frameStats.textureBytes = textureCache.bytes;
            frameStats.lastFrameAt = performance.now();
        });
    }, [gl]);

    // Pause and resume, plus one frame for every discrete change
    useEffect(() => {
        const apply = (paused: boolean) => {
            setFrameloop(paused ? "never" : "demand");
            if (!paused) invalidate();
        };
        apply(useRoomStore.getState().renderPaused);
        const unsubscribe = useRoomStore.subscribe((state, previous) => {
            if (state.renderPaused !== previous.renderPaused) apply(state.renderPaused);
            else if (!state.renderPaused && !(state.asleep && previous.asleep && onlyCashier(state, previous))) invalidate();
        });
        return () => {
            unsubscribe();
            setFrameloop("demand");
        };
    }, [invalidate, setFrameloop]);

    // A resize or a DPR change clears the canvas. Paused, nothing would draw it again, so the
    // stage would go black round a DOM video (the DPR comes back from its moving value just
    // after the camera stops and the player has paused the canvas): draw that one frame by hand
    const dpr = useThree((state) => state.viewport.dpr);
    const width = useThree((state) => state.size.width);
    const height = useThree((state) => state.size.height);
    const advance = useThree((state) => state.advance);
    useEffect(() => {
        if (!useRoomStore.getState().renderPaused) return;
        const raf = requestAnimationFrame(() => {
            if (useRoomStore.getState().renderPaused && !useRoomStore.getState().contextLost) advance(performance.now(), true);
        });
        return () => cancelAnimationFrame(raf);
    }, [dpr, width, height, advance]);

    // The ambient clock: a bare rAF that only asks for a frame at the tier's rate, or at a pace somebody asked for
    useEffect(() => {
        let raf = 0;
        let last = 0;
        const tick = (now: number) => {
            raf = requestAnimationFrame(tick);
            const state = useRoomStore.getState();
            const pace = paceFps();
            const ambient = selectAmbientOn(state) ? ambientFps(state.tier, state.isPhone) : 0;
            // Past the room's own sleep time it is awake only for whoever holds it: at their pace
            const held = pace > 0 && idleMs(performance.now()) >= TIER_BUDGETS[state.tier].sleepAfterMs;
            const rate = held ? pace : Math.max(ambient, pace);
            if (rate <= 0) return;
            // A little slack so a 60 fps target on a 60 Hz screen doesn't skip alternate frames
            if (!ambientHeld && now - last >= 1000 / rate - 2) {
                last = now;
                invalidate();
            }
        };
        const update = () => {
            const state = useRoomStore.getState();
            const wanted = selectAmbientOn(state) || (paceFps() > 0 && !state.renderPaused && !state.asleep && state.ready);
            if (wanted && !raf) raf = requestAnimationFrame(tick);
            else if (!wanted && raf) {
                cancelAnimationFrame(raf);
                raf = 0;
            }
        };
        update();
        const unsubscribe = useRoomStore.subscribe(update);
        const unlisten = onPaceChange(update);
        return () => {
            unsubscribe();
            unlisten();
            cancelAnimationFrame(raf);
            raf = 0;
        };
    }, [invalidate]);

    // A pace that wants every frame: each drawn frame asks for the next (EVERY_FRAME_FPS). Awake,
    // not paused, the ambient clock not held; asleep this never runs (nothing is drawn)
    useFrame(() => {
        if (ambientHeld || paceFps() < EVERY_FRAME_FPS) return;
        const state = useRoomStore.getState();
        if (state.renderPaused || state.asleep || !state.ready) return;
        invalidate();
    });

    // Attention sleep
    useEffect(() => {
        let lastInput = performance.now();
        markInput(lastInput);
        let timer: ReturnType<typeof setTimeout> | null = null;
        /** The tier's own time, or an awake hold's if that is longer (Infinity: never) */
        const limit = () => Math.max(TIER_BUDGETS[useRoomStore.getState().tier].sleepAfterMs, awakeHoldMs());
        const wait = (ms: number) => {
            // "Never" sets no timer at all: a change of the hold looks again (onPaceChange below)
            if (Number.isFinite(ms)) timer = setTimeout(check, Math.min(LONGEST_TIMEOUT_MS, Math.max(0, ms) + 20));
        };
        const check = () => {
            timer = null;
            if (useRoomStore.getState().asleep) return;
            const idle = performance.now() - lastInput;
            const until = limit();
            if (idle < until) wait(until - idle);
            // A move under way (the cashier mid-stride, sitting down): let it end first (bounded)
            else if (midMove() && idle < until + SLEEP_GRACE_MS) timer = setTimeout(check, 250);
            else useRoomStore.getState().setAsleep(true);
        };
        const schedule = () => {
            if (timer === null) wait(limit() - (performance.now() - lastInput));
        };
        /** A hold came, went or changed (or a move ended): the time to sleep may be another now */
        const reschedule = () => {
            if (timer !== null) clearTimeout(timer);
            timer = null;
            if (!useRoomStore.getState().asleep) schedule();
        };
        const unlisten = onPaceChange(reschedule);
        const onInput = () => {
            lastInput = performance.now();
            markInput(lastInput);
            if (useRoomStore.getState().asleep) useRoomStore.getState().setAsleep(false);
            schedule();
        };
        const unsubscribe = useRoomStore.subscribe((state, previous) => {
            // Store actions (a station change, a flip) wake the room too. And awake, the visitor's
            // moves count as them being here however they were made: a station change, a tap on the cashier
            if ((previous.asleep && !state.asleep) || state.station !== previous.station || state.cashier.tapKey !== previous.cashier.tapKey) {
                lastInput = performance.now();
                markInput(lastInput);
                schedule();
            }
        });
        const target: EventTarget = stage ?? window;
        const options = { passive: true, capture: true } as const;
        const events = ["pointermove", "pointerdown", "wheel", "touchstart"] as const;
        events.forEach((type) => target.addEventListener(type, onInput, options));
        // Presses and keys anywhere on the page: the dock, the room map and the bar are not on the stage
        const anywhere = ["keydown", "pointerdown"] as const;
        anywhere.forEach((type) => window.addEventListener(type, onInput, options));
        schedule();
        return () => {
            unsubscribe();
            unlisten();
            events.forEach((type) => target.removeEventListener(type, onInput, options));
            anywhere.forEach((type) => window.removeEventListener(type, onInput, options));
            if (timer !== null) clearTimeout(timer);
        };
    }, [stage]);

    return null;
}
