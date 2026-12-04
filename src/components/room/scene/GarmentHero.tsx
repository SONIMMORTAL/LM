"use client";
"use no memo";

import { useEffect, useMemo, useRef } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import { DataTexture, RGBAFormat, UnsignedByteType, type Mesh, type ShaderMaterial, type Texture } from "three";
import type { RoomMerch } from "@/lib/room/rack";
import type { QualityTier } from "@/lib/room/tier";
import { clothShape, createClothGeometry, createClothMaterial, shapeVectors, type RackLight } from "../materials/garment-cloth";
import { useRoomStore } from "../store";
import { heroTexture, type GarmentStock } from "../textures/garment-atlas";
import { estimatedPrepared, heroBack, heroFront, preparedGarmentImage, shapeFor, type PreparedGarment } from "../textures/garment-images";
import type { OptimizedWidth } from "../textures/optimized-url";
import { setContinuous } from "./Ticker";

/**
 * The picked product at full resolution: the same cloth as the rail, with its own front and
 * back pictures for the chosen colour (the variant's own mockup for an accessory where it has
 * one), loaded on pick and disposed when it goes back. It starts from the rail's small picture
 * so nothing blinks, sharpens when the full picture lands, and a colour change wipes the new
 * colour down from the collar to the hem in 450 ms (a cut under reduced motion).
 *
 * The parent owns where it is: it gets the mesh through `onMesh` and writes its matrix (the
 * hook frame in world space, scale allowed) from its own frame loop, so there's no frame of
 * lag, and hides the product's rail copy while this is up.
 */

export interface GarmentHeroProps {
    item: RoomMerch;
    color: string | null;
    /** An accessory variant's own mockup (a phone model, a pillow size) */
    variantImage?: string | null;
    light: RackLight;
    stock: GarmentStock | null;
    /** Hands the mesh to the parent, whose frame loop sets its matrix (matrixAutoUpdate is off) */
    onMesh: (mesh: Mesh | null) => void;
    tier: QualityTier;
    isPhone: boolean;
}

const WIPE_MS = 450;

interface Frame {
    size: number;
    fetch: OptimizedWidth;
}

function heroFrame(tier: QualityTier, isPhone: boolean): Frame {
    if (tier === "low") return { size: 512, fetch: 640 };
    if (isPhone) return { size: 768, fetch: 828 };
    return { size: 1024, fetch: 1080 };
}

function emptyTexture(): DataTexture {
    const texture = new DataTexture(new Uint8Array(4), 1, 1, RGBAFormat, UnsignedByteType);
    texture.needsUpdate = true;
    return texture;
}

interface Side {
    front: Texture | null;
    back: Texture | null;
}

