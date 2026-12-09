import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { pageFormat, roomTextureSizes, sleeveAtlasSize, spineAtlasSize, type RoomTextureSizes } from '../src/lib/room/texture-sizes.ts';
import { BLACK_BOOK, MAGAZINE } from '../src/lib/room/stations.ts';
import { TIER_BUDGETS, type QualityTier } from '../src/lib/room/tier.ts';

/** The page shapes BlackBook and Magazine hand pageFormat: the book's block sits 3 mm inside its boards */
const BOOK_ASPECT = (BLACK_BOOK.width - 0.003) / (BLACK_BOOK.depth - 0.006);
const MAGAZINE_ASPECT = MAGAZINE.width / MAGAZINE.depth;
/** Live data: the DVD tower's shelf */
const VIDEOS = 33;

/** What every tier drew before Low phones got their own sizes */
const BEFORE: Record<QualityTier, { desk: RoomTextureSizes; phone: RoomTextureSizes }> = {
    high: {
        desk: { stereoPrint: { ppm: 2800, width: 1024 }, bookPage: 1024, magazinePage: 1024, bayWall: 2048, crateCardboard: 2048, dividerCard: 384, coverCell: 256, dvdSleeveCell: 256, dvdSpineCell: 512 },
        phone: { stereoPrint: { ppm: 2800, width: 1024 }, bookPage: 512, magazinePage: 512, bayWall: 1024, crateCardboard: 1024, dividerCard: 384, coverCell: 256, dvdSleeveCell: 256, dvdSpineCell: 512 },
    },
    mid: {
        desk: { stereoPrint: { ppm: 2800, width: 1024 }, bookPage: 768, magazinePage: 768, bayWall: 2048, crateCardboard: 2048, dividerCard: 384, coverCell: 256, dvdSleeveCell: 256, dvdSpineCell: 512 },
        phone: { stereoPrint: { ppm: 2800, width: 1024 }, bookPage: 512, magazinePage: 512, bayWall: 1024, crateCardboard: 1024, dividerCard: 384, coverCell: 256, dvdSleeveCell: 256, dvdSpineCell: 512 },
    },
    low: {
        desk: { stereoPrint: { ppm: 2800, width: 1024 }, bookPage: 512, magazinePage: 512, bayWall: 1024, crateCardboard: 1024, dividerCard: 256, coverCell: 256, dvdSleeveCell: 256, dvdSpineCell: 384 },
        phone: { stereoPrint: { ppm: 2800, width: 1024 }, bookPage: 512, magazinePage: 512, bayWall: 1024, crateCardboard: 1024, dividerCard: 256, coverCell: 256, dvdSleeveCell: 256, dvdSpineCell: 384 },
    },
};

/** RGBA8 bytes of a w × h texture with its full mip chain */
function mippedBytes(w: number, h: number): number {
    let total = 0;
    for (;;) {
        total += w * h * 4;
        if (w === 1 && h === 1) return total;
        w = Math.max(1, w >> 1);
        h = Math.max(1, h >> 1);
    }
}

