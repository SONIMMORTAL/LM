"use client";
"use no memo";

import { useEffect, useMemo, useState } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import {
    BufferGeometry,
    CanvasTexture,
    Color,
    Euler,
    Float32BufferAttribute,
    InstancedBufferAttribute,
    InstancedMesh,
    Matrix4,
    Mesh,
    MeshBasicMaterial,
    MeshStandardMaterial,
    PlaneGeometry,
    Quaternion,
    SRGBColorSpace,
    Vector3,
    type Material,
} from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { SPRAY_CAN, SPRAY_CAN_SPOTS, TABLE_TOP_Y } from "@/lib/room/stations";
import { actuatorProfile, CAN_CELL_ATTRIBUTE, canBands, canProfile, capProfile, createCanMaterial, createPlasticMaterial, lathe } from "../materials/aerosol";
import { selectBaked, useRoomStore } from "../store";
import { whenInsertFontsReady } from "../textures/insert-canvas";
import { ATLAS_COLS, ATLAS_ROWS, CAN_COLOURS, drawCanAtlas, drawCanMatcap } from "../textures/spray-labels";
import { noRaycast } from "./Lights";

/**
 * 400 ml aerosol cans at real size (SPRAY_CAN: 66 mm across, 200 mm with the cap) at every
 * SPRAY_CAN_SPOTS spot: a cluster on the coffee table by the magazine, a group on the floor
 * under the right wall's pasted covers with one tipped over, a pair by the back wall. Some
 * wear their snap-on caps; the rest show the fat-cap actuator and the paint that's run down
 * from it, and two of the caps lie beside their cans. Decoration only: nothing to click.
 *
 * One lathe-turned body (materials/aerosol) instanced over every spot, each picking its
 * colourway from one label atlas (textures/spray-labels); caps and actuators are one static
 * mesh in the cans' colours (vertex colours); soft contact shadows one more (live room only:
 * the bake has them). Three draw calls, two baked.
 * Mid and High: physical tinplate and lacquered print in the room's environment; Low: a matcap.
 */

/** Which colourway each spot's can is, and whether it wears its cap */
const CANS: ReadonlyArray<{ colour: number; cap: boolean }> = [
    { colour: 0, cap: false },
    { colour: 1, cap: true },
    { colour: 2, cap: false },
    { colour: 3, cap: true },
    { colour: 4, cap: false },
    { colour: 5, cap: true },
    { colour: 6, cap: false },
    { colour: 7, cap: true },
    { colour: 3, cap: false },
];

/** Caps off and lying about: beside the table's bone-white can, and by the one that fell over */
const LOOSE_CAPS: ReadonlyArray<{ position: [number, number, number]; yaw: number; lying: boolean; colour: number }> = [
    { position: [0.566, TABLE_TOP_Y + 0.0334, 0.37], yaw: 0.35, lying: true, colour: 2 },
    { position: [4.2, 0, -1.0], yaw: 0.8, lying: false, colour: 6 },
];

/** Where the cap snaps on and where the actuator sits on the stem (local y) */
const CAP_SEAT = 0.1235;
const ACTUATOR_SEAT = 0.1584;

function hexColor(hex: string): Color {
    return new Color(hex);
}

/** The plastic's colour for a colourway: the cap as is, the actuator paler with paint on it */
function capColor(index: number): Color {
    return hexColor(CAN_COLOURS[index].hex);
}

function actuatorColor(index: number): Color {
    return new Color("#ebe8e0").lerp(hexColor(CAN_COLOURS[index].hex), 0.38);
}

function shadowTexture(): CanvasTexture {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 64;
    const ctx = canvas.getContext("2d");
    if (ctx) {
        const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
        g.addColorStop(0, "rgba(0,0,0,1)");
        g.addColorStop(0.45, "rgba(0,0,0,0.75)");
        g.addColorStop(1, "rgba(0,0,0,0)");
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, 64, 64);
    }
    const texture = new CanvasTexture(canvas);
    texture.colorSpace = SRGBColorSpace;
    return texture;
}

