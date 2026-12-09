"use client";
"use no memo";

import { useEffect } from "react";
import { useThree } from "@react-three/fiber";
import { Vector3, type PerspectiveCamera, type Texture } from "three";
import { bakeManifestKey } from "@/lib/room/bake/manifest";
import { peekBakedRoom } from "../bake/baked-room";
import { bakeFormats } from "../bake/loaders";
import { bakeUpgradeState } from "../bake/upgrades";
import type { BoundsRow } from "../bake/bounds-check";
import { useRoomStore, type DebugPose } from "../store";
import { onZonesWarm } from "./ZoneLoader";

/**
 * ?debug=room only: window.__roomBake, for QA and the look checks.
 *   __roomBake.status()      the store's bake slice, the manifest key, the lightmaps and
 *                            textures on the receivers, the GPU's formats, what upgrades hold
 *   __roomBake.bounds()      the dev bounds assertion's rows ({ part, dMm, ok }), once it ran
 *   __roomBake.pose(p|null)  put the camera at a pose (scripts/room/bake/check/poses.json), or let it go
 *   __roomBake.camera()      where the camera is now
 * The bounds check runs once per canvas at idle after the zones (its builders are in their
 * own chunk, loaded only here).
 */

interface RoomBakeHook {
    status: () => unknown;
    bounds: () => BoundsRow[] | null;
    pose: (pose: DebugPose | null) => void;
    camera: () => { position: number[]; target: number[]; direction: number[]; fov: number };
}

let lastBounds: BoundsRow[] | null = null;

const round = (v: Vector3) => v.toArray().map((x) => Math.round(x * 10000) / 10000);

export function BakeDebug() {
    const get = useThree((state) => state.get);
    const invalidate = useThree((state) => state.invalidate);
    const ready = useRoomStore((state) => state.ready);

    useEffect(() => {
        const hook: RoomBakeHook = {
            status: () => {
                const store = useRoomStore.getState();
                const room = peekBakedRoom();
                const name = (t: Texture | null | undefined) => {
                    if (!t) return null;
                    const image = t.image as { width?: number; height?: number } | undefined;
                    return `${t.name || "?"} ${image?.width ?? "?"}x${image?.height ?? "?"}`;
                };
                const materials: Record<string, Record<string, string | null>> = {};
                if (room) {
                    for (const [material, list] of room.materials) {
                        const m = list[0];
                        materials[material] = {
                            map: name(m.map),
                            roughnessMap: name(m.roughnessMap),
                            normalMap: name(m.normalMap),
                            aoMap: name(m.aoMap),
                            lightMapIntensity: String(m.lightMapIntensity),
                        };
                    }
                }
                const { gl } = get();
                return {
                    bake: store.bake,
                    key: bakeManifestKey(store.tier, store.isPhone),
                    loaded: !!room,
                    rest: name(room?.state.rest),
                    dyn: name(room?.state.dyn),
                    formats: bakeFormats(),
                    held: bakeUpgradeState(),
                    materials,
                    render: { ...gl.info.render },
                    memory: { ...gl.info.memory },
                };
            },
            bounds: () => lastBounds,
            pose: (pose) => {
                useRoomStore.getState().setDebugPose(pose);
                invalidate();
            },
            camera: () => {
                const camera = get().camera as PerspectiveCamera;
                const direction = camera.getWorldDirection(new Vector3());
                const pose = useRoomStore.getState().debugPose;
                const distance = pose ? new Vector3(...pose.target).distanceTo(new Vector3(...pose.position)) : 1;
                const target = camera.position.clone().addScaledVector(direction, distance);
                return { position: round(camera.position), target: round(target), direction: round(direction), fov: camera.fov };
            },
        };
        (window as unknown as { __roomBake?: RoomBakeHook }).__roomBake = hook;
        return () => {
            const target = window as unknown as { __roomBake?: RoomBakeHook };
            if (target.__roomBake === hook) delete target.__roomBake;
        };
    }, [get, invalidate]);

    // The dev bounds assertion, once the room is open and the zones are in (or 8 s on)
    useEffect(() => {
        if (!ready) return;
        let cancelled = false;
        let idle = 0;
        const timer = window.setTimeout(() => run(), 8000);
        const run = () => {
            if (cancelled) return;
            cancelled = true;
            window.clearTimeout(timer);
            const go = () =>
                void import("../bake/bounds-check")
                    .then(({ reportBakeBounds }) => {
                        lastBounds = reportBakeBounds(get().scene);
                    })
                    .catch((error: unknown) => console.warn("[room] bake bounds check failed", error));
            if (typeof window.requestIdleCallback === "function") idle = window.requestIdleCallback(go, { timeout: 3000 });
            else go();
        };
        const unsubscribe = onZonesWarm(run);
        return () => {
            cancelled = true;
            unsubscribe();
            window.clearTimeout(timer);
            if (idle) window.cancelIdleCallback(idle);
        };
    }, [ready, get]);

    return null;
}
