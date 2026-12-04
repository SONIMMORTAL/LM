import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readPlayerState, resolveTrackIndex } from '../src/lib/player-events.ts';

const TRACKS = [{ id: 'commission-1' }, { id: 'lost-city-1' }, { id: 'god-is-good-preview-1' }];

describe('resolveTrackIndex', () => {
    test('finds a track by id in the player’s own list', () => {
        assert.equal(resolveTrackIndex(TRACKS, { trackId: 'god-is-good-preview-1' }), 2);
        assert.equal(resolveTrackIndex(TRACKS, { trackId: 'lost-city-1' }), 1);
    });

    test('an id the list does not have is null, even with an index alongside', () => {
        assert.equal(resolveTrackIndex(TRACKS, { trackId: 'gone' }), null);
        assert.equal(resolveTrackIndex(TRACKS, { trackId: 'gone', trackIndex: 0 }), null);
        assert.equal(resolveTrackIndex([], { trackId: 'lost-city-1' }), null);
    });

    test('an index passes through when it points at a track', () => {
        assert.equal(resolveTrackIndex(TRACKS, { trackIndex: 0 }), 0);
        assert.equal(resolveTrackIndex(TRACKS, { trackIndex: 2 }), 2);
        assert.equal(resolveTrackIndex(TRACKS, { trackIndex: 3 }), null);
        assert.equal(resolveTrackIndex(TRACKS, { trackIndex: -1 }), null);
        assert.equal(resolveTrackIndex(TRACKS, { trackIndex: 1.5 }), null);
    });

    test('nothing named is null', () => {
        assert.equal(resolveTrackIndex(TRACKS, {}), null);
        assert.equal(resolveTrackIndex(TRACKS, null), null);
        assert.equal(resolveTrackIndex(TRACKS, undefined), null);
    });
});

describe('readPlayerState', () => {
    test('reads the full detail and the old two-field one', () => {
        assert.deepEqual(
            readPlayerState({ isPlaying: true, currentTrackIndex: 2, trackId: 'x', title: 'Rasclat', artist: 'Shadow The Great', album: 'God Is Good' }),
            { isPlaying: true, currentTrackIndex: 2, trackId: 'x', title: 'Rasclat', artist: 'Shadow The Great', album: 'God Is Good' }
        );
        assert.deepEqual(readPlayerState({ isPlaying: false, currentTrackIndex: 0 }), {
            isPlaying: false,
            currentTrackIndex: 0,
            trackId: null,
            title: null,
            artist: null,
            album: null,
        });
    });

    test('anything else is null', () => {
        assert.equal(readPlayerState(null), null);
        assert.equal(readPlayerState('playing'), null);
        assert.equal(readPlayerState({ currentTrackIndex: 1 }), null);
    });
});