export function SprayCans() {
    const tier = useRoomStore((state) => state.tier);
    const isPhone = useRoomStore((state) => state.isPhone);
    const gl = useThree((state) => state.gl);
    const scene = useThree((state) => state.scene);
    const invalidate = useThree((state) => state.invalidate);
    const baked = useRoomStore(selectBaked);
    // Low's 22 sides keep the nine cans near 27k triangles (the overview sees them all)
    const segments = tier === "low" ? 22 : tier === "mid" ? 44 : 60;
    // The label is at most about 150 px tall on screen: 256 px cells (a 1024 × 512 map, with a
    // half-size ORM map) everywhere but High on a desktop (512) and a Low phone (128)
    const cell = tier === "high" && !isPhone ? 512 : tier === "low" && isPhone ? 128 : 256;
    const anisotropy = Math.min(tier === "low" ? 2 : 8, gl.capabilities.getMaxAnisotropy());

    // The label's type is drawn once the site's fonts are in (an atlas drawn before is redrawn)
    const [fonts, setFonts] = useState(false);
    useEffect(() => {
        let live = true;
        void whenInsertFontsReady().then(() => {
            if (live) setFonts(true);
        });
        return () => {
            live = false;
        };
    }, []);

    const geometry = useMemo(() => {
        const profile = canProfile();
        const { v, bands } = canBands(profile);
        return {
            body: lathe(profile, segments, v),
            cap: lathe(capProfile(), segments),
            actuator: lathe(actuatorProfile(), Math.max(18, Math.round(segments / 2))),
            shadow: new PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
            bands,
        };
    }, [segments]);
    useEffect(
        () => () => {
            geometry.body.dispose();
            geometry.cap.dispose();
            geometry.actuator.dispose();
            geometry.shadow.dispose();
        },
        [geometry]
    );

    const atlas = useMemo(() => drawCanAtlas(cell, geometry.bands, anisotropy), [cell, geometry, anisotropy, fonts]); // eslint-disable-line react-hooks/exhaustive-deps
    useEffect(() => () => atlas.dispose(), [atlas]);
    const matcap = useMemo(() => drawCanMatcap(tier === "low" ? 128 : 256), [tier]);
    useEffect(() => () => matcap.dispose(), [matcap]);

    const materials = useMemo(() => {
        const shadow = new MeshBasicMaterial({ map: shadowTexture(), color: 0x000000, transparent: true, opacity: 0.55, depthWrite: false, toneMapped: false });
        shadow.name = "can-shadow";
        shadow.polygonOffset = true;
        shadow.polygonOffsetFactor = -2;
        shadow.polygonOffsetUnits = -2;
        return { body: createCanMaterial(tier, atlas.map, atlas.orm, matcap), plastic: createPlasticMaterial(tier, matcap), shadow };
    }, [tier, atlas, matcap]);
    useEffect(
        () => () => {
            materials.body.dispose();
            materials.plastic.dispose();
            materials.shadow.map?.dispose();
            materials.shadow.dispose();
        },
        [materials]
    );

    const meshes = useMemo(() => {
        const frames = SPRAY_CAN_SPOTS.map((spot) =>
            new Matrix4().compose(new Vector3(...spot.position), new Quaternion().setFromEuler(new Euler(...spot.rotation)), new Vector3(1, 1, 1))
        );
        const count = frames.length;

        const bodies = new InstancedMesh(geometry.body, materials.body, count);
        const cells = new Float32Array(count * 2);
        frames.forEach((frame, i) => {
            bodies.setMatrixAt(i, frame);
            const colour = CANS[i % CANS.length].colour;
            cells[i * 2] = colour % ATLAS_COLS;
            // The canvas's first row is the texture's top (v counts up from the bottom)
            cells[i * 2 + 1] = ATLAS_ROWS - 1 - Math.floor(colour / ATLAS_COLS);
        });
        geometry.body.setAttribute(CAN_CELL_ATTRIBUTE, new InstancedBufferAttribute(cells, 2));

        const seat = (y: number) => new Matrix4().makeTranslation(0, y, 0);
        const capped = frames.map((frame, i) => ({ frame, i })).filter(({ i }) => CANS[i % CANS.length].cap);
        const open = frames.map((frame, i) => ({ frame, i })).filter(({ i }) => !CANS[i % CANS.length].cap);

        // Caps and actuators share the plastic material and never move: one static mesh, each
        // piece placed (rigid frames) and coloured in its own vertices, as the instance matrix and
        // colour did. One draw call for the two
        const pieces: BufferGeometry[] = [];
        const place = (source: BufferGeometry, matrix: Matrix4, color: Color) => {
            const piece = source.clone().applyMatrix4(matrix);
            const colors = new Float32Array(piece.getAttribute("position").count * 3);
            for (let v = 0; v < colors.length; v += 3) color.toArray(colors, v);
            piece.setAttribute("color", new Float32BufferAttribute(colors, 3));
            pieces.push(piece);
        };
        capped.forEach(({ frame, i }) => place(geometry.cap, frame.clone().multiply(seat(CAP_SEAT)), capColor(CANS[i % CANS.length].colour)));
        LOOSE_CAPS.forEach((loose) => {
            const m = new Matrix4().makeTranslation(...loose.position).multiply(new Matrix4().makeRotationY(loose.yaw));
            if (loose.lying) m.multiply(new Matrix4().makeRotationX(-Math.PI / 2));
            place(geometry.cap, m, capColor(loose.colour));
        });
        open.forEach(({ frame, i }) =>
            place(geometry.actuator, frame.clone().multiply(seat(ACTUATOR_SEAT)).multiply(new Matrix4().makeRotationY(i * 1.3)), actuatorColor(CANS[i % CANS.length].colour))
        );
        const plasticGeometry = mergeGeometries(pieces);
        pieces.forEach((piece) => piece.dispose());
        if (!plasticGeometry) throw new Error("spray cans: the caps and actuators did not merge");
        const plastic = new Mesh(plasticGeometry, materials.plastic);
        plastic.matrixAutoUpdate = false;
        plastic.raycast = noRaycast;

        // Contact shadows: round under a standing can or cap, long under one lying down
        const shadowSpecs: Array<{ x: number; y: number; z: number; yaw: number; sx: number; sz: number }> = [];
        SPRAY_CAN_SPOTS.forEach((spot) => {
            const y = spot.surface === "table" ? TABLE_TOP_Y : 0;
            if (spot.tipped) {
                const axis = new Vector3(0, 1, 0).applyEuler(new Euler(...spot.rotation));
                const centre = new Vector3(...spot.position).addScaledVector(axis, SPRAY_CAN.bodyHeight / 2);
                shadowSpecs.push({ x: centre.x, y, z: centre.z, yaw: Math.atan2(axis.x, axis.z), sx: 0.085, sz: 0.21 });
            } else shadowSpecs.push({ x: spot.position[0], y, z: spot.position[2], yaw: 0, sx: 0.105, sz: 0.105 });
        });
        LOOSE_CAPS.forEach((loose) => {
            const y = loose.lying ? loose.position[1] - 0.0334 : loose.position[1];
            if (loose.lying) {
                const axis = new Vector3(0, 0, -1).applyAxisAngle(new Vector3(0, 1, 0), loose.yaw);
                shadowSpecs.push({ x: loose.position[0] + axis.x * 0.038, y, z: loose.position[2] + axis.z * 0.038, yaw: loose.yaw, sx: 0.085, sz: 0.1 });
            } else shadowSpecs.push({ x: loose.position[0], y, z: loose.position[2], yaw: 0, sx: 0.1, sz: 0.1 });
        });
        const shadows = new InstancedMesh(geometry.shadow, materials.shadow, shadowSpecs.length);
        shadowSpecs.forEach((spec, k) => {
            const m = new Matrix4().compose(
                new Vector3(spec.x, spec.y + 0.0009, spec.z),
                new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), spec.yaw),
                new Vector3(spec.sx, 1, spec.sz)
            );
            shadows.setMatrixAt(k, m);
        });

        for (const mesh of [bodies, shadows]) {
            mesh.instanceMatrix.needsUpdate = true;
            if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
            mesh.computeBoundingSphere();
            mesh.raycast = noRaycast;
        }
        shadows.renderOrder = -1;
        return { bodies, plastic, shadows };
    }, [geometry, materials]);
    useEffect(
        () => () => {
            meshes.bodies.dispose();
            meshes.shadows.dispose();
            meshes.plastic.geometry.dispose();
        },
        [meshes]
    );
    useEffect(() => invalidate(), [meshes, invalidate]);

    // Light the tinplate with the room's environment at the can's own strength (not the scene's dim default)
    useFrame(() => {
        const environment = scene.environment;
        if (!environment) return;
        for (const material of [materials.body, materials.plastic] as Material[]) {
            if (material instanceof MeshStandardMaterial && material.envMap !== environment) material.envMap = environment;
        }
    });

    return (
        <>
            {/* The baked room has their contact shadows in its lightmap */}
            {!baked && <primitive object={meshes.shadows} />}
            <primitive object={meshes.bodies} />
            <primitive object={meshes.plastic} />
        </>
    );
}
