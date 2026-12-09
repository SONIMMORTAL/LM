"use client";

import type { ReactNode } from "react";
import type { StationId } from "@/lib/room/stations";

/**
 * The dock's icons, drawn like a paint marker on the tiles: one thick round-capped stroke,
 * lines that wobble a little and don't quite close, in a 32-unit box. Ours, drawn here (no
 * icon font or third-party set). `ink` is the marker's colour; the black book and the price
 * sticker carry their own fills.
 */

export interface DockIconProps {
    station: StationId;
    ink?: string;
    className?: string;
}

const MARKER = { fill: "none", strokeWidth: 2.3, strokeLinecap: "round", strokeLinejoin: "round" } as const;

function Door({ ink }: { ink: string }) {
    // The trap house's steel door: frame, a kick plate, the peephole and the knob
    return (
        <>
            <path d="M8.6 28.6 L9.1 6.4 Q9.2 4.7 10.9 4.6 L21.4 4.3 Q23.1 4.3 23.1 6.1 L23.4 28.4" stroke={ink} {...MARKER} />
            <path d="M5.4 28.9 C 11 28.5, 20 28.8, 26.7 28.4" stroke={ink} {...MARKER} />
            <path d="M12 21.6 L20.2 21.4 L20.3 25.6" stroke={ink} {...MARKER} strokeWidth={1.8} />
            <circle cx="16.1" cy="9.4" r="1.15" fill={ink} />
            <circle cx="19.9" cy="16.4" r="1.45" fill={ink} />
        </>
    );
}

function PriceSticker({ ink }: { ink: string }) {
    // A price-gun label slapped on crooked: perforated ends, NEW in heavy capitals
    void ink;
    return (
        <g transform="rotate(-11 16 16)">
            <path
                d="M3.6 10.4 L28.4 10 L27.6 12.2 L28.6 14.4 L27.6 16.6 L28.6 18.8 L27.8 21.4 L3.8 21.8 L4.6 19.6 L3.6 17.4 L4.6 15.2 L3.6 13 Z"
                fill="#F5C542"
                stroke="#141714"
                strokeWidth={1.4}
                strokeLinejoin="round"
            />
            <text
                x="16"
                y="19.6"
                textAnchor="middle"
                fill="#141714"
                style={{ font: "400 11.5px var(--font-druk), Impact, 'Arial Narrow', sans-serif", letterSpacing: "0.4px" }}
            >
                NEW
            </text>
        </g>
    );
}

function Crate({ ink }: { ink: string }) {
    // The cardboard crate, CDs standing up in it (one pulled half out), and its hand hole
    return (
        <>
            <path d="M8.4 15.2 L9.2 8.6 M11.8 15.2 L12.2 7.4 M15.2 15 L15.6 9.2 M22.8 15 L23.6 7.8 M26 15 L25.2 9.4" stroke={ink} {...MARKER} strokeWidth={2} />
            <path d="M17.4 15 L17.6 4.6 L21.4 4.4 L21.2 15" stroke={ink} {...MARKER} strokeWidth={2} />
            <path d="M4.8 15.6 L27.4 15 L26.6 27.6 L5.6 27.9 Z" stroke={ink} {...MARKER} />
            <path d="M12.8 21.3 C 14.6 20.6, 17.6 20.6, 19.4 21.1" stroke={ink} {...MARKER} strokeWidth={2} />
        </>
    );
}

function Hanger({ ink }: { ink: string }) {
    return (
        <>
            <path d="M13.5 8.6 C 13.4 5.6, 18.6 5, 18.6 8 C 18.6 9.8, 16.1 10.2, 16.1 12.5" stroke={ink} {...MARKER} />
            <path d="M16.1 12.5 L4.6 21.4 C 3.8 22.1, 4.2 23.1, 5.4 23.1 L26.8 22.8 C 28 22.8, 28.3 21.8, 27.4 21.1 Z" stroke={ink} {...MARKER} />
        </>
    );
}

function Sneaker({ ink }: { ink: string }) {
    // A high-top in profile: the sole, the toe cap, the laces and the heel tab
    return (
        <>
            <path d="M4.4 22.4 C 4 18.4, 5.4 15.6, 7.8 14.6 L 8.4 8.4 L 13.6 8.2 C 14.4 11.6, 16.6 13.6, 19.4 14.8 C 22.6 16.1, 26.6 16.6, 27.8 19.4 C 28.4 20.8, 28.2 22, 27.6 22.6 Z" stroke={ink} {...MARKER} />
            <path d="M4.2 25.6 C 11 25.2, 20.4 25.6, 28.2 25.2" stroke={ink} {...MARKER} />
            <path d="M10.6 11.6 L13.2 12.4 M10.4 14.6 L14.4 15.4 M15.2 17.4 L17 15.6" stroke={ink} {...MARKER} strokeWidth={1.8} />
        </>
    );
}

