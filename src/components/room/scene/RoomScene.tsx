"use client";
"use no memo";

import { Suspense, lazy, useEffect } from "react";
import { useThree } from "@react-three/fiber";
import { mountHeroKeepers } from "../materials/heroMaterials";
import { useRoomStore } from "../store";
import { CameraRig } from "./CameraRig";
import { Crate, whenCrateCoversReady } from "./Crate";
import { Lights } from "./Lights";
import { NewReleaseDisplay } from "./NewReleaseDisplay";
import { Shell, whenShellArtReady } from "./Shell";
import { Stereo } from "./Stereo";
import { TableProps } from "./TableProps";
import { Ticker } from "./Ticker";
import { WarmZone, compileScene, useZonesWanted } from "./ZoneLoader";

/**
 * The M2 zones load in their own chunks, so the room's first download is the shell, the
 * crate, the new-release display on the counter (it shares the crate's cover atlas) and the
 * stereo. RoomScene asks for them at the first idle moment after the shutter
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

/**
 * P0 readiness: once the shell's art and the crate's covers are in (or ART_WAIT_MS passes),
 * compile every shader off the main path, render, and tell the store. The shutter lifts on
 * `ready` and the gate's timer stops. A remount (tier change, context-loss ladder) only
 * re-warms the shaders: the room is already open.
 */
function Readiness() {
    const gl = useThree((state) => state.gl);
    const get = useThree((state) => state.get);
    const invalidate = useThree((state) => state.invalidate);
    useEffect(() => {
        let cancelled = false;
        const isCancelled = () => cancelled;
        let timer = 0;
        // One frame first, so every sibling's mount effect (Shell's and the Crate's loads) has run
        const raf = requestAnimationFrame(() => {
            const art = Promise.all([whenShellArtReady(), whenCrateCoversReady()]);
            const cap = new Promise<void>((resolve) => {
                timer = window.setTimeout(resolve, ART_WAIT_MS);
            });
            void Promise.race([art, cap])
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
            window.clearTimeout(timer);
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
        </>
    );
}
