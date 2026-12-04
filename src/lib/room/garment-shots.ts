/**
 * The room's pictures of the merch: Printful's own mockup-generator renders of every product in
 * every colour it sells (the product's real print files at their saved positions, flat, no
 * model), made transparent and framed for the rack. Two embroidered jackets the generator can't
 * draw as sold use the store's own Printful mockups instead (source "store"). Written by
 * scripts/room/printful-shots.mts: change the script and run it again rather than editing this
 * file.
 *
 * Garments, per colour:
 *  - front: 720 × 800 for the rail, framed like public/shop-rack (the hanger point is the
 *    frame's top centre: a collar's top 92 px down, a hood's 46);
 *  - front2x: 1440 × 1600, the same framing, for the close-up;
 *  - back / back2x: the back in the same frame. When nothing is printed on the back it is the
 *    blank garment as Printful renders it (backBlank), never another colour's or product's back;
 *  - atlas: 256 × 284, for a texture atlas of the whole rail;
 *  - bounds: the garment's box in the frame as fractions [left, top, width, height].
 * Accessories: one front each, 720 on its long side (width × height given), and a 256 atlas copy.
 *
 * Keyed by Printful sync product id, then the colour as Printful names it; "default" for a
 * product sold in one unnamed colour (the pillow, the clear case). Pure data and functions with
 * relative imports, so node's test runner can load it.
 */

import type { RoomAccessory, RoomColour, RoomGarment, RoomRackResponse } from "./rack.ts";

export type FrameBounds = readonly [left: number, top: number, width: number, height: number];

export interface GarmentShot {
    front: string;
    front2x: string;
    back: string | null;
    back2x: string | null;
    atlas: string;
    bounds: FrameBounds;
    /** The back shows the garment with nothing printed on it */
    backBlank: boolean;
    /**
     * "printful": rendered for the room by Printful's mockup generator; "store": the store's own
     * Printful mockup of that colour (where the generator can't draw the print as it's sold;
     * 800 px, so its close-up is softer); "cutout": the hand-made public/shop-rack picture
     */
    source: "printful" | "store" | "cutout";
}

export interface AccessoryShot {
    front: string;
    atlas: string;
    width: number;
    height: number;
}

/** The colour key for products sold in one unnamed colour */
export const NO_COLOUR = "default";

/** The rail frame and its close-up and atlas sizes, in pixels */
export const GARMENT_FRAME = { width: 720, height: 800 } as const;
export const GARMENT_FRAME_2X = { width: 1440, height: 1600 } as const;
export const GARMENT_ATLAS = { width: 256, height: 284 } as const;
export const ACCESSORY_MAX_SIDE = 720;
export const ACCESSORY_ATLAS_MAX_SIDE = 256;

