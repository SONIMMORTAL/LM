/**
 * Builds the room's poster walls from art/posters.yaml, the rights manifest.
 *
 *   node --experimental-strip-types scripts/room/posters.mts [--preview <dir>]
 *
 * 1. Reads the manifest and REFUSES to build if any piece lacks a rights entry (type + proof),
 *    names a file that isn't there, or is otherwise malformed. Files in
 *    local-assets/room/artwork/ go up only once a piece names them.
 * 2. Lays the collage out on the walls' zones (scripts/room/posters-layout.mts), keeping clear
 *    the furniture, the arcade cabinet's spot and the graffiti wall.
 * 3. Gives every piece its print look (scripts/room/posters-art.mts) and packs them into the
 *    room's poster image: 2048 × 2048 (the 1024 copy for phones and Low is the same layout).
 * 4. Writes public/room/posters/atlas-{2048,1024}.webp and full/<id>.webp (the click-to-view
 *    images the site doesn't already have), src/components/room/textures/poster-layout.ts (the
 *    live room's copy of the layout) and art/posters-layout.json (metres, with each piece's
 *    rights proof, for the Blender bake). That one stays out of public/: nothing on the site
 *    reads it, and the proofs are internal notes.
 *
 * --preview <dir> also draws each wall flat (an elevation with the zones and keep-outs) and
 * the atlas, for checking a change before looking at it in the room. --check only reads and
 * checks the manifest (POSTER_MANIFEST=<file> points it at another one) and writes nothing.
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import {
    bleed,
    blend,
    designVariants,
    dieCut,
    drawDesign,
    finishMargins,
    frameInset,
    hex,
    knownDesign,
    loadArt,
    over,
    paintProblems,
    paintReport,
    raster,
    rng,
    stencilFrom,
    toSharp,
    wear,
    type Design,
    type Finish,
    type Paint,
    type Raster,
} from "./posters-art.mts";
import { KEEP_OUTS, ZONES, keepOutHits, layoutZone, worldAlong, zoneWidth, type LayoutItem, type Placed, type Wall, type Zone } from "./posters-layout.mts";
import { ALBUM_CREDIT_ONLY, NOT_FEATURED } from "../../src/lib/crew.ts";

/** Full names and first names of everyone the walls leave out (the owner, 2026-12-08: no Kidaf or Shine stickers) */
const WALL_BANNED_NAMES: RegExp[] = [...NOT_FEATURED, ...ALBUM_CREDIT_ONLY].flatMap((name) => {
    const words = name.trim().split(/\s+/);
    const forms = new Set([words.join("\\s*"), words[0]]);
    return [...forms].map((form) => new RegExp(`\\b${form}\\b`, "i"));
});

const require = createRequire(import.meta.url);
const sharp = require("sharp");

const ROOT = process.cwd();
/** POSTER_MANIFEST points the build at another manifest (for checking one before it replaces this) */
const MANIFEST = process.env.POSTER_MANIFEST ? path.resolve(process.env.POSTER_MANIFEST) : path.join(ROOT, "art", "posters.yaml");
const ARTWORK_DIR = path.join(ROOT, "local-assets", "room", "artwork");
const PUBLIC_DIR = path.join(ROOT, "public");

/**
 * Whether a manifest path (relative to the repo root) names a file inside `dir`, judged on the
 * path as it is resolved, not its spelling: `local-assets/room/artwork/../../../x` and an
 * absolute path are outside. A `..` anywhere is refused outright, so the path the rules read is
 * the file the build opens
 */
function under(file: string, dir: string): boolean {
    if (path.isAbsolute(file) || file.split(/[\\/]/).includes("..")) return false;
    return path.resolve(ROOT, file).startsWith(dir + path.sep);
}
const OUT_DIR = path.join(ROOT, "public", "room", "posters");
const FULL_DIR = path.join(OUT_DIR, "full");
const LAYOUT_TS = path.join(ROOT, "src", "components", "room", "textures", "poster-layout.ts");
/** The Blender bake's copy, with the proofs: kept out of the web root */
const LAYOUT_JSON = path.join(ROOT, "art", "posters-layout.json");
/** Where an earlier build wrote it (served); removed so it isn't deployed */
const OLD_LAYOUT_JSON = path.join(OUT_DIR, "layout.json");
const STATIC_IMG = path.join(ROOT, "public", "room", "img");

/** The room's poster image (Shell's atlas size); the phone copy is half */
const ATLAS = 2048;
/** Gutter round every cell at 2048 (an even number, so the 1024 copy keeps half) */
const PAD = 6;
const FINISHES: readonly Finish[] = ["wheat-paste", "taped", "framed", "sticker", "stencil"];
const PAINTS: readonly Paint[] = ["keep"];
/**
 * own: ours (the label's and the crew's art); licensed; public-domain; supplied: the site owner
 * handed it over for the walls without the right being ours to claim (a poster or a collage from
 * their collection). A supplied piece comes from local-assets/room/artwork/ and its proof points
 * at that folder's RIGHTS.md, the record of who supplied it and when; it is wall art only
 */
const RIGHTS = ["own", "licensed", "public-domain", "supplied"] as const;
/** A fixed spot's scale against the piece's size_cm (a bigger or smaller copy of the same print) */
const SCALE_RANGE = [0.4, 2] as const;
const WALLS: readonly Wall[] = ["back", "left", "right", "counter"];
const IMAGE_FILE = /\.(jpe?g|png|webp|avif|tiff?)$/i;
/** The room's whitewashed brick, roughly as lit: kept paint's click-to-view image is shown on it */
const PAINTED_WALL = "#b4b0a6";

const args = process.argv.slice(2);
const previewDir = args.includes("--preview") ? path.resolve(args[args.indexOf("--preview") + 1] ?? "poster-preview") : null;
/** --check: read and check the manifest (rights, files, kept paint), build and write nothing */
const checkOnly = args.includes("--check");

// ── The manifest ─────────────────────────────────────────────────────────────────────

interface Spot {
    zone: string;
    u: number;
    v: number;
    tilt?: number;
    /** Against size_cm: this copy's size (1 by default) */
    scale?: number;
}

