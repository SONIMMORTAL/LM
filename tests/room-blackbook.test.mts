import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { galleryPrints, type GalleryPrint } from '../src/components/gallery/prints.ts';
import { STATIC_IMAGE_WIDTHS, staticImagePath } from '../src/components/room/textures/static-images.ts';
import {
    LANDSCAPE_RATIO,
    MAX_CURL,
    ROOM_EXCLUDED_PRINTS,
    bendPoint,
    buildBlackBook,
    clampSpread,
    dragProgress,
    isLandscape,
    pageCurl,
    printSpreads,
    roomBookPrints,
    settleTurn,
    spreadForPage,
    spreadForPrint,
    spreadPages,
    spreadPrints,
    stackThickness,
} from '../src/lib/room/blackbook.ts';

const require = createRequire(import.meta.url);
const sharp = require('sharp');
const ROOT = path.resolve(import.meta.dirname, '..');
const PUBLIC = path.join(ROOT, 'public');

const book = buildBlackBook();

const print = (id: string, width: number, height: number): GalleryPrint => ({ id, src: `/gallery/${id}.jpg`, alt: id, caption: id, width, height, blur: '' });

describe('the black book', () => {
    test('every gallery print the room keeps is in it once, in the gallery\'s order apart from gap-filling', () => {
        const kept = galleryPrints.filter((p) => !ROOM_EXCLUDED_PRINTS.has(p.id));
        assert.ok(kept.length >= 6, `${kept.length} prints`);
        assert.equal(book.prints.length, kept.length);
        assert.deepEqual(new Set(book.prints.map((p) => p.id)), new Set(kept.map((p) => p.id)));
        for (const p of kept) assert.ok(spreadForPrint(book, p.id) > 0, p.id);
    });

    test('the prints the room leaves out (other companies\' art, artists with no permission on record) are not in it', () => {
        for (const id of ROOM_EXCLUDED_PRINTS) {
            assert.ok(galleryPrints.some((p) => p.id === id), `${id} is a gallery print`);
            assert.ok(!book.prints.some((p) => p.id === id), `${id} is left out`);
            assert.equal(spreadForPrint(book, id), -1, `${id} has no spread`);
        }
    });

    test('boards and endpapers where a real book has them; an even number of pages', () => {
        const { pages } = book;
        assert.equal(pages.length % 2, 0);
        assert.equal(book.leaves, pages.length / 2);
        assert.equal(book.spreads, book.leaves + 1);
        assert.equal(pages[0].kind, 'cover');
        assert.equal(pages[1].kind, 'endpaper');
        assert.equal(pages[pages.length - 1].kind, 'back-cover');
        assert.equal(pages[pages.length - 2].kind, 'endpaper');
        // The inside back cover is the right-hand page of the last open spread
        assert.equal(spreadPages(book, book.spreads - 2).right?.kind, 'endpaper');
        pages.forEach((page, i) => assert.equal(page.index, i));
    });

    test('a landscape print runs across one spread, left then right; portrait prints get a page each', () => {
        for (const page of book.pages) {
            if (page.kind === 'spread-left') {
                assert.equal(page.index % 2, 1, 'starts on a left page');
                assert.equal(book.pages[page.index + 1].kind, 'spread-right');
                assert.equal(book.pages[page.index + 1].print, page.print);
                assert.ok(page.print && isLandscape(page.print));
            }
            if (page.kind === 'print') assert.ok(page.print && !isLandscape(page.print));
        }
    });

    test('no print in the book is within a crop of the landscape limit, and the only blank page is the last one', () => {
        // A print a few pixels either side of LANDSCAPE_RATIO flips between a page and a spread
        // with the next crop: keep them clear of it
        for (const p of roomBookPrints) {
            const ratio = p.width / p.height;
            assert.ok(Math.abs(ratio - LANDSCAPE_RATIO) > 0.02, `${p.id}: ${ratio.toFixed(3)} is within 0.02 of ${LANDSCAPE_RATIO}`);
        }
        for (const page of book.pages) if (page.kind === 'blank') assert.equal(spreadForPage(page.index), book.spreads - 2, `blank page ${page.index} is mid-book`);
    });

    test('a landscape print after a left page pulls the next portrait forward, or leaves a blank', () => {
        const filled = buildBlackBook([print('p1', 3, 4), print('l1', 4, 3), print('p2', 3, 4)]);
        // title is pages[2] (right); p1 → pages[3] (left); l1 needs a left page: p2 fills pages[4]
        assert.deepEqual(filled.pages.slice(3, 7).map((page) => [page.kind, page.print?.id]), [
            ['print', 'p1'],
            ['print', 'p2'],
            ['spread-left', 'l1'],
            ['spread-right', 'l1'],
        ]);
        const blank = buildBlackBook([print('p1', 3, 4), print('l1', 4, 3)]);
        assert.deepEqual(blank.pages.slice(3, 7).map((page) => page.kind), ['print', 'blank', 'spread-left', 'spread-right']);
    });

    test('spreads: closed, open, closed from the back', () => {
        assert.deepEqual(spreadPages(book, 0), { left: null, right: book.pages[0] });
        assert.deepEqual(spreadPages(book, 1), { left: book.pages[1], right: book.pages[2] });
        assert.deepEqual(spreadPages(book, book.spreads - 1), { left: book.pages[book.pages.length - 1], right: null });
        assert.equal(clampSpread(book, -4), 0);
        assert.equal(clampSpread(book, 999), book.spreads - 1);
        for (let p = 0; p < book.pages.length; p++) {
            const { left, right } = spreadPages(book, spreadForPage(p));
            assert.ok(left?.index === p || right?.index === p, `page ${p}`);
        }
        const stops = printSpreads(book);
        assert.ok(stops.length > 0 && stops.every((s) => spreadPrints(book, s).length > 0));
        for (const s of stops) assert.ok(spreadPrints(book, s).length <= 2);
    });

    test('the read pages pile up on the left as you go', () => {
        const paper = 0.026;
        const first = stackThickness(book, 1, paper);
        assert.equal(first.left, 0);
        assert.ok(Math.abs(first.right - paper) < 1e-12);
        const last = stackThickness(book, book.spreads - 1, paper);
        assert.ok(Math.abs(last.left - paper) < 1e-12);
        assert.equal(last.right, 0);
        let previous = -1;
        for (let s = 0; s < book.spreads; s++) {
            const { left, right } = stackThickness(book, s, paper);
            assert.ok(Math.abs(left + right - paper) < 1e-12);
            assert.ok(left >= previous);
            previous = left;
        }
    });
});

