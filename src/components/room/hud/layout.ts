"use client";

import { useSyncExternalStore } from "react";
import { useRoomStore } from "../store";

/**
 * How the HUD lays itself out, and the two numbers every panel over the canvas has to agree on:
 * where the bar at the top ends and how much room the global player pill takes at the bottom.
 *
 *  - "full": desktops and tablets, the bar with its tabs (inline from xl, a strip under it below)
 *  - "phone": portrait phones (narrower than 640 px): a slim bar (back, where you are, bag, a
 *    settings icon), with the stations in the dock along the bottom (hud/StationDock)
 *  - "phone-landscape": anything shorter than 500 px: the slim bar, and the dock as a rail
 *    down the right edge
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

/** Before the bar has been measured: the phone bar (its stations are in the dock at the bottom now) */
const HUD_BOTTOM_GUESS = 56;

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

/** How far up from the bottom edge a panel's bottom must stay: the dock's band on a portrait phone, the edge margin on a sideways one (no pill), else the pill's when it's there */
export function usePillClearance(): number {
    // The player sends a track id once it has its list, which is when it draws the pill
    const pill = useRoomStore((state) => state.player.trackId !== null);
    const layout = useHudLayout();
    if (layout === "phone") return DOCK_CLEARANCE;
    // Held sideways the dock is a rail down the right edge and the pill is hidden (html.room-docked)
    if (layout === "phone-landscape") return EDGE_CLEARANCE;
    return pill ? PILL_CLEARANCE : EDGE_CLEARANCE;
}

// ── The phone dock (hud/StationDock) ─────────────────────────────────────────

/**
 * Portrait phones: the dock floats DOCK_GAP above the bottom edge (plus the home bar's inset),
 * DOCK_HEIGHT tall, and takes the pill's place (the player shrinks to the disc at its end).
 * Sheets stop DOCK_CLEARANCE up (their own calc adds the inset), a little over its top.
 * On a phone held sideways it's a rail down the right edge, DOCK_RAIL_WIDTH wide.
 * The dock also writes --room-dock-h (its top, px up from the stage's bottom, inset included)
 * and --room-rail-w (the rail's width, inset included) on the stage for panels that use CSS.
 */
export const DOCK_GAP = 6;
export const DOCK_HEIGHT = 64;
export const DOCK_CLEARANCE = DOCK_GAP + DOCK_HEIGHT + 8;
export const DOCK_RAIL_WIDTH = 58;

/** Whether the dock replaces the station chips and the player pill: phones, upright or sideways */
export function usesDock(layout: HudLayout): boolean {
    return layout !== "full";
}

/**
 * Where the desktop cards sit: bottom-left over the canvas, above the player pill until xl
 * (where they drop to the corner beside it). On short screens (a phone on its side) they keep
 * under the HUD's one-row bar (--room-hud-h, set by RoomHud) and above the pill's band, and
 * scroll inside.
 */
export const CARD_POSITION =
    "absolute bottom-28 z-30 max-h-[calc(100%-9rem)] overflow-y-auto overflow-x-hidden overscroll-contain xl:bottom-6 [@media(max-height:499px)]:bottom-24 [@media(max-height:499px)]:max-h-[calc(100%-var(--room-hud-h,3.5rem)-6.75rem)]";