interface Piece {
    id: string;
    file?: string;
    design?: Design;
    title: string;
    credit: string;
    rights: { type: (typeof RIGHTS)[number]; proof: string };
    finish: Finish;
    /** Stencils only: "keep" sprays the file in its own colours and alpha instead of cutting it to one colour */
    paint?: Paint;
    size_cm: [number, number];
    wall: Wall[];
    place?: Record<string, number>;
    variants?: number;
    /** Fixed spots (the manifest may give one or a list) */
    at?: Spot[];
    /** "paint: keep" files: the box round the paint, as fractions of the image (the empty margin is left off) */
    paintBounds?: [number, number, number, number];
}

function loadYaml(): unknown {
    let parse: (text: string) => unknown;
    try {
        ({ parse } = require("yaml"));
    } catch {
        console.error("The poster build needs the `yaml` parser (installed with the project's tooling). Run npm install.");
        process.exit(1);
    }
    return parse(fs.readFileSync(MANIFEST, "utf8"));
}

function readManifest(): { pieces: Piece[]; excluded: Array<{ file: string; reason: string }> } {
    const doc = loadYaml() as { version?: number; pieces?: unknown[]; excluded?: Array<{ file: string; reason: string }> };
    const problems: string[] = [];
    if (doc?.version !== 1) problems.push("art/posters.yaml: `version: 1` is missing");
    const seen = new Set<string>();
    const pieces: Piece[] = [];
    for (const [index, raw] of (doc?.pieces ?? []).entries()) {
        const entry = raw as Record<string, unknown>;
        const where = `piece ${index + 1}${typeof entry?.id === "string" ? ` (${entry.id})` : ""}`;
        const fail = (message: string) => problems.push(`${where}: ${message}`);
        if (typeof entry?.id !== "string" || !/^[a-z0-9][a-z0-9-]*$/.test(entry.id)) {
            fail("needs an `id` (lowercase letters, digits, dashes)");
            continue;
        }
        if (seen.has(entry.id)) fail("duplicate id");
        seen.add(entry.id);
        // The rule this whole file exists for
        const rights = entry.rights as { type?: string; proof?: string } | undefined;
        if (!rights || typeof rights !== "object") fail("REFUSED: no `rights` entry. Only art we own, have licensed, that is public domain, or that the site owner supplied goes up, with proof");
        else {
            if (!RIGHTS.includes(rights.type as (typeof RIGHTS)[number])) fail(`REFUSED: rights.type must be one of ${RIGHTS.join(", ")}`);
            if (typeof rights.proof !== "string" || rights.proof.trim().length < 10) fail("REFUSED: rights.proof must say where the right comes from");
            if (rights.type === "supplied") {
                if (typeof entry.file !== "string" || !under(entry.file, ARTWORK_DIR)) fail("REFUSED: supplied art comes from local-assets/room/artwork/, where the owner's files are recorded");
                if (typeof rights.proof === "string" && !rights.proof.includes("local-assets/room/artwork/RIGHTS.md")) fail("REFUSED: a supplied piece's proof must point at local-assets/room/artwork/RIGHTS.md (who supplied it and when)");
            }
        }
        // The crew rules (lib/crew): nobody the site doesn't feature, and nobody who is named only in
        // album credits, goes on the walls: no sticker, tag, flyer or credit names them
        const wording = JSON.stringify([entry.design, entry.title, entry.credit]);
        for (const name of WALL_BANNED_NAMES) {
            if (name.test(wording)) fail(`REFUSED: names someone the site doesn't put on the walls (${name.source}; see NOT_FEATURED and ALBUM_CREDIT_ONLY in src/lib/crew.ts)`);
        }
        if (typeof entry.title !== "string" || !entry.title.trim()) fail("needs a `title`");
        if (typeof entry.credit !== "string" || !entry.credit.trim()) fail("needs a `credit`");
        if (!FINISHES.includes(entry.finish as Finish)) fail(`finish must be one of ${FINISHES.join(", ")}`);
        const size = entry.size_cm as number[];
        if (!Array.isArray(size) || size.length !== 2 || !size.every((n) => typeof n === "number" && n > 0 && n <= 400)) fail("size_cm must be [width, height] in centimetres");
        const walls = (Array.isArray(entry.wall) ? entry.wall : [entry.wall]) as Wall[];
        if (!walls.length || !walls.every((wall) => WALLS.includes(wall))) fail(`wall must be ${WALLS.join(", ")} (or a list)`);
        if (Boolean(entry.file) === Boolean(entry.design)) fail("needs exactly one of `file` or `design`");
        if (typeof entry.file === "string") {
            if (!under(entry.file, PUBLIC_DIR) && !under(entry.file, ARTWORK_DIR)) fail("files come from public/ or local-assets/room/artwork/ (a plain path inside one of them, no `..`)");
            else if (!fs.existsSync(path.join(ROOT, entry.file))) fail(`file not found: ${entry.file}`);
        }
        if (entry.design) {
            const design = entry.design as Design;
            if (!knownDesign(design.kind)) fail(`unknown design kind "${design.kind}"`);
            if (typeof design.art === "string") {
                if (!under(design.art, PUBLIC_DIR) && !under(design.art, ARTWORK_DIR)) fail("design art comes from public/ or local-assets/room/artwork/ (a plain path inside one of them, no `..`)");
                else if (!fs.existsSync(path.join(ROOT, design.art))) fail(`design art not found: ${design.art}`);
            }
        }
        if (entry.paint !== undefined) {
            if (!PAINTS.includes(entry.paint as Paint)) fail(`paint must be ${PAINTS.join(" or ")} (or left out)`);
            if (entry.finish !== "stencil") fail("paint is for stencils (sprayed straight on the wall)");
            if (typeof entry.file !== "string") fail("paint: keep needs a `file` (drawn designs already keep their colours)");
        }
        const place = entry.place as Record<string, number> | undefined;
        for (const [zone, copies] of Object.entries(place ?? {})) {
            const known = ZONES.find((z) => z.id === zone);
            if (!known) fail(`unknown zone "${zone}"`);
            else if (!walls.includes(known.wall)) fail(`zone "${zone}" is on the ${known.wall} wall, not in this piece's wall list`);
            if (!Number.isInteger(copies) || copies < 1 || copies > 12) fail(`place.${zone} must be a whole number of copies`);
        }
        // `at`: one fixed spot or a list of them; it can go with `place` (a hero spot plus a run)
        const spots = (entry.at === undefined ? [] : Array.isArray(entry.at) ? entry.at : [entry.at]) as Spot[];
        if (entry.at !== undefined && !spots.length) fail("at needs at least one { zone, u, v }");
        for (const spot of spots) {
            const known = ZONES.find((z) => z.id === spot?.zone);
            if (!known || typeof spot.u !== "number" || typeof spot.v !== "number") {
                fail("at needs { zone, u, v } (zone from scripts/room/posters-layout.mts)");
                continue;
            }
            if (!walls.includes(known.wall)) fail(`at: zone "${spot.zone}" is on the ${known.wall} wall, not in this piece's wall list`);
            if (spot.tilt !== undefined && (typeof spot.tilt !== "number" || Math.abs(spot.tilt) > 30)) fail("at.tilt is degrees, within ±30");
            if (spot.scale !== undefined && (typeof spot.scale !== "number" || spot.scale < SCALE_RANGE[0] || spot.scale > SCALE_RANGE[1])) fail(`at.scale must be ${SCALE_RANGE[0]}…${SCALE_RANGE[1]} (against size_cm)`);
        }
        pieces.push({ ...(entry as unknown as Piece), wall: walls, at: spots.length ? spots : undefined });
    }
    for (const excluded of doc?.excluded ?? []) {
        const user = pieces.find((piece) => piece.file === excluded.file || (piece.design?.art as string | undefined) === excluded.file);
        if (user) problems.push(`${user.id}: uses ${excluded.file}, which the manifest excludes (${excluded.reason})`);
    }
    if (problems.length) {
        console.error(`${path.relative(ROOT, MANIFEST)} has ${problems.length} problem(s); nothing was built:\n  ${problems.join("\n  ")}`);
        process.exit(1);
    }
    return { pieces, excluded: doc?.excluded ?? [] };
}

