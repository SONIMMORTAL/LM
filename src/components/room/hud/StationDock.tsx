"use client";

import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { RING_ORDER, STATION_LABELS, type StationId } from "@/lib/room/stations";
import { armArrivalBuzz, hapticTick } from "../haptics";
import { useRoomStore } from "../store";
import { optimizedUrl } from "../textures/optimized-url";
import { DockIcon, PaintDrip } from "./dock-icons";
import { DOCK_GAP, DOCK_HEIGHT, DOCK_RAIL_WIDTH, useHudBottom, useHudLayout, usesDock } from "./layout";

/** The dock's stops: the room (the door), then the ring (lib/room/stations RING_ORDER) */
export const DOCK_STOPS: StationId[] = ["overview", ...RING_ORDER];

/** Finger travel along the dock (px) past which a press is a scrub, not a tap */
const SCRUB_SLOP = 8;

/** The global MusicPlayer's root: the fixed box that holds its <audio> */
const PLAYER_ROOT = ".fixed:has(> audio)";

/**
 * Hides the pill while the dock carries the player (its disc), shows the expanded card while
 * the disc has it open, and spins the disc. In a <style> here because it's the room's rule about
 * the global player, and only while the dock is on screen (html.room-docked)
 */
const DOCK_CSS = `
html.room-docked:not(.room-player-open) ${PLAYER_ROOT} { visibility: hidden !important; pointer-events: none !important; }
@keyframes loafDockSpin { to { transform: rotate(360deg); } }
.loaf-dock-disc { animation: loafDockSpin 2.8s linear infinite; animation-play-state: paused; }
.loaf-dock-disc[data-spinning="true"] { animation-play-state: running; }
@media (prefers-reduced-motion: reduce) { .loaf-dock-disc { animation: none; } }
`;

function isCurrent(stop: StationId, station: StationId): boolean {
    return stop === station || (stop === "overview" && station === "entrance") || (stop === "tv" && station === "dvd");
}

function stopLabel(stop: StationId): string {
    return stop === "overview" ? "The room" : STATION_LABELS[stop];
}

// ── The player's disc ─────────────────────────────────────────────────────────

function findPlayer(): HTMLElement | null {
    try {
        return document.querySelector<HTMLElement>(PLAYER_ROOT);
    } catch {
        // No :has() (an old browser): the player's root is its <audio>'s parent
        return document.querySelector("audio")?.parentElement ?? null;
    }
}

function playerExpanded(root: HTMLElement | null): boolean {
    return root?.querySelector('[aria-label="Minimize player"]') != null;
}

/**
 * The global player as the dock's disc: tapping it opens the player's full card (the pill's
 * own tap, done for it), which stays up over the dock until it's minimised or tapped away;
 * then the pill hides again. Watches the card so it knows when that happens.
 */
function useDockedPlayer(): { open: boolean; toggle: (wasOpen: boolean) => void } {
    const [open, setOpen] = useState(false);
    const watch = useRef<{ observer: MutationObserver; timer: number } | null>(null);

    const stopWatching = () => {
        if (!watch.current) return;
        watch.current.observer.disconnect();
        window.clearTimeout(watch.current.timer);
        watch.current = null;
    };

    const close = () => {
        stopWatching();
        document.documentElement.classList.remove("room-player-open");
        setOpen(false);
    };

    useEffect(
        () => () => {
            stopWatching();
            document.documentElement.classList.remove("room-player-open");
        },
        []
    );

    const toggle = (wasOpen: boolean) => {
        const root = findPlayer();
        if (wasOpen || playerExpanded(root)) {
            // A tap outside the card (this one) already minimised it; a key press needs the button
            root?.querySelector<HTMLElement>('[aria-label="Minimize player"]')?.click();
            close();
            return;
        }
        const card = root?.querySelector<HTMLElement>(":scope > div");
        if (!root || !card) return;
        document.documentElement.classList.add("room-player-open");
        setOpen(true);
        stopWatching();
        let seen = false;
        const observer = new MutationObserver(() => {
            if (playerExpanded(root)) seen = true;
            else if (seen) close();
        });
        observer.observe(root, { childList: true, subtree: true });
        // If it never opened (the player changed under us), don't leave the pill showing
        const timer = window.setTimeout(() => {
            if (!seen && !playerExpanded(root)) close();
        }, 900);
        watch.current = { observer, timer };
        card.click();
    };

    return { open, toggle };
}

