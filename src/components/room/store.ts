/**
 * The 3D room's shared state: the bridge between the DOM (HUD, panels, purchase modals,
 * the URL) and the scene. Discrete facts only. Anything that changes every frame (the
 * damped crate position, camera motion, flicker, a page mid-curl, the tower mid-spin) lives
 * in refs inside the scene.
 *
 * `focus`, `renderPaused` and `rail` are derived: every write goes through `derive`, so they
 * can't disagree with the fields they come from. Read them, never set them.
 *
 * Milestone 2 adds four slices, each owned by one zone: `rack` (the rail and the accessory
 * wall, with `merch` the Printful data), `tv` (the DVD tower and the CRT, with `videos`),
 * `book` (the black book) and `mag` (the magazine, with `magazine` the issue).
 */

import { create } from "zustand";
import { buildBlackBook, clampSpread as clampBookSpread, type BlackBook } from "@/lib/room/blackbook";
import type { CrateItem, CrateSectionId, NewRelease, RoomTrack } from "@/lib/room/catalog";
import { crateItemBySlug, crateSections, newReleaseIndex, newReleases, tracksFor } from "@/lib/room/catalog";
import { clampIndex } from "@/lib/room/crate-math";
import { articleAtSpread, articleSpread, buildMagazine, resolveWho, type MagazineIssue } from "@/lib/room/magazine";
import {
    defaultSelection,
    filterGarments,
    merchById,
    railGarments,
    sizesForColor,
    type RackFilter,
    type RackPhase,
    type RackSort,
    type RoomGarment,
    type RoomMerch,
    type RoomRackResponse,
} from "@/lib/room/rack";
import { CASHIER_ANNOUNCEMENT, CASHIER_LABEL, CASHIER_LINE } from "@/lib/room/cashier/line";
import { ringNeighbour, shelfIsWide, shelfSubShot, startStation, type ShotRequest, type StationId, type SubShot, type Vec3, type ZoneId } from "@/lib/room/stations";
import type { QualityChoice, QualityTier } from "@/lib/room/tier";
import { stationForView, type RoomRoute, type RoomView } from "@/lib/room/url";
import { videoById, type RoomVideo, type VideoFilter } from "@/lib/room/videos";
import type { GlobalPlayerStateDetail } from "@/lib/player-events";
import type { ReleaseId } from "@/lib/releases";
import { playCrateFlipSfx, playNeedleDropSfx, playVhsClunkSfx } from "@/lib/ui-sfx";
import { playTrack } from "./player-bridge";
import { startVideoAudio } from "./video-bridge";

/**
 * Who owns the wheel, drag and arrow keys right now:
 *  - "crate": flipping; "inspect": a lifted crate item (out of the crate or off the counter
 *    display); "shelf": the new-release display on the counter; "stereo"
 *  - "rack": browsing the rail (or a garment turned toward you); "garment": a garment or
 *    accessory close up (drag turns it front ↔ back)
 *  - "tower": the DVD tower (turns it); "tv": the TV corner, a video selected or playing
 *  - "book" / "mag": the black book or magazine open (page turns)
 *  - "room": nothing in particular
 */
export type FocusMode = "room" | "crate" | "shelf" | "inspect" | "stereo" | "rack" | "garment" | "tower" | "tv" | "book" | "mag";

/** Where the item in hand was lifted from: the crate, or the new-release display on the counter ("shelf") */
export type InspectSource = "crate" | "shelf";

/**
 * The lifted item's state. `lifting` → `held` when it reaches the inspect anchor;
 * `open` once the lid has hinged; the scene sets these as its timelines finish.
 */
export type InspectPhase = "none" | "lifting" | "held" | "open";

/** DOM dialogs over the canvas. While one is up the canvas stops rendering */
export type Overlay =
    | { kind: "buy-release"; id: ReleaseId }
    | { kind: "buy-album"; album: { name: string; artist: string; cover: string; price: number } }
    /** The poster walls' click-to-view box (hud/PosterLightbox sets and clears it) */
    | { kind: "posters" };

/** Why rendering is paused: the tab, the stage scrolled away, or a DOM video covering the TV */
export type PauseReason = "hidden" | "offscreen" | "video";

/** Data fetched after the room opens */
export type DataStatus = "idle" | "loading" | "ready" | "error";

/**
 * The "out now" toast for the newest release (the counter display's first item): "waiting"
 * until the visitor first stands at the overview with the room up, "showing" from then until
 * they dismiss it, play it or open it ("done"). It's shown once a browser session
 * (sessionStorage), and only while nothing else is open (selectOutNowVisible).
 */
export type OutNowPhase = "waiting" | "showing" | "done";

export interface PlayerMirror {
    isPlaying: boolean;
    trackId: string | null;
    title: string | null;
    artist: string | null;
    album: string | null;
}

export type GarmentSide = "front" | "back";

/** The rail and the accessory wall: one selection between them */
export interface RackState {
    /** The Printful sync product picked (turned or close up), on the rail or the wall */
    productId: number | null;
    /** Its colour and size, as Printful names them */
    color: string | null;
    size: string | null;
    /** browse → turned (faces you, neighbours part) → closeup (the card). The wall goes browse → closeup */
    phase: RackPhase;
    /** Which side of the garment faces you close up */
    side: GarmentSide;
    /** The rail garment the camera centres on: an index into `rail` */
    browseIndex: number;
    filter: RackFilter;
    sort: RackSort;
}

/** The DVD tower and the CRT */
export interface TvState {
    /** The case pulled out of the tower, or on the TV */
    videoId: string | null;
    /** The DOM player is up on the TV (or the big screen) */
    playing: boolean;
    /** The big-screen theatre view over the room (desktop), or full screen on a phone */
    bigScreen: boolean;
    /** Quarter turns of the tower from rest, any integer (lib/room/videos towerFace) */
    towerTurn: number;
    filter: VideoFilter;
}

export interface BookState {
    /** Held open in front of the camera (the "book" shot) */
    open: boolean;
    /** 0 closed on its front cover … book.spreads − 1 closed on its back (lib/room/blackbook) */
    spread: number;
}

export interface MagState {
    /** Held open in front of the camera (the "mag" shot) */
    open: boolean;
    /** 0 the cover … magazine.spreads.length − 1 */
    spread: number;
    /** The DOM reader (the same issue as selectable text) is up */
    readerOpen: boolean;
}

/**
 * The baked lighting (components/room/bake): what every part the glb replaces draws. "live" is
 * today's room exactly. ?bake=0, a load/decode/patch failure, an unsupported device or a slow
 * first frame make it "live" for the rest of the visit (fallBackToLive); it never goes back.
 */
export interface BakeState {
    /** false with ?bake=0 */
    wanted: boolean;
    mode: "baked" | "live";
    status: "off" | "loading" | "first-frame" | "upgrading" | "upgraded" | "failed";
    /** Why live, or what failed (debug overlay) */
    reason: string;
    /** Export names drawn live while baked (a part whose live data no longer matches the export: the crate box) */
    liveParts: string[];
    /** Bumped when baked textures swap (the crate flaps follow it) */
    version: number;
}

/**
 * The cashier (scene/Cashier; his routine is lib/room/cashier and lives in the scene). Only what
 * the DOM needs is here: whether he is in the room, whether his speech bubble is up, and the
 * taps on him.
 */
export interface CashierSlice {
    /** "off" until the room is open; "failed" (a blocked or broken file): the room simply has no cashier */
    status: "off" | "loading" | "ready" | "failed";
    /** His speech bubble is showing (hud/CashierBubble) */
    bubble: boolean;
    /** The words in it: the counter line, or one of his mutters */
    line: string;
    /** He is mid-routine (walking, turning, speaking): his hover label keeps off him meanwhile */
    busy: boolean;
    /** Goes up by one for each tap on him (the scene, or the room map's button) */
    tapKey: number;
}

