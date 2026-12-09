"use client";
"use no memo";

import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { create } from "zustand";
import { useRoomStore } from "../store";
import { POSTER_ART } from "../textures/poster-layout";
import { POSTER_RIGHTS_LABEL } from "./posterCopy";

/**
 * Click a piece on the poster walls to see it large, with its title and credit.
 *
 * The walls (scene/Shell) call openPosterLightbox(art) with an index into POSTER_ART; the
 * arrows step through every piece on the walls. The box is a modal dialog: focus moves into it
 * and stays there (a click on the picture or the caption focuses the dialog itself), Esc or the
 * backdrop closes it, and focus goes back where it was. While it's open the room is covered as
 * it is by a purchase modal (store.overlay "posters"): the room's keys and swipes stand down,
 * phone sheets step aside and the canvas stops drawing. The player's own keys (Space, M,
 * Shift+arrows) don't reach past it either.
 *
 * On a short screen (a phone held sideways) the caption sits beside the picture, not under it.
 *
 * RoomExperience mounts it beside the HUD's other cards; the Room map's "On the walls" entry
 * opens it from the keyboard.
 */

interface LightboxState {
    /** Index into POSTER_ART, or null when closed */
    index: number | null;
    open: (index: number) => void;
    close: () => void;
    step: (delta: number) => void;
}

export const usePosterLightbox = create<LightboxState>((set, get) => ({
    index: null,
    open: (index) => {
        if (index < 0 || index >= POSTER_ART.length) return;
        set({ index });
        const room = useRoomStore.getState();
        if (room.overlay === null) room.openOverlay({ kind: "posters" });
    },
    close: () => {
        set({ index: null });
        const room = useRoomStore.getState();
        if (room.overlay?.kind === "posters") room.closeOverlay();
    },
    step: (delta) => {
        const { index } = get();
        if (index === null) return;
        set({ index: (index + delta + POSTER_ART.length) % POSTER_ART.length });
    },
}));

export function openPosterLightbox(index: number): void {
    usePosterLightbox.getState().open(index);
}

const FINISH_LABEL: Record<(typeof POSTER_ART)[number]["finish"], string> = {
    "wheat-paste": "Wheat-pasted",
    taped: "Taped up",
    framed: "Framed",
    sticker: "Sticker",
    stencil: "Sprayed on the wall",
};

const FOCUSABLE = 'button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';

/**
 * Clear of the notch, the home bar and (held sideways) the side insets, wider at the sides on
 * bigger screens. Class names are written out whole so Tailwind finds them.
 */
const PAD = [
    "pl-[max(0.75rem,env(safe-area-inset-left))] pr-[max(0.75rem,env(safe-area-inset-right))]",
    "pt-[max(0.75rem,env(safe-area-inset-top))] pb-[max(0.75rem,env(safe-area-inset-bottom))]",
    "sm:pl-[max(2rem,env(safe-area-inset-left))] sm:pr-[max(2rem,env(safe-area-inset-right))]",
].join(" ");

/** Short screens (max-height 499px: a phone held sideways) put the caption beside the picture */
const FIGURE =
    "relative flex max-h-full w-full max-w-[min(92vw,880px)] flex-col items-center motion-safe:animate-in motion-safe:fade-in motion-safe:zoom-in-95 [@media(max-height:499px)]:h-full [@media(max-height:499px)]:max-w-[1100px] [@media(max-height:499px)]:flex-row [@media(max-height:499px)]:gap-4";
const PICTURE_AREA =
    "relative flex min-h-[40dvh] w-full flex-1 items-center justify-center [@media(max-height:499px)]:h-full [@media(max-height:499px)]:min-h-0 [@media(max-height:499px)]:min-w-0";
/** Tall screens leave room under the picture for the caption (about 13rem with its margin) */
const PICTURE =
    "max-h-[min(68dvh,760px,calc(100dvh-16rem))] w-auto max-w-full rounded-[3px] object-contain shadow-[0_24px_60px_rgba(0,0,0,0.6)] transition-opacity duration-300 [@media(max-height:499px)]:max-h-full";
const CAPTION =
    "mt-4 w-full max-w-[640px] rounded-2xl border border-[#141714]/10 bg-[#F5F2EA] px-4 py-3.5 text-[#141714] shadow-xl sm:px-5 [@media(max-height:499px)]:mt-0 [@media(max-height:499px)]:max-h-full [@media(max-height:499px)]:w-[min(300px,40vw)] [@media(max-height:499px)]:shrink-0 [@media(max-height:499px)]:overflow-y-auto [@media(max-height:499px)]:py-3";

