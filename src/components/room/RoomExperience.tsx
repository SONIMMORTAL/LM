"use client";

import { Suspense, lazy, useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type ComponentType } from "react";
import { toast } from "react-hot-toast";
import { useCart } from "@/context/CartContext";
import { buildCrate } from "@/lib/room/catalog";
import { softImport } from "@/lib/room/cashier/soft-import";
import { isPortrait } from "@/lib/room/stations";
import { stepDown, textureBudgetBytes } from "@/lib/room/tier";
import { historyMode, parseRoomUrl, sameRoute, serializeRoomUrl, type RoomRoute } from "@/lib/room/url";
import { RoomCanvas } from "./scene/RoomCanvas";
import { useZonesWanted } from "./scene/ZoneLoader";
import { RoomHud } from "./hud/RoomHud";
import { RoomMap } from "./hud/RoomMap";
import { StationDock } from "./hud/StationDock";
import { StationSwipe } from "./hud/StationSwipe";
import { OutNowToast } from "./hud/OutNowToast";
import { LiveRegion } from "./hud/LiveRegion";
import { ShutterLoader } from "./hud/ShutterLoader";
import { ReleaseCard } from "./hud/ReleaseCard";
import { PosterLightbox, usePosterLightbox } from "./hud/PosterLightbox";
import { StereoPanel } from "./hud/StereoPanel";
import { DebugOverlay } from "./hud/DebugOverlay";
import { PurchaseModals } from "./hud/PurchaseModals";
import { RoomErrorBoundary } from "./RoomErrorBoundary";
import { disposeBake } from "./bake/baked-room";
import { bootBakeLoaders } from "./bake/loaders";
import { disposeCashierIfLoaded } from "./cashier/lifecycle";
import { ensureMerch, ensureVideos, resetRoomData, staticVideoShelf } from "./data";
import { attachRoomKeyboard } from "./keyboard";
import { onState, requestState } from "./player-bridge";
import { noteTier } from "./crash-guard";
import { visibleTimeout, whenIntroFinished } from "./probe";
import { selectBaked, selectRoute, selectTouchAction, useRoomStore } from "./store";
import { textureCache } from "./textures/texture-cache";
import type { RoomExperienceProps } from "./types";
import { onVideoYield } from "./video-bridge";

/**
 * The M2 zones' panels, each in its own chunk (they render nothing until their zone is in
 * use). They're requested as soon as the room mounts, alongside the zones' scene chunks
 */
const GarmentPanel = lazy(() => import("./hud/GarmentPanel").then((m) => ({ default: m.GarmentPanel })));
const VideoPanel = lazy(() => import("./hud/VideoPanel").then((m) => ({ default: m.VideoPanel })));
const TvPlayer = lazy(() => import("./hud/TvPlayer").then((m) => ({ default: m.TvPlayer })));
const BookPanel = lazy(() => import("./hud/BookPanel").then((m) => ({ default: m.BookPanel })));
const MagazineReader = lazy(() => import("./hud/MagazineReader").then((m) => ({ default: m.MagazineReader })));
const TablePanel = lazy(() => import("./hud/TablePanel").then((m) => ({ default: m.TablePanel })));
/** The cashier's speech bubble: asked for once he is in the room (his own files come after the room is ready) */
const CashierBubble = lazy(() =>
    softImport<ComponentType>(
        () => import("./hud/CashierBubble").then((m) => ({ default: m.CashierBubble })),
        // Without its chunk there is no balloon: he still turns to the visitor, and the line still reaches the live region
        () => null,
        (error) => console.warn("[room] the cashier's speech bubble didn't load:", error instanceof Error ? error.message : error),
    ),
);

/** A lost context gets this long of visible time to come back before the canvas remounts one tier lower (this visit only) */
const RESTORE_GRACE_MS = 3000;
/** The third loss the browser didn't restore hands over to the poster room (RoomGate) */
const LOSSES_BEFORE_EXIT = 3;
/** Losses that keep coming back this often are a sick GPU, not a sleep/resume: treated as unrestored */
const FLAPPING_LOSSES = 3;
const FLAPPING_WINDOW_MS = 60_000;

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

