"use client";

import { useEffect, type ReactNode } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { X } from "lucide-react";
import { useRoomStore } from "../store";
import { BottomSheet } from "./BottomSheet";
import { CARD_POSITION } from "./layout";

const EASE = [0.32, 0.72, 0, 1] as const;

export interface ZonePanelProps {
    open: boolean;
    /** The panel's accessible name */
    title: string;
    /** Close (the × button, the sheet's Esc): usually store.back */
    onClose: () => void;
    children: ReactNode;
    /** Desktop width, CSS (default min(380px, 100% − 2rem)) */
    width?: string;
    /** Desktop side: bottom-left like the release card (default), or bottom-right */
    side?: "left" | "right";
    /** A key that, when it changes, re-runs the enter animation (the product or video shown); the phone sheet folds back to its peek */
    contentKey?: string | number;
    /** The close button's accessible name (default "Close") */
    closeLabel?: string;
}

/**
 * The frame the M2 panels share with the release card and the stereo panel: on desktop a
 * card in the bottom-left corner (above the global player pill; CARD_POSITION), on portrait
 * phones a BottomSheet that opens at a peek and drags up. The desktop card hands focus back to whatever opened it as it closes. Panels
 * may use it or draw their own; data-room-card marks it for the room map's focus hand-off.
 */
export function ZonePanel({ open, title, onClose, children, width, side = "left", contentKey, closeLabel = "Close" }: ZonePanelProps) {
    const portrait = useRoomStore((state) => state.portrait);
    const reducedMotion = useRoomStore((state) => state.reducedMotion);
    const desktopOpen = open && !portrait;

    useEffect(() => {
        if (!desktopOpen) return;
        const active = document.activeElement;
        const opener = active instanceof HTMLElement && active !== document.body ? active : null;
        return () => {
            const now = document.activeElement;
            const focusInCard = !now || now === document.body || now.closest("[data-room-card]") !== null;
            if (opener?.isConnected && focusInCard) opener.focus({ preventScroll: true });
        };
    }, [desktopOpen]);

    if (portrait) {
        return (
            <BottomSheet open={open} onClose={onClose} title={title} closeLabel={closeLabel} contentKey={contentKey}>
                <div data-room-card>{children}</div>
            </BottomSheet>
        );
    }

    return (
        <AnimatePresence>
            {open && (
                <motion.aside
                    key={contentKey ?? "panel"}
                    data-room-card
                    aria-label={title}
                    initial={reducedMotion ? { opacity: 0 } : { opacity: 0, y: 26, scale: 0.98 }}
                    animate={reducedMotion ? { opacity: 1 } : { opacity: 1, y: 0, scale: 1 }}
                    exit={reducedMotion ? { opacity: 0 } : { opacity: 0, y: 14, scale: 0.98 }}
                    transition={{ duration: reducedMotion ? 0.15 : 0.42, ease: EASE, delay: reducedMotion ? 0 : 0.12 }}
                    style={{ width: width ?? "min(380px, calc(100% - 2rem))" }}
                    className={`${CARD_POSITION} rounded-[20px] border-2 border-[#141714] bg-[#FAF9F6] text-[#141714] shadow-[0_28px_70px_rgba(0,0,0,0.6)] ${
                        side === "left" ? "left-4 sm:left-6" : "right-4 sm:right-6"
                    }`}
                >
                    <div aria-hidden className="tiger-camo-strip h-2 w-full" />
                    <button
                        type="button"
                        onClick={onClose}
                        aria-label={closeLabel}
                        className="absolute right-3 top-5 flex h-8 w-8 items-center justify-center rounded-full border border-[#141714]/15 bg-white text-[#141714] transition-colors hover:bg-[#141714] hover:text-white"
                    >
                        <X className="h-4 w-4" />
                    </button>
                    <div className="p-4 sm:p-5">{children}</div>
                </motion.aside>
            )}
        </AnimatePresence>
    );
}

export const panelKicker = "font-mono text-[9px] font-bold uppercase tracking-[0.24em] text-[#365332]";
export const panelTitle = "font-display uppercase leading-[0.9] text-[#141714]";
export const panelLink =
    "inline-flex items-center gap-1.5 font-mono text-[10px] font-bold uppercase tracking-[0.2em] text-[#141714] underline-offset-4 hover:text-[#365332] hover:underline";
export const panelButton =
    "inline-flex min-h-10 items-center justify-center gap-2 rounded-full bg-[#141714] px-4 font-mono text-[10px] font-bold uppercase tracking-[0.18em] text-white transition-colors hover:bg-[#365332] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#365332] disabled:opacity-40";
export const panelChip =
    "inline-flex min-h-9 items-center rounded-full border border-[#141714]/20 bg-white px-3 font-mono text-[10px] font-bold uppercase tracking-[0.14em] text-[#141714] transition-colors hover:border-[#141714] aria-pressed:bg-[#141714] aria-pressed:text-white disabled:opacity-35 disabled:line-through";