/**
 * "paint: keep" files go on the wall as they are, so the build checks they are paint and not a
 * picture: cut out on transparency (no opaque edge, which would spray a box or a sheet of paper
 * onto the brick), with size_cm matching the paint itself (the empty margin round it is left off)
 */
async function checkPaint(pieces: Piece[]): Promise<void> {
    const problems: string[] = [];
    for (const piece of pieces.filter((entry) => entry.paint === "keep")) {
        const report = await paintReport(path.join(ROOT, piece.file as string));
        for (const problem of paintProblems(report, piece.file as string, piece.size_cm)) problems.push(`${piece.id} (paint: keep): ${problem}`);
        piece.paintBounds = report.bounds;
    }
    if (problems.length) {
        console.error(`${path.relative(ROOT, MANIFEST)} has ${problems.length} problem(s); nothing was built:\n  ${problems.join("\n  ")}`);
        process.exit(1);
    }
}

/** The owner's drop folder: anything there without a manifest entry stays off the walls */
function checkArtworkFolder(pieces: Piece[]): void {
    if (!fs.existsSync(ARTWORK_DIR)) {
        console.log("local-assets/room/artwork/: not there yet (nothing to add)");
        return;
    }
    const listed = new Set(pieces.map((piece) => piece.file).filter(Boolean));
    const files = fs.readdirSync(ARTWORK_DIR).filter((name) => IMAGE_FILE.test(name));
    const skipped = files.filter((name) => !listed.has(`local-assets/room/artwork/${name}`));
    console.log(`local-assets/room/artwork/: ${files.length} image(s), ${files.length - skipped.length} with a rights entry`);
    for (const name of skipped) console.log(`  skipped ${name}: no piece in art/posters.yaml names it (add one with its rights to put it up)`);
}

// ── Items and cells ──────────────────────────────────────────────────────────────────

interface CellSpec {
    key: string;
    piece: Piece;
    variant: number;
    /** Paper size, metres */
    w: number;
    h: number;
    margins: { side: number; top: number; bottom: number };
    weight: number;
    age: number;
    scrap?: { crop: [number, number, number, number] };
}

function itemClass(piece: Piece): LayoutItem["cls"] {
    const [w, h] = piece.size_cm.map((n) => n / 100);
    if (piece.finish === "stencil") return "spray";
    if (piece.finish === "wheat-paste") return "big";
    if (piece.finish === "sticker" && Math.max(w, h) <= 0.16) return "small";
    return "mid";
}

/** Pieces too dark to read as torn paper when a scrap of them is left on the wall */
const darkPieces = new Set<string>();

async function findDarkPieces(pieces: Piece[]): Promise<void> {
    for (const piece of pieces) {
        if (!piece.file) continue;
        const stats = await sharp(path.join(ROOT, piece.file)).flatten({ background: "#ffffff" }).resize(64, 64, { fit: "inside" }).stats();
        const mean = (stats.channels[0].mean * 0.299 + stats.channels[1].mean * 0.587 + stats.channels[2].mean * 0.114) / 255;
        if (mean < 0.33) darkPieces.add(piece.id);
    }
}