function PlayerDisc({ sideways }: { sideways: boolean }) {
    const hasPlayer = useRoomStore((state) => state.player.trackId !== null);
    const playing = useRoomStore((state) => state.player.isPlaying);
    const title = useRoomStore((state) => state.player.title);
    const artist = useRoomStore((state) => state.player.artist);
    const cover = useRoomStore((state) => {
        const album = state.player.album;
        const item = album ? state.items.find((entry) => entry.albumName === album) : undefined;
        return item ? optimizedUrl(item.cover, 64) : null;
    });
    const { open, toggle } = useDockedPlayer();
    const wasOpen = useRef(false);

    const label = hasPlayer
        ? `${open ? "Close" : "Open"} the player${title ? `: ${title}${artist ? ` by ${artist}` : ""}${playing ? ", playing" : ""}` : ""}`
        : "The player is loading";
    const size = sideways ? "h-10 w-10" : "h-12 w-12";

    return (
        <button
            type="button"
            aria-label={label}
            aria-expanded={hasPlayer ? open : undefined}
            disabled={!hasPlayer}
            // Before the tap's mousedown, which the player reads as a tap outside its card
            onPointerDown={() => {
                wasOpen.current = open;
            }}
            onClick={(event) => {
                // A keyboard press has no pointerdown: go by the card itself
                toggle(event.detail === 0 ? open : wasOpen.current);
                wasOpen.current = false;
            }}
            className={`group relative flex shrink-0 items-center justify-center self-center rounded-full outline-none disabled:opacity-40 ${sideways ? "h-11 w-11" : "h-14 w-[3.25rem]"}`}
        >
            <span
                aria-hidden
                data-spinning={playing}
                className={`loaf-dock-disc relative flex items-center justify-center rounded-full border-2 border-[#141714] shadow-[0_3px_10px_rgba(0,0,0,0.6)] group-focus-visible:outline-2 group-focus-visible:outline-offset-2 group-focus-visible:outline-[#9EC294] ${size}`}
                style={{
                    background:
                        "conic-gradient(from 20deg, rgba(255,255,255,0) 0deg, rgba(255,255,255,0.22) 30deg, rgba(255,255,255,0) 70deg, rgba(255,255,255,0) 180deg, rgba(255,255,255,0.14) 215deg, rgba(255,255,255,0) 250deg), repeating-radial-gradient(circle at 50% 50%, #171917 0 1.4px, #2b2f2b 1.4px 2.6px)",
                }}
            >
                <span
                    className="relative block h-[46%] w-[46%] overflow-hidden rounded-full border border-black/70 bg-[#365332]"
                    style={cover ? { backgroundImage: `url("${cover}")`, backgroundSize: "cover", backgroundPosition: "center" } : undefined}
                >
                    <span className="absolute left-1/2 top-1/2 h-1.5 w-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[#141714] ring-1 ring-white/40" />
                </span>
            </span>
            {playing && (
                <span aria-hidden className="absolute right-0.5 top-1 h-2.5 w-2.5 rounded-full border-2 border-[#141714] bg-[#9EC294]" />
            )}
        </button>
    );
}

// ── The dock ──────────────────────────────────────────────────────────────────

interface Scrub {
    pointer: number;
    startX: number;
    startY: number;
    active: boolean;
    index: number;
}

/** Walk to a stop from the dock: the arrival buzz once the camera gets there */
function go(stop: StationId): void {
    const state = useRoomStore.getState();
    if (stop === state.station && !state.inspectSlug) {
        // Already here: a tap still puts down whatever is open (as the tab did)
        state.goTo(stop);
        return;
    }
    armArrivalBuzz();
    state.goTo(stop);
}

/**
 * The phone's stations: a dock along the bottom of a portrait phone in the label's look
 * (marker-drawn icons on tiger-camo tiles; the trap-house door for the whole room, a NEW
 * price-gun sticker for the counter display, then the crate, the hanger, the sneaker, the
 * boombox, the CRT and the black book in the ring's walking order), with a paint run marking
 * where you are. Tap a tile to go there, or slide a thumb along the dock: the paint follows it
 * with a tick at each stop and a sticker naming it, and letting go walks there. The player pill
 * shrinks into the disc at its end, which opens the player. Held sideways it's a rail down the
 * right edge. Each tile is a real button (aria-current on where you are), so it's the same
 * list for the keyboard and screen readers as the chips it replaces.
 */
export function StationDock() {
    const layout = useHudLayout();
    if (!usesDock(layout)) return null;
    return <Dock sideways={layout === "phone-landscape"} />;
}

