"use client";

import Link from "next/link";
import { ArrowUpRight, BookOpen, Newspaper, Users } from "lucide-react";
import { MAGAZINE_CREW } from "@/lib/room/magazine";
import { useRoomStore, type RoomState } from "../store";
import { ZonePanel, panelButton, panelKicker, panelLink, panelTitle } from "./ZonePanel";

/** At the table with nothing picked up yet */
function selectTablePanelOpen(state: RoomState): boolean {
    return state.station === "table" && !state.book.open && !state.mag.open && !state.inspectSlug && state.ready;
}

const choice = `${panelButton} w-full justify-start`;

/**
 * The table's own card before anything is picked up: the two things on it as labelled
 * buttons (the same as clicking the book or the magazine in the room), The crew (the crew
 * lives in the magazine: it opens the reader at The Crew) and a real link to the gallery.
 * Keyboard and screen-reader visitors get here from the station tabs and the room map; Esc
 * goes back to the room.
 */
export function TablePanel() {
    const open = useRoomStore(selectTablePanelOpen);
    const issue = useRoomStore((state) => state.magazine.title);
    // Phones: the two side by side, so the whole card fits the sheet's peek under the table
    const portrait = useRoomStore((state) => state.portrait);
    return (
        <ZonePanel open={open} title="On the table" onClose={() => useRoomStore.getState().back()} width="min(320px, calc(100% - 2rem))">
            <p className={panelKicker}>On the table</p>
            <h2 className={`${panelTitle} mt-1 pr-8 ${portrait ? "text-[1.35rem]" : "text-[1.55rem]"}`}>Pick one up</h2>
            <ul className={portrait ? "mt-2 grid grid-cols-2 gap-2" : "mt-3 space-y-2"}>
                <li>
                    <button type="button" data-primary className={choice} onClick={() => useRoomStore.getState().openBook()}>
                        <BookOpen className="h-3.5 w-3.5 shrink-0" /> {portrait ? "Black book" : "Open the black book"}
                    </button>
                </li>
                <li>
                    <button type="button" className={choice} onClick={() => useRoomStore.getState().openMagazine()}>
                        <Newspaper className="h-3.5 w-3.5 shrink-0" /> {portrait ? "Magazine" : `Read ${issue}`}
                    </button>
                </li>
            </ul>
            <div data-sheet-peek className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1">
                <button
                    type="button"
                    className={panelLink}
                    onClick={() => useRoomStore.getState().openMagazine({ article: MAGAZINE_CREW, reader: true })}
                >
                    <Users className="h-3.5 w-3.5" /> The crew
                </button>
                <Link href="/gallery" className={panelLink}>
                    The gallery <ArrowUpRight className="h-3.5 w-3.5" />
                </Link>
            </div>
        </ZonePanel>
    );
}
