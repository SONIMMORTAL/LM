"use client";

import { useEffect, useMemo } from "react";
import Image from "next/image";
import Link from "next/link";
import { AnimatePresence, motion } from "framer-motion";
import { ArrowUpRight, Disc3, ExternalLink, Pause, Play, ShoppingBag, Tv, X } from "lucide-react";
import { trackCredits } from "@/lib/credits";
import { crateSections, insertLines, newReleaseIndex, tracksFor, type CrateBuy, type CrateItem, type RoomTrack } from "@/lib/room/catalog";
import { formatPrice, RELEASES } from "@/lib/releases";
import { pause, playTrack } from "../player-bridge";
import { optimizedUrl } from "../textures/optimized-url";
import { selectInspectItem, selectNewReleases, useRoomStore, type InspectSource, type Overlay } from "../store";
import { BottomSheet } from "./BottomSheet";
import { CARD_POSITION, useHudLayout } from "./layout";

export interface ReleaseCardProps {
    /** The close button; defaults to store.back(). RoomExperience can pass its own (history-aware) back */
    onClose?: () => void;
}

const KIND_LABEL: Record<CrateItem["kind"], string> = { cd: "CD", tape: "Tape", book: "Audio book" };

const EASE = [0.32, 0.72, 0, 1] as const;

function priceText(buy: CrateBuy): string {
    if (buy.kind === "album") return formatPrice(buy.price);
    const release = RELEASES[buy.id];
    return release.price !== undefined ? formatPrice(release.price) : `from ${formatPrice(release.minPrice)}`;
}

function overlayFor(buy: CrateBuy): Overlay {
    return buy.kind === "release"
        ? { kind: "buy-release", id: buy.id }
        : { kind: "buy-album", album: { name: buy.name, artist: buy.artist, cover: buy.cover, price: buy.price } };
}

const sameTitle = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The close button's name: back where it came from */
function putBackLabel(from: InspectSource): string {
    return from === "shelf" ? "Put it back on the new-release display" : "Put it back in the crate";
}

/** Three bouncing bars for the song that's playing (globals.css eq-bar keyframes); still under reduced motion */
function NowPlayingBars({ playing }: { playing: boolean }) {
    const reducedMotion = useRoomStore((state) => state.reducedMotion);
    const bounce = playing && !reducedMotion;
    return (
        <span aria-hidden className="flex h-3 items-end gap-[2px]">
            {[1, 2, 3].map((bar) => (
                <span
                    key={bar}
                    className={`w-[3px] rounded-[1px] bg-[#365332] ${bounce ? `eq-bar-${bar}` : ""}`}
                    style={{ height: bounce ? "100%" : `${30 + bar * 15}%` }}
                />
            ))}
        </span>
    );
}

const pillBase =
    "inline-flex h-10 items-center justify-center gap-2 rounded-full px-4 font-mono text-[10px] font-bold uppercase tracking-[0.2em] transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#365332]";
const pillDark = `${pillBase} bg-[#141714] text-white hover:bg-[#365332]`;
const pillLight = `${pillBase} border-2 border-[#141714] bg-white text-[#141714] hover:bg-[#9EC294]`;
const pillGhost = `${pillBase} border border-[#141714]/20 bg-transparent text-[#3E443B] hover:border-[#141714] hover:text-[#141714]`;

interface DetailsProps {
    item: CrateItem;
    compact: boolean;
    onClose: (() => void) | null;
}

