/**
 * Printful's own mockups of every Loaf Records product, for the 3D room's clothing rack and
 * accessory wall.
 *
 * Stages (each caches its work under local-assets/room/printful/, which is gitignored, so a
 * rerun skips everything already done):
 *   fetch     the store's products (GET /sync/products, /sync/products/{id}), where each print
 *             sits (GET /v2/sync-products/{id}/sync-variants: the v1 sync data lists the files
 *             but not their positions), and for each catalogue product its print files and
 *             templates (GET /mockup-generator/printfiles/{id}, /mockup-generator/templates/{id}),
 *             and which placements the generator can draw (GET /v2/catalog-products/{id}/mockup-styles)
 *   render    one mockup-generator task per product (POST /mockup-generator/create-task/{id},
 *             polled with GET /mockup-generator/task?task_key=…): one variant per colour it sells,
 *             the product's own print files at their own positions, in the flat no-model style
 *             (a file the size of its whole print area is already laid out and fills the area).
 *             Garments with nothing printed on the back get a blank back: the back placement is
 *             given an image positioned wholly outside its print area, and the script checks that
 *             the print file Printful made from it is empty before it uses the picture. A product
 *             whose back print the generator can't draw shows no back at all. Products listed in
 *             USE_STORE_PREVIEW (embroidery the generator gets wrong) use the store's own Printful
 *             mockup of each colour instead.
 *   process   sharp: transparent, trimmed, framed like public/shop-rack (the hanger point at the
 *             top centre) into public/room/merch/<syncProductId>/<colour>-front.webp (720 × 800),
 *             -front@2x.webp (1440 × 1600), -back.webp, -back@2x.webp and -atlas.webp (256 × 284);
 *             accessories get one front at 720 on the long side and a 256 atlas copy
 *   manifest  src/lib/room/garment-shots.ts
 *   sheet     a contact sheet of every output, for checking by eye
 *
 * usage:
 *   node --experimental-strip-types scripts/room/printful-shots.mts [stage …] [--only=<syncProductId>,…] [--refresh]
 *
 * With no stage it runs them all in order. --refresh fetches the product data again (the
 * renders are redone only when what they'd be made from changes). Needs PRINTFUL_ACCESS_TOKEN
 * and PRINTFUL_STORE_ID in .env.local, read with dotenv and never printed.
 */

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import dotenv from "dotenv";
import sharp from "sharp";
import { buildRackResponse, type PrintfulProductLike, type RoomMerch } from "../../src/lib/room/rack.ts";
import { RACK_GARMENT_CONFIG } from "../../src/lib/shop-rack-catalog.ts";

// ── Paths and settings ─────────────────────────────────────────────────────────

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const CACHE = path.join(ROOT, "local-assets/room/printful");
const PUBLIC_DIR = path.join(ROOT, "public");
const OUT_DIR = path.join(PUBLIC_DIR, "room/merch");
const OUT_URL = "/room/merch";
const MANIFEST = path.join(ROOT, "src/lib/room/garment-shots.ts");
const SHEET = path.join(CACHE, "contact-sheet.jpg");

const API = "https://api.printful.com";
/** Gap between ordinary API calls (the general limit is 120 a minute) */
const API_GAP_MS = 650;
/** Gap between mockup tasks (the generator allows 10 a minute) */
const TASK_GAP_MS = 7000;
const POLL_MS = 4000;
const POLL_TRIES = 60;
/** Mockup width asked of the generator (its maximum) */
const MOCKUP_WIDTH = 2000;

/** Rail frames, like public/shop-rack (720 × 800), and twice that for close-ups */
const FRAME = { width: 720, height: 800 } as const;
const ATLAS = { width: 256, height: 284 } as const;
const ACCESSORY_SIDE = 720;
const ACCESSORY_ATLAS_SIDE = 256;
/** The manifest's key for a product sold in one unnamed colour */
const NO_COLOUR = "default";
const WEBP = { quality: 82, alphaQuality: 90, effort: 6 } as const;

/**
 * Where a garment sits in its frame, measured off the hand-made cutouts in public/shop-rack:
 * centred, its top (the collar, where the hanger's shoulders meet it) 92 down; a hood rises above
 * the hanger, so hooded pieces start at 46; everything ends by 756. Tees are at most 670 wide
 * (the cutouts' 655 to 670), hooded pieces 708 (a crop hoodie's spread arms). Shorts hang from
 * clips at their waistband and are narrower; kids' pieces are smaller, as they are on a real rail.
 */
interface FrameRule {
    top: number;
    maxWidth: number;
    bottom: number;
}
const FRAME_BOTTOM = 756;
const FRAME_RULES = {
    hooded: { top: 46, maxWidth: 708, bottom: FRAME_BOTTOM },
    shirt: { top: 92, maxWidth: 670, bottom: FRAME_BOTTOM },
    kids: { top: 92, maxWidth: 520, bottom: 640 },
    clips: { top: 100, maxWidth: 480, bottom: 620 },
} satisfies Record<string, FrameRule>;

/**
 * The mockup style to ask for, best first: flat lays with no model and no background, the same
 * look as public/shop-rack and the Commission tee renders. Per catalogue product where its
 * groups are named differently (filled in from the printfiles' option_groups).
 */
const STYLE_PREFERENCE = ["Flat", "Flat 2", "Ghost", "Flat Front", "Front", "Default", "Product details"];
const STYLE_OVERRIDE: Record<number, string[]> = {
    // Phone cases and the pillow: the plain product shot, not a lifestyle scene
    181: ["Default"],
    83: ["Default"],
    389: ["Default"],
};

/**
 * Which views to ask for and to use as the front, per catalogue product where "Front" isn't the
 * best face to show (the canvas slip-ons look like shoes from three quarters, not toe-on)
 */
const VIEW_OVERRIDE: Record<number, { options: string[]; front: string[] }> = {
    574: { options: ["Left Front", "Front", "Back"], front: ["left-front", "front"] },
    575: { options: ["Left Front", "Front", "Back"], front: ["left-front", "front"] },
    181: { options: [], front: ["front", "case-on-phone", "unknown"] },
};

/** Sizes to render a colour in, best first (any size shows the same print) */
const SIZE_PREFERENCE = ["M", "L", "S", "XL", "2T", "3T", "4T", "5T", "6", "8", "18″×18″", "iPhone 15", "iPhone 16"];

const args = process.argv.slice(2);
const STAGES = ["fetch", "render", "process", "manifest", "sheet"] as const;
type Stage = (typeof STAGES)[number];
const stages: Stage[] = args.filter((a): a is Stage => (STAGES as readonly string[]).includes(a));
const only = new Set(
    (args.find((a) => a.startsWith("--only="))?.slice("--only=".length) ?? "")
        .split(",")
        .map((s) => Number.parseInt(s, 10))
        .filter(Number.isFinite),
);
const refresh = args.includes("--refresh");

// Read from .env.local when run as a script (importing the helpers loads no secrets)
let TOKEN = "";
let STORE_ID = "";
function loadEnv(): void {
    dotenv.config({ path: path.join(ROOT, ".env.local"), quiet: true });
    TOKEN = process.env.PRINTFUL_ACCESS_TOKEN ?? "";
    STORE_ID = process.env.PRINTFUL_STORE_ID ?? "";
}

// ── Small helpers ──────────────────────────────────────────────────────────────

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function log(...parts: unknown[]): void {
    console.log(...parts);
}

function readJson<T>(file: string): T | null {
    try {
        return JSON.parse(fs.readFileSync(file, "utf8")) as T;
    } catch {
        return null;
    }
}

