"use client";

import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { BookOpen, ChevronLeft, ChevronRight, Users, X } from "lucide-react";
import { MAGAZINE_CREW, articleAtSpread, articlePage, articleSpread, type MagazineIssue } from "@/lib/room/magazine";
import { selectMagazineOpen, useRoomStore } from "../store";
import { MagazineArticle, type IssueNavigation } from "./MagazineArticle";
import { ZonePanel, panelButton, panelChip, panelKicker, panelTitle } from "./ZonePanel";

export interface MagazineReaderProps {
    /** Put the magazine down (default: store.back: closes the reader first, then the magazine) */
    onClose?: () => void;
}

/**
 * Loaf Magazine's DOM side. Mounted by RoomExperience; shows itself while selectMagazineOpen.
 *  - While it lies open at the table: the open spread's article, previous/next page
 *    (turnMagPage; the scene turns the page), the page count, Read (setMagReader(true); Enter
 *    and a click inside a page do the same) and The crew, which turns to The Crew's spread
 *    (the crew lives in the magazine: nothing here sends anyone off to another page).
 *  - The reader (store.mag.readerOpen): the same issue (store.magazine) set as magazine pages
 *    of real, selectable text, an article at a time with a contents strip, opened at the open
 *    spread's article. ←/→ (or Page Up/Down) turn articles and the 3D magazine follows; the
 *    contents on the cover, The Crew's "Read the feature" buttons and a crewmate among the
 *    collaborators turn to that article; Tab stays inside; Esc closes it and hands focus back.
 *    If the magazine is turned to another article while the reader is up (openMagazine({
 *    article, reader: true }) from elsewhere), the reader follows. Every link is real
 *    (/artists/<slug>, /music/<slug>, /videos?v=, /bio, the press). Nothing in it is hidden
 *    text: it's the words the pages show and the home page's Loaf Magazine section prints.
 * Opening it at someone: openMagazine({ article: "shadow" | "oso" | "crew", reader: true }), or
 * the deep link ?view=mag&who=shadow|oso|crew (magazine articleSpread / resolveWho take the
 * short names).
 */

export function MagazineReader({ onClose }: MagazineReaderProps) {
    const open = useRoomStore(selectMagazineOpen);
    const issue = useRoomStore((state) => state.magazine);
    const spread = useRoomStore((state) => state.mag.spread);
    const readerOpen = useRoomStore((state) => state.mag.readerOpen);
    const portrait = useRoomStore((state) => state.portrait);
    const close = onClose ?? (() => useRoomStore.getState().back());
    const current = articleAtSpread(issue, spread);
    const last = issue.spreads.length - 1;
    const crewSpread = articleSpread(issue, MAGAZINE_CREW);

    return (
        <>
            <ZonePanel open={open && !readerOpen} title={issue.title} onClose={close} width="min(350px, calc(100% - 2rem))" contentKey="magazine">
                <p className={panelKicker}>
                    {issue.title} · {spread === 0 ? "Cover" : `Page ${spread * 2}–${spread * 2 + 1}`}
                </p>
                <h2 className={`${panelTitle} mt-1 pr-8 text-[1.55rem]`} aria-live="polite">
                    {current.headline}
                </h2>
                {/* Phones get the short card: the bottom sheet must leave the magazine in view */}
                {current.dek && !portrait && <p className="mt-1.5 line-clamp-3 text-[12.5px] leading-5 text-[#3E443B]">{current.dek}</p>}
                <div className={`${portrait ? "mt-2" : "mt-3"} flex items-center gap-2`}>
                    <button type="button" aria-label="Previous page" disabled={spread === 0} onClick={() => useRoomStore.getState().turnMagPage(-1)} className={panelChip}>
                        <ChevronLeft className="h-4 w-4" />
                    </button>
                    <button type="button" aria-label="Next page" disabled={spread === last} onClick={() => useRoomStore.getState().turnMagPage(1)} className={panelChip}>
                        <ChevronRight className="h-4 w-4" />
                    </button>
                    {crewSpread > 0 && (
                        <button
                            type="button"
                            aria-pressed={current.slug === MAGAZINE_CREW}
                            onClick={() => useRoomStore.getState().setMagSpread(crewSpread)}
                            className={`${panelChip} gap-1.5 whitespace-nowrap`}
                        >
                            <Users className="h-3.5 w-3.5" /> The crew
                        </button>
                    )}
                    <button type="button" data-primary data-magazine-read className={`${panelButton} ml-auto`} onClick={() => useRoomStore.getState().setMagReader(true)}>
                        <BookOpen className="h-3.5 w-3.5" /> Read
                    </button>
                </div>
                {!portrait && <p className="mt-3 font-mono text-[9px] uppercase tracking-[0.16em] text-[#61675E]">Turn: drag a corner or ← →</p>}
            </ZonePanel>
            {open && readerOpen && <Reader issue={issue} start={current.slug} />}
        </>
    );
}

