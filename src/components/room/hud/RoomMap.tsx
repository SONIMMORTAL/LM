"use client";

import { useState } from "react";
import { MAGAZINE_CREW } from "@/lib/room/magazine";
import { CASHIER_LABEL } from "@/lib/room/cashier/line";
import { LIVE_ZONES, STATION_LABELS, type ZoneId } from "@/lib/room/stations";
import { selectNewReleases, useRoomStore } from "../store";
import { POSTER_ART } from "../textures/poster-layout";
import { openPosterLightbox } from "./PosterLightbox";
import { wallArtSummary } from "./posterCopy";

const linkClass =
    "block w-full rounded-lg px-2.5 py-1.5 text-left text-[13px] text-[#141714] transition-colors hover:bg-[#141714]/[0.06] focus-visible:bg-[#9EC294]/35 focus-visible:outline-none";

/** Hand focus to the open card's main control once it's in, so it's the next thing Enter does */
function focusCard(): void {
    window.setTimeout(() => document.querySelector<HTMLElement>("[data-room-card] [data-primary]")?.focus(), 80);
}

const heading = "mt-3 px-2.5 font-mono text-[9px] font-bold uppercase tracking-[0.22em] text-[#365332]";

/**
 * The accessible room. A visually hidden <nav> that shows as a panel while focus is in it:
 * a button per zone (store.goTo), per new release on the counter display (store.inspect
 * from "shelf"), per crate item (store.inspect), per garment and accessory (store.pickProduct,
 * straight to its card), per video (store.selectVideo, then Play in the panel), and the black
 * book and the magazine (open, or straight into the reader), the art on the walls (the poster
 * lightbox, which steps through every piece), the cashier (he says his line, read out by the
 * live region), with the crew in the magazine:
 * The Crew and each member's feature open the reader at that article. Keyboard and
 * screen-reader visitors reach every play, buy, read and watch through this and the panels;
 * the canvas is aria-hidden.
 */
