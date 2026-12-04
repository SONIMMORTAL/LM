import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { galleryPrints, type GalleryPrint } from '../src/components/gallery/prints.ts';
import {
    MAX_CURL,
    bendPoint,
    buildBlackBook,
    clampSpread,
    dragProgress,
    isLandscape,
    pageCurl,
    printSpreads,
    settleTurn,
    spreadForPage,
    spreadForPrint,
    spreadPages,
    spreadPrints,
    stackThickness,
} from '../src/lib/room/blackbook.ts';

const book = buildBlackBook();

const print = (id: string, width: number, height: number): GalleryPrint => ({ id, src: `/gallery/${id}.jpg`, alt: id, caption: id, width, height, blur: '' });

describe('the black book', () => {
    test('every gallery print is in it once, in the gallery\'s order apart from gap-filling', () => {
        assert.equal(book.prints.length, galleryPrints.length);
        assert.deepEqual(new Set(book.prints.map((p) => p.id)), new Set(galleryPrints.map((p) => p.id)));
        for (const p of galleryPrints) assert.ok(spreadForPrint(book, p.id) > 0, p.id);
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
