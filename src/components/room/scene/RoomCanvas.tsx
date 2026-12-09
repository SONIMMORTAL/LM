"use client";
"use no memo";

import { useEffect, useRef, useState, type RefObject } from "react";
import { Canvas, useFrame, useThree, type ComputeFunction, type RootState } from "@react-three/fiber";
import { AdaptiveEvents } from "@react-three/drei";
import { NeutralToneMapping } from "three";
import { DESKTOP_STATIONS } from "@/lib/room/stations";
import { parseSavedDpr, SAVED_TIER_KEY, stepDown, TIER_BUDGETS, tierDpr, type QualityTier, type SavedDpr } from "@/lib/room/tier";
import { textureMeter } from "../frame-stats";
import { attachBakeRenderer } from "../bake/loaders";
import { attachTextureMeter } from "../gpu-texture-meter";
import { useFilmLookActive } from "../materials/postfxSettings";
import { saveTier } from "../saved-tier";
import { useRoomStore } from "../store";
import { RoomScene } from "./RoomScene";
import { isContinuous } from "./Ticker";

export interface RoomCanvasProps {
    /** The stage div: pointer events come from it (mapped from client coordinates) so the HUD and canvas share one stream */
    eventSource: RefObject<HTMLDivElement | null>;
    /** webglcontextlost on the canvas: RoomExperience shows its overlay and runs the ladder */
    onContextLost: () => void;
    /** webglcontextrestored: RoomExperience clears the overlay; the canvas invalidates */
    onContextRestored: () => void;
    /** Still too slow on Low at its floor DPR: RoomExperience offers the 2D home */
    onLowFrameRate: () => void;
}

/** How much one runtime decline takes off the DPR before the tier itself steps down */
const DPR_STEP = 0.25;
/** The lowest DPR Low may fall to before only the 2D offer is left */
const FLOOR_DPR = 0.75;

function readSavedDpr(renderer: string | null, tier: QualityTier): SavedDpr | null {
    try {
        return parseSavedDpr(localStorage.getItem(SAVED_TIER_KEY), renderer, tier);
    } catch {
        return null;
    }
}

/**
 * Pointer → NDC against the canvas's own box. Events arrive from the stage (so the HUD and the
 * canvas share one stream), whose offsetX/Y are relative to whatever element was hit; R3F's
 * eventPrefix "client" ignores where the canvas sits, which is off by the page's scroll
 */
const computeFromClient: ComputeFunction = (event, state) => {
    const rect = state.gl.domElement.getBoundingClientRect();
    const width = Math.max(1, rect.width);
    const height = Math.max(1, rect.height);
    state.pointer.set(((event.clientX - rect.left) / width) * 2 - 1, -((event.clientY - rect.top) / height) * 2 + 1);
    state.raycaster.setFromCamera(state.pointer, state.camera);
};

/** onCreated: pointer mapping from client coordinates, and the debug texture meter */
function setUpCanvas(state: RootState): void {
    state.setEvents({ compute: computeFromClient });
    // ?debug=room: meter every texture allocation on this context for the overlay, from before
    // the first frame uploads anything (a normal visit never wraps the context)
    if (useRoomStore.getState().debug) {
        textureMeter.current?.detach();
        textureMeter.current = attachTextureMeter(state.gl.getContext() as WebGL2RenderingContext);
    }
    // The baked room's KTX2 transcoder learns this GPU's formats before the first frame (a no-op when live)
    attachBakeRenderer(state.gl);
}

/** A verdict, and whether its frames were drawn at the moving DPR (a camera glide) or the still one */
type Verdict = (measuredMoving: boolean) => void;

interface MonitorProps {
    onDecline: Verdict;
    onIncline: Verdict;
    onSettled: () => void;
}

/**
 * The runtime performance monitor. drei's PerformanceMonitor assumes frames arrive back to
 * back; with frameloop="demand" the gaps between on-demand frames (idle, or the 30 fps
 * ambient clock) would read as a slow GPU. This one only samples while something has marked
 * the frames continuous (camera glides, crate flicks: Ticker's setContinuous), with drei's
 * defaults otherwise: 250 ms windows, 10 of them per verdict, 75% agreement, bounds [40, 60]
 * (or [60, 100] on screens above 100 Hz), and three flip-flops (a decline after an incline or
 * back) before it settles for good. Each verdict says which DPR its frames were drawn at.
 */
