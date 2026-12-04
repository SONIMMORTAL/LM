/**
 * Where a room deep link goes when the room isn't shown (2D tier, the room switched off, a
 * failure): the page that holds the same thing, so a shared link always lands somewhere real.
 * Kept apart from ./url.ts because it needs the catalogue; the gate loads it only when it has
 * a deep link to redirect.
 */

import { crewMemberBySlug } from "../crew.ts";
import { buildCrate, crateItemBySlug } from "./catalog.ts";
import type { RoomRoute } from "./url.ts";

/** The magazine's short names for the crew (lib/room/magazine WHO_ALIASES), kept here so this stays light */
const CREW_SHORT_NAMES: Readonly<Record<string, string>> = { shadow: "shadow-the-great", oso: "oso-dope" };

/** The canonical page for a route; null for the plain home page */
export function canonicalFallback(route: RoomRoute): string | null {
    switch (route.view) {
        case null:
            return null;
        case "crate":
        case "shelf":
        case "stereo": {
            const item = crateItemBySlug(buildCrate(), route.item);
            return item ? item.href : "/music";
        }
        case "rack":
        case "accessories":
            return route.product ? `/shop/product/${route.product}` : "/shop";
        case "dvd":
        case "tv":
            return route.v ? `/videos?v=${route.v}` : "/videos";
        case "table":
        case "book":
            return "/gallery";
        case "mag": {
            // A crew member's feature lands on their own page; the rest of the issue on the bio
            const who = route.who ? (CREW_SHORT_NAMES[route.who] ?? route.who) : null;
            return who && crewMemberBySlug(who) ? `/artists/${who}` : "/bio";
        }
    }
}
