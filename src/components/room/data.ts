/**
 * The room's data that isn't on the page already, fetched only once the room is open (the
 * home page never asks for it): the Printful products for the rack and the accessory wall
 * (GET /api/room/rack) and the full video shelf for the DVD tower (GET /api/room/videos).
 * Each is fetched once a visit; the store holds the result. The tower starts from the static
 * lists (buildVideoShelf over lib/video-catalog), so it's never empty while that loads.
 *
 * Until /api/room/rack exists, development builds fall back to lib/room/fixtures/rack-fixture
 * (Printful's data from a cached copy); production shows the rack without products instead
 * of stale prices.
 */

import { priceRackFixture, type RoomRackResponse } from "@/lib/room/rack";
import { buildVideoShelf, type RoomVideo, type RoomVideosResponse } from "@/lib/room/videos";
import { LIVE_VIDEOS, LOAF_FILMS_REEL, STATIC_VIDEOS } from "@/lib/video-catalog";
import { VIDEO_TAPES } from "@/lib/video-tapes";
import { useRoomStore } from "./store";

export const RACK_ENDPOINT = "/api/room/rack";
export const VIDEOS_ENDPOINT = "/api/room/videos";

/** The tower's first shelf: everything written into the site, before the uploads and the admin's rows */
export function staticVideoShelf(tapeTracklists: Record<string, string[]> = {}): RoomVideo[] {
    return buildVideoShelf({
        tapes: VIDEO_TAPES.map((tape) => ({ ...tape, tracks: tapeTracklists[tape.name] ?? [] })),
        staticVideos: STATIC_VIDEOS,
        liveVideos: LIVE_VIDEOS,
        films: LOAF_FILMS_REEL,
    });
}

function isRackResponse(value: unknown): value is RoomRackResponse {
    const data = value as Partial<RoomRackResponse> | null;
    return !!data && Array.isArray(data.garments) && Array.isArray(data.accessories);
}

function isVideosResponse(value: unknown): value is RoomVideosResponse {
    const data = value as Partial<RoomVideosResponse> | null;
    return !!data && Array.isArray(data.videos);
}

let merchRequest: Promise<void> | null = null;
let videosRequest: Promise<void> | null = null;

/** Fetch the rack's products once; later calls wait on the same request */
export function ensureMerch(): Promise<void> {
    if (merchRequest) return merchRequest;
    const store = useRoomStore.getState();
    if (store.merchStatus === "ready") return Promise.resolve();
    store.setMerch(store.merch, "loading");
    merchRequest = (async () => {
        try {
            const response = await fetch(RACK_ENDPOINT, { headers: { Accept: "application/json" } });
            if (response.ok) {
                const data: unknown = await response.json();
                if (isRackResponse(data)) {
                    useRoomStore.getState().setMerch(data, "ready");
                    return;
                }
            }
            throw new Error(`rack ${response.status}`);
        } catch {
            if (process.env.NODE_ENV !== "production") {
                const { RACK_FIXTURE } = await import("@/lib/room/fixtures/rack-fixture");
                useRoomStore.getState().setMerch(priceRackFixture(RACK_FIXTURE), "ready");
                return;
            }
            useRoomStore.getState().setMerch(null, "error");
            // Let a later visit to the rack try again
            merchRequest = null;
        }
    })();
    return merchRequest;
}

/** Fetch the full video shelf once; the static shelf stays up if it fails */
export function ensureVideos(): Promise<void> {
    if (videosRequest) return videosRequest;
    const store = useRoomStore.getState();
    if (store.videosStatus === "ready") return Promise.resolve();
    store.setVideos(store.videos, "loading");
    videosRequest = (async () => {
        try {
            const response = await fetch(VIDEOS_ENDPOINT, { headers: { Accept: "application/json" } });
            const data: unknown = response.ok ? await response.json() : null;
            if (!isVideosResponse(data) || data.videos.length === 0) throw new Error(`videos ${response.status}`);
            useRoomStore.getState().setVideos(data.videos, "ready");
        } catch {
            const current = useRoomStore.getState();
            current.setVideos(current.videos, "error");
            videosRequest = null;
        }
    })();
    return videosRequest;
}

/** Forget the requests (RoomExperience's teardown), so a remounted room fetches into its fresh store */
export function resetRoomData(): void {
    merchRequest = null;
    videosRequest = null;
}
