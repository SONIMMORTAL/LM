/**
 * The room's clothing rack and accessory wall: every Printful product, sorted onto the rail
 * (garments) or the lit wall (pillow, phone cases, shoes, backpack), with the variant data
 * the garment card needs to sell it. Prices come from the storefront catalog.
 * Pictures are Printful's own mockups, our hanger
 * cutouts (public/shop-rack) and our Printful renders for the Commission tee (merch-mockups).
 *
 * GET /api/room/rack answers a RoomRackResponse built with buildRackResponse from
 * getPrintfulProducts / getPrintfulProduct; lib/room/fixtures/rack-fixture.ts is the same
 * shape from a cached copy, for development until that route exists.
 *
 * Also the rail's layout math (where each hanger hangs, the picked one turned to face you,
 * its neighbours pushed apart), variant picking, filters and sorts.
 *
 * Pure data and functions with relative imports, so node's test runner can load it.
 */

import { colorFront } from "../merch-mockups.ts";
import { clothingPriceUSD } from "../shop-pricing.ts";
import { RACK_GARMENT_CONFIG, formatRackPrice, resolveColorHex, variantInStock, type HangerStyle } from "../shop-rack-catalog.ts";
import { ACCESSORY_SLOTS, RACK_RAIL, clamp, type AccessoryKind, type PropSlot } from "./stations.ts";

export type { AccessoryKind, HangerStyle };

/**
 * Swatch colours for Printful's colour names, measured from the room's renders of each colour
 * (public/room/merch: the median of the garment's opaque pixels, on the back where it's blank
 * or lightly printed). resolveColorHex guesses from keywords and turns names it doesn't know,
 * such as Dust, Light Steel or Heather Columbia Blue, into one grey, so the swatch wouldn't
 * match the garment it switches to.
 */
const MEASURED_SWATCHES: Readonly<Record<string, string>> = {
    Black: "#1a1a1a",
    White: "#f3f3f3",
    "Navy Blazer": "#2c3237",
    "Military Green": "#60614d",
    Storm: "#686367",
    Mineral: "#8a9f9f",
    "Hazy Pink": "#bb9a91",
    Bubblegum: "#f5b5c7",
    "French Navy": "#0f1420",
    Navy: "#232c3a",
    Heather: "#c8c4c1",
    "Light Blue": "#c9dded",
    "Pine Green": "#223e3d",
    Cobalt: "#3a4b7c",
    "Athletic Heather": "#bbbbbb",
    Red: "#b71f40",
    "Burnt orange": "#f57b4b",
    Violet: "#9b8ccc",
    Seafoam: "#70a799",
    Bay: "#b5baa9",
    "Heather Columbia Blue": "#749bec",
    Pink: "#f3c8d2",
    Maroon: "#5f222d",
    Dust: "#e1d4c4",
    "Collegiate Navy": "#1e2d3b",
    "Forest Green": "#284129",
    "Vintage Black": "#41423f",
    "Vintage White": "#f6ece1",
    "Light Steel": "#bebebc",
    "Faded White": "#f0f0f0",
};

/** The swatch for a Printful colour name */
export function swatchHex(name: string): string {
    return MEASURED_SWATCHES[name] ?? resolveColorHex(name);
}

export type MerchKind = "garment" | "accessory";
export type GarmentCategory = "Hoodies" | "Tees" | "Outerwear" | "Shorts" | "Dresses";
export type RoomCategory = GarmentCategory | "Accessories";
export type Audience = "adult" | "kids";

export interface RoomColour {
    /** As Printful names it: "Black", "Navy Blazer", "Heather Columbia Blue" */
    name: string;
    /** The swatch: the fabric as Printful's renders show it (swatchHex), else shop-rack-catalog resolveColorHex */
    hex: string;
    /** The printed front in this colour: our own render where we have one, else Printful's front mockup */
    front: string | null;
    /** Printful's mockup of the back in this colour, where its preview is the back */
    back: string | null;
    /** The hanger cutout (RoomMerch.cutout) shows this colour */
    cutout: boolean;
}

