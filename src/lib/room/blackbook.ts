/**
 * The black book on the coffee table: a portrait hardcover sketchbook holding the gallery's
 * prints (components/gallery/prints galleryPrints, less ROOM_EXCLUDED_PRINTS) in the order the
 * gallery reads them, and
 * the maths of turning its pages: which page is where, how thick each side's stack is as you
 * read, and how a page bends as it's dragged over.
 *
 * Pages and leaves: pages[0] is the front cover, pages[1] the inside front cover (endpaper);
 * leaf k carries pages[2k] on its front and pages[2k + 1] on its back; the last leaf is the
 * back board (inside back cover, back cover). Spread 0 is the closed book showing the front
 * cover; spread s ≥ 1 lies open on pages[2s − 1] (left) and pages[2s] (right); the last
 * spread is the book closed face down, showing the back cover. Turning forward from spread s
 * lifts leaf s over the spine.
 *
 * A portrait print fills one page; a landscape print runs across both pages of a spread, so it
 * always starts on a left page (a portrait print is brought forward to fill the gap when there
 * is one, else the page is left as a blank sheet).
 *
 * Pure data and functions with relative imports, so node's test runner can load it.
 */

import { galleryPrints, type GalleryPrint } from "../../components/gallery/prints.ts";

export type BookPageKind = "cover" | "endpaper" | "title" | "print" | "spread-left" | "spread-right" | "blank" | "back-cover";

export interface BookPage {
    index: number;
    kind: BookPageKind;
    /** The print on it ("print", "spread-left", "spread-right") */
    print?: GalleryPrint;
}

export interface BlackBook {
    pages: BookPage[];
    /** Leaves, the two boards included: pages.length / 2 */
    leaves: number;
    /** Spreads 0 (closed, front) to leaves (closed, back) */
    spreads: number;
    /** The prints in the order they appear */
    prints: GalleryPrint[];
}

/**
 * Archive prints the room leaves out, of the book as of the poster walls: the ones with other
 * companies' characters, marks or covers in the frame, and the ones signed by an artist outside
 * the label with no permission on record. art/posters.yaml lists the same files under
 * `excluded:` with the reasons, and tests/room-posters.test.mts keeps the two lists in step.
 * (The site's own /gallery page is the owner's call and isn't changed here.) Ids, not paths, so
 * scripts/room/static-images.mts can skip pre-sizing copies of them.
 */
export const ROOM_EXCLUDED_PRINTS: ReadonlySet<string> = new Set([
    "box-truck-spider",
    "box-truck-ladder",
    "box-truck-portrait",
    "blackbook-graveyard",
    "hallway-record",
    "dj-set",
    "blackbook-extra-ketchup",
    "noxer-canvas",
    "areo-clown",
]);

/** The gallery's prints that go in the room's book, in the gallery's order */
export const roomBookPrints: readonly GalleryPrint[] = galleryPrints.filter((print) => !ROOM_EXCLUDED_PRINTS.has(print.id));

/**
 * Wider than this (width / height) runs across a spread. A print only a little wider than square
 * would sit across the gutter barely wider than one page, the fold and the ribbon through the
 * middle of it, so it gets a page of its own instead
 */
export const LANDSCAPE_RATIO = 1.2;

export function isLandscape(print: Pick<GalleryPrint, "width" | "height">): boolean {
    return print.width / print.height > LANDSCAPE_RATIO;
}

/** The book's pages from the prints, in order (see the file comment for the rules) */
export function buildBlackBook(prints: ReadonlyArray<GalleryPrint> = roomBookPrints): BlackBook {
    const pages: Array<Omit<BookPage, "index">> = [{ kind: "cover" }, { kind: "endpaper" }, { kind: "title" }];
    const queue = [...prints];
    const placed: GalleryPrint[] = [];
    // pages.length is odd while the next free page is a left page (pages[1] is the first left)
    const onLeft = () => pages.length % 2 === 1;

    while (queue.length) {
        const print = queue.shift() as GalleryPrint;
        if (!isLandscape(print)) {
            pages.push({ kind: "print", print });
            placed.push(print);
            continue;
        }
        if (!onLeft()) {
            // The right-hand page is free: fill it with the next portrait print, or leave it blank
            const filler = queue.findIndex((next) => !isLandscape(next));
            if (filler >= 0) {
                const [portrait] = queue.splice(filler, 1);
                pages.push({ kind: "print", print: portrait });
                placed.push(portrait);
            } else pages.push({ kind: "blank" });
        }
        pages.push({ kind: "spread-left", print }, { kind: "spread-right", print });
        placed.push(print);
    }

    // Close on a right-hand page, then the inside back cover (a left page) and the back cover
    if (onLeft()) pages.push({ kind: "blank" });
    pages.push({ kind: "endpaper" }, { kind: "back-cover" });
    const indexed = pages.map((page, index) => ({ ...page, index }));
    const leaves = indexed.length / 2;
    return { pages: indexed, leaves, spreads: leaves + 1, prints: placed };
}