/** ?debug=room only: a camera pose set by QA (__roomBake.pose) */
export interface DebugPose {
    position: Vec3;
    target: Vec3;
    fov: number;
}

export interface RoomSetup {
    items: CrateItem[];
    tracks: RoomTrack[];
    /** Tape tracklists by album name, when the server passed them */
    tapeTracklists?: Record<string, string[]>;
    /** The DVD tower's first shelf, before /api/room/videos answers (buildVideoShelf over the static lists) */
    videos?: RoomVideo[];
    isPhone: boolean;
    portrait: boolean;
    tier: QualityTier;
    tierReason: string;
    /** Where Auto starts this device: what Auto in the Quality menu goes back to */
    autoTier: QualityTier;
    quality: QualityChoice;
    renderer: string | null;
    /** The highest canvas DPR this device gets on any tier (older Androids), null for the tier's own */
    dprCap: number | null;
    reducedMotion: boolean;
    debug: boolean;
    /** The deep link the visit arrived on */
    route: RoomRoute;
    /** Draw the baked lighting (false with ?bake=0) */
    bake: boolean;
}

export interface RoomState {
    // ── Set once by RoomExperience ────────────────────────────────
    items: CrateItem[];
    tracks: RoomTrack[];
    tapeTracklists: Record<string, string[]>;
    isPhone: boolean;
    /** Portrait viewport: phone framing, bottom sheet. Kept current on resize */
    portrait: boolean;
    renderer: string | null;
    /** The highest canvas DPR this device gets on any tier (lib/room/device-class deviceDprCap), null for the tier's own */
    dprCap: number | null;
    debug: boolean;
    /** The black book's pages (gallery prints) */
    blackbook: BlackBook;
    /** The magazine (the bio, from the site's data and the catalogue's credits) */
    magazine: MagazineIssue;

    // ── Fetched after the room opens ──────────────────────────────
    /** Every Printful product, for the rail and the wall: null until /api/room/rack answers */
    merch: RoomRackResponse | null;
    merchStatus: DataStatus;
    /** Every video for the tower: the static lists at first, the full shelf once /api/room/videos answers */
    videos: RoomVideo[];
    videosStatus: DataStatus;

    // ── Quality ───────────────────────────────────────────────────
    tier: QualityTier;
    tierReason: string;
    /** Where Auto starts this device (lib/room/device-class) */
    autoTier: QualityTier;
    /** The Quality menu's selection; "auto" lets the runtime monitor move the tier */
    quality: QualityChoice;
    reducedMotion: boolean;

    // ── Loading ───────────────────────────────────────────────────
    /** LoafIntro has finished (html.intro-done), or didn't run this visit */
    introDone: boolean;
    /** 0…1, what the shutter shows */
    loadProgress: number;
    /** P0 is on screen: shell, crate, stereo and the cover atlas */
    ready: boolean;

    // ── Where the visitor is ──────────────────────────────────────
    station: StationId;
    focus: FocusMode;
    /** The crate's settled browse index (the damped float is the scene's) */
    crateIndex: number;
    /** The item lifted out for inspection */
    inspectSlug: string | null;
    /** Where it came from (the crate or the counter display), so the right one lifts it and takes it back */
    inspectFrom: InspectSource;
    /** The counter display's item the arrow keys are on: an index into selectNewReleases */
    shelfIndex: number;
    /**
     * At New releases, stepped in from the counter shot to the stand's close-up (a portrait phone's
     * second shot there, lib/room/stations shelfSubShot). False anywhere else (derived on every write)
     */
    shelfNear: boolean;
    /** The last item inspected, kept after closing so its return can animate */
    lastInspectSlug: string | null;
    inspectPhase: InspectPhase;
    /** A hotspot or item under the pointer: a StationId, an item slug, or a zone's own id ("garment:<id>", "video:<id>", "release:<slug>") */
    hoveredId: string | null;

    // ── M2 zones ──────────────────────────────────────────────────
    rack: RackState;
    /** What hangs on the rail now: merch.garments filtered and sorted (derived) */
    rail: RoomGarment[];
    tv: TvState;
    book: BookState;
    mag: MagState;

    // ── DOM over the canvas ───────────────────────────────────────
    overlay: Overlay | null;
    /** Mirrors useCart().isCartOpen */
    cartOpen: boolean;

    // ── Stereo ────────────────────────────────────────────────────
    player: PlayerMirror;
    /** Album names in the changer's DISC 1–3 slots, most recent first */
    discs: string[];
    trayOpen: boolean;
    /** Goes up by one each time a Play should fly the disc into the tray */
    discFlight: number;

    // ── Render policy ─────────────────────────────────────────────
    pauses: Record<PauseReason, boolean>;
    contextLost: boolean;
    /** Nothing should render: tab hidden, stage off screen, a dialog or the cart up, a DOM video over the TV, context lost */
    renderPaused: boolean;
    /** Idle long enough that ambient loops froze (attention sleep) */
    asleep: boolean;
    sfxMuted: boolean;
    /** The visitor's haptics switch (Android: a tick per dock stop and swipe line, a buzz on arrival) */
    haptics: boolean;

    // ── Phone movement ────────────────────────────────────────────
    /**
     * The station a swipe on the room is pulling toward, once it has gone far enough to show
     * its sticker (10% of the screen); null otherwise. The drag's continuous progress is in
     * stationDrag, outside the store
     */
    swipeTarget: ZoneId | null;
    /** The out-now toast (OutNowPhase) */
    outNow: OutNowPhase;

    // ── Accessibility ─────────────────────────────────────────────
    /** The live region's text; `key` changes so a repeat is read again */
    announcement: { text: string; key: number };

    // ── The cashier ───────────────────────────────────────────────
    cashier: CashierSlice;

    // ── Baked lighting ────────────────────────────────────────────
    bake: BakeState;
    /** ?debug=room only: the camera held at a QA pose (CameraRig) */
    debugPose: DebugPose | null;

    // ── Actions ───────────────────────────────────────────────────
    init: (setup: RoomSetup) => void;
    reset: () => void;
    /**
     * The shutter is up: entrance → where a visit starts (lib/room/stations startStation: New
     * releases on a phone, the overview elsewhere). A no-op if a deep link already moved on
     */
    enter: () => void;
    /** Glide to a station, putting any lifted item back and closing what belongs to other zones */
    goTo: (station: StationId) => void;
    /** Walk `delta` stops round the ring (lib/room/stations RING_ORDER): `[` and `]`, the swipes */
    stepStation: (delta: number) => void;
    /** Show the crate item at `index` (clamped) */
    browseCrate: (index: number) => void;
    stepCrate: (delta: number) => void;
    jumpToSection: (section: CrateSectionId) => void;
    /**
     * Lift an item out of the crate, or off the counter display with `from` "shelf" (goes to
     * that station first). An item that isn't on the display comes out of the crate
     */
    inspect: (slug: string, from?: InspectSource) => void;
    /** Move the counter display's keyboard highlight (clamped), shown as its hover */
    stepShelf: (delta: number) => void;
    /** The pointer is on the counter display's item at `index`: it's hovered, and the keys carry on from it */
    pointShelf: (index: number) => void;
    /** A portrait phone at New releases: from the counter shot in to the stand's close-up, where a release can be tapped */
    stepIntoShelf: () => void;
    setInspectPhase: (phase: InspectPhase) => void;
    closeInspect: () => void;
    /** One level up (see back's comment). False when already at the overview */
    back: () => boolean;
    /** Make the room match a deep link (first load, popstate) */
    applyRoute: (route: RoomRoute) => void;
    setHovered: (id: string | null) => void;
    openOverlay: (overlay: Overlay) => void;
    closeOverlay: () => void;
    setCartOpen: (open: boolean) => void;
    setPlayer: (state: GlobalPlayerStateDetail) => void;
    /**
     * Play a crate item through the global player: `trackId`, or its first track. Loads the
     * album into the changer and flies the disc when `flyDisc` (the default)
     */
    playItem: (slug: string, options?: { trackId?: string; flyDisc?: boolean }) => boolean;
    setTrayOpen: (open: boolean) => void;

