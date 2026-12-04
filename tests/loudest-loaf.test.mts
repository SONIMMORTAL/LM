import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
    LOUDEST_LOAF_TRACKLIST,
    findLoudestLoafTrackSpec,
    isLoudestLoafAlbumName,
} from '../src/lib/loudest-loaf-tracklist.ts';
import { ALBUMS } from '../src/lib/albums.ts';
import { billedArtists, creditedTitle, isCredited, trackCredits, withoutUnfeatured } from '../src/lib/credits.ts';
import {
    albumBySlug,
    albumDescription,
    albumGuests,
    albumTrackCredits,
    artistAlbumCredits,
    artistCollaborators,
} from '../src/lib/discography.ts';
import { albumNode } from '../src/lib/structured-data.ts';
import { buildLlmsTxt } from '../src/lib/llms.ts';

// The album's rows as lib/tracks-server builds them from the LOUDESTLOAF bucket
const ROWS = LOUDEST_LOAF_TRACKLIST.map((spec) => ({ album: 'Loudest Loaf', title: spec.title, artist: spec.artist }));
const album = albumBySlug('loudest-loaf')!;

describe('Loudest Loaf tracklist', () => {
    test('the 16 titles and artists exactly as the owner gave them, in order', () => {
        assert.deepEqual(
            LOUDEST_LOAF_TRACKLIST.map((spec) => `${spec.position} ${spec.title} | ${spec.artist}`),
            [
                '1 Sincere | Rah Tha Ruler, Shadow The Great, Pepito',
                '2 Ninja | Rah Tha Ruler, Shadow The Great, Pepito',
                '3 Walk Wit Me | Rah Tha Ruler, Shadow The Great, Pepito',
                '4 Mind | Rah Tha Ruler, Shadow The Great, Genesis',
                '5 Sak Pase | Rah Tha Ruler, A2MBreezy, Shadow The Great, King illa',
                '6 7 Mayne | Ruggz, Rah Tha Ruler, Shadow The Great',
                '7 Yellow Brick Road | Rah Tha Ruler, Shadow The Great, Pepito',
                '8 5AM in the Ville | Rah Tha Ruler, Shadow The Great, Dj Rell',
                '9 Build | Rah Tha Ruler, Shadow The Great, Doe, King illa',
                '10 Vybz Bartel | Rah Tha Ruler, Shadow The Great, King illa',
                '11 BLINDING | Rah Tha Ruler, Shadow The Great, Ruggz',
                '12 Mercy | Rah Tha Ruler, Shadow The Great, King illa',
                '13 Get Money | Shadow The Great, Rah Tha Ruler, King illa',
                '14 Time Remix | Rah Tha Ruler, Ruggz',
                "15 Esteban's Revenge | Rah Tha Ruler, Shadow The Great, Pepito",
                '16 Slavoki | Rah Tha Ruler, Shadow The Great',
            ]
        );
    });

    test('each line is the bucket file "NN. Title.mp3"', () => {
        for (const spec of LOUDEST_LOAF_TRACKLIST) {
            assert.equal(spec.storageFilename, `${String(spec.position).padStart(2, '0')}. ${spec.title}.mp3`);
            assert.equal(findLoudestLoafTrackSpec(spec.storageFilename), spec);
            assert.equal(findLoudestLoafTrackSpec(`LOUDESTLOAF/${spec.storageFilename.toUpperCase()}`), spec);
        }
        assert.equal(findLoudestLoafTrackSpec('17. Nothing.mp3'), undefined);
        assert.equal(findLoudestLoafTrackSpec(null), undefined);
    });

    test('nobody is called a feature or a producer', () => {
        for (const spec of LOUDEST_LOAF_TRACKLIST) {
            assert.doesNotMatch(`${spec.title} ${spec.artist}`, /\bfeat\b|\bft\b|featuring|prod/i);
        }
        assert.equal(album.producer, undefined);
    });

    test('streams and downloads from the private LOUDESTLOAF bucket at $9.99', () => {
        assert.deepEqual(ALBUMS['loudest-loaf'], {
            id: 'loudest-loaf',
            name: 'Loudest Loaf',
            price: 9.99,
            bucket: 'LOUDESTLOAF',
            path: '',
        });
        assert.ok(isLoudestLoafAlbumName('Loudest Loaf'));
        assert.ok(!isLoudestLoafAlbumName('Lost City'));
    });
});