function buildItems(pieces: Piece[]): { byZone: Map<string, LayoutItem[]>; cells: Map<string, CellSpec>; scrapsByWall: Map<Wall, LayoutItem[]> } {
    const byZone = new Map<string, LayoutItem[]>(ZONES.map((zone) => [zone.id, []]));
    const cells = new Map<string, CellSpec>();
    const zoneOf = (id: string) => ZONES.find((zone) => zone.id === id) as Zone;
    const cellFor = (piece: Piece, variant: number, zone: Zone): CellSpec => {
        const key = `${piece.id}#${variant}`;
        // Drawn at the biggest copy's size; smaller copies show the same cell scaled down
        const biggest = Math.max(piece.place || !piece.at ? 1 : 0, ...(piece.at ?? []).map((spot) => spot.scale ?? 1));
        const [w, h] = piece.size_cm.map((n) => (n / 100) * biggest);
        const existing = cells.get(key);
        if (existing) {
            existing.weight = Math.max(existing.weight, zone.weight);
            existing.age = Math.max(existing.age, zone.age);
            return existing;
        }
        const spec: CellSpec = { key, piece, variant, w, h, margins: finishMargins(piece.finish, w, h, piece.paint), weight: zone.weight, age: zone.age };
        cells.set(key, spec);
        return spec;
    };
    for (const piece of pieces) {
        const looks = Math.max(1, piece.design ? designVariants(piece.design) : 1, piece.variants ?? 1);
        let copy = 0;
        const add = (zone: Zone, fixed?: LayoutItem["fixed"], scale = 1) => {
            const spec = cellFor(piece, copy % looks, zone);
            copy++;
            // This copy's size against the cell's (the cell is the biggest copy)
            const [w, h] = piece.size_cm.map((n) => (n / 100) * scale);
            const k = w / spec.w;
            const margins = { side: spec.margins.side * k, top: spec.margins.top * k, bottom: spec.margins.bottom * k };
            (byZone.get(zone.id) as LayoutItem[]).push({ cell: spec.key, piece: piece.id, w, h, margins, cls: itemClass(piece), fixed });
        };
        for (const spot of piece.at ?? []) add(zoneOf(spot.zone), { u: spot.u, v: spot.v, tilt: spot.tilt ?? 0 }, spot.scale ?? 1);
        if (piece.place) for (const [zone, copies] of Object.entries(piece.place)) for (let i = 0; i < copies; i++) add(zoneOf(zone));
        else if (!piece.at) {
            // No zone given: the zone on its wall with the most room left
            const options = ZONES.filter((zone) => piece.wall.includes(zone.wall));
            const used = (zone: Zone) => (byZone.get(zone.id) as LayoutItem[]).reduce((sum, item) => sum + item.w * item.h, 0);
            const best = options.sort((a, b) => zoneWidth(b) * (b.v[1] - b.v[0]) - used(b) - (zoneWidth(a) * (a.v[1] - a.v[0]) - used(a)))[0];
            add(best);
        }
    }
    // Torn scraps of older paste-ups: a few per wall, cut from that wall's posters
    const scrapsByWall = new Map<Wall, LayoutItem[]>();
    for (const wall of WALLS) {
        const random = rng(`scraps:${wall}`);
        const sources = pieces.filter((piece) => piece.wall.includes(wall) && piece.finish === "wheat-paste" && !piece.at && !darkPieces.has(piece.id));
        const list: LayoutItem[] = [];
        const count = wall === "counter" ? 0 : Math.min(5, sources.length);
        for (let k = 0; k < count; k++) {
            const piece = sources[Math.floor(random() * sources.length)];
            const w = 0.16 + random() * 0.24;
            const h = 0.14 + random() * 0.22;
            const [pw, ph] = piece.size_cm.map((n) => n / 100);
            const cw = Math.min(1, w / pw);
            const ch = Math.min(1, h / ph);
            const key = `scrap:${wall}:${k}`;
            const zoneWeight = Math.max(...ZONES.filter((zone) => zone.wall === wall).map((zone) => zone.weight));
            const spec: CellSpec = {
                key,
                piece,
                variant: 0,
                w: Math.min(w, pw),
                h: Math.min(h, ph),
                margins: { side: 0.006, top: 0.006, bottom: 0.006 },
                weight: zoneWeight * 0.7,
                age: 0.5,
                scrap: { crop: [random() * (1 - cw), random() * (1 - ch), cw, ch] },
            };
            cells.set(key, spec);
            list.push({ cell: key, piece: piece.id, w: spec.w, h: spec.h, margins: spec.margins, cls: "scrap" });
        }
        scrapsByWall.set(wall, list);
    }
    return { byZone, cells, scrapsByWall };
}

// ── Packing ──────────────────────────────────────────────────────────────────────────

interface Box {
    x: number;
    y: number;
    w: number;
    h: number;
}

/** MaxRects, best short side fit; null if it doesn't all fit */
function pack(sizes: Array<{ w: number; h: number }>, width: number, height: number): Box[] | null {
    let free: Box[] = [{ x: 0, y: 0, w: width, h: height }];
    const out: Box[] = new Array(sizes.length);
    const order = sizes.map((_, i) => i).sort((a, b) => Math.max(sizes[b].w, sizes[b].h) - Math.max(sizes[a].w, sizes[a].h) || sizes[b].w * sizes[b].h - sizes[a].w * sizes[a].h);
    for (const index of order) {
        const { w, h } = sizes[index];
        let best: Box | null = null;
        let bestShort = Infinity;
        let bestLong = Infinity;
        for (const f of free) {
            if (w > f.w || h > f.h) continue;
            const short = Math.min(f.w - w, f.h - h);
            const long = Math.max(f.w - w, f.h - h);
            if (short < bestShort || (short === bestShort && long < bestLong)) {
                best = { x: f.x, y: f.y, w, h };
                bestShort = short;
                bestLong = long;
            }
        }
        if (!best) return null;
        out[index] = best;
        const next: Box[] = [];
        for (const f of free) {
            if (best.x >= f.x + f.w || best.x + best.w <= f.x || best.y >= f.y + f.h || best.y + best.h <= f.y) {
                next.push(f);
                continue;
            }
            if (best.x > f.x) next.push({ x: f.x, y: f.y, w: best.x - f.x, h: f.h });
            if (best.x + best.w < f.x + f.w) next.push({ x: best.x + best.w, y: f.y, w: f.x + f.w - best.x - best.w, h: f.h });
            if (best.y > f.y) next.push({ x: f.x, y: f.y, w: f.w, h: best.y - f.y });
            if (best.y + best.h < f.y + f.h) next.push({ x: f.x, y: best.y + best.h, w: f.w, h: f.y + f.h - best.y - best.h });
        }
        free = next.filter((a, i) => !next.some((b, j) => j !== i && a.x >= b.x && a.y >= b.y && a.x + a.w <= b.x + b.w && a.y + a.h <= b.y + b.h && (j < i || a.x !== b.x || a.y !== b.y || a.w !== b.w || a.h !== b.h)));
    }
    return out;
}

/** Pixels per metre for a cell at global density `scale` */
function density(spec: CellSpec, scale: number): number {
    const kind = spec.scrap ? 0.75 : spec.piece.finish === "stencil" ? 0.7 : 1;
    return scale * (0.55 + 0.45 * spec.weight) * kind;
}

function cellPixels(spec: CellSpec, scale: number): { w: number; h: number; content: { w: number; h: number }; margins: { side: number; top: number; bottom: number } } {
    const d = density(spec, scale);
    const content = { w: Math.max(8, Math.round(spec.w * d)), h: Math.max(8, Math.round(spec.h * d)) };
    const margins = { side: Math.max(2, Math.round(spec.margins.side * d)), top: Math.max(2, Math.round(spec.margins.top * d)), bottom: Math.max(2, Math.round(spec.margins.bottom * d)) };
    return { w: content.w + margins.side * 2, h: content.h + margins.top + margins.bottom, content, margins };
}

// ── Drawing a cell ───────────────────────────────────────────────────────────────────

const paperFor = (spec: CellSpec) => {
    const random = rng(`paper:${spec.key}`);
    const warm = random() * 0.04;
    return [0.95 - warm * 0.5, 0.92 - warm, 0.86 - warm * 1.6] as const;
};

