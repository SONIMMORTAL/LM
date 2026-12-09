"use client";
"use no memo";

import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { Canvas, useFrame, useThree, type ComputeFunction, type RootState } from "@react-three/fiber";
import { AdaptiveEvents } from "@react-three/drei";
import { NeutralToneMapping } from "three";
import { FrameMonitor, judgeSlow } from "@/lib/room/frame-pacing";
import { DESKTOP_STATIONS } from "@/lib/room/stations";
import { stepDown, TIER_BUDGETS, tierDpr, tierMovingDpr, type QualityTier } from "@/lib/room/tier";
import { lastProbeGaveUpHeld, probeCadence } from "../cadence";
import { renderDiag, textureMeter } from "../frame-stats";
import { attachBakeRenderer } from "../bake/loaders";
import { attachTextureMeter } from "../gpu-texture-meter";
import { useFilmLookActive } from "../materials/postfxSettings";
import { deviceRatio, useRoomStore } from "../store";
import { RoomScene } from "./RoomScene";
import { isContinuous } from "./Ticker";

export interface RoomCanvasProps {
    /** The stage div: pointer events come from it (mapped from client coordinates) so the HUD and canvas share one stream */
    eventSource: RefObject<HTMLDivElement | null>;
    /** webglcontextlost on the canvas: RoomExperience shows its overlay and runs the ladder */
    onContextLost: () => void;
    /** webglcontextrestored: RoomExperience clears the overlay; the canvas invalidates */
    onContextRestored: () => void;
    /** Really slow at the lowest DPR the tier may use, and nothing left to step down to on Auto: RoomExperience offers the 2D home */
    onLowFrameRate: () => void;
}

/** How much one runtime decline takes off the DPR before the tier itself steps down */
const DPR_STEP = 0.25;
/**
 * After a verdict the cadence showed was a frame cap, or a probe that held the idle loops and still
 * got no reading (a video rendering on every capped tick), don't probe again for this long
 */
const CAP_QUIET_MS = 15_000;
/** After a probe that got no reading because the room never went still (it held nothing): a short wait */
const UNKNOWN_QUIET_MS = 3_000;

/**
 * The still DPR the monitor had reached when it stepped High down to Mid this visit: the Mid
 * canvas starts there (within its own range) instead of at its top. Read once by the next mount.
 */
let dprCarry: number | null = null;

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
    isPhone: boolean;
    onDecline: Verdict;
    onIncline: Verdict;
}

/**
 * The runtime performance monitor (lib/room/frame-pacing FrameMonitor: samples only while frames
 * are continuous). An incline acts at once. A decline is only a candidate: a bare-cadence probe
 * (../cadence) runs first, and the decline acts only when the browser offers frames well faster
 * than the room drew them (judgeSlow "slow"). Under a frame cap (iOS Low Power Mode's 30 fps,
 * Android battery savers, Chrome's Energy Saver) nothing happens, and the monitor stays quiet for
 * CAP_QUIET_MS. Nothing it decides is saved: it lasts this visit.
 */
function RuntimeMonitor({ isPhone, onDecline, onIncline }: MonitorProps) {
    const monitor = useMemo(() => new FrameMonitor(isPhone), [isPhone]);
    const latest = useRef({ onDecline, onIncline });
    useEffect(() => {
        latest.current = { onDecline, onIncline };
    }, [onDecline, onIncline]);
    const probing = useRef(false);
    const quietUntil = useRef(0);
    const alive = useRef(true);
    useEffect(() => {
        alive.current = true;
        return () => {
            alive.current = false;
        };
    }, []);
    useFrame(({ performance: perf }) => {
        const now = performance.now();
        const verdict = monitor.frame(now, isContinuous(), perf.current < 1);
        if (!verdict) return;
        if (verdict.direction > 0) {
            latest.current.onIncline(verdict.measuredMoving);
            return;
        }
        if (probing.current) return;
        if (now < quietUntil.current) {
            renderDiag.monitor = `${verdict.fps.toFixed(0)} fps: frame cap or no reading, ignored`;
            return;
        }
        probing.current = true;
        void probeCadence().then((cadence) => {
            probing.current = false;
            if (!alive.current) return;
            const judged = judgeSlow(verdict.fps, cadence, monitor.lower());
            renderDiag.monitor = `${verdict.fps.toFixed(0)} fps vs ${cadence ? cadence.hz.toFixed(0) : "?"} Hz: ${judged}`;
            if (judged === "slow") latest.current.onDecline(verdict.measuredMoving);
            // A cap, or no reading after holding the idle loops (a video playing under a cap
            // renders on every tick): quiet for a while, so the probe doesn't keep pausing them.
            // No reading because the room never went still cost nothing: try again soon
            else quietUntil.current = performance.now() + (judged === "unknown" && !lastProbeGaveUpHeld() ? UNKNOWN_QUIET_MS : CAP_QUIET_MS);
        });
    });
    return null;
}

