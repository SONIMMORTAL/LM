"use client";
"use no memo";

import { Suspense, lazy, useEffect } from "react";
import { useThree } from "@react-three/fiber";
import { BAKE_CHECK_MS, BAKE_FALLBACK_MS, BAKE_WAIT_MS, firstFrameDownloadLate, type ProbeSample } from "@/lib/room/bake/first-frame-wait";
import { bakePrefetchProgress } from "@/lib/room/bake/prefetch";
import { mountHeroKeepers } from "../materials/heroMaterials";
import { selectBaked, useRoomStore } from "../store";
import { BakeDebug } from "./BakeDebug";
import { CameraRig } from "./CameraRig";
import { Crate, whenCrateCoversReady } from "./Crate";
import { Lights } from "./Lights";
import { NewReleaseDisplay } from "./NewReleaseDisplay";
import { PostFXMount } from "./PostFXMount";
import { Shell, whenShellArtReady } from "./Shell";
import { Stereo } from "./Stereo";
import { StereoScreen, whenStereoScreenReady } from "./StereoScreen";
import { TableProps } from "./TableProps";
import { Ticker } from "./Ticker";
import { WarmZone, compileScene, useZonesWanted } from "./ZoneLoader";

/**
 * The M2 zones load in their own chunks, so the room's first download is the shell, the
 * crate, the new-release display on the counter (it shares the crate's cover atlas), the
 * stereo and the wall screen over it (its still; the clip waits until the room is on screen). RoomScene asks for them at the first idle moment after the shutter
 * lifts, or straight away for a deep link into one (ZoneLoader's useZonesWanted); each zone
 * appears once its chunk lands and its shaders are compiled. The TableProps hotspot and the
 * station tabs work meanwhile.
 */
const RackZone = lazy(() => import("./zones/RackZone"));
const TvZone = lazy(() => import("./zones/TvZone"));

/** The night outside the shutter and anything the room doesn't cover */
const BACKGROUND = "#0a0c0b";

/** P0 gets this long for its art before the shutter lifts anyway (the gate allows 16 s of visible time) */
const ART_WAIT_MS = 6000;

function wait(ms: number, timers: number[]): Promise<void> {
    return new Promise<void>((resolve) => {
        timers.push(window.setTimeout(resolve, ms));
    });
}

/**
 * The shell's part of P0 when the room starts baked: the baked first frame (glb, lightmap and
 * transcoder), or the live room instead. It falls back to the live room (lib/room/bake/
 * first-frame-wait) when the first frame isn't in BAKE_WAIT_MS after the mount, or sooner when
 * the prefetch's download rate says it can't be; the live room then gets BAKE_FALLBACK_MS for
 * its art (at least until the live art's own ART_WAIT_MS from the mount). A load error that
 * already went live gets the same.
 */
function bakedShellReady(mountedAt: number, timers: number[], isCancelled: () => boolean): Promise<void> {
    return new Promise<void>((resolve) => {
        let settled = false;
        let live = false;
        const finish = () => {
            if (settled) return;
            settled = true;
            resolve();
        };
        // The baked first frame placed (or, after a fallback, the live shell's art)
        void whenShellArtReady().then(finish);
        const goLive = () => {
            if (live) return;
            live = true;
            const now = performance.now();
            const artWait = Math.max(BAKE_FALLBACK_MS, mountedAt + ART_WAIT_MS - now);
            void Promise.race([whenShellArtReady(), wait(artWait, timers)]).then(finish);
        };
        const deadline = mountedAt + BAKE_WAIT_MS;
        const samples: ProbeSample[] = [];
        const check = () => {
            if (settled || live || isCancelled()) return;
            const store = useRoomStore.getState();
            const { bake } = store;
            // A load error (or an unsupported device) already sent it live
            if (bake.mode !== "baked") return goLive();
            if (bake.status === "loading") {
                const now = performance.now();
                const progress = bakePrefetchProgress();
                let reason = "";
                if (now >= deadline) reason = `first frame over ${BAKE_WAIT_MS / 1000} s`;
                else if (firstFrameDownloadLate(progress, samples, now, deadline)) reason = "first frame too slow to download";
                if (reason) {
                    store.fallBackToLive(reason);
                    return goLive();
                }
                if (progress) samples.push({ t: now, received: progress.received });
            }
            timers.push(window.setTimeout(check, BAKE_CHECK_MS));
        };
        check();
    });
}