function Dock({ sideways }: { sideways: boolean }) {
    const station = useRoomStore((state) => state.station);
    const ready = useRoomStore((state) => state.ready);
    const swipeTarget = useRoomStore((state) => state.swipeTarget);
    const reducedMotion = useRoomStore((state) => state.reducedMotion);
    const hudBottom = useHudBottom();
    const rootRef = useRef<HTMLElement>(null);
    const rowRef = useRef<HTMLUListElement>(null);
    const scrubRef = useRef<Scrub | null>(null);
    /** A click that lands just after a scrub (a mouse drag) isn't a tap */
    const suppressUntil = useRef(0);
    const [scrub, setScrub] = useState<number | null>(null);

    const currentIndex = Math.max(
        0,
        DOCK_STOPS.findIndex((stop) => isCurrent(stop, station))
    );
    const swipeIndex = swipeTarget ? DOCK_STOPS.indexOf(swipeTarget) : -1;
    const markedIndex = scrub ?? (swipeIndex >= 0 ? swipeIndex : currentIndex);

    // The pill goes into the disc while the dock is up
    useEffect(() => {
        const html = document.documentElement;
        html.classList.add("room-docked");
        return () => html.classList.remove("room-docked");
    }, []);

    // Where the dock sits, for panels that keep clear of it in CSS
    useLayoutEffect(() => {
        const root = rootRef.current;
        const stage = root?.closest<HTMLElement>("[data-room-stage]");
        if (!root || !stage) return;
        const measure = () => {
            const box = stage.getBoundingClientRect();
            const dock = root.getBoundingClientRect();
            stage.style.setProperty("--room-dock-h", sideways ? "0px" : `${Math.max(0, Math.round(box.bottom - dock.top))}px`);
            stage.style.setProperty("--room-rail-w", sideways ? `${Math.max(0, Math.round(box.right - dock.left))}px` : "0px");
        };
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(root);
        observer.observe(stage);
        return () => {
            observer.disconnect();
            stage.style.removeProperty("--room-dock-h");
            stage.style.removeProperty("--room-rail-w");
        };
    }, [sideways]);

    const indexAt = (clientX: number, clientY: number): number => {
        const row = rowRef.current;
        if (!row) return currentIndex;
        const rect = row.getBoundingClientRect();
        const along = sideways ? (clientY - rect.top) / Math.max(1, rect.height) : (clientX - rect.left) / Math.max(1, rect.width);
        return Math.min(DOCK_STOPS.length - 1, Math.max(0, Math.floor(along * DOCK_STOPS.length)));
    };

    const onPointerDown = (event: ReactPointerEvent<HTMLUListElement>) => {
        if (event.pointerType === "mouse" && event.button !== 0) return;
        if (scrubRef.current) return;
        scrubRef.current = { pointer: event.pointerId, startX: event.clientX, startY: event.clientY, active: false, index: indexAt(event.clientX, event.clientY) };
    };

    const onPointerMove = (event: ReactPointerEvent<HTMLUListElement>) => {
        const scrubbing = scrubRef.current;
        if (!scrubbing || scrubbing.pointer !== event.pointerId) return;
        if (!scrubbing.active) {
            const travel = sideways ? event.clientY - scrubbing.startY : event.clientX - scrubbing.startX;
            if (Math.abs(travel) < SCRUB_SLOP) return;
            scrubbing.active = true;
            event.currentTarget.setPointerCapture(event.pointerId);
            setScrub(scrubbing.index);
        }
        const index = indexAt(event.clientX, event.clientY);
        if (index !== scrubbing.index) {
            scrubbing.index = index;
            hapticTick();
            setScrub(index);
        }
    };

    const endScrub = (event: ReactPointerEvent<HTMLUListElement>, commit: boolean) => {
        const scrubbing = scrubRef.current;
        if (!scrubbing || scrubbing.pointer !== event.pointerId) return;
        scrubRef.current = null;
        if (!scrubbing.active) return;
        setScrub(null);
        suppressUntil.current = performance.now() + 400;
        if (commit) go(DOCK_STOPS[scrubbing.index]);
    };

    const drip = reducedMotion || scrub !== null ? "transition-none" : "transition-transform duration-300 ease-out";
    const position = sideways
        ? {
              top: hudBottom + 6,
              bottom: `calc(env(safe-area-inset-bottom, 0px) + ${DOCK_GAP}px)`,
              right: `max(${DOCK_GAP}px, env(safe-area-inset-right, 0px))`,
              width: DOCK_RAIL_WIDTH,
          }
        : {
              left: `max(${DOCK_GAP}px, env(safe-area-inset-left, 0px))`,
              right: `max(${DOCK_GAP}px, env(safe-area-inset-right, 0px))`,
              bottom: `calc(env(safe-area-inset-bottom, 0px) + ${DOCK_GAP}px)`,
              height: DOCK_HEIGHT,
          };

    return (
        <nav
            ref={rootRef}
            aria-label="Stations"
            data-room-dock
            style={position}
            className={`pointer-events-auto absolute z-[38] transition-opacity duration-500 ${ready ? "opacity-100" : "pointer-events-none opacity-0"}`}
        >
            <style>{DOCK_CSS}</style>
            <div
                className={`flex h-full items-stretch rounded-[18px] border-2 border-[#141714] bg-[#141714]/85 p-1 shadow-[0_10px_30px_rgba(0,0,0,0.55)] backdrop-blur-md ${
                    sideways ? "flex-col gap-1" : "gap-1"
                }`}
            >
                <div className="relative min-h-0 min-w-0 flex-1">
                    <ul
                        ref={rowRef}
                        onPointerDown={onPointerDown}
                        onPointerMove={onPointerMove}
                        onPointerUp={(event) => endScrub(event, true)}
                        onPointerCancel={(event) => endScrub(event, false)}
                        className={`flex h-full w-full touch-none select-none ${sideways ? "flex-col" : ""}`}
                    >
                        {DOCK_STOPS.map((stop, index) => {
                            const current = isCurrent(stop, station);
                            const marked = index === markedIndex;
                            return (
                                <li key={stop} className="min-h-0 min-w-0 flex-1">
                                    <button
                                        type="button"
                                        aria-label={stopLabel(stop)}
                                        aria-current={current ? "location" : undefined}
                                        onClick={() => {
                                            if (performance.now() < suppressUntil.current) return;
                                            go(stop);
                                        }}
                                        className="group relative flex h-full w-full items-center justify-center outline-none"
                                    >
                                        <span
                                            aria-hidden
                                            className={`tiger-camo-strip absolute overflow-hidden rounded-[11px] border transition-colors ${sideways ? "inset-[1.5px]" : "inset-[2px]"} ${
                                                current ? "border-[#FAF9F6]/80" : "border-black/70"
                                            } group-focus-visible:outline-2 group-focus-visible:outline-offset-1 group-focus-visible:outline-[#9EC294]`}
                                            style={{ backgroundSize: "170px 170px", backgroundPosition: `${-index * 41}px ${-index * 23}px` }}
                                        >
                                            <span className={`absolute inset-0 bg-[#141714] transition-opacity ${marked ? "opacity-45" : "opacity-60 group-active:opacity-40"}`} />
                                            <PaintDrip className={`absolute inset-0 h-full w-full origin-top ${drip} ${marked ? "scale-y-100" : "scale-y-0"}`} />
                                        </span>
                                        <DockIcon
                                            station={stop}
                                            className={`relative drop-shadow-[0_1px_1.5px_rgba(0,0,0,0.95)] ${sideways ? "h-6 w-6" : "h-7 w-7"}`}
                                        />
                                    </button>
                                </li>
                            );
                        })}
                    </ul>
                    {scrub !== null && (
                        <span
                            aria-hidden
                            className={`pointer-events-none absolute z-10 whitespace-nowrap rounded-[6px] border-2 border-[#141714] bg-[#FAF9F6] px-2.5 py-0.5 font-display text-[19px] uppercase leading-tight tracking-[0.04em] text-[#141714] shadow-[0_6px_16px_rgba(0,0,0,0.5)] ${
                                sideways ? "right-[calc(100%+12px)] -translate-y-1/2 -rotate-2" : "bottom-[calc(100%+12px)] -translate-x-1/2 -rotate-2"
                            }`}
                            style={sideways ? { top: `${((scrub + 0.5) / DOCK_STOPS.length) * 100}%` } : { left: `clamp(3.5rem, ${((scrub + 0.5) / DOCK_STOPS.length) * 100}%, calc(100% - 3.5rem))` }}
                        >
                            {stopLabel(DOCK_STOPS[scrub])}
                        </span>
                    )}
                </div>
                <PlayerDisc sideways={sideways} />
            </div>
        </nav>
    );
}