    // Rack and accessory wall
    setMerch: (data: RoomRackResponse | null, status: DataStatus) => void;
    /** Centre the rail camera on garment `index` of `rail` (clamped); puts a turned garment back */
    browseRack: (index: number) => void;
    stepRack: (delta: number) => void;
    /**
     * Pick a product: on the rail it turns to face you ("turned"), or comes straight to the card
     * with `closeup`; on the wall it's always close up. Goes to its station first. Colour and
     * size start from lib/room/rack defaultSelection unless given
     */
    pickProduct: (id: number, options?: { closeup?: boolean; color?: string | null; size?: string | null }) => void;
    setRackPhase: (phase: RackPhase) => void;
    setRackColor: (color: string) => void;
    setRackSize: (size: string) => void;
    setRackSide: (side: GarmentSide) => void;
    setRackFilter: (filter: RackFilter) => void;
    setRackSort: (sort: RackSort) => void;

    // DVD tower and TV
    setVideos: (videos: RoomVideo[], status: DataStatus) => void;
    /** Pull a case out of the tower (null puts it back); goes to the tower unless at the TV */
    selectVideo: (id: string | null) => void;
    /**
     * Put a video on the TV: claims the audio for video, pauses the global player and logs the
     * play (video-bridge), then the camera moves to the screen. `id` defaults to the selected one
     */
    playVideo: (id?: string) => boolean;
    stopVideo: () => void;
    setBigScreen: (on: boolean) => void;
    turnTower: (delta: number) => void;
    setTowerTurn: (turn: number) => void;
    setVideoFilter: (filter: VideoFilter) => void;

    // Black book
    /** Open the book at a spread (default: where it was, or the first) */
    openBook: (spread?: number) => void;
    closeBook: () => void;
    /** Show a spread (clamped); opens the book if it's closed */
    setBookSpread: (spread: number) => void;
    turnBookPage: (delta: number) => void;

    // Magazine
    openMagazine: (options?: { spread?: number; article?: string; reader?: boolean }) => void;
    closeMagazine: () => void;
    setMagSpread: (spread: number) => void;
    turnMagPage: (delta: number) => void;
    setMagReader: (open: boolean) => void;

    setPaused: (reason: PauseReason, paused: boolean) => void;
    setContextLost: (lost: boolean) => void;
    setAsleep: (asleep: boolean) => void;
    setIntroDone: () => void;
    setLoadProgress: (progress: number) => void;
    setReady: () => void;
    setTier: (tier: QualityTier, reason: string) => void;
    setQuality: (quality: QualityChoice) => void;
    setPortrait: (portrait: boolean) => void;
    setReducedMotion: (reduced: boolean) => void;
    toggleSfx: () => void;
    setHaptics: (on: boolean) => void;
    setSwipeTarget: (target: ZoneId | null) => void;
    /** waiting → showing, once a session (the newest release's slug goes into sessionStorage) */
    showOutNow: () => void;
    /** Dismissed, played or opened: gone for this visit */
    dismissOutNow: () => void;
    announce: (text: string) => void;

    // Baked lighting
    /** Ignored once live (a late arrival after a fallback changes nothing) */
    setBakeStatus: (status: BakeState["status"], reason?: string) => void;
    /** mode "live", status "failed"; never back to baked this visit */
    fallBackToLive: (reason: string) => void;
    setBakePartLive: (name: string) => void;
    bumpBakeVersion: () => void;
    setDebugPose: (pose: DebugPose | null) => void;

    // The cashier
    setCashierStatus: (status: CashierSlice["status"]) => void;
    /** A tap on him: the scene makes him turn and say his line (it wakes the room, as any action does) */
    tapCashier: () => void;
    /** He speaks: the bubble goes up and the line is read out politely (the scene calls this, not the HUD) */
    /**
     * The bubble goes up with `text` (default: the counter line). `announce`: also read it out
     * through the live region. The counter line is; his mutters never are (they are chatter, and a
     * screen reader would be spammed by them)
     */
    cashierSpeak: (text?: string, announce?: boolean) => void;
    hushCashier: () => void;
    /** The scene's routine started or came to rest */
    setCashierBusy: (busy: boolean) => void;
}

const SFX_KEY = "loaf_room_sfx";
const DISCS_KEY = "loaf_room_discs";
const HAPTICS_KEY = "loaf_room_haptics";
/** sessionStorage: the slug of the release whose out-now toast this tab has already shown */
const OUT_NOW_KEY = "loaf_room_out_now";

type FunctionKeys<T> = { [K in keyof T]: T[K] extends (...args: never[]) => unknown ? K : never }[keyof T];
/** The state without its actions */
type Data = Omit<RoomState, FunctionKeys<RoomState>>;

const RACK_INITIAL: RackState = {
    productId: null,
    color: null,
    size: null,
    phase: "browse",
    side: "front",
    browseIndex: 0,
    filter: "All",
    sort: "collection",
};

const TV_INITIAL: TvState = { videoId: null, playing: false, bigScreen: false, towerTurn: 0, filter: "all" };
const BOOK_INITIAL: BookState = { open: false, spread: 0 };
const MAG_INITIAL: MagState = { open: false, spread: 0, readerOpen: false };

const INITIAL: Data = {
    items: [],
    tracks: [],
    tapeTracklists: {},
    isPhone: false,
    portrait: false,
    renderer: null,
    dprCap: null,
    debug: false,
    blackbook: buildBlackBook(),
    magazine: buildMagazine(),
    merch: null,
    merchStatus: "idle",
    videos: [],
    videosStatus: "idle",
    tier: "mid",
    tierReason: "",
    autoTier: "mid",
    quality: "auto",
    reducedMotion: false,
    introDone: false,
    loadProgress: 0,
    ready: false,
    station: "entrance",
    focus: "room",
    crateIndex: 0,
    inspectSlug: null,
    inspectFrom: "crate",
    shelfIndex: 0,
    shelfNear: false,
    lastInspectSlug: null,
    inspectPhase: "none",
    hoveredId: null,
    rack: RACK_INITIAL,
    rail: [],
    tv: TV_INITIAL,
    book: BOOK_INITIAL,
    mag: MAG_INITIAL,
    overlay: null,
    cartOpen: false,
    player: { isPlaying: false, trackId: null, title: null, artist: null, album: null },
    discs: [],
    trayOpen: false,
    discFlight: 0,
    pauses: { hidden: false, offscreen: false, video: false },
    contextLost: false,
    renderPaused: false,
    asleep: false,
    sfxMuted: false,
    haptics: true,
    swipeTarget: null,
    outNow: "waiting",
    announcement: { text: "", key: 0 },
    cashier: { status: "off", bubble: false, line: CASHIER_LINE, busy: false, tapKey: 0 },
    bake: { wanted: true, mode: "live", status: "off", reason: "", liveParts: [], version: 0 },
    debugPose: null,
};

/** The last rail computed, so `rail` keeps its identity until its inputs change */
let railMemo: { merch: RoomRackResponse | null; filter: RackFilter; sort: RackSort; rail: RoomGarment[] } = {
    merch: null,
    filter: "All",
    sort: "collection",
    rail: [],
};

function railFor(merch: RoomRackResponse | null, filter: RackFilter, sort: RackSort): RoomGarment[] {
    if (railMemo.merch !== merch || railMemo.filter !== filter || railMemo.sort !== sort) {
        railMemo = { merch, filter, sort, rail: merch ? railGarments(merch.garments, filter, sort) : [] };
    }
    return railMemo.rail;
}

function focusFor(state: Data): FocusMode {
    if (state.inspectSlug) return "inspect";
    switch (state.station) {
        case "crate":
            return "crate";
        case "shelf":
            return "shelf";
        case "stereo":
            return "stereo";
        case "rack":
        case "accessories":
            return state.rack.productId !== null && state.rack.phase === "closeup" ? "garment" : state.station === "rack" ? "rack" : "room";
        case "dvd":
            return "tower";
        case "tv":
            return "tv";
        case "table":
            return state.book.open ? "book" : state.mag.open ? "mag" : "room";
        default:
            return "room";
    }
}

