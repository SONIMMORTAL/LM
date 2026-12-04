"use client";

import { BlackBook } from "../BlackBook";
import { Magazine } from "../Magazine";
import { SprayCans } from "../SprayCans";

/** The coffee table's props, in their own chunk (TableProps loads it lazily; it keeps the table's hotspot) */
export default function TableZone() {
    return (
        <>
            <BlackBook />
            <Magazine />
            <SprayCans />
        </>
    );
}
