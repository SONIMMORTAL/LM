import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
    NEW_RELEASE_SLUGS,
    buildCrate,
    crateItemBySlug,
    crateSections,
    describeItem,
    insertLines,
    newReleaseIndex,
    newReleases,
    sectionAt,
    tracksFor,
} from '../src/lib/room/catalog.ts';
import { ALBUMS } from '../src/lib/albums.ts';
import { ALBUM_RELEASES } from '../src/lib/discography.ts';
import { RELEASES } from '../src/lib/releases.ts';
import { VIDEO_TAPES } from '../src/lib/video-tapes.ts';

// Catalogue rows shaped like getTracks() output, including the names the credit rules cover
const TRACKS = [
    { id: 'c1', album: 'The Commission', title: 'Chess (feat. King illa)', artist: 'Shadow The Great' },
    { id: 'c2', album: 'The Commission', title: 'Abel (feat. Rah Tha Ruler & Gradis Nice)', artist: 'Shadow The Great' },
    { id: 'm1', album: 'More Life', title: '- Proceed', artist: 'Shadow The Great' },
    { id: 'l1', album: 'Lost City', title: 'Killa', artist: 'Shadow The Great feat. Grandpadre , Paydro' },
    { id: 'l2', album: 'Lost City', title: 'Jamie', artist: 'Shadow The Great feat. . Brynae' },
    { id: 'd1', album: 'Live From The Dungeon', title: 'The Dungeon (feat. Shadow The Great, Kidaf, Shine Sinatra & Oso Dope)', artist: 'Shadow The Great' },
    { id: 'd2', album: 'Live From The Dungeon', title: 'Nitty Gritty (feat. Kidaf & Laron)', artist: 'Shadow The Great' },
    { id: 'god-is-good-preview-1', album: 'God Is Good', title: 'Rasclat (feat. Rah Tha Ruler)', artist: 'Shadow The Great' },
    { id: 'god-is-good-preview-6', album: 'God Is Good', title: 'Crunch Time (feat. Oso Dope)', artist: 'Shadow The Great' },
    { id: 'll1', album: 'Loudest Loaf', title: 'Sincere', artist: 'Rah Tha Ruler, Shadow The Great, Pepito' },
    { id: 'll6', album: 'Loudest Loaf', title: '7 Mayne', artist: 'Ruggz, Rah Tha Ruler, Shadow The Great' },
];

const crate = buildCrate();
const item = (slug: string) => {
    const found = crateItemBySlug(crate, slug);
    assert.ok(found, `${slug} is in the crate`);
    return found;
};