function writeJson(file: string, value: unknown): void {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(value, null, 1));
}

/** "Navy Blazer" → "navy-blazer"; no colour → "default" */
export function colourSlug(name: string | null | undefined): string {
    const slug = (name ?? "")
        .normalize("NFKD")
        .replace(/[̀-ͯ]/g, "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "");
    return slug || "default";
}

function hash(value: unknown): string {
    return createHash("sha1").update(JSON.stringify(value)).digest("hex").slice(0, 12);
}

// ── The API, throttled ─────────────────────────────────────────────────────────

class ApiError extends Error {
    status: number;
    constructor(status: number, message: string) {
        super(message);
        this.status = status;
    }
}

let lastCall = 0;
let lastTask = 0;

async function api<T>(apiPath: string, options: { method?: string; body?: unknown; task?: boolean } = {}): Promise<T> {
    if (!TOKEN || !STORE_ID) throw new Error("PRINTFUL_ACCESS_TOKEN or PRINTFUL_STORE_ID is missing from .env.local");
    for (let attempt = 0; attempt < 8; attempt++) {
        const now = Date.now();
        const wait = Math.max(lastCall + API_GAP_MS - now, options.task ? lastTask + TASK_GAP_MS - now : 0);
        if (wait > 0) await sleep(wait);
        lastCall = Date.now();
        if (options.task) lastTask = lastCall;
        let response: Response;
        try {
            response = await fetch(`${API}${apiPath}`, {
                method: options.method ?? "GET",
                headers: {
                    Authorization: `Bearer ${TOKEN}`,
                    "X-PF-Store-Id": STORE_ID,
                    "Content-Type": "application/json",
                },
                body: options.body === undefined ? undefined : JSON.stringify(options.body),
            });
        } catch (error) {
            const delay = Math.min(60, 5 * 2 ** attempt);
            log(`  network error on ${apiPath} (${(error as Error).message}); retrying in ${delay}s`);
            await sleep(delay * 1000);
            continue;
        }
        const json = (await response.json().catch(() => null)) as { code?: number; result?: unknown; error?: { message?: string } } | null;
        const limited = response.status === 429 || json?.code === 429;
        if (limited || response.status >= 500) {
            const retryAfter = Number.parseFloat(response.headers.get("retry-after") ?? "");
            const delay = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter + 1 : Math.min(120, 15 * 2 ** attempt);
            log(`  ${limited ? "rate limited" : `HTTP ${response.status}`} on ${apiPath}; waiting ${Math.round(delay)}s`);
            await sleep(delay * 1000);
            continue;
        }
        if (!response.ok || (json?.code !== undefined && json.code >= 400)) {
            const message = json?.error?.message ?? (typeof json?.result === "string" ? json.result : response.statusText);
            throw new ApiError(response.status, `${apiPath}: ${message}`);
        }
        return json as T;
    }
    throw new ApiError(429, `${apiPath}: gave up after repeated rate limits`);
}

async function download(url: string, file: string): Promise<boolean> {
    for (let attempt = 0; attempt < 4; attempt++) {
        try {
            const response = await fetch(url);
            if (response.status === 403 || response.status === 404) return false;
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const bytes = Buffer.from(await response.arrayBuffer());
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.writeFileSync(file, bytes);
            return true;
        } catch (error) {
            log(`  download failed (${(error as Error).message}), retrying`);
            await sleep(3000 * (attempt + 1));
        }
    }
    return false;
}

// ── Printful's data ────────────────────────────────────────────────────────────

interface V1File {
    id: number;
    type: string;
    filename: string | null;
    url: string | null;
    preview_url: string | null;
    width: number;
    height: number;
    visible?: boolean;
}

interface V1Variant {
    id: number;
    name: string;
    retail_price: string;
    currency: string;
    color?: string | null;
    size?: string | null;
    availability_status?: string | null;
    is_ignored?: boolean;
    synced?: boolean;
    variant_id: number;
    product: { variant_id: number; product_id: number; name: string } | null;
    files?: V1File[];
    options?: Array<{ id: string; value: unknown }>;
}

interface V1Product {
    sync_product: { id: number; name: string; thumbnail_url?: string | null; is_ignored?: boolean };
    sync_variants: V1Variant[];
}

interface V2Layer {
    type: string;
    position?: { width: number; height: number; top: number; left: number } | null;
}

interface V2Placement {
    placement: string;
    technique: string;
    layers: V2Layer[];
}

interface V2Variant {
    id: number;
    catalog_variant_id: number;
    placements: V2Placement[];
}

interface Printfiles {
    product_id: number;
    available_placements: Record<string, string>;
    printfiles: Array<{ printfile_id: number; width: number; height: number; dpi: number; fill_mode: string }>;
    variant_printfiles: Array<{ variant_id: number; placements: Record<string, number> }>;
    option_groups: string[];
    options: string[];
}

interface Templates {
    variant_mapping: Array<{ variant_id: number; templates: Array<{ placement: string; template_id: number }> }>;
    conflicting_placements: Array<{ placement: string; conflicts: string[] }>;
}

const productFile = (id: number) => path.join(CACHE, "products", `v1-${id}.json`);
const positionsFile = (id: number) => path.join(CACHE, "products", `v2-${id}.json`);
const printfilesFile = (catalogId: number) => path.join(CACHE, "catalog", `printfiles-${catalogId}.json`);
const templatesFile = (catalogId: number) => path.join(CACHE, "catalog", `templates-${catalogId}.json`);
/** v2 mockup styles: the placements the generator can actually draw (v1's templates list more) */
const stylesFile = (catalogId: number) => path.join(CACHE, "catalog", `styles-${catalogId}.json`);

interface MockupStyles {
    placement: string;
    technique: string;
    mockup_styles: Array<{ id: number; category_name: string; view_name: string }>;
}
const taskFile = (id: number) => path.join(CACHE, "tasks", `${id}.json`);
const mockupDir = (id: number) => path.join(CACHE, "mockups", String(id));

function listedVariants(product: V1Product): V1Variant[] {
    return product.sync_variants.filter((v) => {
        if (v.is_ignored || v.synced === false || !v.product) return false;
        const price = Number.parseFloat(v.retail_price);
        return Number.isFinite(price) && price > 0;
    });
}

function catalogId(product: V1Product): number | null {
    return listedVariants(product)[0]?.product?.product_id ?? null;
}

async function fetchStage(): Promise<number[]> {
    log("fetch: the store's products");
    const listFile = path.join(CACHE, "products", "list.json");
    let list = refresh ? null : readJson<Array<{ id: number; name: string; is_ignored: boolean }>>(listFile);
    if (!list) {
        const all: Array<{ id: number; name: string; is_ignored: boolean }> = [];
        for (let offset = 0; ; offset += 100) {
            const page = await api<{ result: typeof all; paging?: { total: number } }>(`/sync/products?limit=100&offset=${offset}`);
            all.push(...page.result);
            if (!page.paging || all.length >= page.paging.total || page.result.length === 0) break;
        }
        list = all;
        writeJson(listFile, list);
    }
    const ids = list.filter((p) => !p.is_ignored).map((p) => p.id).filter((id) => only.size === 0 || only.has(id));
    log(`  ${list.length} products, ${ids.length} to do`);

    const catalogIds = new Set<number>();
    for (const id of ids) {
        if (refresh || !fs.existsSync(productFile(id))) {
            const details = await api<{ result: V1Product }>(`/sync/products/${id}`);
            writeJson(productFile(id), details.result);
        }
        if (refresh || !fs.existsSync(positionsFile(id))) {
            const variants: V2Variant[] = [];
            for (let offset = 0; ; offset += 100) {
                const page = await api<{ data: V2Variant[]; paging?: { total: number } }>(`/v2/sync-products/${id}/sync-variants?limit=100&offset=${offset}`);
                variants.push(...page.data);
                if (!page.paging || variants.length >= page.paging.total || page.data.length === 0) break;
            }
            writeJson(positionsFile(id), variants);
        }
        const product = readJson<V1Product>(productFile(id));
        const cid = product ? catalogId(product) : null;
        if (cid) catalogIds.add(cid);
    }

    for (const cid of catalogIds) {
        if (refresh || !fs.existsSync(printfilesFile(cid))) {
            const printfiles = await api<{ result: Printfiles }>(`/mockup-generator/printfiles/${cid}`);
            writeJson(printfilesFile(cid), printfiles.result);
        }
        if (refresh || !fs.existsSync(templatesFile(cid))) {
            const templates = await api<{ result: Templates }>(`/mockup-generator/templates/${cid}`);
            writeJson(templatesFile(cid), templates.result);
        }
        if (refresh || !fs.existsSync(stylesFile(cid))) {
            const styles = await api<{ data: MockupStyles[] }>(`/v2/catalog-products/${cid}/mockup-styles?limit=100`);
            writeJson(stylesFile(cid), styles.data);
        }
    }
    log(`  ${catalogIds.size} catalogue products`);
    return ids;
}

function cachedIds(): number[] {
    const list = readJson<Array<{ id: number; is_ignored: boolean }>>(path.join(CACHE, "products", "list.json")) ?? [];
    return list.filter((p) => !p.is_ignored).map((p) => p.id).filter((id) => only.size === 0 || only.has(id));
}

// ── Planning a render ──────────────────────────────────────────────────────────

interface TaskFile {
    placement: string;
    image_url: string;
    position: { area_width: number; area_height: number; width: number; height: number; top: number; left: number; limit_to_print_area: boolean };
}

interface TaskBody {
    variant_ids: number[];
    format: "png";
    width: number;
    option_groups: string[];
    options?: string[];
    files: TaskFile[];
    product_options?: Record<string, unknown>;
}

interface ColourPlan {
    colour: string | null;
    slug: string;
    syncVariantId: number;
    catalogVariantId: number;
}

interface Plan {
    productId: number;
    name: string;
    catalogId: number;
    kind: RoomMerch["kind"];
    style: string;
    colours: ColourPlan[];
    body: TaskBody;
    /** Placements added only to show a blank side (their print file must come back empty) */
    blankPlacements: string[];
    /** Which placement's picture is which side, best first */
    frontPlacements: string[];
    backPlacements: string[];
    /** Mockup views that count as the front, best first ("front", "left-front") */
    frontViews: string[];
    /**
     * The product has a print on its back that Printful's generator can't draw: show no back at
     * all rather than a blank one that isn't what's sold
     */
    hideBack: boolean;
    notes: string[];
}

/** Placements that put a print on the back of a garment, best first */
const BACK_PLACEMENTS = ["back", "embroidery_large_back", "back_large", "label_outside", "top_back", "embroidery_back_neck", "leg_back_left", "leg_back_right"];
/** Where a blank back can be rendered from, best first */
const BLANK_BACK_PLACEMENTS = ["back", "leg_back_left", "leg_back_right", "back_large"];

function pickVariant(variants: V1Variant[]): V1Variant {
    const available = variants.filter((v) => !v.availability_status || v.availability_status === "active");
    const pool = available.length > 0 ? available : variants;
    for (const size of SIZE_PREFERENCE) {
        const match = pool.find((v) => v.size === size);
        if (match) return match;
    }
    return pool[Math.floor(pool.length / 2)];
}

const tokens = (name: string) => name.split("_").sort().join("_");

/**
 * v1 file types → mockup placements (v2's names): the same name; the same words in another
 * order ("front_left_leg" is "leg_front_left"); "default" for whichever front is left; else
 * the placement in the same position of the list (the two lists come in the same order)
 */
export function placementForFile(type: string, index: number, v2Placements: string[], v1Types: string[]): string | null {
    const unique = [...new Set(v2Placements)];
    if (unique.includes(type)) return type;
    const reordered = unique.find((p) => tokens(p) === tokens(type));
    if (reordered) return reordered;
    const unmatched = unique.filter((p) => !v1Types.includes(p) && !v1Types.some((t) => tokens(t) === tokens(p)));
    if (type === "default") return unmatched.find((p) => p === "front" || p === "default") ?? unmatched[0] ?? null;
    return unique.length === v1Types.length && unmatched.includes(unique[index]) ? unique[index] : null;
}

/**
 * The layer position for a placement, in inches. Some products list a placement once per size
 * (the pillow: 18″, 20″×12″ and 22″ each have their own front); the one meant for this print
 * area is the one that fills it most evenly.
 */
export function layerFor(
    placements: ReadonlyArray<V2Placement>,
    placement: string,
    area: { width: number; height: number },
): { width: number; height: number; top: number; left: number } | null {
    let best: { width: number; height: number; top: number; left: number } | null = null;
    let bestMiss = Infinity;
    for (const p of placements) {
        if (p.placement !== placement) continue;
        const position = p.layers.find((l) => l.type === "file")?.position;
        if (!position) continue;
        const miss = Math.abs(2 * position.left + position.width - area.width) + Math.abs(2 * position.top + position.height - area.height);
        if (miss < bestMiss) {
            best = position;
            bestMiss = miss;
        }
    }
    return best;
}

/**
 * Where a print file goes in its print area, in the area's pixels. A file the size of the whole
 * area is the design already laid out in it (Printful's design maker saves these): the saved
 * layer position is the original artwork's inside it, and squeezing the laid-out file into that
 * box would shrink the print, so it fills the area. Otherwise the saved layer position (inches)
 * at the area's dpi; with none saved, the file fitted and centred (fitted: true).
 */
export function printPosition(
    file: { width: number; height: number },
    printfile: { width: number; height: number; dpi: number },
    layer: { width: number; height: number; top: number; left: number } | null,
): { position: TaskFile["position"]; fitted: boolean } {
    // Keys in this order: the task body's hash (which decides whether to render again) depends on it
    const at = (width: number, height: number, top: number, left: number): TaskFile["position"] => ({
        area_width: printfile.width,
        area_height: printfile.height,
        width,
        height,
        top,
        left,
        limit_to_print_area: true,
    });
    if (file.width === printfile.width && file.height === printfile.height) {
        return { position: at(printfile.width, printfile.height, 0, 0), fitted: false };
    }
    if (layer) {
        const dpi = printfile.dpi;
        const position = at(Math.round(layer.width * dpi), Math.round(layer.height * dpi), Math.round(layer.top * dpi), Math.round(layer.left * dpi));
        return { position, fitted: false };
    }
    const scale = Math.min(printfile.width / file.width, printfile.height / file.height);
    const width = Math.round(file.width * scale);
    const height = Math.round(file.height * scale);
    return { position: at(width, height, Math.round((printfile.height - height) / 2), Math.round((printfile.width - width) / 2)), fitted: true };
}

function planProduct(product: V1Product, merch: RoomMerch | undefined): Plan | { productId: number; error: string } {
    const productId = product.sync_product.id;
    const fail = (error: string) => ({ productId, error });
    const listed = listedVariants(product);
    const cid = catalogId(product);
    if (!cid || listed.length === 0) return fail("nothing listed");
    const printfiles = readJson<Printfiles>(printfilesFile(cid));
    const templates = readJson<Templates>(templatesFile(cid));
    const positions = readJson<V2Variant[]>(positionsFile(productId)) ?? [];
    if (!printfiles || !templates) return fail(`no printfiles/templates for catalogue product ${cid}`);
    const notes: string[] = [];

    // One variant per colour, in Printful's order
    const byColour = new Map<string | null, V1Variant[]>();
    for (const v of listed) {
        const key = v.color ?? null;
        if (!byColour.has(key)) byColour.set(key, []);
        byColour.get(key)!.push(v);
    }
    const kind = merch?.kind ?? "garment";
    const colourEntries = [...byColour.entries()];
    // A colour-less row next to coloured ones (the Jeeps long sleeve has one) isn't a colour of its own
    const coloured = colourEntries.filter(([c]) => c !== null);
    const entries = coloured.length > 0 ? coloured : colourEntries;
    if (coloured.length > 0 && coloured.length < colourEntries.length) notes.push("a variant with no colour was left out");
    const colours: ColourPlan[] = entries.map(([colour, variants]) => {
        const v = pickVariant(variants);
        return { colour, slug: colourSlug(colour), syncVariantId: v.id, catalogVariantId: v.product!.variant_id };
    });

    // The print files and where they sit, from the first colour's variant (every colour of a
    // product carries the same design; checked below)
    const reference = listed.find((v) => v.id === colours[0].syncVariantId)!;
    const v2 = positions.find((p) => p.id === reference.id);
    if (!v2) return fail("no v2 placement data");
    const v2Placements = v2.placements.map((p) => p.placement);
    const files = (reference.files ?? []).filter((f) => f.type !== "preview" && f.type !== "mockup" && (f.url || f.preview_url));
    const v1Types = files.map((f) => f.type);
    const variantPrintfiles = printfiles.variant_printfiles.find((vp) => vp.variant_id === colours[0].catalogVariantId);
    const variantTemplates = templates.variant_mapping.find((vm) => vm.variant_id === colours[0].catalogVariantId)?.templates ?? [];
    const taskFiles: TaskFile[] = [];
    // Placements the generator can draw (v2's mockup styles); null when that wasn't fetched
    const styles = readJson<MockupStyles[]>(stylesFile(cid));
    const drawable = styles ? new Set(styles.filter((s) => s.mockup_styles.length > 0).map((s) => s.placement)) : null;
    let hideBack = false;
    for (const [index, file] of files.entries()) {
        const placement = placementForFile(file.type, index, v2Placements, v1Types);
        if (!placement) {
            notes.push(`file type ${file.type} has no placement`);
            continue;
        }
        if (!variantTemplates.some((t) => t.placement === placement) || (drawable && !drawable.has(placement))) {
            notes.push(`Printful's generator has no mockup for ${placement}; left out`);
            if (BACK_PLACEMENTS.includes(placement)) hideBack = true;
            continue;
        }
        const printfileId = variantPrintfiles?.placements[placement];
        const printfile = printfiles.printfiles.find((p) => p.printfile_id === printfileId);
        if (!printfile) {
            notes.push(`no print file size for ${placement}`);
            continue;
        }
        const dpi = printfile.dpi || 150;
        const layer = layerFor(v2.placements, placement, { width: printfile.width / dpi, height: printfile.height / dpi });
        const { position, fitted } = printPosition(file, { ...printfile, dpi }, layer);
        if (fitted) notes.push(`${placement}: no saved position, fitted and centred`);
        taskFiles.push({ placement, image_url: (file.url || file.preview_url)!, position });
    }
    if (taskFiles.length === 0) return fail("no print files to render");

    // Every colour must carry the same files, or one task can't render them all
    for (const c of colours.slice(1)) {
        const v = listed.find((x) => x.id === c.syncVariantId)!;
        const same = JSON.stringify((v.files ?? []).filter((f) => f.type !== "preview").map((f) => [f.type, f.id]).sort()) ===
            JSON.stringify(files.map((f) => [f.type, f.id]).sort());
        if (!same) notes.push(`${c.colour}: its print files differ from ${colours[0].colour}'s; rendered with ${colours[0].colour}'s`);
    }

    // Garments show their back too: a printed back if there is one, else a blank one
    const blankPlacements: string[] = [];
    const placed = taskFiles.map((f) => f.placement);
    const conflicts = (placement: string) =>
        placed.some((p) => templates.conflicting_placements.find((c) => c.placement === p)?.conflicts.includes(placement)) ||
        (templates.conflicting_placements.find((c) => c.placement === placement)?.conflicts ?? []).some((c) => placed.includes(c));
    if (kind === "garment" && !hideBack && !placed.some((p) => BACK_PLACEMENTS.includes(p))) {
        // A placement on the back that nothing else rules out: "back", or the shorts' back leg
        const blank = BLANK_BACK_PLACEMENTS.find(
            (p) =>
                printfiles.available_placements[p] &&
                variantPrintfiles?.placements[p] !== undefined &&
                variantTemplates.some((t) => t.placement === p) &&
                !conflicts(p),
        );
        const backPrintfile = blank ? printfiles.printfiles.find((p) => p.printfile_id === variantPrintfiles?.placements[blank]) : undefined;
        if (blank && backPrintfile) {
            taskFiles.push({
                placement: blank,
                image_url: taskFiles[0].image_url,
                // Wholly outside the print area, so nothing is printed (checked after rendering)
                position: {
                    area_width: backPrintfile.width,
                    area_height: backPrintfile.height,
                    width: 8,
                    height: 8,
                    top: backPrintfile.height * 4,
                    left: backPrintfile.width * 4,
                    limit_to_print_area: false,
                },
            });
            blankPlacements.push(blank);
        } else {
            notes.push("no blank back available (no back placement, or it conflicts)");
        }
    }

    const styleOrder = STYLE_OVERRIDE[cid] ?? STYLE_PREFERENCE;
    const style = styleOrder.find((s) => printfiles.option_groups.includes(s)) ?? printfiles.option_groups[0];
    const views = VIEW_OVERRIDE[cid];
    // An empty list asks for every view of the style
    const wanted = views?.options ?? (hideBack ? ["Front"] : ["Front", "Back"]);
    const options = views?.options.length === 0 ? [] : printfiles.options.filter((o) => wanted.includes(o));

    const productOptions: Record<string, unknown> = {};
    for (const option of reference.options ?? []) {
        const value = option.value;
        if (value === null || value === undefined || value === "" || (Array.isArray(value) && value.length === 0)) continue;
        if (option.id === "lifelike" || option.id === "embroidery_type" || /thread_colors/.test(option.id)) productOptions[option.id] = value;
    }

    const body: TaskBody = {
        variant_ids: colours.map((c) => c.catalogVariantId),
        format: "png",
        width: MOCKUP_WIDTH,
        option_groups: [style],
        ...(options.length > 0 ? { options } : {}),
        files: taskFiles,
        ...(Object.keys(productOptions).length > 0 ? { product_options: productOptions } : {}),
    };

    const frontPlacements = taskFiles
        .map((f) => f.placement)
        .filter((p) => !BACK_PLACEMENTS.includes(p))
        .sort((a, b) => Number(b === "front" || b === "default") - Number(a === "front" || a === "default"));
    const backPlacements = BACK_PLACEMENTS.filter((p) => placed.includes(p) || blankPlacements.includes(p));
    if (USE_STORE_PREVIEW[productId]) notes.push(USE_STORE_PREVIEW[productId]);
    return {
        productId,
        name: product.sync_product.name,
        catalogId: cid,
        kind,
        style,
        colours,
        body,
        blankPlacements,
        frontPlacements,
        backPlacements,
        frontViews: views?.front ?? ["front"],
        hideBack,
        notes,
    };
}

// ── Rendering ──────────────────────────────────────────────────────────────────

interface MockupResult {
    placement: string;
    variant_ids: number[];
    mockup_url: string;
    extra?: Array<{ title: string; option: string; option_group: string; url: string }>;
}

interface TaskResult {
    task_key: string;
    status: "pending" | "completed" | "failed";
    error?: string;
    mockups?: MockupResult[];
    printfiles?: Array<{ variant_ids: number[]; placement: string; url: string }>;
}

interface TaskRecord {
    hash: string;
    body: TaskBody;
    taskKey: string | null;
    status: "pending" | "completed" | "failed" | "downloaded";
    error?: string;
    result?: TaskResult;
    /** colour slug → side → local png, and the blank check */
    images?: Record<string, { front?: string; back?: string; frontPlacement?: string; backPlacement?: string; backBlank?: boolean }>;
    updatedAt: string;
}

const VIEWS = ["case-on-phone", "case-with-phone", "left-front", "right-front", "left-back", "right-back", "front", "back", "left", "right", "top", "bottom"];

/** "unisex-…-black-back-6b1223db41fcf.png" → "back"; "…-left-front-….png" → "left-front"; "…-front-2-….png" → "front-2" */
export function mockupView(url: string): string {
    const name = decodeURIComponent(url.split("?")[0].split("/").pop() ?? "")
        .toLowerCase()
        .replace(/\.(png|jpe?g|webp)$/, "")
        .replace(/-[0-9a-f]{12,14}$/, "");
    for (const view of VIEWS) {
        const match = name.match(new RegExp(`-(${view})(-\\d+)?$`));
        if (match) return match[1] + (match[2] ?? "");
    }
    return "unknown";
}

async function pngIsEmpty(file: string): Promise<boolean> {
    const { data } = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    for (let i = 3; i < data.length; i += 4) if (data[i] !== 0) return false;
    return true;
}

async function renderProduct(plan: Plan): Promise<TaskRecord> {
    const file = taskFile(plan.productId);
    const bodyHash = hash(plan.body);
    let record = readJson<TaskRecord>(file);
    if (record && record.hash !== bodyHash) {
        log(`  ${plan.productId}: what it's made from changed; rendering again`);
        record = null;
    }
    if (!record || record.status === "failed") {
        const created = await api<{ result: { task_key: string; status: string } }>(`/mockup-generator/create-task/${plan.catalogId}`, {
            method: "POST",
            body: plan.body,
            task: true,
        });
        record = { hash: bodyHash, body: plan.body, taskKey: created.result.task_key, status: "pending", updatedAt: new Date().toISOString() };
        writeJson(file, record);
    }
    if (record.status === "pending" && record.taskKey) {
        for (let i = 0; i < POLL_TRIES; i++) {
            await sleep(POLL_MS);
            const polled = await api<{ result: TaskResult }>(`/mockup-generator/task?task_key=${encodeURIComponent(record.taskKey)}`);
            if (polled.result.status === "pending") continue;
            record.status = polled.result.status;
            record.result = polled.result;
            record.error = polled.result.error;
            record.updatedAt = new Date().toISOString();
            writeJson(file, record);
            break;
        }
        if (record.status === "pending") throw new Error(`${plan.productId}: task still pending after ${(POLL_MS * POLL_TRIES) / 1000}s`);
    }
    if (record.status === "failed") throw new Error(`${plan.productId}: task failed: ${record.error ?? "no reason given"}`);

    // Download every colour's front and back while the generator's links last. Pictures left from
    // an earlier render of this product are cleared first, so none of them is mistaken for this one's
    const dir = mockupDir(plan.productId);
    if (record.status !== "downloaded") fs.rmSync(dir, { recursive: true, force: true });
    const images: NonNullable<TaskRecord["images"]> = {};
    const mockups = record.result?.mockups ?? [];
    let expired = false;
    for (const colour of plan.colours) {
        // Every picture the task made of this colour: each placement's main mockup and its extras
        const candidates = mockups
            .filter((m) => m.variant_ids.includes(colour.catalogVariantId))
            .flatMap((m) => [
                { placement: m.placement, url: m.mockup_url, view: mockupView(m.mockup_url) },
                ...(m.extra ?? []).map((e) => ({ placement: m.placement, url: e.url, view: mockupView(e.url) })),
            ]);
        const entry: NonNullable<TaskRecord["images"]>[string] = {};
        for (const side of ["front", "back"] as const) {
            if (side === "back" && plan.hideBack) continue;
            // The side's own placements first, then whichever placement's views include it (newer
            // templates give the back as an extra of the front placement, label and all)
            const own = side === "front" ? plan.frontPlacements : plan.backPlacements;
            const placements = [...own, ...new Set(candidates.map((c) => c.placement).filter((p) => !own.includes(p)))];
            const views = side === "front" ? plan.frontViews : ["back"];
            let chosen: (typeof candidates)[number] | undefined;
            for (const view of views) {
                for (const placement of placements) {
                    chosen = candidates.find((c) => c.placement === placement && c.view === view);
                    if (chosen) break;
                }
                if (chosen) break;
            }
            if (!chosen) continue;
            const pick = chosen;
            const target = path.join(dir, `${colour.slug}-${side}.png`);
            if (!fs.existsSync(target) && !(await download(chosen.url, target))) {
                expired = true;
                continue;
            }
            entry[side] = path.relative(CACHE, target);
            entry[`${side}Placement`] = chosen.placement;
            if (side === "back" && plan.blankPlacements.includes(chosen.placement)) {
                // The print file Printful made for the blank side must be empty
                const printfile = record.result?.printfiles?.find((p) => p.placement === pick.placement && p.variant_ids.includes(colour.catalogVariantId));
                const printTarget = path.join(dir, `${colour.slug}-printfile-${chosen.placement}.png`);
                let blank = false;
                if (printfile && (fs.existsSync(printTarget) || (await download(printfile.url, printTarget)))) blank = await pngIsEmpty(printTarget);
                entry.backBlank = blank;
                if (!blank) {
                    log(`  ${plan.productId} ${colour.slug}: the blank back's print file isn't empty; leaving the back out`);
                    delete entry.back;
                    delete entry.backPlacement;
                }
            } else if (side === "back" && !plan.backPlacements.some((p) => !plan.blankPlacements.includes(p))) {
                // The back view of a front placement, on a product with nothing printed on its back
                entry.backBlank = true;
            }
        }
        images[colour.slug] = entry;
    }
    if (expired) {
        log(`  ${plan.productId}: the generator's links had expired; rendering again`);
        fs.rmSync(file, { force: true });
        return renderProduct(plan);
    }
    record.images = images;
    record.status = "downloaded";
    record.updatedAt = new Date().toISOString();
    writeJson(file, record);
    return record;
}

/**
 * Products whose print the generator can't draw as it's sold, so each colour's picture is the
 * store's own Printful mockup of it (the sync variant's preview file) instead. These come at
 * Printful's preview size (800 px), so their close-ups are softer.
 */
const USE_STORE_PREVIEW: Record<number, string> = {
    // The chest embroidery is a black-backed JPG with the black thread set to "transparent"; the
    // generator ignores that and stitches the whole print area as a solid white square. Its large
    // back embroidery has no mockup at all, so no back is shown.
    391575964: "the generator stitches the embroidery as a solid square; using the store's own Printful mockups",
    // Two thread colours, black and green, for a black disc on white: the generator maps them the
    // other way round from the store's mockup and stitches a solid green square
    391526526: "the generator maps the embroidery's thread colours the other way round from the store's mockup; using the store's own Printful mockup",
};

/** Each colour's front from the store's own Printful mockups (the sync variants' preview files) */
async function storePreviews(plan: Plan): Promise<TaskRecord> {
    const product = readJson<V1Product>(productFile(plan.productId));
    if (!product) throw new Error(`${plan.productId}: no product data`);
    const dir = mockupDir(plan.productId);
    const images: NonNullable<TaskRecord["images"]> = {};
    const sources: Record<string, string> = {};
    for (const colour of plan.colours) {
        const previews = listedVariants(product)
            .filter((v) => (v.color ?? null) === colour.colour)
            .flatMap((v) => v.files ?? [])
            .filter((f) => (f.type === "preview" || f.type === "mockup") && f.preview_url);
        const front = previews.find((f) => !/(^|-)back(-|\.|$)/i.test(f.filename ?? "")) ?? null;
        if (!front?.preview_url) continue;
        const target = path.join(dir, `${colour.slug}-front-store.png`);
        if (!fs.existsSync(target) && !(await download(front.preview_url, target))) continue;
        sources[colour.slug] = front.preview_url;
        images[colour.slug] = { front: path.relative(CACHE, target), frontPlacement: "store-preview" };
    }
    const record: TaskRecord = {
        hash: hash({ storePreview: sources }),
        body: plan.body,
        taskKey: null,
        status: "downloaded",
        images,
        updatedAt: new Date().toISOString(),
    };
    writeJson(taskFile(plan.productId), record);
    return record;
}

function loadMerch(ids: number[]): Map<number, RoomMerch> {
    const details = ids.map((id) => readJson<V1Product>(productFile(id))).filter((p): p is V1Product => p !== null);
    const response = buildRackResponse(details as unknown as PrintfulProductLike[]);
    const map = new Map<number, RoomMerch>();
    for (const item of [...response.garments, ...response.accessories]) map.set(item.id, item);
    return map;
}

async function renderStage(ids: number[]): Promise<void> {
    log("render: Printful's mockup generator");
    const merch = loadMerch(ids);
    const failures: string[] = [];
    const plans: Plan[] = [];
    for (const id of ids) {
        const product = readJson<V1Product>(productFile(id));
        if (!product) {
            failures.push(`${id}: no product data (run fetch)`);
            continue;
        }
        const plan = planProduct(product, merch.get(id));
        if ("error" in plan) {
            failures.push(`${id}: ${plan.error}`);
            continue;
        }
        plans.push(plan);
        writeJson(path.join(CACHE, "plans", `${id}.json`), plan);
    }
    for (const plan of plans) {
        log(`  ${plan.productId} ${plan.name} (catalogue ${plan.catalogId}, ${plan.style}, ${plan.colours.length} colour${plan.colours.length === 1 ? "" : "s"})${plan.notes.length ? ` — ${plan.notes.join("; ")}` : ""}`);
        try {
            const record = USE_STORE_PREVIEW[plan.productId] ? await storePreviews(plan) : await renderProduct(plan);
            const missing = plan.colours.filter((c) => !record.images?.[c.slug]?.front).map((c) => c.colour ?? "default");
            if (missing.length) failures.push(`${plan.productId}: no front for ${missing.join(", ")}`);
        } catch (error) {
            failures.push(`${plan.productId}: ${(error as Error).message}`);
            log(`  ! ${(error as Error).message}`);
        }
    }
    writeJson(path.join(CACHE, "render-failures.json"), failures);
    if (failures.length) log(`render: ${failures.length} problem(s):\n  ${failures.join("\n  ")}`);
}

// ── Processing ─────────────────────────────────────────────────────────────────

interface Bounds {
    left: number;
    top: number;
    width: number;
    height: number;
}

/**
 * The picture with its background made transparent. The generator's flat PNGs come transparent
 * already. A store mockup on a flat backdrop has the backdrop's colour (read at its corners)
 * flood-filled away from the edges; then the 2 px rim around the garment, where its colour and
 * the backdrop's were blended, is unmixed: each rim pixel takes the colour of the garment just
 * inside it and an alpha from how far it lies between backdrop and garment, so a dark garment
 * cut from a white backdrop keeps no white halo.
 */
async function transparent(file: string): Promise<{ data: Buffer; width: number; height: number }> {
    const { data, info } = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const { width, height } = info;
    const count = width * height;
    const px = (x: number, y: number) => (y * width + x) * 4;
    const corners = [px(0, 0), px(width - 1, 0), px(0, height - 1), px(width - 1, height - 1)];
    if (corners.every((i) => data[i + 3] === 0)) return { data, width, height };

    const bg = [0, 1, 2].map((c) => Math.round(corners.reduce((sum, i) => sum + data[i + c], 0) / corners.length));
    const distance = (i: number) => Math.max(Math.abs(data[i] - bg[0]), Math.abs(data[i + 1] - bg[1]), Math.abs(data[i + 2] - bg[2]));
    const HARD = 12;
    const RIM = 2;
    const INNER = RIM + 3;

    // The backdrop: everything near its colour that touches the picture's edge
    const ring = new Uint8Array(count).fill(255);
    const queue = new Int32Array(count);
    let head = 0;
    let tail = 0;
    const stack: number[] = [];
    for (let x = 0; x < width; x++) stack.push(x, (height - 1) * width + x);
    for (let y = 0; y < height; y++) stack.push(y * width, y * width + width - 1);
    while (stack.length) {
        const p = stack.pop()!;
        if (ring[p] === 0 || distance(p * 4) > HARD) continue;
        ring[p] = 0;
        queue[tail++] = p;
        const x = p % width;
        if (x > 0) stack.push(p - 1);
        if (x < width - 1) stack.push(p + 1);
        if (p >= width) stack.push(p - width);
        if (p < count - width) stack.push(p + width);
    }
    // How many pixels in from the backdrop each garment pixel is, up to INNER
    while (head < tail) {
        const p = queue[head++];
        const next = ring[p] + 1;
        if (next > INNER) continue;
        const x = p % width;
        for (const q of [x > 0 ? p - 1 : -1, x < width - 1 ? p + 1 : -1, p - width, p + width]) {
            if (q < 0 || q >= count || ring[q] <= next) continue;
            ring[q] = next;
            queue[tail++] = q;
        }
    }

    const out = Buffer.from(data);
    for (let p = 0; p < count; p++) {
        const i = p * 4;
        if (ring[p] === 0) {
            out[i + 3] = 0;
            continue;
        }
        if (ring[p] > RIM) continue;
        // The garment's own colour: the mean of the solid pixels just inside the rim
        const x = p % width;
        const y = (p - x) / width;
        let n = 0;
        const f = [0, 0, 0];
        for (let dy = -3; dy <= 3; dy++) {
            for (let dx = -3; dx <= 3; dx++) {
                const qx = x + dx;
                const qy = y + dy;
                if (qx < 0 || qy < 0 || qx >= width || qy >= height) continue;
                const q = qy * width + qx;
                if (ring[q] <= RIM) continue;
                f[0] += data[q * 4];
                f[1] += data[q * 4 + 1];
                f[2] += data[q * 4 + 2];
                n++;
            }
        }
        if (n === 0) continue;
        for (let c = 0; c < 3; c++) f[c] /= n;
        const fb = [f[0] - bg[0], f[1] - bg[1], f[2] - bg[2]];
        const span = fb[0] * fb[0] + fb[1] * fb[1] + fb[2] * fb[2];
        // A garment close to the backdrop's colour can't be unmixed: keep the pixel as it is
        if (span < 40 * 40) continue;
        const cb = [data[i] - bg[0], data[i + 1] - bg[1], data[i + 2] - bg[2]];
        const a = Math.min(1, Math.max(0, (cb[0] * fb[0] + cb[1] * fb[1] + cb[2] * fb[2]) / span));
        out[i] = Math.round(f[0]);
        out[i + 1] = Math.round(f[1]);
        out[i + 2] = Math.round(f[2]);
        out[i + 3] = Math.round(data[i + 3] * a);
    }
    return { data: out, width, height };
}

function alphaBounds(data: Buffer, width: number, height: number, threshold = 8): Bounds | null {
    let minX = width;
    let minY = height;
    let maxX = -1;
    let maxY = -1;
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            if (data[(y * width + x) * 4 + 3] <= threshold) continue;
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
        }
    }
    return maxX < 0 ? null : { left: minX, top: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
}