export interface RoomVariant {
    /** Printful sync variant id: CartItem.variantId */
    id: number;
    color: string | null;
    size: string | null;
    /** Storefront retail price for this variant */
    price: number;
    currency: string;
    /** availability_status is "active" (or not given) */
    available: boolean;
    /**
     * This variant's own Printful mockup where it differs from its colour's pictures (a pillow
     * size, a phone model); null when the colour's front/back already show it
     */
    image: string | null;
}

interface RoomMerchBase {
    /** Printful sync product id: CartItem.productId, /shop/product/<id> */
    id: number;
    name: string;
    /** For the cardboard tag: the name without "Unisex", "Men’s" and the like */
    shortName: string;
    kind: MerchKind;
    category: RoomCategory;
    audience: Audience;
    /** "$30.00 – $38.50", or one price */
    priceRange: string;
    minPrice: number;
    maxPrice: number;
    currency: string;
    /** Colours in Printful's order; empty for products without one (the pillow, the clear case) */
    colours: RoomColour[];
    /** Sizes in Printful's order (phone models for the cases, pillow sizes) */
    sizes: string[];
    variants: RoomVariant[];
    /** The canonical page */
    productUrl: string;
    /** The picture to show first: the cutout, else the first colour's front, else a variant's mockup */
    image: string | null;
    /** Our transparent 720 × 800 hanger cutout in public/shop-rack, where there is one */
    cutout: string | null;
    /** Printful's product thumbnail, for the cart line */
    thumbnail: string | null;
    /** The collection order */
    sortOrder: number;
}

export interface RoomGarment extends RoomMerchBase {
    kind: "garment";
    category: GarmentCategory;
    hanger: HangerStyle;
}

export interface RoomAccessory extends RoomMerchBase {
    kind: "accessory";
    category: "Accessories";
    accessory: AccessoryKind;
}

export type RoomMerch = RoomGarment | RoomAccessory;

/** What GET /api/room/rack answers */
export interface RoomRackResponse {
    /** On the rail, collection order */
    garments: RoomGarment[];
    /** On the wall, collection order */
    accessories: RoomAccessory[];
    /** ISO time it was built */
    generatedAt: string;
}

// ── From Printful's data ───────────────────────────────────────────────────────

/** The parts of a Printful sync variant this reads (lib/printful PrintfulProductDetails fits) */
export interface PrintfulVariantLike {
    id: number;
    name: string;
    retail_price: string;
    currency: string;
    color?: string | null;
    size?: string | null;
    availability_status?: string | null;
    is_ignored?: boolean;
    synced?: boolean;
    files?: ReadonlyArray<{ type: string; filename?: string | null; preview_url?: string | null }>;
}

export interface PrintfulProductLike {
    sync_product: { id: number; name: string; thumbnail_url?: string | null; is_ignored?: boolean };
    sync_variants: ReadonlyArray<PrintfulVariantLike>;
}

/**
 * The colour each hanger cutout shows, measured from the cutouts' fabric (2026-12-03): all
 * black but these two
 */
const CUTOUT_COLOUR: Record<number, string> = {
    391530590: "Heather Columbia Blue",
    391563208: "Dust",
};
const DEFAULT_CUTOUT_COLOUR = "Black";

const ACCESSORY_PATTERNS: ReadonlyArray<readonly [AccessoryKind, RegExp]> = [
    ["pillow", /\bpillow|cushion\b/i],
    ["phone-case", /\b(case for iphone|iphone|phone case|galaxy)\b/i],
    ["shoes", /\b(shoes?|sneakers?|slip-on|slides?)\b/i],
    ["backpack", /\b(backpack|bag|tote)\b/i],
];