export const GARMENT_SHOTS: Readonly<Record<number, Readonly<Record<string, GarmentShot>>>> = {
    // Live from the Dungeon heavyweight t-shirt
    391192180: {
        "Black": {"front":"/room/merch/391192180/black-front.webp","front2x":"/room/merch/391192180/black-front@2x.webp","back":"/room/merch/391192180/black-back.webp","back2x":"/room/merch/391192180/black-back@2x.webp","atlas":"/room/merch/391192180/black-atlas.webp","bounds":[0.0347,0.115,0.9306,0.7613],"backBlank":false,"source":"printful"},
        "White": {"front":"/room/merch/391192180/white-front.webp","front2x":"/room/merch/391192180/white-front@2x.webp","back":"/room/merch/391192180/white-back.webp","back2x":"/room/merch/391192180/white-back@2x.webp","atlas":"/room/merch/391192180/white-atlas.webp","bounds":[0.0347,0.115,0.9306,0.7613],"backBlank":false,"source":"printful"},
    },
    // Knowledge Born box tee
    391353874: {
        "Black": {"front":"/room/merch/391353874/black-front.webp","front2x":"/room/merch/391353874/black-front@2x.webp","back":"/room/merch/391353874/black-back.webp","back2x":"/room/merch/391353874/black-back@2x.webp","atlas":"/room/merch/391353874/black-atlas.webp","bounds":[0.0347,0.115,0.9306,0.735],"backBlank":false,"source":"printful"},
        "Navy Blazer": {"front":"/room/merch/391353874/navy-blazer-front.webp","front2x":"/room/merch/391353874/navy-blazer-front@2x.webp","back":"/room/merch/391353874/navy-blazer-back.webp","back2x":"/room/merch/391353874/navy-blazer-back@2x.webp","atlas":"/room/merch/391353874/navy-blazer-atlas.webp","bounds":[0.0347,0.115,0.9306,0.735],"backBlank":false,"source":"printful"},
    },
    // Black Panther Crop Hoodie
    391355586: {
        "Black": {"front":"/room/merch/391355586/black-front.webp","front2x":"/room/merch/391355586/black-front@2x.webp","back":"/room/merch/391355586/black-back.webp","back2x":"/room/merch/391355586/black-back@2x.webp","atlas":"/room/merch/391355586/black-atlas.webp","bounds":[0.0083,0.0575,0.9833,0.635],"backBlank":false,"source":"printful"},
        "Military Green": {"front":"/room/merch/391355586/military-green-front.webp","front2x":"/room/merch/391355586/military-green-front@2x.webp","back":"/room/merch/391355586/military-green-back.webp","back2x":"/room/merch/391355586/military-green-back@2x.webp","atlas":"/room/merch/391355586/military-green-atlas.webp","bounds":[0.0083,0.0575,0.9833,0.635],"backBlank":false,"source":"printful"},
        "Storm": {"front":"/room/merch/391355586/storm-front.webp","front2x":"/room/merch/391355586/storm-front@2x.webp","back":"/room/merch/391355586/storm-back.webp","back2x":"/room/merch/391355586/storm-back@2x.webp","atlas":"/room/merch/391355586/storm-atlas.webp","bounds":[0.0083,0.0575,0.9833,0.635],"backBlank":false,"source":"printful"},
    },
    // More Life Women’s crop top
    391356431: {
        "Black": {"front":"/room/merch/391356431/black-front.webp","front2x":"/room/merch/391356431/black-front@2x.webp","back":"/room/merch/391356431/black-back.webp","back2x":"/room/merch/391356431/black-back@2x.webp","atlas":"/room/merch/391356431/black-atlas.webp","bounds":[0.0347,0.115,0.9306,0.5413],"backBlank":false,"source":"printful"},
        "Mineral": {"front":"/room/merch/391356431/mineral-front.webp","front2x":"/room/merch/391356431/mineral-front@2x.webp","back":"/room/merch/391356431/mineral-back.webp","back2x":"/room/merch/391356431/mineral-back@2x.webp","atlas":"/room/merch/391356431/mineral-atlas.webp","bounds":[0.0347,0.115,0.9306,0.5413],"backBlank":false,"source":"printful"},
        "Hazy Pink": {"front":"/room/merch/391356431/hazy-pink-front.webp","front2x":"/room/merch/391356431/hazy-pink-front@2x.webp","back":"/room/merch/391356431/hazy-pink-back.webp","back2x":"/room/merch/391356431/hazy-pink-back@2x.webp","atlas":"/room/merch/391356431/hazy-pink-atlas.webp","bounds":[0.0347,0.115,0.9306,0.5413],"backBlank":false,"source":"printful"},
        "Bubblegum": {"front":"/room/merch/391356431/bubblegum-front.webp","front2x":"/room/merch/391356431/bubblegum-front@2x.webp","back":"/room/merch/391356431/bubblegum-back.webp","back2x":"/room/merch/391356431/bubblegum-back@2x.webp","atlas":"/room/merch/391356431/bubblegum-atlas.webp","bounds":[0.0347,0.115,0.9306,0.5413],"backBlank":false,"source":"printful"},
        "White": {"front":"/room/merch/391356431/white-front.webp","front2x":"/room/merch/391356431/white-front@2x.webp","back":"/room/merch/391356431/white-back.webp","back2x":"/room/merch/391356431/white-back@2x.webp","atlas":"/room/merch/391356431/white-atlas.webp","bounds":[0.0347,0.115,0.9306,0.5413],"backBlank":false,"source":"printful"},
    },
    // Knowledge Born Organic cotton kids t-shirt
    391520658: {
        "Black": {"front":"/room/merch/391520658/black-front.webp","front2x":"/room/merch/391520658/black-front@2x.webp","back":"/room/merch/391520658/black-back.webp","back2x":"/room/merch/391520658/black-back@2x.webp","atlas":"/room/merch/391520658/black-atlas.webp","bounds":[0.1389,0.115,0.7222,0.5975],"backBlank":false,"source":"printful"},
        "French Navy": {"front":"/room/merch/391520658/french-navy-front.webp","front2x":"/room/merch/391520658/french-navy-front@2x.webp","back":"/room/merch/391520658/french-navy-back.webp","back2x":"/room/merch/391520658/french-navy-back@2x.webp","atlas":"/room/merch/391520658/french-navy-atlas.webp","bounds":[0.1389,0.115,0.7222,0.5975],"backBlank":false,"source":"printful"},
    },
    // Lost City Toddler t-shirt
    391522739: {
        "Black": {"front":"/room/merch/391522739/black-front.webp","front2x":"/room/merch/391522739/black-front@2x.webp","back":"/room/merch/391522739/black-back.webp","back2x":"/room/merch/391522739/black-back@2x.webp","atlas":"/room/merch/391522739/black-atlas.webp","bounds":[0.1389,0.115,0.7222,0.59],"backBlank":true,"source":"printful"},
        "Navy": {"front":"/room/merch/391522739/navy-front.webp","front2x":"/room/merch/391522739/navy-front@2x.webp","back":"/room/merch/391522739/navy-back.webp","back2x":"/room/merch/391522739/navy-back@2x.webp","atlas":"/room/merch/391522739/navy-atlas.webp","bounds":[0.1389,0.115,0.7222,0.59],"backBlank":true,"source":"printful"},
        "Heather": {"front":"/room/merch/391522739/heather-front.webp","front2x":"/room/merch/391522739/heather-front@2x.webp","back":"/room/merch/391522739/heather-back.webp","back2x":"/room/merch/391522739/heather-back@2x.webp","atlas":"/room/merch/391522739/heather-atlas.webp","bounds":[0.1389,0.115,0.7222,0.59],"backBlank":true,"source":"printful"},
        "Light Blue": {"front":"/room/merch/391522739/light-blue-front.webp","front2x":"/room/merch/391522739/light-blue-front@2x.webp","back":"/room/merch/391522739/light-blue-back.webp","back2x":"/room/merch/391522739/light-blue-back@2x.webp","atlas":"/room/merch/391522739/light-blue-atlas.webp","bounds":[0.1389,0.115,0.7222,0.59],"backBlank":true,"source":"printful"},
        "White": {"front":"/room/merch/391522739/white-front.webp","front2x":"/room/merch/391522739/white-front@2x.webp","back":"/room/merch/391522739/white-back.webp","back2x":"/room/merch/391522739/white-back@2x.webp","atlas":"/room/merch/391522739/white-atlas.webp","bounds":[0.1389,0.115,0.7222,0.59],"backBlank":true,"source":"printful"},
    },
    // Lost City Unisex oversized hoodie
    391523559: {
        "Black": {"front":"/room/merch/391523559/black-front.webp","front2x":"/room/merch/391523559/black-front@2x.webp","back":"/room/merch/391523559/black-back.webp","back2x":"/room/merch/391523559/black-back@2x.webp","atlas":"/room/merch/391523559/black-atlas.webp","bounds":[0.1458,0.0575,0.7083,0.8875],"backBlank":true,"source":"printful"},
        "Pine Green": {"front":"/room/merch/391523559/pine-green-front.webp","front2x":"/room/merch/391523559/pine-green-front@2x.webp","back":"/room/merch/391523559/pine-green-back.webp","back2x":"/room/merch/391523559/pine-green-back@2x.webp","atlas":"/room/merch/391523559/pine-green-atlas.webp","bounds":[0.1458,0.0575,0.7083,0.8875],"backBlank":true,"source":"printful"},
        "Cobalt": {"front":"/room/merch/391523559/cobalt-front.webp","front2x":"/room/merch/391523559/cobalt-front@2x.webp","back":"/room/merch/391523559/cobalt-back.webp","back2x":"/room/merch/391523559/cobalt-back@2x.webp","atlas":"/room/merch/391523559/cobalt-atlas.webp","bounds":[0.1458,0.0575,0.7083,0.8875],"backBlank":true,"source":"printful"},
        "Athletic Heather": {"front":"/room/merch/391523559/athletic-heather-front.webp","front2x":"/room/merch/391523559/athletic-heather-front@2x.webp","back":"/room/merch/391523559/athletic-heather-back.webp","back2x":"/room/merch/391523559/athletic-heather-back@2x.webp","atlas":"/room/merch/391523559/athletic-heather-atlas.webp","bounds":[0.1458,0.0575,0.7083,0.8875],"backBlank":true,"source":"printful"},
    },
    // Lost City Unisex heavyweight t-shirt
    391525654: {
        "Black": {"front":"/room/merch/391525654/black-front.webp","front2x":"/room/merch/391525654/black-front@2x.webp","back":"/room/merch/391525654/black-back.webp","back2x":"/room/merch/391525654/black-back@2x.webp","atlas":"/room/merch/391525654/black-atlas.webp","bounds":[0.0347,0.115,0.9306,0.7613],"backBlank":false,"source":"printful"},
        "Red": {"front":"/room/merch/391525654/red-front.webp","front2x":"/room/merch/391525654/red-front@2x.webp","back":"/room/merch/391525654/red-back.webp","back2x":"/room/merch/391525654/red-back@2x.webp","atlas":"/room/merch/391525654/red-atlas.webp","bounds":[0.0347,0.115,0.9306,0.7613],"backBlank":false,"source":"printful"},
        "Burnt orange": {"front":"/room/merch/391525654/burnt-orange-front.webp","front2x":"/room/merch/391525654/burnt-orange-front@2x.webp","back":"/room/merch/391525654/burnt-orange-back.webp","back2x":"/room/merch/391525654/burnt-orange-back@2x.webp","atlas":"/room/merch/391525654/burnt-orange-atlas.webp","bounds":[0.0347,0.115,0.9306,0.7613],"backBlank":false,"source":"printful"},
        "Violet": {"front":"/room/merch/391525654/violet-front.webp","front2x":"/room/merch/391525654/violet-front@2x.webp","back":"/room/merch/391525654/violet-back.webp","back2x":"/room/merch/391525654/violet-back@2x.webp","atlas":"/room/merch/391525654/violet-atlas.webp","bounds":[0.0347,0.115,0.9306,0.7613],"backBlank":false,"source":"printful"},
        "Seafoam": {"front":"/room/merch/391525654/seafoam-front.webp","front2x":"/room/merch/391525654/seafoam-front@2x.webp","back":"/room/merch/391525654/seafoam-back.webp","back2x":"/room/merch/391525654/seafoam-back@2x.webp","atlas":"/room/merch/391525654/seafoam-atlas.webp","bounds":[0.0347,0.115,0.9306,0.7613],"backBlank":false,"source":"printful"},
        "Bay": {"front":"/room/merch/391525654/bay-front.webp","front2x":"/room/merch/391525654/bay-front@2x.webp","back":"/room/merch/391525654/bay-back.webp","back2x":"/room/merch/391525654/bay-back@2x.webp","atlas":"/room/merch/391525654/bay-atlas.webp","bounds":[0.0347,0.115,0.9306,0.7613],"backBlank":false,"source":"printful"},
        "White": {"front":"/room/merch/391525654/white-front.webp","front2x":"/room/merch/391525654/white-front@2x.webp","back":"/room/merch/391525654/white-back.webp","back2x":"/room/merch/391525654/white-back@2x.webp","atlas":"/room/merch/391525654/white-atlas.webp","bounds":[0.0347,0.115,0.9306,0.7613],"backBlank":false,"source":"printful"},
    },
    // Embroidered Loaf Records Champion Packable Jacket
    391526526: {
        "Black": {"front":"/room/merch/391526526/black-front.webp","front2x":"/room/merch/391526526/black-front@2x.webp","back":null,"back2x":null,"atlas":"/room/merch/391526526/black-atlas.webp","bounds":[0.1,0.0575,0.8014,0.8875],"backBlank":false,"source":"store"},
    },
    // Loaf Bear Toddler Short Sleeve Tee
    391530590: {
        "Black": {"front":"/room/merch/391530590/black-front.webp","front2x":"/room/merch/391530590/black-front@2x.webp","back":"/room/merch/391530590/black-back.webp","back2x":"/room/merch/391530590/black-back@2x.webp","atlas":"/room/merch/391530590/black-atlas.webp","bounds":[0.1389,0.115,0.7222,0.5713],"backBlank":false,"source":"printful"},
        "Heather Columbia Blue": {"front":"/room/merch/391530590/heather-columbia-blue-front.webp","front2x":"/room/merch/391530590/heather-columbia-blue-front@2x.webp","back":"/room/merch/391530590/heather-columbia-blue-back.webp","back2x":"/room/merch/391530590/heather-columbia-blue-back@2x.webp","atlas":"/room/merch/391530590/heather-columbia-blue-atlas.webp","bounds":[0.1389,0.115,0.7222,0.5713],"backBlank":false,"source":"printful"},
        "Pink": {"front":"/room/merch/391530590/pink-front.webp","front2x":"/room/merch/391530590/pink-front@2x.webp","back":"/room/merch/391530590/pink-back.webp","back2x":"/room/merch/391530590/pink-back@2x.webp","atlas":"/room/merch/391530590/pink-atlas.webp","bounds":[0.1389,0.115,0.7222,0.5713],"backBlank":false,"source":"printful"},
        "White": {"front":"/room/merch/391530590/white-front.webp","front2x":"/room/merch/391530590/white-front@2x.webp","back":"/room/merch/391530590/white-back.webp","back2x":"/room/merch/391530590/white-back@2x.webp","atlas":"/room/merch/391530590/white-atlas.webp","bounds":[0.1389,0.115,0.7222,0.5713],"backBlank":false,"source":"printful"},
    },
    // Loaf Bear Unisex Oversized Hoodie
    391557994: {
        "Black": {"front":"/room/merch/391557994/black-front.webp","front2x":"/room/merch/391557994/black-front@2x.webp","back":"/room/merch/391557994/black-back.webp","back2x":"/room/merch/391557994/black-back@2x.webp","atlas":"/room/merch/391557994/black-atlas.webp","bounds":[0.1458,0.0575,0.7083,0.8875],"backBlank":true,"source":"printful"},
        "Pine Green": {"front":"/room/merch/391557994/pine-green-front.webp","front2x":"/room/merch/391557994/pine-green-front@2x.webp","back":"/room/merch/391557994/pine-green-back.webp","back2x":"/room/merch/391557994/pine-green-back@2x.webp","atlas":"/room/merch/391557994/pine-green-atlas.webp","bounds":[0.1458,0.0575,0.7083,0.8875],"backBlank":true,"source":"printful"},
        "Cobalt": {"front":"/room/merch/391557994/cobalt-front.webp","front2x":"/room/merch/391557994/cobalt-front@2x.webp","back":"/room/merch/391557994/cobalt-back.webp","back2x":"/room/merch/391557994/cobalt-back@2x.webp","atlas":"/room/merch/391557994/cobalt-atlas.webp","bounds":[0.1458,0.0575,0.7083,0.8875],"backBlank":true,"source":"printful"},
        "Athletic Heather": {"front":"/room/merch/391557994/athletic-heather-front.webp","front2x":"/room/merch/391557994/athletic-heather-front@2x.webp","back":"/room/merch/391557994/athletic-heather-back.webp","back2x":"/room/merch/391557994/athletic-heather-back@2x.webp","atlas":"/room/merch/391557994/athletic-heather-atlas.webp","bounds":[0.1458,0.0575,0.7083,0.8875],"backBlank":true,"source":"printful"},
    },
    // Loaf Bear Men's Fleece Shorts
    391559749: {
        "Black": {"front":"/room/merch/391559749/black-front.webp","front2x":"/room/merch/391559749/black-front@2x.webp","back":"/room/merch/391559749/black-back.webp","back2x":"/room/merch/391559749/black-back@2x.webp","atlas":"/room/merch/391559749/black-atlas.webp","bounds":[0.1667,0.125,0.6667,0.5713],"backBlank":true,"source":"printful"},
        "White": {"front":"/room/merch/391559749/white-front.webp","front2x":"/room/merch/391559749/white-front@2x.webp","back":"/room/merch/391559749/white-back.webp","back2x":"/room/merch/391559749/white-back@2x.webp","atlas":"/room/merch/391559749/white-atlas.webp","bounds":[0.1667,0.125,0.6667,0.5713],"backBlank":true,"source":"printful"},
    },
    // Loaf Puffer Bears Oversized Heavyweight Sweatshirt
    391563208: {
        "Black": {"front":"/room/merch/391563208/black-front.webp","front2x":"/room/merch/391563208/black-front@2x.webp","back":"/room/merch/391563208/black-back.webp","back2x":"/room/merch/391563208/black-back@2x.webp","atlas":"/room/merch/391563208/black-atlas.webp","bounds":[0.0347,0.115,0.9306,0.8],"backBlank":false,"source":"printful"},
        "Maroon": {"front":"/room/merch/391563208/maroon-front.webp","front2x":"/room/merch/391563208/maroon-front@2x.webp","back":"/room/merch/391563208/maroon-back.webp","back2x":"/room/merch/391563208/maroon-back@2x.webp","atlas":"/room/merch/391563208/maroon-atlas.webp","bounds":[0.0347,0.115,0.9306,0.8],"backBlank":false,"source":"printful"},
        "Dust": {"front":"/room/merch/391563208/dust-front.webp","front2x":"/room/merch/391563208/dust-front@2x.webp","back":"/room/merch/391563208/dust-back.webp","back2x":"/room/merch/391563208/dust-back@2x.webp","atlas":"/room/merch/391563208/dust-atlas.webp","bounds":[0.0347,0.115,0.9306,0.8],"backBlank":false,"source":"printful"},
        "Athletic Heather": {"front":"/room/merch/391563208/athletic-heather-front.webp","front2x":"/room/merch/391563208/athletic-heather-front@2x.webp","back":"/room/merch/391563208/athletic-heather-back.webp","back2x":"/room/merch/391563208/athletic-heather-back@2x.webp","atlas":"/room/merch/391563208/athletic-heather-atlas.webp","bounds":[0.0347,0.115,0.9306,0.8],"backBlank":false,"source":"printful"},
        "White": {"front":"/room/merch/391563208/white-front.webp","front2x":"/room/merch/391563208/white-front@2x.webp","back":"/room/merch/391563208/white-back.webp","back2x":"/room/merch/391563208/white-back@2x.webp","atlas":"/room/merch/391563208/white-atlas.webp","bounds":[0.0347,0.115,0.9306,0.8],"backBlank":false,"source":"printful"},
    },
    // Loaf Films Shell Jacket
    391575964: {
        "Black": {"front":"/room/merch/391575964/black-front.webp","front2x":"/room/merch/391575964/black-front@2x.webp","back":null,"back2x":null,"atlas":"/room/merch/391575964/black-atlas.webp","bounds":[0.0347,0.115,0.9306,0.69],"backBlank":false,"source":"store"},
        "Collegiate Navy": {"front":"/room/merch/391575964/collegiate-navy-front.webp","front2x":"/room/merch/391575964/collegiate-navy-front@2x.webp","back":null,"back2x":null,"atlas":"/room/merch/391575964/collegiate-navy-atlas.webp","bounds":[0.0347,0.115,0.9306,0.69],"backBlank":false,"source":"store"},
    },
    // Jeeps Men’s Long Sleeve Shirt
    391615024: {
        "Black": {"front":"/room/merch/391615024/black-front.webp","front2x":"/room/merch/391615024/black-front@2x.webp","back":"/room/merch/391615024/black-back.webp","back2x":"/room/merch/391615024/black-back@2x.webp","atlas":"/room/merch/391615024/black-atlas.webp","bounds":[0.0347,0.115,0.9306,0.6075],"backBlank":false,"source":"printful"},
        "Navy": {"front":"/room/merch/391615024/navy-front.webp","front2x":"/room/merch/391615024/navy-front@2x.webp","back":"/room/merch/391615024/navy-back.webp","back2x":"/room/merch/391615024/navy-back@2x.webp","atlas":"/room/merch/391615024/navy-atlas.webp","bounds":[0.0347,0.115,0.9306,0.6075],"backBlank":false,"source":"printful"},
        "Forest Green": {"front":"/room/merch/391615024/forest-green-front.webp","front2x":"/room/merch/391615024/forest-green-front@2x.webp","back":"/room/merch/391615024/forest-green-back.webp","back2x":"/room/merch/391615024/forest-green-back@2x.webp","atlas":"/room/merch/391615024/forest-green-atlas.webp","bounds":[0.0347,0.115,0.9306,0.6075],"backBlank":false,"source":"printful"},
    },
    // Lost City Skater Dress
    391645085: {
        "White": {"front":"/room/merch/391645085/white-front.webp","front2x":"/room/merch/391645085/white-front@2x.webp","back":"/room/merch/391645085/white-back.webp","back2x":"/room/merch/391645085/white-back@2x.webp","atlas":"/room/merch/391645085/white-atlas.webp","bounds":[0.2528,0.115,0.4958,0.83],"backBlank":false,"source":"printful"},
    },
    // Women's Commission Crop Hoodie
    401419646: {
        "Black": {"front":"/room/merch/401419646/black-front.webp","front2x":"/room/merch/401419646/black-front@2x.webp","back":"/room/merch/401419646/black-back.webp","back2x":"/room/merch/401419646/black-back@2x.webp","atlas":"/room/merch/401419646/black-atlas.webp","bounds":[0.0083,0.0575,0.9833,0.635],"backBlank":true,"source":"printful"},
        "Military Green": {"front":"/room/merch/401419646/military-green-front.webp","front2x":"/room/merch/401419646/military-green-front@2x.webp","back":"/room/merch/401419646/military-green-back.webp","back2x":"/room/merch/401419646/military-green-back@2x.webp","atlas":"/room/merch/401419646/military-green-atlas.webp","bounds":[0.0083,0.0575,0.9833,0.635],"backBlank":true,"source":"printful"},
        "Storm": {"front":"/room/merch/401419646/storm-front.webp","front2x":"/room/merch/401419646/storm-front@2x.webp","back":"/room/merch/401419646/storm-back.webp","back2x":"/room/merch/401419646/storm-back@2x.webp","atlas":"/room/merch/401419646/storm-atlas.webp","bounds":[0.0083,0.0575,0.9833,0.635],"backBlank":true,"source":"printful"},
    },
    // Men’s Commission box tee
    401419855: {
        "Black": {"front":"/room/merch/401419855/black-front.webp","front2x":"/room/merch/401419855/black-front@2x.webp","back":"/room/merch/401419855/black-back.webp","back2x":"/room/merch/401419855/black-back@2x.webp","atlas":"/room/merch/401419855/black-atlas.webp","bounds":[0.0347,0.115,0.9306,0.735],"backBlank":true,"source":"printful"},
        "Navy Blazer": {"front":"/room/merch/401419855/navy-blazer-front.webp","front2x":"/room/merch/401419855/navy-blazer-front@2x.webp","back":"/room/merch/401419855/navy-blazer-back.webp","back2x":"/room/merch/401419855/navy-blazer-back@2x.webp","atlas":"/room/merch/401419855/navy-blazer-atlas.webp","bounds":[0.0347,0.115,0.9306,0.735],"backBlank":true,"source":"printful"},
        "Vintage Black": {"front":"/room/merch/401419855/vintage-black-front.webp","front2x":"/room/merch/401419855/vintage-black-front@2x.webp","back":"/room/merch/401419855/vintage-black-back.webp","back2x":"/room/merch/401419855/vintage-black-back@2x.webp","atlas":"/room/merch/401419855/vintage-black-atlas.webp","bounds":[0.0347,0.115,0.9306,0.735],"backBlank":true,"source":"printful"},
        "Vintage White": {"front":"/room/merch/401419855/vintage-white-front.webp","front2x":"/room/merch/401419855/vintage-white-front@2x.webp","back":"/room/merch/401419855/vintage-white-back.webp","back2x":"/room/merch/401419855/vintage-white-back@2x.webp","atlas":"/room/merch/401419855/vintage-white-atlas.webp","bounds":[0.0347,0.115,0.9306,0.735],"backBlank":true,"source":"printful"},
        "White": {"front":"/room/merch/401419855/white-front.webp","front2x":"/room/merch/401419855/white-front@2x.webp","back":"/room/merch/401419855/white-back.webp","back2x":"/room/merch/401419855/white-back@2x.webp","atlas":"/room/merch/401419855/white-atlas.webp","bounds":[0.0347,0.115,0.9306,0.735],"backBlank":true,"source":"printful"},
    },
    // Unisex Commision hoodie
    401420024: {
        "Black": {"front":"/room/merch/401420024/black-front.webp","front2x":"/room/merch/401420024/black-front@2x.webp","back":"/room/merch/401420024/black-back.webp","back2x":"/room/merch/401420024/black-back@2x.webp","atlas":"/room/merch/401420024/black-atlas.webp","bounds":[0.1694,0.0575,0.6611,0.8875],"backBlank":true,"source":"printful"},
        "Light Steel": {"front":"/room/merch/401420024/light-steel-front.webp","front2x":"/room/merch/401420024/light-steel-front@2x.webp","back":"/room/merch/401420024/light-steel-back.webp","back2x":"/room/merch/401420024/light-steel-back@2x.webp","atlas":"/room/merch/401420024/light-steel-atlas.webp","bounds":[0.1694,0.0575,0.6611,0.8875],"backBlank":true,"source":"printful"},
    },
    // God is Good Oversized t-shirt
    498444620: {
        "Faded White": {"front":"/room/merch/498444620/faded-white-front.webp","front2x":"/room/merch/498444620/faded-white-front@2x.webp","back":"/room/merch/498444620/faded-white-back.webp","back2x":"/room/merch/498444620/faded-white-back@2x.webp","atlas":"/room/merch/498444620/faded-white-atlas.webp","bounds":[0.0347,0.115,0.9306,0.715],"backBlank":true,"source":"printful"},
    },
    // God is Good Unisex Hoodie
    498446279: {
        "Black": {"front":"/room/merch/498446279/black-front.webp","front2x":"/room/merch/498446279/black-front@2x.webp","back":"/room/merch/498446279/black-back.webp","back2x":"/room/merch/498446279/black-back@2x.webp","atlas":"/room/merch/498446279/black-atlas.webp","bounds":[0.1083,0.0575,0.7833,0.8875],"backBlank":true,"source":"printful"},
    },
};

