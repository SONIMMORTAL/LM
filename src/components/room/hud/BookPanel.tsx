"use client";

import { useEffect } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { ArrowUpRight, ChevronLeft, ChevronRight, Maximize2 } from "lucide-react";
import { AnimatePresence } from "framer-motion";
import { GalleryLightbox } from "@/components/gallery/GalleryLightbox";
import { spreadForPrint, spreadPrints } from "@/lib/room/blackbook";
import { usePageFlipBridge } from "../scene/PageFlipBridge";
import { selectBookPanelOpen, useRoomStore } from "../store";
import { ZonePanel, panelButton, panelChip, panelKicker, panelLink, panelTitle } from "./ZonePanel";

export interface BookPanelProps {
    /** Close the book (default: store.back, which puts it down on the table) */
    onClose?: () => void;
}

/**
 * The black book's DOM side, while it lies open at the table: where you are (the cover, a
 * spread, the back), the open spread's captions and what's in each print, previous and next
 * page (store.turnBookPage; the scene curls the page), a jump list of every print, "View
 * large" (the gallery's own GalleryLightbox, its captions and arrows; clicking a print on the
 * page opens it too) and a real link to /gallery. The room keeps the URL on ?view=book&page=n.
 * Labelled buttons throughout; Esc closes the lightbox first, then the book.
 */
export function BookPanel({ onClose }: BookPanelProps) {
    const open = useRoomStore(selectBookPanelOpen);
    const book = useRoomStore((state) => state.blackbook);
    const spread = useRoomStore((state) => state.book.spread);
    const lightbox = usePageFlipBridge((state) => state.lightbox);
    const close = onClose ?? (() => useRoomStore.getState().back());
    const prints = spreadPrints(book, spread);
    const last = book.spreads - 1;
    const inner = last - 1;
    const where = spread === 0 ? "The cover" : spread === last ? "The back cover" : `Spread ${spread} of ${inner}`;

    // The lightbox goes with the book
    useEffect(() => {
        if (!open && usePageFlipBridge.getState().lightbox) usePageFlipBridge.getState().closeLightbox();
    }, [open]);

    const lightboxIndex = lightbox ? book.prints.findIndex((print) => print.id === lightbox) : -1;

    return (
        <>
            <ZonePanel open={open} title="The black book" onClose={close} width="min(360px, calc(100% - 2rem))">
                <p className={panelKicker}>Black book · {where}</p>
                <h2 className={`${panelTitle} mt-1 pr-8 text-[1.55rem]`} aria-live="polite">
                    {prints.length
                        ? prints.map((print) => print.caption).join(" / ")
                        : spread === 0
                          ? "Black book"
                          : spread === 1
                            ? "Loaf Records"
                            : spread === last
                              ? "Back cover"
                              : "Blank pages"}
                </h2>
                {prints.length > 0 && (
                    <ul className="mt-2 space-y-1.5 text-[12.5px] leading-5 text-[#3E443B]">
                        {prints.map((print) => (
                            <li key={print.id}>{print.alt}</li>
                        ))}
                    </ul>
                )}
                <div data-sheet-peek className="mt-3 flex flex-wrap items-center gap-2">
                    <button type="button" aria-label="Previous page" disabled={spread === 0} onClick={() => useRoomStore.getState().turnBookPage(-1)} className={panelChip}>
                        <ChevronLeft className="h-4 w-4" />
                    </button>
                    <button
                        type="button"
                        aria-label="Next page"
                        disabled={spread === last}
                        onClick={() => useRoomStore.getState().turnBookPage(1)}
                        className={panelChip}
                    >
                        <ChevronRight className="h-4 w-4" />
                    </button>
                    <button
                        type="button"
                        data-primary
                        disabled={prints.length === 0}
                        onClick={() => prints[0] && usePageFlipBridge.getState().openLightbox(prints[0].id)}
                        className={`${panelButton} ml-auto`}
                    >
                        <Maximize2 className="h-3.5 w-3.5" /> View large
                    </button>
                </div>
                <div className="mt-3 flex items-center gap-3">
                    <select
                        aria-label="Go to a print"
                        value={prints[0]?.id ?? ""}
                        onChange={(event) => {
                            const target = spreadForPrint(book, event.target.value);
                            if (target >= 0) useRoomStore.getState().setBookSpread(target);
                        }}
                        className="min-h-9 min-w-0 flex-1 rounded-full border border-[#141714]/20 bg-white px-3 font-mono text-[10px] font-bold uppercase tracking-[0.12em] text-[#141714]"
                    >
                        <option value="" disabled>
                            Go to a print…
                        </option>
                        {book.prints.map((print, i) => (
                            <option key={print.id} value={print.id}>
                                {String(i + 1).padStart(2, "0")} · {print.caption}
                            </option>
                        ))}
                    </select>
                    <Link href="/gallery" className={panelLink}>
                        The gallery <ArrowUpRight className="h-3.5 w-3.5" />
                    </Link>
                </div>
                <p className="mt-2 font-mono text-[9px] uppercase tracking-[0.16em] text-[#61675E]">Turn: drag a page corner or ← →</p>
            </ZonePanel>
            {typeof document !== "undefined" &&
                createPortal(
                    <AnimatePresence>
                        {lightboxIndex >= 0 && (
                            <GalleryLightbox
                                key="black-book-lightbox"
                                prints={book.prints}
                                index={lightboxIndex}
                                onClose={() => usePageFlipBridge.getState().closeLightbox()}
                                onNavigate={(index) => {
                                    const print = book.prints[index];
                                    if (!print) return;
                                    usePageFlipBridge.getState().openLightbox(print.id);
                                    // The book follows along underneath
                                    const target = spreadForPrint(book, print.id);
                                    if (target >= 0) useRoomStore.getState().setBookSpread(target);
                                }}
                            />
                        )}
                    </AnimatePresence>,
                    document.body
                )}
        </>
    );
}