async function drawContent(piece: Piece, variant: number, w: number, h: number): Promise<Raster> {
    if (piece.design) return drawDesign(piece.design, w, h, { root: ROOT, seed: piece.id, variant });
    const file = path.join(ROOT, piece.file as string);
    const meta = await sharp(file).metadata();
    if (piece.finish === "sticker") {
        if (meta.hasAlpha) {
            const border = Math.max(1.5, Math.min(w, h) * 0.035);
            const inset = Math.round(border * 1.6);
            const art = await loadArt(file, Math.max(4, w - inset * 2), Math.max(4, h - inset * 2), { fit: "contain" });
            const padded = raster(w, h);
            over(padded, art, inset, inset);
            return dieCut(padded, border);
        }
        // An opaque picture as a sticker: rounded corners
        const art = await loadArt(file, w, h, { fit: "cover" });
        const r = Math.min(w, h) * 0.12;
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                const dx = Math.max(0, r - x, x - (w - 1 - r));
                const dy = Math.max(0, r - y, y - (h - 1 - r));
                const out = Math.hypot(dx, dy) - r;
                if (out > -1) art.d[(y * w + x) * 4 + 3] *= Math.max(0, Math.min(1, -out));
            }
        }
        return art;
    }
    if (piece.finish === "stencil" && piece.paint === "keep") {
        // Sprayed as it is: its own colours and alpha, without the empty margin round the paint
        return loadArt(file, w, h, { fit: "contain", crop: piece.paintBounds });
    }
    if (piece.finish === "framed") {
        // The print sits inside the frame and the mat (wear draws them round it), whole
        const { frame, mat } = frameInset(w, h);
        const inset = Math.ceil(frame + mat);
        const art = await loadArt(file, Math.max(4, w - inset * 2), Math.max(4, h - inset * 2), { fit: "contain", blur: 0.45 });
        const mount = raster(w, h, [0.94, 0.93, 0.9, 1]);
        over(mount, art, inset + Math.floor((w - inset * 2 - art.w) / 2), inset + Math.floor((h - inset * 2 - art.h) / 2));
        return mount;
    }
    if (piece.finish === "stencil") {
        const art = await loadArt(file, w, h, { fit: "contain" });
        // Light art on dark (a white logo) is cut from its light parts; anything else from its dark parts
        let light = 0;
        let count = 0;
        for (let i = 0; i < art.w * art.h; i++) {
            if (art.d[i * 4 + 3] < 0.5) continue;
            light += (art.d[i * 4] + art.d[i * 4 + 1] + art.d[i * 4 + 2]) / 3;
            count++;
        }
        const invert = !meta.hasAlpha && count > 0 && light / count < 0.5;
        return stencilFrom(art, invert ? hex("#f4f1ea") : hex("#151515"), { invert, threshold: invert ? 0.5 : 0.45 });
    }
    return loadArt(file, w, h, { fit: "cover", blur: 0.45 });
}

async function drawCell(spec: CellSpec, px: ReturnType<typeof cellPixels>): Promise<Raster> {
    const { piece } = spec;
    let content: Raster;
    if (spec.scrap) {
        // Draw the whole source piece at this density, then keep the torn-out bit
        const [cx, cy, cw, ch] = spec.scrap.crop;
        const fullW = Math.max(8, Math.round(px.content.w / cw));
        const fullH = Math.max(8, Math.round(px.content.h / ch));
        const whole = await drawContent(piece, 0, fullW, fullH);
        content = raster(px.content.w, px.content.h);
        const ox = Math.round(cx * fullW);
        const oy = Math.round(cy * fullH);
        for (let y = 0; y < content.h; y++) {
            for (let x = 0; x < content.w; x++) {
                const sx = Math.min(whole.w - 1, x + ox);
                const sy = Math.min(whole.h - 1, y + oy);
                content.d.set(whole.d.subarray((sy * whole.w + sx) * 4, (sy * whole.w + sx) * 4 + 4), (y * content.w + x) * 4);
            }
        }
    } else content = await drawContent(piece, spec.variant, px.content.w, px.content.h);
    const shaped = piece.finish === "sticker";
    return wear(content, { w: px.w, h: px.h }, px.margins, {
        finish: spec.scrap ? "wheat-paste" : piece.finish,
        seed: spec.key,
        density: density(spec, 1),
        age: spec.age,
        scrap: Boolean(spec.scrap),
        shaped,
        // A design brings its own stock; printed art goes on off-white paper
        paper: piece.design ? ([1, 1, 1] as const) : paperFor(spec),
        paint: piece.paint,
    });
}

// ── Output ───────────────────────────────────────────────────────────────────────────

/** 2 × 2 box filter that keeps the colour bled under transparent pixels */
function halve(r: Raster): Raster {
    const out = raster(r.w / 2, r.h / 2);
    for (let y = 0; y < out.h; y++) {
        for (let x = 0; x < out.w; x++) {
            let a = 0;
            let wr = 0;
            let wg = 0;
            let wb = 0;
            let weight = 0;
            for (const [dx, dy] of [
                [0, 0],
                [1, 0],
                [0, 1],
                [1, 1],
            ]) {
                const i = ((y * 2 + dy) * r.w + (x * 2 + dx)) * 4;
                const k = r.d[i + 3] + 1e-4;
                wr += r.d[i] * k;
                wg += r.d[i + 1] * k;
                wb += r.d[i + 2] * k;
                weight += k;
                a += r.d[i + 3];
            }
            out.d.set([wr / weight, wg / weight, wb / weight, a / 4], (y * out.w + x) * 4);
        }
    }
    return out;
}