const FOCUSABLE = 'a[href], button:not([disabled]), select, input, textarea, [tabindex]:not([tabindex="-1"])';

function Reader({ issue, start }: { issue: MagazineIssue; start: string }) {
    const articles = issue.articles;
    const [index, setIndex] = useState(() => Math.max(0, articles.findIndex((entry) => entry.slug === start)));
    // The magazine turned to another article from outside (openMagazine({ article, reader })): follow it.
    // Adjusted during render, React's pattern for state that follows a prop
    const [followed, setFollowed] = useState(start);
    if (start !== followed) {
        setFollowed(start);
        const target = articles.findIndex((entry) => entry.slug === start);
        if (target >= 0 && target !== index) setIndex(target);
    }
    const dialogRef = useRef<HTMLDivElement>(null);
    const scrollRef = useRef<HTMLDivElement>(null);
    const headingRef = useRef<HTMLDivElement>(null);
    const article = articles[Math.min(index, articles.length - 1)];

    // Focus in, and back to whatever opened it on the way out. The Read button that opened it
    // lives in the magazine's card, which closed while the reader was up and opens again as a
    // new element: then focus goes to that card's Read
    useEffect(() => {
        const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        headingRef.current?.focus({ preventScroll: true });
        return () => {
            if (previous?.isConnected && previous !== document.body) {
                previous.focus({ preventScroll: true });
                return;
            }
            requestAnimationFrame(() => {
                const active = document.activeElement;
                if (active && active !== document.body) return;
                document.querySelector<HTMLElement>("[data-room-card] [data-magazine-read]")?.focus({ preventScroll: true });
            });
        };
    }, []);

    // The contents strip keeps the open article in view
    useEffect(() => {
        // By hand: scrollIntoView could move the page under the room as well
        const nav = dialogRef.current?.querySelector<HTMLElement>("nav");
        const current = nav?.querySelector<HTMLElement>('[aria-current="page"]');
        if (!nav || !current) return;
        const left = current.offsetLeft - nav.offsetLeft;
        if (left < nav.scrollLeft) nav.scrollLeft = left - 8;
        else if (left + current.offsetWidth > nav.scrollLeft + nav.clientWidth) nav.scrollLeft = left + current.offsetWidth - nav.clientWidth + 8;
    }, [index]);

    // A new article starts at its top, with focus on it (whichever way it was turned to)
    const shown = articles[Math.min(index, articles.length - 1)]?.slug;
    const firstRender = useRef(true);
    useEffect(() => {
        if (firstRender.current) {
            firstRender.current = false;
            return;
        }
        scrollRef.current?.scrollTo({ top: 0 });
        headingRef.current?.focus({ preventScroll: true });
    }, [shown]);

    const go = (next: number) => {
        const target = Math.max(0, Math.min(articles.length - 1, next));
        if (target === index) return;
        setIndex(target);
        setFollowed(articles[target].slug);
        // The magazine on the table turns to the same article
        const spread = articleSpread(issue, articles[target].slug);
        if (spread >= 0) useRoomStore.getState().setMagSpread(spread);
    };

    const issueNav: IssueNavigation = {
        openArticle: (slug) => {
            const target = articles.findIndex((entry) => entry.slug === slug);
            if (target >= 0) go(target);
        },
        pageOf: (slug) => articlePage(issue, slug),
    };

    const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
        const target = event.target as HTMLElement;
        const typing = target.closest("input, textarea, select, [contenteditable='true']");
        if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            useRoomStore.getState().setMagReader(false);
            return;
        }
        if (!typing && !event.metaKey && !event.ctrlKey && !event.altKey) {
            if (event.key === "ArrowRight" || event.key === "PageDown") {
                event.preventDefault();
                event.stopPropagation();
                go(index + 1);
                return;
            }
            if (event.key === "ArrowLeft" || event.key === "PageUp") {
                event.preventDefault();
                event.stopPropagation();
                go(index - 1);
                return;
            }
        }
        if (event.key === "Tab") {
            const focusable = Array.from(dialogRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? []).filter((el) => el.offsetParent !== null);
            if (focusable.length === 0) return;
            const first = focusable[0];
            const lastItem = focusable[focusable.length - 1];
            if (event.shiftKey && (document.activeElement === first || document.activeElement === headingRef.current)) {
                event.preventDefault();
                lastItem.focus();
            } else if (!event.shiftKey && document.activeElement === lastItem) {
                event.preventDefault();
                first.focus();
            }
        }
    };

    const previous = articles[index - 1];
    const next = articles[index + 1];

    return (
        <div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-label={`${issue.title}: ${article.headline}`}
            onKeyDown={onKeyDown}
            className="absolute inset-0 z-40 flex items-stretch justify-center bg-[#0b0c0b]/70 p-0 pb-24 backdrop-blur-sm sm:p-6 sm:pb-24"
        >
            <div className="relative flex w-full max-w-5xl flex-col overflow-hidden border-[#141714] bg-[#FAF9F6] text-[#141714] shadow-[0_30px_80px_rgba(0,0,0,0.65)] sm:rounded-[18px] sm:border-2">
                {/* Masthead and contents */}
                <div className="flex items-center gap-3 border-b-2 border-[#141714] px-4 py-2.5 sm:px-6">
                    <span className="font-display text-[1.9rem] leading-none tracking-wide">{issue.masthead}</span>
                    <span className="hidden font-mono text-[9px] font-bold uppercase tracking-[0.24em] text-[#365332] sm:inline">{issue.title}</span>
                    <nav aria-label="Contents" className="min-w-0 flex-1 overflow-x-auto [scrollbar-width:thin]">
                        <ol className="flex w-max gap-1.5 whitespace-nowrap">
                            {articles.map((entry, i) => (
                                <li key={entry.slug}>
                                    <button
                                        type="button"
                                        aria-current={i === index ? "page" : undefined}
                                        onClick={() => go(i)}
                                        className="rounded-full border border-[#141714]/15 px-2.5 py-1 font-mono text-[9px] font-bold uppercase tracking-[0.14em] hover:border-[#141714] aria-[current=page]:bg-[#141714] aria-[current=page]:text-white"
                                    >
                                        {entry.kind === "cover" ? "Cover" : entry.headline}
                                    </button>
                                </li>
                            ))}
                        </ol>
                    </nav>
                    <button
                        type="button"
                        onClick={() => useRoomStore.getState().setMagReader(false)}
                        aria-label="Close the magazine reader"
                        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[#141714]/20 bg-white hover:bg-[#141714] hover:text-white"
                    >
                        <X className="h-4 w-4" />
                    </button>
                </div>
                {/* The page */}
                <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-7 sm:px-10 sm:py-10">
                    <div ref={headingRef} tabIndex={-1} className="outline-none">
                        <MagazineArticle key={article.slug} article={article} headingId={`mag-reader-${article.slug}`} nav={issueNav} />
                    </div>
                </div>
                {/* Paging */}
                <div className="flex items-center gap-2 border-t-2 border-[#141714] px-4 py-2.5 sm:px-6">
                    <button
                        type="button"
                        disabled={!previous}
                        onClick={() => go(index - 1)}
                        className="inline-flex min-h-9 min-w-0 items-center gap-1.5 rounded-full border border-[#141714]/20 px-3 font-mono text-[10px] font-bold uppercase tracking-[0.14em] hover:border-[#141714] disabled:opacity-30"
                    >
                        <ChevronLeft className="h-4 w-4 shrink-0" />
                        <span className="truncate">{previous ? (previous.kind === "cover" ? "Cover" : previous.headline) : "Start"}</span>
                    </button>
                    <span className="mx-auto font-mono text-[10px] uppercase tracking-[0.2em] text-[#5e655b]" aria-live="polite">
                        {index + 1} / {articles.length}
                    </span>
                    <button
                        type="button"
                        disabled={!next}
                        onClick={() => go(index + 1)}
                        className="inline-flex min-h-9 min-w-0 items-center gap-1.5 rounded-full bg-[#141714] px-3 font-mono text-[10px] font-bold uppercase tracking-[0.14em] text-white hover:bg-[#365332] disabled:opacity-30"
                    >
                        <span className="truncate">{next ? next.headline : "End"}</span>
                        <ChevronRight className="h-4 w-4 shrink-0" />
                    </button>
                </div>
            </div>
        </div>
    );
}
