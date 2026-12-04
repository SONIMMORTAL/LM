"use client";
"use no memo";

import { Suspense, lazy } from "react";
import { ZONE_BOXES, boxCentre } from "@/lib/room/stations";
import { useRoomStore } from "../store";
import { Hotspot } from "./Hotspot";
import { WarmZone } from "./ZoneLoader";

/** The book, the magazine and the cans load in their own chunk (zones/TableZone) */
const TableZone = lazy(() => import("./zones/TableZone"));

/**
 * The coffee table's props, mounted by RoomScene: the black book, the magazine and the spray
 * cans (the table itself is part of the Shell). Each lives in its own file so they can be
 * built separately: scene/BlackBook.tsx, scene/Magazine.tsx, scene/SprayCans.tsx, and they
 * reach the room through one lazy chunk (zones/TableZone), asked for when RoomScene says the
 * zones may load (`load`), so the hotspot works before they land.
 *
 * Away from the table, one Hotspot over the table top brings the camera to it
 * (goTo("table")); at the table the book and the magazine take the clicks themselves
 * (openBook / openMagazine). This file owns only that hotspot; keep it as it is.
 */
export function TableProps({ load }: { load: boolean }) {
    const station = useRoomStore((state) => state.station);
    const inspecting = useRoomStore((state) => state.inspectSlug !== null);
    const box = ZONE_BOXES.table;
    return (
        <>
            {load && (
                <Suspense fallback={null}>
                    <WarmZone>
                        <TableZone />
                    </WarmZone>
                </Suspense>
            )}
            {station !== "table" && (
                <Hotspot
                    id="table"
                    label="Black book & magazine"
                    position={boxCentre(box)}
                    size={[box.max[0] - box.min[0], box.max[1] - box.min[1], box.max[2] - box.min[2]]}
                    onSelect={() => useRoomStore.getState().goTo("table")}
                    disabled={inspecting || station === "entrance"}
                />
            )}
        </>
    );
}