function Boombox({ ink }: { ink: string }) {
    return (
        <>
            <path d="M9.2 11.6 L9.8 6.6 L22.4 6.3 L22.9 11.4" stroke={ink} {...MARKER} />
            <path d="M4.4 11.9 L27.6 11.4 L27.9 25.8 L4.2 26.3 Z" stroke={ink} {...MARKER} />
            <circle cx="10.2" cy="19.4" r="3.6" stroke={ink} {...MARKER} />
            <circle cx="21.9" cy="19.2" r="3.6" stroke={ink} {...MARKER} />
            <circle cx="10.2" cy="19.4" r="0.9" fill={ink} />
            <circle cx="21.9" cy="19.2" r="0.9" fill={ink} />
            <path d="M14.4 14.6 L17.6 14.5" stroke={ink} {...MARKER} strokeWidth={1.8} />
        </>
    );
}

function Crt({ ink }: { ink: string }) {
    // A fat old tube TV with rabbit ears
    return (
        <>
            <path d="M12.6 8.4 L9 3.4 M19.6 8.2 L23.6 3.2" stroke={ink} {...MARKER} strokeWidth={1.9} />
            <path d="M4.4 8.8 L27.8 8.3 L27.6 25 L4.6 25.5 Z" stroke={ink} {...MARKER} />
            <path d="M7.4 12.4 Q 7.3 11.4 8.4 11.4 L 20.8 11.2 Q 21.9 11.2 21.9 12.3 L 22 21 Q 22 22.1 20.9 22.1 L 8.5 22.3 Q 7.5 22.3 7.5 21.3 Z" stroke={ink} {...MARKER} strokeWidth={1.9} />
            <circle cx="24.9" cy="13.6" r="1" fill={ink} />
            <circle cx="24.9" cy="17.6" r="1" fill={ink} />
            <path d="M8 25.6 L7.4 28.2 M24.4 25.4 L25 28" stroke={ink} {...MARKER} strokeWidth={1.9} />
        </>
    );
}

function BlackBook({ ink }: { ink: string }) {
    // The black book: a black sketchbook with its elastic band and a tag on the cover
    return (
        <>
            <path
                d="M8.2 4.6 L24.6 4.3 Q26.1 4.3 26.1 5.8 L26.4 26.4 Q26.4 27.7 25 27.7 L8.5 28 Q7 28 7 26.6 L6.8 6.1 Q6.8 4.6 8.2 4.6 Z"
                stroke={ink}
                {...MARKER}
                fill="#141714"
                strokeWidth={2.1}
            />
            <path d="M22.4 4.4 L22.8 27.8" stroke={ink} {...MARKER} strokeWidth={1.5} />
            <path d="M9.8 14.2 C 11.2 11.2, 12.8 16.8, 14.4 13.6 C 15.4 11.6, 16.6 12.4, 17.2 14.6 C 17.6 16.2, 18.8 15.4, 19.4 13.8" stroke="#9EC294" {...MARKER} strokeWidth={1.7} />
            <path d="M10.4 19 L18.6 18.8" stroke={ink} {...MARKER} strokeWidth={1.4} />
        </>
    );
}

const DRAWINGS: Partial<Record<StationId, (props: { ink: string }) => ReactNode>> = {
    overview: Door,
    entrance: Door,
    shelf: PriceSticker,
    crate: Crate,
    rack: Hanger,
    accessories: Sneaker,
    stereo: Boombox,
    tv: Crt,
    dvd: Crt,
    table: BlackBook,
};

export function DockIcon({ station, ink = "#FAF9F6", className }: DockIconProps) {
    const Drawing = DRAWINGS[station] ?? Door;
    return (
        <svg viewBox="0 0 32 32" aria-hidden focusable="false" className={className}>
            <Drawing ink={ink} />
        </svg>
    );
}

/**
 * The paint run that marks where you are: a splash over the top of the tile, two runs down
 * from it, each ending in a bead. Drawn in a 48 × 60 box stretched over the tile
 */
export function PaintDrip({ className, colour = "#FAF9F6" }: { className?: string; colour?: string }) {
    return (
        <svg viewBox="0 0 48 60" preserveAspectRatio="none" aria-hidden focusable="false" className={className}>
            <path
                d="M0 0 L48 0 L48 5.4 C 45.6 6.8, 43.8 6, 42.6 7.2 C 41.6 8.2, 41.8 12.6, 41.5 16.4 C 41.3 18.6, 38.9 18.6, 38.8 16.2 C 38.6 12.6, 38.9 9.2, 37.4 8.2 C 34.6 6.6, 29.6 8.8, 24.4 7.6 C 20.2 6.6, 15.6 6.8, 14 8.6 C 12.9 9.8, 13.2 17.6, 13 24.4 C 12.9 27.4, 9.9 27.6, 9.8 24.6 C 9.6 19.6, 10.2 11.6, 8.8 8.8 C 7.6 6.6, 3.4 7.4, 0 6.2 Z"
                fill={colour}
            />
            <ellipse cx="11.4" cy="27.2" rx="2.3" ry="2.7" fill={colour} />
            <ellipse cx="40.1" cy="18.8" rx="1.9" ry="2.3" fill={colour} />
        </svg>
    );
}
