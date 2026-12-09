/**
 * The site's one map, read by the header, the phone menu and the footer so they can never
 * disagree. "/" is the 3D room (its own HUD is the header there); every other page is an
 * inner page under the shared header, whose logo always leads back to the room.
 *
 * Pure: no imports, so node --test can load it straight from tests/.
 */

export interface SiteNavItem {
    href: string;
    label: string;
    /** Other paths that belong to this section (their pages light this pill up) */
    also?: ReadonlyArray<string>;
}

/** The room, the site's home */
export const ROOM_HREF = "/";

/** The sections, in the order the header's pills, the phone menu and the footer list them */
export const SITE_NAV: ReadonlyArray<SiteNavItem> = [
    { href: "/music", label: "Music" },
    { href: "/shop", label: "Shop" },
    { href: "/videos", label: "Videos" },
    { href: "/loaf-films", label: "Films", also: ["/contact"] },
    { href: "/gallery", label: "Black Book" },
    // The crew lives in the magazine on the room's table (a device that can't run the room is
    // sent on to /bio, the magazine's page), so the bio and the artists' pages sit under it
    { href: "/?view=mag", label: "Magazine", also: ["/bio", "/artists"] },
];

/** Pages outside the sections that still deserve a way in from the menu and the footer */
export const MORE_NAV: ReadonlyArray<SiteNavItem> = [{ href: "/audiobook", label: "Audio Book" }];

/** Pages with no section of their own, named in the phone bar */
const PAGE_NAMES: ReadonlyArray<readonly [string, string]> = [
    ["/audiobook", "Audio Book"],
    ["/download", "Download"],
    ["/vip", "VIP"],
    ["/stoop", "The Stoop"],
    ["/forum", "Forum"],
];

/** Whether `pathname` is `base` or a page under it ("/music" covers "/music/lost-city") */
function within(pathname: string, base: string): boolean {
    return pathname === base || pathname.startsWith(`${base}/`);
}

/**
 * Strips the query, the hash and a trailing slash, so "/shop/?a=1" reads as "/shop". "/index"
 * is the room too: when Vercel regenerates "/" in the background (its revalidate), the page is
 * rendered as "/index" and the browser's router starts from that, so usePathname() says
 * "/index" on the live site until the first navigation. Read as an inner page, that drew the
 * shared header and footer over and under the room (the phone "double header").
 */
export function normalizePath(pathname: string | null | undefined): string {
    const path = (pathname ?? "/").split(/[?#]/)[0] || "/";
    const trimmed = path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;
    return trimmed === "/index" ? ROOM_HREF : trimmed;
}

/**
 * How a nav item relates to the page: "page" when it is the page itself, "section" when the
 * page sits under it (an album under Music, a product under Shop), otherwise false.
 */
export function navMatch(pathname: string | null | undefined, item: SiteNavItem): "page" | "section" | false {
    const path = normalizePath(pathname);
    if (path === item.href) return "page";
    if (within(path, item.href) || (item.also ?? []).some((base) => within(path, base))) return "section";
    return false;
}

/** The section the page belongs to, if any */
export function currentSection(pathname: string | null | undefined): SiteNavItem | null {
    return [...SITE_NAV, ...MORE_NAV].find((item) => navMatch(pathname, item) !== false) ?? null;
}

/** The short name the phone bar shows for where you are */
export function pageName(pathname: string | null | undefined): string {
    const path = normalizePath(pathname);
    if (path === ROOM_HREF) return "The room";
    const section = currentSection(path);
    if (section) return section.label;
    const named = PAGE_NAMES.find(([base]) => within(path, base));
    return named ? named[1] : "Loaf Records";
}

/**
 * Whether the shared header and footer draw on this page: not in the room (its HUD is the
 * header) and not in the admin, which has its own sidebar.
 */
export function showsSiteHeader(pathname: string | null | undefined): boolean {
    const path = normalizePath(pathname);
    return path !== ROOM_HREF && !within(path, "/admin");
}

/** The footer closes the inner pages, never the room (nothing sits under it) or the admin */
export function showsSiteFooter(pathname: string | null | undefined): boolean {
    const path = normalizePath(pathname);
    return path !== ROOM_HREF && !within(path, "/admin");
}