/** The card's contents; keyed by item so it starts fresh for each one */
function ReleaseDetails({ item, compact, onClose }: DetailsProps) {
    const tracks = useRoomStore((state) => state.tracks);
    const tapeTracklists = useRoomStore((state) => state.tapeTracklists);
    const items = useRoomStore((state) => state.items);
    const from = useRoomStore((state) => state.inspectFrom);
    const phase = useRoomStore((state) => state.inspectPhase);
    const trackId = useRoomStore((state) => state.player.trackId);
    const isPlaying = useRoomStore((state) => state.player.isPlaying);
    const { playItem, openOverlay, setInspectPhase, goTo, announce } = useRoomStore.getState();

    const lines = useMemo(() => insertLines(item, tracks, tapeTracklists), [item, tracks, tapeTracklists]);
    const songs = useMemo(() => tracksFor(item, tracks), [item, tracks]);
    const songForLine = useMemo(() => {
        const exact = songs.length === lines.length;
        return lines.map((line, index): RoomTrack | undefined =>
            exact ? songs[index] : songs.find((song) => sameTitle(trackCredits(song).title, line.title))
        );
    }, [songs, lines]);

    // Its place where it was lifted from: "3 of 11" in the crate, "New releases · 2 of 5" on the counter
    const shelfPosition = from === "shelf" ? newReleaseIndex(items, item.slug) : -1;
    const position = shelfPosition >= 0 ? shelfPosition : items.findIndex((entry) => entry.slug === item.slug);
    const positionText =
        shelfPosition >= 0 ? `New releases · ${shelfPosition + 1} of ${selectNewReleases({ items }).length}` : `${position + 1} of ${items.length}`;
    const section = crateSections(items).find((entry) => entry.id === item.section)?.label;
    const albumOn = songs.some((song) => song.id === trackId);
    const albumPlaying = albumOn && isPlaying;
    const unit = item.kind === "book" ? "Chapters" : "Tracklist";
    const pageLabel = item.kind === "tape" ? "Watch on Videos" : item.kind === "book" ? "Audio book page" : "Album page";

    const playAlbum = () => {
        if (albumPlaying) {
            pause();
            return;
        }
        if (albumOn && trackId) {
            playTrack(trackId);
            return;
        }
        if (playItem(item.slug)) announce(`Playing ${item.title} on the stereo`);
    };

    const playSong = (song: RoomTrack, title: string) => {
        if (song.id === trackId && isPlaying) {
            pause();
            return;
        }
        if (playItem(item.slug, { trackId: song.id, flyDisc: !albumOn })) announce(`Playing ${title}`);
    };

    const caseOpen = phase === "open";
    const buy = item.buy;

    return (
        // The desktop card pads itself; the phone sheet already has its padding
        <div data-room-card className={onClose ? (compact ? "p-4" : "p-4 sm:p-5") : ""}>
            <div className="flex gap-3.5 pr-8">
                <div
                    className={`relative shrink-0 overflow-hidden rounded-[6px] border border-[#141714]/25 bg-[#141714] shadow-[0_6px_16px_rgba(20,23,20,0.25)] ${
                        compact ? "h-[64px] w-[64px]" : "h-[88px] w-[88px]"
                    }`}
                >
                    {/* The pre-sized copy: images aren't resized on the fly (next.config unoptimized), and the originals run to 2.3 MB */}
                    <Image src={optimizedUrl(item.cover, 256)} alt="" fill sizes={compact ? "64px" : "88px"} className="object-cover" />
                </div>
                <div className="min-w-0 flex-1">
                    <p className="font-mono text-[9px] font-bold uppercase tracking-[0.22em] text-[#365332]">
                        {[section, KIND_LABEL[item.kind], item.year].filter(Boolean).join(" · ")}
                    </p>
                    <h2
                        className={`mt-1 font-display uppercase leading-[0.88] tracking-[0.01em] text-[#141714] ${
                            compact ? "text-[1.75rem]" : "text-[2.15rem]"
                        }`}
                    >
                        {item.title}
                    </h2>
                    <p className={`mt-1 font-semibold text-[#3E443B] ${compact ? "text-[14px]" : "text-[12px]"}`}>{item.artist}</p>
                </div>
            </div>
            {onClose && (
                <button
                    type="button"
                    onClick={onClose}
                    aria-label={putBackLabel(from)}
                    className="absolute right-3 top-4 flex h-8 w-8 items-center justify-center rounded-full border border-[#141714]/15 bg-white text-[#141714] transition-colors hover:bg-[#141714] hover:text-white"
                >
                    <X className="h-4 w-4" />
                </button>
            )}

            <div data-sheet-peek className="mt-4 flex flex-wrap gap-2">
                {songs.length > 0 && (
                    <button type="button" data-primary onClick={playAlbum} className={pillDark}>
                        {albumPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5 fill-current" />}
                        {albumPlaying ? "Pause" : albumOn ? "Resume" : item.slug === "god-is-good" ? "Play previews" : "Play album"}
                    </button>
                )}
                {buy && (
                    <button type="button" data-primary onClick={() => openOverlay(overlayFor(buy))} className={songs.length ? pillLight : pillDark}>
                        <ShoppingBag className="h-3.5 w-3.5" />
                        Buy
                        <span className="font-semibold normal-case tracking-[0.04em] opacity-75">{priceText(buy)}</span>
                    </button>
                )}
                {item.kind === "tape" && (
                    // A real link to the tape's page, but a plain click plays it on the room's own TV,
                    // so watching never leaves the room (the page link stays at the card's foot)
                    <Link
                        href={item.href}
                        data-primary
                        className={pillDark}
                        onClick={(event) => {
                            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0 || !item.watchId) return;
                            if (!useRoomStore.getState().playVideo(item.watchId)) return;
                            event.preventDefault();
                            announce(`Playing ${item.title} on the TV`);
                        }}
                    >
                        <Tv className="h-3.5 w-3.5" />
                        Watch the tape
                    </Link>
                )}
                {item.kind !== "tape" && (
                    <button
                        type="button"
                        onClick={() => setInspectPhase(caseOpen ? "held" : "open")}
                        aria-pressed={caseOpen}
                        className={pillGhost}
                    >
                        <Disc3 className="h-3.5 w-3.5" />
                        {caseOpen ? "Close it" : item.kind === "book" ? "Open the box" : "Open the case"}
                    </button>
                )}
                {albumOn && (
                    <button type="button" onClick={() => goTo("stereo")} className={pillGhost}>
                        On the stereo
                        <ArrowUpRight className="h-3.5 w-3.5" />
                    </button>
                )}
            </div>

            {item.stream && (
                <div className="mt-3">
                    <p className="font-mono text-[9px] font-bold uppercase tracking-[0.22em] text-[#61675E]">Stream it</p>
                    <ul className="mt-1.5 flex flex-wrap gap-1.5">
                        {item.stream.map((link) => (
                            <li key={link.url}>
                                <a
                                    href={link.url}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#141714]/15 bg-[#EFECE4] px-2.5 py-1.5 font-mono text-[9px] font-bold uppercase tracking-[0.16em] text-[#3E443B] transition-colors hover:border-[#365332] hover:text-[#141714]"
                                >
                                    {link.service}
                                    <ExternalLink className="h-3 w-3" />
                                </a>
                            </li>
                        ))}
                    </ul>
                </div>
            )}

            {lines.length > 0 && (
                <div className="mt-4 border-t border-dashed border-[#141714]/25 pt-3">
                    <div className="flex items-baseline justify-between px-1">
                        <h3 className="font-mono text-[9px] font-bold uppercase tracking-[0.22em] text-[#61675E]">{unit}</h3>
                        <span className="font-mono text-[9px] font-bold uppercase tracking-[0.18em] text-[#61675E]">{lines.length}</span>
                    </div>
                    <ol className={`mt-1.5 overflow-y-auto overscroll-contain pr-1 [scrollbar-width:thin] ${compact ? "" : "max-h-[28vh]"}`}>
                        {lines.map((line, index) => {
                            const song = songForLine[index];
                            const current = song !== undefined && song.id === trackId;
                            const number = (
                                <span className="w-6 shrink-0 font-mono text-[10px] font-bold text-[#61675E]">{String(line.n).padStart(2, "0")}</span>
                            );
                            const text = (
                                <span
                                    className={`min-w-0 flex-1 truncate leading-snug ${compact ? "text-[14px]" : "text-[13px]"} ${current ? "font-bold text-[#141714]" : "text-[#2a2e29]"}`}
                                >
                                    {line.text}
                                </span>
                            );
                            return (
                                <li key={`${line.n}-${line.title}`}>
                                    {song ? (
                                        <button
                                            type="button"
                                            onClick={() => playSong(song, line.title)}
                                            aria-label={`${current && isPlaying ? "Pause" : "Play"} ${line.text}`}
                                            aria-current={current ? "true" : undefined}
                                            className={`group flex w-full items-center gap-2 rounded-lg px-1.5 py-1.5 text-left transition-colors hover:bg-[#141714]/[0.06] ${
                                                current ? "bg-[#9EC294]/25" : ""
                                            }`}
                                        >
                                            {number}
                                            {text}
                                            {current ? (
                                                <NowPlayingBars playing={isPlaying} />
                                            ) : (
                                                <Play className="h-3 w-3 shrink-0 fill-current text-[#141714] opacity-0 transition-opacity group-hover:opacity-70 group-focus-visible:opacity-70" />
                                            )}
                                        </button>
                                    ) : (
                                        <div className="flex items-center gap-2 px-1.5 py-1.5">
                                            {number}
                                            {text}
                                        </div>
                                    )}
                                </li>
                            );
                        })}
                    </ol>
                </div>
            )}

            <div className="mt-3 flex items-center justify-between border-t border-[#141714]/10 px-1 pt-3">
                <Link
                    href={item.href}
                    className="inline-flex items-center gap-1.5 font-mono text-[10px] font-bold uppercase tracking-[0.2em] text-[#141714] underline-offset-4 hover:text-[#365332] hover:underline"
                >
                    {pageLabel}
                    <ArrowUpRight className="h-3.5 w-3.5" />
                </Link>
                {position >= 0 && <span className="font-mono text-[9px] font-bold uppercase tracking-[0.2em] text-[#61675E]">{positionText}</span>}
            </div>
        </div>
    );
}

