/**
 * Draw calls the baked room can skip without changing a pixel, decided per render from the
 * camera (Shell's BakedShell runs it from scene.onBeforeRender, so it sees the camera of the
 * frame being drawn):
 *
 *  - Box culling. three culls by bounding sphere, and the glb's merged meshes are wide and flat:
 *    the sidewalk's sphere (12 m across) holds the camera at the overview, so it is drawn while
 *    none of it is in view. Each mesh's own box is tested against the view frustum instead.
 *    The box test is conservative (three's own test still follows), so a skipped mesh had no
 *    pixel in the frame.
 *  - The front wall's inside face. Its two inside meshes (wall-upper, wall-dado: a plane at the
 *    room's front, a couple of mm thick) lie behind the facade, which covers them over its whole
 *    width and height around the shutter opening. A camera in front of the facade (the overview,
 *    the entrance) cannot see them: every ray from there to them crosses the facade's plane
 *    inside the facade, on the wall or in the opening, where the reveals stop it. They are
 *    skipped there. (The front-wall cut-away hides the whole front group when the camera is
 *    above the opening, as before.)
 *
 * A skipped mesh gets layers mask 0 for that render (its own visible flag is left alone: Shell
 * hides glb nodes with it). restore() puts every mask back.
 *
 * Pure three (no React, no store), so tests/room-bake-cull.test.mts loads it in Node.
 */

import { Box3, Frustum, Matrix4, WebGLCoordinateSystem } from "three";
import type { Camera, Mesh, Object3D } from "three";

export interface BakedCuller {
    /** Decide for this camera (its matrices must be current: three updates them before scene.onBeforeRender) */
    update(camera: Camera): void;
    /** Every mesh drawn again (cleanup) */
    restore(): void;
    /** How many meshes the last update skipped */
    readonly skipped: number;
    /** The meshes treated as the front wall's inside face (for the tests and the debug hook) */
    readonly insideFace: readonly Mesh[];
}

interface Entry {
    mesh: Mesh;
    /** The geometry's own box (local space) */
    local: Box3;
    /** The layers mask it had when the culler was made */
    mask: number;
    inside: boolean;
}

/** Thinner than this along z (m), at the facade's inner plane: a mesh of the front wall's inside face */
const INSIDE_FACE_DEPTH = 0.01;
/** Slack for the glb's quantised positions when comparing box edges (m) */
const EDGE = 0.001;

function meshesUnder(roots: readonly Object3D[]): Mesh[] {
    const out: Mesh[] = [];
    for (const root of roots) {
        root.traverse((object) => {
            const mesh = object as Mesh;
            if (mesh.isMesh && !out.includes(mesh)) out.push(mesh);
        });
    }
    return out;
}

function worldBox(mesh: Mesh, local: Box3, target: Box3): Box3 {
    return target.copy(local).applyMatrix4(mesh.matrixWorld);
}

/**
 * @param roots every object the baked room adds to the scene (room.root, posters, wallFront, shutter)
 * @param wallFront the glb's "shell.wall-front" node: its facade mesh and the inside-face meshes
 */
export function bakedCuller(roots: readonly Object3D[], wallFront: Object3D): BakedCuller {
    for (const root of roots) root.updateWorldMatrix(true, true);
    wallFront.updateWorldMatrix(true, true);

    const scratch = new Box3();
    const entries: Entry[] = meshesUnder(roots).map((mesh) => {
        if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
        return { mesh, local: mesh.geometry.boundingBox!.clone(), mask: mesh.layers.mask, inside: false };
    });

    // The facade: the front wall's mesh that reaches furthest out (street side). The inside face:
    // its meshes that are a thin plane at the facade's inner side. The region in front of the
    // facade: beyond its outer plane, within its width and below its top.
    const front = meshesUnder([wallFront]).map((mesh) => {
        const entry = entries.find((candidate) => candidate.mesh === mesh);
        return { mesh, entry, box: entry ? worldBox(mesh, entry.local, new Box3()) : null };
    });
    let facade: Box3 | null = null;
    for (const piece of front) if (piece.box && (!facade || piece.box.max.z > facade.max.z)) facade = piece.box;
    const inFront = { z: Infinity, x0: 0, x1: 0, y0: 0, y1: 0 };
    const insideFace: Mesh[] = [];
    if (facade) {
        for (const piece of front) {
            if (!piece.entry || !piece.box || piece.box === facade) continue;
            const thin = piece.box.max.z - piece.box.min.z < INSIDE_FACE_DEPTH;
            const behind = piece.box.max.z <= facade.min.z + EDGE;
            const covered =
                piece.box.min.x >= facade.min.x - EDGE && piece.box.max.x <= facade.max.x + EDGE && piece.box.min.y >= facade.min.y - EDGE && piece.box.max.y <= facade.max.y + EDGE;
            if (thin && behind && covered) {
                piece.entry.inside = true;
                insideFace.push(piece.mesh);
            }
        }
        Object.assign(inFront, { z: facade.max.z, x0: facade.min.x, x1: facade.max.x, y0: facade.min.y, y1: facade.max.y });
    }

    const frustum = new Frustum();
    const viewProjection = new Matrix4();
    let skipped = 0;

    return {
        update(camera) {
            viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
            frustum.setFromProjectionMatrix(viewProjection, WebGLCoordinateSystem, camera.reversedDepth);
            // camera.matrixWorld's translation: where the frame is drawn from
            const e = camera.matrixWorld.elements;
            const [x, y, z] = [e[12], e[13], e[14]];
            const facadeHides = z > inFront.z && x >= inFront.x0 && x <= inFront.x1 && y >= inFront.y0 && y <= inFront.y1;
            skipped = 0;
            for (const entry of entries) {
                const draw = !(entry.inside && facadeHides) && frustum.intersectsBox(worldBox(entry.mesh, entry.local, scratch));
                entry.mesh.layers.mask = draw ? entry.mask : 0;
                if (!draw) skipped++;
            }
        },
        restore() {
            for (const entry of entries) entry.mesh.layers.mask = entry.mask;
            skipped = 0;
        },
        get skipped() {
            return skipped;
        },
        insideFace,
    };
}