export function PosterLightbox() {
    const index = usePosterLightbox((state) => state.index);
    const dialogRef = useRef<HTMLDivElement>(null);
    const closeRef = useRef<HTMLButtonElement>(null);
    const returnFocus = useRef<HTMLElement | null>(null);
    const [loaded, setLoaded] = useState<string | null>(null);

    const open = index !== null;
    useEffect(() => {
        if (!open) return;
        returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        closeRef.current?.focus({ preventScroll: true });
        // The keys, on a window capture listener: it runs before the room's (keyboard.ts, which
        // stands down while the box is up anyway) and before the player's document shortcuts,
        // which a React handler can't stop here (React listens on the document too).
        const onKey = (event: KeyboardEvent) => {
            const { close, step } = usePosterLightbox.getState();
            const dialog = dialogRef.current;
            if (event.key === "Escape") {
                // From anywhere, should focus ever end up outside the box
                event.preventDefault();
                event.stopPropagation();
                close();
                return;
            }
            if (!dialog || !(event.target instanceof Node) || !dialog.contains(event.target)) return;
            if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
                event.preventDefault();
                event.stopPropagation();
                step(event.key === "ArrowLeft" ? -1 : 1);
            } else if (event.key === "Tab") {
                // Keep Tab inside the dialog (from the dialog itself too, after a click on the picture)
                const items = [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE)];
                if (!items.length) return;
                const first = items[0];
                const last = items[items.length - 1];
                const active = document.activeElement;
                if (event.shiftKey && (active === first || active === dialog)) {
                    event.preventDefault();
                    last.focus();
                } else if (!event.shiftKey && active === last) {
                    event.preventDefault();
                    first.focus();
                }
            } else {
                // Space, M and the rest stay here, so the player doesn't play, seek or mute behind
                // the box (Space still presses a focused button: its default action is left alone)
                event.stopPropagation();
            }
        };
        window.addEventListener("keydown", onKey, true);
        return () => {
            window.removeEventListener("keydown", onKey, true);
            const target = returnFocus.current;
            if (target?.isConnected) target.focus({ preventScroll: true });
        };
    }, [open]);

    if (index === null) return null;
    const art = POSTER_ART[index];
    if (!art) return null;
    const { close, step } = usePosterLightbox.getState();

    const titleId = "poster-lightbox-title";
    const creditId = "poster-lightbox-credit";
    const src = `/${art.full}`;
    const ready = loaded === src;

    return (
        <div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
            aria-describedby={creditId}
            data-room-keys="off"
            tabIndex={-1}
            className={`fixed inset-0 z-[60] flex items-center justify-center outline-none ${PAD}`}
        >
            {/* The backdrop closes it; it isn't a control of its own for the keyboard (Esc and the button are) */}
            <div aria-hidden className="absolute inset-0 bg-[#0b0c0b]/85 backdrop-blur-sm motion-safe:animate-in motion-safe:fade-in" onClick={close} />
            <figure className={FIGURE}>
                <div className={PICTURE_AREA}>
                    {!ready && (
                        <span className="absolute font-mono text-[10px] font-bold uppercase tracking-[0.25em] text-white/50" aria-hidden>
                            Peeling it off the wall…
                        </span>
                    )}
                    {/* eslint-disable-next-line @next/next/no-img-element -- pre-sized static art; next/image's optimizer isn't used by the room */}
                    <img
                        key={src}
                        src={src}
                        alt={`${art.title}. ${art.credit}`}
                        decoding="async"
                        onLoad={() => setLoaded(src)}
                        className={`${PICTURE} ${ready ? "opacity-100" : "opacity-0"}`}
                    />
                </div>
                <figcaption className={CAPTION}>
                    <div className="flex items-start gap-3">
                        <div className="min-w-0 flex-1">
                            <p className="font-mono text-[9px] font-bold uppercase tracking-[0.22em] text-[#365332]">
                                On the wall · {FINISH_LABEL[art.finish]} · {art.sizeCm[0]} × {art.sizeCm[1]} cm
                            </p>
                            <h2 id={titleId} className="mt-1 font-display text-[28px] uppercase leading-none tracking-[0.02em] sm:text-[32px] [@media(max-height:499px)]:text-[24px]">
                                {art.title}
                            </h2>
                            <p id={creditId} className="mt-1.5 text-[13px] leading-snug text-[#3E443B]">
                                {art.credit}
                            </p>
                            <p className="mt-2 font-mono text-[9px] font-bold uppercase tracking-[0.18em] text-[#61675E]">{POSTER_RIGHTS_LABEL[art.rights]}</p>
                        </div>
                        <button
                            ref={closeRef}
                            type="button"
                            onClick={close}
                            aria-label="Close"
                            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-[#141714]/15 bg-white text-[#141714] transition-colors hover:bg-[#141714] hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#365332]"
                        >
                            <X className="h-4 w-4" aria-hidden />
                        </button>
                    </div>
                    <div className="mt-3 flex items-center justify-between border-t border-[#141714]/10 pt-3">
                        <button
                            type="button"
                            onClick={() => step(-1)}
                            className="inline-flex h-10 items-center gap-1.5 rounded-full px-3 font-mono text-[10px] font-bold uppercase tracking-[0.2em] text-[#141714] transition-colors hover:bg-[#141714]/5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#365332]"
                        >
                            <ChevronLeft className="h-4 w-4" aria-hidden /> Prev
                        </button>
                        <span className="font-mono text-[10px] font-bold tracking-[0.18em] text-[#61675E]" aria-live="polite">
                            {index + 1} / {POSTER_ART.length}
                        </span>
                        <button
                            type="button"
                            onClick={() => step(1)}
                            className="inline-flex h-10 items-center gap-1.5 rounded-full px-3 font-mono text-[10px] font-bold uppercase tracking-[0.2em] text-[#141714] transition-colors hover:bg-[#141714]/5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#365332]"
                        >
                            Next <ChevronRight className="h-4 w-4" aria-hidden />
                        </button>
                    </div>
                </figcaption>
            </figure>
        </div>
    );
}
