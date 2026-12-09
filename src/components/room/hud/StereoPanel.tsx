"use client";

import { useMemo } from "react";
import Image from "next/image";
import Link from "next/link";
import { AnimatePresence, motion } from "framer-motion";
import { ArrowUpRight, Pause, Play, SkipBack, SkipForward, X } from "lucide-react";
import { withoutUnfeatured } from "@/lib/credits";
import { tracksFor } from "@/lib/room/catalog";
import { stereoControls } from "../scene/Stereo";
import { optimizedUrl } from "../textures/optimized-url";
import { useRoomStore } from "../store";
import { BottomSheet } from "./BottomSheet";
import { CARD_POSITION, useHudLayout } from "./layout";

const EASE = [0.32, 0.72, 0, 1] as const;

const roundButton =
    "flex items-center justify-center rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#365332] disabled:opacity-35";

/** Previous, play/pause, next: the same controls as the stereo's own buttons */
function Transport({ dark, hasTrack, isPlaying }: { dark: boolean; hasTrack: boolean; isPlaying: boolean }) {
    const side = dark
        ? `${roundButton} h-10 w-10 shrink-0 border border-white/20 bg-white/10 text-white hover:border-white`
        : `${roundButton} h-10 w-10 border border-[#141714]/20 bg-white text-[#141714] hover:border-[#141714]`;
    const main = dark
        ? `${roundButton} h-11 w-11 shrink-0 bg-[#FAF9F6] text-[#141714] hover:bg-[#9EC294]`
        : `${roundButton} h-12 w-12 bg-[#141714] text-white hover:bg-[#365332]`;
    return (
        <div className={`flex items-center ${dark ? "gap-1" : "gap-2.5"}`} role="group" aria-label="Transport">
            <button type="button" onClick={() => stereoControls.skip(-1)} disabled={!hasTrack} aria-label="Previous track" className={side}>
                <SkipBack className="h-4 w-4 fill-current" />
            </button>
            <button type="button" onClick={() => stereoControls.togglePlay()} aria-label={isPlaying ? "Pause" : "Play"} className={main}>
                {isPlaying ? <Pause className="h-5 w-5 fill-current" /> : <Play className="ml-0.5 h-5 w-5 fill-current" />}
            </button>
            <button type="button" onClick={() => stereoControls.skip(1)} disabled={!hasTrack} aria-label="Next track" className={side}>
                <SkipForward className="h-4 w-4 fill-current" />
            </button>
        </div>
    );
}

/** Opens or closes the changer's tray */
function TrayButton({ open, className }: { open: boolean; className: string }) {
    return (
        <button
            type="button"
            onClick={() => stereoControls.toggleTray()}
            aria-pressed={open}
            className={`h-10 rounded-full border border-[#141714]/20 px-3.5 font-mono text-[9px] font-bold uppercase tracking-[0.18em] text-[#3E443B] transition-colors hover:border-[#141714] hover:text-[#141714] ${className}`}
        >
            {open ? "Close" : "Open"}
        </button>
    );
}

