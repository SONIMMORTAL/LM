"use client";
"use no memo";

import { useEffect, useMemo } from "react";
import {
    BoxGeometry,
    BufferGeometry,
    CanvasTexture,
    CatmullRomCurve3,
    CylinderGeometry,
    Float32BufferAttribute,
    LinearMipmapLinearFilter,
    PlaneGeometry,
    SRGBColorSpace,
    TorusGeometry,
    TubeGeometry,
    Vector3,
} from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { RACK_BAY, RACK_RAIL, ROOM, cableY } from "@/lib/room/stations";
import { roomTextureSizes } from "@/lib/room/texture-sizes";
import type { QualityTier } from "@/lib/room/tier";
import type { RackLight } from "../materials/garment-cloth";
import { createPropMaterial } from "../materials/garment-props";
import { selectBakedPart, useRoomStore } from "../store";
import { noRaycast } from "./Lights";

/**
 * The clothing rail's display bay, after the reference's bright backdrop but in the trap
 * house: a stretch of the left wall's brick rolled over in off-white (whitewash, the brick's
 * relief still showing, a rough roller edge where the paint stops), washed by a slim LED bar
 * along its top, with the rail itself, a 5 mm steel cable with a slight sag, strung between two
 * wall standoffs with eyes and turnbuckles. The wall's light is painted into its texture (the
 * bar's wash at the top, falling off toward the floor and the ends), so it reads lit on every
 * tier without a real-time light. One draw call: the steel (cable, standoffs, the bar and its
 * glowing diffuser) and the painted wall (alpha-tested at its rough edge), on the rack's prop
 * shader.
 */

const WALL_X = ROOM.min[0] + 0.004;

// ── The painted wall ───────────────────────────────────────────────────────────

/** Deterministic noise so the paint and the bricks stay put */
function seeded(seed: number): () => number {
    let s = seed;
    return () => {
        s = (s * 16807) % 2147483647;
        return (s - 1) / 2147483646;
    };
}

/**
 * Paint the bay: whitewashed running-bond brick (215 × 65 mm with 10 mm joints), each brick a
 * hair different, the joints a shade deeper with a soft shadow under each course; then the
 * light (the LED bar's wash at the top, a gentle fall toward the floor and the ends) and a
 * rough roller edge on three sides
 */
