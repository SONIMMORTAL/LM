"use client";
"use no memo";

import { useEffect } from "react";
import { addAfterEffect, useThree } from "@react-three/fiber";
import { ambientFps, TIER_BUDGETS } from "@/lib/room/tier";
import { frameStats, resetFrameStats } from "../frame-stats";
import { selectAmbientOn, useRoomStore } from "../store";
import { textureCache } from "../textures/texture-cache";

/**
 * The render policy. The canvas runs frameloop="demand": nothing draws unless asked.
 *  - Ambient loops (flicker, EQ, idle sway) get a frame at ambientFps(tier, isPhone) while
 *    selectAmbientOn holds.
 *  - Attention sleep: store.setAsleep(true) after TIER_BUDGETS[tier].sleepAfterMs without
 *    pointer, wheel, touch or key input; any input wakes it. Asleep, the GPU idles at 0 fps.
 *  - Paused (tab hidden, stage off screen, a dialog or the cart up, context lost; RoomExperience
 *    writes those flags): the frame loop is switched to "never", so even stray invalidate()
 *    calls draw nothing.
 *  - Any store change gets one frame, so discrete changes (hover, selection) always show.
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
            else if (!state.renderPaused) invalidate();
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

    // The ambient clock: a bare rAF that only asks for a frame at the tier's rate
    useEffect(() => {
        let raf = 0;
        let last = 0;
        const tick = (now: number) => {
            raf = requestAnimationFrame(tick);
            const state = useRoomStore.getState();
            const interval = 1000 / ambientFps(state.tier, state.isPhone);
            // A little slack so a 60 fps target on a 60 Hz screen doesn't skip alternate frames
            if (!ambientHeld && now - last >= interval - 2) {
                last = now;
                invalidate();
            }
        };
        const update = () => {
            const state = useRoomStore.getState();
            const wanted = selectAmbientOn(state);
            if (wanted && !raf) raf = requestAnimationFrame(tick);
            else if (!wanted && raf) {
                cancelAnimationFrame(raf);
                raf = 0;
            }
        };
        update();
        const unsubscribe = useRoomStore.subscribe(update);
        return () => {
            unsubscribe();
            cancelAnimationFrame(raf);
            raf = 0;
        };
    }, [invalidate]);

    // Attention sleep
    useEffect(() => {
        let lastInput = performance.now();
        let timer: ReturnType<typeof setTimeout> | null = null;
        const sleepAfter = () => TIER_BUDGETS[useRoomStore.getState().tier].sleepAfterMs;
        const check = () => {
            timer = null;
            const idle = performance.now() - lastInput;
            if (idle >= sleepAfter()) useRoomStore.getState().setAsleep(true);
            else timer = setTimeout(check, sleepAfter() - idle + 20);
        };
        const schedule = () => {
            if (timer === null) timer = setTimeout(check, sleepAfter() - (performance.now() - lastInput) + 20);
        };
        const onInput = () => {
            lastInput = performance.now();
            if (useRoomStore.getState().asleep) useRoomStore.getState().setAsleep(false);
            schedule();
        };
        const unsubscribe = useRoomStore.subscribe((state, previous) => {
            // Store actions (a station change, a flip) wake the room too
            if (previous.asleep && !state.asleep) {
                lastInput = performance.now();
                schedule();
            }
        });
        const target: EventTarget = stage ?? window;
        const options = { passive: true, capture: true } as const;
        const events = ["pointermove", "pointerdown", "wheel", "touchstart"] as const;
        events.forEach((type) => target.addEventListener(type, onInput, options));
        window.addEventListener("keydown", onInput, options);
        schedule();
        return () => {
            unsubscribe();
            events.forEach((type) => target.removeEventListener(type, onInput, options));
            window.removeEventListener("keydown", onInput, options);
            if (timer !== null) clearTimeout(timer);
        };
    }, [stage]);

    return null;
}