export const ACCESSORY_SHOTS: Readonly<Record<number, Readonly<Record<string, AccessoryShot>>>> = {
    // More Life Pillow
    391357364: {
        "default": {"front":"/room/merch/391357364/default-front.webp","atlas":"/room/merch/391357364/default-atlas.webp","width":720,"height":705},
    },
    // More Life Case for iPhone®
    391358496: {
        "default": {"front":"/room/merch/391358496/default-front.webp","atlas":"/room/merch/391358496/default-atlas.webp","width":399,"height":720},
    },
    // More Life Premium case for iPhone®
    391359963: {
        "Glossy": {"front":"/room/merch/391359963/glossy-front.webp","atlas":"/room/merch/391359963/glossy-atlas.webp","width":356,"height":720},
    },
    // Women’s Slip-on Knowledge Born Canvas Shoes
    391526245: {
        "Black": {"front":"/room/merch/391526245/black-front.webp","atlas":"/room/merch/391526245/black-atlas.webp","width":720,"height":375},
    },
    // Men’s Knowledge Born Slip-on Canvas Shoes
    391527160: {
        "Black": {"front":"/room/merch/391527160/black-front.webp","atlas":"/room/merch/391527160/black-atlas.webp","width":720,"height":375},
    },
    // Lost City Backpack
    391613769: {
        "White": {"front":"/room/merch/391613769/white-front.webp","atlas":"/room/merch/391613769/white-atlas.webp","width":564,"height":720},
    },
};

