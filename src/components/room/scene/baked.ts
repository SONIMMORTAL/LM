"use client";
"use no memo";

import { useEffect, useMemo } from "react";
import type { BufferGeometry, Material } from "three";
import type { QualityTier } from "@/lib/room/tier";
import { useRoomStore } from "../store";
import { PartBuilder, createPropMaterial, propShade } from "./Shell";

/**
 * Props as one baked draw call: a PartBuilder filled by `build`, its light baked for the tier
 * (Shell propShade), on the shared prop material. Rebuilt when `key` or the tier changes, and
 * disposed with it. The M2 stand-ins use this; the finished zones can too.
 */
export function useBakedParts(
    build: (parts: PartBuilder, tier: QualityTier) => void,
    key: string,
    kind: "matte" | "metal" = "matte"
): { geometry: BufferGeometry | null; material: Material } {
    const tier = useRoomStore((state) => state.tier);
    // `build` is a fresh closure each render; `key` says when what it builds has changed
    const geometry = useMemo(() => {
        const parts = new PartBuilder();
        build(parts, tier);
        return parts.vertexCount ? parts.build(propShade(tier)) : null;
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [key, tier]);
    const material = useMemo(() => createPropMaterial(tier, kind), [tier, kind]);
    useEffect(() => () => geometry?.dispose(), [geometry]);
    useEffect(() => () => material.dispose(), [material]);
    return { geometry, material };
}
