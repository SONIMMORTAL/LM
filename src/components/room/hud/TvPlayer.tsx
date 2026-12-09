"use client";

import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from "react";
import Link from "next/link";
import { ArrowUpRight, Maximize2, Minimize2, Square } from "lucide-react";
import { VIDEO_CATEGORY_LABELS } from "@/lib/room/videos";
import { getCrtScreenRect, subscribeCrtScreenRect, type CrtScreenRect } from "../scene/CrtScreenRect";
import { selectTvPlayerOpen, selectVideo, useRoomStore } from "../store";
import { useHudBottom } from "./layout";

/** The privacy-enhanced embed, playing straight away (the visitor pressed Play), inline on iOS */
function embedUrl(id: string): string {
    return `https://www.youtube-nocookie.com/embed/${encodeURIComponent(id)}?autoplay=1&playsinline=1&rel=0&modestbranding=1`;
}

function noRect(): CrtScreenRect | null {
    return null;
}

/** The theatre view: as big as fits under the HUD and above the controls, 16:9 */
function bigScreenBox(viewWidth: number, viewHeight: number): { left: number; top: number; width: number; height: number } {
    const reserveTop = 84;
    const reserveBottom = 190;
    const width = Math.max(240, Math.min(viewWidth - 96, ((viewHeight - reserveTop - reserveBottom) * 16) / 9));
    const height = (width * 9) / 16;
    return { left: (viewWidth - width) / 2, top: reserveTop + Math.max(0, (viewHeight - reserveTop - reserveBottom - height) / 2), width, height };
}

/** Fine scanlines, the tube's vignette and a glint on the glass: drawn over the picture, never in the way of a click */
const CRT_OVERLAY: CSSProperties = {
    backgroundImage: [
        "linear-gradient(158deg, rgba(255,255,255,0.07) 0%, rgba(255,255,255,0) 34%)",
        "radial-gradient(ellipse at center, rgba(0,0,0,0) 58%, rgba(0,0,0,0.42) 100%)",
        "repeating-linear-gradient(to bottom, rgba(0,0,0,0.16) 0px, rgba(0,0,0,0.16) 1px, rgba(0,0,0,0) 1px, rgba(0,0,0,0) 3px)",
    ].join(", "),
    boxShadow: "inset 0 0 36px rgba(0,0,0,0.55)",
};

const THEATRE_OVERLAY: CSSProperties = {
    backgroundImage: "radial-gradient(ellipse at center, rgba(0,0,0,0) 70%, rgba(0,0,0,0.25) 100%)",
};

const controlButton =
    "inline-flex h-9 items-center gap-1.5 rounded-full border border-white/25 bg-black/60 px-3 font-mono text-[9px] font-bold uppercase tracking-[0.2em] text-white transition-colors hover:border-white hover:bg-white hover:text-[#141714] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#9EC294]";
const controlLink =
    "inline-flex items-center gap-1 font-mono text-[9px] font-bold uppercase tracking-[0.2em] text-white/80 underline-offset-4 hover:text-white hover:underline";

/**
 * The video playing ON the TV. store.playVideo has already claimed the audio for video,
 * paused the global player and logged the play (video-bridge.startVideoAudio), and
 * RoomExperience stops the TV when something else takes the audio; this only shows it.
 *
 *  - Desktop: once the camera has come to rest on the screen (CrtTv publishes the projected
 *    picture, scene/CrtScreenRect), a youtube-nocookie iframe goes up exactly over the glass,
 *    with the tube's rounded corners, faint scanlines and vignette over it (they let every
 *    click through to YouTube's controls) and a glow round it. While it covers the glass the
 *    canvas stops drawing (pauses.video); a window resize lets one frame through to measure
 *    again. "Big screen" slides it out to a large 16:9 theatre view with the room dimmed.
 *  - Phones: a 16:9 player in a TV bezel at the top; the list stays in the sheet below
 *    (VideoPanel), never a tiny picture on the 3D screen.
 *  - Labelled Stop and Big screen buttons and a real link to the video's page; Esc steps back
 *    (big screen → the TV → stopped), as the room's Back does.
 */