export function RoomMap() {
    const items = useRoomStore((state) => state.items);
    const newReleases = useRoomStore(selectNewReleases);
    const magazine = useRoomStore((state) => state.magazine);
    const station = useRoomStore((state) => state.station);
    const inspectSlug = useRoomStore((state) => state.inspectSlug);
    const inspectFrom = useRoomStore((state) => state.inspectFrom);
    const merch = useRoomStore((state) => state.merch);
    const productId = useRoomStore((state) => state.rack.productId);
    const videos = useRoomStore((state) => state.videos);
    const videoId = useRoomStore((state) => state.tv.videoId);
    const cashierHere = useRoomStore((state) => state.cashier.status === "ready");
    const goTo = useRoomStore((state) => state.goTo);
    const inspect = useRoomStore((state) => state.inspect);
    const [open, setOpen] = useState(false);

    const lift = (slug: string, from: "crate" | "shelf" = "crate") => {
        inspect(slug, from);
        // Hand focus to the card once it's in, so Play and Buy are the next Tab stops
        focusCard();
    };
    /** The crew lives in the magazine: open the reader at The Crew or a member's feature */
    const readAbout = (article: string) => useRoomStore.getState().openMagazine({ article, reader: true });
    const features = magazine.articles.filter((article) => article.kind === "feature");
    const pick = (id: number) => {
        useRoomStore.getState().pickProduct(id, { closeup: true });
        focusCard();
    };
    const pull = (id: string) => {
        useRoomStore.getState().selectVideo(id);
        focusCard();
    };
    /** The keyboard's tap on the cashier: over to the new releases if the visitor is elsewhere, and he says his line */
    const askCashier = () => {
        const state = useRoomStore.getState();
        if (state.station !== "shelf" || state.inspectSlug) state.goTo("shelf");
        state.tapCashier();
    };

    return (
        <nav
           
            aria-label="Room map"
            onFocus={() => setOpen(true)}
            onBlur={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false);
            }}
            className={
                open
                    ? "absolute left-4 top-24 z-40 max-h-[calc(100%-8rem)] w-72 overflow-y-auto rounded-2xl border-2 border-[#141714] bg-[#FAF9F6] p-3 shadow-[0_18px_44px_rgba(0,0,0,0.5)]"
                    : "sr-only"
            }
        >
            <h2 className="px-2.5 font-mono text-[9px] font-bold uppercase tracking-[0.22em] text-[#365332]">Room map</h2>
            <ul className="mt-1">
                <li>
                    <button type="button" onClick={() => goTo("overview")} aria-current={station === "overview" ? "location" : undefined} className={linkClass}>
                        The whole room
                    </button>
                </li>
                {LIVE_ZONES.map((zone: ZoneId) => (
                    <li key={zone}>
                        <button type="button" onClick={() => goTo(zone)} aria-current={station === zone ? "location" : undefined} className={linkClass}>
                            {STATION_LABELS[zone]}
                        </button>
                    </li>
                ))}
                {/* His only keyboard and screen-reader access (the canvas is aria-hidden): here with the places, not inside a list that can be empty */}
                {cashierHere && (
                    <li>
                        <button type="button" onClick={askCashier} className={linkClass}>
                            {CASHIER_LABEL} <span className="text-[#61675E]">· behind the counter</span>
                        </button>
                    </li>
                )}
            </ul>
            {newReleases.length > 0 && (
                <>
                    <h3 className={heading}>On the counter · new releases</h3>
                    <ul className="mt-1">
                        {newReleases.map((entry) => (
                            <li key={entry.item.slug}>
                                <button
                                    type="button"
                                    onClick={() => lift(entry.item.slug, "shelf")}
                                    aria-current={inspectSlug === entry.item.slug && inspectFrom === "shelf" ? "true" : undefined}
                                    className={linkClass}
                                >
                                    {entry.item.title} <span className="text-[#61675E]">· {entry.item.artist}</span>
                                </button>
                            </li>
                        ))}
                    </ul>
                </>
            )}
            <h3 className={heading}>In the crate</h3>
            <ul className="mt-1">
                {items.map((item) => (
                    <li key={item.slug}>
                        <button
                            type="button"
                            onClick={() => lift(item.slug)}
                            aria-current={inspectSlug === item.slug && inspectFrom === "crate" ? "true" : undefined}
                            className={linkClass}
                        >
                            {item.title} <span className="text-[#61675E]">· {item.artist}</span>
                        </button>
                    </li>
                ))}
            </ul>
            <h3 className={heading}>On the table</h3>
            <ul className="mt-1">
                <li>
                    <button
                        type="button"
                        onClick={() => {
                            useRoomStore.getState().openBook();
                            focusCard();
                        }}
                        className={linkClass}
                    >
                        The black book <span className="text-[#61675E]">· the gallery&apos;s prints</span>
                    </button>
                </li>
                <li>
                    <button type="button" onClick={() => useRoomStore.getState().openMagazine({ reader: true })} className={linkClass}>
                        Read {magazine.title} <span className="text-[#61675E]">· the crew&apos;s story</span>
                    </button>
                </li>
            </ul>
            <h3 className={heading}>On the walls</h3>
            <ul className="mt-1">
                <li>
                    <button type="button" onClick={() => openPosterLightbox(0)} className={linkClass}>
                        The paste-ups <span className="text-[#61675E]">· {wallArtSummary(POSTER_ART)}</span>
                    </button>
                </li>
            </ul>
            <h3 className={heading}>The crew · in the magazine</h3>
            <ul className="mt-1">
                <li>
                    <button type="button" onClick={() => readAbout(MAGAZINE_CREW)} className={linkClass}>
                        The Crew <span className="text-[#61675E]">· who&apos;s who</span>
                    </button>
                </li>
                {features.map((article) => (
                    <li key={article.slug}>
                        <button type="button" onClick={() => readAbout(article.slug)} className={linkClass}>
                            {article.headline} <span className="text-[#61675E]">· the feature</span>
                        </button>
                    </li>
                ))}
            </ul>
            {merch && merch.garments.length > 0 && (
                <>
                    <h3 className={heading}>On the rack</h3>
                    <ul className="mt-1">
                        {merch.garments.map((garment) => (
                            <li key={garment.id}>
                                <button
                                    type="button"
                                    onClick={() => pick(garment.id)}
                                    aria-current={productId === garment.id ? "true" : undefined}
                                    className={linkClass}
                                >
                                    {garment.name} <span className="text-[#61675E]">· {garment.priceRange}</span>
                                </button>
                            </li>
                        ))}
                    </ul>
                </>
            )}
            {merch && merch.accessories.length > 0 && (
                <>
                    <h3 className={heading}>On the accessory wall</h3>
                    <ul className="mt-1">
                        {merch.accessories.map((accessory) => (
                            <li key={accessory.id}>
                                <button
                                    type="button"
                                    onClick={() => pick(accessory.id)}
                                    aria-current={productId === accessory.id ? "true" : undefined}
                                    className={linkClass}
                                >
                                    {accessory.name} <span className="text-[#61675E]">· {accessory.priceRange}</span>
                                </button>
                            </li>
                        ))}
                    </ul>
                </>
            )}
            {videos.length > 0 && (
                <>
                    <h3 className={heading}>In the DVD tower</h3>
                    <ul className="mt-1">
                        {videos.map((video) => (
                            <li key={video.youtubeId}>
                                <button
                                    type="button"
                                    onClick={() => pull(video.youtubeId)}
                                    aria-current={videoId === video.youtubeId ? "true" : undefined}
                                    className={linkClass}
                                >
                                    {video.headline}
                                </button>
                            </li>
                        ))}
                    </ul>
                </>
            )}
        </nav>
    );
}
