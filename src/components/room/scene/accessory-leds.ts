/**
 * The accessory wall's warm LED strips (the one along the top of the pegboard, one under each
 * shelf's lip, one down each side), as boxes in world space. AccessoryWall draws them with the
 * board in the live room; with the baked lighting the board is the glb's and Lights draws the
 * strips in its emitter mesh (same boxes, same colour). Pure, so both read the same numbers.
 */

import { ACCESSORY_WALL, type Vec3 } from "../../../lib/room/stations.ts";

export interface LedBox {
    size: Vec3;
    centre: Vec3;
}

/** The strips' warm white (linear), times ACCESSORY_LED_GAIN: past white, not tone mapped */
export const ACCESSORY_LED_COLOR: Vec3 = [1, 0.95, 0.84];
export const ACCESSORY_LED_GAIN = 1.7;

export function accessoryLedBoxes(): LedBox[] {
    const { xFrom, xTo, z, bottom, top, shelves, shelfDepth } = ACCESSORY_WALL;
    const cx = (xFrom + xTo) / 2;
    const width = xTo - xFrom;
    const height = top - bottom;
    const boxes: LedBox[] = [{ size: [width - 0.04, 0.012, 0.01], centre: [cx, top - 0.02, z + 0.012] }];
    for (const y of shelves) boxes.push({ size: [width - 0.12, 0.006, 0.006], centre: [cx, y - 0.03, z + shelfDepth - 0.014] });
    for (const x of [xFrom + 0.015, xTo - 0.015]) boxes.push({ size: [0.008, height - 0.06, 0.008], centre: [x, bottom + height / 2, z + 0.01] });
    return boxes;
}
