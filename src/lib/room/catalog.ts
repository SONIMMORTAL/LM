/**
 * What the 3D room's crate holds: every CD, tape and book Loaf Records puts out, built
 * from the same modules the album pages, the shop and /llms.txt read, so the room can't
 * drift from them. The new-release display on the counter shows a few of the same items. Ids only: the room passes these to the existing purchase modals and the
 * global player, which hold the prices and the audio.
 *
 * Pure data and functions with relative imports, so node's test runner can load it.
 */

import { ALBUMS } from "../albums.ts";
import { creditedTitle } from "../credits.ts";
import { ALBUM_RELEASES, albumTrackCredits, type AlbumRelease, type CatalogueTrack } from "../discography.ts";
import { AUDIOBOOK_CHAPTERS, RELEASES, type ReleaseId } from "../releases.ts";
import { VIDEO_TAPES } from "../video-tapes.ts";

/** Enough of a catalogue row (lib/tracks-server Track) to credit it and play it by id */
export interface RoomTrack extends CatalogueTrack {
    id: string;
}

/** A jewel case, a video tape's cassette, or the audio book's box */
export type CrateKind = "cd" | "tape" | "book";

export type CrateSectionId = "shadow-the-great" | "rah-tha-ruler" | "loaf-muzik" | "tapes-books";

export interface CrateSection {
    id: CrateSectionId;
    /** The divider tab's words */
    label: string;
    /** Index of its first item in the crate */
    start: number;
    /** One past its last item */
    end: number;
}

/** How an item is bought: through ReleasePurchaseModal, or AlbumPurchaseModal at its fixed price */
export type CrateBuy =
    | { kind: "release"; id: ReleaseId }
    | { kind: "album"; name: string; artist: string; cover: string; price: number };

export interface StreamLink {
    service: string;
    url: string;
}

export interface CrateItem {
    /** Unique in the crate; the deep link's ?item= */
    slug: string;
    kind: CrateKind;
    title: string;
    artist: string;
    /** Front art, a path in public/ */
    cover: string;
    /** Real back-insert art where it exists (Lost City); otherwise the insert is drawn from the credits */
    backCover?: string;
    year?: number;
    section: CrateSectionId;
    /** The catalogue `album` column for its songs; null for things with no songs on the site */
    albumName: string | null;
    buy?: CrateBuy;
    stream?: StreamLink[];
    /** A YouTube id for the tapes, which play on the videos page */
    watchId?: string;
    /** Its canonical page: /music/<slug>, /videos?v=<id> or /audiobook */
    href: string;
    /** Spine and tab colour */
    accent: string;
}

/** A numbered line on the back insert or J-card */
export interface InsertLine {
    n: number;
    title: string;
    featured: string[];
    /** "Abel (feat. Rah Tha Ruler & Gradis Nice)" */
    text: string;
}

const SECTION_LABELS: Record<CrateSectionId, string> = {
    "shadow-the-great": "SHADOW THE GREAT",
    "rah-tha-ruler": "RAH THA RULER",
    "loaf-muzik": "LOAF MUZIK",
    "tapes-books": "TAPES & BOOKS",
};

const SECTION_ORDER: CrateSectionId[] = ["shadow-the-great", "rah-tha-ruler", "loaf-muzik", "tapes-books"];

/** The albums filed under someone other than Shadow The Great, by the album's artist */
const ARTIST_SECTIONS: Record<string, CrateSectionId> = {
    "Loaf Muzik": "loaf-muzik",
    "Rah Tha Ruler": "rah-tha-ruler",
};

/** discography.ts names Tailwind hues; the room needs colours */
const ACCENT_HEX: Record<string, string> = {
    sky: "#38bdf8",
    red: "#ef4444",
    cyan: "#22d3ee",
    amber: "#f59e0b",
    rose: "#f43f5e",
    emerald: "#10b981",
};
const DEFAULT_ACCENT = "#9EC294";
const TAPE_ACCENT = "#d4d1c7";
const BOOK_ACCENT = "#f5c542";

/** The only back cover in the catalogue */
const BACK_COVERS: Record<string, string> = { "lost-city": "/LC2.jpg" };

const yearOf = (iso?: string) => (iso ? Number(iso.slice(0, 4)) : undefined);

function albumBuy(album: AlbumRelease): CrateBuy | undefined {
    if (album.sale) return { kind: "release", id: album.sale.release };
    const sold = Object.values(ALBUMS).find((config) => config.name === album.name);
    if (!sold) return undefined;
    return { kind: "album", name: album.name, artist: album.artist, cover: album.cover, price: sold.price };
}

function albumItem(album: AlbumRelease): CrateItem {
    return {
        slug: album.slug,
        kind: "cd",
        title: album.name,
        artist: album.artist,
        cover: album.cover,
        backCover: BACK_COVERS[album.slug],
        year: yearOf(album.released),
        section: ARTIST_SECTIONS[album.artist] ?? "shadow-the-great",
        albumName: album.name,
        buy: albumBuy(album),
        stream: album.listen?.length ? album.listen : undefined,
        href: `/music/${album.slug}`,
        accent: ACCENT_HEX[album.accentColor] ?? DEFAULT_ACCENT,
    };
}

