"use client";

import { useLayoutEffect, useRef } from "react";
import { CASHIER_LABEL } from "@/lib/room/cashier/line";
import { cashierHead, onCashierHead } from "../cashier/bubble-bridge";
import { useRoomStore } from "../store";
import { DOCK_RAIL_WIDTH, useHudBottom, useHudLayout, usePillClearance } from "./layout";

/** Kept this far inside the stage, under the HUD's bar and over the dock or the player pill */
const MARGIN = 12;
/** The tail's height under the balloon, and how close to a corner it may sit */
const TAIL = 13;
const TAIL_INSET = 22;
/** Over his head, the balloon may sink this far under his hair line before it moves beside his face */
const KEEP_SLACK = 24;
/** Kept this far off a card it must not hide under (data-cashier-avoid) */
const AVOID_GAP = 6;
/** Over the cards when no place clear of them is left (the "Out now" card is z-31) */
const OVER_CARDS_Z = "32";

type Spot = { side: "bottom" | "left" | "right" | "none"; x: number; y: number; tailAt: number };

const BUBBLE_CSS = `
@keyframes loafCashierPop { 0% { opacity: 0; transform: scale(0.55); } 70% { opacity: 1; transform: scale(1.04); } 100% { opacity: 1; transform: scale(1); } }
@keyframes loafCashierFade { from { opacity: 0; } to { opacity: 1; } }
.loaf-cashier-balloon { animation: loafCashierPop 140ms cubic-bezier(0.2, 0.9, 0.3, 1.2) both; }
@media (prefers-reduced-motion: reduce) { .loaf-cashier-balloon { animation: loafCashierFade 140ms ease-out both; } }
.loaf-cashier-bubble[data-pinned="true"] .loaf-cashier-tail { display: none; }
.loaf-cashier-bubble[data-pinned="false"] .loaf-cashier-name { display: none; }
.loaf-cashier-tail { position: absolute; display: block; width: 14px; height: 14px; margin: -7px 0 0 -7px; transform: rotate(45deg); background: #FAF9F6; border: 0 solid #141714; }
.loaf-cashier-bubble[data-side="bottom"] .loaf-cashier-tail { border-bottom-width: 2px; border-right-width: 2px; }
.loaf-cashier-bubble[data-side="left"] .loaf-cashier-tail { border-bottom-width: 2px; border-left-width: 2px; }
.loaf-cashier-bubble[data-side="right"] .loaf-cashier-tail { border-top-width: 2px; border-right-width: 2px; }
`;

/**
 * The cashier's speech bubble: a comic balloon over his head with a tail pointing at it, in the
 * DOM (so it can be kept on screen and read) rather than in the scene. scene/Cashier writes where
 * his head is (cashier/bubble-bridge) whenever a frame is drawn; this moves itself by a direct
 * style write, with no React render and no frames of its own. It keeps inside the stage, under
 * the HUD's bar and over the dock. Where there is no room over his head (a phone held sideways:
 * his hair is right under the bar) it sits beside his face instead, never on it: on the side away
 * from the stand when it fits there, and on a phone held sideways the balloon is a little narrower
 * so that it does (on the other side it covered the stand's "New releases" header for the whole
 * line). When his head is out of the picture (a portrait phone at the overview) it sits under the
 * bar, with his name on it.
 *
 * It only looks: the counter line reaches screen readers through the room's polite live region
 * (store.cashierSpeak announces it), so this is aria-hidden, and taps pass through it. His
 * mutters (the other lines he says now and then, store.cashier.line) show here and nowhere else:
 * they are never announced, so a screen reader hears the counter line and no chatter.
 * The scene's routine decides when it shows (store.cashier.bubble): about 4.5 s (4 for a mutter),
 * and gone at once when the visitor moves on, lifts a release, opens a dialog or the room goes to
 * sleep. A mutter is only said while his head is in the picture, so the form pinned under the bar
 * with his name stays the counter line's.
 *
 * Cards over the room that the balloon would hide under (the "Out now" card: on a phone held
 * sideways it covers the top left of the room, right over his room post) carry
 * data-cashier-avoid: the balloon takes the first place clear of them (over his head, beside his
 * face, lower down beside it), and only if there is none it is drawn over the card for its few
 * seconds (look QA, second build: a mutter was hidden under the card).
 */
