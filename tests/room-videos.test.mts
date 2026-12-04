import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { LIVE_VIDEOS, LOAF_FILMS_REEL, STATIC_VIDEOS } from '../src/lib/video-catalog.ts';
import { VIDEO_TAPES } from '../src/lib/video-tapes.ts';
import {
    VIDEO_FILTERS,
    buildVideoShelf,
    sortVideos,
    towerFace,
    towerRotation,
    towerRows,
    towerSlots,
    towerTurnFor,
    videoById,
    videosInFilter,
} from '../src/lib/room/videos.ts';

const uploads = [
    { youtubeId: 'NEWUPLOAD01', title: 'Get Money - Shadow The Great , Rah Tha Ruler | Prod by Ruggz', description: 'Official video', published: '2026-11-20T15:00:00+00:00' },
    // Already a classic: one case, both lists
    { youtubeId: 'OOx9QAeRo8E', title: 'Shadow The Great - Lost City | prod by Ruggz feat. Grandpadre', description: '', published: '2019-05-01T00:00:00+00:00' },
    // A tape uploaded to the channel stays a tape
    { youtubeId: VIDEO_TAPES[0].youtubeId, title: 'Darkside (full tape)', description: '', published: '2020-01-01T00:00:00+00:00' },
];

const full = () =>
    buildVideoShelf({
        tapes: VIDEO_TAPES.map((tape) => ({ ...tape, tracks: tape.name === 'Darkside' ? ['Intro', 'Darkside'] : [] })),
        uploads,
        dbVideos: [
            { title: 'Admin added', youtube_id: 'ADMINVIDEO1', description: 'From the admin' },
            { title: 'Uploaded file, no YouTube id', youtube_id: null },
            { title: 'Bad id', youtube_id: '<script>' },
        ],
        staticVideos: STATIC_VIDEOS,
        liveVideos: LIVE_VIDEOS,
        films: LOAF_FILMS_REEL,
    });

describe('video catalogue (shared by /videos, /loaf-films and the room)', () => {
    test('the lists the pages always had', () => {
        assert.equal(STATIC_VIDEOS.length, 11);
        assert.equal(LIVE_VIDEOS.length, 8);
        assert.equal(LOAF_FILMS_REEL.length, 4);
        for (const video of [...STATIC_VIDEOS, ...LIVE_VIDEOS]) assert.equal(video.youtube_id, video.youtubeId);
        assert.equal(STATIC_VIDEOS[0].youtube_id, 'OOx9QAeRo8E');
        assert.equal(LOAF_FILMS_REEL[0].credit, 'Directed by Sage Wolf');
    });
});

