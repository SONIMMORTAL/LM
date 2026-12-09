"use client";
"use no memo";

import { Box3, Matrix4, type BufferGeometry, type Object3D } from "three";
import { BAKE_SHARED, type BakePart } from "@/lib/room/bake/manifest";
import { crateBoxBounds } from "@/lib/room/crate-math";
import { ACCESSORY_WALL, ANCHORS, CRATE_YAW, CRT, CRT_ORIGIN, DVD_TOWER } from "@/lib/room/stations";
import { addCrtSet, addTvStand } from "../scene/CrtParts";
import { crateOuterLength } from "../scene/Crate";
import { addTowerBase, addTowerBody } from "../scene/DvdParts";
import { bayWallBounds } from "../scene/GarmentBay";
import { PartBuilder, buildShell, type ShellGeometry } from "../scene/Shell";

/**
 * The dev bounds assertion (?debug=room, plan 6.5): builds the live geometry of every piece the
 * glb replaces with the room's own builders, and compares its world-space bounds with the glb
 * parts' (extras.room.parts[].bounds, in BAKE_SHARED.parts), 1 mm tolerance. The live room may
 * have changed since the export (README: Crate, CrtTv, DvdTower, GarmentBay and Stereo did): a
 * mismatch is a part the bake no longer fits. It never changes what is drawn (only the crate's
 * own guard does). Shell's meshes each cover several parts: they compare with the union.
 */

export interface BoundsRow {
    part: string;
    /** The largest corner difference, millimetres */
    dMm: number;
    ok: boolean;
    live: { min: number[]; max: number[] } | null;
    baked: { min: number[]; max: number[] };
}

const TOLERANCE_MM = 1;

type Bounds = { min: number[]; max: number[] };

function fromBox(box: Box3): Bounds {
    return { min: box.min.toArray(), max: box.max.toArray() };
}

function geometryBounds(geometry: BufferGeometry, matrix?: Matrix4): Bounds {
    if (matrix) geometry.applyMatrix4(matrix);
    geometry.computeBoundingBox();
    const box = geometry.boundingBox ?? new Box3();
    geometry.dispose();
    return fromBox(box);
}

function union(parts: BakePart[]): Bounds {
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (const part of parts) {
        for (let i = 0; i < 3; i++) {
            min[i] = Math.min(min[i], part.min[i]);
            max[i] = Math.max(max[i], part.max[i]);
        }
    }
    return { min, max };
}

function row(label: string, live: Bounds | null, parts: BakePart[]): BoundsRow {
    const baked = union(parts);
    if (!live || parts.length === 0) return { part: label, dMm: Infinity, ok: false, live, baked };
    let worst = 0;
    for (let i = 0; i < 3; i++) worst = Math.max(worst, Math.abs(live.min[i] - baked.min[i]), Math.abs(live.max[i] - baked.max[i]));
    const dMm = Math.round(worst * 10000) / 10;
    return { part: label, dMm, ok: dMm <= TOLERANCE_MM, live, baked };
}

const partsNamed = (test: (name: string) => boolean) => BAKE_SHARED.parts.filter((part) => test(part.name));

/** Which glb parts each of the live Shell's meshes covers */
const SHELL_MESHES: Array<[keyof ShellGeometry | Array<keyof ShellGeometry>, string, (name: string) => boolean]> = [
    ["concrete", "shell concrete (floor, sidewalk, ceiling)", (n) => n === "shell.floor" || n === "shell.sidewalk" || n === "shell.ceiling"],
    [["wall", "camo"], "shell walls, band and camo", (n) => /^shell\.wall-(back|left|right)$/.test(n) || n === "shell.couch.camo" || n === "shell.counter.camo"],
    ["matte", "shell matte props", (n) => n.startsWith("shell.") && n.endsWith(".matte")],
    ["metal", "shell metal props", (n) => n.startsWith("shell.") && n.endsWith(".metal") && n !== "shell.shutter.metal"],
    ["tableTop", "shell.coffee-table.walnut", (n) => n === "shell.coffee-table.walnut"],
    ["posters", "shell.posters", (n) => n === "shell.posters"],
    ["front", "shell.wall-front", (n) => n === "shell.wall-front"],
    ["frontMetal", "shell.shutter.metal", (n) => n === "shell.shutter.metal"],
];

/** Every comparison; `scene` finds the pieces only the scene has (the new-release stand) */
export function checkBakeBounds(scene: Object3D | null): BoundsRow[] {
    const rows: BoundsRow[] = [];

    const shell = buildShell("high");
    for (const [keys, label, test] of SHELL_MESHES) {
        const list = Array.isArray(keys) ? keys : [keys];
        const box = new Box3();
        for (const key of list) {
            shell[key].computeBoundingBox();
            if (shell[key].boundingBox) box.union(shell[key].boundingBox);
        }
        rows.push(row(label, fromBox(box), partsNamed(test)));
    }
    Object.values(shell).forEach((geometry) => geometry.dispose());

    // The CRT set, its stand and the DVD tower's base: one live mesh (CrtTv)
    const tvFrame = new Matrix4().makeRotationY(CRT.yaw).setPosition(CRT_ORIGIN[0], CRT_ORIGIN[1], CRT_ORIGIN[2]);
    const crt = new PartBuilder();
    addCrtSet(crt, tvFrame);
    addTvStand(crt, tvFrame);
    addTowerBase(crt, new Matrix4().makeRotationY(DVD_TOWER.yaw).setPosition(DVD_TOWER.base[0], 0, DVD_TOWER.base[2]));
    rows.push(row("crt.set-and-stand", geometryBounds(crt.build()), partsNamed((n) => n === "crt.set-and-stand")));

    // The tower's frame at rest (turn 0)
    const tower = new PartBuilder();
    addTowerBody(tower);
    const towerFrame = new Matrix4().makeRotationY(DVD_TOWER.yaw).setPosition(DVD_TOWER.base[0], 0, DVD_TOWER.base[2]);
    rows.push(row("dvd.tower-body", geometryBounds(tower.build(), towerFrame), partsNamed((n) => n === "dvd.tower-body")));

    rows.push(row("rack.bay-wall", bayWallBounds(), partsNamed((n) => n === "rack.bay-wall")));

    const length = crateOuterLength();
    rows.push(row("crate.box", length > 0 ? crateBoxBounds(length, ANCHORS.crate, CRATE_YAW) : null, partsNamed((n) => n === "crate.box")));

    const { xFrom, xTo, bottom, top, z } = ACCESSORY_WALL;
    rows.push(row("accessory.pegboard", { min: [xFrom, bottom, z], max: [xTo, top, z] }, partsNamed((n) => n === "accessory.pegboard")));

    const stand = scene?.getObjectByName("newrelease-stand") ?? null;
    rows.push(row("newrelease.stand", stand ? fromBox(new Box3().setFromObject(stand, true)) : null, partsNamed((n) => n === "newrelease.stand")));

    return rows;
}

/** Run the check and warn about every mismatch (a table in the console) */
export function reportBakeBounds(scene: Object3D | null): BoundsRow[] {
    const rows = checkBakeBounds(scene);
    const bad = rows.filter((r) => !r.ok);
    if (bad.length) {
        console.warn(`[room] bake bounds: ${bad.length} of ${rows.length} live parts differ from the glb by more than ${TOLERANCE_MM} mm`);
        console.table(bad.map((r) => ({ part: r.part, dMm: r.dMm, live: JSON.stringify(r.live), baked: JSON.stringify(r.baked) })));
    }
    return rows;
}
