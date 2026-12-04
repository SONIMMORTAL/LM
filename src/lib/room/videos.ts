/**
 * What the room's DVD tower holds: every video the site plays, one Amaray case each. The
 * music videos on /videos (the hand-written classics, the admin's additions and the
 * channel's uploads), Loaf TV and the live sets, the full tapes and the Loaf Films reel,
 * merged by YouTube id so a video on two lists is one case that knows both.
 *
 * /api/room/videos builds the full shelf on the server (uploads and the admin's rows need the
 * network); the room starts from the same function over the static lists, so the tower is
 * never empty while that loads.
 *
 * Pure data and functions with relative imports, so node's test runner can load it.
 */

import type { CatalogVideo, FilmReelEntry } from "../video-catalog.ts";
import type { VideoTape } from "../video-tapes.ts";
import { splitVideoTitle, tidyTitle, type ChannelUpload } from "../youtube-feed.ts";
import { NO_MAXRES_THUMBNAIL } from "../youtube-thumbs.ts";
import { isYouTubeId } from "./url.ts";

export type VideoCategory = "full-tape" | "music-video" | "loaf-tv" | "loaf-films" | "upload";

/** Which category names a case when a video is on several lists, strongest first */
const PRECEDENCE: ReadonlyArray<VideoCategory> = ["full-tape", "loaf-tv", "music-video", "loaf-films", "upload"];

export type VideoFilter = "all" | VideoCategory;

/** The tower's filter chips, in order */
export const VIDEO_FILTERS: ReadonlyArray<{ id: VideoFilter; label: string }> = [
    { id: "all", label: "All" },
    { id: "music-video", label: "Music videos" },
    { id: "loaf-tv", label: "Loaf TV & live" },
    { id: "full-tape", label: "Full tapes" },
    { id: "loaf-films", label: "Loaf Films" },
    { id: "upload", label: "New on the channel" },
];

export const VIDEO_CATEGORY_LABELS: Record<VideoCategory, string> = {
    "full-tape": "Full tape",
    "music-video": "Music video",
    "loaf-tv": "Loaf TV",
    "loaf-films": "Loaf Films",
    upload: "Channel upload",
};

export interface RoomVideo {
    youtubeId: string;
    /** The full title, tidied as the videos page shows it */
    title: string;
    /** Before the "|": "Shadow The Great - Lost City" */
    headline: string;
    /** After the "|": "prod by Ruggz feat. Grandpadre"; null when the title has none */
    credits: string | null;
    /** The reel's credit line for a Loaf Films video: "Directed by Sage Wolf" */
    filmCredit: string | null;
    /** A full tape's artist; null elsewhere (the titles carry it, and guessing would be wrong) */
    artist: string | null;
    description: string | null;
    /**
     * The category that names the case (full tape, then Loaf TV, then music video, then Loaf
     * Films; channel uploads count as music videos, as on the videos page, and carry "upload")
     */
    category: VideoCategory;
    /** Every list it's on */
    categories: VideoCategory[];
    /** When it went public, for channel uploads (ISO) */
    published: string | null;
    year: number | null;
    /** img.youtube.com hqdefault (480 × 360, letterboxed 4:3), always there */
    thumbnail: string;
    /** img.youtube.com maxresdefault (1280 × 720) where it's known to exist; null otherwise */
    thumbnailMax: string | null;
    /** Its canonical page: the videos page plays any of them on the big screen */
    href: string;
    /** "/loaf-films" for the reel's videos */
    filmsHref: string | null;
    /** A full tape's tracklist, in order (empty elsewhere) */
    tracks: string[];
}

/** What GET /api/room/videos answers */
export interface RoomVideosResponse {
    videos: RoomVideo[];
    /** ISO time the server built it */
    generatedAt: string;
}

/** A row of the admin's `videos` table, as GET /api/admin/videos returns it */
export interface DbVideoRow {
    title: string | null;
    youtube_id: string | null;
    description?: string | null;
    created_at?: string | null;
}

