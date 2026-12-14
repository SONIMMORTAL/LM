"use client";

import { useEffect, useRef } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Disc3, Play, X } from "lucide-react";
import { crateItemBySlug, tracksFor } from "@/lib/room/catalog";
import { outNowSlug, selectOutNowVisible, useRoomStore, type RoomState } from "../store";
import { optimizedUrl } from "../textures/optimized-url";
import { useHudLayout } from "./layout";
import { usePosterLightbox } from "./PosterLightbox";

/** How long the visitor stands at the overview, room up, before it comes in */
const SHOW_AFTER_MS = 1400;

const EASE = [0.32, 0.72, 0, 1] as const;

/** The release it's for: the counter display's first, the newest (Loudest Loaf by Rah Tha Ruler as of this writing) */
function selectRelease(state: RoomState) {
    return crateItemBySlug(state.items, outNowSlug(state.items));
}

function selectPlayable(state: RoomState): boolean {
    const item = selectRelease(state);
    return item ? tracksFor(item, state.tracks).length > 0 : false;
}

/** At the overview with the room up and nothing open: where it may come in */
function selectReadyToShow(state: RoomState): boolean {
    return state.outNow === "waiting" && state.ready && state.introDone && state.station === "overview" && state.inspectSlug === null && state.overlay === null && !state.cartOpen;
}

/**
 * "Out now": a small card for the newest release, once a browser session, after the shutter is
 * up and the visitor is standing in the room. Its cover, OUT NOW on a price-gun sticker, the
 * title and the artist. Play starts the album in the global player (store.playItem: its first
 * track, by id) without leaving the overview; Open walks to the counter display with the album
 * lifted off it (?view=shelf&item=…); × puts it away. It sits under the top bar, inside the
 * notch's safe area: centred on a phone (the dock is at the bottom), left on a phone held
 * sideways (the dock's rail is on the right), top right on a desktop. It's only there at the
 * overview with nothing open (store selectOutNowVisible), so it never covers a panel, a sheet
 * or a dialog, and it comes back if the visitor returns to the overview before answering it.
 * Not a dialog: it doesn't take focus. It's announced once, and its buttons are in the tab order.
 */