/** Recompute the derived fields after any write */
function derive<T extends Data>(state: T): T {
    const focus = focusFor(state);
    const renderPaused =
        state.pauses.hidden || state.pauses.offscreen || state.pauses.video || state.cartOpen || state.overlay !== null || state.contextLost;
    const rail = railFor(state.merch, state.rack.filter, state.rack.sort);
    // The close-up belongs to New releases: any move to another station (goTo, a pick from the room map, a deep link) ends it
    const shelfNear = state.shelfNear && state.station === "shelf";
    return state.focus === focus && state.renderPaused === renderPaused && state.rail === rail && state.shelfNear === shelfNear
        ? state
        : { ...state, focus, renderPaused, rail, shelfNear };
}

function readStorage(key: string): string | null {
    try {
        return localStorage.getItem(key);
    } catch {
        return null;
    }
}

function writeStorage(key: string, value: string): void {
    try {
        localStorage.setItem(key, value);
    } catch {
        /* private mode: the preference just doesn't stick */
    }
}

function readSession(key: string): string | null {
    try {
        return sessionStorage.getItem(key);
    } catch {
        return null;
    }
}

function writeSession(key: string, value: string): void {
    try {
        sessionStorage.setItem(key, value);
    } catch {
        /* private mode: it may show again on the next load */
    }
}

/** The release the out-now toast is for: the counter display's first, the newest */
export function outNowSlug(items: ReadonlyArray<CrateItem>): string | null {
    return newReleases(items)[0]?.item.slug ?? null;
}

function readDiscs(): string[] {
    try {
        const parsed: unknown = JSON.parse(readStorage(DISCS_KEY) ?? "[]");
        return Array.isArray(parsed) ? parsed.filter((name): name is string => typeof name === "string").slice(0, 3) : [];
    } catch {
        return [];
    }
}

/** The view a station shows in the URL */
export function viewForStation(station: StationId): RoomView | null {
    return station === "overview" || station === "entrance" ? null : station;
}

/**
 * A colour and size that exist for the product: the ones asked for where they do, else the
 * defaults (the cutout's colour, the first size in stock)
 */
function selectionFor(item: RoomMerch, color: string | null, size: string | null): { color: string | null; size: string | null } {
    const fallback = defaultSelection(item);
    const chosen = color && item.colours.some((c) => c.name === color) ? color : fallback.color;
    const sizes = sizesForColor(item.variants, chosen);
    const kept = size && sizes.some((option) => option.size === size) ? size : null;
    return { color: chosen, size: kept ?? (sizes.find((option) => option.available) ?? sizes[0])?.size ?? null };
}

/** What a station change leaves of the M2 zones: each zone's state survives only at its own stations */
function leaveZones(state: Data, station: StationId): Pick<Data, "rack" | "tv" | "book" | "mag" | "pauses"> {
    const atRack = station === "rack" || station === "accessories";
    const atTv = station === "tv" || station === "dvd";
    const rack =
        atRack && station === state.station
            ? state.rack
            : { ...state.rack, productId: null, color: null, size: null, phase: "browse" as const, side: "front" as const };
    const tv = atTv
        ? station === "tv"
            ? state.tv
            : { ...state.tv, playing: false, bigScreen: false }
        : { ...state.tv, videoId: null, playing: false, bigScreen: false };
    const atTable = station === "table";
    return {
        rack,
        tv,
        book: atTable ? state.book : { open: false, spread: 0 },
        mag: atTable ? state.mag : { open: false, spread: 0, readerOpen: false },
        pauses: tv.playing ? state.pauses : { ...state.pauses, video: false },
    };
}

