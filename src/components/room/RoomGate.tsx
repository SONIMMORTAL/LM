"use client";

import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { toast } from "react-hot-toast";
import { announceIntroEligibility, announceRoomReady } from "@/components/home/intro-handoff";
import { clearPrefetched, prefetchBakeFirstFrame } from "@/lib/room/bake/prefetch";
import type { RoomTrack } from "@/lib/room/catalog";
import { autoStartTier, deviceDprCap } from "@/lib/room/device-class";
import { decideTier, type QualityChoice, type QualityTier } from "@/lib/room/tier";
import {
    OVERVIEW,
    parseRoomDefault,
    parseRoomFlags,
    parseRoomUrl,
    roomWanted,
    ROOM_PREF_KEY,
    serializeRoomUrl,
    type RoomRoute,
} from "@/lib/room/url";
import { cancelBoot, crashCount, crashedTier, crashFloor, markBoot, markLive, markStable, setCrashFloor, STABLE_AFTER_MS } from "./crash-guard";
import { loadRoom } from "./load-room";
import { PosterRoom, type PosterReason } from "./PosterRoom";
import { probeWebGL, readDeviceHints, readDeviceSignals, readPhoneViewport, visibleTimeout, whenIntroFinished } from "./probe";
import { RoomErrorBoundary } from "./RoomErrorBoundary";
import { readTierMemory, rememberCrashAtHigh } from "./saved-tier";
import type { RoomExitReason } from "./types";

export interface RoomGateProps {
    tracks: RoomTrack[];
    tapeTracklists?: Record<string, string[]>;
}

/** Everyone gets the room unless NEXT_PUBLIC_ROOM_DEFAULT holds it back ("off", "desktop") */
const ROOM_DEFAULT = parseRoomDefault(process.env.NEXT_PUBLIC_ROOM_DEFAULT);
/** sessionStorage: the visitor left the room this session (2D, a failure), by its exit reason; ?room=1 overrides */
const ROOM_OFF_KEY = "loaf_room_off";
/**
 * After the intro, the room has this long on screen to put P0 up. Well above Readiness's own
 * caps (6 s for art plus 2.5 s for shaders, scene/RoomScene.tsx) so a slow device gets the
 * shutter lifted without some art rather than the poster. Only visible time counts: a hidden
 * tab never runs the requestAnimationFrame work readiness waits on
 */
const READY_TIMEOUT_MS = 16_000;

const FAILURE_TOAST: Partial<Record<RoomExitReason, string>> = {
    error: "The 3D room hit a snag, so here it is as a still.",
    timeout: "The 3D room took too long to open, so here it is as a still.",
    "context-lost": "Your graphics dropped the 3D room, so here it is as a still.",
};

/** The same failures on a deep link, which lands on the linked thing's own page (lib/room/fallback) rather than the still */
const FAILURE_TOAST_PAGE: Partial<Record<RoomExitReason, string>> = {
    error: "The 3D room hit a snag, so here's the regular page instead.",
    timeout: "The 3D room took too long to open, so here's the regular page instead.",
    "context-lost": "Your graphics dropped the 3D room, so here's the regular page instead.",
};

/** Tell the visitor why the room went, in words that match where they landed: the still, or a deep link's own page */
function failureToast(reason: RoomExitReason, leftForPage: boolean): void {
    const message = (leftForPage ? FAILURE_TOAST_PAGE[reason] : undefined) ?? FAILURE_TOAST[reason];
    if (message) toast(message, { id: "room-exit" });
}

/** The poster's reason for an exit from the room (also what a later visit this session reads back) */
function exitPoster(reason: string | null): PosterReason {
    return reason === "error" || reason === "timeout" || reason === "context-lost" ? "failed" : "chosen";
}

/** The poster's reason for decideTier's 2D */
function tierPoster(reason: string): PosterReason {
    if (reason === "chosen: 2D") return "chosen";
    if (reason === "Save-Data" || reason === "slow network") return "data";
    if (reason === "crashed twice") return "crashed";
    return "unsupported";
}

/**
 * The dark stage the room's shutter takes over from, so swapping in the room doesn't jump.
 * With JavaScript off nothing ever replaces it, so it carries the poster in a <noscript>.
 */