/** The canvas's DPR and drawing buffer for the debug overlay (plain assignments, every drawn frame) */
function RenderDiagWriter({ still, moving, range }: { still: number; moving: number; range: [number, number] }) {
    useFrame((state) => {
        renderDiag.dpr = state.viewport.dpr;
        renderDiag.bufferW = state.gl.domElement.width;
        renderDiag.bufferH = state.gl.domElement.height;
        renderDiag.still = still;
        renderDiag.moving = moving;
        renderDiag.range = range;
    });
    // ?debug=room: the cadence once the room has settled, and again whenever the tab comes back
    // (Low Power Mode may have changed), so the overlay can say whether frames are capped
    useEffect(() => {
        if (!useRoomStore.getState().debug) return;
        let timer = window.setTimeout(() => void probeCadence(), 2500);
        const onVisibility = () => {
            window.clearTimeout(timer);
            if (!document.hidden) timer = window.setTimeout(() => void probeCadence(), 1000);
        };
        document.addEventListener("visibilitychange", onVisibility);
        return () => {
            window.clearTimeout(timer);
            document.removeEventListener("visibilitychange", onVisibility);
        };
    }, []);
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
 * range for this device (lib/room/tier tierDpr: phones draw more of their own pixels) and
 * antialiasing, Khronos neutral tone mapping (album art keeps its colours), no stencil, opaque.
 * The runtime monitor lowers the DPR its really slow frames were drawn at (the moving one during
 * glides, else the still one), then, on Auto at High, steps the tier to Mid; on Auto at Mid, or
 * on a tier the visitor picked, it never goes below the tier's own floor and only the 2D offer is
 * left. A frame cap is never read as slowness (RuntimeMonitor), and nothing is saved: every
 * visit starts from the device's default again. AdaptiveEvents pauses raycasting while the
 * camera glides; context loss is reported through the props. RoomExperience keys this component
 * by tier, so tier-level settings (antialias) only need reading once on mount.
 */
export function RoomCanvas({ eventSource, onContextLost, onContextRestored, onLowFrameRate }: RoomCanvasProps) {
    const tier = useRoomStore((state) => state.tier);
    const isPhone = useRoomStore((state) => state.isPhone);
    const budget = TIER_BUDGETS[tier];
    const dprCap = useRoomStore((state) => state.dprCap);
    const [min, max] = tierDpr(tier, deviceRatio({ dprCap }), isPhone);
    const tierMoving = tierMovingDpr(tier, isPhone);
    // The runtime ceilings, still and moving: the tier's best for this screen, or (after the
    // monitor stepped High down to Mid this visit) where High had got to
    const [ceiling, setCeiling] = useState(() => {
        const carried = dprCarry;
        dprCarry = null;
        return carried ?? max;
    });
    const [movingCeiling, setMovingCeiling] = useState(tierMoving);
    const still = Math.max(min, Math.min(ceiling, max));
    // The moving DPR never goes below the next tier's own (Low: its own)
    const movingFloor = Math.min(tierMoving, tier === "low" ? tierMoving : tierMovingDpr(stepDown(tier) as QualityTier, isPhone));
    const moving = Math.max(Math.min(movingFloor, still), Math.min(still, tierMoving, movingCeiling));

    /** Auto at High, at its floor and still really slow: Mid for the rest of this visit */
    const stepTierDown = (): boolean => {
        const state = useRoomStore.getState();
        if (state.quality !== "auto" || state.tier !== "high") return false;
        dprCarry = still;
        state.setTier("mid", "runtime: slow frames at high");
        return true;
    };

    // Lower the DPR the slow frames were drawn at; when that one is at its floor, the tier (Auto,
    // High only); past that, the 2D offer
    const decline = (measuredMoving: boolean) => {
        if (measuredMoving) {
            if (moving - DPR_STEP >= movingFloor - 1e-3) {
                setMovingCeiling(moving - DPR_STEP);
                return;
            }
        } else if (still - DPR_STEP >= min - 1e-3) {
            setCeiling(still - DPR_STEP);
            return;
        }
        if (stepTierDown()) return;
        onLowFrameRate();
    };
    const incline = (measuredMoving: boolean) => {
        if (measuredMoving) {
            if (moving < Math.min(still, tierMoving)) setMovingCeiling(Math.min(tierMoving, moving + DPR_STEP));
        } else if (still < max) {
            setCeiling(Math.min(max, still + DPR_STEP));
        }
    };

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
            <RenderDiagWriter still={still} moving={moving} range={[min, max]} />
            <AdaptiveEvents />
            <RuntimeMonitor isPhone={isPhone} onDecline={decline} onIncline={incline} />
            <ContextGuard onLost={onContextLost} onRestored={onContextRestored} />
            <RoomScene />
        </Canvas>
    );
}
