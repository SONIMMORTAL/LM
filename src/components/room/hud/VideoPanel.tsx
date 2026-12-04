"use client";

import { useEffect, useRef } from "react";
import Image from "next/image";
import Link from "next/link";
import { ArrowUpRight, Play, Tv } from "lucide-react";
import { VIDEO_CATEGORY_LABELS, VIDEO_FILTERS, videosInFilter, type RoomVideo } from "@/lib/room/videos";
import { selectTvPlayerOpen, selectVideo, selectVideoPanelOpen, useRoomStore, type RoomState } from "../store";
import { ZonePanel, panelButton, panelChip, panelKicker, panelLink, panelTitle } from "./ZonePanel";

export interface VideoPanelProps {
    /** Close the panel (default: store.back: puts the case back, then leaves the corner) */
    onClose?: () => void;
}

/** On a phone the list stays up under the TV player while a video plays */
function selectOpen(state: RoomState): boolean {
    return selectVideoPanelOpen(state) || (state.portrait && selectTvPlayerOpen(state));
}

function metaLine(video: RoomVideo): string {
    return [VIDEO_CATEGORY_LABELS[video.category], video.credits, video.filmCredit, video.year ? String(video.year) : null].filter(Boolean).join(" · ");
}

/**
 * The DOM side of the DVD tower, the keyboard's and screen reader's way to every case: the
 * filter chips (they also light up the matching cases in the tower), every video in the
 * filter as a button that pulls its case out (selectVideo), each with a real link to its
 * page, and the case that's out: its thumbnail, title, credits, a full tape's tracklist,
 * "Play on the TV" (playVideo: claims the audio, pauses the player, logs the play and moves
 * the camera to the screen) and links to /videos?v=<id> and /loaf-films.
 * Desktop: the card bottom-left; phones: the sheet, which stays up under the TV player while
 * a video plays (a row then switches the TV to that video).
 */