function paintBay(canvas: HTMLCanvasElement): void {
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const width = canvas.width;
    const height = canvas.height;
    const metresWide = RACK_BAY.zTo - RACK_BAY.zFrom;
    const metresHigh = RACK_BAY.top;
    const px = width / metresWide;
    const py = height / metresHigh;
    const random = seeded(4271);

    // Joints first, then the bricks over them
    ctx.fillStyle = "#e3dfd8";
    ctx.fillRect(0, 0, width, height);
    const course = 0.075;
    const brick = 0.225;
    const joint = 0.01;
    for (let row = 0; row * course < metresHigh + course; row++) {
        const yTop = height - (row + 1) * course * py;
        const offset = row % 2 === 0 ? 0 : brick / 2;
        for (let b = -1; b * brick < metresWide + brick; b++) {
            const x0 = (b * brick + offset) * px;
            const tone = 234 + Math.round((random() - 0.5) * 5);
            const warm = Math.round(random() * 3);
            ctx.fillStyle = `rgb(${tone + warm}, ${tone}, ${tone - 6 + warm})`;
            ctx.fillRect(x0 + (joint / 2) * px, yTop + (joint / 2) * py, (brick - joint) * px, (course - joint) * py);
            // The course's lower lip catches the light, the joint under it sits in shadow
            ctx.fillStyle = "rgba(255, 255, 255, 0.12)";
            ctx.fillRect(x0 + (joint / 2) * px, yTop + (joint / 2) * py, (brick - joint) * px, Math.max(1, 0.004 * py));
            ctx.fillStyle = "rgba(120, 110, 96, 0.07)";
            ctx.fillRect(x0 + (joint / 2) * px, yTop + (course - joint / 2) * py - Math.max(1, 0.005 * py), (brick - joint) * px, Math.max(1, 0.005 * py));
        }
    }
    // The paint's own grain: fine speckle and a few roller streaks
    const speckles = Math.round((width * height) / 90);
    for (let i = 0; i < speckles; i++) {
        const light = random() < 0.5;
        ctx.fillStyle = light ? `rgba(255,255,252,${0.12 + random() * 0.2})` : `rgba(140,128,112,${0.05 + random() * 0.09})`;
        ctx.fillRect(random() * width, random() * height, 1 + random() * 2.2, 1 + random() * 1.4);
    }
    for (let i = 0; i < 26; i++) {
        const x = random() * width;
        const w = (0.15 + random() * 0.3) * px;
        const gradient = ctx.createLinearGradient(x, 0, x + w, 0);
        gradient.addColorStop(0, "rgba(255,255,255,0)");
        gradient.addColorStop(0.5, `rgba(255,255,255,${0.04 + random() * 0.05})`);
        gradient.addColorStop(1, "rgba(255,255,255,0)");
        ctx.fillStyle = gradient;
        ctx.fillRect(x, random() * height * 0.4, w, height * (0.5 + random() * 0.5));
    }

    // The light: multiply a fall-off over the paint, then the bar's wash on top
    ctx.globalCompositeOperation = "multiply";
    const vertical = ctx.createLinearGradient(0, 0, 0, height);
    const at = (y: number) => 1 - y / metresHigh;
    vertical.addColorStop(0, "rgb(214, 210, 202)");
    vertical.addColorStop(at(RACK_BAY.ledY + 0.02), "rgb(236, 233, 228)");
    vertical.addColorStop(at(1.75), "rgb(255, 255, 255)");
    vertical.addColorStop(at(1.0), "rgb(246, 244, 240)");
    vertical.addColorStop(at(0.45), "rgb(214, 210, 203)");
    vertical.addColorStop(1, "rgb(168, 162, 154)");
    ctx.fillStyle = vertical;
    ctx.fillRect(0, 0, width, height);
    const across = ctx.createLinearGradient(0, 0, width, 0);
    across.addColorStop(0, "rgb(196, 192, 186)");
    across.addColorStop(0.12, "rgb(244, 242, 238)");
    across.addColorStop(0.3, "rgb(255, 255, 255)");
    across.addColorStop(0.7, "rgb(255, 255, 255)");
    across.addColorStop(0.88, "rgb(244, 242, 238)");
    across.addColorStop(1, "rgb(196, 192, 186)");
    ctx.fillStyle = across;
    ctx.fillRect(0, 0, width, height);
    ctx.globalCompositeOperation = "source-over";
    // The bar's wash: bright just under it, fading down the wall over half a metre; a shadow line above it
    const ledY = (1 - RACK_BAY.ledY / metresHigh) * height;
    const wash = ctx.createLinearGradient(0, ledY, 0, ledY + 0.55 * py);
    wash.addColorStop(0, "rgba(255, 249, 238, 0.55)");
    wash.addColorStop(0.25, "rgba(255, 249, 238, 0.2)");
    wash.addColorStop(1, "rgba(255, 249, 238, 0)");
    ctx.fillStyle = wash;
    ctx.fillRect(0, ledY, width, 0.55 * py);
    const above = ctx.createLinearGradient(0, ledY - 0.07 * py, 0, ledY);
    above.addColorStop(0, "rgba(60, 52, 44, 0)");
    above.addColorStop(1, "rgba(60, 52, 44, 0.22)");
    ctx.fillStyle = above;
    ctx.fillRect(0, ledY - 0.07 * py, width, 0.07 * py);
    // Where the wall meets the floor
    const floor = ctx.createLinearGradient(0, height - 0.18 * py, 0, height);
    floor.addColorStop(0, "rgba(40, 34, 28, 0)");
    floor.addColorStop(1, "rgba(40, 34, 28, 0.32)");
    ctx.fillStyle = floor;
    ctx.fillRect(0, height - 0.18 * py, width, 0.18 * py);

    // The roller's edge: the paint thins out unevenly over the last few centimetres (top and ends)
    ctx.globalCompositeOperation = "destination-out";
    const band = 0.05;
    const edgeNoise = seeded(77);
    const bite = (x: number, y: number, w: number, h: number, alpha: number) => {
        ctx.fillStyle = `rgba(0,0,0,${alpha})`;
        ctx.fillRect(x, y, w, h);
    };
    for (let i = 0; i < 1600; i++) {
        const along = edgeNoise();
        const depth = Math.pow(edgeNoise(), 2.2) * band;
        const size = (0.006 + edgeNoise() * 0.02) * px;
        const alpha = 0.35 + edgeNoise() * 0.6;
        bite(along * width, depth * py - size / 2, size * 1.6, size, alpha);
        if (i % 2 === 0) {
            bite(depth * px - size / 2, along * height, size, size * 1.8, alpha);
            bite(width - depth * px - size / 2, (1 - along) * height, size, size * 1.8, alpha);
        }
    }
    const fade = (x0: number, y0: number, x1: number, y1: number, rect: [number, number, number, number]) => {
        const gradient = ctx.createLinearGradient(x0, y0, x1, y1);
        gradient.addColorStop(0, "rgba(0,0,0,1)");
        gradient.addColorStop(1, "rgba(0,0,0,0)");
        ctx.fillStyle = gradient;
        ctx.fillRect(...rect);
    };
    fade(0, 0, 0, 0.012 * py, [0, 0, width, 0.012 * py]);
    fade(0, 0, 0.012 * px, 0, [0, 0, 0.012 * px, height]);
    fade(width, 0, width - 0.012 * px, 0, [width - 0.012 * px, 0, 0.012 * px, height]);
    ctx.globalCompositeOperation = "source-over";
}

