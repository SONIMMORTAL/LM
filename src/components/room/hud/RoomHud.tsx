"use client";

import { useEffect, useLayoutEffect, useRef } from "react";
import { ArrowLeft, ShoppingBag, Volume2, VolumeX } from "lucide-react";
import { useCart } from "@/context/CartContext";
import { LoafDeck } from "@/components/brand/LoafDeck";
import { LIVE_ZONES, RING_ORDER, STATION_LABELS, type StationId } from "@/lib/room/stations";
import { useRoomStore, type RoomState } from "../store";
import type { RoomExitReason } from "../types";
import { setHudBottom, useHudLayout } from "./layout";
import { QualityMenu, RoomSettingsMenu } from "./QualityMenu";

export interface RoomHudProps {
    /** "Back to room" and the back arrow: RoomExperience decides between history.back and store.back */
    onBack: () => void;
    /** QualityMenu's 2D → onExit("quality-2d"): the poster room */
    onExit: (reason: RoomExitReason) => void;
}

/** The station tabs: the room, then the ring of zones (the new releases on the counter first) */
const TABS: StationId[] = ["overview", ...RING_ORDER];

const chip =
    "flex h-9 items-center gap-1.5 rounded-full border border-white/25 bg-black/45 px-3 font-mono text-[9px] font-bold uppercase tracking-[0.2em] text-zinc-100 backdrop-blur-md transition-colors hover:border-[#9EC294] hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#9EC294]";

/** The phone bar's round controls: a 44 px target round a 36 px chip */
const roundTarget = "group flex h-11 w-11 shrink-0 items-center justify-center rounded-full outline-none";
const roundChip =
    "flex h-9 w-9 items-center justify-center rounded-full border border-white/25 bg-black/50 text-zinc-100 backdrop-blur-md transition-colors group-hover:border-[#9EC294] group-focus-visible:outline-2 group-focus-visible:outline-offset-2 group-focus-visible:outline-[#9EC294]";

/** The phone bar's sides: 6 px, or the landscape notch's inset where the page reaches under it */
const SIDE_INSETS = "pl-[max(0.375rem,env(safe-area-inset-left))] pr-[max(0.375rem,env(safe-area-inset-right))]";

function isCurrent(tab: StationId, station: StationId): boolean {
    return tab === station || (tab === "overview" && station === "entrance");
}

function tabLabel(tab: StationId): string {
    return tab === "overview" ? "Room" : STATION_LABELS[tab];
}

function StationTabs({ station, className }: { station: StationId; className: string }) {
    const goTo = useRoomStore((state) => state.goTo);
    return (
        <nav aria-label="Stations" className={className}>
            <ul className="flex items-center gap-1">
                {TABS.map((tab) => {
                    const current = isCurrent(tab, station);
                    const live = tab === "overview" || LIVE_ZONES.includes(tab as (typeof LIVE_ZONES)[number]);
                    return (
                        <li key={tab} className="shrink-0">
                            <button
                                type="button"
                                onClick={() => goTo(tab)}
                                aria-current={current ? "location" : undefined}
                                className={`relative flex h-8 items-center gap-1.5 rounded-full px-3 font-mono text-[9px] font-bold uppercase tracking-[0.18em] transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#9EC294] ${
                                    current ? "bg-[#FAF9F6] text-[#141714]" : "text-zinc-200 hover:bg-white/10 hover:text-white"
                                }`}
                            >
                                {live && tab !== "overview" && (
                                    <span aria-hidden className={`h-1.5 w-1.5 rounded-full ${current ? "bg-[#365332]" : "bg-[#9EC294]"}`} />
                                )}
                                {tabLabel(tab)}
                            </button>
                        </li>
                    );
                })}
            </ul>
        </nav>
    );
}

/**
 * The phones' station chips: one short row that scrolls sideways (no bar behind it), each
 * chip a 44 px target round a 32 px pill, the current one cream and kept in view
 */
