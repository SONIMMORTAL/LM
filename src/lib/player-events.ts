/**
 * The global MusicPlayer's window-event API, in one place so the pages that drive it and
 * the player itself agree on names and shapes. Plain data and functions only: the tests
 * import it under node, and the 3D room imports it without pulling React in.
 *
 * Prefer playing by `trackId`: the player resolves it against its own /api/music list, so
 * a page whose server catalogue came from a different cache window can't start the wrong
 * song. `trackIndex` stays for the pages that already send it.
 */

/** Start a track: detail is a PlayMusicDetail */
export const PLAY_MUSIC_EVENT = "playMusic";
/** Pause whatever the player is playing: no detail */
export const PAUSE_GLOBAL_PLAYER_EVENT = "pauseGlobalPlayer";
/** The player's state, sent on every change: detail is a GlobalPlayerStateDetail */
export const GLOBAL_PLAYER_STATE_EVENT = "globalPlayerState";
/** Ask the player to send its state now, for anything that mounts after the last change */
export const REQUEST_GLOBAL_PLAYER_STATE_EVENT = "requestGlobalPlayerState";

export interface PlayMusicDetail {
    /** An index into the player's own list. Superseded by trackId when both are given */
    trackIndex?: number;
    /** A catalogue row id, such as "god-is-good-preview-1" */
    trackId?: string;
}

export interface GlobalPlayerStateDetail {
    isPlaying: boolean;
    currentTrackIndex: number;
    /** null until the player has its list */
    trackId: string | null;
    title: string | null;
    artist: string | null;
    album: string | null;
}

/**
 * Which of the player's tracks a playMusic detail means, or null when it names none.
 * An id wins over an index, and an id the list doesn't have is null, never a guess.
 */
export function resolveTrackIndex(
    tracks: ReadonlyArray<{ id: string }>,
    detail: PlayMusicDetail | null | undefined
): number | null {
    if (!detail) return null;
    if (typeof detail.trackId === "string") {
        const index = tracks.findIndex((track) => track.id === detail.trackId);
        return index >= 0 ? index : null;
    }
    const { trackIndex } = detail;
    if (typeof trackIndex === "number" && Number.isInteger(trackIndex) && trackIndex >= 0 && trackIndex < tracks.length) {
        return trackIndex;
    }
    return null;
}

/** The state event's detail as the player sends it, or null when it isn't one */
export function readPlayerState(detail: unknown): GlobalPlayerStateDetail | null {
    if (!detail || typeof detail !== "object") return null;
    const raw = detail as Record<string, unknown>;
    if (typeof raw.isPlaying !== "boolean") return null;
    const text = (value: unknown) => (typeof value === "string" ? value : null);
    return {
        isPlaying: raw.isPlaying,
        currentTrackIndex: typeof raw.currentTrackIndex === "number" ? raw.currentTrackIndex : -1,
        trackId: text(raw.trackId),
        title: text(raw.title),
        artist: text(raw.artist),
        album: text(raw.album),
    };
}
