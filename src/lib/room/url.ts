/**
 * The room's deep links (/?view=crate&item=lost-city) and its on/off switches (?room=1,
 * ?quality=low). The room reads window.location itself and writes with pushState and
 * replaceState; "/" stays the canonical page, so none of these URLs is ever indexed.
 *
 * The gate imports this from the home page's own bundle, so it stays free of the catalogue;
 * where a deep link goes when the room can't run is in ./fallback.ts.
 */

import type { StationId } from "./stations.ts";
import { isQualityChoice, type QualityChoice } from "./tier.ts";

/**
 * What ?view= can name: a zone, or "book" / "mag", the table's black book and magazine held
 * open (both are seen from the table station)
 */
export type RoomView = Exclude<StationId, "entrance" | "overview"> | "book" | "mag";

const VIEWS: ReadonlyArray<RoomView> = ["crate", "shelf", "stereo", "dvd", "tv", "rack", "accessories", "table", "book", "mag"];

/**
 * Views that no longer exist, and where their old links land now: the counter's zone became
 * the new-release display standing on it
 */
const RENAMED_VIEWS: Readonly<Record<string, RoomView>> = { counter: "shelf" };

/**
 * Where the visitor is in the room. `view: null` is the overview.
 *  - crate/shelf: `item`, a crate item's slug (lifted out of the crate, or off the counter display)
 *  - rack/accessories: `product`, a Printful sync product id (picked), and its `color`
 *  - tv/dvd: `v`, a YouTube id (the case pulled out, or on the TV)
 *  - book: `page`, the open spread from 1 (absent = the first spread)
 *  - mag: `who`, the article open (a crew member's slug for their feature), or `page`, a spread from 1
 */
export interface RoomRoute {
    view: RoomView | null;
    /** A crate item's slug, lifted out of the crate or off the counter's new-release display */
    item?: string;
    /** A Printful sync product id on the rack or the accessory wall */
    product?: string;
    /** The product's colour, as Printful names it */
    color?: string;
    /** A YouTube id on the TV or the DVD tower */
    v?: string;
    /** A black book or magazine spread, from 1 */
    page?: number;
    /** The magazine article: "shadow-the-great", "oso-dope", "loaf-muzik", "press" … */
    who?: string;
}

const ROUTE_KEYS = ["view", "item", "product", "color", "v", "page", "who"] as const;