const GARMENT_PATTERNS: ReadonlyArray<readonly [GarmentCategory, RegExp]> = [
    ["Outerwear", /\b(jacket|coat|windbreaker|parka|vest)\b/i],
    ["Hoodies", /\b(hoodie|hooded|sweatshirt|crewneck)\b/i],
    ["Shorts", /\b(shorts|joggers|pants|sweatpants)\b/i],
    ["Dresses", /\b(dress|skirt)\b/i],
    ["Tees", /\b(t-shirt|tee|shirt|top|tank|long sleeve)\b/i],
];

const KIDS = /\b(toddler|kids?|youth|baby|infant)\b/i;

/** What a product is, from its name: a garment's category, or an accessory's kind */
export function classifyProduct(name: string): { kind: "garment"; category: GarmentCategory } | { kind: "accessory"; accessory: AccessoryKind } {
    for (const [accessory, pattern] of ACCESSORY_PATTERNS) if (pattern.test(name)) return { kind: "accessory", accessory };
    for (const [category, pattern] of GARMENT_PATTERNS) if (pattern.test(name)) return { kind: "garment", category };
    return { kind: "accessory", accessory: "other" };
}

/** "Men’s Commission box tee" → "Commission box tee" */
export function shortProductName(name: string): string {
    return name
        .replace(/®|™/g, "")
        .replace(/\b(unisex|men[’']s|women[’']s|embroidered)\b/gi, "")
        .replace(/\s{2,}/g, " ")
        .trim();
}

function hangerFor(category: GarmentCategory): HangerStyle {
    if (category === "Shorts") return "clips";
    if (category === "Hoodies" || category === "Outerwear") return "hoodie";
    return "shirt";
}

function previewOf(variant: PrintfulVariantLike): { url: string; side: "front" | "back" } | null {
    const file = variant.files?.find((f) => (f.type === "preview" || f.type === "mockup") && f.preview_url);
    if (!file?.preview_url) return null;
    return { url: file.preview_url, side: /(^|-)back(-|\.|$)/i.test(file.filename ?? "") ? "back" : "front" };
}

function isListed(variant: PrintfulVariantLike): boolean {
    if (variant.is_ignored || variant.synced === false) return false;
    const price = Number.parseFloat(variant.retail_price);
    return Number.isFinite(price) && price > 0;
}