export function TvPlayer() {
    const open = useRoomStore(selectTvPlayerOpen);
    const video = useRoomStore(selectVideo);
    const bigScreen = useRoomStore((state) => state.tv.bigScreen);
    const portrait = useRoomStore((state) => state.portrait);
    const reducedMotion = useRoomStore((state) => state.reducedMotion);
    const rect = useSyncExternalStore(subscribeCrtScreenRect, getCrtScreenRect, noRect);
    // The phone player hangs just under the HUD's bar
    const hudBottom = useHudBottom();
    const sectionRef = useRef<HTMLElement>(null);

    const id = open && video ? video.youtubeId : null;

    // The iframe goes up once the camera is at rest on the screen, and stays up for this video
    const [armedFor, setArmedFor] = useState<string | null>(null);
    if (id && rect?.rest && armedFor !== id) setArmedFor(id);
    if (!id && armedFor !== null) setArmedFor(null);
    // Phones show their own player straight away
    const armed = id !== null && (portrait || armedFor === id);

    // The last place the glass was seen, so a canvas remount (a tier change) doesn't take the
    // iframe down and restart the video while the new canvas measures again
    const [lastRect, setLastRect] = useState<CrtScreenRect | null>(null);
    if (rect && rect !== lastRect) setLastRect(rect);
    const glass = rect ?? (armed ? lastRect : null);

    // The canvas stops drawing under the player while the camera is still
    const covering = armed && !!rect?.rest;
    useEffect(() => {
        useRoomStore.getState().setPaused("video", covering);
    }, [covering]);
    useEffect(() => () => useRoomStore.getState().setPaused("video", false), []);

    // A resize: let frames through so the scene measures the glass again
    useEffect(() => {
        if (!id) return;
        const onResize = () => useRoomStore.getState().setPaused("video", false);
        window.addEventListener("resize", onResize);
        return () => window.removeEventListener("resize", onResize);
    }, [id]);

    // Focus follows the picture: the panel whose Play started it is closing
    useEffect(() => {
        if (!id) return;
        const active = document.activeElement;
        if (active instanceof HTMLElement && active.closest("input, textarea, select, [role='dialog']")) return;
        sectionRef.current?.focus({ preventScroll: true });
    }, [id]);

    if (!id || !video) return null;

    const kicker = [VIDEO_CATEGORY_LABELS[video.category], video.credits, video.filmCredit].filter(Boolean).join(" · ");
    const iframe = (
        <iframe
            key={video.youtubeId}
            src={embedUrl(video.youtubeId)}
            title={`${video.title} (YouTube)`}
            className="absolute inset-0 h-full w-full border-0"
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen"
            referrerPolicy="strict-origin-when-cross-origin"
        />
    );

    // ── Phones: the TV is a DOM player at the top, the list in the sheet below ──
    if (portrait) {
        return (
            <section
                ref={sectionRef}
                tabIndex={-1}
                aria-label={`Now playing: ${video.title}`}
                style={{ top: hudBottom + 6 }}
                className="absolute inset-x-3 z-30 mx-auto max-w-xl outline-none"
            >
                <div className="rounded-[22px] border border-white/10 bg-gradient-to-b from-[#2b2c31] to-[#151619] p-2 pb-1.5 shadow-[0_22px_50px_rgba(0,0,0,0.65)]">
                    <div className="relative aspect-video w-full overflow-hidden rounded-[12px] bg-black shadow-[0_0_26px_rgba(120,160,255,0.18)]">
                        {iframe}
                        <div aria-hidden className="pointer-events-none absolute inset-0 rounded-[12px]" style={CRT_OVERLAY} />
                    </div>
                    <div className="flex items-center gap-2 px-1.5 pt-1.5">
                        <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-[#7dff8a] shadow-[0_0_6px_#7dff8a]" />
                        <span aria-hidden className="font-display text-[13px] italic tracking-[0.14em] text-[#c9ced4]">
                            LOAF VISION
                        </span>
                        <Link href={video.href} className={`${controlLink} ml-auto`}>
                            Videos page <ArrowUpRight className="h-3 w-3" />
                        </Link>
                        <button type="button" onClick={() => useRoomStore.getState().stopVideo()} className={`${controlButton} h-8`}>
                            <Square className="h-3 w-3 fill-current" /> Stop
                        </button>
                    </div>
                </div>
            </section>
        );
    }

    // ── Desktop: over the glass, or the theatre view ─────────────────────────
    const box = bigScreen && glass ? bigScreenBox(glass.viewWidth, glass.viewHeight) : glass;
    const radius = bigScreen ? 10 : (glass?.radius ?? 0);
    const transition = reducedMotion ? "none" : "left 0.45s cubic-bezier(0.32,0.72,0,1), top 0.45s cubic-bezier(0.32,0.72,0,1), width 0.45s cubic-bezier(0.32,0.72,0,1), height 0.45s cubic-bezier(0.32,0.72,0,1), border-radius 0.45s";

    return (
        <>
            {bigScreen && <div aria-hidden className="absolute inset-0 z-30 bg-black/80" onClick={() => useRoomStore.getState().setBigScreen(false)} />}
            {armed && box && (
                <div
                    className="absolute z-30 overflow-hidden bg-black"
                    style={{
                        left: box.left,
                        top: box.top,
                        width: box.width,
                        height: box.height,
                        borderRadius: radius,
                        transition,
                        boxShadow: bigScreen ? "0 30px 90px rgba(0,0,0,0.75)" : "0 0 32px 6px rgba(110,150,255,0.16), 0 0 3px 1px rgba(0,0,0,0.9)",
                    }}
                >
                    {iframe}
                    <div aria-hidden className="pointer-events-none absolute inset-0" style={{ ...(bigScreen ? THEATRE_OVERLAY : CRT_OVERLAY), borderRadius: radius }} />
                </div>
            )}
            <section
                ref={sectionRef}
                tabIndex={-1}
                aria-label={`Now playing: ${video.title}`}
                className="absolute bottom-28 right-4 z-40 flex max-w-[min(560px,calc(100%-2rem))] items-center gap-3 rounded-2xl border border-white/15 bg-black/70 py-2.5 pl-4 pr-2.5 text-white shadow-[0_18px_44px_rgba(0,0,0,0.55)] outline-none backdrop-blur-md focus-visible:outline-2 focus-visible:outline-[#9EC294] sm:right-6 xl:bottom-6 [@media(max-height:499px)]:bottom-24 [@media(max-height:499px)]:right-[calc(var(--room-rail-w,0px)+0.75rem)]"
            >
                <div className="min-w-0 flex-1">
                    <p className="truncate font-mono text-[8px] font-bold uppercase tracking-[0.24em] text-[#9EC294]">
                        {armed ? "On the TV" : "Tuning in…"} · {kicker}
                    </p>
                    <p className="truncate font-display text-lg uppercase leading-tight tracking-[0.04em]">{video.headline}</p>
                    <Link href={video.href} className={controlLink}>
                        On the videos page <ArrowUpRight className="h-3 w-3" />
                    </Link>
                </div>
                <button
                    type="button"
                    onClick={() => useRoomStore.getState().setBigScreen(!bigScreen)}
                    aria-pressed={bigScreen}
                    disabled={!armed}
                    className={`${controlButton} disabled:opacity-40`}
                >
                    {bigScreen ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
                    {bigScreen ? "Back to the TV" : "Big screen"}
                </button>
                <button type="button" onClick={() => useRoomStore.getState().stopVideo()} className={controlButton}>
                    <Square className="h-3 w-3 fill-current" /> Stop
                </button>
            </section>
        </>
    );
}