/**
 * The Off Hours product card for the item lifted out of the crate: bottom-left on desktop
 * (the case floats right of centre), inside a BottomSheet on portrait phones. Play goes
 * through store.playItem (the global player, by id); Buy opens the existing purchase
 * modals through store.openOverlay; every card links to the item's real page.
 */
export function ReleaseCard({ onClose }: ReleaseCardProps) {
    const item = useRoomStore(selectInspectItem);
    const from = useRoomStore((state) => state.inspectFrom);
    const portrait = useRoomStore((state) => state.portrait);
    const reducedMotion = useRoomStore((state) => state.reducedMotion);
    // A phone on its side keeps the short card: the room needs most of a 390 px tall screen
    const short = useHudLayout() === "phone-landscape";
    const close = onClose ?? (() => useRoomStore.getState().back());

    // The desktop card hands focus back to whatever opened it (a RoomMap item) as it closes,
    // rather than letting it drop to <body> when the card unmounts. The sheet does its own
    const open = item !== undefined && !portrait;
    useEffect(() => {
        if (!open) return;
        const active = document.activeElement;
        const opener = active instanceof HTMLElement && active !== document.body ? active : null;
        return () => {
            const now = document.activeElement;
            const focusInCard = !now || now === document.body || now.closest("[data-room-card]") !== null;
            if (opener?.isConnected && focusInCard) opener.focus({ preventScroll: true });
        };
    }, [open]);

    if (portrait) {
        return (
            <BottomSheet
                open={item !== undefined}
                onClose={close}
                title={item ? `${item.title} by ${item.artist}` : "Release"}
                closeLabel={putBackLabel(from)}
                contentKey={item?.slug}
            >
                {item && <ReleaseDetails key={item.slug} item={item} compact onClose={null} />}
            </BottomSheet>
        );
    }

    return (
        <AnimatePresence>
            {item && (
                <motion.aside
                    key={item.slug}
                    aria-label={`${item.title} by ${item.artist}`}
                    initial={reducedMotion ? { opacity: 0 } : { opacity: 0, y: 26, scale: 0.98 }}
                    animate={reducedMotion ? { opacity: 1 } : { opacity: 1, y: 0, scale: 1 }}
                    exit={reducedMotion ? { opacity: 0 } : { opacity: 0, y: 14, scale: 0.98 }}
                    transition={{ duration: reducedMotion ? 0.15 : 0.42, ease: EASE, delay: reducedMotion ? 0 : 0.12 }}
                    className={`${CARD_POSITION} left-4 w-[min(392px,calc(100%-2rem))] rounded-[20px] border-2 border-[#141714] bg-[#FAF9F6] text-[#141714] shadow-[0_28px_70px_rgba(0,0,0,0.6)] sm:left-6`}
                >
                    <div aria-hidden className="tiger-camo-strip h-2 w-full" />
                    <ReleaseDetails item={item} compact={short} onClose={close} />
                </motion.aside>
            )}
        </AnimatePresence>
    );
}
