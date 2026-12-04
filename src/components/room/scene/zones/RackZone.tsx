"use client";

import { AccessoryWall } from "../AccessoryWall";
import { Rack } from "../Rack";

/**
 * The clothing rail and the accessory wall, in their own chunk: RoomScene loads it lazily so
 * the garment shaders, the texture streaming and the hanger geometry stay out of the room's
 * first download
 */
export default function RackZone() {
    return (
        <>
            <Rack />
            <AccessoryWall />
        </>
    );
}