const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;
const YOUTUBE_ID = /^[\w-]{6,20}$/;
const PRODUCT_ID = /^\d{1,12}$/;
const COLOR = /^[\w .'/-]{1,40}$/;

export const OVERVIEW: RoomRoute = { view: null };

/** A YouTube video id as the room accepts it in ?v= */
export function isYouTubeId(value: unknown): value is string {
    return typeof value === "string" && YOUTUBE_ID.test(value);
}

export function isRoomView(value: unknown): value is RoomView {
    return typeof value === "string" && (VIEWS as ReadonlyArray<string>).includes(value);
}

/** The camera station a view is seen from */
export function stationForView(view: RoomView | null): StationId {
    if (view === null) return "overview";
    if (view === "book" || view === "mag") return "table";
    return view;
}

type RouteParam = Exclude<(typeof ROUTE_KEYS)[number], "view">;

/** Which parameters each view reads; any other is dropped */
export const VIEW_PARAMS: Record<RoomView, ReadonlyArray<RouteParam>> = {
    crate: ["item"],
    shelf: ["item"],
    stereo: [],
    rack: ["product", "color"],
    accessories: ["product", "color"],
    tv: ["v"],
    dvd: ["v"],
    table: [],
    book: ["page"],
    mag: ["who", "page"],
};

/** The route in a query string; anything malformed, or not for its view, is dropped rather than trusted */
export function parseRoomUrl(search: string): RoomRoute {
    const params = new URLSearchParams(search);
    const asked = params.get("view");
    const view = asked !== null && Object.hasOwn(RENAMED_VIEWS, asked) ? RENAMED_VIEWS[asked] : asked;
    if (!isRoomView(view)) return { view: null };

    const wanted = VIEW_PARAMS[view];
    const route: RoomRoute = { view };
    const item = params.get("item");
    if (wanted.includes("item") && item && SLUG.test(item)) route.item = item;
    const product = params.get("product");
    if (wanted.includes("product") && product && PRODUCT_ID.test(product)) route.product = product;
    const color = params.get("color");
    // A colour only means something on a product
    if (wanted.includes("color") && route.product && color && COLOR.test(color)) route.color = color;
    const v = params.get("v");
    if (wanted.includes("v") && v && YOUTUBE_ID.test(v)) route.v = v;
    const page = Number(params.get("page"));
    if (wanted.includes("page") && Number.isInteger(page) && page >= 1 && page <= 999) route.page = page;
    const who = params.get("who");
    if (wanted.includes("who") && who && SLUG.test(who)) route.who = who;
    return route;
}

/**
 * The query string for a route, keeping every other parameter already there (?room=1,
 * ?quality=, tracking tags). Returns "" or a string starting with "?".
 */
export function serializeRoomUrl(route: RoomRoute, currentSearch = ""): string {
    const params = new URLSearchParams(currentSearch);
    for (const key of ROUTE_KEYS) params.delete(key);
    if (route.view) {
        params.set("view", route.view);
        if (route.item) params.set("item", route.item);
        if (route.product) params.set("product", route.product);
        if (route.color) params.set("color", route.color);
        if (route.v) params.set("v", route.v);
        if (route.page) params.set("page", String(route.page));
        if (route.who) params.set("who", route.who);
    }
    const query = params.toString();
    return query ? `?${query}` : "";
}

export function sameRoute(a: RoomRoute, b: RoomRoute): boolean {
    return ROUTE_KEYS.every((key) => (a[key] ?? null) === (b[key] ?? null));
}

/**
 * One level up: an open item back to its zone, the open book or magazine back to the table,
 * a zone back to the overview; null at the overview
 */
export function parentRoute(route: RoomRoute): RoomRoute | null {
    if (!route.view) return null;
    if (route.view === "book" || route.view === "mag") return { view: "table" };
    if (route.item || route.product || route.v || route.page || route.who) return { view: route.view };
    return { view: null };
}

/** The keys that pick a thing; the others (page, color, who) only say where you are in it */
const THING_KEYS = ["view", "item", "product", "v"] as const;

/**
 * A move within the same thing: a page turned in the book or the magazine, another colour of
 * the same garment. The history replaces its entry for these rather than pushing one per flip.
 */
export function isSameThing(a: RoomRoute, b: RoomRoute): boolean {
    return THING_KEYS.every((key) => (a[key] ?? null) === (b[key] ?? null));
}

/**
 * How the address bar follows a move from `previous` to `route` (RoomExperience syncHistory):
 *  - "replace" for the opening move off the shutter (a phone's visit opens at New releases: its
 *    address becomes /?view=shelf with no entry of its own, so the browser's Back still leaves the
 *    site from the landing), and for a move within the same thing (a page turned, another colour)
 *  - "back" when stepping up to the entry just behind this one (`behind`), so the room's Back and
 *    the browser's walk the same stack; stepping up with nothing of ours behind it replaces
 *  - "push" for anything else: a move deeper, or across
 */
export type HistoryWrite = "push" | "replace" | "back";

export function historyMode(move: { previous: RoomRoute; route: RoomRoute; fromEntrance: boolean; behind: RoomRoute | null }): HistoryWrite {
    const { previous, route, fromEntrance, behind } = move;
    if (fromEntrance) return "replace";
    if (isSameThing(previous, route)) return "replace";
    const parent = parentRoute(previous);
    if (parent && sameRoute(route, parent)) return behind && sameRoute(behind, route) ? "back" : "replace";
    return "push";
}

/** The on/off switches in the query string, read once by the gate */
export interface RoomFlags {
    /** ?room=1 turns the room on (and remembers it), ?room=0 turns it off (and forgets) */
    room: "on" | "off" | null;
    quality: QualityChoice | null;
    /** ?debug=room shows the debug overlay */
    debug: string | null;
    /** ?bake=0 draws the room with its live lights (no baked lighting); anything else, baked */
    bake: "on" | "off";
}

export function parseRoomFlags(search: string): RoomFlags {
    const params = new URLSearchParams(search);
    const room = params.get("room");
    const quality = params.get("quality");
    return {
        room: room === "1" ? "on" : room === "0" ? "off" : null,
        quality: isQualityChoice(quality) ? quality : null,
        debug: params.get("debug"),
        bake: params.get("bake") === "0" ? "off" : "on",
    };
}

/** localStorage: "1" once a visitor opened ?room=1 */
export const ROOM_PREF_KEY = "loaf_room_pref";

/** NEXT_PUBLIC_ROOM_DEFAULT: who gets the room without asking */
export type RoomDefault = "off" | "desktop" | "all";

/**
 * The room is the home page, so everyone gets it unless the variable holds it back by name
 * ("off", or "desktop" for desktops only); unset or anything else means everyone
 */
export function parseRoomDefault(value: string | undefined | null): RoomDefault {
    const trimmed = value?.trim().toLowerCase();
    return trimmed === "off" || trimmed === "desktop" ? trimmed : "all";
}

export interface RoomWanted {
    on: boolean;
    /** What to do to the saved preference: remember "1", forget it, or leave it */
    persist: "set" | "clear" | null;
}

/** Whether this visit asks for the room, before any device checks */
export function roomWanted(input: {
    flag: RoomDefault;
    param: RoomFlags["room"];
    saved: string | null;
    isPhone: boolean;
}): RoomWanted {
    if (input.param === "on") return { on: true, persist: "set" };
    if (input.param === "off") return { on: false, persist: "clear" };
    if (input.saved === "1") return { on: true, persist: null };
    if (input.flag === "all") return { on: true, persist: null };
    if (input.flag === "desktop") return { on: !input.isPhone, persist: null };
    return { on: false, persist: null };
}
