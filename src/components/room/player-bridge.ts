/**
 * The room's only line to the global MusicPlayer: window events, by track id. The room
 * never holds an <audio> element or a stream URL; the stereo is a skin on the player.
 */

import {
    GLOBAL_PLAYER_STATE_EVENT,
    PAUSE_GLOBAL_PLAYER_EVENT,
    PLAY_MUSIC_EVENT,
    REQUEST_GLOBAL_PLAYER_STATE_EVENT,
    readPlayerState,
    type GlobalPlayerStateDetail,
    type PlayMusicDetail,
} from "@/lib/player-events";

/** Start a catalogue track in the global pill. Playing the current track again resumes it */
export function playTrack(trackId: string): void {
    window.dispatchEvent(new CustomEvent<PlayMusicDetail>(PLAY_MUSIC_EVENT, { detail: { trackId } }));
}

export function pause(): void {
    window.dispatchEvent(new CustomEvent(PAUSE_GLOBAL_PLAYER_EVENT));
}

/** Ask the player to send its state now (it only sends on change otherwise) */
export function requestState(): void {
    window.dispatchEvent(new CustomEvent(REQUEST_GLOBAL_PLAYER_STATE_EVENT));
}

/** Listen for the player's state; returns the unsubscribe */
export function onState(callback: (state: GlobalPlayerStateDetail) => void): () => void {
    const handler = (event: Event) => {
        const state = readPlayerState((event as CustomEvent<unknown>).detail);
        if (state) callback(state);
    };
    window.addEventListener(GLOBAL_PLAYER_STATE_EVENT, handler);
    return () => window.removeEventListener(GLOBAL_PLAYER_STATE_EVENT, handler);
}
