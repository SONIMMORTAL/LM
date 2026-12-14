"use client";
"use no memo";

import { useEffect, useMemo, useRef } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import { Vector2 } from "three";
import { judgeSlow } from "@/lib/room/frame-pacing";
import { tierDpr } from "@/lib/room/tier";
import { probeCadence } from "../cadence";
import { roomGradeLevel } from "../materials/gradeLevel";
import { FILM_DEFAULTS, FilmPipeline, GradePipeline, type FilmFrame } from "../materials/postfx";
import { FilmGuard, msaaSamples } from "../materials/postfxPolicy";
import { filmDebugHook, useFilmStore } from "../materials/postfxSettings";
import { deviceRatio, selectBaked, useRoomStore, type RoomState } from "../store";
import { isContinuous } from "./Ticker";

/**
 * The film look's place in the frame loop (materials/postfx has the passes). Mounted by
 * PostFXMount only on desktop Mid and High with the look on. It takes the render over
 * (useFrame priority 1: R3F stops drawing the scene itself), so it draws exactly when the
 * room would have drawn anyway: the demand frameloop, the Ticker's clocks and sleep are
 * untouched, and at rest the canvas holds one still frame, grain and all.
 *
 *  - The grade fades to neutral while a product is in hand (an album lifted out of the crate
 *    or off the counter, a garment close up) so its colours are true, and runs at about half
 *    strength at the shop's stations; the glow stays. The fade asks for frames only while it
 *    moves (about half a second), and snaps under reduced motion.
 *  - Grain gets a new pattern on each rendered frame; under reduced motion it holds still.
 *  - The canvas is created without antialiasing while the look is on (RoomCanvas): the scene
 *    buffer here has its own MSAA, and multisampling the one full-screen triangle on top
 *    would only cost time.
 *  - Draw calls: renderer.info accumulates over the whole frame (the scene plus the 10
 *    passes), so the debug overlay's count stays true.
 *  - In Auto, FilmGuard watches back-to-back frames; a GPU that really can't hold 50 fps with
 *    the look on (checked against the bare frame cadence, so a frame cap never counts) gets it
 *    switched off for this visit (the canvas rebuilds with its own antialiasing).
 *  - A resize or DPR change resizes the targets on the next frame; a lost context is rebuilt
 *    by three on restore (the targets and programs re-initialise lazily).
 *
 * With the baked lighting (High only, postfxPolicy) the pass is the approved grade instead
 * (GradeRenderer, materials/postfx GradePipeline): the same fade, frame loop, draw-call count
 * and guard, without bloom, halation, vignette or grain.
 */

/** Seconds for the grade to settle when a product is lifted or put back */
const GRADE_SMOOTH = 0.16;
/** The grade at the shop's stations */
const SHOP_GRADE = 0.55;

/**
 * How much of the grade a view gets: none with a product in hand (an album lifted out of the
 * crate or off the counter, a garment close up), some at the shop's stations (the crate, the
 * counter display, the rack, the accessory wall) so the stock reads true, all of it elsewhere
 */
function gradeFor(state: RoomState): number {
    if (state.focus === "inspect" || state.focus === "garment") return 0;
    switch (state.station) {
        case "crate":
        case "shelf":
        case "rack":
        case "accessories":
            return SHOP_GRADE;
        default:
            return 1;
    }
}

function reading(state: RoomState): boolean {
    return state.focus === "book" || state.focus === "mag";
}

function FilmRenderer({ pipeline }: { pipeline: FilmPipeline }) {
    const gl = useThree((state) => state.gl);
    const invalidate = useThree((state) => state.invalidate);
    const look = useRef({ grade: gradeFor(useRoomStore.getState()), seed: 0 });
    const guard = useMemo(() => new FilmGuard(), []);
    const size = useMemo(() => new Vector2(), []);
    const frame = useMemo<FilmFrame>(() => ({ ...FILM_DEFAULTS, grade: 1, seed: 0, grainScale: 1 }), []);
    // ?debug=room: the strengths and the live uniforms on window.__roomFilm, to tune from the console
    const tuning = useMemo(() => ({ ...FILM_DEFAULTS }), []);
    useEffect(() => {
        const hook = filmDebugHook();
        if (!hook) return;
        hook.tuning = tuning;
        hook.uniforms = pipeline.debugUniforms();
        return () => {
            delete hook.tuning;
            delete hook.uniforms;
        };
    }, [pipeline, tuning]);

    // renderer.info would reset on every render() call (each pass): count the whole frame instead
    useEffect(() => {
        const info = gl.info;
        const autoReset = info.autoReset;
        info.autoReset = false;
        invalidate();
        return () => {
            info.autoReset = autoReset;
            info.reset();
            // Draw the plain frame once the look is gone
            invalidate();
        };
    }, [gl, invalidate]);

    useFrame((state, delta) => {
        const room = useRoomStore.getState();
        gl.info.reset();

        // MSAA and the bloom levels sized for the screen at the tier's full DPR: a glide's lower
        // DPR resizes the scene buffer but keeps its sample count, and draws into part of the bloom
        gl.getDrawingBufferSize(size);
        const fullDpr = tierDpr(room.tier, deviceRatio(room), room.isPhone)[1];
        const fullWidth = Math.floor(state.size.width * fullDpr);
        const fullHeight = Math.floor(state.size.height * fullDpr);
        pipeline.setSize(size.x, size.y, fullWidth, fullHeight, msaaSamples(room.tier, fullWidth * fullHeight, room.isPhone));

        const l = look.current;
        const wanted = gradeFor(room);
        if (room.reducedMotion) l.grade = wanted;
        else {
            // Frame-rate independent damping; a long idle gap counts as one frame, so the fade still shows
            const dt = Math.min(delta, 1 / 30);
            l.grade += (wanted - l.grade) * (1 - Math.exp(-dt / GRADE_SMOOTH));
            if (Math.abs(wanted - l.grade) < 0.004) l.grade = wanted;
            else invalidate();
            l.seed = (l.seed + 0.6180339887) % 1;
        }

        const keep = 0.45 + 0.55 * l.grade;
        frame.grade = l.grade;
        frame.bloom = tuning.bloom;
        frame.halation = tuning.halation;
        frame.vignette = tuning.vignette * keep;
        frame.grain = tuning.grain * keep * (reading(room) ? 0.6 : 1);
        frame.seed = l.seed;
        frame.grainScale = state.viewport.dpr;
        pipeline.render(gl, state.scene, state.camera, frame);

        watchGuard(guard, room);
    }, 1);

    return null;
}