function RoomStagePlaceholder({ withPoster = false }: { withPoster?: boolean }) {
    return (
        <div
            className="relative h-[100dvh] w-full overflow-hidden bg-[#141714]"
            style={{
                backgroundImage:
                    "repeating-linear-gradient(180deg, rgba(255,255,255,0.045) 0 3px, rgba(0,0,0,0.25) 3px 5px, transparent 5px 22px)",
            }}
        >
            {/* The page's h1 in the server HTML too: the room's own only appears once JavaScript
                runs. (The poster inside <noscript> below drops its h1 so there's still just one.) */}
            <h1 className="sr-only">Loaf Records: the trap house</h1>
            <span role="status" className="sr-only">
                Opening the trap house
            </span>
            {withPoster && (
                <noscript>
                    <div className="absolute inset-0 z-10">
                        <PosterRoom reason="noscript" />
                    </div>
                </noscript>
            )}
        </div>
    );
}

const RoomExperience = dynamic(loadRoom, { ssr: false, loading: () => <RoomStagePlaceholder /> });

interface RoomDecision {
    tier: QualityTier;
    tierReason: string;
    autoTier: QualityTier;
    quality: QualityChoice;
    renderer: string | null;
    dprCap: number | null;
    isPhone: boolean;
    debug: boolean;
    /** Draw the baked lighting (false with ?bake=0) */
    bake: boolean;
}

type Phase =
    /** Deciding (and what the server renders) */
    | { kind: "pending" }
    | { kind: "poster"; reason: PosterReason }
    /** Off to a deep link's canonical page */
    | { kind: "leaving" }
    | { kind: "room"; decision: RoomDecision };

function readStorage(storage: () => Storage, key: string): string | null {
    try {
        return storage().getItem(key);
    } catch {
        return null;
    }
}

function writeStorage(storage: () => Storage, key: string, value: string | null): void {
    try {
        if (value === null) storage().removeItem(key);
        else storage().setItem(key, value);
    } catch {
        /* private mode: nothing remembered */
    }
}

const local = () => window.localStorage;
const session = () => window.sessionStorage;

/** The home page's own address with the room's route (and ?room) taken out */
function stripRoomParams(): void {
    const { pathname, search, hash } = window.location;
    const params = new URLSearchParams(serializeRoomUrl(OVERVIEW, search));
    params.delete("room");
    const query = params.toString();
    const url = `${pathname}${query ? `?${query}` : ""}${hash}`;
    if (url !== `${pathname}${search}${hash}`) window.history.replaceState(null, "", url);
}

/**
 * The home page's stage: the 3D room for everyone by default, or the poster room (a still of
 * it with hotspot links, ./PosterRoom) where it can't run. It reads ?room= and the saved
 * preference (lib/room/url roomWanted), then the probe and the crash guard (lib/room/tier
 * decideTier). Only after it decides "room" does it load the room's chunk (load-room.ts), so
 * the poster never downloads three or R3F. That happens as soon as the page is up, so on a
 * first visit the room loads behind the intro film; when it reports P0 ready the gate tells the
 * film to give way (home/intro-handoff) rather than holding a ready room for the rest of it.
 *
 * A deep link (?view=…) that can't be shown in 3D goes to the page that holds the same thing
 * (lib/room/fallback). Failures after the room is up (a render error, a lost GPU, P0 not ready
 * READY_TIMEOUT_MS of visible time after the intro) hand over to the poster with a toast, and
 * keep the room off for the rest of the session. ?room=0 shows the poster for testing.
 */