function StationChips({ station, className }: { station: StationId; className: string }) {
    const goTo = useRoomStore((state) => state.goTo);
    const reducedMotion = useRoomStore((state) => state.reducedMotion);
    const listRef = useRef<HTMLUListElement>(null);

    // By hand rather than scrollIntoView, which could scroll the page under the room too
    useEffect(() => {
        const list = listRef.current;
        const current = list?.querySelector<HTMLElement>('[aria-current="location"]')?.closest("li");
        if (!list || !current) return;
        const pad = 28;
        const left = current.offsetLeft - pad;
        const right = current.offsetLeft + current.offsetWidth + pad;
        const behavior = reducedMotion ? "auto" : "smooth";
        if (left < list.scrollLeft) list.scrollTo({ left: Math.max(0, left), behavior });
        else if (right > list.scrollLeft + list.clientWidth) list.scrollTo({ left: right - list.clientWidth, behavior });
    }, [station, reducedMotion]);

    return (
        <nav aria-label="Stations" className={className}>
            <ul
                ref={listRef}
                className="hide-scrollbar relative flex items-center overflow-x-auto overscroll-x-contain px-1.5 [mask-image:linear-gradient(to_right,transparent,black_10px,black_calc(100%-22px),transparent)]"
            >
                {TABS.map((tab) => {
                    const current = isCurrent(tab, station);
                    return (
                        <li key={tab} className="shrink-0">
                            <button
                                type="button"
                                onClick={() => goTo(tab)}
                                aria-current={current ? "location" : undefined}
                                className="group flex h-11 items-center px-[3px] outline-none"
                            >
                                <span
                                    className={`flex h-8 items-center whitespace-nowrap rounded-full px-3 font-mono text-[12px] font-bold uppercase tracking-[0.1em] transition-colors group-focus-visible:outline-2 group-focus-visible:outline-offset-1 group-focus-visible:outline-[#9EC294] ${
                                        current
                                            ? "bg-[#FAF9F6] text-[#141714] shadow-[0_4px_14px_rgba(0,0,0,0.35)]"
                                            : "border border-white/20 bg-black/55 text-zinc-100 backdrop-blur-md group-active:bg-white/15"
                                    }`}
                                >
                                    {tabLabel(tab)}
                                </span>
                            </button>
                        </li>
                    );
                })}
            </ul>
        </nav>
    );
}

/** Where Back goes from here (store.back's next step), for the back chip */
function backTarget(state: RoomState): string {
    if (state.inspectSlug) return state.inspectFrom === "shelf" ? "new releases" : "crate";
    if (state.station === "rack" && state.rack.productId !== null) return state.rack.phase === "closeup" ? "garment" : "rack";
    if (state.station === "accessories" && state.rack.productId !== null) return "wall";
    if ((state.station === "tv" || state.station === "dvd") && (state.tv.playing || state.tv.videoId)) return state.tv.bigScreen ? "TV" : "DVDs";
    if (state.station === "table" && (state.book.open || state.mag.open)) return state.mag.readerOpen ? "magazine" : "table";
    return "room";
}

/** What the bar names as where you are */
function whereLabel(state: RoomState): string {
    if (state.inspectSlug) return state.inspectFrom === "shelf" ? STATION_LABELS.shelf : STATION_LABELS.crate;
    if (state.station === "entrance") return "The room";
    if (state.station === "table" && state.book.open) return "Black book";
    if (state.station === "table" && state.mag.open) return state.magazine.title;
    return STATION_LABELS[state.station];
}