export function VideoPanel({ onClose }: VideoPanelProps) {
    const open = useRoomStore(selectOpen);
    const videos = useRoomStore((state) => state.videos);
    const videosStatus = useRoomStore((state) => state.videosStatus);
    const filter = useRoomStore((state) => state.tv.filter);
    const playing = useRoomStore((state) => state.tv.playing);
    const portrait = useRoomStore((state) => state.portrait);
    const selected = useRoomStore(selectVideo);
    const close = onClose ?? (() => useRoomStore.getState().back());
    const shown = videosInFilter(videos, filter);
    const listRef = useRef<HTMLUListElement>(null);
    const playRef = useRef<HTMLButtonElement>(null);
    const selectedId = selected?.youtubeId ?? null;

    // Keep the case that's out in view in the desktop list (scrolling only the list, so the
    // card and its Play stay put); in the phone sheet the card is at the top anyway
    useEffect(() => {
        const list = listRef.current;
        if (!open || !selectedId || portrait || !list) return;
        const row = list.querySelector<HTMLElement>(`[data-video="${CSS.escape(selectedId)}"]`);
        if (!row) return;
        const box = list.getBoundingClientRect();
        const at = row.getBoundingClientRect();
        if (at.top < box.top) list.scrollTop -= box.top - at.top + 4;
        else if (at.bottom > box.bottom) list.scrollTop += at.bottom - box.bottom + 4;
    }, [open, selectedId, portrait]);

    // Focus that was lost with the TV player (Stop) or a closed card comes back to Play
    useEffect(() => {
        if (!open || !selectedId || playing) return;
        const active = document.activeElement;
        if (!active || active === document.body) playRef.current?.focus({ preventScroll: true });
    }, [open, selectedId, playing]);

    const pick = (id: string) => {
        const store = useRoomStore.getState();
        if (store.tv.playing) store.playVideo(id);
        else store.selectVideo(id);
    };

    return (
        <ZonePanel open={open} title="The DVD tower" onClose={close} width="min(400px, calc(100% - 2rem))">
            <p className={panelKicker}>
                Loaf Vision · {videos.length} videos{videosStatus === "loading" ? " · checking the channel…" : ""}
            </p>

            {selected ? (
                <div className="mt-2">
                    {/* Phones see the case's menu on the TV above the sheet, so the sheet skips the big picture */}
                    <div className={`relative aspect-video w-full overflow-hidden rounded-xl border-2 border-[#141714] bg-[#141714] ${portrait ? "hidden" : ""}`}>
                        <Image
                            key={selected.youtubeId}
                            src={selected.thumbnailMax ?? selected.thumbnail}
                            alt=""
                            fill
                            sizes="400px"
                            className="object-cover"
                        />
                        {playing && (
                            <span className="absolute left-2 top-2 inline-flex items-center gap-1 rounded-full bg-[#141714]/85 px-2 py-1 font-mono text-[8px] font-bold uppercase tracking-[0.2em] text-[#9EC294]">
                                <Tv className="h-3 w-3" /> On the TV
                            </span>
                        )}
                    </div>
                    <h2 className={`${panelTitle} pr-8 ${portrait ? "mt-1 text-[1.45rem]" : "mt-3 text-[1.6rem]"}`}>{selected.headline}</h2>
                    <p className="mt-1 text-xs text-[#3E443B]">{metaLine(selected)}</p>
                    {selected.tracks.length > 0 && (
                        <details className="mt-2 text-xs text-[#3E443B]">
                            <summary className="cursor-pointer font-mono text-[9px] font-bold uppercase tracking-[0.2em] text-[#141714]">
                                Tracklist · {selected.tracks.length}
                            </summary>
                            <ol className="mt-1.5 max-h-32 list-decimal overflow-y-auto pl-5 leading-relaxed">
                                {selected.tracks.map((track, index) => (
                                    <li key={`${index}-${track}`}>{track}</li>
                                ))}
                            </ol>
                        </details>
                    )}
                    <div data-sheet-peek className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
                        {!playing && (
                            <button ref={playRef} type="button" data-primary className={panelButton} onClick={() => useRoomStore.getState().playVideo()}>
                                <Play className="h-3.5 w-3.5 fill-current" /> Play on the TV
                            </button>
                        )}
                        <Link href={selected.href} className={panelLink}>
                            On the videos page <ArrowUpRight className="h-3.5 w-3.5" />
                        </Link>
                        {selected.filmsHref && (
                            <Link href={selected.filmsHref} className={panelLink}>
                                Loaf Films <ArrowUpRight className="h-3.5 w-3.5" />
                            </Link>
                        )}
                    </div>
                </div>
            ) : (
                <div className="mt-1">
                    <h2 className={`${panelTitle} pr-8 text-[1.7rem]`}>Pick a tape</h2>
                    <p className={`mt-1 leading-relaxed text-[#3E443B] ${portrait ? "text-[14px]" : "text-xs"}`}>
                        {portrait
                            ? "Every video on one tower. Pick one below, then play it on the TV."
                            : "Every video on one tower. Turn it with the arrow keys or a drag, pull a case out, then play it on the TV."}
                    </p>
                </div>
            )}

            {/* Phones: one row that scrolls sideways, so the list starts right under it */}
            <div
                // The sheet's peek ends here until a case is out (then it ends at Play, above)
                data-sheet-peek={selected ? undefined : ""}
                className={portrait ? "hide-scrollbar -mx-4 mt-3 flex gap-1.5 overflow-x-auto px-4 [&>button]:shrink-0" : "mt-4 flex flex-wrap gap-1.5"}
                role="group"
                aria-label="Show"
            >
                {VIDEO_FILTERS.map((entry) => {
                    const count = videosInFilter(videos, entry.id).length;
                    return (
                        <button
                            key={entry.id}
                            type="button"
                            aria-pressed={entry.id === filter}
                            disabled={count === 0}
                            onClick={() => useRoomStore.getState().setVideoFilter(entry.id)}
                            className={panelChip}
                        >
                            {entry.label}
                            <span className="ml-1.5 opacity-60">{count}</span>
                        </button>
                    );
                })}
            </div>

            <ul
                ref={listRef}
                aria-label="Videos"
                // The phone sheet scrolls as a whole; the desktop card keeps the list in its own box
                className={`mt-3 rounded-xl border border-[#141714]/10 bg-white/60 p-1 ${portrait ? "" : "max-h-60 overflow-y-auto overscroll-contain"}`}
            >
                {shown.map((video) => {
                    const current = video.youtubeId === selectedId;
                    return (
                        <li key={video.youtubeId} className="flex items-center gap-1">
                            <button
                                type="button"
                                data-video={video.youtubeId}
                                aria-current={current ? "true" : undefined}
                                onClick={() => pick(video.youtubeId)}
                                className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg px-1.5 py-1.5 text-left hover:bg-[#141714]/[0.06] focus-visible:outline-2 focus-visible:outline-[#365332] aria-[current=true]:bg-[#9EC294]/35"
                            >
                                <span className="relative h-9 w-16 shrink-0 overflow-hidden rounded-md bg-[#141714]">
                                    <Image src={video.thumbnail} alt="" fill sizes="64px" className="object-cover" loading="lazy" />
                                </span>
                                <span className="min-w-0">
                                    <span className={`block truncate font-semibold leading-tight text-[#141714] ${portrait ? "text-[14px]" : "text-[13px]"}`}>{video.headline}</span>
                                    <span className="block truncate font-mono text-[8px] font-bold uppercase tracking-[0.18em] text-[#365332]">
                                        {current && playing ? "On the TV" : VIDEO_CATEGORY_LABELS[video.category]}
                                    </span>
                                </span>
                            </button>
                            <Link
                                href={video.href}
                                aria-label={`${video.headline} on the videos page`}
                                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[#141714]/60 hover:bg-[#141714] hover:text-white"
                            >
                                <ArrowUpRight className="h-3.5 w-3.5" />
                            </Link>
                        </li>
                    );
                })}
            </ul>
            <div className="mt-3 flex flex-wrap gap-x-4 gap-y-2">
                <Link href="/videos" className={panelLink}>
                    All the videos <ArrowUpRight className="h-3.5 w-3.5" />
                </Link>
                <Link href="/loaf-films" className={panelLink}>
                    Loaf Films <ArrowUpRight className="h-3.5 w-3.5" />
                </Link>
            </div>
        </ZonePanel>
    );
}