describe('buildCrate', () => {
    test('holds all 7 albums, the audio book and the 3 tapes, once each', () => {
        assert.equal(crate.length, 11);
        assert.equal(new Set(crate.map((entry) => entry.slug)).size, 11);
        for (const album of ALBUM_RELEASES) assert.equal(item(album.slug).kind, 'cd');
        assert.equal(item('god-is-good-audiobook').kind, 'book');
        for (const tape of VIDEO_TAPES) {
            assert.equal(item(tape.slug).kind, 'tape');
            assert.equal(item(tape.slug).watchId, tape.youtubeId);
            assert.equal(item(tape.slug).href, `/videos?v=${tape.youtubeId}`);
        }
    });

    test("Live From The Dungeon is Loaf Muzik's, as discography.ts says", () => {
        assert.equal(item('live-from-the-dungeon').artist, 'Loaf Muzik');
        assert.equal(item('live-from-the-dungeon').section, 'loaf-muzik');
        assert.equal(item('knowledge-born').section, 'loaf-muzik');
    });

    test("Loudest Loaf is Rah Tha Ruler's, filed under his own divider and sold like the other albums", () => {
        const loudest = item('loudest-loaf');
        assert.equal(loudest.kind, 'cd');
        assert.equal(loudest.artist, 'Rah Tha Ruler');
        assert.equal(loudest.section, 'rah-tha-ruler');
        assert.equal(loudest.year, 2026);
        assert.equal(loudest.albumName, 'Loudest Loaf');
        assert.equal(loudest.href, '/music/loudest-loaf');
        assert.equal(loudest.cover, '/loudest-loaf-cover.jpg');
        assert.deepEqual(loudest.buy, {
            kind: 'album',
            name: 'Loudest Loaf',
            artist: 'Rah Tha Ruler',
            cover: '/loudest-loaf-cover.jpg',
            price: 9.99,
        });
    });

    test('every album sold at a fixed price is one the album checkout knows; every release is a real one', () => {
        const albumNames = new Set(Object.values(ALBUMS).map((album) => album.name));
        for (const entry of crate) {
            if (entry.buy?.kind === 'album') {
                assert.ok(albumNames.has(entry.buy.name), `${entry.buy.name} is in lib/albums.ts`);
                assert.equal(entry.buy.price, 9.99);
            }
            if (entry.buy?.kind === 'release') assert.ok(Object.hasOwn(RELEASES, entry.buy.id));
        }
        assert.deepEqual(item('god-is-good').buy, { kind: 'release', id: 'god-is-good' });
        assert.deepEqual(item('god-is-good-audiobook').buy, { kind: 'release', id: 'god-is-good-audiobook' });
        for (const slug of ['lost-city', 'the-commission', 'more-life', 'live-from-the-dungeon', 'loudest-loaf']) {
            assert.equal(item(slug).buy?.kind, 'album', slug);
        }
    });

    test('Knowledge Born is not for sale here but streams elsewhere; tapes are watched, not bought', () => {
        assert.equal(item('knowledge-born').buy, undefined);
        assert.ok(item('knowledge-born').stream?.length);
        for (const tape of VIDEO_TAPES) assert.equal(item(tape.slug).buy, undefined);
    });

    test('links go to the canonical pages', () => {
        assert.equal(item('lost-city').href, '/music/lost-city');
        assert.equal(item('god-is-good-audiobook').href, '/audiobook');
        assert.equal(item('lost-city').backCover, '/LC2.jpg');
    });
});

describe('crateSections', () => {
    test('four tabs covering the crate in order, without gaps', () => {
        const sections = crateSections(crate);
        assert.deepEqual(
            sections.map((section) => section.label),
            ['SHADOW THE GREAT', 'RAH THA RULER', 'LOAF MUZIK', 'TAPES & BOOKS']
        );
        assert.equal(sections[0].start, 0);
        assert.equal(sections.at(-1)?.end, crate.length);
        for (let i = 1; i < sections.length; i++) assert.equal(sections[i].start, sections[i - 1].end);
        assert.equal(sectionAt(sections, 0)?.id, 'shadow-the-great');
        assert.equal(sectionAt(sections, crate.length - 1)?.id, 'tapes-books');
    });
});

describe('tracksFor', () => {
    test("an album's catalogue rows in catalogue order; God Is Good plays its previews", () => {
        assert.deepEqual(tracksFor(item('lost-city'), TRACKS).map((track) => track.id), ['l1', 'l2']);
        assert.deepEqual(tracksFor(item('god-is-good'), TRACKS).map((track) => track.id), [
            'god-is-good-preview-1',
            'god-is-good-preview-6',
        ]);
    });

    test("Loudest Loaf plays its own rows", () => {
        assert.deepEqual(tracksFor(item('loudest-loaf'), TRACKS).map((track) => track.id), ['ll1', 'll6']);
    });

    test('nothing to play for the book, the tapes and Knowledge Born', () => {
        assert.deepEqual(tracksFor(item('god-is-good-audiobook'), TRACKS), []);
        assert.deepEqual(tracksFor(item('darkside'), TRACKS), []);
        assert.deepEqual(tracksFor(item('knowledge-born'), TRACKS), []);
    });
});