function BagButton({ compact }: { compact: boolean }) {
    const { cartCount, setIsCartOpen } = useCart();
    const label = `Open bag, ${cartCount} ${cartCount === 1 ? "item" : "items"}`;
    const count = (
        <span
            aria-hidden
            className={`flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[9px] ${
                cartCount > 0 ? "bg-[#365332] text-white" : "bg-[#141714]/10 text-[#141714]"
            }`}
        >
            {cartCount}
        </span>
    );
    if (compact) {
        return (
            <button type="button" onClick={() => setIsCartOpen(true)} aria-label={label} className="group flex h-11 shrink-0 items-center rounded-full px-0.5 outline-none">
                <span className="flex h-9 items-center gap-1.5 rounded-full border-2 border-white bg-white px-2.5 font-mono text-[10px] font-bold uppercase tracking-[0.16em] text-[#141714] transition-colors group-hover:bg-[#365332] group-hover:text-white group-focus-visible:outline-2 group-focus-visible:outline-offset-2 group-focus-visible:outline-[#9EC294]">
                    <ShoppingBag className="h-4 w-4" aria-hidden />
                    {count}
                </span>
            </button>
        );
    }
    return (
        <button
            type="button"
            onClick={() => setIsCartOpen(true)}
            aria-label={label}
            className="relative flex h-9 items-center gap-1.5 rounded-full border-2 border-white bg-white px-3 font-mono text-[9px] font-bold uppercase tracking-[0.2em] text-[#141714] transition-colors hover:border-[#9EC294] hover:bg-[#365332] hover:text-white"
        >
            <ShoppingBag className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Bag</span>
            {count}
        </button>
    );
}

/**
 * The bar over the canvas: back (or the label's mark at the overview), where you are, the
 * station tabs, then the sound switch, quality (its 2D is the poster room) and the bag. The
 * global Header draws nothing on "/", so the bag lives here. Everything stays below z-50,
 * under the MusicPlayer pill, the cart and the purchase modals. At z-40 it sits over the
 * cards (z-30) and the phone sheets (z-39), so its menu opens over them, and under the
 * magazine reader (z-40, later in the page), which covers the whole stage.
 *
 * Desktops and tablets get the full bar (useHudLayout "full"). Phones get a slim one: back,
 * where you are, the bag and one settings icon (sound and quality), with the stations as a row
 * of small chips under it in portrait, or inline in the one row on a phone held sideways.
 * The bar reports where it ends (setHudBottom, and --room-hud-h on the stage) so the phone
 * sheets, the phone TV and the short-screen cards stop under it.
 */