export function OutNowToast() {
    const readyToShow = useRoomStore(selectReadyToShow);
    // The poster lightbox is a room dialog too: the toast steps aside while it's up
    const lightboxOpen = usePosterLightbox((state) => state.index !== null);
    const visible = useRoomStore(selectOutNowVisible) && !lightboxOpen;
    const item = useRoomStore(selectRelease);
    const playable = useRoomStore(selectPlayable);
    const reducedMotion = useRoomStore((state) => state.reducedMotion);
    const layout = useHudLayout();
    const announced = useRef(false);

    useEffect(() => {
        if (!readyToShow) return;
        const timer = window.setTimeout(() => useRoomStore.getState().showOutNow(), SHOW_AFTER_MS);
        return () => window.clearTimeout(timer);
    }, [readyToShow]);

    useEffect(() => {
        if (!visible || announced.current || !item) return;
        announced.current = true;
        useRoomStore.getState().announce(`Out now: ${item.title} by ${item.artist}. Play it, or open it on the counter.`);
    }, [visible, item]);

    if (!item) return null;

    const play = () => {
        const store = useRoomStore.getState();
        store.dismissOutNow();
        if (store.playItem(item.slug, { flyDisc: false })) store.announce(`Playing ${item.title}`);
    };
    const open = () => {
        const store = useRoomStore.getState();
        store.dismissOutNow();
        store.inspect(item.slug, "shelf");
    };
    const dismiss = () => useRoomStore.getState().dismissOutNow();

    // Held sideways the screen is short: a slimmer card, so less of the room is under it
    const compact = layout === "phone-landscape";
    const place =
        layout === "phone"
            ? "left-[max(0.5rem,env(safe-area-inset-left))] right-[max(0.5rem,env(safe-area-inset-right))] mx-auto max-w-[26rem]"
            : compact
              ? "left-[max(0.75rem,env(safe-area-inset-left))] w-[min(23rem,calc(100%-var(--room-rail-w,0px)-1.5rem))]"
              : "right-4 w-[23rem] sm:right-5";

    return (
        <AnimatePresence>
            {visible && (
                <motion.section
                    key="out-now"
                    aria-label={`Out now: ${item.title} by ${item.artist}`}
                    data-room-ui
                    // The cashier's speech bubble keeps clear of this card (hud/CashierBubble)
                    data-cashier-avoid
                    initial={reducedMotion ? { opacity: 0 } : { opacity: 0, y: -18, scale: 0.97 }}
                    animate={reducedMotion ? { opacity: 1 } : { opacity: 1, y: 0, scale: 1 }}
                    exit={reducedMotion ? { opacity: 0 } : { opacity: 0, y: -12, scale: 0.97 }}
                    transition={{ duration: reducedMotion ? 0.15 : 0.38, ease: EASE }}
                    style={{ top: "calc(var(--room-hud-h, 56px) + 8px)" }}
                    className={`pointer-events-auto absolute z-[31] ${place}`}
                >
                    <div className={`relative flex items-center overflow-hidden rounded-[16px] border-2 border-[#141714] bg-[#FAF9F6] pl-2 pr-1.5 text-[#141714] ${compact ? "gap-2.5 py-1.5" : "gap-3 py-2"} shadow-[0_16px_40px_rgba(0,0,0,0.55)]`}>
                        <div aria-hidden className="tiger-camo-strip absolute inset-x-0 top-0 h-1" />
                        <button
                            type="button"
                            onClick={open}
                            aria-label={`Open ${item.title} on the counter`}
                            className={`relative shrink-0 overflow-hidden rounded-[8px] ${compact ? "h-11 w-11" : "h-14 w-14"} border-2 border-[#141714] bg-[#141714] outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#365332]`}
                        >
                            {/* eslint-disable-next-line @next/next/no-img-element -- a pre-sized copy (optimizedUrl), not the image optimizer */}
                            <img src={optimizedUrl(item.cover, 128)} alt="" width={56} height={56} decoding="async" className="h-full w-full object-cover" />
                        </button>
                        <div className="min-w-0 flex-1 pt-0.5">
                            <span className="inline-block -rotate-3 rounded-[3px] border border-[#141714] bg-[#F5C542] px-1.5 font-display text-[13px] leading-[1.15] tracking-[0.08em] text-[#141714] shadow-[1px_1px_0_#141714]">
                                OUT NOW
                            </span>
                            <p className={`mt-1 truncate font-display uppercase leading-none tracking-[0.03em] ${compact ? "text-[18px]" : "text-[21px]"}`}>{item.title}</p>
                            <p className="truncate font-mono text-[10px] font-bold uppercase tracking-[0.14em] text-[#365332]">{item.artist}</p>
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                            {playable && (
                                <button
                                    type="button"
                                    onClick={play}
                                    aria-label={`Play ${item.title}`}
                                    className="flex h-11 w-11 items-center justify-center rounded-full outline-none focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#365332]"
                                >
                                    <span className="flex h-10 w-10 items-center justify-center rounded-full bg-[#365332] text-white shadow-[0_3px_10px_rgba(54,83,50,0.45)] transition-colors hover:bg-[#141714]">
                                        <Play className="ml-0.5 h-4 w-4 fill-current" aria-hidden />
                                    </span>
                                </button>
                            )}
                            <button
                                type="button"
                                onClick={open}
                                className="flex h-11 items-center gap-1 rounded-full px-2 font-mono text-[10px] font-bold uppercase tracking-[0.16em] text-[#141714] outline-none hover:text-[#365332] focus-visible:outline-2 focus-visible:outline-[#365332]"
                            >
                                <Disc3 className="h-3.5 w-3.5" aria-hidden />
                                Open
                            </button>
                            <button
                                type="button"
                                onClick={dismiss}
                                aria-label="Dismiss"
                                className="flex h-11 w-9 items-center justify-center rounded-full text-[#141714]/60 outline-none hover:text-[#141714] focus-visible:outline-2 focus-visible:outline-[#365332]"
                            >
                                <X className="h-4 w-4" aria-hidden />
                            </button>
                        </div>
                    </div>
                </motion.section>
            )}
        </AnimatePresence>
    );
}
