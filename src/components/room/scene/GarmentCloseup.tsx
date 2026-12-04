"use client";
"use no memo";

import { useEffect, useMemo, useRef } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import { DataTexture, RGBAFormat, UnsignedByteType, type Mesh, type ShaderMaterial, type Texture } from "three";
import type { GarmentForm } from "@/lib/room/garment-rail";
import { GARMENT_FRAME, GARMENT_FRAME_2X, type RoomColourShots } from "@/lib/room/garment-shots";
import type { RoomGarment } from "@/lib/room/rack";
import type { QualityTier } from "@/lib/room/tier";
import { createGarmentGeometry, createGarmentMaterial, formVectors, garmentGrid } from "../materials/garment-inflate";
import { useRoomStore } from "../store";
import { loadGarmentPicture, pictureTexture, shapeTexture } from "../textures/garment-stream";
import { setContinuous } from "./Ticker";

/**
 * The garment you picked, at full resolution: the same cloth as the rail (materials/garment-
 * inflate, its close-up variant) with its own front and back pictures in the chosen colour,
 * decoded 1440 px wide on desktop High, 1080 on desktop Mid (from the same 1440 renders: about
 * one texel per device pixel at Mid's DPR, and half the memory) and 720 on Low and phones (all
 * a phone's screen can show at the tier's resolution). A new colour wipes down from the collar to the hem in
 * 450 ms (a cut under reduced motion). The back is the colour's real back render (blank where
 * nothing is printed there); a colour with no back picture can't be turned past the side.
 *
 * The rack owns where it is and how it moves: it gets the mesh through `onMesh` and writes its
 * matrix and form uniforms from its own frame loop, so the close-up and the rail never drift
 * apart, and it hides the rail's copy once `onState` says the front has landed.
 */

export interface CloseupState {
    /** The front picture is showing */
    ready: boolean;
    /** A real back picture is loaded for what's showing */
    hasBack: boolean;
    /** A colour wipe is running */
    wiping: boolean;
}

export interface GarmentCloseupProps {
    item: RoomGarment;
    /** The colour to show (the store's choice, or the rail's as it goes back) */
    color: string | null;
    form: GarmentForm;
    /** The garment's shape field bytes (from the rail's textures), once they've landed */
    getShape: () => Uint8Array | null;
    tier: QualityTier;
    isPhone: boolean;
    onMesh: (mesh: Mesh | null) => void;
    onState: (state: CloseupState) => void;
}

const WIPE_MS = 450;

interface Side {
    front: Texture | null;
    back: Texture | null;
}

function emptyTexture(): DataTexture {
    const texture = new DataTexture(new Uint8Array(4), 1, 1, RGBAFormat, UnsignedByteType);
    texture.needsUpdate = true;
    return texture;
}

/** Desktop Mid's close-up pictures: the 1440 renders decoded at 1.5× the rail's 720 */
const GARMENT_FRAME_MID = { width: (GARMENT_FRAME.width * 3) / 2, height: (GARMENT_FRAME.height * 3) / 2 } as const;