/**
 * P0 readiness: once the shell's art, the crate's covers and the wall screen's still are in (each
 * capped: ART_WAIT_MS for the live art, bakedShellReady for the baked shell), compile every
 * shader off the main path, render, and tell the store. The shutter lifts on `ready` and the
 * gate's timer stops. A remount (tier change, context-loss ladder) only re-warms the shaders:
 * the room is already open.
 */
function Readiness() {
    const gl = useThree((state) => state.gl);
    const get = useThree((state) => state.get);
    const invalidate = useThree((state) => state.invalidate);
    useEffect(() => {
        let cancelled = false;
        const isCancelled = () => cancelled;
        const timers: number[] = [];
        // One frame first, so every sibling's mount effect (Shell's and the Crate's loads) has run
        const raf = requestAnimationFrame(() => {
            const mountedAt = performance.now();
            const others = Promise.race([Promise.all([whenCrateCoversReady(), whenStereoScreenReady()]), wait(ART_WAIT_MS, timers)]);
            const shell = selectBaked(useRoomStore.getState())
                ? bakedShellReady(mountedAt, timers, isCancelled)
                : Promise.race([whenShellArtReady(), wait(ART_WAIT_MS, timers)]);
            void Promise.all([shell, others])
                .then(() => {
                    if (cancelled) return;
                    const store = useRoomStore.getState();
                    if (!store.ready) store.setLoadProgress(Math.max(store.loadProgress, 0.92));
                    const { scene, camera } = get();
                    return compileScene(gl, scene, camera, isCancelled);
                })
                .then(() => {
                    if (cancelled) return;
                    invalidate();
                    // The first full frame is drawn before the shutter is told to lift
                    requestAnimationFrame(() => {
                        if (!cancelled && !useRoomStore.getState().ready) useRoomStore.getState().setReady();
                    });
                });
        });
        return () => {
            cancelled = true;
            cancelAnimationFrame(raf);
            timers.forEach((timer) => window.clearTimeout(timer));
        };
    }, [gl, get, invalidate]);
    return null;
}

/** The lifted item's shader programs, warmed by Readiness's compile and held for the visit */
function HeroKeepers() {
    const gl = useThree((state) => state.gl);
    const scene = useThree((state) => state.scene);
    const tier = useRoomStore((state) => state.tier);
    useEffect(() => mountHeroKeepers(gl, tier, scene), [gl, tier, scene]);
    return null;
}

/**
 * Everything inside the Canvas. Each child reads what it needs from the store. The M2 zones
 * (the rack and accessory wall, the TV corner, the table's props) come from their own lazy
 * chunks (zones/*), asked for once the room is open (or at once for a deep link into one);
 * P0 readiness waits only on the shell and the crate
 */
export function RoomScene() {
    const zones = useZonesWanted();
    const debug = useRoomStore((state) => state.debug);
    return (
        <>
            <color attach="background" args={[BACKGROUND]} />
            <CameraRig />
            <Ticker />
            <Lights />
            <Shell />
            <Crate />
            <NewReleaseDisplay />
            <Stereo />
            <StereoScreen />
            {zones && (
                <Suspense fallback={null}>
                    <WarmZone>
                        <RackZone />
                    </WarmZone>
                </Suspense>
            )}
            <TableProps load={zones} />
            {zones && (
                <Suspense fallback={null}>
                    <WarmZone>
                        <TvZone />
                    </WarmZone>
                </Suspense>
            )}
            <HeroKeepers />
            <Readiness />
            {debug && <BakeDebug />}
            <PostFXMount />
        </>
    );
}