function readReducedMotion(): boolean {
    return window.matchMedia(REDUCED_MOTION).matches;
}

function back(): void {
    useRoomStore.getState().back();
}

/**
 * Keeps the address bar on the room's route. Moving deeper pushes an entry; stepping up to the
 * entry just behind it goes history.back() (so the browser's Back and the room's Back walk the
 * same stack), and stepping up with nothing of ours behind it replaces. A move within the same
 * thing (a page turned in the book or the magazine, another colour) replaces its entry rather
 * than pushing one per flip. The opening move off the shutter (a phone opens at New releases)
 * replaces too, so the landing stays one entry. The rule is lib/room/url historyMode. popstate
 * applies whatever route the browser lands on. Returns the teardown.
 */
function syncHistory(): () => void {
    /** The routes of the entries this visit made; `index` is the one showing */
    const entries: RoomRoute[] = [];
    let index = 0;
    let current = selectRoute(useRoomStore.getState());
    /** Pops the room caused itself with history.back(), so the store is already there */
    let expectedPops = 0;
    /** popstate is moving the store: write nothing new */
    let applying = false;
    /** The station before the last change: the opening move leaves "entrance" */
    let station = useRoomStore.getState().station;

    const write = (route: RoomRoute, mode: "push" | "replace") => {
        const { pathname, search, hash } = window.location;
        const url = `${pathname}${serializeRoomUrl(route, search)}${hash}`;
        // Next's patched history methods copy their own router state into this object
        if (mode === "push") window.history.pushState({ loafRoom: index }, "", url);
        else window.history.replaceState({ loafRoom: index }, "", url);
    };

    const indexFrom = (state: unknown): number | null => {
        const value = (state as { loafRoom?: unknown } | null)?.loafRoom;
        return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;
    };

    // A deep link the store refused (an unknown item), or an old one (?view=counter), is corrected in place
    entries[0] = current;
    if (serializeRoomUrl(current, window.location.search) !== window.location.search) write(current, "replace");

    const unsubscribe = useRoomStore.subscribe((state) => {
        const fromEntrance = station === "entrance";
        station = state.station;
        const route = selectRoute(state);
        if (sameRoute(route, current)) return;
        const previous = current;
        current = route;
        if (applying) {
            entries[index] = route;
            if (!sameRoute(route, parseRoomUrl(window.location.search))) write(route, "replace");
            return;
        }
        const mode = historyMode({ previous, route, fromEntrance, behind: index > 0 ? entries[index - 1] : null });
        if (mode === "back") {
            index -= 1;
            expectedPops += 1;
            window.history.back();
            return;
        }
        if (mode === "replace") {
            entries[index] = route;
            write(route, "replace");
            return;
        }
        entries.length = index + 1;
        index += 1;
        entries[index] = route;
        write(route, "push");
    });

    const onPopState = (event: PopStateEvent) => {
        if (expectedPops > 0) {
            expectedPops -= 1;
            index = indexFrom(event.state) ?? index;
            return;
        }
        index = indexFrom(event.state) ?? 0;
        applying = true;
        try {
            useRoomStore.getState().applyRoute(parseRoomUrl(window.location.search));
        } finally {
            applying = false;
        }
        current = selectRoute(useRoomStore.getState());
        entries[index] = current;
    };
    window.addEventListener("popstate", onPopState);

    return () => {
        unsubscribe();
        window.removeEventListener("popstate", onPopState);
    };
}

/**
 * The room itself, loaded only through load-room.ts once RoomGate has decided on it. It owns
 * the stage (the whole page, 100dvh), sets the store up from the gate's decision and the
 * URL, keeps the store in step with the page (intro, player, cart, visibility, history), runs
 * the context-loss ladder and renders the purchase modals the HUD asks for.
 */