function RuntimeMonitor({ onDecline, onIncline, onSettled }: MonitorProps) {
    const state = useRef({
        windowStart: 0,
        frames: 0,
        averages: [] as number[],
        /** Windows drawn at the regressed (moving) DPR */
        movingWindows: 0,
        refresh: 0,
        flips: 0,
        last: 0 as -1 | 0 | 1,
        settled: false,
    });
    useFrame(({ performance: perf }) => {
        const s = state.current;
        if (s.settled) return;
        const now = performance.now();
        if (!isContinuous()) {
            s.windowStart = 0;
            return;
        }
        if (!s.windowStart) {
            s.windowStart = now;
            s.frames = 0;
            return;
        }
        s.frames++;
        const elapsed = now - s.windowStart;
        if (elapsed < 250) return;
        const fps = (s.frames / elapsed) * 1000;
        s.refresh = Math.max(s.refresh, fps);
        s.averages.push(fps);
        if (perf.current < 1) s.movingWindows++;
        s.windowStart = now;
        s.frames = 0;
        if (s.averages.length < 10) return;
        const [lower, upper] = s.refresh > 100 ? [60, 100] : [40, 60];
        const low = s.averages.filter((value) => value < lower).length;
        const high = s.averages.filter((value) => value >= upper).length;
        const measuredMoving = s.movingWindows * 2 > s.averages.length;
        s.averages = [];
        s.movingWindows = 0;
        const direction = low > 7.5 ? -1 : high > 7.5 ? 1 : 0;
        if (direction === 0) return;
        if (s.last !== 0 && direction !== s.last) s.flips++;
        s.last = direction;
        if (direction < 0) onDecline(measuredMoving);
        else onIncline(measuredMoving);
        if (s.flips >= 3) {
            s.settled = true;
            onSettled();
        }
    });
    return null;
}

/**
 * DPR policy in one place (it replaces drei's AdaptiveDpr, which restores the *initial* DPR and
 * would undo a runtime step-down): the monitor's ceiling while still, the tier's movingDpr
 * while the camera glides (CameraRig calls performance.regress()). The Canvas's own `dpr` prop
 * carries the effective value: R3F's configure() re-applies that prop on every Canvas render,
 * so a DPR set only through setDpr would be put back mid-glide. This reports the regression up
 * to RoomCanvas, and corrects the viewport straight away (the re-render follows).
 */
function TierDpr({ still, moving, onRegressed }: { still: number; moving: number; onRegressed: (regressed: boolean) => void }) {
    const regressed = useThree((state) => state.performance.current < 1);
    const dpr = useThree((state) => state.viewport.dpr);
    const setDpr = useThree((state) => state.setDpr);
    const want = regressed ? Math.min(still, moving) : still;
    useEffect(() => {
        onRegressed(regressed);
    }, [regressed, onRegressed]);
    useEffect(() => {
        if (Math.abs(dpr - want) > 1e-3) setDpr(want);
    }, [dpr, want, setDpr]);
    return null;
}

/** webglcontextlost / restored on the canvas, surfaced to RoomExperience (which owns store.contextLost and the ladder) */
function ContextGuard({ onLost, onRestored }: { onLost: () => void; onRestored: () => void }) {
    const gl = useThree((state) => state.gl);
    const invalidate = useThree((state) => state.invalidate);
    const callbacks = useRef({ onLost, onRestored });
    useEffect(() => {
        callbacks.current = { onLost, onRestored };
    }, [onLost, onRestored]);
    useEffect(() => {
        const canvas = gl.domElement;
        const lost = (event: Event) => {
            // Lets the browser restore the context; three re-initialises on restore
            event.preventDefault();
            callbacks.current.onLost();
        };
        const restored = () => {
            callbacks.current.onRestored();
            invalidate();
        };
        canvas.addEventListener("webglcontextlost", lost);
        canvas.addEventListener("webglcontextrestored", restored);
        return () => {
            canvas.removeEventListener("webglcontextlost", lost);
            canvas.removeEventListener("webglcontextrestored", restored);
        };
    }, [gl, invalidate]);
    return null;
}

/**
 * The one WebGL context: frameloop "demand" (Ticker decides when to draw), the tier's DPR
 * range and antialiasing, Khronos neutral tone mapping (album art keeps its colours), no
 * stencil, opaque. A runtime monitor steps down the DPR its slow frames were drawn at (the
 * moving one during glides, else the still one), then (when quality is "auto") the tier,
 * saving the tier and both DPR ceilings for this GPU; AdaptiveEvents pauses raycasting while the camera glides;
 * context loss is reported through the props. RoomExperience keys this component by tier,
 * so tier-level settings (antialias) only need reading once on mount.
 */