/** The room's view of one Printful product; null when it has nothing to sell */
export function toRoomMerch(details: PrintfulProductLike, collectionIndex = 0): RoomMerch | null {
    const product = details.sync_product;
    if (product.is_ignored) return null;
    const listed = details.sync_variants.filter(isListed);
    if (listed.length === 0) return null;

    const variants: RoomVariant[] = listed.map((variant) => ({
        id: variant.id,
        color: variant.color ?? null,
        size: variant.size ?? null,
        price: Number.parseFloat(variant.retail_price),
        currency: variant.currency || "USD",
        available: variantInStock(variant),
        image: previewOf(variant)?.url ?? null,
    }));

    const config = RACK_GARMENT_CONFIG[product.id];
    const cutout = config?.cutoutSrc ?? null;
    const colourNames = [...new Set(variants.map((v) => v.color).filter((c): c is string => Boolean(c)))];
    const cutoutColour = colourNames.includes(CUTOUT_COLOUR[product.id] ?? DEFAULT_CUTOUT_COLOUR)
        ? (CUTOUT_COLOUR[product.id] ?? DEFAULT_CUTOUT_COLOUR)
        : colourNames[0];

    const colours: RoomColour[] = colourNames.map((name) => {
        let front: string | null = colorFront(product.id, name) ?? null;
        let back: string | null = null;
        for (const variant of listed) {
            if (variant.color !== name) continue;
            const preview = previewOf(variant);
            if (!preview) continue;
            if (preview.side === "back") back ??= preview.url;
            else front ??= preview.url;
        }
        return { name, hex: swatchHex(name), front, back, cutout: Boolean(cutout) && name === cutoutColour };
    });

    // A variant's own mockup is kept only where its colour's pictures don't already show it
    for (const variant of variants) {
        const colour = colours.find((c) => c.name === variant.color);
        if (variant.image && colour && (variant.image === colour.front || variant.image === colour.back)) variant.image = null;
    }

    const sizes = [...new Set(variants.map((v) => v.size).filter((s): s is string => Boolean(s)))];
    const prices = variants.map((v) => v.price);
    const minPrice = Math.min(...prices);
    const maxPrice = Math.max(...prices);
    const currency = variants[0].currency;
    const priceRange = minPrice === maxPrice ? formatRackPrice(minPrice, currency) : `${formatRackPrice(minPrice, currency)} – ${formatRackPrice(maxPrice, currency)}`;
    const image =
        cutout ?? colours.find((c) => c.front)?.front ?? variants.find((v) => v.image)?.image ?? colours.find((c) => c.back)?.back ?? product.thumbnail_url ?? null;

    const base = {
        id: product.id,
        name: product.name.replace(/\s{2,}/g, " ").trim(),
        shortName: config?.shortTitle ?? shortProductName(product.name),
        audience: (KIDS.test(product.name) ? "kids" : "adult") as Audience,
        priceRange,
        minPrice,
        maxPrice,
        currency,
        colours,
        sizes,
        variants,
        productUrl: `/shop/product/${product.id}`,
        image,
        cutout,
        thumbnail: product.thumbnail_url ?? null,
        // The curated order first, then the rest as they came (newest first from buildRackResponse)
        sortOrder: config?.sortOrder ?? 100 + collectionIndex,
    };

    const kind = classifyProduct(product.name);
    if (config || kind.kind === "garment") {
        const category: GarmentCategory = config ? config.category : kind.kind === "garment" ? kind.category : "Tees";
        return { ...base, kind: "garment", category, hanger: config?.hanger ?? hangerFor(category) };
    }
    return { ...base, kind: "accessory", category: "Accessories", accessory: kind.kind === "accessory" ? kind.accessory : "other" };
}

/** The offline development fixture predates storefront pricing. Keep its stock and renders. */
export function priceRackFixture(rack: RoomRackResponse): RoomRackResponse {
    const garments = rack.garments.map((item) => {
        const price = clothingPriceUSD(item.id);
        if (price === undefined || item.currency !== "USD") return item;
        return {
            ...item,
            priceRange: formatRackPrice(price),
            minPrice: price,
            maxPrice: price,
            variants: item.variants.map((variant) => ({ ...variant, price })),
        };
    });
    return { ...rack, garments };
}

/** The response for /api/room/rack from Printful's product details (any order; newest sync ids lead the uncurated) */
export function buildRackResponse(all: ReadonlyArray<PrintfulProductLike>, generatedAt = new Date().toISOString()): RoomRackResponse {
    const ordered = [...all].sort((a, b) => b.sync_product.id - a.sync_product.id);
    const merch = ordered.map((details, index) => toRoomMerch(details, index)).filter((item): item is RoomMerch => item !== null);
    const bySort = (a: RoomMerch, b: RoomMerch) => a.sortOrder - b.sortOrder || b.id - a.id;
    return {
        garments: merch.filter((item): item is RoomGarment => item.kind === "garment").sort(bySort),
        accessories: merch.filter((item): item is RoomAccessory => item.kind === "accessory").sort(bySort),
        generatedAt,
    };
}

export function merchById(data: RoomRackResponse | null | undefined, id: number | null | undefined): RoomMerch | undefined {
    if (!data || id === null || id === undefined) return undefined;
    return data.garments.find((item) => item.id === id) ?? data.accessories.find((item) => item.id === id);
}

export const formatPrice = formatRackPrice;

// ── Choosing a variant ─────────────────────────────────────────────────────────

/**
 * The variant for a colour and size. An exact match wins even when it's sold out (so the card
 * can say so); without one, the first available in the colour, then the first in the colour,
 * then the first of all. Null only when there are no variants.
 */
