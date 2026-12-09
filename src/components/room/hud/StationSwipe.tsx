"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import { STATION_LABELS, ringNeighbour, type StationId, type ZoneId } from "@/lib/room/stations";
import { armArrivalBuzz, hapticTick } from "../haptics";
import { endStationDrag, moveStationDrag, selectDragOwner, useRoomStore, type DragOwner } from "../store";
import { DockIcon } from "./dock-icons";

export interface StationSwipeProps {
    /** The canvas's event layer: the swipes are read there, beside the zones' own drags */
    layer: RefObject<HTMLDivElement | null>;
    /** A swipe down: one level up (RoomExperience's back) */
    onBack: () => void;
}

/** A press becomes a swipe once it has moved this far (px), and picks its axis then */
const DECIDE_PX = 10;
/** One axis must lead the other by this much to claim the drag */
const AXIS_LEAD = 1.15;
/** The sticker naming the next station peeks in at this share of the screen's width… */
const PEEK_AT = 0.1;
/** …and past this one, letting go walks there */
const WALK_AT = 0.22;
/** Or a flick faster than this (px/ms) the same way, at least FLICK_MIN_PX long */
const FLICK_SPEED = 0.55;
const FLICK_MIN_PX = 28;
/** Swipe down: the Back sticker shows at this share of the height, and letting go past the second goes back */
const BACK_PEEK_AT = 0.06;
const BACK_AT = 0.16;
const BACK_FLICK_SPEED = 0.6;

/** Gestures that start on a link or a control drawn over the scene aren't ours (the hotspot labels) */
const BLOCKING = "button, a, input, select, textarea, label, [role='dialog'], [data-room-ui]";

interface Track {
    pointer: number;
    x0: number;
    y0: number;
    lastX: number;
    lastY: number;
    lastT: number;
    /** px per ms, lightly smoothed */
    vx: number;
    vy: number;
    axis: "x" | "down" | "none" | null;
    owner: DragOwner;
    station: StationId;
    target: ZoneId | null;
    progress: number;
    /** Past the walk-there (or Back) line, for the tick as it's crossed */
    armed: boolean;
}

interface Sticker {
    kind: "next" | "back";
    /** "next": the station; "back": unused */
    station: ZoneId | null;
    /** Forward round the ring (it comes in from the right) or back (from the left) */
    forward: boolean;
}

/**
 * Swipe between stations on a touch screen (phones and tablets; a mouse keeps its clicks).
 * Sideways, where the zone doesn't use sideways drags itself (store selectDragOwner: the
 * overview, the counter display, the stereo, the accessory wall, the TV corner, the table with
 * nothing open), the camera follows the finger toward the next stop round the ring: drag
 * left for the next one clockwise, right for the one before. A sticker naming it ("→ CRATE")
 * peeks in from that edge after 10% of the screen; past 22%, or with a fast flick, letting go
 * walks there, and short of that it springs back. Crossing the line ticks on Android. Where
 * the zone owns sideways drags (the crate, a lifted item, the rail, a garment, the DVD tower,
 * the book and the magazine) the dock changes station instead. A swipe down goes Back, except
 * where the zone's drag tilts or peels. Two fingers end it (a pinch is never a swipe).
 */