/** Where a garment of this size goes in a 720 × 800 frame (scaled ×k for bigger frames) */
export function frameGarment(size: { width: number; height: number }, rule: FrameRule): Bounds {
    const scale = Math.min(rule.maxWidth / size.width, (rule.bottom - rule.top) / size.height);
    const width = Math.round(size.width * scale);
    const height = Math.round(size.height * scale);
    return { left: Math.round((FRAME.width - width) / 2), top: rule.top, width, height };
}

function frameRule(item: RoomMerch | undefined): FrameRule {
    if (!item || item.kind !== "garment") return FRAME_RULES.shirt;
    if (item.hanger === "clips") return FRAME_RULES.clips;
    if (item.audience === "kids") return FRAME_RULES.kids;
    if (item.hanger === "hoodie") return FRAME_RULES.hooded;
    return FRAME_RULES.shirt;
}

interface ShotOut {
    front: string;
    front2x: string;
    back: string | null;
    back2x: string | null;
    atlas: string;
    /** The garment's box in the frame, as fractions of its width and height */
    bounds: [number, number, number, number];
    backBlank: boolean;
}

interface AccessoryOut {
    front: string;
    atlas: string;
    width: number;
    height: number;
}

async function writeWebp(input: sharp.Sharp, file: string): Promise<void> {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    await input.webp(WEBP).toFile(file);
}