export function CashierBubble() {
    const bubble = useRoomStore((state) => state.cashier.bubble);
    /** The counter line, or one of his mutters (every mutter is shorter than the line: the balloon is never larger than the one the first build fitted to every screen) */
    const line = useRoomStore((state) => state.cashier.line);
    const hudBottom = useHudBottom();
    const clearance = usePillClearance();
    const layout = useHudLayout();
    const box = useRef<HTMLDivElement>(null);
    const tail = useRef<HTMLSpanElement>(null);
    /** A phone held sideways: a narrower balloon in the smaller type, so it fits between his face and the dock's rail */
    const compact = layout === "phone-landscape";
    /** The side this showing of the bubble settled on */
    const kept = useRef<"bottom" | "left" | "right" | null>(null);

    useLayoutEffect(() => {
        const element = box.current;
        const stage = element?.offsetParent as HTMLElement | null;
        if (!bubble || !element || !stage) return;
        kept.current = null;
        const place = () => {
            const width = element.offsetWidth;
            const height = element.offsetHeight;
            const left = MARGIN;
            // Held sideways the dock is a rail down the right edge
            const right = stage.clientWidth - MARGIN - (layout === "phone-landscape" ? DOCK_RAIL_WIDTH : 0);
            const top = hudBottom + MARGIN;
            const bottom = stage.clientHeight - clearance - MARGIN;
            const clamp = (value: number, min: number, max: number) => Math.min(Math.max(min, max), Math.max(min, value));
            const head = cashierHead;
            const pinned: Spot = { side: "none", x: clamp((left + right - width) / 2, left, right - width), y: top, tailAt: 0 };
            // Where it went up is where it stays while he talks (his head moves a little with the
            // line): it only leaves the spot over his head once it is clearly out of room there
            const over = head.y - TAIL - height;
            const overHead = (): Spot => {
                const x = clamp(head.x - width / 2, left, right - width);
                return { side: "bottom", x, y: Math.max(top, over), tailAt: clamp(head.x - x, TAIL_INSET, width - TAIL_INSET) };
            };
            // Beside his face (a short screen: his hair is right under the bar), on the side with the room, so it never sits on it.
            // "left"/"right" is the edge the tail is on: the balloon sits on the other side of his face
            const face = head.y + head.size * 0.55;
            const gap = head.size * 0.75 + TAIL;
            const roomRight = right - (head.x + gap);
            const roomLeft = head.x - gap - left;
            const fits = (edge: "left" | "right") => (edge === "left" ? roomRight : roomLeft) >= width;
            const beside = (edge: "left" | "right", lowest = -Infinity): Spot => {
                const y = clamp(Math.max(face - height / 2, lowest), top, bottom - height);
                return { side: edge, x: edge === "left" ? head.x + gap : head.x - gap - width, y, tailAt: clamp(face - y, TAIL_INSET, height - TAIL_INSET) };
            };
            let spot: Spot = pinned;
            const fitsOver = over >= top - (kept.current === "bottom" ? KEEP_SLACK : 0);
            if (head.onScreen && fitsOver && kept.current !== "left" && kept.current !== "right") spot = overHead();
            else if (head.onScreen) {
                if (fits("left") || fits("right")) spot = beside((kept.current === "left" || kept.current === "right") && fits(kept.current) ? kept.current : fits("left") ? "left" : "right");
                // The side it was on has run out of room and there is room over his head after all
                else if (over >= top) spot = { ...overHead(), y: over };
            }
            // Clear of the cards over the room, if any place is
            const cards = Array.from(document.querySelectorAll<HTMLElement>("[data-cashier-avoid]"), (card) => {
                const box = card.getBoundingClientRect();
                const frame = stage.getBoundingClientRect();
                return { left: box.left - frame.left - AVOID_GAP, top: box.top - frame.top - AVOID_GAP, right: box.right - frame.left + AVOID_GAP, bottom: box.bottom - frame.top + AVOID_GAP };
            }).filter((card) => card.right > card.left && card.bottom > card.top);
            const hits = (at: Spot) => cards.some((card) => at.x < card.right && at.x + width > card.left && at.y < card.bottom && at.y + height > card.top);
            let overCards = false;
            if (head.onScreen && spot.side !== "none" && hits(spot)) {
                const options: Spot[] = [];
                if (over >= top - KEEP_SLACK) options.push(overHead());
                for (const edge of ["left", "right"] as const) {
                    if (!fits(edge)) continue;
                    options.push(beside(edge));
                    // …or lower down beside his face, under the card (its tail still level with his face or his chin)
                    for (const card of cards) {
                        const low = beside(edge, card.bottom);
                        if (low.y <= face + head.size * 0.3) options.push(low);
                    }
                }
                const clear = options.find((option) => !hits(option));
                if (clear) spot = clear;
                else overCards = true;
            }
            const { side, x, y, tailAt } = spot;
            element.style.zIndex = overCards ? OVER_CARDS_Z : "";
            if (head.onScreen) kept.current = side === "none" ? null : side;
            element.dataset.side = side;
            element.dataset.pinned = side === "none" ? "true" : "false";
            const mark = tail.current;
            if (mark) {
                mark.style.left = side === "bottom" ? `${tailAt}px` : side === "left" ? "0px" : "100%";
                mark.style.top = side === "bottom" ? "100%" : `${tailAt}px`;
            }
            element.style.transformOrigin = side === "bottom" ? `${tailAt}px ${height + TAIL}px` : side === "left" ? `${-TAIL}px ${tailAt}px` : side === "right" ? `${width + TAIL}px ${tailAt}px` : "50% 0";
            element.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`;
            element.style.visibility = "visible";
        };
        place();
        const stop = onCashierHead(place);
        window.addEventListener("resize", place);
        return () => {
            stop();
            window.removeEventListener("resize", place);
        };
    }, [bubble, line, hudBottom, clearance, layout]);

    if (!bubble) return null;

    return (
        <div
            ref={box}
            aria-hidden
            data-cashier-bubble
            data-pinned="false"
            data-side="bottom"
            className="loaf-cashier-bubble pointer-events-none absolute left-0 top-0 z-30 will-change-transform"
            style={{ visibility: "hidden", maxWidth: compact ? "min(12.25rem, 24vw)" : "min(15rem, 62vw)" }}
        >
            <style>{BUBBLE_CSS}</style>
            {/* Keyed by the line: the counter line taking over from a mutter pops in afresh (review: a hush and a say in one tick did not replay the pop) */}
            <div key={line} className="loaf-cashier-balloon relative" style={{ transformOrigin: "inherit" }}>
                <div className="rounded-[18px] border-2 border-[#141714] bg-[#FAF9F6] px-3.5 pb-2.5 pt-2 text-center shadow-[4px_4px_0_#141714]">
                    <span className="loaf-cashier-name mb-0.5 block font-mono text-[9px] font-bold uppercase tracking-[0.22em] text-[#365332]">{CASHIER_LABEL}</span>
                    <span className={`block font-display text-[17px] uppercase leading-[1.02] tracking-[0.02em] text-[#141714] ${compact ? "" : "sm:text-[20px]"}`}>{line}</span>
                </div>
                {/* The tail: a square on its corner, the balloon's border on the two sides that point at him */}
                <span ref={tail} className="loaf-cashier-tail" style={{ top: "100%", left: "50%" }} />
            </div>
        </div>
    );
}