/** A 64-bit difference hash of a picture as 16 hex digits: near-identical for a resized, recompressed or slightly cropped copy */
async function dHash(file: string): Promise<string> {
    const data: Buffer = await sharp(file).rotate().greyscale().resize(9, 8, { fit: 'fill' }).raw().toBuffer();
    let hex = '';
    for (let i = 0; i < 64; i += 4) {
        let nibble = 0;
        for (let b = i; b < i + 4; b++) {
            const [y, x] = [Math.floor(b / 8), b % 8];
            nibble = (nibble << 1) | (data[y * 9 + x] > data[y * 9 + x + 1] ? 1 : 0);
        }
        hex += nibble.toString(16);
    }
    return hex;
}

function hamming(a: string, b: string): number {
    let bits = 0;
    for (let i = 0; i < a.length; i++) for (let v = parseInt(a[i], 16) ^ parseInt(b[i], 16); v; v >>= 1) bits += v & 1;
    return bits;
}

/** The pictures the owner supplied on 2026-12-08 for the black book that went in */
const ADDED_2026_12_08 = [
    'blackbook-spray-character',
    'loaf-muzik-truck',
    'loaf-muzik-truck-face',
    'abandoned-building',
    'rooftop-razor-wire',
    'camo-letters-night',
    'blackbook-crown-outlines',
    'blackbook-marker-letters',
];