/** The garment framed at 2x (1440 × 1600) as raw RGBA, and its box in 1x frame pixels */
async function framed2x(file: string, rule: FrameRule): Promise<{ buffer: Buffer; box: Bounds }> {
    const { data, width, height } = await transparent(file);
    const bounds = alphaBounds(data, width, height);
    if (!bounds) throw new Error(`${file} is empty`);
    const box = frameGarment(bounds, rule);
    const garment = await sharp(data, { raw: { width, height, channels: 4 } })
        .extract(bounds)
        .resize(box.width * 2, box.height * 2, { fit: "fill", kernel: "lanczos3" })
        .png()
        .toBuffer();
    const buffer = await sharp({ create: { width: FRAME.width * 2, height: FRAME.height * 2, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
        .composite([{ input: garment, left: box.left * 2, top: box.top * 2 }])
        .png()
        .toBuffer();
    return { buffer, box };
}

async function processStage(ids: number[]): Promise<{ garments: Record<number, Record<string, ShotOut>>; accessories: Record<number, Record<string, AccessoryOut>> }> {
    log("process: framing and compressing");
    const merch = loadMerch(ids);
    // With --only, the other products keep what an earlier run made of them
    const earlier = only.size > 0 ? readJson<{ garments: Record<number, Record<string, ShotOut>>; accessories: Record<number, Record<string, AccessoryOut>> }>(path.join(CACHE, "processed.json")) : null;
    const garments: Record<number, Record<string, ShotOut>> = { ...earlier?.garments };
    const accessories: Record<number, Record<string, AccessoryOut>> = { ...earlier?.accessories };
    for (const id of ids) {
        delete garments[id];
        delete accessories[id];
        const record = readJson<TaskRecord>(taskFile(id));
        const plan = readJson<Plan>(path.join(CACHE, "plans", `${id}.json`));
        if (!record?.images || !plan) continue;
        const item = merch.get(id);
        const out = path.join(OUT_DIR, String(id));
        // Start the product's folder afresh, so no picture from an earlier run outlives its render
        fs.rmSync(out, { recursive: true, force: true });
        const url = (name: string) => `${OUT_URL}/${id}/${name}`;
        for (const colour of plan.colours) {
            const images = record.images[colour.slug];
            if (!images?.front) continue;
            const key = colour.colour ?? NO_COLOUR;
            if (plan.kind === "accessory") {
                const { data, width, height } = await transparent(path.join(CACHE, images.front));
                const bounds = alphaBounds(data, width, height);
                if (!bounds) continue;
                const trimmed = sharp(data, { raw: { width, height, channels: 4 } }).extract(bounds);
                const scale = Math.min(1, ACCESSORY_SIDE / Math.max(bounds.width, bounds.height));
                const w = Math.round(bounds.width * scale);
                const h = Math.round(bounds.height * scale);
                await writeWebp(trimmed.clone().resize(w, h, { kernel: "lanczos3" }), path.join(out, `${colour.slug}-front.webp`));
                const a = ACCESSORY_ATLAS_SIDE / Math.max(w, h);
                await writeWebp(trimmed.clone().resize(Math.round(w * a), Math.round(h * a), { kernel: "lanczos3" }), path.join(out, `${colour.slug}-atlas.webp`));
                (accessories[id] ??= {})[key] = { front: url(`${colour.slug}-front.webp`), atlas: url(`${colour.slug}-atlas.webp`), width: w, height: h };
                continue;
            }
            const rule = frameRule(item);
            const front = await framed2x(path.join(CACHE, images.front), rule);
            await writeWebp(sharp(front.buffer), path.join(out, `${colour.slug}-front@2x.webp`));
            await writeWebp(sharp(front.buffer).resize(FRAME.width, FRAME.height, { kernel: "lanczos3" }), path.join(out, `${colour.slug}-front.webp`));
            await writeWebp(sharp(front.buffer).resize(ATLAS.width, ATLAS.height, { kernel: "lanczos3" }), path.join(out, `${colour.slug}-atlas.webp`));
            let back: string | null = null;
            let back2x: string | null = null;
            if (images.back) {
                const framed = await framed2x(path.join(CACHE, images.back), rule);
                await writeWebp(sharp(framed.buffer), path.join(out, `${colour.slug}-back@2x.webp`));
                await writeWebp(sharp(framed.buffer).resize(FRAME.width, FRAME.height, { kernel: "lanczos3" }), path.join(out, `${colour.slug}-back.webp`));
                back = url(`${colour.slug}-back.webp`);
                back2x = url(`${colour.slug}-back@2x.webp`);
            }
            const b = front.box;
            (garments[id] ??= {})[key] = {
                front: url(`${colour.slug}-front.webp`),
                front2x: url(`${colour.slug}-front@2x.webp`),
                back,
                back2x,
                atlas: url(`${colour.slug}-atlas.webp`),
                bounds: [b.left / FRAME.width, b.top / FRAME.height, b.width / FRAME.width, b.height / FRAME.height].map((n) => Math.round(n * 10000) / 10000) as ShotOut["bounds"],
                backBlank: Boolean(images.back && images.backBlank),
            };
        }
        log(`  ${id} ${plan.name}: ${plan.colours.length} colour(s)`);
    }
    writeJson(path.join(CACHE, "processed.json"), { garments, accessories });
    return { garments, accessories };
}

// ── The manifest ───────────────────────────────────────────────────────────────

/**
 * Hand-made cutouts kept as a colour's rail picture where they look better than the render
 * (decided by eye on the contact sheet; empty means every colour uses Printful's render).
 * Compared 2026-12-03 and none kept: the renders match the cutouts' look and framing, keep every
 * colour of a product consistent for the colour wipe, and the Knowledge Born box tee's cutout
 * (391353874) is the back of the shirt, not its front.
 */
const KEEP_CUTOUT: Record<number, string> = {};

function manifestSource(
    data: { garments: Record<number, Record<string, ShotOut>>; accessories: Record<number, Record<string, AccessoryOut>> },
    names: Map<number, string>,
): string {
    const garmentLines: string[] = [];
    for (const [id, colours] of Object.entries(data.garments).sort(([a], [b]) => Number(a) - Number(b))) {
        garmentLines.push(`    // ${names.get(Number(id)) ?? ""}`);
        garmentLines.push(`    ${id}: {`);
        for (const [colour, shot] of Object.entries(colours)) {
            const keep = KEEP_CUTOUT[Number(id)] === colour ? RACK_GARMENT_CONFIG[Number(id)]?.cutoutSrc : undefined;
            const source = keep ? "cutout" : USE_STORE_PREVIEW[Number(id)] ? "store" : "printful";
            const value = { ...shot, front: keep ?? shot.front, source };
            garmentLines.push(`        ${JSON.stringify(colour)}: ${JSON.stringify(value)},`);
        }
        garmentLines.push(`    },`);
    }
    const accessoryLines: string[] = [];
    for (const [id, colours] of Object.entries(data.accessories).sort(([a], [b]) => Number(a) - Number(b))) {
        accessoryLines.push(`    // ${names.get(Number(id)) ?? ""}`);
        accessoryLines.push(`    ${id}: {`);
        for (const [colour, shot] of Object.entries(colours)) accessoryLines.push(`        ${JSON.stringify(colour)}: ${JSON.stringify(shot)},`);
        accessoryLines.push(`    },`);
    }
    return manifestTemplate(garmentLines.join("\n"), accessoryLines.join("\n"));
}

function manifestTemplate(garments: string, accessories: string): string {
    return `/**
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
 * Keyed by Printful sync product id, then the colour as Printful names it; "${NO_COLOUR}" for a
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
export const NO_COLOUR = "${NO_COLOUR}";

/** The rail frame and its close-up and atlas sizes, in pixels */
export const GARMENT_FRAME = { width: ${FRAME.width}, height: ${FRAME.height} } as const;
export const GARMENT_FRAME_2X = { width: ${FRAME.width * 2}, height: ${FRAME.height * 2} } as const;
export const GARMENT_ATLAS = { width: ${ATLAS.width}, height: ${ATLAS.height} } as const;
export const ACCESSORY_MAX_SIDE = ${ACCESSORY_SIDE};
export const ACCESSORY_ATLAS_MAX_SIDE = ${ACCESSORY_ATLAS_SIDE};

export const GARMENT_SHOTS: Readonly<Record<number, Readonly<Record<string, GarmentShot>>>> = {
${garments}
};

export const ACCESSORY_SHOTS: Readonly<Record<number, Readonly<Record<string, AccessoryShot>>>> = {
${accessories}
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
`;
}

async function manifestStage(): Promise<void> {
    log("manifest: src/lib/room/garment-shots.ts");
    const data = readJson<{ garments: Record<number, Record<string, ShotOut>>; accessories: Record<number, Record<string, AccessoryOut>> }>(path.join(CACHE, "processed.json"));
    if (!data) throw new Error("nothing processed yet");
    const names = new Map<number, string>();
    for (const id of [...Object.keys(data.garments), ...Object.keys(data.accessories)].map(Number)) {
        const product = readJson<V1Product>(productFile(id));
        if (product) names.set(id, product.sync_product.name.replace(/\s{2,}/g, " ").trim());
    }
    fs.writeFileSync(MANIFEST, manifestSource(data, names));
}

// ── The contact sheet ──────────────────────────────────────────────────────────

async function sheetStage(): Promise<void> {
    const data = readJson<{ garments: Record<number, Record<string, ShotOut>>; accessories: Record<number, Record<string, AccessoryOut>> }>(path.join(CACHE, "processed.json"));
    if (!data) return;
    const cell = { width: 180, height: 200 };
    const tiles: Array<{ file: string; label: string }> = [];
    for (const [id, colours] of Object.entries(data.garments)) {
        const cutout = RACK_GARMENT_CONFIG[Number(id)]?.cutoutSrc;
        if (cutout) tiles.push({ file: path.join(PUBLIC_DIR, cutout), label: `${id} old cutout` });
        for (const [colour, shot] of Object.entries(colours)) {
            tiles.push({ file: path.join(PUBLIC_DIR, shot.front), label: `${id} ${colour}` });
            if (shot.back) tiles.push({ file: path.join(PUBLIC_DIR, shot.back), label: `${id} ${colour} back${shot.backBlank ? " (blank)" : ""}` });
        }
    }
    for (const [id, colours] of Object.entries(data.accessories)) {
        for (const [colour, shot] of Object.entries(colours)) tiles.push({ file: path.join(PUBLIC_DIR, shot.front), label: `${id} ${colour}` });
    }
    const cols = 10;
    const rows = Math.ceil(tiles.length / cols);
    const composites: sharp.OverlayOptions[] = [];
    for (let i = 0; i < tiles.length; i++) {
        const left = (i % cols) * cell.width;
        const top = Math.floor(i / cols) * (cell.height + 16);
        const image = await sharp(tiles[i].file).resize(cell.width, cell.height, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer();
        composites.push({ input: image, left, top });
        const label = tiles[i].label.replace(/&/g, "&amp;").replace(/</g, "&lt;").slice(0, 30);
        composites.push({
            input: Buffer.from(`<svg width="${cell.width}" height="16"><text x="2" y="12" font-family="Helvetica" font-size="11" fill="#fff">${label}</text></svg>`),
            left,
            top: top + cell.height,
        });
    }
    // A mid grey with a faint check shows halos on both light and dark garments
    await sharp({ create: { width: cols * cell.width, height: rows * (cell.height + 16), channels: 4, background: { r: 128, g: 112, b: 120, alpha: 1 } } })
        .composite(composites)
        .jpeg({ quality: 85 })
        .toFile(SHEET);
    log(`sheet: ${SHEET}`);
}

// ── Run ────────────────────────────────────────────────────────────────────────

// Only when run as a script (importing it does nothing)
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
    loadEnv();
    const run: Stage[] = stages.length > 0 ? stages : [...STAGES];
    let ids = cachedIds();
    for (const stage of run) {
        if (stage === "fetch") ids = await fetchStage();
        else if (stage === "render") await renderStage(ids);
        else if (stage === "process") await processStage(ids);
        else if (stage === "manifest") await manifestStage();
        else if (stage === "sheet") await sheetStage();
    }
}