export interface VideoShelfSources {
    /** Full tapes, with their tracklists where the catalogue has them */
    tapes?: ReadonlyArray<VideoTape & { tracks?: string[] }>;
    /** The channel's uploads, newest first */
    uploads?: ReadonlyArray<ChannelUpload>;
    dbVideos?: ReadonlyArray<DbVideoRow>;
    staticVideos?: ReadonlyArray<CatalogVideo>;
    liveVideos?: ReadonlyArray<CatalogVideo>;
    films?: ReadonlyArray<FilmReelEntry>;
}

/**
 * The hand-listed videos with no maxres thumbnail (lib/youtube-thumbs); the rest of the static
 * lists have one. Channel uploads aren't checked, so theirs is left null.
 */
const NO_MAXRES = NO_MAXRES_THUMBNAIL;

export function youtubeThumbnail(id: string, size: "hq" | "max" = "hq"): string {
    return `https://img.youtube.com/vi/${id}/${size === "max" ? "maxresdefault" : "hqdefault"}.jpg`;
}

export function videoHref(id: string): string {
    return `/videos?v=${encodeURIComponent(id)}`;
}

interface Draft {
    youtubeId: string;
    title: string;
    description: string | null;
    categories: Set<VideoCategory>;
    artist: string | null;
    filmCredit: string | null;
    published: string | null;
    tracks: string[];
    /** Whether its maxres thumbnail is known to exist */
    maxres: boolean;
}

function text(value: string | null | undefined): string | null {
    const trimmed = value?.trim();
    return trimmed ? trimmed : null;
}

/**
 * Every source merged into one list, each YouTube id once, in a stable order: the full tapes,
 * the channel's uploads (newest first), the admin's additions, the classics, Loaf TV and the
 * live sets, then anything only on the films reel. A video's title, description and artist
 * come from the first list that has it; its categories from all of them. Ids that aren't
 * YouTube ids are left out.
 */
export function buildVideoShelf(sources: VideoShelfSources): RoomVideo[] {
    const byId = new Map<string, Draft>();
    const order: string[] = [];

    const take = (
        id: string | null | undefined,
        category: VideoCategory,
        fill: { title?: string | null; description?: string | null; artist?: string | null; filmCredit?: string | null; published?: string | null; tracks?: string[]; maxres?: boolean }
    ) => {
        if (!isYouTubeId(id)) return;
        let draft = byId.get(id);
        if (!draft) {
            const title = text(fill.title);
            if (!title) return;
            draft = {
                youtubeId: id,
                title: tidyTitle(title),
                description: null,
                categories: new Set(),
                artist: null,
                filmCredit: null,
                published: null,
                tracks: [],
                maxres: false,
            };
            byId.set(id, draft);
            order.push(id);
        }
        draft.categories.add(category);
        draft.description ??= text(fill.description);
        draft.artist ??= text(fill.artist);
        draft.filmCredit ??= text(fill.filmCredit);
        draft.published ??= text(fill.published);
        if (draft.tracks.length === 0 && fill.tracks?.length) draft.tracks = [...fill.tracks];
        if (fill.maxres) draft.maxres = true;
    };

    for (const tape of sources.tapes ?? []) {
        take(tape.youtubeId, "full-tape", {
            title: `${tape.artist} - ${tape.name} | Full tape`,
            artist: tape.artist,
            tracks: tape.tracks,
            maxres: !NO_MAXRES.has(tape.youtubeId),
        });
    }
    for (const upload of sources.uploads ?? []) {
        take(upload.youtubeId, "upload", { title: upload.title, description: upload.description, published: upload.published });
        // The videos page lists the channel's uploads with the music videos (all but the tapes)
        const draft = byId.get(upload.youtubeId);
        if (draft && !draft.categories.has("full-tape")) draft.categories.add("music-video");
    }
    for (const row of sources.dbVideos ?? []) {
        take(row.youtube_id, "music-video", { title: row.title, description: row.description });
    }
    for (const video of sources.staticVideos ?? []) {
        const id = video.youtube_id || video.youtubeId;
        take(id, "music-video", { title: video.title, description: video.description, maxres: !!id && !NO_MAXRES.has(id) });
    }
    for (const video of sources.liveVideos ?? []) {
        const id = video.youtube_id || video.youtubeId;
        take(id, "loaf-tv", { title: video.title, description: video.description, maxres: !!id && !NO_MAXRES.has(id) });
    }
    for (const film of sources.films ?? []) {
        take(film.youtubeId, "loaf-films", { title: film.title, filmCredit: film.credit, maxres: !NO_MAXRES.has(film.youtubeId) });
    }

    return order.map((id) => {
        const draft = byId.get(id) as Draft;
        const categories = PRECEDENCE.filter((category) => draft.categories.has(category));
        const { headline, credits } = splitVideoTitle(draft.title);
        const year = draft.published ? Number(draft.published.slice(0, 4)) : NaN;
        return {
            youtubeId: id,
            title: draft.title,
            headline,
            credits: credits ?? null,
            filmCredit: draft.filmCredit,
            artist: draft.artist,
            description: draft.description,
            category: categories[0],
            categories,
            published: draft.published,
            year: Number.isInteger(year) ? year : null,
            thumbnail: youtubeThumbnail(id, "hq"),
            thumbnailMax: draft.maxres ? youtubeThumbnail(id, "max") : null,
            href: videoHref(id),
            filmsHref: categories.includes("loaf-films") ? "/loaf-films" : null,
            tracks: draft.tracks,
        };
    });
}