export function GarmentHero({ item, color, variantImage = null, light, stock, onMesh, tier, isPhone }: GarmentHeroProps) {
    const gl = useThree((state) => state.gl);
    const invalidate = useThree((state) => state.invalidate);
    const frame = heroFrame(tier, isPhone);
    const anisotropy = Math.min(tier === "low" ? 4 : 8, gl.capabilities.getMaxAnisotropy());
    // Fine enough that the bulge's edge seen at an angle is a curve, not a staircase of cells
    const segments: [number, number] = tier === "low" ? [24, 34] : [60, 84];

    const assets = useMemo(() => {
        const empty = emptyTexture();
        const geometry = createClothGeometry(segments[0], segments[1]);
        const material = createClothMaterial({ tier, light, hero: true, placeholder: empty, texel: 1.5 / frame.size, thickLod: Math.log2(frame.size / 32) });
        return { empty, geometry, material };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [tier, light, frame.size]);
    useEffect(
        () => () => {
            assets.geometry.dispose();
            assets.material.dispose();
            assets.empty.dispose();
        },
        [assets]
    );

    const mesh = useRef<Mesh>(null);
    const handOver = useRef(onMesh);
    useEffect(() => {
        handOver.current = onMesh;
    }, [onMesh]);
    useEffect(() => {
        const node = mesh.current;
        handOver.current(node);
        return () => handOver.current(null);
    }, [assets]);
    /** What A and B show, the textures this hero owns, and the wipe's clock */
    const state = useRef({
        a: { front: null, back: null } as Side,
        b: { front: null, back: null } as Side,
        owned: new Set<Texture>(),
        wipeFrom: -1,
        sequence: 0,
        shown: "" as string,
        /** The rail's small picture stands in until the full one lands */
        placeholder: false,
    });

    const uniforms = (assets.material as ShaderMaterial).uniforms;

    const setSide = (which: "A" | "B", side: Side, prepared: Pick<PreparedGarment, "box" | "hoodBase" | "shoulder" | "fabric" | "photo">) => {
        const vectors = shapeVectors(clothShape(item, prepared), 1, 0);
        uniforms[`uFront${which}`].value = side.front ?? side.back ?? assets.empty;
        uniforms[`uBack${which}`].value = side.back ?? side.front ?? assets.empty;
        const has = uniforms.uHas.value as number[];
        has[which === "A" ? 0 : 1] = side.front ? 1 : 0;
        has[which === "A" ? 2 : 3] = side.back ? 1 : 0;
        uniforms[`uShape${which}`].value = vectors.shape;
        uniforms[`uMisc${which}`].value = vectors.misc;
        uniforms[`uTint${which}`].value = vectors.tint;
    };

    const release = (side: Side, keep: Side) => {
        const s = state.current;
        for (const texture of [side.front, side.back]) {
            if (!texture || texture === keep.front || texture === keep.back) continue;
            if (s.owned.delete(texture)) texture.dispose();
        }
    };

    // Fresh state per product: nothing shown until the rail's small picture (below) or the full one lands
    useEffect(() => {
        const s = state.current;
        const measured = estimatedPrepared(item);
        s.a = { front: null, back: null };
        s.b = { front: null, back: null };
        s.shown = "";
        s.placeholder = false;
        uniforms.uWipe.value = 0;
        setSide("A", s.a, measured);
        setSide("B", s.a, measured);
        invalidate();
        return () => {
            s.sequence++;
            for (const texture of s.owned) texture.dispose();
            s.owned.clear();
            s.a = { front: null, back: null };
            s.b = { front: null, back: null };
            s.shown = "";
            s.placeholder = false;
            s.wipeFrom = -1;
            setContinuous("garment-wipe", false);
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [item.id, assets]);

    const stockRef = useRef(stock);
    useEffect(() => {
        stockRef.current = stock;
        invalidate();
    }, [stock, invalidate]);

    // The full pictures for the colour; a new colour wipes in
    const frontSrc = heroFront(item, color, variantImage);
    const backSrc = variantImage ? null : heroBack(item, color);
    useEffect(() => {
        const s = state.current;
        const key = `${frontSrc ?? ""}|${backSrc ?? ""}`;
        if (key === s.shown || (!frontSrc && !backSrc)) return;
        const sequence = ++s.sequence;
        const options = { size: frame.size, fetchWidth: frame.fetch, shape: shapeFor(item) };
        const load = (src: string | null) => (src ? preparedGarmentImage(src, options).catch(() => null) : Promise.resolve(null));
        void Promise.all([load(frontSrc), load(backSrc)]).then(([front, back]) => {
            if (sequence !== s.sequence || (!front && !back)) return;
            // A wipe still running finishes now
            if (s.wipeFrom >= 0) {
                release(s.a, s.b);
                s.a = s.b;
                s.wipeFrom = -1;
            }
            const next: Side = {
                front: front ? heroTexture(front, anisotropy) : null,
                back: back ? heroTexture(back, anisotropy) : null,
            };
            for (const texture of [next.front, next.back]) if (texture) s.owned.add(texture);
            const measured = (front ?? back) as PreparedGarment;
            // Straight swap: a sharper copy of the rail's picture of this colour, nothing shown yet, or reduced motion
            const sharper = s.shown === "" && s.placeholder && (stockRef.current?.shows.get(item.id) ?? null) === color;
            const nothing = !s.a.front && !s.a.back;
            const reduced = useRoomStore.getState().reducedMotion;
            s.shown = key;
            if (sharper || nothing || reduced) {
                // A sharper copy of what's showing, or reduced motion: a straight swap
                const old = s.a;
                s.a = next;
                s.b = next;
                setSide("A", next, measured);
                setSide("B", next, measured);
                uniforms.uWipe.value = 0;
                release(old, next);
            } else {
                s.b = next;
                setSide("B", next, measured);
                uniforms.uWipe.value = 0;
                s.wipeFrom = performance.now();
                setContinuous("garment-wipe", true);
            }
            invalidate();
        });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [frontSrc, backSrc, assets, item.id]);

    useFrame(() => {
        const s = state.current;
        // The rail's picture, once the rail has it, until the full one lands
        const rail = stockRef.current;
        if (!s.placeholder && s.shown === "" && rail?.measured.has(item.id)) {
            const small = rail.layerTexture(item.id);
            s.placeholder = true;
            if (small) {
                s.owned.add(small);
                s.a = { front: small, back: null };
                s.b = s.a;
                const measured = rail.measured.get(item.id) ?? estimatedPrepared(item);
                setSide("A", s.a, measured);
                setSide("B", s.a, measured);
                invalidate();
            }
        }
        if (s.wipeFrom < 0) return;
        const t = Math.min(1, (performance.now() - s.wipeFrom) / WIPE_MS);
        // Ease in-out: the edge eases off the collar and settles at the hem
        uniforms.uWipe.value = t * t * (3 - 2 * t);
        if (t >= 1) {
            const old = s.a;
            s.a = s.b;
            // B becomes A: copy its uniforms across
            for (const name of ["Front", "Back"] as const) uniforms[`u${name}A`].value = uniforms[`u${name}B`].value;
            for (const name of ["Shape", "Misc", "Tint"] as const) uniforms[`u${name}A`].value = [...(uniforms[`u${name}B`].value as number[])];
            const has = uniforms.uHas.value as number[];
            has[0] = has[1];
            has[2] = has[3];
            uniforms.uWipe.value = 0;
            release(old, s.a);
            s.wipeFrom = -1;
            setContinuous("garment-wipe", false);
        }
        invalidate();
    });

    return <mesh ref={mesh} geometry={assets.geometry} material={assets.material} matrixAutoUpdate={false} raycast={() => null} />;
}
