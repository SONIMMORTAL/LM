"use client";
"use no memo";

import { useEffect, useMemo, type ReactNode } from "react";
import { useThree, type ThreeEvent } from "@react-three/fiber";
import { Html } from "./Html";
import { BoxGeometry, BufferGeometry, Float32BufferAttribute, LineBasicMaterial, MeshBasicMaterial, type WebGLRenderer } from "three";
import type { Vec3 } from "@/lib/room/stations";
import { useRoomStore } from "../store";

export interface HotspotProps {
    /** store.hoveredId while the pointer is over it: a StationId or an item slug */
    id: string;
    /** Shown in the drei Html label on hover, and used as the aria name elsewhere */
    label: string;
    /** The invisible hit box's centre and size, metres */
    position: Vec3;
    size: Vec3;
    rotation?: Vec3;
    onSelect: () => void;
    /** Where the label floats, relative to `position` (default: just above the box) */
    labelOffset?: Vec3;
    /** "hover" (default) or always shown, as on the placeholders */
    labelMode?: "hover" | "always";
    /** Makes the label a real link (a placeholder at its own station): `href` plus the click handler */
    labelLink?: { href: string; text: string; onFollow: () => void };
    disabled?: boolean;
    /** Still takes the pointer, but shows neither its label nor its brackets (the cashier while he moves or speaks) */
    quiet?: boolean;
    /** Visible geometry that should get the hover rim. Rendered as-is in the parent's space (not moved to `position`) */
    children?: ReactNode;
}

interface HotspotMaterials {
    /** The hit proxy never draws: material.visible false skips the draw call but still raycasts */
    proxy: MeshBasicMaterial;
    /** Focus brackets at the box corners, drawn over everything */
    rim: LineBasicMaterial;
}

/**
 * Shared by every hotspot on one canvas. Per renderer, not module-wide: three hangs the
 * renderer's dispose listener on each material it draws, so a module singleton would keep
 * every torn-down renderer alive; keyed weakly, the pair goes with its renderer.
 */
const materialsByRenderer = new WeakMap<WebGLRenderer, HotspotMaterials>();

function hotspotMaterials(gl: WebGLRenderer): HotspotMaterials {
    let materials = materialsByRenderer.get(gl);
    if (!materials) {
        materials = {
            proxy: new MeshBasicMaterial({ visible: false }),
            rim: new LineBasicMaterial({ color: "#faf9f6", transparent: true, opacity: 0.9, depthTest: false, toneMapped: false }),
        };
        materialsByRenderer.set(gl, materials);
    }
    return materials;
}

/** Pointer travel (px) past which a press is a drag, not a click */
const CLICK_SLOP = 8;

/** Short L-shaped brackets on the eight corners of a w × h × d box */
function bracketGeometry(w: number, h: number, d: number): BufferGeometry {
    const points: number[] = [];
    const k = 0.22;
    for (const sx of [-1, 1]) {
        for (const sy of [-1, 1]) {
            for (const sz of [-1, 1]) {
                const x = (sx * w) / 2;
                const y = (sy * h) / 2;
                const z = (sz * d) / 2;
                points.push(x, y, z, x - sx * w * k, y, z);
                points.push(x, y, z, x, y - sy * h * k, z);
                points.push(x, y, z, x, y, z - sz * d * k);
            }
        }
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new Float32BufferAttribute(points, 3));
    return geometry;
}

function noRaycast(): void {}

/** The pointer cursor goes on the stage, which owns the pointer stream (eventSource) */
function styleCursor(stage: HTMLElement | undefined, pointer: boolean): void {
    if (stage) stage.style.cursor = pointer ? "pointer" : "";
}

/**
 * An invisible low-poly hit proxy with hover feedback: pointer cursor on the stage,
 * store.setHovered on over/out, corner brackets round the box, and a drei Html label (labels
 * only, no transform mode, kept under the HUD's z-index). Clicks stop propagating; drags
 * don't count as clicks. Keyboard access is the RoomMap's job, not this component's.
 */