describe('buildVideoShelf', () => {
    test('every video once, in a stable order: tapes, uploads, admin, classics, Loaf TV', () => {
        const shelf = full();
        const ids = shelf.map((video) => video.youtubeId);
        assert.equal(new Set(ids).size, ids.length);
        assert.deepEqual(ids.slice(0, 3), VIDEO_TAPES.map((tape) => tape.youtubeId));
        assert.equal(ids[3], 'NEWUPLOAD01');
        assert.ok(ids.indexOf('ADMINVIDEO1') > ids.indexOf('NEWUPLOAD01'));
        assert.ok(ids.indexOf('ADMINVIDEO1') < ids.indexOf('41Zx0etfnkM'));
        assert.equal(ids[ids.length - 1], LIVE_VIDEOS[LIVE_VIDEOS.length - 1].youtube_id);
        // 3 tapes + 1 new upload + 1 admin + 11 classics + 8 Loaf TV (the films are all classics)
        assert.equal(shelf.length, 24);
        assert.deepEqual(full(), shelf);
    });

    test('a video on several lists knows them all; the strongest names its case', () => {
        const shelf = full();
        const lostCity = videoById(shelf, 'OOx9QAeRo8E');
        assert.ok(lostCity);
        assert.equal(lostCity.category, 'music-video');
        assert.deepEqual(lostCity.categories, ['music-video', 'loaf-films', 'upload']);
        assert.deepEqual(videoById(shelf, VIDEO_TAPES[0].youtubeId)?.categories, ['full-tape', 'upload']);
        assert.equal(lostCity.filmCredit, 'Directed by Sage Wolf');
        assert.equal(lostCity.filmsHref, '/loaf-films');
        assert.equal(lostCity.headline, 'Shadow The Great - Lost City');
        assert.equal(lostCity.credits, 'prod by Ruggz feat. Grandpadre');
        const darkside = videoById(shelf, VIDEO_TAPES[0].youtubeId);
        assert.equal(darkside?.category, 'full-tape');
        assert.equal(darkside?.artist, 'Shadow The Great');
        assert.deepEqual(darkside?.tracks, ['Intro', 'Darkside']);
        assert.equal(darkside?.title, 'Shadow The Great - Darkside | Full tape');
        assert.equal(videoById(shelf, 'ZXjpK2VFtN8')?.category, 'loaf-tv');
        assert.equal(videoById(shelf, 'NEWUPLOAD01')?.category, 'music-video');
        assert.deepEqual(videoById(shelf, 'NEWUPLOAD01')?.categories, ['music-video', 'upload']);
        assert.equal(videoById(shelf, 'NEWUPLOAD01')?.year, 2026);
        assert.equal(videoById(shelf, 'NEWUPLOAD01')?.title, 'Get Money - Shadow The Great, Rah Tha Ruler | Prod by Ruggz');
    });

    test('thumbnails and links', () => {
        const shelf = full();
        for (const video of shelf) {
            assert.equal(video.thumbnail, `https://img.youtube.com/vi/${video.youtubeId}/hqdefault.jpg`);
            assert.equal(video.href, `/videos?v=${video.youtubeId}`);
        }
        // Checked to exist for the classics; not known for channel uploads; known missing for some Loaf TV
        assert.equal(videoById(shelf, '41Zx0etfnkM')?.thumbnailMax, 'https://img.youtube.com/vi/41Zx0etfnkM/maxresdefault.jpg');
        assert.equal(videoById(shelf, 'NEWUPLOAD01')?.thumbnailMax, null);
        assert.equal(videoById(shelf, 'X3wiczoP6-8')?.thumbnailMax, null);
    });

    test('admin rows without a YouTube id are left out', () => {
        const shelf = full();
        assert.ok(!shelf.some((video) => video.title.includes('Uploaded file')));
        assert.ok(!shelf.some((video) => video.title === 'Bad id'));
    });

    test('filters and sorts', () => {
        const shelf = full();
        assert.equal(videosInFilter(shelf, 'all').length, shelf.length);
        assert.equal(videosInFilter(shelf, 'full-tape').length, 3);
        assert.equal(videosInFilter(shelf, 'loaf-films').length, 4);
        assert.equal(videosInFilter(shelf, 'loaf-tv').length, 8);
        for (const filter of VIDEO_FILTERS) assert.ok(videosInFilter(shelf, filter.id).every((video) => filter.id === 'all' || video.categories.includes(filter.id)));
        const az = sortVideos(shelf, 'a-z');
        for (let i = 1; i < az.length; i++) assert.ok(az[i - 1].headline.localeCompare(az[i].headline, 'en', { sensitivity: 'base' }) <= 0);
    });

    test('the static shelf alone is never empty', () => {
        const shelf = buildVideoShelf({ tapes: VIDEO_TAPES, staticVideos: STATIC_VIDEOS, liveVideos: LIVE_VIDEOS, films: LOAF_FILMS_REEL });
        assert.equal(shelf.length, 22);
    });
});

describe('the tower', () => {
    test('cases fill the four faces in order, top row first', () => {
        const slots = towerSlots(23);
        assert.equal(towerRows(23), 6);
        assert.deepEqual(slots[0], { face: 0, row: 0 });
        assert.deepEqual(slots[5], { face: 0, row: 5 });
        assert.deepEqual(slots[6], { face: 1, row: 0 });
        assert.deepEqual(slots[22], { face: 3, row: 4 });
        assert.equal(new Set(slots.map((s) => `${s.face}:${s.row}`)).size, 23);
        assert.ok(slots.every((s) => s.face >= 0 && s.face < 4));
    });

    test('quarter turns bring each face round, the short way', () => {
        assert.equal(towerFace(0), 0);
        assert.equal(towerFace(-1), 1);
        assert.equal(towerFace(1), 3);
        assert.equal(towerFace(-5), 1);
        assert.equal(towerTurnFor(1, 0), -1);
        assert.equal(towerTurnFor(3, 0), 1);
        assert.equal(towerTurnFor(0, 7), 8);
        assert.equal(towerFace(towerTurnFor(2, 3)), 2);
        assert.ok(Math.abs(towerRotation(1, 0.5) - (0.5 + Math.PI / 2)) < 1e-12);
    });
});