// ── The steel ──────────────────────────────────────────────────────────────────

function withGlow(geometry: BufferGeometry, glow: number): BufferGeometry {
    const out = geometry.index ? geometry.toNonIndexed() : geometry;
    const clean = new BufferGeometry();
    clean.setAttribute("position", out.getAttribute("position"));
    clean.setAttribute("normal", out.getAttribute("normal"));
    clean.setAttribute("uv", out.getAttribute("uv"));
    clean.setAttribute("aGlow", new Float32BufferAttribute(new Array(out.getAttribute("position").count).fill(glow), 1));
    return clean;
}

/** The cable (a sagging tube), its standoffs, eyes and turnbuckles, and the LED bar on its brackets */
function hardwareGeometry(low: boolean, withWall: boolean): BufferGeometry {
    const parts: BufferGeometry[] = [];
    const steel: BufferGeometry[] = [];
    const { x, radius, zFrom, zTo } = RACK_RAIL;
    // The cable: its centre a radius under the top the hooks ride on
    const points: Vector3[] = [];
    const samples = 24;
    for (let i = 0; i <= samples; i++) {
        const z = zFrom + 0.03 + ((zTo - zFrom - 0.06) * i) / samples;
        points.push(new Vector3(x, cableY(z) - radius, z));
    }
    steel.push(new TubeGeometry(new CatmullRomCurve3(points), low ? 60 : 120, radius, low ? 5 : 6, false));
    for (const [z, sign] of [
        [zFrom, 1],
        [zTo, -1],
    ] as const) {
        const y = cableY(z) - radius;
        // The standoff: a wall flange and a steel rod out to an eye the cable ties to
        const flange = new CylinderGeometry(0.032, 0.034, 0.01, low ? 14 : 20);
        flange.rotateZ(Math.PI / 2);
        flange.translate(ROOM.min[0] + 0.005, y + 0.014, z);
        steel.push(flange);
        const rod = new CylinderGeometry(0.008, 0.008, RACK_RAIL.standoff, low ? 8 : 12);
        rod.rotateZ(Math.PI / 2);
        rod.translate(ROOM.min[0] + RACK_RAIL.standoff / 2, y + 0.014, z);
        steel.push(rod);
        const eye = new TorusGeometry(0.009, 0.0022, 6, low ? 10 : 14);
        eye.translate(x, y + 0.005, z);
        steel.push(eye);
        // A turnbuckle a little way along the cable
        const body = new CylinderGeometry(0.0045, 0.0045, 0.06, low ? 6 : 8);
        body.rotateX(Math.PI / 2);
        body.translate(x, y, z + sign * 0.045);
        steel.push(body);
    }
    // The LED bar: an aluminium profile on three brackets, its diffuser along the underside
    const ledX = ROOM.min[0] + RACK_BAY.ledOut;
    const length = RACK_BAY.zTo - RACK_BAY.zFrom - 0.16;
    const middle = (RACK_BAY.zFrom + RACK_BAY.zTo) / 2;
    const profile = new BoxGeometry(0.042, 0.026, length);
    profile.translate(ledX, RACK_BAY.ledY, middle);
    steel.push(profile);
    for (const t of [-0.45, 0, 0.45]) {
        const bracket = new BoxGeometry(RACK_BAY.ledOut - 0.02, 0.012, 0.02);
        bracket.translate(ROOM.min[0] + (RACK_BAY.ledOut - 0.02) / 2, RACK_BAY.ledY + 0.006, middle + t * length);
        steel.push(bracket);
    }
    const diffuser = new BoxGeometry(0.03, 0.004, length - 0.02);
    diffuser.translate(ledX - 0.002, RACK_BAY.ledY - 0.0145, middle);
    // The painted wall itself (drawn from its picture, unlit)
    const metresWide = RACK_BAY.zTo - RACK_BAY.zFrom;
    const plane = new PlaneGeometry(metresWide, RACK_BAY.top);
    // Face +x, the picture's left at the bay's +z end (the left as you face the wall)
    plane.rotateY(Math.PI / 2);
    plane.translate(WALL_X, RACK_BAY.top / 2, middle);
    parts.push(...steel.map((g) => withGlow(g, 0)), withGlow(diffuser, 1));
    if (withWall) parts.push(withGlow(plane, 2));
    const merged = mergeGeometries(parts);
    steel.forEach((g) => g.dispose());
    diffuser.dispose();
    plane.dispose();
    if (!merged) throw new Error("bay hardware geometry");
    merged.computeBoundingSphere();
    return merged;
}