/** The videos a filter chip shows, in shelf order */
export function videosInFilter(videos: ReadonlyArray<RoomVideo>, filter: VideoFilter): RoomVideo[] {
    return filter === "all" ? [...videos] : videos.filter((video) => video.categories.includes(filter));
}

export type VideoSort = "shelf" | "a-z";

export function sortVideos(videos: ReadonlyArray<RoomVideo>, sort: VideoSort): RoomVideo[] {
    if (sort === "shelf") return [...videos];
    return [...videos].sort((a, b) => a.headline.localeCompare(b.headline, "en", { sensitivity: "base" }));
}

export function videoById(videos: ReadonlyArray<RoomVideo>, id: string | null | undefined): RoomVideo | undefined {
    return id ? videos.find((video) => video.youtubeId === id) : undefined;
}

// ── The tower's slots ──────────────────────────────────────────────────────────

/** Where a case sits: which face of the tower, and its row on that face from the top (0) */
export interface TowerSlot {
    face: number;
    row: number;
}

/**
 * Cases to slots, face by face: face 0 takes the first ceil(count / faces) videos from its
 * top row down, then face 1, and so on, so turning the tower walks the list in order.
 */
export function towerSlots(count: number, faces = 4): TowerSlot[] {
    const perFace = Math.max(1, Math.ceil(count / faces));
    return Array.from({ length: count }, (_, index) => ({ face: Math.floor(index / perFace), row: index % perFace }));
}

/** Rows a face needs for `count` cases */
export function towerRows(count: number, faces = 4): number {
    return Math.max(1, Math.ceil(count / faces));
}

function mod(value: number, n: number): number {
    return ((value % n) + n) % n;
}

/**
 * The face toward the room after `turn` quarter turns. The tower's rotation.y is
 * DVD_TOWER.yaw + turn × 2π / faces, and face k looks out at k × 2π / faces from face 0
 */
export function towerFace(turn: number, faces = 4): number {
    return mod(-Math.round(turn), faces);
}

/** The turn nearest `current` that brings `face` round to the front */
export function towerTurnFor(face: number, current: number, faces = 4): number {
    const base = Math.round(current);
    let best = base;
    let bestDistance = Infinity;
    for (let delta = -faces; delta <= faces; delta++) {
        const turn = base + delta;
        if (towerFace(turn, faces) !== mod(face, faces)) continue;
        const distance = Math.abs(turn - current);
        if (distance < bestDistance) {
            best = turn;
            bestDistance = distance;
        }
    }
    return best;
}

/** The rotation.y of the tower at `turn` (a float while it spins), given its rest yaw */
export function towerRotation(turn: number, restYaw: number, faces = 4): number {
    return restYaw + (turn * 2 * Math.PI) / faces;
}