export function RoomCanvas({ eventSource, onContextLost, onContextRestored, onLowFrameRate }: RoomCanvasProps) {
    const tier = useRoomStore((state) => state.tier);
    const budget = TIER_BUDGETS[tier];
    const deviceRatio = typeof window === "undefined" ? 1 : window.devicePixelRatio;
    const [min, max] = tierDpr(tier, deviceRatio);
    // The runtime ceilings, still and moving: the tier's best for this screen, or where an
    // earlier visit on this GPU settled
    const [saved] = useState(() => (useRoomStore.getState().quality === "auto" ? readSavedDpr(useRoomStore.getState().renderer, tier) : null));
    const [ceiling, setCeiling] = useState(() => saved?.still ?? max);
    const [movingCeiling, setMovingCeiling] = useState(() => saved?.moving ?? budget.movingDpr);
    const still = Math.max(Math.min(min, FLOOR_DPR), Math.min(ceiling, max));
    const moving = Math.max(Math.min(min, FLOOR_DPR), Math.min(still, budget.movingDpr, movingCeiling));
    // The moving DPR never goes below the next tier's own; past that, the tier steps down
    const movingFloor = tier === "low" ? FLOOR_DPR : TIER_BUDGETS[stepDown(tier) as QualityTier].movingDpr;

    const remember = (next: SavedDpr) => {
        const state = useRoomStore.getState();
        if (state.quality === "auto") saveTier(state.renderer, state.tier, next);
    };
    const stepTierDown = (): boolean => {
        const state = useRoomStore.getState();
        if (state.quality !== "auto" || state.tier === "low") return false;
        const lower = stepDown(state.tier) as QualityTier;
        saveTier(state.renderer, lower);
        state.setTier(lower, "runtime: low frame rate");
        return true;
    };

    // Lower the DPR the slow frames were drawn at; when that one is at its floor, the tier
    const decline = (measuredMoving: boolean) => {
        if (measuredMoving) {
            if (moving - DPR_STEP >= movingFloor - 1e-3) {
                setMovingCeiling(moving - DPR_STEP);
                remember({ still, moving: moving - DPR_STEP });
                return;
            }
        } else if (still - DPR_STEP >= min - 1e-3) {
            setCeiling(still - DPR_STEP);
            remember({ still: still - DPR_STEP, moving: Math.min(moving, still - DPR_STEP) });
            return;
        }
        if (stepTierDown()) return;
        // Low at its floor: only the 2D offer is left
        if (still > FLOOR_DPR) setCeiling(FLOOR_DPR);
        else onLowFrameRate();
    };
    const incline = (measuredMoving: boolean) => {
        if (measuredMoving) {
            if (moving < Math.min(still, budget.movingDpr)) {
                const next = Math.min(budget.movingDpr, moving + DPR_STEP);
                setMovingCeiling(next);
                remember({ still, moving: next });
            }
        } else if (still < max) {
            const next = Math.min(max, still + DPR_STEP);
            setCeiling(next);
            remember({ still: next, moving });
        }
    };
    const settled = () => remember({ still, moving });

    // A camera glide (performance.regress) draws at the moving DPR; the prop says so too
    const [regressed, setRegressed] = useState(false);
    const dpr = regressed ? Math.min(still, moving) : still;

    const entrance = DESKTOP_STATIONS.entrance.position;
    // The film look (PostFX) draws the scene into its own MSAA buffer, so the canvas itself
    // skips antialiasing then (it would only multisample one full-screen triangle). Switching
    // the look rebuilds the canvas for the other setting, as a tier change does.
    const film = useFilmLookActive();

    return (
        <Canvas
            key={film ? "film" : "plain"}
            frameloop="demand"
            dpr={dpr}
            gl={{
                antialias: budget.antialias && !film,
                powerPreference: "high-performance",
                stencil: false,
                alpha: false,
                toneMapping: NeutralToneMapping,
            }}
            camera={{ fov: 40, near: 0.05, far: 40, position: [entrance[0], entrance[1], entrance[2]] }}
            performance={{ min: 0.5, debounce: 250 }}
            eventSource={eventSource as RefObject<HTMLElement>}
            onCreated={setUpCanvas}
            aria-hidden
        >
            <TierDpr still={still} moving={moving} onRegressed={setRegressed} />
            <AdaptiveEvents />
            <RuntimeMonitor onDecline={decline} onIncline={incline} onSettled={settled} />
            <ContextGuard onLost={onContextLost} onRestored={onContextRestored} />
            <RoomScene />
        </Canvas>
    );
}
