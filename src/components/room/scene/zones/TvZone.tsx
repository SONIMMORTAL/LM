"use client";

import { CrtTv } from "../CrtTv";
import { DvdTower } from "../DvdTower";

/** The CRT and the DVD power tower, in their own chunk (RoomScene loads it lazily) */
export default function TvZone() {
    return (
        <>
            <CrtTv />
            <DvdTower />
        </>
    );
}