export function GarmentCloseup({ item, color, form, getShape, tier, isPhone, onMesh, onState }: GarmentCloseupProps) {
    const gl = useThree((state) => state.gl);
    const invalidate = useThree((state) => state.invalidate);
    const sharp = tier !== "low" && !isPhone;
    const size = !sharp ? GARMENT_FRAME : tier === "high" ? GARMENT_FRAME_2X : GARMENT_FRAME_MID;
    const anisotropy = Math.min(tier === "low" ? 4 : 8, gl.capabilities.getMaxAnisotropy());

    const assets = useMemo(() => {
        const empty = emptyTexture();
        const [columns, rows] = garmentGrid(tier, "hero");
        const geometry = createGarmentGeometry(columns, rows);
        const material = createGarmentMaterial({ hero: true, coverage: tier !== "low", grid: columns, shape: empty, placeholder: empty });
        return { empty, geometry, material };
    }, [tier]);
    useEffect(
        () => () => {
            assets.geometry.dispose();
            assets.material.dispose();
            assets.empty.dispose();
        },
        [assets]
    );
    const uniforms = (assets.material as ShaderMaterial).uniforms;

    // The shape field as its own texture, picked up as soon as the rail has it (a deep link can
    // open the close-up before it lands); until then the close-up stays hidden
    const shapeTex = useRef<DataTexture | null>(null);
    const fetchShape = useRef(getShape);
    useEffect(() => {
        fetchShape.current = getShape;
    }, [getShape]);
    useEffect(
        () => () => {
            shapeTex.current?.dispose();
            shapeTex.current = null;
        },
        [assets]
    );

    // The form: what the rack's frame loop doesn't move (it writes squash and motion each frame)
    useEffect(() => {
        const vectors = formVectors(form);
        uniforms.uFormA.value = vectors.a;
        uniforms.uFormB.value = vectors.b;
        const height = form.width * (GARMENT_FRAME.height / GARMENT_FRAME.width);
        // The wipe runs over the garment itself, collar to hem (v is 1 at the frame's top)
        uniforms.uWipeRange.value = [1 - (form.frameTop - form.top) / height, 1 - (form.frameTop - form.bottom) / height];
        invalidate();
    }, [form, uniforms, invalidate]);

    const mesh = useRef<Mesh>(null);
    const handOver = useRef(onMesh);
    const report = useRef(onState);
    useEffect(() => {
        handOver.current = onMesh;
        report.current = onState;
    }, [onMesh, onState]);
    useEffect(() => {
        const node = mesh.current;
        handOver.current(node);
        return () => handOver.current(null);
    }, [assets]);

    const state = useRef({
        a: { front: null, back: null } as Side,
        b: { front: null, back: null } as Side,
        owned: new Set<Texture>(),
        wipeFrom: -1,
        sequence: 0,
        shown: "",
    });

    const setSide = (which: "A" | "B", side: Side) => {
        uniforms[`uFront${which}`].value = side.front ?? assets.empty;
        uniforms[`uBack${which}`].value = side.back ?? side.front ?? assets.empty;
        const has = uniforms.uHasBack.value as number[];
        has[which === "A" ? 0 : 1] = side.back ? 1 : 0;
    };
    const tell = () => {
        const s = state.current;
        report.current({ ready: s.a.front !== null && shapeTex.current !== null, hasBack: s.wipeFrom >= 0 ? s.b.back !== null : s.a.back !== null, wiping: s.wipeFrom >= 0 });
    };
    const release = (side: Side, keep: Side) => {
        const s = state.current;
        for (const texture of [side.front, side.back]) {
            if (!texture || texture === keep.front || texture === keep.back) continue;
            if (s.owned.delete(texture)) texture.dispose();
        }
    };

    // Fresh per product
    useEffect(() => {
        const s = state.current;
        s.a = { front: null, back: null };
        s.b = { front: null, back: null };
        s.shown = "";
        uniforms.uWipe.value = 0;
        setSide("A", s.a);
        setSide("B", s.a);
        tell();
        return () => {
            s.sequence++;
            for (const texture of s.owned) texture.dispose();
            s.owned.clear();
            s.a = { front: null, back: null };
            s.b = { front: null, back: null };
            s.shown = "";
            s.wipeFrom = -1;
            setContinuous("garment-wipe", false);
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [item.id, assets]);

    // The colour's pictures; a new colour wipes in over the old
    const colour = (color ? item.colours.find((c) => c.name === color) : item.colours[0]) as RoomColourShots | undefined;
    const frontSrc = (sharp ? colour?.front2x : null) ?? colour?.front ?? null;
    const backSrc = (sharp ? colour?.back2x : null) ?? colour?.back ?? null;
    useEffect(() => {
        const s = state.current;
        const key = `${frontSrc ?? ""}|${backSrc ?? ""}`;
        if (key === s.shown || !frontSrc) return;
        const sequence = ++s.sequence;
        const load = (src: string | null) => (src ? loadGarmentPicture(src, size.width, size.height).catch(() => null) : Promise.resolve(null));
        // The front first (it's what shows); the back follows without holding it up
        const frontJob = load(frontSrc);
        const backJob = load(backSrc);
        void frontJob.then((front) => {
            if (sequence !== s.sequence || !front) return;
            if (s.wipeFrom >= 0) {
                release(s.a, s.b);
                s.a = s.b;
                setSide("A", s.a);
                s.wipeFrom = -1;
            }
            const next: Side = { front: pictureTexture(front, anisotropy), back: null };
            s.owned.add(next.front as Texture);
            const reduced = useRoomStore.getState().reducedMotion;
            s.shown = key;
            if (!s.a.front || reduced) {
                const old = s.a;
                s.a = next;
                s.b = next;
                setSide("A", next);
                setSide("B", next);
                uniforms.uWipe.value = 0;
                release(old, next);
            } else {
                s.b = next;
                setSide("B", next);
                uniforms.uWipe.value = 0;
                s.wipeFrom = performance.now();
                setContinuous("garment-wipe", true);
            }
            tell();
            invalidate();
            void backJob.then((back) => {
                if (sequence !== s.sequence || !back) return;
                const texture = pictureTexture(back, anisotropy);
                s.owned.add(texture);
                next.back = texture;
                if (s.a === next) setSide("A", next);
                if (s.b === next) setSide("B", next);
                tell();
                invalidate();
            });
        });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [frontSrc, backSrc, assets, item.id]);

    useFrame(() => {
        const s = state.current;
        if (!shapeTex.current) {
            const pixels = fetchShape.current();
            if (pixels) {
                shapeTex.current = shapeTexture(pixels);
                uniforms.uShape.value = shapeTex.current;
                tell();
                invalidate();
            }
        }
        if (s.wipeFrom < 0) return;
        const t = Math.min(1, (performance.now() - s.wipeFrom) / WIPE_MS);
        uniforms.uWipe.value = t * t * (3 - 2 * t);
        if (t >= 1) {
            const old = s.a;
            s.a = s.b;
            setSide("A", s.a);
            uniforms.uWipe.value = 0;
            release(old, s.a);
            s.wipeFrom = -1;
            setContinuous("garment-wipe", false);
            tell();
        }
        invalidate();
    });

    return <mesh ref={mesh} geometry={assets.geometry} material={assets.material} matrixAutoUpdate={false} visible={false} raycast={() => null} renderOrder={4} />;
}