export const useRoomStore = create<RoomState>()((rawSet, get) => {
    const set = (patch: Partial<Data> | ((state: RoomState) => Partial<Data>)) =>
        rawSet((state) => derive({ ...state, ...(typeof patch === "function" ? patch(state) : patch) }));

    const patchRack = (patch: Partial<RackState>) => set((state) => ({ rack: { ...state.rack, ...patch }, asleep: false }));
    const patchTv = (patch: Partial<TvState>) => set((state) => ({ tv: { ...state.tv, ...patch }, asleep: false }));

    return {
        ...INITIAL,

        init: (setup) => {
            const { route, videos, bake, ...rest } = setup;
            set({
                ...INITIAL,
                ...rest,
                bake: bake
                    ? { wanted: true, mode: "baked", status: "loading", reason: "", liveParts: [], version: 0 }
                    : { wanted: false, mode: "live", status: "off", reason: "?bake=0", liveParts: [], version: 0 },
                tapeTracklists: setup.tapeTracklists ?? {},
                magazine: buildMagazine({ tracks: setup.tracks }),
                videos: videos ?? [],
                sfxMuted: readStorage(SFX_KEY) === "0",
                haptics: readStorage(HAPTICS_KEY) !== "0",
                discs: readDiscs(),
                outNow: (() => {
                    const slug = outNowSlug(setup.items);
                    return !slug || readSession(OUT_NOW_KEY) === slug ? "done" : "waiting";
                })(),
            });
            // A deep link starts at its zone; a plain visit waits at the shutter for enter()
            if (route.view) get().applyRoute(route);
        },

        enter: () => {
            const state = get();
            if (state.station !== "entrance") return;
            const width = typeof window === "undefined" ? 1440 : window.innerWidth;
            const height = typeof window === "undefined" ? 900 : window.innerHeight;
            state.goTo(startStation(state.isPhone, width, height));
        },

        reset: () => set({ ...INITIAL }),

        goTo: (station) =>
            set((state) => ({
                station,
                // Arriving at New releases is always the counter shot
                shelfNear: false,
                inspectSlug: null,
                lastInspectSlug: state.inspectSlug ?? state.lastInspectSlug,
                inspectPhase: "none",
                hoveredId: null,
                swipeTarget: null,
                asleep: false,
                ...leaveZones(state, station),
            })),

        stepStation: (delta) => {
            const state = get();
            if (state.station === "entrance" || delta === 0) return;
            state.goTo(ringNeighbour(state.station, delta));
        },

        browseCrate: (index) => set((state) => ({ crateIndex: clampIndex(index, state.items.length), asleep: false })),

        stepCrate: (delta) => {
            const { crateIndex, items } = get();
            const next = clampIndex(crateIndex + delta, items.length);
            if (next !== crateIndex) get().browseCrate(next);
        },

        jumpToSection: (section) => {
            const found = crateSections(get().items).find((entry) => entry.id === section);
            if (found) get().browseCrate(found.start);
        },

        // The crate and the display each fly only what was lifted from them (inspectFrom), so a
        // change of place hands over in one write: the old one's hero flies home as the new one lifts
        inspect: (slug, from = "crate") =>
            set((state) => {
                const index = state.items.findIndex((item) => item.slug === slug);
                if (index < 0) return {};
                const shelfIndex = from === "shelf" ? newReleaseIndex(state.items, slug) : -1;
                const source: InspectSource = shelfIndex >= 0 ? "shelf" : "crate";
                // Already in hand from the same place: the hero isn't re-lifted, so its phase must stay where it is
                if (state.inspectSlug === slug && state.inspectFrom === source) return { station: source, asleep: false };
                return {
                    ...leaveZones(state, source),
                    station: source,
                    // An item lifted off the stand is seen from the close-up (a phone's shot for it, as before)
                    ...(source === "shelf" ? { shelfIndex, shelfNear: true } : { crateIndex: index }),
                    inspectSlug: slug,
                    inspectFrom: source,
                    lastInspectSlug: slug,
                    // Reduced motion shows the case already open
                    inspectPhase: state.reducedMotion ? "open" : "lifting",
                    asleep: false,
                };
            }),

        stepShelf: (delta) => {
            const state = get();
            const shelf = selectNewReleases(state);
            if (shelf.length === 0) return;
            const next = clampIndex(state.shelfIndex + delta, shelf.length);
            const hoveredId = newReleaseHoverId(shelf[next].item.slug);
            if (next !== state.shelfIndex || state.hoveredId !== hoveredId) set({ shelfIndex: next, hoveredId, asleep: false });
        },

        pointShelf: (index) => {
            const state = get();
            const entry = selectNewReleases(state)[index];
            if (!entry) return;
            const hoveredId = newReleaseHoverId(entry.item.slug);
            if (index !== state.shelfIndex || state.hoveredId !== hoveredId) set({ shelfIndex: index, hoveredId });
        },

        stepIntoShelf: () => {
            const state = get();
            if (state.station === "shelf" && !state.shelfNear) set({ shelfNear: true, hoveredId: null, asleep: false });
        },

        setInspectPhase: (phase) => set((state) => (state.inspectSlug ? { inspectPhase: phase } : {})),

        closeInspect: () => set({ inspectSlug: null, inspectPhase: "none" }),

        /**
         * One level up: a lifted crate item back into the crate; a garment close up back to
         * turned (on the rail) and a turned one back on the rail; the big screen back to the TV,
         * a playing video stopped, a selected case put back; the magazine reader closed, then
         * the magazine or the book put down; a phone's close-up of the new releases back out to
         * the counter shot; any zone back to the overview
         */
        back: () => {
            const state = get();
            if (state.inspectSlug) {
                state.closeInspect();
                return true;
            }
            if ((state.station === "rack" || state.station === "accessories") && state.rack.productId !== null) {
                if (state.rack.phase === "closeup" && state.station === "rack") patchRack({ phase: "turned", side: "front" });
                else patchRack({ productId: null, color: null, size: null, phase: "browse", side: "front" });
                return true;
            }
            if (state.station === "tv" || state.station === "dvd") {
                if (state.tv.bigScreen) {
                    state.setBigScreen(false);
                    return true;
                }
                if (state.tv.playing) {
                    state.stopVideo();
                    return true;
                }
                if (state.tv.videoId) {
                    state.selectVideo(null);
                    return true;
                }
            }
            if (state.station === "table") {
                if (state.mag.readerOpen) {
                    state.setMagReader(false);
                    return true;
                }
                if (state.mag.open) {
                    state.closeMagazine();
                    return true;
                }
                if (state.book.open) {
                    state.closeBook();
                    return true;
                }
            }
            if (selectSubShot(state) === "shelf-near") {
                set({ shelfNear: false, hoveredId: null, asleep: false });
                return true;
            }
            if (state.station !== "overview" && state.station !== "entrance") {
                state.goTo("overview");
                return true;
            }
            return false;
        },

        applyRoute: (route) => {
            const state = get();
            const station = stationForView(route.view);
            if ((route.view === "crate" || route.view === "shelf") && route.item) {
                const item = crateItemBySlug(state.items, route.item);
                if (item) {
                    state.inspect(item.slug, route.view);
                    return;
                }
            }
            // Back at New releases from an item lifted off the stand: put it down where the visitor stands
            // (a phone stays in its close-up), as the room's own Back does
            if (station === "shelf" && state.station === "shelf" && state.inspectSlug) state.closeInspect();
            else if (state.inspectSlug || state.station !== station) state.goTo(station);
            const now = get();
            switch (route.view) {
                case "rack":
                case "accessories": {
                    const id = route.product ? Number(route.product) : null;
                    if (id === null) {
                        if (now.rack.productId !== null) patchRack({ productId: null, color: null, size: null, phase: "browse", side: "front" });
                    } else if (id !== now.rack.productId || (route.color && route.color !== now.rack.color)) {
                        // The data may not be in yet: setMerch drops a product it doesn't have
                        now.pickProduct(id, { closeup: true, color: route.color ?? null });
                    }
                    return;
                }
                case "tv":
                case "dvd": {
                    const id = route.v ?? null;
                    if (id !== now.tv.videoId) patchTv({ videoId: id, playing: false, bigScreen: false });
                    return;
                }
                case "book":
                    now.openBook(route.page ?? 1);
                    return;
                case "mag": {
                    // ?who= takes a feature's slug or its short name (shadow, oso, loaf)
                    const who = resolveWho(now.magazine, route.who);
                    const spread = who ? articleSpread(now.magazine, who) : route.who ? 0 : (route.page ?? 0);
                    now.openMagazine({ spread: spread >= 0 ? spread : 0 });
                    return;
                }
                case "table":
                    if (now.book.open) now.closeBook();
                    if (now.mag.open) now.closeMagazine();
                    return;
                default:
                    return;
            }
        },

        setHovered: (hoveredId) => {
            if (get().hoveredId !== hoveredId) set({ hoveredId });
        },

        openOverlay: (overlay) => set({ overlay }),
        closeOverlay: () => set({ overlay: null }),
        setCartOpen: (cartOpen) => set({ cartOpen }),

        setPlayer: (detail) =>
            set({
                player: {
                    isPlaying: detail.isPlaying,
                    trackId: detail.trackId,
                    title: detail.title,
                    artist: detail.artist,
                    album: detail.album,
                },
            }),

        playItem: (slug, options = {}) => {
            const state = get();
            const item = crateItemBySlug(state.items, slug);
            if (!item) return false;
            const songs = tracksFor(item, state.tracks);
            const trackId = options.trackId ?? songs[0]?.id;
            if (!trackId || !songs.some((song) => song.id === trackId)) return false;
            playTrack(trackId);
            const album = item.albumName ?? item.title;
            const discs = [album, ...state.discs.filter((name) => name !== album)].slice(0, 3);
            writeStorage(DISCS_KEY, JSON.stringify(discs));
            set((current) => ({
                discs,
                discFlight: options.flyDisc === false ? current.discFlight : current.discFlight + 1,
            }));
            return true;
        },

        setTrayOpen: (trayOpen) => set({ trayOpen }),

        // ── Rack and accessory wall ───────────────────────────────

        setMerch: (merch, merchStatus) =>
            set((state) => {
                const picked = state.rack.productId;
                if (picked === null || !merch) return { merch, merchStatus };
                const item = merchById(merch, picked);
                // A product picked before the data came (a deep link) that isn't there is let go
                if (!item) return { merch, merchStatus, rack: { ...state.rack, productId: null, color: null, size: null, phase: "browse" } };
                // …and one that is gets its real colour and size, its place on the rail, and its own station
                const station: StationId = item.kind === "accessory" ? "accessories" : "rack";
                const filter = item.kind === "garment" && filterGarments([item], state.rack.filter).length === 0 ? "All" : state.rack.filter;
                const index = railFor(merch, filter, state.rack.sort).findIndex((garment) => garment.id === picked);
                return {
                    merch,
                    merchStatus,
                    station: state.station === "rack" || state.station === "accessories" ? station : state.station,
                    rack: {
                        ...state.rack,
                        ...selectionFor(item, state.rack.color, state.rack.size),
                        filter,
                        phase: station === "accessories" && state.rack.phase === "turned" ? "closeup" : state.rack.phase,
                        browseIndex: index >= 0 ? index : state.rack.browseIndex,
                    },
                };
            }),

        browseRack: (index) =>
            set((state) => {
                const browseIndex = clampIndex(index, state.rail.length);
                const turnedBack = state.rack.phase === "turned" ? { productId: null, color: null, size: null, phase: "browse" as const } : {};
                return { rack: { ...state.rack, ...turnedBack, browseIndex }, asleep: false };
            }),

        stepRack: (delta) => {
            const { rack, rail } = get();
            const next = clampIndex(rack.browseIndex + delta, rail.length);
            if (next !== rack.browseIndex || rack.phase === "turned") get().browseRack(next);
        },

        pickProduct: (id, options = {}) =>
            set((state) => {
                const item = merchById(state.merch, id);
                const onWall = item ? item.kind === "accessory" : state.station === "accessories";
                const station: StationId = onWall ? "accessories" : "rack";
                // Not on the rail under the current filter (picked from the room map): show everything
                const filter = item?.kind === "garment" && filterGarments([item], state.rack.filter).length === 0 ? "All" : state.rack.filter;
                const railIndex = railFor(state.merch, filter, state.rack.sort).findIndex((garment) => garment.id === id);
                const selection = item ? selectionFor(item, options.color ?? null, options.size ?? null) : { color: options.color ?? null, size: options.size ?? null };
                return {
                    ...(state.station === station && !state.inspectSlug ? {} : leaveZones(state, station)),
                    station,
                    inspectSlug: null,
                    inspectPhase: "none",
                    rack: {
                        ...state.rack,
                        ...selection,
                        productId: id,
                        filter,
                        phase: onWall || options.closeup ? "closeup" : "turned",
                        side: "front",
                        browseIndex: railIndex >= 0 ? railIndex : state.rack.browseIndex,
                    },
                    asleep: false,
                };
            }),

        setRackPhase: (phase) =>
            set((state) => {
                if (state.rack.productId === null) return {};
                // The wall has no "turned": it goes straight between the wall and the card
                const next = state.station === "accessories" && phase === "turned" ? "browse" : phase;
                if (next === "browse") return { rack: { ...state.rack, productId: null, color: null, size: null, phase: "browse", side: "front" } };
                return { rack: { ...state.rack, phase: next, side: next === "closeup" ? state.rack.side : "front" }, asleep: false };
            }),

        setRackColor: (color) => {
            const { rack, merch } = get();
            const item = merchById(merch, rack.productId);
            if (!item || !item.colours.some((c) => c.name === color)) return;
            patchRack(selectionFor(item, color, rack.size));
        },

        setRackSize: (size) => {
            const { rack, merch } = get();
            const item = merchById(merch, rack.productId);
            if (item && !item.variants.some((v) => v.size === size && (!rack.color || v.color === rack.color))) return;
            patchRack({ size });
        },

        setRackSide: (side) => patchRack({ side }),

        setRackFilter: (filter) =>
            set((state) => {
                const rail = railFor(state.merch, filter, state.rack.sort);
                const stillThere = state.rack.productId === null || state.station !== "rack" || rail.some((g) => g.id === state.rack.productId);
                const browseIndex = Math.max(0, Math.min(state.rack.browseIndex, rail.length - 1));
                const rack: RackState = stillThere
                    ? { ...state.rack, filter, browseIndex }
                    : { ...state.rack, filter, browseIndex: 0, productId: null, color: null, size: null, phase: "browse", side: "front" };
                return { rack, asleep: false };
            }),

        setRackSort: (sort) =>
            set((state) => {
                const rail = railFor(state.merch, state.rack.filter, sort);
                const picked = state.rack.productId === null ? -1 : rail.findIndex((g) => g.id === state.rack.productId);
                return { rack: { ...state.rack, sort, browseIndex: picked >= 0 ? picked : 0 }, asleep: false };
            }),

        // ── DVD tower and TV ──────────────────────────────────────

        setVideos: (videos, videosStatus) =>
            set((state) => {
                // A deep-linked id that isn't on the full shelf is put back
                const lost = videosStatus === "ready" && state.tv.videoId !== null && !videoById(videos, state.tv.videoId);
                return lost
                    ? { videos, videosStatus, tv: { ...state.tv, videoId: null, playing: false, bigScreen: false }, pauses: { ...state.pauses, video: false } }
                    : { videos, videosStatus };
            }),

        selectVideo: (id) =>
            set((state) => {
                if (id !== null && !videoById(state.videos, id)) return {};
                const station: StationId = state.station === "tv" || state.station === "dvd" ? state.station : "dvd";
                return {
                    ...(state.station === station && !state.inspectSlug ? {} : leaveZones(state, station)),
                    station,
                    inspectSlug: null,
                    inspectPhase: "none",
                    tv: { ...state.tv, videoId: id, playing: false, bigScreen: false },
                    pauses: { ...state.pauses, video: false },
                    asleep: false,
                };
            }),

        playVideo: (id) => {
            const state = get();
            const video = videoById(state.videos, id ?? state.tv.videoId);
            if (!video) return false;
            startVideoAudio(video.youtubeId, video.title);
            set((current) => ({
                ...(current.station === "tv" && !current.inspectSlug ? {} : leaveZones(current, "tv")),
                station: "tv",
                inspectSlug: null,
                inspectPhase: "none",
                tv: { ...current.tv, videoId: video.youtubeId, playing: true },
                asleep: false,
            }));
            return true;
        },

        stopVideo: () => set((state) => ({ tv: { ...state.tv, playing: false, bigScreen: false }, pauses: { ...state.pauses, video: false } })),

        setBigScreen: (bigScreen) => set((state) => (state.tv.playing || !bigScreen ? { tv: { ...state.tv, bigScreen } } : {})),

        turnTower: (delta) => set((state) => ({ tv: { ...state.tv, towerTurn: state.tv.towerTurn + Math.round(delta) }, asleep: false })),

        setTowerTurn: (towerTurn) => patchTv({ towerTurn: Math.round(towerTurn) }),

        setVideoFilter: (filter) => patchTv({ filter }),

        // ── Black book ────────────────────────────────────────────

        openBook: (spread) =>
            set((state) => {
                const target = clampBookSpread(state.blackbook, spread ?? (state.book.spread > 0 ? state.book.spread : 1));
                return {
                    ...(state.station === "table" && !state.inspectSlug ? {} : leaveZones(state, "table")),
                    station: "table",
                    inspectSlug: null,
                    inspectPhase: "none",
                    book: { open: true, spread: target },
                    mag: MAG_INITIAL,
                    asleep: false,
                };
            }),

        closeBook: () => set({ book: BOOK_INITIAL }),

        setBookSpread: (spread) => {
            const state = get();
            if (!state.book.open) {
                state.openBook(spread);
                return;
            }
            const next = clampBookSpread(state.blackbook, spread);
            if (next !== state.book.spread) set({ book: { open: true, spread: next }, asleep: false });
        },

        turnBookPage: (delta) => get().setBookSpread(get().book.spread + Math.sign(delta)),

        // ── Magazine ──────────────────────────────────────────────

        openMagazine: (options = {}) =>
            set((state) => {
                const fromArticle = options.article ? articleSpread(state.magazine, options.article) : -1;
                const last = state.magazine.spreads.length - 1;
                const spread = Math.max(0, Math.min(last, fromArticle >= 0 ? fromArticle : (options.spread ?? state.mag.spread)));
                return {
                    ...(state.station === "table" && !state.inspectSlug ? {} : leaveZones(state, "table")),
                    station: "table",
                    inspectSlug: null,
                    inspectPhase: "none",
                    mag: { open: true, spread, readerOpen: options.reader ?? state.mag.readerOpen },
                    book: BOOK_INITIAL,
                    asleep: false,
                };
            }),

        closeMagazine: () => set({ mag: MAG_INITIAL }),

        setMagSpread: (spread) => {
            const state = get();
            const last = state.magazine.spreads.length - 1;
            const next = Math.max(0, Math.min(last, Math.round(spread)));
            if (!state.mag.open) state.openMagazine({ spread: next });
            else if (next !== state.mag.spread) set({ mag: { ...state.mag, spread: next }, asleep: false });
        },

        turnMagPage: (delta) => get().setMagSpread(get().mag.spread + Math.sign(delta)),

        setMagReader: (readerOpen) => {
            const state = get();
            if (readerOpen && !state.mag.open) state.openMagazine({ reader: true });
            else set({ mag: { ...state.mag, readerOpen } });
        },

        setPaused: (reason, paused) =>
            set((state) => (state.pauses[reason] === paused ? {} : { pauses: { ...state.pauses, [reason]: paused } })),

        setContextLost: (contextLost) => set({ contextLost }),
        setAsleep: (asleep) => {
            if (get().asleep !== asleep) set({ asleep });
        },
        setIntroDone: () => set({ introDone: true }),
        setLoadProgress: (progress) => set({ loadProgress: Math.min(1, Math.max(0, progress)) }),
        setReady: () => set({ ready: true, loadProgress: 1 }),
        setTier: (tier, tierReason) => set({ tier, tierReason }),
        setQuality: (quality) => set({ quality }),
        setPortrait: (portrait) => {
            if (get().portrait !== portrait) set({ portrait });
        },
        setReducedMotion: (reducedMotion) => set({ reducedMotion }),

        toggleSfx: () => {
            const sfxMuted = !get().sfxMuted;
            writeStorage(SFX_KEY, sfxMuted ? "0" : "1");
            set({ sfxMuted });
        },

        setHaptics: (haptics) => {
            writeStorage(HAPTICS_KEY, haptics ? "1" : "0");
            set({ haptics });
        },

        setSwipeTarget: (swipeTarget) => {
            if (get().swipeTarget !== swipeTarget) set({ swipeTarget });
        },

        showOutNow: () => {
            const state = get();
            const slug = outNowSlug(state.items);
            if (state.outNow !== "waiting" || !slug) return;
            writeSession(OUT_NOW_KEY, slug);
            set({ outNow: "showing" });
        },

        dismissOutNow: () => {
            if (get().outNow !== "done") set({ outNow: "done" });
        },

        announce: (text) => set((state) => ({ announcement: { text, key: state.announcement.key + 1 } })),

        setBakeStatus: (status, reason) => {
            const { bake } = get();
            if (bake.mode !== "baked") return;
            if (bake.status === status && (reason === undefined || reason === bake.reason)) return;
            set({ bake: { ...bake, status, reason: reason ?? bake.reason } });
        },
        fallBackToLive: (reason) => {
            const { bake } = get();
            if (bake.mode === "live") return;
            console.warn("[room] baked lighting off:", reason);
            set({ bake: { ...bake, mode: "live", status: "failed", reason } });
        },
        setBakePartLive: (name) => {
            const { bake } = get();
            if (bake.liveParts.includes(name)) return;
            set({ bake: { ...bake, liveParts: [...bake.liveParts, name] } });
        },
        bumpBakeVersion: () => set((state) => ({ bake: { ...state.bake, version: state.bake.version + 1 } })),
        setDebugPose: (debugPose) => set({ debugPose }),

        setCashierStatus: (status) => {
            const { cashier } = get();
            if (cashier.status !== status) set({ cashier: { ...cashier, status, bubble: status === "ready" ? cashier.bubble : false, busy: status === "ready" ? cashier.busy : false } });
        },
        tapCashier: () => set((state) => (state.cashier.status === "ready" ? { cashier: { ...state.cashier, tapKey: state.cashier.tapKey + 1 }, asleep: false } : {})),
        cashierSpeak: (text = CASHIER_LINE, announce = true) =>
            set((state) => ({
                cashier: { ...state.cashier, bubble: true, line: text },
                // Only the counter line is read out, and always in the same words
                ...(announce ? { announcement: { text: text === CASHIER_LINE ? CASHIER_ANNOUNCEMENT : `${CASHIER_LABEL}: "${text}"`, key: state.announcement.key + 1 } } : {}),
            })),
        hushCashier: () => {
            const { cashier } = get();
            if (cashier.bubble) set({ cashier: { ...cashier, bubble: false } });
        },
        setCashierBusy: (busy) => {
            const { cashier } = get();
            if (cashier.busy !== busy) set({ cashier: { ...cashier, busy } });
        },
    };
});