export function RoomGate({ tracks, tapeTracklists }: RoomGateProps) {
    const router = useRouter();
    const [phase, setPhase] = useState<Phase>({ kind: "pending" });

    /** "booting" from markBoot until markStable, so an exit before then can take the mark back */
    const bootRef = useRef<"idle" | "booting" | "stable">("idle");
    /** The tier the room boots at, for the crash mark */
    const bootTierRef = useRef<QualityTier | undefined>(undefined);
    const readyRef = useRef(false);
    const cancelReadyTimerRef = useRef<() => void>(() => {});
    const stableTimerRef = useRef<number | undefined>(undefined);

    /** Off to the canonical page for a deep link; false when the route has none */
    const redirect = useCallback(
        async (route: RoomRoute): Promise<boolean> => {
            if (!route.view) return false;
            const { canonicalFallback } = await import("@/lib/room/fallback");
            const target = canonicalFallback(route);
            if (!target) return false;
            setPhase({ kind: "leaving" });
            router.replace(target);
            return true;
        },
        [router],
    );

    const exit = useCallback(
        (reason: RoomExitReason) => {
            cancelReadyTimerRef.current();
            window.clearTimeout(stableTimerRef.current);
            // Handled, not a crash: take the boot mark back
            if (bootRef.current === "booting") cancelBoot();
            // Leaving on purpose isn't a kill either
            markLive(false);
            bootRef.current = "idle";
            writeStorage(session, ROOM_OFF_KEY, reason);
            if (reason === "quality-2d") writeStorage(local, ROOM_PREF_KEY, null);

            const poster: Phase = { kind: "poster", reason: exitPoster(reason) };
            const failed = FAILURE_TOAST[reason] !== undefined;
            const route = parseRoomUrl(window.location.search);
            // A failure on a deep link still lands on the thing that was linked; choosing
            // 2D means staying on the home page
            if (failed && route.view) {
                void redirect(route).then((left) => {
                    failureToast(reason, left);
                    if (left) return;
                    stripRoomParams();
                    setPhase(poster);
                });
                return;
            }
            failureToast(reason, false);
            stripRoomParams();
            setPhase(poster);
        },
        [redirect],
    );

    const handleReady = useCallback(() => {
        if (readyRef.current) return;
        readyRef.current = true;
        // The intro film (if it's still running) gives way to the room now, not at its end
        announceRoomReady();
        cancelReadyTimerRef.current();
        window.clearTimeout(stableTimerRef.current);
        stableTimerRef.current = window.setTimeout(() => {
            if (bootRef.current !== "booting") return;
            markStable();
            bootRef.current = "stable";
            markLive(!document.hidden);
        }, STABLE_AFTER_MS);
    }, []);

    /** The poster, unless the route is a deep link with a page of its own to go to */
    const showPoster = useCallback(
        (route: RoomRoute, reason: PosterReason): Promise<boolean> =>
            redirect(route).then((left) => {
                if (!left) setPhase({ kind: "poster", reason });
                return left;
            }),
        [redirect],
    );

    // ── The decision, once per visit to "/" ──────────────────────
    const decide = useEffectEvent((isCancelled: () => boolean) => {
        const search = window.location.search;
        const flags = parseRoomFlags(search);
        const route = parseRoomUrl(search);
        const isPhone = readPhoneViewport();

        const wanted = roomWanted({ flag: ROOM_DEFAULT, param: flags.room, saved: readStorage(local, ROOM_PREF_KEY), isPhone });
        if (wanted.persist === "set") {
            writeStorage(local, ROOM_PREF_KEY, "1");
            writeStorage(session, ROOM_OFF_KEY, null);
        } else if (wanted.persist === "clear") {
            writeStorage(local, ROOM_PREF_KEY, null);
        }
        const leftAs = flags.room === "on" ? null : readStorage(session, ROOM_OFF_KEY);
        if (!wanted.on || leftAs !== null) {
            announceIntroEligibility(false);
            void showPoster(route, leftAs !== null ? exitPoster(leftAs) : "chosen");
            return;
        }

        const probe = probeWebGL();
        const hints = readDeviceHints();
        // The visitor's saved pick and a remembered crash at High; entries the code before saved
        // tier v2 wrote (an automatic Low among them) are dropped here
        const memory = readTierMemory(probe.renderer);
        const signals = readDeviceSignals(probe.renderer, hints);
        const autoStart = autoStartTier(signals);
        const decision = decideTier({
            webgl2: probe.webgl2,
            caveat: probe.caveat,
            saveData: hints.saveData,
            slowNetwork: hints.slowNetwork,
            crashCount: crashCount(),
            crashedAt: crashedTier(),
            crashFloor: crashFloor(),
            renderer: probe.renderer,
            isPhone,
            autoStart,
            saved: memory.saved,
            crashCapped: memory.crashCapped,
            override: flags.quality,
        });

        // A manual quality override must never opt an older phone into video playback.
        const autoTier = autoStart.tier === "high" && (memory.crashCapped || hints.slowNetwork) ? "mid" : autoStart.tier;
        announceIntroEligibility(autoTier === "high" && decision.tier === "high" && !probe.caveat && !hints.saveData);

        if (decision.tier === "2d") {
            void showPoster(route, tierPoster(decision.reason)).then((left) => {
                // Only someone who asked for the room by name hears why they didn't get it
                if (!left && flags.room === "on" && !flags.quality) {
                    toast(`The 3D room can't run here (${decision.reason}), so here it is as a still.`, { id: "room-2d" });
                }
            });
            return;
        }

        const tier = decision.tier;
        bootTierRef.current = tier;
        // A load the browser killed (crash guard) falls back for this session only: the
        // fallback becomes the tab's crash floor, so a reload or a return home doesn't boot the
        // tier that died again. The one thing remembered between visits: a death at High on
        // Auto on a phone or tablet (always while visible: a boot in the background takes its
        // mark back) starts this device at Mid for a while, so a phone that can't hold High
        // doesn't pay a crash and a reload on every visit. Desktops always start at High (the
        // owner's rule); a desktop's "crash" may only be a session restored after a forced quit
        const quality: QualityChoice = flags.quality ?? memory.saved ?? "auto";
        if (decision.reason.startsWith("crash fallback: crashed at")) setCrashFloor(tier);
        if (decision.reason === "crash fallback: crashed at high" && quality === "auto" && autoStart.kind !== "desktop") rememberCrashAtHigh(probe.renderer);
        const bake = flags.bake !== "off";
        // The baked room's first frame (glb + lightmap, the same on every tier) downloads
        // alongside the room's chunk; the room parses it once its renderer exists
        if (bake) prefetchBakeFirstFrame();
        loadRoom().then(
            () => {
                if (isCancelled()) return;
                setPhase({
                    kind: "room",
                    decision: {
                        tier,
                        tierReason: decision.reason,
                        autoTier,
                        quality,
                        renderer: probe.renderer,
                        dprCap: deviceDprCap(signals),
                        isPhone,
                        debug: flags.debug === "room",
                        bake,
                    },
                });
            },
            (error: unknown) => {
                if (isCancelled()) return;
                console.error("Room chunk failed to load", error);
                // The bake's first-frame bytes would otherwise stay held for the page's life
                clearPrefetched();
                void showPoster(route, "failed").then((left) => failureToast("error", left));
            },
        );
    });

    useEffect(() => {
        let cancelled = false;
        decide(() => cancelled);
        return () => {
            cancelled = true;
        };
    }, []);

    // ── While the room is up: the P0 timer and the crash mark ─────
    const onReadyTimeout = useEffectEvent(() => {
        if (!readyRef.current) exit("timeout");
    });

    const roomUp = phase.kind === "room";
    useEffect(() => {
        if (!roomUp) return;
        // Raised before the canvas exists (R3F creates its context only after measuring the stage)
        markBoot(bootTierRef.current);
        bootRef.current = "booting";
        // A boot that starts in a background tab isn't counted until the tab is shown
        let paused = false;
        if (document.hidden) {
            cancelBoot();
            paused = true;
        }

        // The room may load under the intro film; the clock starts when the film is over
        const stopWaiting = whenIntroFinished(() => {
            if (readyRef.current) return;
            cancelReadyTimerRef.current = visibleTimeout(onReadyTimeout, READY_TIMEOUT_MS);
        });

        // A reload or leaving the page isn't a crash; coming back from the back/forward cache resumes the boot.
        // Once settled, the live mark follows the room being on screen: a page killed in the
        // background isn't the room's crash
        const onPageHide = () => {
            if (bootRef.current === "stable") markLive(false);
            if (bootRef.current !== "booting" || paused) return;
            cancelBoot();
            paused = true;
        };
        const onPageShow = (event: PageTransitionEvent) => {
            if (!event.persisted) return;
            if (bootRef.current === "stable") markLive(!document.hidden);
            if (!paused || document.hidden) return;
            markBoot();
            paused = false;
        };
        const onVisibility = () => {
            if (bootRef.current === "stable") markLive(!document.hidden);
            if (bootRef.current !== "booting") return;
            // A boot sent to the background (a call, an app switch, the screen locking) and then
            // dropped by the browser is no crash: take the mark back while hidden, raise it again
            // when shown
            if (document.hidden && !paused) {
                cancelBoot();
                paused = true;
            } else if (!document.hidden && paused) {
                markBoot();
                paused = false;
            }
        };
        window.addEventListener("pagehide", onPageHide);
        window.addEventListener("pageshow", onPageShow);
        document.addEventListener("visibilitychange", onVisibility);

        return () => {
            stopWaiting();
            cancelReadyTimerRef.current();
            window.clearTimeout(stableTimerRef.current);
            window.removeEventListener("pagehide", onPageHide);
            window.removeEventListener("pageshow", onPageShow);
            document.removeEventListener("visibilitychange", onVisibility);
            // Leaving "/" (or exiting) before the room settled
            if (bootRef.current === "booting" && !paused) cancelBoot();
            if (bootRef.current === "booting") bootRef.current = "idle";
            // …or after: a clean end, not a kill
            if (bootRef.current === "stable") markLive(false);
        };
    }, [roomUp]);

    if (phase.kind === "pending") return <RoomStagePlaceholder withPoster />;
    if (phase.kind === "leaving") return <RoomStagePlaceholder />;
    if (phase.kind === "poster") return <PosterRoom reason={phase.reason} />;

    return (
        <RoomErrorBoundary onError={() => exit("error")}>
            <RoomExperience
                {...phase.decision}
                tracks={tracks}
                tapeTracklists={tapeTracklists}
                onExit={exit}
                onReady={handleReady}
            />
        </RoomErrorBoundary>
    );
}