export function StationSwipe({ layer, onBack }: StationSwipeProps) {
    const [sticker, setSticker] = useState<Sticker | null>(null);
    const stickerRef = useRef<HTMLDivElement>(null);
    const onBackRef = useRef(onBack);

    useEffect(() => {
        onBackRef.current = onBack;
    }, [onBack]);

    useEffect(() => {
        const element = layer.current;
        if (!element) return;
        let track: Track | null = null;
        let shown: Sticker | null = null;

        const show = (next: Sticker | null) => {
            const same = shown === next || (shown && next && shown.kind === next.kind && shown.station === next.station && shown.forward === next.forward);
            if (same) return;
            shown = next;
            setSticker(next);
        };

        /** Slides the sticker in by `amount` (0 just peeking … 1 all the way in) without a render */
        const place = (amount: number, armed: boolean) => {
            const el = stickerRef.current;
            if (!el || !shown) return;
            const t = Math.min(1, Math.max(0, amount));
            if (shown.kind === "back") {
                el.style.transform = `translate(-50%, ${(-1 + t) * 70}%) rotate(-2deg) scale(${armed ? 1.06 : 1})`;
            } else {
                const off = (1 - t) * 62 * (shown.forward ? 1 : -1);
                el.style.transform = `translate(${off}%, -50%) rotate(${shown.forward ? -3 : 3}deg) scale(${armed ? 1.06 : 1})`;
            }
            el.dataset.armed = armed ? "true" : "false";
        };

        const reset = (commit: boolean) => {
            if (track?.axis === "x") endStationDrag(commit);
            track = null;
            show(null);
            useRoomStore.getState().setSwipeTarget(null);
        };

        const onDown = (event: PointerEvent) => {
            if (event.pointerType === "mouse") return;
            if (track) {
                // A second finger: a pinch, not a swipe
                reset(false);
                return;
            }
            if (!event.isPrimary) return;
            if (event.target instanceof Element && event.target.closest(BLOCKING)) return;
            const state = useRoomStore.getState();
            const owner = selectDragOwner(state);
            if (owner.sideways !== "stations" && !owner.down) return;
            track = {
                pointer: event.pointerId,
                x0: event.clientX,
                y0: event.clientY,
                lastX: event.clientX,
                lastY: event.clientY,
                lastT: event.timeStamp,
                vx: 0,
                vy: 0,
                axis: null,
                owner,
                station: state.station,
                target: null,
                progress: 0,
                armed: false,
            };
        };

        const onMove = (event: PointerEvent) => {
            const t = track;
            if (!t || event.pointerId !== t.pointer) return;
            const dt = Math.max(1, event.timeStamp - t.lastT);
            t.vx = t.vx * 0.35 + ((event.clientX - t.lastX) / dt) * 0.65;
            t.vy = t.vy * 0.35 + ((event.clientY - t.lastY) / dt) * 0.65;
            t.lastX = event.clientX;
            t.lastY = event.clientY;
            t.lastT = event.timeStamp;
            const dx = event.clientX - t.x0;
            const dy = event.clientY - t.y0;
            if (t.axis === null) {
                if (Math.hypot(dx, dy) < DECIDE_PX) return;
                if (t.owner.sideways === "stations" && Math.abs(dx) > Math.abs(dy) * AXIS_LEAD) t.axis = "x";
                else if (t.owner.down && dy > 0 && dy > Math.abs(dx) * AXIS_LEAD) t.axis = "down";
                else t.axis = "none";
            }
            if (t.axis === "x") {
                const width = Math.max(1, element.clientWidth);
                const forward = dx < 0;
                const target = ringNeighbour(t.station, forward ? 1 : -1);
                t.target = target;
                t.progress = Math.abs(dx) / width;
                moveStationDrag(t.station, target, t.progress);
                const peeking = t.progress >= PEEK_AT;
                useRoomStore.getState().setSwipeTarget(peeking ? target : null);
                show(peeking ? { kind: "next", station: target, forward } : null);
                const armed = t.progress >= WALK_AT;
                if (armed !== t.armed) {
                    t.armed = armed;
                    hapticTick();
                }
                place((t.progress - PEEK_AT) / (WALK_AT - PEEK_AT), armed);
            } else if (t.axis === "down") {
                const height = Math.max(1, element.clientHeight);
                t.progress = Math.max(0, dy) / height;
                show(t.progress >= BACK_PEEK_AT ? { kind: "back", station: null, forward: false } : null);
                const armed = t.progress >= BACK_AT;
                if (armed !== t.armed) {
                    t.armed = armed;
                    hapticTick();
                }
                place((t.progress - BACK_PEEK_AT) / (BACK_AT - BACK_PEEK_AT), armed);
            }
        };

        const onUp = (event: PointerEvent) => {
            const t = track;
            if (!t || event.pointerId !== t.pointer) return;
            const dx = event.clientX - t.x0;
            const dy = event.clientY - t.y0;
            if (t.axis === "x" && t.target) {
                const flick = Math.abs(t.vx) > FLICK_SPEED && Math.sign(t.vx) === Math.sign(dx) && Math.abs(dx) > FLICK_MIN_PX;
                const walk = t.progress >= WALK_AT || flick;
                const target = t.target;
                reset(walk);
                // Still where the drag began (nothing else moved the room meanwhile)
                if (walk && useRoomStore.getState().station === t.station) {
                    armArrivalBuzz();
                    useRoomStore.getState().goTo(target);
                }
                return;
            }
            if (t.axis === "down") {
                const flick = t.vy > BACK_FLICK_SPEED && dy > FLICK_MIN_PX;
                reset(false);
                if (t.progress >= BACK_AT || flick) onBackRef.current();
                return;
            }
            reset(false);
        };

        const onCancel = (event: PointerEvent) => {
            if (track && event.pointerId === track.pointer) reset(false);
        };

        // Anything else moving the room mid-swipe (a deep link, the keyboard) ends it
        const unsubscribe = useRoomStore.subscribe((state, previous) => {
            if (track && (state.station !== previous.station || state.inspectSlug !== previous.inspectSlug)) reset(false);
        });

        element.addEventListener("pointerdown", onDown, { passive: true });
        element.addEventListener("pointermove", onMove, { passive: true });
        element.addEventListener("pointerup", onUp, { passive: true });
        element.addEventListener("pointercancel", onCancel, { passive: true });
        return () => {
            element.removeEventListener("pointerdown", onDown);
            element.removeEventListener("pointermove", onMove);
            element.removeEventListener("pointerup", onUp);
            element.removeEventListener("pointercancel", onCancel);
            unsubscribe();
            if (track) reset(false);
        };
    }, [layer]);

    if (!sticker) return null;

    if (sticker.kind === "back") {
        return (
            <div
                ref={stickerRef}
                aria-hidden
                data-armed="false"
                className="pointer-events-none absolute left-1/2 z-[36] flex items-center gap-1.5 rounded-[7px] border-2 border-[#141714] bg-[#FAF9F6] px-3 py-1 font-display text-[22px] uppercase leading-none tracking-[0.05em] text-[#141714] shadow-[0_10px_24px_rgba(0,0,0,0.5)] transition-colors data-[armed=true]:bg-[#9EC294]"
                style={{ top: "calc(var(--room-hud-h, 56px) + 10px)", transform: "translate(-50%, -70%) rotate(-2deg)" }}
            >
                <span aria-hidden>↓</span> Back
            </div>
        );
    }

    const label = sticker.station ? STATION_LABELS[sticker.station] : "";
    return (
        <div
            ref={stickerRef}
            aria-hidden
            data-armed="false"
            className={`pointer-events-none absolute top-[44%] z-[36] flex items-center gap-2 rounded-[7px] border-2 border-[#141714] bg-[#FAF9F6] py-1.5 font-display text-[24px] uppercase leading-none tracking-[0.04em] text-[#141714] shadow-[0_12px_28px_rgba(0,0,0,0.55)] transition-colors data-[armed=true]:bg-[#9EC294] ${
                sticker.forward ? "right-[calc(max(0.75rem,env(safe-area-inset-right))+var(--room-rail-w,0px))] pl-2 pr-3" : "left-[max(0.75rem,env(safe-area-inset-left))] pl-3 pr-2"
            }`}
            style={{ transform: `translate(${sticker.forward ? 62 : -62}%, -50%)` }}
        >
            {sticker.forward ? (
                <>
                    <span aria-hidden>→</span>
                    {sticker.station && <DockIcon station={sticker.station} ink="#141714" className="h-6 w-6" />}
                    {label}
                </>
            ) : (
                <>
                    <span aria-hidden>←</span>
                    {sticker.station && <DockIcon station={sticker.station} ink="#141714" className="h-6 w-6" />}
                    {label}
                </>
            )}
        </div>
    );
}