export function RoomExperience(props: RoomExperienceProps) {
    const { onExit } = props;
    const stageRef = useRef<HTMLDivElement>(null);
    const layerRef = useRef<HTMLDivElement>(null);
    // The gate's decision, read once: later prop identities don't restart the room
    const setupRef = useRef(props);

    const inited = useRoomStore((state) => state.items.length > 0);
    // The M2 panels' chunks come with the zones': once the room is open, or at once for a deep link into one
    const zonesWanted = useZonesWanted();
    const tier = useRoomStore((state) => state.tier);
    const isPhone = useRoomStore((state) => state.isPhone);
    const touchAction = useRoomStore(selectTouchAction);
    // Until the shutter is up (and the intro over), the HUD is invisible: keep it out of the tab order too
    const hudLive = useRoomStore((state) => state.ready && state.introDone);
    const contextLost = useRoomStore((state) => state.contextLost);
    const cashierHere = useRoomStore((state) => state.cashier.status === "ready");
    const { isCartOpen } = useCart();

    // ── Context-loss ladder ───────────────────────────────────────
    // Each remount is a new generation; events from a canvas already being torn down
    // (R3F forces its context lost on unmount) carry an old one and are ignored
    const [generation, setGeneration] = useState(0);
    const generationRef = useRef(0);
    /** Losses that weren't restored within the grace */
    const lossesRef = useRef(0);
    /** When each recent loss happened, restored or not */
    const lossTimesRef = useRef<number[]>([]);
    /** Cancels the grace timer (a visibleTimeout: only visible time counts) */
    const cancelGraceRef = useRef<() => void>(() => {});

    const remountLower = () => {
        cancelGraceRef.current();
        const store = useRoomStore.getState();
        const from = store.tier;
        const lower = stepDown(from);
        if (lower === "2d") {
            onExit("context-lost");
            return;
        }
        // This visit only: the next visit starts at the device's default again
        store.setTier(lower, `context fallback: lost at ${from}`);
        store.setContextLost(false);
        generationRef.current += 1;
        setGeneration(generationRef.current);
    };

    // A loss only counts once the browser fails to restore it in time, so sleep/resume and
    // driver resets that come straight back cost nothing
    const lostForGood = () => {
        lossesRef.current += 1;
        if (lossesRef.current >= LOSSES_BEFORE_EXIT) {
            cancelGraceRef.current();
            onExit("context-lost");
        } else remountLower();
    };

    const handleContextLost = (from: number) => {
        if (from !== generationRef.current) return;
        useRoomStore.getState().setContextLost(true);
        cancelGraceRef.current();
        // A loss that begins in the background (the browser reclaiming a hidden tab's GPU) is
        // no verdict on this device: it only gets its grace once the tab is shown again
        if (!document.hidden) {
            const now = performance.now();
            lossTimesRef.current = [...lossTimesRef.current.filter((time) => now - time < FLAPPING_WINDOW_MS), now];
            if (lossTimesRef.current.length >= FLAPPING_LOSSES) {
                lossTimesRef.current = [];
                lostForGood();
                return;
            }
        }
        cancelGraceRef.current = visibleTimeout(lostForGood, RESTORE_GRACE_MS);
    };

    const handleContextRestored = (from: number) => {
        if (from !== generationRef.current) return;
        cancelGraceRef.current();
        useRoomStore.getState().setContextLost(false);
    };

    useEffect(() => () => cancelGraceRef.current(), []);

    // The crash guard notes the tier the room runs, so a load that dies falls back one step from it
    useEffect(() => {
        noteTier(tier);
    }, [tier]);

    // ── Too slow even on Low: offer the poster room, once a visit ─
    const offeredRef = useRef(false);
    const offer2d = () => {
        if (offeredRef.current) return;
        offeredRef.current = true;
        toast(
            (t) => (
                <span className="flex items-center gap-3 text-sm">
                    The 3D room is running slow here.
                    <button
                        type="button"
                        className="shrink-0 rounded-full bg-[#141714] px-3 py-1 text-xs font-semibold uppercase tracking-[0.15em] text-white"
                        onClick={() => {
                            toast.dismiss(t.id);
                            onExit("quality-2d");
                        }}
                    >
                        Switch to 2D
                    </button>
                </span>
            ),
            { id: "room-slow", duration: 10_000 },
        );
    };

    // ── Setup, history and teardown ───────────────────────────────
    // A layout effect, so the store holds the gate's tier before the canvas first mounts
    useLayoutEffect(() => {
        const setup = setupRef.current;
        const html = document.documentElement;
        useRoomStore.getState().init({
            items: buildCrate(),
            tracks: setup.tracks,
            tapeTracklists: setup.tapeTracklists,
            videos: staticVideoShelf(setup.tapeTracklists),
            isPhone: setup.isPhone,
            portrait: isPortrait(window.innerWidth / Math.max(1, window.innerHeight)),
            tier: setup.tier,
            tierReason: setup.tierReason,
            autoTier: setup.autoTier,
            quality: setup.quality,
            renderer: setup.renderer,
            dprCap: setup.dprCap,
            reducedMotion: readReducedMotion(),
            debug: setup.debug,
            route: parseRoomUrl(window.location.search),
            bake: setup.bake,
        });
        // The baked room's loaders, before the canvas exists: the transcoder starts downloading now
        if (selectBaked(useRoomStore.getState())) bootBakeLoaders(setup.isPhone);
        html.classList.add("room-active");
        const stopHistory = syncHistory();
        return () => {
            // History first, so the reset below doesn't write an overview entry on the way out
            stopHistory();
            html.classList.remove("room-active");
            // The lightbox keeps its own store: close it too, or it's back open (and covered by
            // the inert HUD wrapper until the room loads) on the next visit
            usePosterLightbox.setState({ index: null });
            useRoomStore.getState().reset();
            resetRoomData();
            // The baked room is kept across canvas remounts, not across visits to the room
            disposeBake();
            // …and so is the cashier
            disposeCashierIfLoaded();
        };
    }, []);

    // ── The texture cache's budget follows the tier (lib/room/tier textureBudgetBytes) ──
    useEffect(() => {
        textureCache.setBudget(textureBudgetBytes(tier, isPhone));
    }, [tier, isPhone]);

    // ── The M2 zones' data, once the shutter is up (or straight away for a deep link into one) ──
    useEffect(() => {
        const wanted = (station: string) => ["rack", "accessories", "tv", "dvd"].includes(station);
        let idle = 0;
        let timer = 0;
        const load = () => {
            void ensureMerch();
            void ensureVideos();
        };
        // Safari has no requestIdleCallback
        const hasIdle = typeof window.requestIdleCallback === "function";
        const schedule = () => {
            if (idle || timer) return;
            if (hasIdle) idle = window.requestIdleCallback(load, { timeout: 3000 });
            else timer = window.setTimeout(load, 1200);
        };
        const check = (state: ReturnType<typeof useRoomStore.getState>) => {
            if (wanted(state.station)) load();
            else if (state.ready) schedule();
        };
        check(useRoomStore.getState());
        const unsubscribe = useRoomStore.subscribe((state, previous) => {
            if (state.station !== previous.station || state.ready !== previous.ready) check(state);
        });
        return () => {
            unsubscribe();
            if (idle) window.cancelIdleCallback(idle);
            window.clearTimeout(timer);
        };
    }, []);

    // ── The TV stops when the player (or anything else) takes the audio ──
    useEffect(
        () =>
            onVideoYield(() => {
                if (useRoomStore.getState().tv.playing) useRoomStore.getState().stopVideo();
            }),
        []
    );

    // ── Page → store ──────────────────────────────────────────────
    useEffect(() => whenIntroFinished(() => useRoomStore.getState().setIntroDone()), []);

    useEffect(() => {
        const stopListening = onState((state) => useRoomStore.getState().setPlayer(state));
        // The player only sends on change: ask, so a track already playing shows on the LCD
        requestState();
        return stopListening;
    }, []);

    useEffect(() => {
        useRoomStore.getState().setCartOpen(isCartOpen);
    }, [isCartOpen]);

    useEffect(() => {
        const onVisibility = () => useRoomStore.getState().setPaused("hidden", document.hidden);
        onVisibility();
        document.addEventListener("visibilitychange", onVisibility);

        const motion = window.matchMedia(REDUCED_MOTION);
        const onMotion = () => useRoomStore.getState().setReducedMotion(motion.matches);
        motion.addEventListener("change", onMotion);

        let observer: IntersectionObserver | undefined;
        const stage = stageRef.current;
        if (stage && "IntersectionObserver" in window) {
            observer = new IntersectionObserver(
                ([entry]) => useRoomStore.getState().setPaused("offscreen", !entry.isIntersecting),
                { threshold: 0 },
            );
            observer.observe(stage);
        }

        const detachKeyboard = stage ? attachRoomKeyboard({ stage, onBack: back }) : undefined;

        return () => {
            document.removeEventListener("visibilitychange", onVisibility);
            motion.removeEventListener("change", onMotion);
            observer?.disconnect();
            detachKeyboard?.();
        };
    }, []);

    // ── Store → gate ──────────────────────────────────────────────
    const reportReady = useEffectEvent(() => props.onReady());
    useEffect(() => {
        if (useRoomStore.getState().ready) reportReady();
        return useRoomStore.subscribe((state, previous) => {
            if (state.ready && !previous.ready) reportReady();
        });
    }, []);

    return (
        <>
            {/* data-room-stage: RoomHud writes --room-hud-h (where its bar ends) here for the panels under it */}
            <div ref={stageRef} data-room-stage className="relative h-[100dvh] w-full select-none overflow-hidden bg-[#141714] outline-none">
                <h1 className="sr-only">Loaf Records: the trap house</h1>

                {/* The canvas's own event source, under the HUD, so a click on a panel never also lands in the scene */}
                <div
                    ref={layerRef}
                    className="absolute inset-0"
                    // The page has nothing under the room, so the scene takes every swipe (flip the
                    // crate, slide the rack, turn a case, a garment or a page). The HUD's panels
                    // keep their own scrolling
                    style={{ touchAction }}
                >
                    {inited && (
                        <RoomErrorBoundary onError={() => onExit("error")}>
                            <RoomCanvas
                                key={`${tier}:${generation}`}
                                eventSource={layerRef}
                                onContextLost={() => handleContextLost(generation)}
                                onContextRestored={() => handleContextRestored(generation)}
                                onLowFrameRate={offer2d}
                            />
                        </RoomErrorBoundary>
                    )}
                </div>

                {inited && (
                    <>
                        <div className="contents" inert={!hudLive}>
                            <RoomHud onBack={back} onExit={onExit} />
                            {/* Phones: the stations along the bottom (a rail down the right held sideways), with the player's disc */}
                            <StationDock />
                            <OutNowToast />
                            <RoomMap />
                            <ReleaseCard />
                            <StereoPanel />
                            {/* A piece clicked on the poster walls (scene/Shell), or "On the walls" in the room map */}
                            <PosterLightbox />
                            {/* The cashier's line, over his head (the scene's routine shows and hides it) */}
                            {cashierHere && (
                                <Suspense fallback={null}>
                                    <CashierBubble />
                                </Suspense>
                            )}
                            {/* M2: each shows itself from its store selector (selectGarmentPanelOpen …); one boundary each, so a chunk still on its way hides only its own panel */}
                            {zonesWanted && (
                                <>
                                    <Suspense fallback={null}>
                                        <GarmentPanel />
                                    </Suspense>
                                    <Suspense fallback={null}>
                                        <VideoPanel />
                                    </Suspense>
                                    <Suspense fallback={null}>
                                        <TvPlayer />
                                    </Suspense>
                                    <Suspense fallback={null}>
                                        <BookPanel />
                                    </Suspense>
                                    <Suspense fallback={null}>
                                        <MagazineReader />
                                    </Suspense>
                                    <Suspense fallback={null}>
                                        <TablePanel />
                                    </Suspense>
                                </>
                            )}
                        </div>
                        {/* Touch: swipe sideways between stations, down for Back (its stickers draw over the room) */}
                        <StationSwipe layer={layerRef} onBack={back} />
                        <ShutterLoader />
                        <LiveRegion />
                        <DebugOverlay />
                    </>
                )}

                {contextLost && (
                    <div
                        role="status"
                        className="pointer-events-none absolute inset-0 z-40 flex items-center justify-center bg-[#141714]/70 backdrop-blur-sm"
                    >
                        <p className="rounded-full border border-white/15 bg-black/60 px-5 py-2.5 font-mono text-[11px] uppercase tracking-[0.25em] text-white/80">
                            Lights flickered · reconnecting
                        </p>
                    </div>
                )}

            </div>
            <PurchaseModals />
        </>
    );
}

export default RoomExperience;