export function pickVariant(variants: ReadonlyArray<RoomVariant>, color: string | null | undefined, size: string | null | undefined): RoomVariant | null {
    const inColour = color ? variants.filter((v) => v.color === color) : [...variants];
    const pool = inColour.length > 0 ? inColour : [...variants];
    if (size) {
        const exact = pool.find((v) => v.size === size);
        if (exact) return exact;
    }
    return pool.find((v) => v.available) ?? pool[0] ?? null;
}

export interface SizeOption {
    size: string;
    available: boolean;
    /** This size's own price in the colour (2XL and up often cost more) */
    price: number;
    variantId: number;
}

/** The sizes a colour comes in, in order, each with its availability and price */
export function sizesForColor(variants: ReadonlyArray<RoomVariant>, color: string | null | undefined): SizeOption[] {
    const options: SizeOption[] = [];
    for (const variant of variants) {
        if (color && variant.color !== color) continue;
        if (!variant.size || options.some((option) => option.size === variant.size)) continue;
        options.push({ size: variant.size, available: variant.available, price: variant.price, variantId: variant.id });
    }
    return options;
}

/** Where the card starts: the colour on the cutout (or the first with stock), and its first size in stock */
export function defaultSelection(item: RoomMerch): { color: string | null; size: string | null } {
    const stocked = (name: string) => item.variants.some((v) => v.color === name && v.available);
    const colour = item.colours.find((c) => c.cutout && stocked(c.name)) ?? item.colours.find((c) => stocked(c.name)) ?? item.colours[0];
    const color = colour?.name ?? null;
    const sizes = sizesForColor(item.variants, color);
    const size = (sizes.find((s) => s.available) ?? sizes[0])?.size ?? null;
    return { color, size };
}

/**
 * The picture of a colour's side, or null when there's no real picture of it (never another
 * colour's). The hanger cutout stands in for the front of its own colour
 */
export function colourImage(item: RoomMerch, color: string | null, side: "front" | "back" = "front"): string | null {
    const colour = color ? item.colours.find((c) => c.name === color) : item.colours[0];
    if (!colour) return item.colours.length === 0 && side === "front" ? item.image : null;
    if (side === "back") return colour.back;
    return colour.front ?? (colour.cutout ? item.cutout : null);
}

/**
 * The best real picture for a variant: its own mockup (a pillow size, a phone model), else the
 * colour's front, else its back (some products' only mockup is the back print), else the
 * product's first picture. `side` says which side it shows
 */
export function variantImage(item: RoomMerch, variant: RoomVariant | null): { src: string; side: "front" | "back" } | null {
    if (variant?.image) return { src: variant.image, side: "front" };
    const color = variant?.color ?? item.colours[0]?.name ?? null;
    const front = colourImage(item, color, "front");
    if (front) return { src: front, side: "front" };
    const back = colourImage(item, color, "back");
    if (back) return { src: back, side: "back" };
    return item.image ? { src: item.image, side: "front" } : null;
}

// ── Filters and sorts ──────────────────────────────────────────────────────────

export type RackFilter = "All" | GarmentCategory | "Kids";

export const RACK_FILTERS: ReadonlyArray<RackFilter> = ["All", "Hoodies", "Tees", "Outerwear", "Shorts", "Dresses", "Kids"];

export type RackSort = "collection" | "newest" | "price-asc" | "price-desc";

export const RACK_SORTS: ReadonlyArray<{ id: RackSort; label: string }> = [
    { id: "collection", label: "Collection" },
    { id: "newest", label: "Newest" },
    { id: "price-asc", label: "Price: low to high" },
    { id: "price-desc", label: "Price: high to low" },
];

export function filterGarments<T extends RoomMerch>(items: ReadonlyArray<T>, filter: RackFilter): T[] {
    if (filter === "All") return [...items];
    if (filter === "Kids") return items.filter((item) => item.audience === "kids");
    return items.filter((item) => item.category === filter);
}

