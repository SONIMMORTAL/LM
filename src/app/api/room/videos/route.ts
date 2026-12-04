import { NextResponse } from "next/server";
import { buildVideoShelf, type DbVideoRow, type RoomVideosResponse } from "@/lib/room/videos";
import { isServiceRoleConfigured, supabaseAdmin } from "@/lib/supabase/admin";
import { getVideoTapeTracklists } from "@/lib/tracks-server";
import { LIVE_VIDEOS, LOAF_FILMS_REEL, STATIC_VIDEOS } from "@/lib/video-catalog";
import { VIDEO_TAPES } from "@/lib/video-tapes";
import { getChannelUploads } from "@/lib/youtube-feed";

/**
 * Every video for the 3D room's DVD tower, merged on the server so the room makes one small
 * request (only once a visitor is in the room; the home page never asks for it): the channel's
 * uploads, the admin's `videos` rows, the hand-written classics and Loaf TV list, the full
 * tapes with their tracklists, and the Loaf Films reel. Rebuilt at most every ten minutes, the
 * same window as the channel feed's own cache. Anything that can't be reached is left out
 * rather than failing the shelf.
 */
export const dynamic = "force-static";
export const revalidate = 600;

async function adminVideos(): Promise<DbVideoRow[]> {
    if (!isServiceRoleConfigured()) return [];
    try {
        const { data, error } = await supabaseAdmin
            .from("videos")
            .select("title, youtube_id, description, created_at")
            .order("created_at", { ascending: false });
        if (error || !Array.isArray(data)) return [];
        return data as DbVideoRow[];
    } catch {
        return [];
    }
}

export async function GET() {
    const [uploads, tracklists, dbVideos] = await Promise.all([
        getChannelUploads(),
        getVideoTapeTracklists().catch(() => ({}) as Record<string, string[]>),
        adminVideos(),
    ]);

    const body: RoomVideosResponse = {
        videos: buildVideoShelf({
            tapes: VIDEO_TAPES.map((tape) => ({ ...tape, tracks: tracklists[tape.name] ?? [] })),
            uploads,
            dbVideos,
            staticVideos: STATIC_VIDEOS,
            liveVideos: LIVE_VIDEOS,
            films: LOAF_FILMS_REEL,
        }),
        generatedAt: new Date().toISOString(),
    };
    return NextResponse.json(body);
}
