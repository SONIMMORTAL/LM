"use client";

import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { X } from "lucide-react";
import { useRoomStore } from "../store";
import { useHudBottom, usePillClearance } from "./layout";

export interface BottomSheetProps {
    open: boolean;
    onClose: () => void;
    /** The dialog's accessible name */
    title: string;
    children: ReactNode;
    /** The close button's label (default "Close"), e.g. "Put it back in the crate" */
    closeLabel?: string;
    /** When this changes (another item, video or product), the sheet folds back to its peek */
    contentKey?: string | number;
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])';

/**
 * The peek: down to the bottom of the content's [data-sheet-peek] element (a panel marks the
 * end of its main controls with it), else this share of the stage's height; kept between
 * PEEK_MIN and PEEK_MAX_SHARE of the stage
 */
const PEEK_SHARE = 0.28;
const PEEK_MIN = 150;
const PEEK_MAX_SHARE = 0.42;
/** Room left under the peek marker's bottom edge */
const PEEK_TAIL = 14;
/** Gap kept under the HUD's bar when the sheet is all the way up */
const TOP_GAP = 8;
/** Pointer travel (px) past which a press on the handle is a drag, not a tap */
const DRAG_SLOP = 6;
/** Dragged down this far below its peek, the sheet closes */
const DISMISS_DRAG = 90;

const SPRING = "cubic-bezier(0.32, 0.72, 0, 1)";

/** The sheet's own strip above its content: the camo line (4 px), the handle row (18 px), the 2 px borders and the content's top padding */
const CHROME_HEIGHT = 4 + 18 + 4 + 2;

/** Where the handle takes the pointer: the sheet's top 44 px, left of the close button */
const HANDLE_ZONE = "absolute left-0 right-14 top-0 z-10 h-11 touch-none";

interface Drag {
    pointer: number;
    startY: number;
    startHeight: number;
    lastY: number;
    lastT: number;
    velocity: number;
    moved: boolean;
}

/**
 * The phone panel: a card floating over the bottom of the room, clear of the global player
 * pill (it stops PILL_CLEARANCE above the edge while the pill is there), that opens at a peek
 * (the title and the main buttons: down to the panel's [data-sheet-peek] mark, or about 28%
 * of the screen) so the subject above stays in view. Drag its handle up (or tap it, or press
 * Enter/Space on it: it's a real button with aria-expanded) to open it to just under the HUD's
 * bar; drag it down to fold it back, and further down to close it. Its content scrolls inside it at either height. Focus moves in and
 * is trapped while open, Esc closes, and focus goes back where it was. The room above it stays
 * visible and touchable. While a purchase modal or the cart is over it, the sheet steps aside:
 * inert and no longer modal, so the modal gets the focus, the keys and the screen reader.
 */
