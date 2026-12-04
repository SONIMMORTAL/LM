"use client";

import { useEffect } from "react";
import { crateItemBySlug, describeItem, insertLines, newReleaseIndex, type CrateItem } from "@/lib/room/catalog";
import { STATION_LABELS } from "@/lib/room/stations";
import { newReleaseHoverId, selectNewReleases, selectPickedMerch, useRoomStore, type RoomState } from "../store";

/** "Lost City · Shadow The Great · 15 tracks · 3 of 11": its place in the crate */
function describe(state: RoomState, item: CrateItem): string {
    const index = state.items.indexOf(item);
    return describeItem(item, index, state.items.length, insertLines(item, state.tracks, state.tapeTracklists).length);
}

/** The same, with its place on the counter's new-release display ("1 of 5"); null when it isn't there */
function describeOnShelf(state: RoomState, item: CrateItem): string | null {
    const index = newReleaseIndex(state.items, item.slug);
    if (index < 0) return null;
    return describeItem(item, index, selectNewReleases(state).length, insertLines(item, state.tracks, state.tapeTracklists).length);
}

/** The display item the arrow keys (or the pointer) are on, when that just changed */
function shelfMove(state: RoomState, previous: RoomState): CrateItem | null {
    if (state.focus !== "shelf") return null;
    const list = selectNewReleases(state);
    if (state.shelfIndex !== previous.shelfIndex) return list[state.shelfIndex]?.item ?? null;
    if (state.hoveredId !== previous.hoveredId && state.hoveredId?.startsWith("release:")) {
        return list.find((entry) => newReleaseHoverId(entry.item.slug) === state.hoveredId)?.item ?? null;
    }
    return null;
}

const STATION_HINTS: Partial<Record<RoomState["station"], string>> = {
    shelf: "Left and right arrows move along them, Enter lifts one out.",
    crate: "Left and right arrows flip through it, Enter lifts one out.",
    stereo: "The stereo. Its controls are in the panel.",
    rack: "Left and right arrows move along the rail, Enter turns a piece toward you, Enter again brings it close.",
    accessories: "Every piece is in the room map.",
    dvd: "Left and right arrows turn the tower. Every video is in the panel; Enter plays the one pulled out.",
    tv: "Left and right arrows turn the tower. Pick a video in the panel, Enter plays it on the TV.",
    table: "Open the black book or read the magazine from the panel.",
};

/**
 * The rail and the wall, said as they change: the piece in front of you as the arrows (or the
 * rail bar) move along ("Lost City hoodie · $45.50 – $50.50 · 3 of 21"), a piece turned toward
 * you, one brought close, one picked off the wall
 */
function describeRack(state: RoomState, previous: RoomState): string | null {
    const { rack } = state;
    const was = previous.rack;
    const picked = selectPickedMerch(state);
    if (picked && (rack.productId !== was.productId || rack.phase !== was.phase)) {
        if (state.station === "accessories" || rack.phase === "closeup") {
            return `${picked.shortName}, close up · ${picked.priceRange}. Colours, sizes and Add to bag are in its card.`;
        }
        if (rack.phase === "turned") return `${picked.shortName} turned toward you. Enter brings it close.`;
    }
    if (state.station === "rack" && rack.productId === null && (rack.browseIndex !== was.browseIndex || state.rail !== previous.rail)) {
        const garment = state.rail[rack.browseIndex];
        if (garment) return `${garment.shortName} · ${garment.priceRange} · ${rack.browseIndex + 1} of ${state.rail.length}`;
    }
    return null;
}

const INSPECT_HINT = "Left and right arrows turn it over, Enter opens the case.";
/** Lifted from a button (the RoomMap), focus moves on to the card's Play, where Enter plays */
const INSPECT_HINT_CARD = "Play, Buy and Open are in the card.";

/** Enter will reach the room's own key handling, not a focused control */
function enterIsRoomKey(): boolean {
    const active = document.activeElement;
    return !active || active === document.body || !active.closest("button, a[href], input, select, textarea, [role]");
}

/**
 * The room's voice for screen readers: a polite live region reading store.announcement.
 * It also announces the moves itself: a new station, each flip of the crate ("Lost City ·
 * Shadow The Great · 15 tracks · 3 of 10"), each move along the new-release display on the
 * counter ("… · 2 of 5"), each item lifted out (with its place where it came from, and again
 * if the same item moves between the crate and the display), and each move along the
 * clothing rail or pick from the accessory wall (describeRack).
 */
export function LiveRegion() {
    const announcement = useRoomStore((state) => state.announcement);

    useEffect(
        () =>
            useRoomStore.subscribe((state, previous) => {
                const alongShelf = shelfMove(state, previous);
                if (state.inspectSlug && (state.inspectSlug !== previous.inspectSlug || state.inspectFrom !== previous.inspectFrom)) {
                    const item = crateItemBySlug(state.items, state.inspectSlug);
                    if (!item) return;
                    const hint = enterIsRoomKey() ? INSPECT_HINT : INSPECT_HINT_CARD;
                    const onShelf = state.inspectFrom === "shelf" ? describeOnShelf(state, item) : null;
                    state.announce(onShelf ? `Lifted off the new releases: ${onShelf}. ${hint}` : `Lifted out of the crate: ${describe(state, item)}. ${hint}`);
                } else if (state.focus === "crate" && state.crateIndex !== previous.crateIndex) {
                    const item = state.items[state.crateIndex];
                    if (item) state.announce(describe(state, item));
                } else if (alongShelf) {
                    const text = describeOnShelf(state, alongShelf);
                    if (text) state.announce(text);
                } else if (state.station !== previous.station && !state.inspectSlug && state.station !== "entrance") {
                    const name = state.station === "overview" ? "The room" : STATION_LABELS[state.station];
                    const count =
                        state.station === "crate"
                            ? ` · ${state.items.length} releases`
                            : state.station === "shelf"
                              ? ` · ${selectNewReleases(state).length} on the counter`
                              : "";
                    state.announce([`${name}${count}.`, STATION_HINTS[state.station]].filter(Boolean).join(" "));
                } else if ((state.station === "rack" || state.station === "accessories") && (state.rack !== previous.rack || state.rail !== previous.rail)) {
                    const text = describeRack(state, previous);
                    if (text) state.announce(text);
                }
            }),
        []
    );

    return (
        <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
            {/* A new key makes the same words count as new, so repeats are read again */}
            <span key={announcement.key}>{announcement.text}</span>
        </div>
    );
}
