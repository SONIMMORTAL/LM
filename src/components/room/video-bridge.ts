/**
 * The room's line to video playback, the way the videos page does it: before a video plays,
 * the "video" owner claims the audio (lib/audio-bus: the decks, previews and the like stop),
 * the global MusicPlayer is paused (lib/player-events), and the play is logged with
 * POST /api/system/play. The store's playVideo calls startVideoAudio; the DOM player (hud/
 * TvPlayer) only mounts the iframe. When another source claims the audio, onVideoYield fires
 * so the room can stop the TV.
 */

import { claimAudio, onAudioClaim } from "@/lib/audio-bus";
import { PAUSE_GLOBAL_PLAYER_EVENT } from "@/lib/player-events";

export function startVideoAudio(youtubeId: string, title: string | null): void {
    if (typeof window === "undefined") return;
    claimAudio("video");
    window.dispatchEvent(new CustomEvent(PAUSE_GLOBAL_PLAYER_EVENT));
    void fetch("/api/system/play", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ youtube_id: youtubeId, video_title: title || null }),
        keepalive: true,
    }).catch(() => {});
}

/** Call `stop` when something else (the player, a preview) takes the audio; returns the unsubscribe */
export function onVideoYield(stop: () => void): () => void {
    return onAudioClaim("video", stop);
}
