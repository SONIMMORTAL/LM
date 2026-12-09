/**
 * Pixel sizes of the textures the room draws for itself (canvases and atlases), by tier and
 * device. Pure, so the tests can hold Mid and High to the sizes they always had.
 *
 * A Low phone has the tightest texture budget (64 MB, tier.ts textureMBPhone) and the smallest
 * picture: Low renders at DPR 1, so a phone's canvas is about 390 × 844 pixels. On it an open
 * black-book page is about 150 px wide, the whole stereo about 130 and a crate cover about 100
 * tall, so every print below is still drawn at least about as large as it shows, and halving one
 * keeps its mip levels and saves three quarters of its bytes. Desktop Low keeps its sizes except
 * the stereo's print, whose 1024² atlas was drawn at three times screen density.
 *
 * "Phone" is the room's own test (components/room/probe readPhoneViewport: narrower than 1024 px
 * or a coarse pointer), so a Low tablet, a phone on its side and a narrow desktop window take
 * these sizes too. On purpose: they also get the phone's 64 MB budget, which the desktop sizes
 * would overrun at the book. On a tablet's bigger canvas the prints read softer (covers and
 * sleeves magnified two or three times); nothing goes missing.
 */

import { TIER_BUDGETS, type QualityTier } from "./tier.ts";

export interface RoomTextureSizes {
    /** The stereo's printed labels in one atlas: pixels per metre of print, and the atlas width */
    stereoPrint: { ppm: number; width: number };
    /** One black-book page, px wide (a spread is two) */
    bookPage: number;
    /** One magazine page, px wide */
    magazinePage: number;
    /** The rack bay's painted wall, px across its 3.8 m */
    bayWall: number;
    /** The crate's printed cardboard, px wide (half as tall) */
    crateCardboard: number;
    /** One crate divider card, px wide */
    dividerCard: number;
    /** One crate cover in the cover atlas (shared with the new-release display), px */
    coverCell: number;
    /** One DVD sleeve in the tower's sleeve atlas, px wide (360 / 256 as tall) */
    dvdSleeveCell: number;
    /** One DVD spine in the tower's spine atlas, px wide */
    dvdSpineCell: number;
}

/** The sizes for a tier on this device */
export function roomTextureSizes(tier: QualityTier, isPhone: boolean): RoomTextureSizes {
    const budget = TIER_BUDGETS[tier];
    const low = tier === "low";
    const lowPhone = low && isPhone;
    const small = low || isPhone;
    // Each page: 1024 on High, 768 on desktop Mid (its spreads are 14.8 MB a piece at 1024, with
    // three or four held while it's open), 512 on Low desktops and Mid phones, 384 on Low phones
    const page = Math.min(lowPhone ? 384 : small ? 512 : tier === "high" ? 1024 : 768, budget.maxTextureSize / 2);
    return {
        // About three times screen density at the stereo station on Mid and High; Low draws half
        stereoPrint: low ? { ppm: 1400, width: 512 } : { ppm: 2800, width: 1024 },
        bookPage: page,
        magazinePage: page,
        // 2048 px across 3.8 m on desktop Mid and High; 1024 on Low desktops and Mid phones
        bayWall: Math.min(budget.maxTextureSize, lowPhone ? 512 : small ? 1024 : 2048),
        crateCardboard: lowPhone ? 512 : small ? 1024 : 2048,
        dividerCard: lowPhone ? 128 : low ? 256 : 384,
        coverCell: lowPhone ? 128 : budget.atlasCell,
        dvdSleeveCell: lowPhone ? 128 : 256,
        dvdSpineCell: lowPhone ? 192 : low ? 384 : 512,
    };
}

// ── Canvas dimensions the texture makers share with the tests ────────────────

/** A black-book or magazine spread canvas (textures/book-pages) */
export interface PageFormat {
    /** One page, px */
    pageW: number;
    pageH: number;
    /** The page-edge strip under the pages, px */
    edge: number;
    /** The whole canvas: two pages wide, the pages plus the strip high */
    width: number;
    height: number;
    /** v where the pages start (the strip lies below it) */
    vFrom: number;
}

/** A spread canvas for pages `pageW` px wide whose width / height is `aspect` */
export function pageFormat(pageW: number, aspect: number): PageFormat {
    const pageH = Math.round(pageW / aspect);
    const edge = Math.max(8, Math.round(pageW / 32));
    return { pageW, pageH, edge, width: pageW * 2, height: pageH + edge, vFrom: edge / (pageH + edge) };
}

/** An Amaray sleeve's spine is 190 × 14 mm */
export const DVD_SPINE_ASPECT = 190 / 14;
/** And its front 135 × 190 mm */
export const DVD_SLEEVE_ASPECT = 135 / 190;

/** A grid atlas: its cells, and the canvas they make */
export interface GridAtlasSize {
    cellW: number;
    cellH: number;
    columns: number;
    rows: number;
    width: number;
    height: number;
}

/**
 * The DVD tower's spine atlas (textures/dvd-atlas buildSpineAtlas) for `count` videos: two
 * columns of `cellWidth`-wide cells, narrowed a fifth at a time while a long shelf would pass
 * `maxSize` and the cells are still wider than 192 px, the height rounded up to a multiple of 4
 * and capped at `maxSize` (spines past it aren't drawn)
 */
export function spineAtlasSize(count: number, cellWidth: number, maxSize: number): GridAtlasSize {
    const columns = 2;
    let cellW = cellWidth;
    let cellH = Math.round(cellW / DVD_SPINE_ASPECT);
    const rows = Math.max(1, Math.ceil(count / columns));
    while (rows * cellH > maxSize && cellW > 192) {
        cellW = Math.round(cellW * 0.8);
        cellH = Math.round(cellW / DVD_SPINE_ASPECT);
    }
    return { cellW, cellH, columns, rows, width: cellW * columns, height: Math.min(maxSize, Math.ceil((rows * cellH) / 4) * 4) };
}

/** The DVD tower's sleeve atlas (textures/dvd-atlas createSleeveAtlas): 4 × 2 cells `cellWidth` wide */
export function sleeveAtlasSize(cellWidth: number): GridAtlasSize {
    const columns = 4;
    const rows = 2;
    const cellW = Math.round(cellWidth);
    const cellH = Math.round(cellW / DVD_SLEEVE_ASPECT);
    return { cellW, cellH, columns, rows, width: cellW * columns, height: cellH * rows };
}