export function Hotspot({
    id,
    label,
    position,
    size,
    rotation,
    onSelect,
    labelOffset,
    labelMode = "hover",
    labelLink,
    disabled = false,
    quiet = false,
    children,
}: HotspotProps) {
    const hovered = useRoomStore((state) => state.hoveredId === id);
    const stage = useThree((state) => state.events.connected) as HTMLElement | undefined;
    const gl = useThree((state) => state.gl);
    const materials = hotspotMaterials(gl);
    const [w, h, d] = size;

    const geometry = useMemo(() => new BoxGeometry(w, h, d), [w, h, d]);
    const brackets = useMemo(() => bracketGeometry(w, h, d), [w, h, d]);
    useEffect(
        () => () => {
            geometry.dispose();
            brackets.dispose();
        },
        [geometry, brackets]
    );

    const setCursor = (on: boolean) => styleCursor(stage, on);

    // Leaving while hovered (or being disabled mid-hover) mustn't strand the cursor or hover state
    useEffect(() => {
        if (!disabled) return;
        if (useRoomStore.getState().hoveredId === id) useRoomStore.getState().setHovered(null);
    }, [disabled, id]);
    useEffect(
        () => () => {
            if (useRoomStore.getState().hoveredId === id) {
                useRoomStore.getState().setHovered(null);
                styleCursor(stage, false);
            }
        },
        [id, stage]
    );

    // A disabled hotspot lets events through to whatever is behind it
    const onOver = (event: ThreeEvent<PointerEvent>) => {
        if (disabled) return;
        event.stopPropagation();
        useRoomStore.getState().setHovered(id);
        setCursor(true);
    };
    const onOut = () => {
        if (useRoomStore.getState().hoveredId === id) useRoomStore.getState().setHovered(null);
        setCursor(false);
    };
    const onClick = (event: ThreeEvent<MouseEvent>) => {
        if (disabled) return;
        event.stopPropagation();
        if (event.delta > CLICK_SLOP) return;
        onSelect();
    };

    const showLabel = !disabled && !quiet && (labelMode === "always" || hovered || Boolean(labelLink));
    const labelAt: [number, number, number] = labelOffset ? [labelOffset[0], labelOffset[1], labelOffset[2]] : [0, h / 2 + 0.12, 0];

    return (
        <>
            {children}
            <group position={[position[0], position[1], position[2]]} rotation={rotation ? [rotation[0], rotation[1], rotation[2]] : undefined}>
                <mesh geometry={geometry} material={materials.proxy} onPointerOver={onOver} onPointerOut={onOut} onClick={onClick} />
                {hovered && !disabled && !quiet && <lineSegments geometry={brackets} material={materials.rim} raycast={noRaycast} renderOrder={10} />}
                {showLabel && (
                    <Html position={labelAt} center zIndexRange={[30, 0]} pointerEvents={labelLink ? "auto" : "none"}>
                        {labelLink ? (
                            <a
                                href={labelLink.href}
                                onClick={(event) => {
                                    if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
                                    event.preventDefault();
                                    labelLink.onFollow();
                                }}
                                className="block whitespace-nowrap rounded-full border border-[#faf9f6]/40 bg-[#141714]/85 px-3.5 py-1.5 text-[11px] font-semibold uppercase tracking-[0.18em] text-[#faf9f6] shadow-lg transition-colors hover:bg-[#faf9f6] hover:text-[#141714] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#faf9f6]"
                            >
                                {labelLink.text} <span aria-hidden>→</span>
                            </a>
                        ) : (
                            <span
                                className={`pointer-events-none block select-none whitespace-nowrap rounded-full border px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.18em] shadow-lg transition-colors ${
                                    hovered
                                        ? "border-[#faf9f6] bg-[#faf9f6] text-[#141714]"
                                        : "border-[#faf9f6]/25 bg-[#141714]/75 text-[#faf9f6]"
                                }`}
                            >
                                {label}
                            </span>
                        )}
                    </Html>
                )}
            </group>
        </>
    );
}
