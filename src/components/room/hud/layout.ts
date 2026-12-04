"use client";

import { useSyncExternalStore } from "react";
import { useRoomStore } from "../store";

/**
 * How the HUD lays itself out, and the two numbers every panel over the canvas has to agree on:
 * where the bar at the top ends and how much room the global player pill takes at the bottom.
 *
 *  - "full": desktops and tablets, the bar with its tabs (inline from xl, a strip under it below)
 *  - "phone": portrait phones (narrower than 640 px): a slim bar (back, where you are, bag, a
 *    settings icon) over a row of small station chips that scrolls sideways
 *  - "phone-landscape": anything shorter than 500 px: one row, the chips inline
 */
export type HudLayout = "full" | "phone" | "phone-landscape";

const SHORT = "(max-height: 499px)";
const NARROW = "(max-width: 639px)";

function subscribeMedia(callback: () => void): () => void {
    const queries = [window.matchMedia(SHORT), window.matchMedia(NARROW)];
    queries.forEach((query) => query.addEventListener("change", callback));
    return () => queries.forEach((query) => query.removeEventListener("change", callback));
}

function readLayout(): HudLayout {
    if (window.matchMedia(SHORT).matches) return "phone-landscape";
    if (window.matchMedia(NARROW).matches) return "phone";
    return "full";
}

export function useHudLayout(): HudLayout {
    return useSyncExternalStore(subscribeMedia, readLayout, () => "full");
}

// ── The bar's bottom edge, measured by RoomHud ───────────────────────────────

/** Before the bar has been measured: the phone bar and its chip row */
const HUD_BOTTOM_GUESS = 100;

let hudBottom = HUD_BOTTOM_GUESS;
const hudListeners = new Set<() => void>();

/** RoomHud reports where its bar ends (px from the stage's top) whenever that changes */
export function setHudBottom(px: number): void {
    const next = Math.round(px);
    if (next === hudBottom || next <= 0) return;
    hudBottom = next;
    hudListeners.forEach((listener) => listener());
}

function subscribeHud(listener: () => void): () => void {
    hudListeners.add(listener);
    return () => hudListeners.delete(listener);
}

/** Where the HUD's bar ends, px from the top of the stage: sheets and the phone TV stop under it */
export function useHudBottom(): number {
    return useSyncExternalStore(
        subscribeHud,
        () => hudBottom,
        () => HUD_BOTTOM_GUESS
    );
}

// ── The player pill ──────────────────────────────────────────────────────────

/**
 * The global MusicPlayer's pill is fixed at the bottom centre over everything (bottom-6 plus
 * its 1 rem safe-bottom padding, 48 px tall: its top edge is 88 px up). Phone sheets and the
 * landscape cards stop this far up so nothing they hold sits under it
 */
export const PILL_CLEARANCE = 96;
/** With no pill (the player hasn't got its list yet), panels keep this much off the bottom edge */
export const EDGE_CLEARANCE = 12;

/** How far up from the bottom edge a panel's bottom must stay: the pill's band when it's there */
export function usePillClearance(): number {
    // The player sends a track id once it has its list, which is when it draws the pill
    const pill = useRoomStore((state) => state.player.trackId !== null);
    return pill ? PILL_CLEARANCE : EDGE_CLEARANCE;
}

/**
 * Where the desktop cards sit: bottom-left over the canvas, above the player pill until xl
 * (where they drop to the corner beside it). On short screens (a phone on its side) they keep
 * under the HUD's one-row bar (--room-hud-h, set by RoomHud) and above the pill's band, and
 * scroll inside.
 */
export const CARD_POSITION =
    "absolute bottom-28 z-30 max-h-[calc(100%-9rem)] overflow-y-auto overflow-x-hidden overscroll-contain xl:bottom-6 [@media(max-height:499px)]:bottom-24 [@media(max-height:499px)]:max-h-[calc(100%-var(--room-hud-h,3.5rem)-6.75rem)]";