/** A garment's pictures in a colour (null colour: the product's only, unnamed one) */
export function garmentShot(productId: number, colour: string | null | undefined): GarmentShot | null {
    return GARMENT_SHOTS[productId]?.[colour ?? NO_COLOUR] ?? null;
}

export function accessoryShot(productId: number, colour: string | null | undefined): AccessoryShot | null {
    return ACCESSORY_SHOTS[productId]?.[colour ?? NO_COLOUR] ?? null;
}

/** A colour as /api/room/rack sends it: RoomColour plus the room's extra sizes where there are some */
export interface RoomColourShots extends RoomColour {
    /** 1440 × 1600 front, for the close-up */
    front2x?: string | null;
    /** 1440 × 1600 back */
    back2x?: string | null;
    /** 256 × 284 front, for the rail's texture atlas */
    atlas?: string | null;
    /** The garment's box in the 720 × 800 frame, as fractions */
    bounds?: FrameBounds | null;
    /** The back shows the garment with nothing printed on it */
    backBlank?: boolean;
}

/** One side of a colour at the rail's size (1) or the close-up's (2); null when there's no such picture */
export function colourPicture(colour: RoomColourShots | undefined, side: "front" | "back", scale: 1 | 2 = 1): string | null {
    if (!colour) return null;
    if (side === "front") return (scale === 2 ? colour.front2x : null) ?? colour.front;
    return (scale === 2 ? colour.back2x : null) ?? colour.back;
}