/** The painted wall plane's world bounds (bake/bounds-check compares them with the glb's rack.bay-wall) */
export function bayWallBounds(): { min: [number, number, number]; max: [number, number, number] } {
    return { min: [WALL_X, 0, RACK_BAY.zFrom], max: [WALL_X, RACK_BAY.top, RACK_BAY.zTo] };
}

export interface GarmentBayProps {
    tier: QualityTier;
    isPhone: boolean;
    light: RackLight;
}

export function GarmentBay({ tier, isPhone, light }: GarmentBayProps) {
    // The baked room draws the painted wall (rack.bay-wall): no plane, no canvas
    const bakedWall = useRoomStore(selectBakedPart("rack.bay-wall"));
    // The painted wall's picture, then one geometry for the steel, the bar's diffuser and the wall
    const wall = useMemo(() => {
        if (bakedWall) return null;
        const metresWide = RACK_BAY.zTo - RACK_BAY.zFrom;
        // 2048 px across 3.8 m on desktop Mid and High; 1024 on Low desktops and Mid phones (their
        // texture budget is tighter), 512 on Low phones (lib/room/texture-sizes)
        const width = roomTextureSizes(tier, isPhone).bayWall;
        const height = Math.round((width * RACK_BAY.top) / metresWide);
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        paintBay(canvas);
        const texture = new CanvasTexture(canvas);
        texture.colorSpace = SRGBColorSpace;
        texture.minFilter = LinearMipmapLinearFilter;
        texture.generateMipmaps = true;
        texture.anisotropy = tier === "low" ? 2 : 8;
        return texture;
    }, [tier, isPhone, bakedWall]);
    useEffect(() => () => wall?.dispose(), [wall]);

    const steel = useMemo(
        () => ({
            geometry: hardwareGeometry(tier === "low", wall !== null),
            material: createPropMaterial({ kind: "hardware", light, color: "#c9ccd0", wall: wall ?? undefined }),
        }),
        [tier, light, wall]
    );
    useEffect(
        () => () => {
            steel.geometry.dispose();
            steel.material.dispose();
        },
        [steel]
    );

    return (
        <>
            <mesh geometry={steel.geometry} material={steel.material} raycast={noRaycast} />
        </>
    );
}