export function BottomSheet({ open, onClose, title, children, closeLabel = "Close", contentKey }: BottomSheetProps) {
    const sheetRef = useRef<HTMLDivElement>(null);
    const contentRef = useRef<HTMLDivElement>(null);
    const onCloseRef = useRef(onClose);
    const reducedMotion = useRoomStore((state) => state.reducedMotion);
    const covered = useRoomStore((state) => state.overlay !== null || state.cartOpen);
    const clearance = usePillClearance();
    const hudBottom = useHudBottom();

    const [stageHeight, setStageHeight] = useState(() => (typeof window === "undefined" ? 800 : window.innerHeight));
    const [contentHeight, setContentHeight] = useState<number | null>(null);
    /** The bottom of the content's [data-sheet-peek] element, px from the content's top */
    const [peekMark, setPeekMark] = useState<number | null>(null);
    const [expanded, setExpanded] = useState(false);
    const [dragHeight, setDragHeight] = useState<number | null>(null);
    const dragRef = useRef<Drag | null>(null);

    // Another item (video, product) in the same sheet starts at the peek again
    const [shownKey, setShownKey] = useState(contentKey);
    if (contentKey !== shownKey) {
        setShownKey(contentKey);
        setExpanded(false);
    }
    // And so does every opening
    const [wasOpen, setWasOpen] = useState(open);
    if (open !== wasOpen) {
        setWasOpen(open);
        if (open) setExpanded(false);
    }

    useEffect(() => {
        onCloseRef.current = onClose;
    }, [onClose]);

    // The stage's height (the sheet's containing block) and the content's natural height
    useLayoutEffect(() => {
        if (!open) return;
        const sheet = sheetRef.current;
        const stage = sheet?.offsetParent instanceof HTMLElement ? sheet.offsetParent : null;
        const content = contentRef.current;
        const measure = () => {
            setStageHeight(stage?.clientHeight || window.innerHeight);
            if (!content) return;
            setContentHeight(content.offsetHeight);
            const marks = content.querySelectorAll<HTMLElement>("[data-sheet-peek]");
            const mark = marks[marks.length - 1];
            setPeekMark(mark ? Math.round(mark.getBoundingClientRect().bottom - content.getBoundingClientRect().top) : null);
        };
        measure();
        const observer = new ResizeObserver(measure);
        if (stage) observer.observe(stage);
        if (content) observer.observe(content);
        return () => observer.disconnect();
    }, [open]);

    useEffect(() => {
        if (!open) return;
        const sheet = sheetRef.current;
        if (!sheet) return;
        const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        sheet.focus({ preventScroll: true });

        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                onCloseRef.current();
                return;
            }
            if (event.key !== "Tab") return;
            const focusable = Array.from(sheet.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => el.offsetParent !== null);
            if (focusable.length === 0) {
                event.preventDefault();
                return;
            }
            const first = focusable[0];
            const last = focusable[focusable.length - 1];
            if (event.shiftKey && (document.activeElement === first || document.activeElement === sheet)) {
                event.preventDefault();
                last.focus();
            } else if (!event.shiftKey && document.activeElement === last) {
                event.preventDefault();
                first.focus();
            }
        };
        sheet.addEventListener("keydown", onKeyDown);
        return () => {
            sheet.removeEventListener("keydown", onKeyDown);
            if (previous?.isConnected) previous.focus({ preventScroll: true });
        };
    }, [open]);

    // ── Heights ───────────────────────────────────────────────────
    /** Room between the HUD's bar and the pill's band */
    const room = Math.max(PEEK_MIN, stageHeight - hudBottom - clearance - TOP_GAP);
    /** The whole sheet at its natural height: content plus the top strip */
    const natural = contentHeight === null ? null : contentHeight + CHROME_HEIGHT;
    const full = natural === null ? room : Math.min(natural, room);
    const wanted = peekMark !== null ? peekMark + CHROME_HEIGHT + PEEK_TAIL : Math.round(stageHeight * PEEK_SHARE);
    const peek = Math.min(full, Math.max(PEEK_MIN, Math.min(Math.round(stageHeight * PEEK_MAX_SHARE), wanted)));
    const canExpand = full > peek + 24;
    const isExpanded = canExpand && expanded;
    const height = dragHeight ?? (isExpanded ? full : peek);

    // ── The handle: drag it, or tap it ────────────────────────────
    const onPointerDown = (event: ReactPointerEvent<HTMLElement>) => {
        if (event.pointerType === "mouse" && event.button !== 0) return;
        dragRef.current = {
            pointer: event.pointerId,
            startY: event.clientY,
            startHeight: sheetRef.current?.offsetHeight ?? height,
            lastY: event.clientY,
            lastT: event.timeStamp,
            velocity: 0,
            moved: false,
        };
        event.currentTarget.setPointerCapture(event.pointerId);
    };

    const onPointerMove = (event: ReactPointerEvent<HTMLElement>) => {
        const drag = dragRef.current;
        if (!drag || drag.pointer !== event.pointerId) return;
        const travel = drag.startY - event.clientY;
        if (!drag.moved && Math.abs(travel) < DRAG_SLOP) return;
        drag.moved = true;
        const dt = Math.max(1, event.timeStamp - drag.lastT);
        // px per ms, upward positive, lightly smoothed
        drag.velocity = drag.velocity * 0.4 + ((drag.lastY - event.clientY) / dt) * 0.6;
        drag.lastY = event.clientY;
        drag.lastT = event.timeStamp;
        setDragHeight(Math.max(56, Math.min(full, drag.startHeight + travel)));
    };

    const endDrag = (event: ReactPointerEvent<HTMLElement>) => {
        const drag = dragRef.current;
        if (!drag || drag.pointer !== event.pointerId) return;
        dragRef.current = null;
        if (!drag.moved) return;
        const travel = drag.startY - event.clientY;
        const reached = drag.startHeight + travel;
        setDragHeight(null);
        if (!isExpanded && reached < peek - DISMISS_DRAG) {
            onCloseRef.current();
            return;
        }
        if (!canExpand) return;
        if (drag.velocity > 0.45) setExpanded(true);
        else if (drag.velocity < -0.45) setExpanded(false);
        else setExpanded(reached > (peek + full) / 2);
    };

    const handleEvents = { onPointerDown, onPointerMove, onPointerUp: endDrag, onPointerCancel: endDrag };

    const onHandleClick = () => {
        // A drag already decided; a tap (or Enter/Space) toggles
        if (canExpand) setExpanded((value) => !value);
    };

    const dragging = dragHeight !== null;
    const transition = dragging || reducedMotion ? "none" : `height 0.36s ${SPRING}`;

    return (
        <AnimatePresence>
            {open && (
                <motion.div
                    key="sheet"
                    ref={sheetRef}
                    role="dialog"
                    aria-modal={covered ? undefined : true}
                    aria-label={title}
                    inert={covered}
                    tabIndex={-1}
                    initial={reducedMotion ? { opacity: 0 } : { opacity: 0, y: 56 }}
                    animate={reducedMotion ? { opacity: 1 } : { opacity: 1, y: 0 }}
                    exit={reducedMotion ? { opacity: 0 } : { opacity: 0, y: 56 }}
                    transition={reducedMotion ? { duration: 0.12 } : { type: "spring", damping: 34, stiffness: 340, mass: 0.9 }}
                    style={{
                        bottom: `calc(${clearance}px + env(safe-area-inset-bottom, 0px))`,
                        height,
                        transition,
                    }}
                    className="absolute inset-x-2 z-[39] mx-auto flex max-w-xl flex-col overflow-hidden rounded-[20px] border-2 border-[#141714] bg-[#FAF9F6] text-[#141714] shadow-[0_18px_48px_rgba(0,0,0,0.55)] outline-none"
                >
                    <div aria-hidden className="tiger-camo-strip h-1 w-full shrink-0" />
                    {/* The handle: the top strip of the sheet, left of the close button */}
                    <div className="relative h-[18px] shrink-0">
                        <span
                            aria-hidden
                            className={`pointer-events-none absolute left-1/2 top-1.5 h-1 w-10 -translate-x-1/2 rounded-full ${canExpand ? "bg-[#141714]/30" : "bg-[#141714]/12"}`}
                        />
                    </div>
                    {canExpand ? (
                        <button
                            type="button"
                            aria-expanded={isExpanded}
                            aria-label={isExpanded ? "Show less" : "Show more"}
                            {...handleEvents}
                            onClick={onHandleClick}
                            className={`${HANDLE_ZONE} cursor-grab rounded-tl-[18px] outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#365332] active:cursor-grabbing`}
                        />
                    ) : (
                        // Nothing more to show, but a drag down still closes it (the × is the accessible way)
                        <div aria-hidden {...handleEvents} className={HANDLE_ZONE} />
                    )}
                    <button
                        type="button"
                        onClick={() => onCloseRef.current()}
                        aria-label={closeLabel}
                        className="absolute right-1.5 top-1.5 z-10 flex h-11 w-11 items-center justify-center rounded-full outline-none focus-visible:outline-2 focus-visible:outline-[#365332]"
                    >
                        <span className="flex h-8 w-8 items-center justify-center rounded-full border border-[#141714]/15 bg-white text-[#141714] transition-colors hover:bg-[#141714] hover:text-white">
                            <X className="h-4 w-4" />
                        </span>
                    </button>
                    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
                        <div ref={contentRef} className="px-4 pb-4 pt-0.5">
                            {children}
                        </div>
                    </div>
                </motion.div>
            )}
        </AnimatePresence>
    );
}