describe('the archive (components/gallery/prints)', () => {
    test('every print\'s file is in public/gallery at the size listed: long edge ≤ 2000 px, sRGB, no metadata left', async () => {
        assert.equal(new Set(galleryPrints.map((p) => p.id)).size, galleryPrints.length, 'ids are unique');
        for (const p of galleryPrints) {
            assert.equal(p.src, `/gallery/${p.id}.jpg`, p.id);
            const file = path.join(PUBLIC, p.src);
            assert.ok(fs.existsSync(file), `${p.id}: ${p.src}`);
            const meta = await sharp(file).metadata();
            assert.deepEqual([meta.width, meta.height], [p.width, p.height], `${p.id}: width and height match the file`);
            assert.ok(Math.max(p.width, p.height) <= 2000, `${p.id}: long edge`);
            assert.equal(meta.space, 'srgb', `${p.id}: sRGB`);
            assert.equal(meta.orientation, undefined, `${p.id}: orientation baked in`);
            for (const block of ['exif', 'icc', 'xmp', 'iptc'] as const) assert.equal(meta[block], undefined, `${p.id}: no ${block}`);
            assert.ok(p.blur.startsWith('data:image/webp;base64,'), `${p.id}: blur is a webp data URI`);
            const blur = await sharp(Buffer.from(p.blur.split(',')[1], 'base64')).metadata();
            assert.equal(blur.width, 12, `${p.id}: blur is 12 px wide`);
            assert.equal(blur.height, Math.round((12 * p.height) / p.width), `${p.id}: blur has the print's shape`);
        }
    });

    test('the room has pre-sized copies of every print in the book', () => {
        for (const p of roomBookPrints) {
            const widths = STATIC_IMAGE_WIDTHS[p.src];
            assert.ok(widths?.length, `${p.id}: in static-images.ts (run scripts/room/static-images.mts)`);
            for (const width of widths) assert.ok(fs.existsSync(path.join(PUBLIC, staticImagePath(p.src, width))), `${p.id}: ${width} px copy`);
        }
    });

    test('the owner\'s pictures of 2026-12-08 are in the book, a page each or across a spread', () => {
        for (const id of ADDED_2026_12_08) {
            const p = galleryPrints.find((entry) => entry.id === id);
            assert.ok(p, `${id} is a gallery print`);
            assert.ok(!ROOM_EXCLUDED_PRINTS.has(id), `${id} is not left out`);
            assert.ok(spreadForPrint(book, id) > 0, `${id} has a spread`);
            const pages = book.pages.filter((page) => page.print?.id === id).map((page) => page.kind);
            assert.deepEqual(pages, isLandscape(p) ? ['spread-left', 'spread-right'] : ['print'], id);
        }
    });

    test('the pictures of that delivery on hold are nowhere in the archive', async () => {
        // On hold until the owner answers. Neither name nor picture may turn up in prints.ts or
        // public/gallery; when the owner clears one, take it out of HELD. Each is caught by its
        // look as well (a 64-bit difference hash), so a copy under another name is too: a resized
        // or slightly cropped copy lands within 5–15 bits, the archive's prints 17 or more away
        const HELD = [
            { what: 'drawings on Priority Mail labels (whether to keep the USPS marks)', names: ['IMG_3400'], words: [/priority[\s-]?mail/i, /\busps\b/i, /postal/i], hash: '0d0e1f32333642e3' },
            { what: 'page dedicated to the label, signed by an artist outside it (no permission on record)', names: ['IMG_3401'], words: [/to[\s-]shadow/i], hash: 'f0110d25108c9c16' },
            { what: 'page signed by writers outside the label (no permission on record)', names: ['DB4E8232-492A-4860-9564-0FA656A8DA15', 'blackbook-new-year'], words: [], hash: '050121900ca22210' },
        ];
        const prints = fs.readFileSync(path.join(ROOT, 'src/components/gallery/prints.ts'), 'utf8');
        const files = fs.readdirSync(path.join(PUBLIC, 'gallery'));
        for (const { names, words } of HELD) {
            for (const name of names) {
                assert.ok(!prints.includes(name), `prints.ts names ${name}`);
                assert.ok(!files.some((file) => file.includes(name)), `public/gallery holds ${name}`);
            }
            for (const word of words) {
                assert.ok(!word.test(prints), `prints.ts mentions ${word}`);
                assert.ok(!files.some((file) => word.test(file)), `public/gallery has a file named for ${word}`);
            }
        }
        for (const file of files.filter((name) => /\.(jpe?g|png|webp)$/i.test(name))) {
            const hash = await dHash(path.join(PUBLIC, 'gallery', file));
            for (const { what, hash: held } of HELD) assert.ok(hamming(hash, held) > 16, `public/gallery/${file} looks like the held ${what}`);
        }
    });
});