/** The filter chips worth showing: All, and any category with something in it */
export function filtersWithItems(items: ReadonlyArray<RoomMerch>): RackFilter[] {
    return RACK_FILTERS.filter((filter) => filter === "All" || filterGarments(items, filter).length > 0);
}

export function sortGarments<T extends RoomMerch>(items: ReadonlyArray<T>, sort: RackSort): T[] {
    const list = [...items];
    switch (sort) {
        case "collection":
            return list.sort((a, b) => a.sortOrder - b.sortOrder || b.id - a.id);
        case "newest":
            // Printful's sync ids go up as products are added
            return list.sort((a, b) => b.id - a.id);
        case "price-asc":
            return list.sort((a, b) => a.minPrice - b.minPrice || a.sortOrder - b.sortOrder);
        case "price-desc":
            return list.sort((a, b) => b.maxPrice - a.maxPrice || a.sortOrder - b.sortOrder);
    }
}

/** What hangs on the rail for a filter and sort */
export function railGarments(items: ReadonlyArray<RoomGarment>, filter: RackFilter, sort: RackSort): RoomGarment[] {
    return sortGarments(filterGarments(items, filter), sort);
}

// ── The rail ───────────────────────────────────────────────────────────────────

export type RackPhase = "browse" | "turned" | "closeup";

/** Every hanger's default turn while browsing: side-on, fronts turned this far toward the room camera */
export const RAIL_FAN = 0.5;
/** Half a garment's width with its sleeves hanging, for clearances */
export const GARMENT_HALF_WIDTH = 0.29;
/** Facing the rack camera (+x) */
export const FACING_CAMERA = Math.PI / 2;
/** Closest two hangers get when pushed apart */
const MIN_GAP = 0.05;
/** A garment off the rail in close-up rises this much */
const CLOSEUP_LIFT = 0.025;

/** Hanger spacing for `count` garments: as even as the rail allows, within RACK_RAIL's pitch range */
export function railPitch(count: number): number {
    const usable = RACK_RAIL.zTo - RACK_RAIL.zFrom - 2 * RACK_RAIL.endMargin;
    if (count <= 1) return RACK_RAIL.pitchMax;
    return clamp(usable / (count - 1), RACK_RAIL.pitchMin, RACK_RAIL.pitchMax);
}

/**
 * Where hanger `index` hangs on the rail, before anything is pushed apart. The list runs
 * left to right as the rack camera sees it (it looks along −x, so screen right is −z): index
 * 0 at the front (+z) end, centred on the rail's middle.
 */
export function railSlotZ(index: number, count: number): number {
    const middle = (RACK_RAIL.zFrom + RACK_RAIL.zTo) / 2;
    return middle + ((count - 1) / 2 - index) * railPitch(count);
}

/** The hanger nearest a point on the rail (for drags), clamped to the list */
export function railIndexAt(z: number, count: number): number {
    if (count <= 0) return 0;
    const middle = (RACK_RAIL.zFrom + RACK_RAIL.zTo) / 2;
    return clamp(Math.round((count - 1) / 2 - (z - middle) / railPitch(count)), 0, count - 1);
}

/** How far the nearest hanger on each side of a turned garment is pushed beyond its usual spacing */
export function railParting(pitch: number, fan = RAIL_FAN, half = GARMENT_HALF_WIDTH): { minus: number; plus: number } {
    const slide = RACK_RAIL.slideTurned;
    const minus = half + half * Math.sin(fan) + 0.02;
    const plus = slide < half * Math.cos(fan) ? half - slide * Math.tan(fan) + 0.03 : 0.03;
    return { minus: Math.max(0, minus - pitch), plus: Math.max(0, plus - pitch) };
}

export interface HangerPose {
    /** The hook's top, world space (on the rail unless the garment is turned out or off it) */
    x: number;
    y: number;
    z: number;
    /** Turn about +y: the garment's front is its local +z; FACING_CAMERA looks at the rack camera */
    yaw: number;
}