/**
 * Auto's guard, once per rendered frame. Its "slow" is a candidate: the look goes off (for this
 * visit) only when a bare-cadence probe shows the browser offering frames well faster than they
 * were drawn. Under a frame cap (Low Power Mode, a battery saver, Energy Saver) the guard stands
 * down instead and the look stays.
 */
function watchGuard(guard: FilmGuard, room: RoomState): void {
    const film = useFilmStore.getState();
    if ((film.forced ?? film.choice) !== "auto" || guard.state !== "measuring") return;
    if (guard.frame(performance.now(), isContinuous()) !== "slow") return;
    const renderer = room.renderer;
    const debug = room.debug;
    void probeCadence().then((cadence) => {
        const judged = judgeSlow(guard.slowFps, cadence);
        if (judged === "slow") {
            // The store change unmounts this and rebuilds the canvas without the look
            useFilmStore.getState().markSlow(renderer);
            if (debug) console.info(`[room] grade off: ${guard.slowFps.toFixed(0)} fps with it on, the browser offers ${cadence?.hz.toFixed(0)}`);
        } else if (judged === "unknown") {
            guard.retry();
            if (debug) console.info(`[room] grade check: no cadence reading, measuring again`);
        } else {
            guard.dismiss();
            if (debug) console.info(`[room] grade kept: ${guard.slowFps.toFixed(0)} fps is ${judged}`);
        }
    });
}

/** The fade toward the view's grade: frame-rate independent, snapped under reduced motion */
function stepGrade(current: number, wanted: number, delta: number, reducedMotion: boolean, invalidate: () => void): number {
    if (reducedMotion) return wanted;
    const dt = Math.min(delta, 1 / 30);
    const next = current + (wanted - current) * (1 - Math.exp(-dt / GRADE_SMOOTH));
    if (Math.abs(wanted - next) < 0.004) return wanted;
    invalidate();
    return next;
}

/** The baked room's High look: the approved grade, faded by view as the film look's is */
function GradeRenderer({ pipeline }: { pipeline: GradePipeline }) {
    const gl = useThree((state) => state.gl);
    const invalidate = useThree((state) => state.invalidate);
    const look = useRef({ grade: gradeFor(useRoomStore.getState()) });
    const guard = useMemo(() => new FilmGuard(), []);
    const size = useMemo(() => new Vector2(), []);

    // renderer.info would reset on each render() call: count the whole frame instead
    useEffect(() => {
        const info = gl.info;
        const autoReset = info.autoReset;
        info.autoReset = false;
        invalidate();
        return () => {
            info.autoReset = autoReset;
            info.reset();
            // No grade pass any more: nothing compensates for one
            roomGradeLevel.value = -1;
            invalidate();
        };
    }, [gl, invalidate]);

    useFrame((state, delta) => {
        const room = useRoomStore.getState();
        gl.info.reset();
        gl.getDrawingBufferSize(size);
        const fullDpr = tierDpr(room.tier, deviceRatio(room), room.isPhone)[1];
        const pixels = Math.floor(state.size.width * fullDpr) * Math.floor(state.size.height * fullDpr);
        pipeline.setSize(size.x, size.y, msaaSamples(room.tier, pixels, room.isPhone));
        const l = look.current;
        l.grade = stepGrade(l.grade, gradeFor(room), delta, room.reducedMotion, invalidate);
        // What must come through the pass unchanged (the cashier's ink) compensates by this much
        roomGradeLevel.value = l.grade;
        pipeline.render(gl, state.scene, state.camera, l.grade);

        watchGuard(guard, room);
    }, 1);

    return null;
}

/**
 * Checks the GPU once (half-float colour buffers), tells the film store, and builds the
 * pipeline when it can run (the film look, or with the baked lighting the grade); disposes
 * everything on unmount
 */
export default function PostFX() {
    const gl = useThree((state) => state.gl);
    const baked = useRoomStore(selectBaked);
    const supported = useMemo(() => gl.extensions.has("EXT_color_buffer_float"), [gl]);
    const film = useMemo(() => (supported && !baked ? new FilmPipeline() : null), [supported, baked]);
    const grade = useMemo(() => (supported && baked ? new GradePipeline() : null), [supported, baked]);
    useEffect(() => {
        useFilmStore.getState().setSupported(supported);
    }, [supported]);
    useEffect(() => () => film?.dispose(), [film]);
    useEffect(() => () => grade?.dispose(), [grade]);
    if (grade) return <GradeRenderer pipeline={grade} />;
    return film ? <FilmRenderer pipeline={film} /> : null;
}
