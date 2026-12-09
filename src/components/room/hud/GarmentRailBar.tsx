"use client";

import { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronLeft, ChevronRight, Eye, ZoomIn } from "lucide-react";
import { RACK_SORTS, filtersWithItems, type RackFilter, type RackSort } from "@/lib/room/rack";
import { useRoomStore } from "../store";
import { panelKicker } from "./ZonePanel";

const chip =
    "inline-flex h-8 shrink-0 items-center rounded-full border px-3 font-mono text-[9px] font-bold uppercase tracking-[0.16em] transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#365332]";
const round =
    "flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-[#141714]/20 bg-white text-[#141714] transition-colors hover:border-[#141714] disabled:opacity-30 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#365332]";
const primary =
    "inline-flex h-10 min-w-0 flex-1 items-center justify-center gap-2 rounded-full bg-[#141714] px-4 font-mono text-[10px] font-bold uppercase tracking-[0.18em] text-white transition-colors hover:bg-[#365332] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#365332]";

/**
 * The rail's own controls while you browse it (the garment card takes over close up): which
 * piece is in front of you, previous and next along the rail, "Take a look" (turns it toward
 * you) then "Look closer" (the card), the category chips and the sort. At the accessory wall,
 * a button per piece on the wall. Everything the drag, the wheel and the arrow keys do on the
 * canvas is here as a real button, with real links on the card that follows.
 */
export function GarmentRailBar() {
    const station = useRoomStore((state) => state.station);
    const ready = useRoomStore((state) => state.ready);
    const portrait = useRoomStore((state) => state.portrait);
    const rail = useRoomStore((state) => state.rail);
    const merch = useRoomStore((state) => state.merch);
    const merchStatus = useRoomStore((state) => state.merchStatus);
    const rack = useRoomStore((state) => state.rack);

    const atRack = station === "rack";
    const atWall = station === "accessories";
    const closeup = rack.phase === "closeup";

    // The garment card closing (Esc, ×, Back) takes the focused control with it: focus comes
    // back to this bar's main button instead of falling to <body>
    const cardWasOpen = useRef(false);
    useEffect(() => {
        if (closeup) {
            cardWasOpen.current = true;
            return;
        }
        if (!cardWasOpen.current) return;
        cardWasOpen.current = false;
        const frame = requestAnimationFrame(() => {
            const active = document.activeElement;
            // Still on the closing card (its exit animation), or already dropped to <body>
            if (active && active !== document.body && !active.closest("[data-room-card]")) return;
            document.querySelector<HTMLElement>("[data-room-rail] [data-primary]")?.focus({ preventScroll: true });
        });
        return () => cancelAnimationFrame(frame);
    }, [closeup]);

    if (!ready || (!atRack && !atWall) || closeup) return null;

    const frame = portrait
        ? "absolute inset-x-3 bottom-[calc(var(--room-dock-h,5.5rem)+0.5rem)] z-30 rounded-[18px] border-2 border-[#141714] bg-[#FAF9F6]/95 p-3 text-[#141714] shadow-[0_18px_44px_rgba(0,0,0,0.5)] backdrop-blur"
        : "absolute bottom-28 left-4 z-30 w-[min(380px,calc(100%-2rem))] rounded-[20px] border-2 border-[#141714] bg-[#FAF9F6] p-4 text-[#141714] shadow-[0_28px_70px_rgba(0,0,0,0.6)] sm:left-6 xl:bottom-6";

    if (atWall) return <WallBar frame={frame} portrait={portrait} />;

    if (rail.length === 0) {
        return (
            <section aria-label="The clothing rack" className={frame} data-room-ui>
                <p className={panelKicker}>Loaf Wear</p>
                <p className="mt-2 text-sm">{merchStatus === "error" ? "The rack couldn't load right now." : "Hanging the rack…"}</p>
            </section>
        );
    }

    const turnedIndex = rack.productId === null ? -1 : rail.findIndex((garment) => garment.id === rack.productId);
    const index = turnedIndex >= 0 ? turnedIndex : Math.min(rack.browseIndex, rail.length - 1);
    const garment = rail[index];
    const turned = turnedIndex >= 0 && rack.phase === "turned";
    const filters = filtersWithItems(merch?.garments ?? []);
    const store = () => useRoomStore.getState();

    return (
        <section aria-label="The clothing rack" className={frame} data-room-ui data-room-rail>
            <div className="flex items-baseline justify-between gap-3">
                <p className={panelKicker}>Loaf Wear · {rail.length} pieces</p>
                <p className="font-mono text-[10px] font-bold tabular-nums text-[#61675E]" aria-label={`Piece ${index + 1} of ${rail.length}`}>
                    {index + 1} / {rail.length}
                </p>
            </div>
            <p className={`mt-1 font-display uppercase leading-[0.95] ${portrait ? "truncate text-[1.25rem]" : "text-[1.45rem]"}`}>{garment.shortName}</p>
            <p className="mt-0.5 font-mono text-[11px] text-[#61675E]">
                {garment.priceRange}
                {garment.colours.length > 1 ? ` · ${garment.colours.length} colours` : ""}
            </p>
            <div className="mt-2.5 flex items-center gap-2">
                <button type="button" className={round} aria-label="Previous piece on the rail" disabled={index <= 0} onClick={() => store().browseRack(index - 1)}>
                    <ChevronLeft className="h-4 w-4" />
                </button>
                {turned ? (
                    <button type="button" data-primary className={primary} onClick={() => store().setRackPhase("closeup")}>
                        <ZoomIn className="h-3.5 w-3.5" /> Look closer
                    </button>
                ) : (
                    <button type="button" data-primary className={primary} onClick={() => store().pickProduct(garment.id)}>
                        <Eye className="h-3.5 w-3.5" /> Take a look
                    </button>
                )}
                <button
                    type="button"
                    className={round}
                    aria-label="Next piece on the rail"
                    disabled={index >= rail.length - 1}
                    onClick={() => store().browseRack(index + 1)}
                >
                    <ChevronRight className="h-4 w-4" />
                </button>
            </div>
            <div className="mt-2.5 flex items-center gap-2">
                <div role="group" aria-label="Show" className="hide-scrollbar flex min-w-0 flex-1 gap-1 overflow-x-auto">
                    {filters.map((filter: RackFilter) => (
                        <button
                            key={filter}
                            type="button"
                            aria-pressed={rack.filter === filter}
                            onClick={() => store().setRackFilter(filter)}
                            className={`${chip} ${
                                rack.filter === filter ? "border-[#141714] bg-[#141714] text-white" : "border-[#141714]/20 bg-white text-[#141714] hover:border-[#141714]"
                            }`}
                        >
                            {filter}
                        </button>
                    ))}
                </div>
                <select
                    aria-label="Sort the rail"
                    value={rack.sort}
                    onChange={(event) => store().setRackSort(event.target.value as RackSort)}
                    className={`h-8 shrink-0 rounded-full border border-[#141714]/20 bg-white px-2 text-[#141714] ${
                        portrait ? "w-32 text-sm" : "font-mono text-[9px] font-bold uppercase tracking-[0.12em]"
                    }`}
                >
                    {RACK_SORTS.map((sort) => (
                        <option key={sort.id} value={sort.id}>
                            {sort.label}
                        </option>
                    ))}
                </select>
            </div>
        </section>
    );
}