// ── Selectors ──────────────────────────────────────────────────────────────────

/** The baked lighting is drawn (not ?bake=0, not fallen back) */
export const selectBaked = (state: RoomState) => state.bake.mode === "baked";

/**
 * The bake as the film-look decision sees it: baked, or wanted and the room not open yet. A
 * fallback during the first load (a slow first frame) must not flip the film look, which
 * rebuilds the canvas (a new context, a new Readiness) while the gate's clock runs; once the
 * room is open the decision follows the real mode, as a Quality-menu switch would.
 */
export const selectFilmBaked = (state: RoomState) => state.bake.mode === "baked" || (state.bake.wanted && !state.ready);

/** A replaced part draws from the glb: baked, and not one of the parts sent back to live */
export const selectBakedPart = (name: string) => (state: RoomState) => state.bake.mode === "baked" && !state.bake.liveParts.includes(name);

/** The deep link for where the visitor is now */
export function selectRoute(state: RoomState): RoomRoute {
    const view = viewForStation(state.station);
    if (!view) return { view: null };
    switch (view) {
        case "crate":
        case "shelf":
            return state.inspectSlug ? { view, item: state.inspectSlug } : { view };
        case "rack":
        case "accessories": {
            const { productId, color } = state.rack;
            if (productId === null) return { view };
            return color ? { view, product: String(productId), color } : { view, product: String(productId) };
        }
        case "tv":
        case "dvd":
            return state.tv.videoId ? { view, v: state.tv.videoId } : { view };
        case "table": {
            if (state.book.open) return state.book.spread > 1 ? { view: "book", page: state.book.spread } : { view: "book" };
            if (state.mag.open) {
                if (state.mag.spread === 0) return { view: "mag" };
                const article = articleAtSpread(state.magazine, state.mag.spread);
                const first = articleSpread(state.magazine, article.slug);
                // An article's first spread is named by the article; a later one by its number
                return first === state.mag.spread ? { view: "mag", who: article.slug } : { view: "mag", page: state.mag.spread };
            }
            return { view };
        }
        default:
            return { view };
    }
}