export function clampSpread(book: BlackBook, spread: number): number {
    return Math.min(book.spreads - 1, Math.max(0, Math.round(spread)));
}

/** What a spread shows: the left and right pages (null where the book is closed) */
export function spreadPages(book: BlackBook, spread: number): { left: BookPage | null; right: BookPage | null } {
    const s = clampSpread(book, spread);
    if (s === 0) return { left: null, right: book.pages[0] };
    if (s === book.spreads - 1) return { left: book.pages[book.pages.length - 1], right: null };
    return { left: book.pages[2 * s - 1], right: book.pages[2 * s] };
}

/** The spread a page is seen on */
export function spreadForPage(pageIndex: number): number {
    return pageIndex === 0 ? 0 : Math.floor((pageIndex + 1) / 2);
}

/** The spread a print is on, or -1 */
export function spreadForPrint(book: BlackBook, printId: string): number {
    const page = book.pages.find((entry) => entry.print?.id === printId);
    return page ? spreadForPage(page.index) : -1;
}

/** The prints a spread shows (one across a spread, up to two side by side), left first */
export function spreadPrints(book: BlackBook, spread: number): GalleryPrint[] {
    const { left, right } = spreadPages(book, spread);
    const prints: GalleryPrint[] = [];
    for (const page of [left, right]) if (page?.print && !prints.includes(page.print)) prints.push(page.print);
    return prints;
}

/** The spreads with prints on them, in order: where arrow keys and "next" stop */
export function printSpreads(book: BlackBook): number[] {
    const spreads: number[] = [];
    for (let s = 1; s < book.spreads - 1; s++) if (spreadPrints(book, s).length) spreads.push(s);
    return spreads;
}

/**
 * How thick the pages under each side are at a spread, from the total paper thickness: the
 * read leaves pile on the left, the rest on the right (boards not included)
 */
export function stackThickness(book: BlackBook, spread: number, paperThickness: number): { left: number; right: number } {
    const inner = Math.max(1, book.leaves - 2);
    const s = clampSpread(book, spread);
    const turned = Math.min(inner, Math.max(0, s - 1));
    return { left: (paperThickness * turned) / inner, right: (paperThickness * (inner - turned)) / inner };
}

// ── Page curl ──────────────────────────────────────────────────────────────────

/** The most a page bends mid-turn, radians of arc across its width */
export const MAX_CURL = 2.4;

function smoothstep(t: number): number {
    const x = Math.min(1, Math.max(0, t));
    return x * x * (3 - 2 * x);
}

export interface PageCurl {
    /** The leaf's turn about the spine: 0 lying on the right, π lying on the left */
    angle: number;
    /** How much it bends along its width, radians of arc (0 flat) */
    curl: number;
    /** Lift off the stack at the spine, as a fraction of the page width */
    lift: number;
}

/**
 * The page's shape at a point of its turn (`progress` 0 lying right … 1 lying left). It rises
 * slowly, swings fastest over the top, and settles; the bend peaks early (the paper lags the
 * hand that lifts it) and is gone by the time it lands.
 */
export function pageCurl(progress: number): PageCurl {
    const p = Math.min(1, Math.max(0, progress));
    const angle = Math.PI * smoothstep(p);
    const curl = MAX_CURL * Math.sin(Math.PI * Math.pow(p, 0.75)) * (1 - p * 0.35);
    const lift = 0.04 * Math.sin(Math.PI * p);
    return { angle, curl: Math.max(0, curl), lift };
}

/**
 * Turn progress from a corner drag: the pointer's travel across the spread from where the
 * drag began, `pageWidth` being the width of one page on screen. Turning forward the corner
 * starts on the right (+x) and travels left; back, the other way.
 */
export function dragProgress(dx: number, pageWidth: number, direction: 1 | -1): number {
    if (pageWidth <= 0) return 0;
    return Math.min(1, Math.max(0, (-dx * direction) / (2 * pageWidth)));
}

/** Whether a released drag completes the turn: past halfway, or flicked onward fast enough */
export function settleTurn(progress: number, velocity: number): boolean {
    if (Math.abs(velocity) > 0.8) return velocity > 0;
    return progress >= 0.5;
}

/**
 * A point on a bending page, in the leaf's own plane before its turn: `u` is the distance
 * from the spine (0 … width) and the page wraps round a cylinder whose arc over the full
 * width is `curl` radians. Returns [x along the page, y lifted off it]; arc length is kept, so
 * the page never stretches.
 */
export function bendPoint(u: number, curl: number, width: number): [number, number] {
    if (Math.abs(curl) < 1e-6) return [u, 0];
    const radius = width / curl;
    const theta = u / radius;
    return [radius * Math.sin(theta), radius * (1 - Math.cos(theta))];
}
