"use client";
"use no memo";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useThree } from "@react-three/fiber";
import type { Camera, Group, Scene, WebGLRenderer } from "three";
import type { StationId } from "@/lib/room/stations";
import { createWarmCounter } from "@/lib/room/zone-warm";
import { useRoomStore } from "../store";

/** The stations the lazy M2 zones (scene/zones/*) draw: a visit to one wants them now */
const ZONE_STATIONS: ReadonlySet<StationId> = new Set<StationId>(["rack", "accessories", "tv", "dvd", "table"]);

/** How long a compile may take before the shutter (or a late zone) shows anyway */
const COMPILE_WAIT_MS = 2500;

interface ProgramLike {
    isReady?: () => boolean;
}

/**
 * Compile every visible material's shaders, then wait (bounded) for the driver to finish them.
 * This is compileAsync's wait, but it survives what compileAsync doesn't: a material disposed
 * while it's still pending (a tier remount, an unmount) has no program any more and just drops
 * out of the list, instead of throwing from a timer. gl.compile runs synchronously, before the
 * returned promise.
 */
export function compileScene(gl: WebGLRenderer, scene: Scene, camera: Camera, isCancelled: () => boolean): Promise<void> {
    const pending = gl.compile(scene, camera);
    const giveUpAt = performance.now() + COMPILE_WAIT_MS;
    return new Promise((resolve) => {
        const check = () => {
            if (isCancelled() || performance.now() > giveUpAt) return resolve();
            for (const material of pending) {
                const program = (gl.properties.get(material) as { currentProgram?: ProgramLike } | undefined)?.currentProgram;
                if (!program?.isReady || program.isReady()) pending.delete(material);
            }
            if (pending.size === 0) resolve();
            else window.setTimeout(check, 16);
        };
        check();
    });
}

/**
 * Whether the M2 zones' chunks may load. Straight away for a deep link into one of them or the
 * first move to one (a station tab, the room map); otherwise at the first idle moment after
 * the shutter lifts. The room's first load is then the shell, the crate and the stereo: the
 * zones' code, geometry and canvas textures stay off the main thread until the room is open.
 */
export function useZonesWanted(): boolean {
    const [wanted, setWanted] = useState(() => ZONE_STATIONS.has(useRoomStore.getState().station));
    useEffect(() => {
        if (wanted) return;
        let idle = 0;
        let timer = 0;
        const want = () => setWanted(true);
        // Safari has no requestIdleCallback
        const hasIdle = typeof window.requestIdleCallback === "function";
        const check = (state: ReturnType<typeof useRoomStore.getState>) => {
            if (ZONE_STATIONS.has(state.station)) return want();
            if (!state.ready || idle || timer) return;
            if (hasIdle) idle = window.requestIdleCallback(want, { timeout: 1500 });
            else timer = window.setTimeout(want, 400);
        };
        check(useRoomStore.getState());
        const unsubscribe = useRoomStore.subscribe((state, previous) => {
            if (state.station !== previous.station || state.ready !== previous.ready) check(state);
        });
        return () => {
            unsubscribe();
            if (idle) window.cancelIdleCallback(idle);
            window.clearTimeout(timer);
        };
    }, [wanted]);
    return wanted;
}

/** The lazy zones RoomScene mounts (the rack and accessory wall, the TV corner) */
const ZONE_COUNT = 2;
const warmZones = createWarmCounter(ZONE_COUNT);

/**
 * Calls `callback` once both lazy zones on this canvas are showing (warmed, or mounted before
 * the shutter lifted): the baked room's upgrades wait for it, so they never compete with a
 * zone's download, build and shader compile. Returns an unsubscribe: a canvas that goes away
 * first must not leave its closure (renderer, scene, baked room) here.
 */
export function onZonesWarm(callback: () => void): () => void {
    return warmZones.onWarm(callback);
}

/**
 * A zone that lands after the shutter is up: its shaders are compiled in the background
 * (KHR_parallel_shader_compile where the driver has it) and it's shown once they're done, so
 * its first frame doesn't stall the room. One that lands before the shutter lifts shows at
 * once (Readiness compiles everything then).
 */
export function WarmZone({ children }: { children: ReactNode }) {
    const group = useRef<Group>(null);
    const gl = useThree((state) => state.gl);
    const scene = useThree((state) => state.scene);
    const camera = useThree((state) => state.camera);
    const invalidate = useThree((state) => state.invalidate);
    const [warm, setWarm] = useState(() => !useRoomStore.getState().ready);
    useEffect(() => {
        const target = group.current;
        if (warm || !target) return;
        let cancelled = false;
        // compile() walks only what's visible: show the zone for the call itself
        target.visible = true;
        const compiled = compileScene(gl, scene, camera, () => cancelled);
        target.visible = false;
        void compiled.then(() => {
            if (cancelled) return;
            setWarm(true);
            invalidate();
        });
        return () => {
            cancelled = true;
        };
    }, [warm, gl, scene, camera, invalidate]);
    useEffect(() => {
        if (!warm) return;
        warmZones.warmed(1);
        return () => warmZones.warmed(-1);
    }, [warm]);
    return (
        <group ref={group} visible={warm}>
            {children}
        </group>
    );
}