export function selectInspectItem(state: RoomState): CrateItem | undefined {
    return crateItemBySlug(state.items, state.inspectSlug);
}

/** The last display computed, so the list keeps its identity until the crate changes */
let shelfMemo: { items: ReadonlyArray<CrateItem> | null; list: NewRelease[] } = { items: null, list: [] };

/** The new-release display on the counter, top shelf first (lib/room/catalog newReleases) */
export function selectNewReleases(state: Pick<RoomState, "items">): NewRelease[] {
    if (shelfMemo.items !== state.items) shelfMemo = { items: state.items, list: newReleases(state.items) };
    return shelfMemo.list;
}

/** store.hoveredId for an item on the counter display (pointer over it, or the arrow keys on it) */
export function newReleaseHoverId(slug: string): string {
    return `release:${slug}`;
}

/** The product picked on the rail or the wall, once the data has it */
export function selectPickedMerch(state: RoomState): RoomMerch | undefined {
    return merchById(state.merch, state.rack.productId);
}

/** The video pulled out of the tower or on the TV */
export function selectVideo(state: RoomState): RoomVideo | undefined {
    return videoById(state.videos, state.tv.videoId);
}

/** The closer shot inside the current zone, if any (CameraRig aims at it) */
export function selectSubShot(state: RoomState): SubShot | null {
    switch (state.station) {
        case "tv":
            return state.tv.playing ? "tv-watch" : null;
        case "table":
            return state.book.open ? "book" : state.mag.open ? "mag" : null;
        case "rack":
            if (state.rack.productId === null) return null;
            return state.rack.phase === "closeup" ? "rack-closeup" : state.rack.phase === "turned" ? "rack-turned" : null;
        case "shelf":
            return shelfSubShot(state.shelfNear, state.isPhone, state.portrait);
        default:
            return null;
    }
}

/**
 * A portrait phone at the counter shot (New releases before stepping in): the stand is about a
 * third of the screen wide, too small to pick a release from, so a tap on it steps in to the
 * close-up (scene/NewReleaseDisplay) instead of lifting one
 */