function garmentWithShots(item: RoomGarment): RoomGarment {
    const colours: RoomColourShots[] = item.colours.map((colour) => {
        const shot = garmentShot(item.id, colour.name);
        if (!shot) return { ...colour };
        return {
            ...colour,
            front: shot.front,
            back: shot.back,
            front2x: shot.front2x,
            back2x: shot.back2x,
            atlas: shot.atlas,
            bounds: shot.bounds,
            backBlank: shot.backBlank,
        };
    });
    // The rail picture: the colour the hand-made cutout showed, else the first with a picture
    let rail = colours.find((colour) => colour.cutout && garmentShot(item.id, colour.name));
    if (!rail && !item.cutout) rail = colours.find((colour) => garmentShot(item.id, colour.name));
    if (!rail) return { ...item, colours };
    for (const colour of colours) colour.cutout = colour === rail;
    const cutout = rail.front;
    return { ...item, colours, cutout, image: cutout };
}

function accessoryWithShots(item: RoomAccessory): RoomAccessory {
    if (item.colours.length === 0) {
        const shot = accessoryShot(item.id, null);
        return shot ? { ...item, image: shot.front } : { ...item };
    }
    const colours: RoomColourShots[] = item.colours.map((colour) => {
        const shot = accessoryShot(item.id, colour.name);
        return shot ? { ...colour, front: shot.front, atlas: shot.atlas } : { ...colour };
    });
    const first = colours.find((colour) => accessoryShot(item.id, colour.name));
    return { ...item, colours, image: first?.front ?? item.image };
}

/**
 * The rack data with the room's own pictures in place of Printful's store previews. Only
 * pictures change: names, variants, prices and stock pass through untouched. A colour the
 * manifest doesn't know (a colour added in Printful since the last render) keeps Printful's
 * preview. Doesn't modify its argument.
 */
export function withGarmentShots(data: RoomRackResponse): RoomRackResponse {
    return {
        ...data,
        garments: data.garments.map(garmentWithShots),
        accessories: data.accessories.map(accessoryWithShots),
    };
}