export function RoomHud({ onBack, onExit }: RoomHudProps) {
    const station = useRoomStore((state) => state.station);
    const inspecting = useRoomStore((state) => state.inspectSlug !== null);
    const backTo = useRoomStore(backTarget);
    const where = useRoomStore(whereLabel);
    const ready = useRoomStore((state) => state.ready);
    const sfxMuted = useRoomStore((state) => state.sfxMuted);
    const toggleSfx = useRoomStore((state) => state.toggleSfx);
    const layout = useHudLayout();
    const rootRef = useRef<HTMLDivElement>(null);

    const canGoBack = inspecting || (station !== "overview" && station !== "entrance");

    // Where the bar ends, for the panels that must stop under it
    useLayoutEffect(() => {
        const root = rootRef.current;
        const stage = root?.closest<HTMLElement>("[data-room-stage]");
        if (!root || !stage) return;
        const measure = () => {
            const bottom = root.getBoundingClientRect().bottom - stage.getBoundingClientRect().top;
            setHudBottom(bottom);
            stage.style.setProperty("--room-hud-h", `${Math.round(bottom)}px`);
        };
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(root);
        observer.observe(stage);
        return () => observer.disconnect();
    }, [layout]);

    const fade = `pointer-events-none absolute inset-x-0 top-0 z-40 transition-opacity duration-500 ${ready ? "opacity-100" : "opacity-0"}`;

    if (layout !== "full") {
        const sideways = layout === "phone-landscape";
        return (
            <div ref={rootRef} data-room-hud className={fade}>
                <div aria-hidden className="tiger-camo-strip h-1 w-full" />
                <div
                    aria-hidden
                    className={`absolute inset-x-0 top-0 -z-10 bg-gradient-to-b from-black/75 via-black/35 to-transparent ${sideways ? "h-20" : "h-32"}`}
                />
                {/* safe-top pads the notch (with viewport-fit=cover); the row keeps its 48 px under it, and clear of the sides' insets */}
                <header className="pointer-events-auto safe-top">
                    <div className={`flex h-12 items-center gap-1 ${SIDE_INSETS}`}>
                        {canGoBack ? (
                            <button type="button" onClick={onBack} className={roundTarget} aria-label={`Back to the ${backTo}`}>
                                <span className={roundChip}>
                                    <ArrowLeft className="h-4 w-4" aria-hidden />
                                </span>
                            </button>
                        ) : (
                            <span className="flex h-11 w-11 shrink-0 items-center justify-center">
                                <LoafDeck size={34} />
                            </span>
                        )}
                        <p aria-hidden className={`min-w-0 truncate pl-0.5 font-display uppercase leading-none tracking-[0.05em] text-white ${sideways ? "max-w-[11rem] text-[19px]" : "flex-1 text-[21px]"}`}>
                            {canGoBack ? where : "Loaf Records"}
                        </p>
                        {sideways && <StationChips station={station} className="min-w-0 flex-1" />}
                        <BagButton compact />
                        <RoomSettingsMenu onExit={onExit} />
                    </div>
                </header>
                {!sideways && <StationChips station={station} className={`pointer-events-auto -mt-0.5 ${SIDE_INSETS}`} />}
            </div>
        );
    }

    return (
        <div ref={rootRef} data-room-hud className={fade}>
            <div aria-hidden className="tiger-camo-strip h-1.5 w-full" />
            <div
                aria-hidden
                className="absolute inset-x-0 top-0 -z-10 h-28 bg-gradient-to-b from-black/70 via-black/30 to-transparent"
            />
            <header className="pointer-events-auto flex items-center gap-2 px-3 pt-3 sm:px-5 safe-top">
                <div className="flex min-w-0 items-center gap-2">
                    {canGoBack ? (
                        <button type="button" onClick={onBack} className={`${chip} shrink-0 whitespace-nowrap`} aria-label={`Back to the ${backTo}`}>
                            <ArrowLeft className="h-3.5 w-3.5" />
                            <span className="hidden sm:inline xl:hidden 2xl:inline">Back to {backTo}</span>
                        </button>
                    ) : (
                        <span className="flex items-center gap-2.5">
                            <LoafDeck size={36} />
                            <span className="hidden flex-col leading-none sm:flex xl:hidden 2xl:flex">
                                <span className="font-display text-xl tracking-[0.08em] text-white">LOAF RECORDS</span>
                                <span className="text-[8px] uppercase tracking-[0.35em] text-zinc-300/90">The trap house · BK</span>
                            </span>
                        </span>
                    )}
                    {canGoBack && (
                        <span className="truncate font-display text-lg uppercase tracking-[0.06em] text-white/90 sm:text-xl xl:hidden" aria-hidden>
                            {where}
                        </span>
                    )}
                </div>

                <StationTabs
                    station={station}
                    className="mx-auto hidden shrink-0 rounded-full border border-white/15 bg-black/45 p-0.5 backdrop-blur-md xl:block"
                />

                <div className="ml-auto flex shrink-0 items-center gap-1.5">
                    <button
                        type="button"
                        onClick={toggleSfx}
                        aria-pressed={!sfxMuted}
                        aria-label={sfxMuted ? "Turn room sounds on" : "Turn room sounds off"}
                        className={`${chip} w-9 justify-center px-0`}
                    >
                        {sfxMuted ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
                    </button>
                    <QualityMenu onExit={onExit} />
                    <BagButton compact={false} />
                </div>
            </header>

            {/* Tablets and small laptops: the tabs scroll in a strip under the bar (inline from xl, where they fit) */}
            <div className="pointer-events-auto mt-2 px-3 xl:hidden">
                <StationTabs
                    station={station}
                    className="hide-scrollbar overflow-x-auto rounded-full border border-white/15 bg-black/45 p-0.5 backdrop-blur-md [mask-image:linear-gradient(to_right,black_calc(100%-24px),transparent)]"
                />
            </div>
        </div>
    );
}