/** The crate, front to back: Shadow The Great's albums, Rah Tha Ruler's, Loaf Muzik's, then the audio book and the video tapes */
export function buildCrate(): CrateItem[] {
    const albums = ALBUM_RELEASES.map(albumItem);
    const book = RELEASES["god-is-good-audiobook"];
    const extras: CrateItem[] = [
        {
            slug: book.id,
            kind: "book",
            title: book.name,
            artist: book.by,
            cover: book.cover,
            section: "tapes-books",
            albumName: null,
            buy: { kind: "release", id: book.id },
            href: book.path,
            accent: BOOK_ACCENT,
        },
        ...VIDEO_TAPES.map(
            (tape): CrateItem => ({
                slug: tape.slug,
                kind: "tape",
                title: tape.name,
                artist: tape.artist,
                cover: tape.cover,
                section: "tapes-books",
                albumName: null,
                watchId: tape.youtubeId,
                href: `/videos?v=${tape.youtubeId}`,
                accent: TAPE_ACCENT,
            })
        ),
    ];
    const ordered = [...albums, ...extras];
    return SECTION_ORDER.flatMap((section) => ordered.filter((item) => item.section === section));
}

/** The divider tabs, in crate order, with the index range each covers */
export function crateSections(items: ReadonlyArray<CrateItem>): CrateSection[] {
    return SECTION_ORDER.flatMap((id) => {
        const start = items.findIndex((item) => item.section === id);
        if (start < 0) return [];
        let end = start;
        while (end < items.length && items[end].section === id) end += 1;
        return [{ id, label: SECTION_LABELS[id], start, end }];
    });
}

/** The section the item at `index` sits in */
export function sectionAt(sections: ReadonlyArray<CrateSection>, index: number): CrateSection | undefined {
    return sections.find((section) => index >= section.start && index < section.end);
}

export function crateItemBySlug(items: ReadonlyArray<CrateItem>, slug: string | null | undefined): CrateItem | undefined {
    return slug ? items.find((item) => item.slug === slug) : undefined;
}

// ── The new-release display on the counter ───────────────────────────────────────

/**
 * What stands on the counter display, in reading order: the newest album and God Is Good on
 * the top shelf, then the three mixtapes. When something new comes out, put its slug first
 * here and it takes the top shelf (with the NEW sticker) on its next visit.
 */
export const NEW_RELEASE_SLUGS = ["loudest-loaf", "god-is-good", "munchies", "darkside", "lord-knows"] as const;

/** The releases that wear a NEW sticker on the display */
const NEW_STICKERS: ReadonlySet<string> = new Set(["loudest-loaf", "god-is-good"]);

export interface NewRelease {
    item: CrateItem;
    /** Its place in the display's order: ←/→ step through these */
    index: number;
    /** The shelf its front copy faces out from: 0 the top (the albums), 1 the tapes */
    shelf: number;
    /** A NEW sticker on the top corner of its front */
    isNew: boolean;
}

/**
 * The display's releases: crate items (so the inspect hero, the card and the deep links work
 * the same as the crate's), CDs and the book on the top shelf and tapes on the one under it,
 * skipping any slug the crate doesn't hold.
 */
export function newReleases(items: ReadonlyArray<CrateItem>): NewRelease[] {
    const found = NEW_RELEASE_SLUGS.flatMap((slug) => {
        const item = crateItemBySlug(items, slug);
        return item ? [item] : [];
    });
    return found.map((item, index) => ({ item, index, shelf: item.kind === "tape" ? 1 : 0, isNew: NEW_STICKERS.has(item.slug) }));
}

/** Where a crate item stands on the display, or −1 when it isn't there */
export function newReleaseIndex(items: ReadonlyArray<CrateItem>, slug: string | null | undefined): number {
    if (!slug) return -1;
    return newReleases(items).findIndex((entry) => entry.item.slug === slug);
}

/** Its playable songs, in the catalogue's (and so the player's) order. Empty for tapes, the book and Knowledge Born */
export function tracksFor<T extends RoomTrack>(item: CrateItem, tracks: ReadonlyArray<T>): T[] {
    if (!item.albumName) return [];
    return tracks.filter((track) => track.album === item.albumName);
}

/**
 * The lines printed on its back insert, through the site's credit helpers so the rules on
 * who is named hold here too. Tapes print their tracklist when the server passed it in
 * (lib/tracks-server getVideoTapeTracklists); the book prints its chapters.
 */
export function insertLines(
    item: CrateItem,
    tracks: ReadonlyArray<RoomTrack>,
    tapeTracklists: Readonly<Record<string, string[]>> = {}
): InsertLine[] {
    if (item.kind === "book") {
        return AUDIOBOOK_CHAPTERS.map((title, index) => ({ n: index + 1, title, featured: [], text: title }));
    }
    if (item.kind === "tape") {
        // The catalogue rows these come from went through withoutUnfeatured on the server
        return (tapeTracklists[item.title] ?? []).map((title, index) => ({ n: index + 1, title, featured: [], text: title }));
    }
    const album = ALBUM_RELEASES.find((release) => release.slug === item.slug);
    if (!album) return [];
    return albumTrackCredits(album, [...tracks]).map((song, index) => ({
        n: index + 1,
        title: song.title,
        featured: song.featured,
        text: creditedTitle(song),
    }));
}

/** "Lost City · Shadow The Great · 15 tracks · 3 of 10", for the room's live region */
export function describeItem(item: CrateItem, position: number, total: number, lineCount: number): string {
    const unit = item.kind === "book" ? "chapter" : "track";
    const count = lineCount > 0 ? ` · ${lineCount} ${unit}${lineCount === 1 ? "" : "s"}` : "";
    return `${item.title} · ${item.artist}${count} · ${position + 1} of ${total}`;
}