const slugOf = (src: string) =>
    src
        .replace(/^(public|local-assets\/room\/artwork)\//, "")
        .replace(/\.[a-z]+$/i, "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "");

/**
 * The click-to-view image, written only when the site has nothing to point at: the site's own
 * 1024 copy (public/room/img), or the original when it's a JPEG no bigger than 1600 px; else a
 * webp here (PNGs with alpha, the drawn designs)
 */
async function fullImage(piece: Piece, written: Map<string, string>): Promise<string> {
    if (piece.file && piece.file.startsWith("public/")) {
        const copy = path.join(STATIC_IMG, `${slugOf(piece.file)}-1024.webp`);
        if (fs.existsSync(copy)) return `/room/img/${path.basename(copy)}`;
        const meta = await sharp(path.join(ROOT, piece.file)).metadata();
        if (meta.format === "jpeg" && Math.max(meta.width ?? 0, meta.height ?? 0) <= 1600) return encodeURI(`/${piece.file.replace(/^public\//, "")}`);
    }
    const name = piece.file ? `${slugOf(piece.file)}.webp` : `${piece.id}.webp`;
    const known = written.get(name);
    if (known) return known;
    const out = path.join(FULL_DIR, name);
    if (piece.file && piece.paint === "keep" && piece.paintBounds) {
        // Kept paint is shown as it is on the wall: on the room's painted brick, cropped round the paint
        const file = path.join(ROOT, piece.file);
        const meta = await sharp(file).metadata();
        const [bx, by, bw, bh] = piece.paintBounds;
        const pad = 0.06 * Math.max(bw * (meta.width ?? 1), bh * (meta.height ?? 1));
        const left = Math.max(0, Math.round(bx * (meta.width ?? 1) - pad));
        const top = Math.max(0, Math.round(by * (meta.height ?? 1) - pad));
        const width = Math.min((meta.width ?? 1) - left, Math.round(bw * (meta.width ?? 1) + pad * 2));
        const height = Math.min((meta.height ?? 1) - top, Math.round(bh * (meta.height ?? 1) + pad * 2));
        await sharp(file).extract({ left, top, width, height }).flatten({ background: PAINTED_WALL }).resize(1100, 1100, { fit: "inside", withoutEnlargement: true }).webp({ quality: 80 }).toFile(out);
    } else if (piece.file) {
        await sharp(path.join(ROOT, piece.file)).rotate().resize(1100, 1100, { fit: "inside", withoutEnlargement: true }).webp({ quality: 80, alphaQuality: 80 }).toFile(out);
    } else {
        const [w, h] = piece.size_cm;
        const scale = 760 / Math.max(w, h);
        const art = await drawDesign(piece.design as Design, Math.round(w * scale), Math.round(h * scale), { root: ROOT, seed: piece.id, variant: 0 });
        await toSharp(art).webp({ quality: 78, alphaQuality: 80 }).toFile(out);
    }
    // Versioned like the atlas: /room is cached for an hour, so a redrawn image needs a new URL
    const url = `/room/posters/full/${name}?v=${crypto.createHash("sha1").update(fs.readFileSync(out)).digest("hex").slice(0, 8)}`;
    written.set(name, url);
    return url;
}

const round = (n: number, places = 3) => Number(n.toFixed(places));

/** Draws one wall flat with its zones, keep-outs and pieces, for --preview */
async function previewWall(wall: Wall, placements: Array<Placed & { cellIndex: number }>, cells: Raster[], file: string): Promise<void> {
    const PPM = 260;
    const span = wall === "counter" ? [-4.5, -2.4] : wall === "back" ? [-4.5, 4.5] : [-3.5, 3.5];
    const height = wall === "counter" ? 1.1 : 3.2;
    const W = Math.round((span[1] - span[0]) * PPM);
    const H = Math.round(height * PPM);
    const img = raster(W, H, [0.83, 0.81, 0.76, 1]);
    // Viewer's left on the left wall is +z
    const toX = (along: number) => (wall === "left" ? (span[1] - along) * PPM : (along - span[0]) * PPM);
    const toY = (v: number) => H - v * PPM;
    for (let y = toY(1.2); y < toY(1.02); y++) for (let x = 0; x < W; x++) blend(img, x, Math.round(y), 0.36, 0.38, 0.3, 1);
    for (let y = toY(1.02); y < H; y++) for (let x = 0; x < W; x++) blend(img, x, Math.round(y), 0.31, 0.32, 0.29, 1);
    const box = (a0: number, a1: number, v0: number, v1: number, rgb: [number, number, number], fill: number) => {
        const x0 = Math.min(toX(a0), toX(a1));
        const x1 = Math.max(toX(a0), toX(a1));
        for (let y = Math.round(toY(v1)); y < toY(v0); y++) {
            for (let x = Math.round(x0); x < x1; x++) {
                const edge = x - x0 < 2 || x1 - x < 2 || y - toY(v1) < 2 || toY(v0) - y < 2;
                if (edge) blend(img, x, y, rgb[0], rgb[1], rgb[2], 0.9);
                else if (fill && (x + y) % 9 === 0) blend(img, x, y, rgb[0], rgb[1], rgb[2], fill);
            }
        }
    };
    for (const keep of KEEP_OUTS.filter((k) => k.wall === wall)) box(keep.along[0], keep.along[1], keep.v[0], keep.v[1], keep.kind === "reserved" ? [0.1, 0.4, 0.9] : [0.85, 0.15, 0.1], 0.5);
    for (const p of placements) {
        const cell = cells[p.cellIndex];
        const spec = p.item;
        const qw = spec.w + spec.margins.side * 2;
        const qh = spec.h + spec.margins.top + spec.margins.bottom;
        const t = (p.tilt * Math.PI) / 180;
        const oy = (spec.margins.top - spec.margins.bottom) / 2;
        const cu = p.u - Math.sin(t) * oy;
        const cv = p.v + Math.cos(t) * oy;
        const cx = toX(worldAlong(p.zone, cu));
        const cy = toY(cv);
        const reach = (Math.hypot(qw, qh) / 2) * PPM + 2;
        const cos = Math.cos(t);
        const sin = Math.sin(t);
        for (let y = Math.floor(cy - reach); y < cy + reach; y++) {
            for (let x = Math.floor(cx - reach); x < cx + reach; x++) {
                if (x < 0 || y < 0 || x >= W || y >= H) continue;
                // Into the piece's frame (x right, y up as seen), then the cell's pixels
                const dx = (x - cx) / PPM;
                const dy = (cy - y) / PPM;
                const lx = dx * cos + dy * sin;
                const ly = -dx * sin + dy * cos;
                const sx = Math.floor((lx / qw + 0.5) * cell.w);
                const sy = Math.floor((0.5 - ly / qh) * cell.h);
                if (sx < 0 || sy < 0 || sx >= cell.w || sy >= cell.h) continue;
                const i = (sy * cell.w + sx) * 4;
                blend(img, x, y, cell.d[i], cell.d[i + 1], cell.d[i + 2], cell.d[i + 3]);
            }
        }
    }
    for (const zone of ZONES.filter((z) => z.wall === wall)) box(zone.along[0], zone.along[1], zone.v[0], zone.v[1], [0.1, 0.7, 0.3], 0);
    await toSharp(img).jpeg({ quality: 85 }).toFile(file);
}

// ── Main ─────────────────────────────────────────────────────────────────────────────

const started = Date.now();
const { pieces, excluded } = readManifest();
await checkPaint(pieces);
checkArtworkFolder(pieces);
for (const item of excluded) console.log(`excluded ${item.file}: ${item.reason}`);
if (checkOnly) {
    console.log(`${path.relative(ROOT, MANIFEST)}: ${pieces.length} pieces, all with rights; nothing built (--check)`);
    process.exit(0);
}

await findDarkPieces(pieces);
const { byZone, cells, scrapsByWall } = buildItems(pieces);
// The gap posters: every pasted poster cell already in the atlas (not the murals), reused
const fillers: LayoutItem[] = [...cells.values()]
    .filter((spec) => !spec.scrap && spec.piece.finish === "wheat-paste" && !spec.piece.at)
    .map((spec) => ({ cell: spec.key, piece: spec.piece.id, w: spec.w, h: spec.h, margins: spec.margins, cls: "fill" as const }));

// Lay out every zone; a piece over furniture or reserved wall stops the build
const placements: Placed[] = [];
const warnings: string[] = [];
for (const zone of ZONES) {
    const zoned = layoutZone(zone, byZone.get(zone.id) as LayoutItem[], scrapsByWall.get(zone.wall) ?? [], fillers, rng(`layout:${zone.id}`), (message) => warnings.push(message));
    placements.push(...zoned);
}
const clashes = placements.flatMap((p) => keepOutHits(p).map((keep) => `${p.item.piece} in ${p.zone.id} crosses ${keep.id}`));
if (clashes.length) {
    console.error(`The layout crosses kept-clear wall:\n  ${clashes.join("\n  ")}`);
    process.exit(1);
}
for (const warning of warnings) console.warn(`warning: ${warning}`);

// Only the cells something uses
const usedKeys = [...new Set(placements.map((p) => p.item.cell))];
const specs = usedKeys.map((key) => cells.get(key) as CellSpec);

// The highest density that still packs into the atlas
let lo = 100;
let hi = 1600;
let boxes: Box[] | null = null;
for (let i = 0; i < 16; i++) {
    const mid = (lo + hi) / 2;
    const tried = pack(
        specs.map((spec) => {
            const px = cellPixels(spec, mid);
            return { w: px.w + PAD * 2, h: px.h + PAD * 2 };
        }),
        ATLAS,
        ATLAS
    );
    if (tried) {
        lo = mid;
        boxes = tried;
    } else hi = mid;
}
const scale = lo;
boxes = pack(
    specs.map((spec) => {
        const px = cellPixels(spec, scale);
        return { w: px.w + PAD * 2, h: px.h + PAD * 2 };
    }),
    ATLAS,
    ATLAS
);
if (!boxes) throw new Error("Could not pack the atlas");
console.log(`${pieces.length} pieces, ${placements.length} placements, ${specs.length} atlas cells; ${Math.round(scale)} px/m on the closest walls`);

// Draw and place every cell
const atlas = raster(ATLAS, ATLAS);
const drawn: Raster[] = [];
const cellRects: Array<[number, number, number, number]> = [];
for (const [index, spec] of specs.entries()) {
    const px = cellPixels(spec, scale);
    const cell = await drawCell(spec, px);
    drawn.push(cell);
    const slot = boxes[index];
    // The gutter gets the cell's edge colours, so filtering and mipmaps don't pull in black
    const padded = raster(cell.w + PAD * 2, cell.h + PAD * 2);
    for (let y = 0; y < cell.h; y++) padded.d.set(cell.d.subarray(y * cell.w * 4, (y + 1) * cell.w * 4), ((y + PAD) * padded.w + PAD) * 4);
    bleed(padded, PAD + 2);
    for (let y = 0; y < padded.h; y++) atlas.d.set(padded.d.subarray(y * padded.w * 4, (y + 1) * padded.w * 4), ((slot.y + y) * ATLAS + slot.x) * 4);
    cellRects.push([slot.x + PAD, slot.y + PAD, cell.w, cell.h]);
}
// Whatever's left of the atlas: bleed what's near cells a little further, the rest stays clear
fs.mkdirSync(FULL_DIR, { recursive: true });
// alphaQuality 60: the soft shadows and glue halos survive it, and it saves about 130 KB on the 2048
const encode = (r: Raster, quality: number) => toSharp(r).webp({ quality, alphaQuality: 60, effort: 6, smartSubsample: true });
const qualities = (process.env.POSTER_QUALITY ?? "74,76").split(",").map(Number);
await encode(atlas, qualities[0]).toFile(path.join(OUT_DIR, "atlas-2048.webp"));
await encode(halve(atlas), qualities[1]).toFile(path.join(OUT_DIR, "atlas-1024.webp"));
if (process.env.POSTER_PNG) await toSharp(atlas).png().toFile(process.env.POSTER_PNG);
// The URLs carry a hash of what was written, so a rebuilt atlas is never served stale
const version = crypto.createHash("sha1").update(fs.readFileSync(path.join(OUT_DIR, "atlas-2048.webp"))).update(fs.readFileSync(path.join(OUT_DIR, "atlas-1024.webp"))).digest("hex").slice(0, 8);

// The art list the room and the click-to-view box read
const written = new Map<string, string>();
// In manifest order, so the click-to-view box steps through the walls' art as the manifest lists it
const usedPieces = [...new Set(placements.map((p) => (cells.get(p.item.cell) as CellSpec).piece.id))].sort(
    (a, b) => pieces.findIndex((piece) => piece.id === a) - pieces.findIndex((piece) => piece.id === b)
);
const art = [];
for (const id of usedPieces) {
    const piece = pieces.find((entry) => entry.id === id) as Piece;
    art.push({ id, title: piece.title, credit: piece.credit, rights: piece.rights.type, proof: piece.rights.proof, finish: piece.finish, sizeCm: piece.size_cm, full: await fullImage(piece, written) });
}
// Tidy click-to-view images nothing points at any more
for (const name of fs.readdirSync(FULL_DIR)) if (![...written.keys()].includes(name)) fs.rmSync(path.join(FULL_DIR, name));

const rows = placements.map((p) => {
    const spec = cells.get(p.item.cell) as CellSpec;
    // The placed copy's own size: a scaled copy shows its cell bigger or smaller
    const item = p.item;
    const qw = item.w + item.margins.side * 2;
    const qh = item.h + item.margins.top + item.margins.bottom;
    const t = (p.tilt * Math.PI) / 180;
    const oy = (item.margins.top - item.margins.bottom) / 2;
    return {
        art: usedPieces.indexOf(spec.piece.id),
        cell: usedKeys.indexOf(p.item.cell),
        wall: p.zone.wall,
        zone: p.zone.id,
        along: round(worldAlong(p.zone, p.u - Math.sin(t) * oy)),
        y: round(p.v + Math.cos(t) * oy),
        w: round(qw),
        h: round(qh),
        tilt: round(p.tilt, 2),
        scrap: Boolean(spec.scrap),
    };
});

const layout = {
    generatedBy: "scripts/room/posters.mts from art/posters.yaml",
    note: "Every placement is the quad drawn on the wall (paper plus its tape/glue/shadow margin), centred at (along, y), turned `tilt` degrees counter-clockwise as seen from inside the room. `along` is world x on the back wall and the counter front, world z on the side walls; y is height. Walls: back z = -3.5 facing +z; left x = -4.5 facing +x; right x = 4.5 facing -x; counter front z = 1.908 facing +z.",
    atlas: { size: ATLAS, files: ["/room/posters/atlas-2048.webp", "/room/posters/atlas-1024.webp"], version, padding: PAD },
    keepClear: KEEP_OUTS,
    zones: ZONES,
    art,
    cells: usedKeys.map((key, i) => ({ key, rect: cellRects[i] })),
    placements: rows,
};
fs.writeFileSync(LAYOUT_JSON, JSON.stringify(layout, null, 1) + "\n");
if (fs.existsSync(OLD_LAYOUT_JSON)) fs.rmSync(OLD_LAYOUT_JSON);

const ts = `"use client";
"use no memo";

/**
 * Generated by scripts/room/posters.mts from art/posters.yaml: do not edit by hand.
 *
 * The poster walls: the atlas (2048 px, 1024 on phones and Low), each piece of art with its
 * credit and rights, each cell's rect in the 2048 atlas, and every placement on the walls in
 * paint order (later ones over earlier ones). art/posters-layout.json is the same
 * layout with the zones and the kept-clear wall space, for the Blender bake.
 */

export type PosterWall = "back" | "left" | "right" | "counter";

export interface PosterArt {
    id: string;
    title: string;
    credit: string;
    /** The proof behind it is in art/posters.yaml and art/posters-layout.json */
    rights: "own" | "licensed" | "public-domain" | "supplied";
    finish: "wheat-paste" | "taped" | "framed" | "sticker" | "stencil";
    sizeCm: readonly [number, number];
    /**
     * The click-to-view image, from the site root without the leading slash (so
     * scripts/room/static-images.mts doesn't take it for room art and make sized copies of it)
     */
    full: string;
}

export interface PosterPlacement {
    /** Index into POSTER_ART */
    art: number;
    /** Index into POSTER_CELLS */
    cell: number;
    wall: PosterWall;
    /** World x on the back wall and the counter front, z on the side walls; y is height (the quad's centre) */
    along: number;
    y: number;
    /** The quad, metres */
    w: number;
    h: number;
    /** Degrees, counter-clockwise as seen from inside the room */
    tilt: number;
    /** A torn scrap of an older paste-up under the newer pieces */
    scrap: boolean;
}

export const POSTER_ATLAS = {
    size: ${ATLAS},
    version: "${version}",
    url2048: "/room/posters/atlas-2048.webp?v=${version}",
    url1024: "/room/posters/atlas-1024.webp?v=${version}",
} as const;

export const POSTER_ART: readonly PosterArt[] = [
${art.map(({ proof, ...rest }) => (void proof, `    ${JSON.stringify({ ...rest, full: rest.full.replace(/^\//, "") })},`)).join("\n")}
];

/** [x, y, width, height] in the 2048 atlas, top-left origin */
export const POSTER_CELLS: ReadonlyArray<readonly [number, number, number, number]> = [
${cellRects.map((rect) => `    [${rect.join(", ")}],`).join("\n")}
];

const WALLS: readonly PosterWall[] = ["back", "left", "right", "counter"];

/** [art, cell, wall (index into WALLS), along, y, w, h, tilt, scrap (1) or not (0)], in paint order */
const ROWS: ReadonlyArray<readonly number[]> = [
${rows.map((row) => `    [${[row.art, row.cell, WALLS.indexOf(row.wall), row.along, row.y, row.w, row.h, row.tilt, row.scrap ? 1 : 0].join(", ")}],`).join("\n")}
];

export const POSTER_PLACEMENTS: readonly PosterPlacement[] = ROWS.map(([art, cell, wall, along, y, w, h, tilt, scrap]) => ({ art, cell, wall: WALLS[wall], along, y, w, h, tilt, scrap: scrap === 1 }));
`;
fs.writeFileSync(LAYOUT_TS, ts);

const size = (file: string) => fs.statSync(path.join(OUT_DIR, file)).size;
const used = cellRects.reduce((sum, [, , w, h]) => sum + w * h, 0);
console.log(`atlas: ${Math.round((used / (ATLAS * ATLAS)) * 100)}% covered; atlas-2048.webp ${Math.round(size("atlas-2048.webp") / 1024)} KB, atlas-1024.webp ${Math.round(size("atlas-1024.webp") / 1024)} KB; version ${version}`);
console.log(`placements by wall: ${WALLS.map((wall) => `${wall} ${rows.filter((row) => row.wall === wall).length}`).join(", ")} (${rows.filter((row) => row.scrap).length} scraps)`);
console.log(`click-to-view images written: ${written.size}`);

if (previewDir) {
    fs.mkdirSync(previewDir, { recursive: true });
    const indexed = placements.map((p) => ({ ...p, cellIndex: usedKeys.indexOf(p.item.cell) }));
    for (const wall of WALLS) await previewWall(wall, indexed.filter((p) => p.zone.wall === wall), drawn, path.join(previewDir, `wall-${wall}.jpg`));
    await toSharp(atlas).flatten({ background: "#7a7a7a" }).jpeg({ quality: 85 }).toFile(path.join(previewDir, "atlas.jpg"));
    console.log(`previews in ${previewDir}`);
}
console.log(`done in ${((Date.now() - started) / 1000).toFixed(1)} s`);