/**
 * At the accessory wall: a short label that opens into a button per piece (the wall is close
 * enough to fill the screen, so the list stays folded until asked for)
 */
function WallBar({ frame, portrait }: { frame: string; portrait: boolean }) {
    const merch = useRoomStore((state) => state.merch);
    const merchStatus = useRoomStore((state) => state.merchStatus);
    const [open, setOpen] = useState(false);
    const accessories = merch?.accessories ?? [];
    const compact = frame.replace(/w-\[min\(380px,calc\(100%-2rem\)\)\]/, "w-auto max-w-[min(380px,calc(100%-2rem))]").replace(" p-4 ", " px-4 py-3 ");
    return (
        <section aria-label="The accessory wall" className={open ? frame : compact} data-room-ui data-room-rail>
            <div className="flex items-center gap-3">
                <p className={panelKicker}>
                    Loaf Wear · Accessories{accessories.length ? ` · ${accessories.length} pieces` : ""}
                </p>
                {accessories.length > 0 && (
                    <button
                        type="button"
                        data-primary
                        aria-expanded={open}
                        onClick={() => setOpen((value) => !value)}
                        className={`${chip} ml-auto gap-1 border-[#141714]/20 bg-white text-[#141714] hover:border-[#141714]`}
                    >
                        {open ? "Hide list" : "List"} <ChevronDown className={`h-3 w-3 transition-transform ${open ? "rotate-180" : ""}`} />
                    </button>
                )}
            </div>
            {accessories.length === 0 ? (
                <p className="mt-2 text-sm">{merchStatus === "error" ? "The wall couldn't load right now." : "Loading the wall…"}</p>
            ) : (
                open && (
                    <ul className={`mt-2 flex gap-1.5 ${portrait ? "hide-scrollbar overflow-x-auto" : "flex-wrap"}`}>
                        {accessories.map((item) => (
                            <li key={item.id} className="shrink-0">
                                <button
                                    type="button"
                                    onClick={() => useRoomStore.getState().pickProduct(item.id)}
                                    className={`${chip} h-auto min-h-8 flex-col items-start gap-0.5 border-[#141714]/20 bg-white py-1.5 text-left text-[#141714] hover:border-[#141714]`}
                                >
                                    <span>{item.shortName}</span>
                                    <span className="text-[#61675E]">{item.priceRange}</span>
                                </button>
                            </li>
                        ))}
                    </ul>
                )
            )}
        </section>
    );
}