export interface RailLayoutOptions {
    /** The garment turned toward you (an index into the list), or null */
    picked?: number | null;
    phase?: RackPhase;
    fan?: number;
    halfWidth?: number;
}

/**
 * Every hanger's pose. Browsing, they hang side-on at even spacing, fronts fanned RAIL_FAN
 * toward the camera. A picked garment (phase turned or closeup) turns to face the camera and
 * slides out toward it (RACK_RAIL.slideTurned, .slideCloseup; off the rail and a touch higher
 * in close-up), and its neighbours are pushed apart along the rail just far enough to clear
 * it, the push fading hanger by hanger but never closing two hangers to under MIN_GAP (5 cm).
 */
export function railLayout(count: number, options: RailLayoutOptions = {}): HangerPose[] {
    const phase = options.phase ?? "browse";
    const fan = options.fan ?? RAIL_FAN;
    const half = options.halfWidth ?? GARMENT_HALF_WIDTH;
    const pitch = railPitch(count);
    const picked = phase === "browse" || options.picked === null || options.picked === undefined ? null : clamp(Math.round(options.picked), 0, count - 1);
    const restYaw = Math.PI - fan;
    const poses: HangerPose[] = [];
    for (let i = 0; i < count; i++) poses.push({ x: RACK_RAIL.x, y: RACK_RAIL.y, z: railSlotZ(i, count), yaw: restYaw });
    if (picked === null || count === 0) return poses;

    const slide = phase === "closeup" ? RACK_RAIL.slideCloseup : RACK_RAIL.slideTurned;
    const lifted = poses[picked];
    lifted.x = RACK_RAIL.x + slide;
    lifted.y = RACK_RAIL.y + (phase === "closeup" ? CLOSEUP_LIFT : 0);
    lifted.yaw = FACING_CAMERA;

    // How far each side's nearest neighbour must sit from the picked hanger (the same in both
    // phases, so the gap doesn't jump as it comes closer). With every front fanned the same
    // way, a hanger on the −z side leans its camera-side edge across in front of the turned
    // garment, so that side clears the whole lean; on the +z side the edge leans away, and
    // only the part level with the turned garment's face has to clear it
    const pushes = railParting(pitch, fan, half);
    const step = pitch - MIN_GAP;
    const zMin = RACK_RAIL.zFrom + 0.04;
    const zMax = RACK_RAIL.zTo - 0.04;
    for (let i = 0; i < count; i++) {
        if (i === picked) continue;
        const k = Math.abs(i - picked);
        // Higher index is further along −z
        const side = i > picked ? "minus" : "plus";
        const push = Math.max(0, pushes[side] - (k - 1) * step);
        if (push <= 0) continue;
        const pose = poses[i];
        pose.z = clamp(pose.z + (side === "minus" ? -push : push), zMin, zMax);
        // Pushed hangers turn a little more side-on, the way they swing when shoved along
        pose.yaw = Math.PI - fan * (1 - 0.4 * Math.min(1, push / Math.max(pushes[side], 1e-6)));
    }
    return poses;
}

// ── The accessory wall ─────────────────────────────────────────────────────────

/**
 * Accessories to the wall's slots, by kind and in order; one that finds its kind's slots
 * full takes an "other" slot, and with none left it gets null (still in the room map and
 * the panel, just not on the wall)
 */
export function accessorySlots(items: ReadonlyArray<RoomAccessory>): Array<{ id: number; slot: PropSlot | null }> {
    const used: Record<AccessoryKind, number> = { pillow: 0, "phone-case": 0, shoes: 0, backpack: 0, other: 0 };
    return items.map((item) => {
        const own = ACCESSORY_SLOTS[item.accessory];
        if (item.accessory !== "other" && used[item.accessory] < own.length) return { id: item.id, slot: own[used[item.accessory]++] };
        const spare = ACCESSORY_SLOTS.other;
        return { id: item.id, slot: used.other < spare.length ? spare[used.other++] : null };
    });
}