/** Now playing, the transport, the changer's three discs and everything in the crate that plays */
function StereoDetails({ compact, onClose }: { compact: boolean; onClose: (() => void) | null }) {
    const player = useRoomStore((state) => state.player);
    const discs = useRoomStore((state) => state.discs);
    const items = useRoomStore((state) => state.items);
    const tracks = useRoomStore((state) => state.tracks);
    const trayOpen = useRoomStore((state) => state.trayOpen);
    const playItem = useRoomStore((state) => state.playItem);

    const playable = useMemo(() => items.filter((item) => tracksFor(item, tracks).length > 0), [items, tracks]);
    const nowItem = items.find((item) => item.albumName !== null && item.albumName === player.album);
    const shown = player.title ? withoutUnfeatured({ title: player.title, artist: player.artist ?? "" }) : null;
    const hasTrack = player.trackId !== null;

    return (
        // The desktop card pads itself; the phone sheet already has its padding
        <div className={onClose ? (compact ? "p-4" : "p-4 sm:p-5") : ""}>
            <div className="flex items-start justify-between gap-3 pr-8">
                <div>
                    <p className="font-mono text-[9px] font-bold uppercase tracking-[0.24em] text-[#365332]">Loaf Hi-Fi · 3-disc changer</p>
                    <h2 className={`mt-1 font-display uppercase leading-[0.9] text-[#141714] ${compact ? "text-[1.4rem]" : "text-[2rem]"}`}>
                        {hasTrack ? (player.isPlaying ? "Now playing" : "Paused") : "Pick a disc"}
                    </h2>
                </div>
            </div>
            {onClose && (
                <button
                    type="button"
                    onClick={onClose}
                    aria-label="Back to the room"
                    className="absolute right-3 top-4 flex h-8 w-8 items-center justify-center rounded-full border border-[#141714]/15 bg-white text-[#141714] transition-colors hover:bg-[#141714] hover:text-white"
                >
                    <X className="h-4 w-4" />
                </button>
            )}

            {/* Phones: the transport sits in the now-playing strip, so the sheet's peek holds both */}
            <div
                data-sheet-peek
                className={`flex items-center rounded-[14px] bg-[#141714] text-white shadow-[inset_0_0_0_1px_rgba(255,255,255,0.06)] ${compact ? "mt-2 gap-2 p-2" : "mt-3 gap-3 p-2.5"}`}
            >
                <div className={`relative shrink-0 overflow-hidden rounded-md bg-[#26292a] ${compact ? "h-12 w-12" : "h-14 w-14"}`}>
                    {/* Pre-sized copies (optimizedUrl): next/image serves the originals as they are, up to 2.3 MB */}
                    {nowItem && <Image src={optimizedUrl(nowItem.cover, 256)} alt="" fill sizes="56px" className="object-cover" />}
                </div>
                <div className="min-w-0 flex-1" aria-live="off">
                    <p className={`truncate font-semibold text-[#7ef9ec] ${compact ? "text-[14px]" : "text-[13px]"}`}>{shown?.title ?? "Nothing in the tray"}</p>
                    <p className="truncate font-mono text-[9px] font-bold uppercase tracking-[0.16em] text-white/60">
                        {shown ? [shown.artist, nowItem?.title ?? player.album].filter(Boolean).join(" · ") : "Play an album from the crate"}
                    </p>
                </div>
                {compact && <Transport dark hasTrack={hasTrack} isPlaying={player.isPlaying} />}
            </div>

            {!compact && (
                <div className="mt-3 flex items-center justify-center gap-2.5">
                    <Transport dark={false} hasTrack={hasTrack} isPlaying={player.isPlaying} />
                    <TrayButton open={trayOpen} className="ml-1" />
                </div>
            )}

            <div className="mt-4">
                <div className="flex items-center justify-between gap-2">
                    <h3 className="font-mono text-[9px] font-bold uppercase tracking-[0.22em] text-[#61675E]">In the changer</h3>
                    {compact && <TrayButton open={trayOpen} className="" />}
                </div>
                <ul className="mt-1.5 grid grid-cols-3 gap-1.5">
                    {[0, 1, 2].map((slot) => {
                        const name = discs[slot];
                        const on = name !== undefined && name === player.album;
                        return (
                            <li key={slot}>
                                <button
                                    type="button"
                                    onClick={() => stereoControls.playDisc(slot)}
                                    disabled={!name}
                                    aria-label={name ? `Disc ${slot + 1}: ${name}` : `Disc ${slot + 1}: empty`}
                                    className={`flex h-full w-full flex-col items-start rounded-lg border px-2 py-1.5 text-left transition-colors disabled:cursor-default ${
                                        on ? "border-[#365332] bg-[#9EC294]/25" : "border-[#141714]/15 bg-white hover:border-[#141714]"
                                    }`}
                                >
                                    <span className="font-mono text-[8px] font-bold uppercase tracking-[0.2em] text-[#61675E]">Disc {slot + 1}</span>
                                    <span className={`line-clamp-2 text-[11px] font-semibold leading-tight ${name ? "text-[#141714]" : "text-[#61675E]/70"}`}>
                                        {name ?? "Empty"}
                                    </span>
                                </button>
                            </li>
                        );
                    })}
                </ul>
            </div>

            <div className="mt-4">
                <h3 className="font-mono text-[9px] font-bold uppercase tracking-[0.22em] text-[#61675E]">From the crate</h3>
                <ul className="mt-1.5 flex flex-wrap gap-1.5">
                    {playable.map((item) => (
                        <li key={item.slug}>
                            <button
                                type="button"
                                onClick={() => playItem(item.slug)}
                                className="inline-flex items-center gap-1.5 rounded-full border border-[#141714]/15 bg-[#EFECE4] py-1 pl-1 pr-3 text-[11px] font-semibold text-[#141714] transition-colors hover:border-[#141714] hover:bg-white"
                            >
                                <span className="relative h-6 w-6 overflow-hidden rounded-full">
                                    <Image src={optimizedUrl(item.cover, 256)} alt="" fill sizes="24px" className="object-cover" />
                                </span>
                                {item.title}
                            </button>
                        </li>
                    ))}
                </ul>
            </div>

            <Link
                href="/music"
                className="mt-4 inline-flex items-center gap-1.5 px-1 font-mono text-[10px] font-bold uppercase tracking-[0.2em] text-[#141714] underline-offset-4 hover:text-[#365332] hover:underline"
            >
                All the music
                <ArrowUpRight className="h-3.5 w-3.5" />
            </Link>
        </div>
    );
}