describe('room texture sizes', () => {
    test('Mid and High draw exactly what they did before, on desktops and phones', () => {
        for (const tier of ['mid', 'high'] as const) {
            assert.deepEqual(roomTextureSizes(tier, false), BEFORE[tier].desk, `${tier} desktop`);
            assert.deepEqual(roomTextureSizes(tier, true), BEFORE[tier].phone, `${tier} phone`);
        }
    });

    test('Low desktops only lose the stereo print density', () => {
        const now = roomTextureSizes('low', false);
        assert.deepEqual({ ...now, stereoPrint: BEFORE.low.desk.stereoPrint }, BEFORE.low.desk);
        assert.deepEqual(now.stereoPrint, { ppm: 1400, width: 512 });
    });

    test('Low phones draw every print at most as large as before, and the big ones halved', () => {
        const now = roomTextureSizes('low', true);
        const before = BEFORE.low.phone;
        assert.deepEqual(now, {
            stereoPrint: { ppm: 1400, width: 512 },
            bookPage: 384,
            magazinePage: 384,
            bayWall: 512,
            crateCardboard: 512,
            dividerCard: 128,
            coverCell: 128,
            dvdSleeveCell: 128,
            dvdSpineCell: 192,
        });
        for (const key of ['bookPage', 'magazinePage', 'bayWall', 'crateCardboard', 'dividerCard', 'coverCell', 'dvdSleeveCell', 'dvdSpineCell'] as const) {
            assert.ok(now[key] <= before[key], key);
        }
    });

    test('the stereo print keeps the same proportion of atlas to print, so every label still fits a row', () => {
        for (const tier of ['low', 'mid', 'high'] as const) {
            const { ppm, width } = roomTextureSizes(tier, true).stereoPrint;
            // The widest label is 0.3 m (the transport row) plus 3 px of padding each side
            assert.ok(Math.ceil(0.3 * ppm) + 6 <= width, tier);
            assert.equal(width / ppm, 1024 / 2800);
        }
    });

    test('nothing is drawn past the tier texture limit', () => {
        for (const tier of ['low', 'mid', 'high'] as const) {
            for (const phone of [false, true]) {
                const s = roomTextureSizes(tier, phone);
                const max = TIER_BUDGETS[tier].maxTextureSize;
                for (const side of [s.stereoPrint.width, s.bookPage * 2, s.magazinePage * 2, s.bayWall, s.crateCardboard]) assert.ok(side <= max, `${tier} ${phone}`);
            }
        }
    });

    test('the canvases come out at the sizes the GPU meter saw on a live-data visit', () => {
        // Black-book spreads and the magazine's cover page (one page wide)
        assert.deepEqual([pageFormat(512, BOOK_ASPECT).width, pageFormat(512, BOOK_ASPECT).height], [1024, 726]);
        assert.deepEqual([pageFormat(384, BOOK_ASPECT).width, pageFormat(384, BOOK_ASPECT).height], [768, 545]);
        assert.deepEqual([pageFormat(512, MAGAZINE_ASPECT).pageW, pageFormat(512, MAGAZINE_ASPECT).height], [512, 679]);
        assert.deepEqual([pageFormat(384, MAGAZINE_ASPECT).pageW, pageFormat(384, MAGAZINE_ASPECT).height], [384, 510]);
        // The DVD tower: spines for 33 videos, and the sleeves
        const spine = (cell: number) => spineAtlasSize(VIDEOS, cell, 1024);
        assert.deepEqual([spine(384).width, spine(384).height], [768, 476]);
        assert.deepEqual([spine(192).width, spine(192).height], [384, 240]);
        assert.deepEqual([sleeveAtlasSize(256).width, sleeveAtlasSize(256).height], [1024, 720]);
        assert.deepEqual([sleeveAtlasSize(128).width, sleeveAtlasSize(128).height], [512, 360]);
    });

    test('a long shelf narrows the spines to fit the texture limit; a narrow one is only cut off there', () => {
        const fits = spineAtlasSize(80, 512, 1024);
        assert.equal(fits.cellW, 328);
        assert.ok(fits.rows * fits.cellH <= 1024);
        assert.equal(spineAtlasSize(400, 192, 1024).cellW, 192);
        assert.equal(spineAtlasSize(400, 192, 1024).height, 1024);
    });

    test('a Low phone draws about 22 MB less of these textures at the book (two spreads paging)', () => {
        const before = BEFORE.low.phone;
        const now = roomTextureSizes('low', true);
        const max = TIER_BUDGETS.low.maxTextureSize;
        // The textures these sizes make, with mips (live-data counts: 10 covers, 33 videos, 6 sections)
        const bytes = (s: RoomTextureSizes) => {
            const book = pageFormat(s.bookPage, BOOK_ASPECT);
            const magazine = pageFormat(s.magazinePage, MAGAZINE_ASPECT);
            const spines = spineAtlasSize(VIDEOS, s.dvdSpineCell, max);
            const sleeves = sleeveAtlasSize(s.dvdSleeveCell);
            return (
                mippedBytes(s.stereoPrint.width, s.stereoPrint.width) +
                // two spreads while paging, and the magazine's cover page
                2 * mippedBytes(book.width, book.height) +
                mippedBytes(magazine.pageW, magazine.height) +
                mippedBytes(s.bayWall, Math.round((s.bayWall * 607) / 1024)) +
                mippedBytes(s.crateCardboard, s.crateCardboard / 2) +
                mippedBytes(s.dividerCard, s.dividerCard * 8) +
                mippedBytes(s.coverCell * 4, s.coverCell * 4) +
                mippedBytes(sleeves.width, sleeves.height) +
                mippedBytes(spines.width, spines.height)
            );
        };
        const saved = (bytes(before) - bytes(now)) / 1024 / 1024;
        assert.ok(saved > 20 && saved < 25, `saved ${saved.toFixed(1)} MB`);
    });
});