describe('Loudest Loaf in the discography', () => {
    test("is Rah Tha Ruler's 2026 album, explicit, $9.99, streamed rather than sold by preview", () => {
        assert.equal(album.name, 'Loudest Loaf');
        assert.equal(album.artist, 'Rah Tha Ruler');
        assert.equal(album.released, '2026');
        assert.equal(album.explicit, true);
        assert.equal(album.price, 9.99);
        assert.equal(album.sale, undefined);
        assert.equal(album.tracklist, undefined);
        assert.equal(album.listen, undefined);
    });

    test('every artist a song bills is credited as an artist, none as a feature', () => {
        const songs = albumTrackCredits(album, ROWS);
        assert.equal(songs.length, 16);
        assert.deepEqual(songs[0], {
            title: 'Sincere',
            main: 'Rah Tha Ruler',
            coArtists: ['Shadow The Great', 'Pepito'],
            featured: [],
        });
        // Billed in the order the file tags them
        assert.deepEqual(billedArtists(songs[5]), ['Ruggz', 'Rah Tha Ruler', 'Shadow The Great']);
        assert.deepEqual(billedArtists(songs[12]), ['Shadow The Great', 'Rah Tha Ruler', 'King illa']);
        for (const song of songs) {
            assert.deepEqual(song.featured, []);
            assert.equal(creditedTitle(song), song.title);
            assert.equal(billedArtists(song).join(', '), ROWS[songs.indexOf(song)].artist);
        }
        assert.ok(isCredited(songs[13], 'ruggz'));
        assert.ok(!isCredited(songs[13], 'Shadow The Great'));
    });

    test('the description names the album artist and who else is on it, with no "feat."', () => {
        const songs = albumTrackCredits(album, ROWS);
        assert.deepEqual(albumGuests(songs, album.artist).slice(0, 4), ['Shadow The Great', 'Pepito', 'King illa', 'Ruggz']);
        const text = albumDescription(album, songs);
        assert.equal(
            text,
            'Loudest Loaf (2026) by Rah Tha Ruler, with Shadow The Great, Pepito, King illa & Ruggz. 16 tracks including Sincere, Ninja & Walk Wit Me. Stream it free and buy the download on Loaf Records.'
        );
    });

    test("it's on Shadow The Great's artist page as Rah Tha Ruler's album he's on", () => {
        const shadow = artistAlbumCredits('Shadow The Great', ROWS);
        const loudest = shadow.find((credit) => credit.album.name === 'Loudest Loaf')!;
        assert.equal(loudest.lead, false);
        assert.equal(loudest.songs.length, 15);
        assert.equal(loudest.total, 16);
        assert.ok(!loudest.songs.some((song) => song.title === 'Time Remix'));
        const names = artistCollaborators('Shadow The Great', shadow);
        assert.equal(names[0], 'Rah Tha Ruler');
        assert.ok(names.includes('Pepito') && names.includes('King illa'));
    });

    test('structured data bills every artist on each song; the album is by Rah Tha Ruler, no page of his own', () => {
        const node = albumNode(album, albumTrackCredits(album, ROWS));
        assert.deepEqual(node.byArtist, { '@type': 'Person', name: 'Rah Tha Ruler' });
        assert.equal(node.datePublished, '2026');
        assert.deepEqual((node.offers as { price: number }).price, 9.99);
        const items = (node.track as { itemListElement: Array<{ item: { name: string; byArtist: Array<Record<string, string>> } }> })
            .itemListElement;
        assert.equal(items.length, 16);
        assert.equal(items[0].item.name, 'Sincere');
        assert.deepEqual(items[0].item.byArtist[0], { '@type': 'Person', name: 'Rah Tha Ruler' });
        assert.match(items[0].item.byArtist[1]['@id'], /\/artists\/shadow-the-great#person$/);
        assert.deepEqual(items[0].item.byArtist[2], { '@type': 'Person', name: 'Pepito' });
    });

    test('llms.txt lists it with its songs and everyone billed on each', () => {
        const text = buildLlmsTxt({ tracks: ROWS, tapes: [], tapeTracklists: {}, uploads: [] });
        assert.ok(text.includes('### [Loudest Loaf]('));
        assert.ok(text.includes('Rah Tha Ruler · 2026 · 16 tracks · explicit. With Shadow The Great, Pepito, King illa, Ruggz'));
        assert.ok(text.includes('1. Sincere by Rah Tha Ruler, Shadow The Great, Pepito'));
        assert.ok(text.includes('14. Time Remix by Rah Tha Ruler, Ruggz'));
        assert.doesNotMatch(text.split('### [Loudest Loaf]')[1].split('###')[0], /feat\./);
    });
});

describe('artists billed together', () => {
    test('a single artist is left as it was', () => {
        assert.deepEqual(trackCredits({ title: 'Jamie', artist: 'Shadow The Great feat. . Brynae' }), {
            title: 'Jamie',
            main: 'Shadow The Great',
            featured: ['Brynae'],
        });
    });

    test('anyone not to be featured comes out of a billed list too', () => {
        const row = { album: 'X', title: 'Y', artist: 'Shadow The Great, Shine Sinatra, Oso Dope' };
        assert.equal(withoutUnfeatured(row).artist, 'Shadow The Great, Oso Dope');
        const loudestRow = ROWS[0];
        assert.equal(withoutUnfeatured(loudestRow), loudestRow);
    });
});