describe('insertLines', () => {
    const everyLine = crate.map((entry) => ({ slug: entry.slug, lines: insertLines(entry, TRACKS) }));

    test('Shine Sinatra is on no insert', () => {
        for (const { slug, lines } of everyLine) {
            for (const line of lines) assert.doesNotMatch(line.text, /shine sinatra/i, slug);
        }
    });

    test('Kidaf is credited on Live From The Dungeon and Knowledge Born only', () => {
        const withKidaf = everyLine.filter(({ lines }) => lines.some((line) => /kidaf/i.test(line.text)));
        assert.deepEqual(withKidaf.map(({ slug }) => slug).sort(), ['knowledge-born', 'live-from-the-dungeon']);
    });

    test('Knowledge Born prints its streaming tracklist; the book its chapters; tapes what the server gave', () => {
        assert.equal(insertLines(item('knowledge-born'), []).length, 16);
        assert.equal(insertLines(item('god-is-good-audiobook'), []).length, 12);
        assert.deepEqual(insertLines(item('darkside'), []), []);
        assert.deepEqual(
            insertLines(item('darkside'), [], { Darkside: ['Intro', 'Two'] }).map((line) => line.n),
            [1, 2]
        );
    });

    test('Loudest Loaf prints its titles as they are: nobody on it is called a feature', () => {
        const lines = insertLines(item('loudest-loaf'), TRACKS);
        assert.deepEqual(lines.map((line) => line.text), ['Sincere', '7 Mayne']);
        for (const line of lines) assert.deepEqual(line.featured, []);
    });

    test('feature credits come out of the title and back in tidied', () => {
        const [chess, abel] = insertLines(item('the-commission'), TRACKS);
        assert.equal(chess.title, 'Chess');
        assert.deepEqual(abel.featured, ['Rah Tha Ruler', 'Gradis Nice']);
        assert.equal(abel.text, 'Abel (feat. Rah Tha Ruler & Gradis Nice)');
    });
});

describe('describeItem', () => {
    test('reads like the live region should', () => {
        assert.equal(describeItem(item('lost-city'), 2, 10, 15), 'Lost City · Shadow The Great · 15 tracks · 3 of 10');
        assert.equal(describeItem(item('darkside'), 7, 10, 0), 'Darkside · Shadow The Great · 8 of 10');
        assert.match(describeItem(item('god-is-good-audiobook'), 6, 10, 12), /12 chapters/);
    });
});

describe('newReleases (the display on the counter)', () => {
    const shelf = newReleases(crate);

    test('Loudest Loaf and God Is Good, then the three mixtapes, all of them crate items', () => {
        assert.deepEqual(
            shelf.map((entry) => entry.item.slug),
            ['loudest-loaf', 'god-is-good', 'munchies', 'darkside', 'lord-knows']
        );
        assert.deepEqual([...NEW_RELEASE_SLUGS], shelf.map((entry) => entry.item.slug));
        shelf.forEach((entry, index) => {
            assert.equal(entry.index, index);
            assert.equal(entry.item, item(entry.item.slug), 'the very crate item, so the hero and the card are the same');
        });
    });

    test('the albums stand on the top shelf with a NEW sticker; the tapes face out on the next', () => {
        for (const entry of shelf) {
            if (entry.item.kind === 'cd') {
                assert.equal(entry.shelf, 0, entry.item.slug);
                assert.equal(entry.isNew, true, entry.item.slug);
            } else {
                assert.equal(entry.item.kind, 'tape', entry.item.slug);
                assert.equal(entry.shelf, 1, entry.item.slug);
                assert.equal(entry.isNew, false, entry.item.slug);
            }
        }
        assert.equal(shelf.filter((entry) => entry.shelf === 0).length, 2);
        assert.equal(shelf.filter((entry) => entry.shelf === 1).length, 3);
    });

    test('keeps the albums\' sale wiring and the tapes\' videos', () => {
        const [loudest, god] = shelf;
        assert.deepEqual(loudest.item.buy, { kind: 'album', name: 'Loudest Loaf', artist: 'Rah Tha Ruler', cover: '/loudest-loaf-cover.jpg', price: 9.99 });
        assert.deepEqual(god.item.buy, { kind: 'release', id: 'god-is-good' });
        for (const entry of shelf.slice(2)) assert.ok(entry.item.watchId && entry.item.href.startsWith('/videos?v='));
    });

    test('finds where an item stands, and skips anything the crate does not hold', () => {
        assert.equal(newReleaseIndex(crate, 'god-is-good'), 1);
        assert.equal(newReleaseIndex(crate, 'lord-knows'), 4);
        assert.equal(newReleaseIndex(crate, 'lost-city'), -1);
        assert.equal(newReleaseIndex(crate, null), -1);
        const withoutLoudest = newReleases(crate.filter((entry) => entry.slug !== 'loudest-loaf'));
        assert.deepEqual(withoutLoudest.map((entry) => entry.index), [0, 1, 2, 3]);
        assert.equal(withoutLoudest[0].item.slug, 'god-is-good');
        assert.deepEqual(newReleases([]), []);
    });
});