export function selectShelfWide(state: RoomState): boolean {
    return shelfIsWide(state.station, state.shelfNear, state.isPhone, state.portrait) && state.inspectSlug === null;
}

/**
 * What CameraRig asks lib/room/stations zoneShot for at a zone; null at the shutter and the
 * overview. The rack's camera no longer trucks along the rail (the row slides past it,
 * lib/room/garment-rail), so no rail position is sent: a browse step must not re-aim the camera
 */
export function selectShotRequest(state: RoomState): ShotRequest | null {
    if (state.station === "overview" || state.station === "entrance") return null;
    return { station: state.station as ZoneId, sub: selectSubShot(state) };
}

/** The stage's touch-action: a held item, a garment close up and an open book take every direction */
export function selectTouchAction(state: RoomState): "none" | "pan-y" {
    // The home page is only the room (nothing scrolls under it), so the scene keeps every
    // swipe: no page bounce or pull-to-refresh while flipping the crate or sliding the rack
    void state;
    return "none";
}

// ── Who owns a drag on the room (the one rule the swipes and the zones' own drags share) ──

/**
 * What a one-finger drag on the room does right now:
 *  - `sideways`: "stations" walks the ring (StationSwipe: the camera follows the finger, past
 *    22% of the screen or a flick it walks there); "zone" leaves it to the zone's own drag
 *    (flipping the crate, turning a held item, sliding the rack's rail, turning a garment, the
 *    DVD tower, turning the book's or the magazine's pages), so there the dock changes
 *    station; "none" while nothing should move (the shutter, a dialog, a video playing)
 *  - `down`: a swipe down goes Back (store.back). Not where the zone's drag uses up and down
 *    too (a held item tilts, a page peels), nor at the overview, which has nowhere to go back to
 * The zones' gesture handlers check the same focus modes when a drag starts, so a drag is
 * never claimed by both.
 */
export interface DragOwner {
    sideways: "stations" | "zone" | "none";
    down: boolean;
}

const ZONE_DRAGS: ReadonlySet<FocusMode> = new Set<FocusMode>(["crate", "inspect", "rack", "garment", "tower", "book", "mag"]);
const VERTICAL_DRAGS: ReadonlySet<FocusMode> = new Set<FocusMode>(["inspect", "book", "mag"]);

export function selectDragOwner(state: RoomState): DragOwner {
    const blocked = !state.ready || !state.introDone || state.station === "entrance" || state.overlay !== null || state.cartOpen || state.renderPaused;
    if (blocked || (state.station === "tv" && state.tv.playing)) return { sideways: "none", down: false };
    const down = state.station !== "overview" && !VERTICAL_DRAGS.has(state.focus);
    return { sideways: ZONE_DRAGS.has(state.focus) ? "zone" : "stations", down };
}

/**
 * A swipe between stations in progress, outside the store because it changes on every pointer
 * move: StationSwipe writes it, CameraRig reads it each frame (the camera follows the finger
 * from `from`'s shot toward `to`'s by `progress`) and is told when it moves or ends. The
 * discrete part the HUD shows (which station the sticker names) is store.swipeTarget.
 */
export interface StationDrag {
    active: boolean;
    from: StationId;
    to: ZoneId | null;
    /** 0…1: how far toward `to` the camera should be */
    progress: number;
}

export type StationDragEvent = "move" | "commit" | "cancel";

export const stationDrag: StationDrag = { active: false, from: "overview", to: null, progress: 0 };
const stationDragListeners = new Set<(event: StationDragEvent) => void>();

/** CameraRig listens: "move" asks for a frame, "cancel" springs back to the station, "commit" leaves it to goTo's glide */
export function onStationDrag(listener: (event: StationDragEvent) => void): () => void {
    stationDragListeners.add(listener);
    return () => stationDragListeners.delete(listener);
}

/** The finger moved: follow it from `from` toward `to` (null: back to `from`) */
export function moveStationDrag(from: StationId, to: ZoneId | null, progress: number): void {
    stationDrag.active = true;
    stationDrag.from = from;
    stationDrag.to = to;
    stationDrag.progress = Math.min(1, Math.max(0, progress));
    stationDragListeners.forEach((listener) => listener("move"));
}

/** The finger lifted: walk there (`commit`, then call goTo) or spring back */
export function endStationDrag(commit: boolean): void {
    if (!stationDrag.active) return;
    stationDrag.active = false;
    stationDrag.to = null;
    stationDrag.progress = 0;
    stationDragListeners.forEach((listener) => listener(commit ? "commit" : "cancel"));
}

// ── The out-now toast ──────────────────────────────────────────────────────────

/**
 * Whether the out-now toast is on screen: while it's "showing", at the overview with the room
 * up and nothing over it (no lifted item, panel, sheet, purchase modal or the bag). The zones
 * all open a panel or a sheet, so the overview is the only place it can sit without covering one
 */
export function selectOutNowVisible(state: RoomState): boolean {
    return (
        state.outNow === "showing" &&
        state.ready &&
        state.introDone &&
        state.station === "overview" &&
        state.inspectSlug === null &&
        state.overlay === null &&
        !state.cartOpen &&
        !state.contextLost
    );
}

/**
 * Whether the station has anything animating on its own in view: the flickering tubes and the
 * bulb from the overview (the wall screen's clip asks for its own frames, StereoScreen), the
 * stereo's EQ and LCD, the TV's static or loop (Mid and High; Low's TV shows a still). At the
 * counter display, the rack, the accessory wall and the table (book and magazine included)
 * nothing moves by itself, so the ambient clock stays off there and the room draws only on
 * change.
 */
function ambientStation(state: RoomState): boolean {
    switch (state.station) {
        case "shelf":
        case "rack":
        case "accessories":
        case "table":
            return false;
        case "tv":
        case "dvd":
            return state.tier !== "low";
        default:
            return true;
    }
}

/** Whether ambient loops (flicker, EQ, the TV's static) may animate right now */
export function selectAmbientOn(state: RoomState): boolean {
    return !state.renderPaused && !state.asleep && !state.reducedMotion && state.ready && ambientStation(state);
}

// ── When each M2 panel shows (the HUD skeletons read these; keep them in step with back()) ──

/** The garment card: a product close up on the rail or the wall */
export function selectGarmentPanelOpen(state: RoomState): boolean {
    return (state.station === "rack" || state.station === "accessories") && state.rack.productId !== null && state.rack.phase === "closeup" && state.ready;
}

/** The DVD/TV panel: at the tower or the TV with nothing playing */
export function selectVideoPanelOpen(state: RoomState): boolean {
    return (state.station === "dvd" || state.station === "tv") && !state.tv.playing && state.ready;
}

/** The player on the TV (or the big screen) */
export function selectTvPlayerOpen(state: RoomState): boolean {
    return state.station === "tv" && state.tv.playing && state.tv.videoId !== null && state.ready;
}

/** The black book's controls and captions */
export function selectBookPanelOpen(state: RoomState): boolean {
    return state.station === "table" && state.book.open && state.ready;
}

/** The magazine's controls (and, with mag.readerOpen, the reader) */
export function selectMagazineOpen(state: RoomState): boolean {
    return state.station === "table" && state.mag.open && state.ready;
}

export type RoomSfx = "flip" | "clunk" | "needle";

/** UI sounds, unless the visitor muted them (ui-sfx is already silent under reduced motion) */
export function playRoomSfx(kind: RoomSfx): void {
    if (useRoomStore.getState().sfxMuted) return;
    if (kind === "flip") playCrateFlipSfx();
    else if (kind === "clunk") playVhsClunkSfx();
    else playNeedleDropSfx();
}

/** The device pixel ratio the tier ranges are capped by: the screen's own, or lower on older Androids (store dprCap) */
export function deviceRatio(state: Pick<RoomState, "dprCap">): number {
    const ratio = typeof window === "undefined" ? 1 : window.devicePixelRatio || 1;
    return state.dprCap ? Math.min(ratio, state.dprCap) : ratio;
}