/**
 * The DOM side of the stereo while the camera is there (and nothing is lifted): what's
 * playing, the transport, the three discs in the changer and every playable crate item.
 * All of it drives the global player through the same controls as the 3D buttons.
 */
export function StereoPanel() {
    const open = useRoomStore((state) => state.station === "stereo" && state.inspectSlug === null && state.ready);
    const portrait = useRoomStore((state) => state.portrait);
    const reducedMotion = useRoomStore((state) => state.reducedMotion);
    // A phone on its side gets the short card too (the transport in the now-playing strip)
    const short = useHudLayout() === "phone-landscape";
    const close = () => useRoomStore.getState().back();

    if (portrait) {
        return (
            <BottomSheet open={open} onClose={close} title="The stereo" closeLabel="Back to the room">
                <StereoDetails compact onClose={null} />
            </BottomSheet>
        );
    }

    return (
        <AnimatePresence>
            {open && (
                <motion.aside
                    key="stereo"
                   
                    aria-label="The stereo"
                    initial={reducedMotion ? { opacity: 0 } : { opacity: 0, y: 26, scale: 0.98 }}
                    animate={reducedMotion ? { opacity: 1 } : { opacity: 1, y: 0, scale: 1 }}
                    exit={reducedMotion ? { opacity: 0 } : { opacity: 0, y: 14, scale: 0.98 }}
                    transition={{ duration: reducedMotion ? 0.15 : 0.42, ease: EASE, delay: reducedMotion ? 0 : 0.35 }}
                    className={`${CARD_POSITION} left-4 w-[min(360px,calc(100%-2rem))] rounded-[20px] border-2 border-[#141714] bg-[#FAF9F6] text-[#141714] shadow-[0_28px_70px_rgba(0,0,0,0.6)] sm:left-6`}
                >
                    <div aria-hidden className="tiger-camo-strip h-2 w-full" />
                    <StereoDetails compact={short} onClose={close} />
                </motion.aside>
            )}
        </AnimatePresence>
    );
}