describe('page curl', () => {
    test('flat on the right at the start, flat on the left at the end, bent in between', () => {
        const start = pageCurl(0);
        const end = pageCurl(1);
        assert.equal(start.angle, 0);
        assert.ok(Math.abs(start.curl) < 1e-9 && Math.abs(start.lift) < 1e-9);
        assert.ok(Math.abs(end.angle - Math.PI) < 1e-12);
        assert.ok(Math.abs(end.curl) < 1e-9 && Math.abs(end.lift) < 1e-9);
        let peak = 0;
        let previousAngle = -1;
        for (let i = 0; i <= 100; i++) {
            const shape = pageCurl(i / 100);
            assert.ok(shape.angle >= previousAngle);
            previousAngle = shape.angle;
            assert.ok(shape.curl >= 0 && shape.curl <= MAX_CURL);
            peak = Math.max(peak, shape.curl);
        }
        assert.ok(peak > MAX_CURL * 0.6);
        // The bend leads the swing: most of it comes before the page is upright
        assert.ok(pageCurl(0.35).curl > pageCurl(0.65).curl);
        assert.deepEqual(pageCurl(-1), pageCurl(0));
        assert.deepEqual(pageCurl(2), pageCurl(1));
    });

    test('a corner drag across the spread turns the page; a short one falls back unless flicked', () => {
        assert.equal(dragProgress(0, 200, 1), 0);
        assert.equal(dragProgress(-200, 200, 1), 0.5);
        assert.equal(dragProgress(-400, 200, 1), 1);
        assert.equal(dragProgress(300, 200, 1), 0);
        assert.equal(dragProgress(200, 200, -1), 0.5);
        assert.equal(dragProgress(-50, 0, 1), 0);
        assert.equal(settleTurn(0.6, 0), true);
        assert.equal(settleTurn(0.3, 0), false);
        assert.equal(settleTurn(0.2, 1.5), true);
        assert.equal(settleTurn(0.9, -1.5), false);
    });

    test('bending keeps the paper\'s length', () => {
        const width = 0.21;
        assert.deepEqual(bendPoint(0.1, 0, width), [0.1, 0]);
        for (const curl of [0.5, 1.5, MAX_CURL]) {
            const steps = 200;
            let arc = 0;
            let [px, py] = bendPoint(0, curl, width);
            for (let i = 1; i <= steps; i++) {
                const [x, y] = bendPoint((width * i) / steps, curl, width);
                arc += Math.hypot(x - px, y - py);
                [px, py] = [x, y];
            }
            assert.ok(Math.abs(arc - width) < 1e-4, String(arc));
            const [endX, endY] = bendPoint(width, curl, width);
            assert.ok(endX < width && endY > 0);
        }
    });
});
