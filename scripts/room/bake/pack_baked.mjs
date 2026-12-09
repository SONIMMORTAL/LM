#!/usr/bin/env node
// Pack the baked room for the site, per quality tier (plan 3.2, phase 2, stage 3: the packer,
// step 2 of 2). Offline; reads export_baked.py's output and the bake's KTX2 lightmaps, writes ONE
// flat, content-addressed folder for every tier:
//
//   NODE_PATH=node_modules node scripts/room/bake/pack_baked.mjs \
//       --export <scratch>/v<N>/export --bake local-assets/room/blender/bake/v<N> \
//       [--out local-assets/room/blender/bake/out] [--work <scratch>/v<N>/pack-work] [--test] [--no-merge]
//
// Tools: glTF Transform 4.5.1 (~/.local/opt/gltf-transform-4.5.1, or GLTF_TRANSFORM_HOME),
// KTX-Software 4.4.2 (~/.local/opt/ktx-software-4.4.2/bin, or KTX_HOME), sharp (NODE_PATH), the
// repo's esbuild (only to measure the loaders' bundled size).
//
// <out>/site/ (deploy its contents as they are, flat, to public/room/bake/ = /room/bake/):
//   room-baked.<hash>.glb  ONE file for every tier: the 35 receivers merged by material (except the
//                          front wall + shutter, cut away together, and the posters, drawn in paste
//                          order), world space, Y-up, metres; TEXCOORD_0 detail (only where a texture
//                          reads it), TEXCOORD_1 LightUV; meshopt (EXT_meshopt_compression +
//                          KHR_mesh_quantization, one quantisation volume); the FIRST-FRAME textures
//                          embedded as KTX2 (KHR_texture_basisu; KHR_texture_transform for tiling).
//                          It is the Low tier's whole look.
//   lm-*.<hash>.ktx2       the bake's lightmaps (checked with `ktx info`, copied, never re-encoded)
//   <key>-<size>.<hash>.ktx2  the bigger detail textures (the tiers' upgrades)
//   manifest.<tier>.json   per tier: load order, files and bytes, lightmap binding, per-material
//                          runtime settings, upgrades, GPU bytes per device class, budgets and flags.
//                          Deterministic (no timestamp): the same inputs give the same bytes, so it
//                          can be imported into the site's bundle at build time.
// <out>/pack-report.json   the four tiers side by side, with the time it was made (not deployed).
//
// Every file name carries sha256(content)[:10], so a file never changes under its URL: serve
// /room/bake/* with `Cache-Control: public, max-age=31536000, immutable`. The folder is written to
// a temporary sibling and renamed into place only after every check passed.
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { gzipSync, brotliCompressSync } from "node:zlib";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "../../..");
const SDK = process.env.GLTF_TRANSFORM_HOME ?? join(homedir(), ".local/opt/gltf-transform-4.5.1");
const KTX_BIN = process.env.KTX_HOME ?? join(homedir(), ".local/opt/ktx-software-4.4.2/bin");
const KTX = join(KTX_BIN, "ktx");
const sdk = createRequire(join(SDK, "package.json"));
const { NodeIO } = await import(sdk.resolve("@gltf-transform/core"));
const { ALL_EXTENSIONS, KHRTextureBasisu, KHRTextureTransform } = await import(sdk.resolve("@gltf-transform/extensions"));
const { dedup, weld, prune, meshopt, unweldPrimitive, join: joinPrims } = await import(sdk.resolve("@gltf-transform/functions"));
const { MeshoptEncoder, MeshoptDecoder } = await import(sdk.resolve("meshoptimizer"));
const sharp = createRequire(join(REPO, "package.json"))("sharp");

// ── Arguments ──────────────────────────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
const opt = (k, d) => {
    const i = argv.indexOf(`--${k}`);
    return i >= 0 ? argv[i + 1] : d;
};
const TEST = argv.includes("--test");
const MERGE = !argv.includes("--no-merge");
const EXPORT = resolve(opt("export", ""));
const BAKE = resolve(opt("bake", ""));
const OUT = resolve(opt("out", join(REPO, "local-assets/room/blender/bake/out")));
const WORK = resolve(opt("work", join(EXPORT, "../pack-work")));
const fail = (msg) => {
    console.error(`pack_baked: ${msg}`);
    process.exit(1);
};
if (!opt("export") || !existsSync(join(EXPORT, "room-baked-raw.glb"))) fail("usage: pack_baked.mjs --export <dir with room-baked-raw.glb> --bake <bake v<N>> [--out <dir>] [--work <dir>] [--test] [--no-merge]");
if (!opt("bake") || !existsSync(join(BAKE, "bake-manifest.json"))) fail(`--bake ${BAKE}: no bake-manifest.json`);
const T0 = Date.now();
const log = (...a) => console.log(`[pack ${((Date.now() - T0) / 1000).toFixed(1).padStart(6)}s]`, ...a);
mkdirSync(WORK, { recursive: true });

const SPEC = JSON.parse(readFileSync(join(REPO, "local-assets/room/blender/bake/bake-spec.json")));
const BAKE_MAN = JSON.parse(readFileSync(join(BAKE, "bake-manifest.json")));
for (const f of ["textures.json", "export-report.json", "posters-placements.json"]) if (!existsSync(join(EXPORT, f))) fail(`${EXPORT}/${f} is missing: export_baked.py did not finish (run Blender with --python-exit-code 1)`);
const TEXINFO = JSON.parse(readFileSync(join(EXPORT, "textures.json")));
const EXPORT_REPORT = JSON.parse(readFileSync(join(EXPORT, "export-report.json")));
const run = (args) => execFileSync(KTX, args, { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, PATH: `${KTX_BIN}:${process.env.PATH}` } }).toString();

// ── 0. Every input checked before anything is written ───────────────────────────────────────
{
    const problems = [];
    const ei = EXPORT_REPORT.inputs ?? {};
    if (!BAKE_MAN.bake_hash) problems.push(`the bake (${BAKE}) has no bake_hash: its export stage did not run`);
    if (ei.bake_hash !== BAKE_MAN.bake_hash) problems.push(`the export was made from bake ${ei.bake_hash}, the lightmaps are bake ${BAKE_MAN.bake_hash}: re-run export_baked.py on this bake's bake.blend`);
    if (ei.placements_hash !== BAKE_MAN.posters?.placements_hash || ei.atlas_version !== BAKE_MAN.posters?.atlas_version)
        problems.push(`posters: export ${ei.placements_hash}/${ei.atlas_version}, bake ${BAKE_MAN.posters?.placements_hash}/${BAKE_MAN.posters?.atlas_version}`);
    if (problems.length) fail("inputs disagree:\n  - " + problems.join("\n  - "));
}

// ── The tiers (bake spec 5.2 / bake-spec.json "tiers"; checked against the spec below) ──────
// Sizes are the base level (square unless [w, h]). null: the tier has no such texture. "first"
// is the set the shared glb embeds: what every tier draws first, and all of Low (spec 5.4).
const TIERS = ["high", "mid-desktop", "mid-phone", "low"];
const TABLE = {
    //                 high         mid-desktop  mid-phone    low          first
    "lm-rest": { high: 4096, "mid-desktop": 2048, "mid-phone": 2048, low: 1024, first: 1024 },
    "lm-dyn": { high: 1024, "mid-desktop": 1024, "mid-phone": 1024, low: null, first: null },
    "brick-relief": { high: 2048, "mid-desktop": 1024, "mid-phone": 1024, low: 512, first: 512 },
    "concrete-albedo": { high: 2048, "mid-desktop": 1024, "mid-phone": 1024, low: 512, first: 512 },
    "concrete-normal": { high: 1024, "mid-desktop": 1024, "mid-phone": 512, low: null, first: null },
    "plywood-albedo": { high: 1024, "mid-desktop": 512, "mid-phone": 512, low: 256, first: 256 },
    "metal-relief": { high: 1024, "mid-desktop": 512, "mid-phone": 512, low: null, first: null },
    "carpet-relief": { high: 1024, "mid-desktop": 512, "mid-phone": 512, low: 256, first: 256 },
    "kraft-mottle": { high: 512, "mid-desktop": 512, "mid-phone": 512, low: 256, first: 256 },
    camo: { high: 1024, "mid-desktop": 1024, "mid-phone": 1024, low: 512, first: 512 },
    "posters-atlas": { high: 2048, "mid-desktop": 2048, "mid-phone": 1024, low: 1024, first: 1024 },
    "floor-joints": { high: 512, "mid-desktop": 512, "mid-phone": 512, low: 256, first: 256 },
    // the receivers' own pictures (not in the spec's table: the live room draws them today)
    "live-crate-box": { high: [2048, 1024], "mid-desktop": [2048, 1024], "mid-phone": [1024, 512], low: [512, 256], first: [512, 256] },
    "live-bay-whitewash": { high: [2048, 1024], "mid-desktop": [2048, 1024], "mid-phone": [1024, 512], low: [512, 256], first: [512, 256] },
    "live-newrelease-stand": { high: [1024, 512], "mid-desktop": [1024, 512], "mid-phone": [1024, 512], low: [512, 256], first: [512, 256] },
    "live-pegboard": { high: [512, 1024], "mid-desktop": [512, 1024], "mid-phone": [512, 1024], low: [256, 512], first: [256, 512] },
    "live-walnut": { high: [1024, 512], "mid-desktop": [1024, 512], "mid-phone": [512, 256], low: [512, 256], first: [512, 256] },
    "live-walnut-mr": { high: [1024, 512], "mid-desktop": [1024, 512], "mid-phone": [512, 256], low: [512, 256], first: [512, 256] },
};
// where this table leaves the spec on purpose (bake v4 validation), and why
const SPEC_DEVIATIONS = {
    "low plywood-albedo": "Low and every first frame: the counter top and pallets were flat colour (bake v3 visual validation, 'Low tier: flat surfaces'); 256 ETC1S",
    "low kraft-mottle": "as plywood: the storage boxes were flat on Low; 256 ETC1S",
};
// codec per texture where the spec's ETC1S fails (5.2 lists albedo as ETC1S)
const CODEC = {
    "live-pegboard": "uastc", // ETC1S drew green and pink 4x4 blocks and broken holes under the LED wash (bake v3 validation)
};
// The lightmap sizes come from the bake; a --test bake (1024/512/256 + dyn 256) maps onto the same tiers
const LM = {};
for (const f of readdirSync(BAKE).filter((f) => /^lm-.*\.ktx2$/.test(f))) {
    const p = join(BAKE, f);
    const j = JSON.parse(run(["info", "--format", "json", p]));
    const key = f.replace(/-\d+\.ktx2$/, "");
    LM[`${key}@${j.header.pixelWidth}`] = { path: p };
}
const restSizes = Object.keys(LM).filter((k) => k.startsWith("lm-rest@")).map((k) => +k.split("@")[1]).sort((a, b) => b - a);
const dynSizes = Object.keys(LM).filter((k) => k.startsWith("lm-dyn@")).map((k) => +k.split("@")[1]);
if (TEST) {
    if (restSizes.length < 3 || !dynSizes.length) fail(`--test: the bake has rest ${restSizes} and dyn ${dynSizes}; need three rest sizes and a dyn map`);
    const [a, b, c] = restSizes;
    TABLE["lm-rest"] = { high: a, "mid-desktop": b, "mid-phone": b, low: c, first: c };
    TABLE["lm-dyn"] = { high: dynSizes[0], "mid-desktop": dynSizes[0], "mid-phone": dynSizes[0], low: null, first: null };
} else {
    const need = [...new Set(TIERS.map((t) => `lm-rest@${TABLE["lm-rest"][t]}`).concat(TIERS.filter((t) => TABLE["lm-dyn"][t]).map((t) => `lm-dyn@${TABLE["lm-dyn"][t]}`)))];
    const missing = need.filter((k) => !LM[k]);
    if (missing.length) fail(`the bake lacks ${missing.join(", ")} (it has ${Object.keys(LM).join(", ")}); a --test bake needs --test`);
}
// cross-check with the spec's JSON (it wins where they disagree, unless the deviation is listed above)
{
    const t = SPEC.tiers;
    const high = Object.fromEntries(t.high.assets.map((a) => [a.name, a.size]));
    const want = {
        high: { "lm-rest": high["lm-rest"], "lm-dyn": high["lm-dyn"], "brick-relief": high["brick-relief-albedo"], "concrete-albedo": high["concrete-albedo"], "concrete-normal": high["concrete-normal"], "plywood-albedo": high["plywood/metal/carpet albedo"], camo: high.camo, "kraft-mottle": high.kraft, "posters-atlas": high["posters-atlas"] },
    };
    for (const k of ["mid_desktop", "mid_phone"]) {
        const s = t[k];
        want[k === "mid_desktop" ? "mid-desktop" : "mid-phone"] = { "lm-rest": s.lm_rest, "lm-dyn": s.lm_dyn, "brick-relief": s.detail.brick, "concrete-albedo": s.detail.concrete, "concrete-normal": s.detail.concrete_normal, "plywood-albedo": s.detail.plywood_metal_carpet, camo: s.detail.camo, "kraft-mottle": s.detail.kraft, "posters-atlas": s.detail.posters };
    }
    want.low = { "lm-rest": t.low.lm_rest, "lm-dyn": t.low.lm_dyn ?? null, "brick-relief": t.low.detail.brick, "concrete-albedo": t.low.detail.concrete, camo: t.low.detail.camo, "posters-atlas": t.low.detail.posters, "concrete-normal": null, "plywood-albedo": null, "kraft-mottle": null };
    const diffs = [];
    for (const [tier, m] of Object.entries(want))
        for (const [k, v] of Object.entries(m)) {
            if (TEST && k.startsWith("lm-")) continue;
            if ((TABLE[k][tier] ?? null) !== (v ?? null) && !SPEC_DEVIATIONS[`${tier} ${k}`]) diffs.push(`${tier} ${k}: table ${TABLE[k][tier]} spec ${v}`);
        }
    if (diffs.length) fail("tier table disagrees with bake-spec.json: " + diffs.join("; "));
}
const PLAN_GPU_MIB = SPEC.tiers.plan_budgets.gpu_mib; // low 6, mid_phone 60, mid_desktop 90, high 220
const PLAN_FIRST_MB = SPEC.tiers.plan_budgets.first_frame_mb; // low 2.5, mid_phone 3.5, mid_desktop 4, high 6
// src/lib/room/tier.ts TIER_BUDGETS (read, not imported: this script never touches the site)
const TIER_BUDGETS = {
    low: { textureMB: 96, textureMBPhone: 64, maxTextureSize: 1024, firstFrameMB: 2.5, maxDrawCalls: 60, maxTriangles: 150000 },
    mid: { textureMB: 192, textureMBPhone: 128, maxTextureSize: 2048, firstFrameMB: 4, maxDrawCalls: 120, maxTriangles: 350000 },
    high: { textureMB: 384, textureMBPhone: 160, maxTextureSize: 4096, firstFrameMB: 6, maxDrawCalls: 250, maxTriangles: 800000 },
};
{
    // keep the copy honest: the numbers above must still be in tier.ts
    const src = readFileSync(join(REPO, "src/lib/room/tier.ts"), "utf8");
    for (const [tier, b] of Object.entries(TIER_BUDGETS))
        for (const [k, v] of Object.entries(b)) {
            const re = new RegExp(`${tier}:\\s*{[^}]*?${k}:\\s*${String(v).replace(/(\d)(?=(\d{3})+$)/g, "$1_?")}[,\\s]`, "s");
            if (!re.test(src)) fail(`tier.ts TIER_BUDGETS.${tier}.${k} is no longer ${v}: update pack_baked.mjs`);
        }
}
const BUDGET_TIER = { high: "high", "mid-desktop": "mid", "mid-phone": "mid", low: "low" };
const IS_PHONE = { high: false, "mid-desktop": false, "mid-phone": true, low: null };
// formats a device must have for the big lightmaps and the flicker layers: without ASTC or BPTC the
// UASTC lightmaps transcode to ETC1 (p99 14 codes on lm-rest-1024; lm-dyn p99 25, max 200, 23% channel
// crosstalk: a dipping tube would modulate the pendant's zone). Such a device stays on
// lm-rest-1024, no LM_DYN (bake v3 budget validation)
const LM_REQUIRES = { any_of: ["WEBGL_compressed_texture_astc", "EXT_texture_compression_bptc"], otherwise: "keep lm-rest at the first frame's size and draw without LM_DYN (rest only)" };

// ── Helpers ────────────────────────────────────────────────────────────────────────────────
const sha = (buf) => createHash("sha256").update(buf).digest("hex").slice(0, 10);
const hashed = (name, buf) => name.replace(/(\.[a-z0-9]+)$/, `.${sha(buf)}$1`);
const sizeOf = (s) => (Array.isArray(s) ? s : [s, s]);
const sizeTag = (s) => (Array.isArray(s) ? `${s[0]}x${s[1]}` : `${s}`);
const srgbToLin = (x) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
const r6 = (x) => +(+x).toFixed(6);

function ktxInfo(path) {
    const j = JSON.parse(run(["info", "--format", "json", path]));
    const h = j.header;
    const dfd = j.dataFormatDescriptor?.blocks?.[0] ?? {};
    const samples = dfd.samples ?? [];
    const model = dfd.colorModel;
    const codec = h.supercompressionScheme === "KTX_SS_BASIS_LZ" ? "etc1s" : model === "KHR_DF_MODEL_UASTC" ? "uastc" : "raw";
    // alpha: ETC1S has a second slice for alpha; UASTC flags it in the sample's channel id
    const hasAlpha = codec === "etc1s" ? samples.length > 1 : samples.some((s) => /ALPHA|RGBA/.test(String(s.channelType ?? s.channelId ?? "")));
    return { width: h.pixelWidth, height: h.pixelHeight, levels: Math.max(1, h.levelCount), codec, hasAlpha, transfer: dfd.transferFunction, zstd: h.supercompressionScheme === "KTX_SS_ZSTD", vkFormat: h.vkFormat };
}

// GPU bytes as three 0.185's KTX2Loader would upload it (its FORMAT_OPTIONS priority), all levels
const DEVICES = {
    phone: { label: "phone / Apple GPU (ASTC + ETC2): iPhone, most Android, Apple-silicon Mac", astc: true, etc2: true, bptc: false, dxt: false },
    desktop: { label: "desktop (BC7 + S3TC, no ASTC/ETC): Windows, Linux, Intel Mac", astc: false, etc2: false, bptc: true, dxt: true },
    etc2only: { label: "older Android (ETC2 only, no ASTC): stays on lm-rest-1024 without LM_DYN (LM_REQUIRES)", astc: false, etc2: true, bptc: false, dxt: false },
};
function transcodeTarget(codec, hasAlpha, dev) {
    // UASTC: ASTC > BC7 > ETC2(RGB: ETC1) > ETC1 > BC1/BC3 > RGBA32; ETC1S: ETC2(RGB: ETC1) > ETC1 > BC7 > BC1/BC3 > RGBA32
    const opts = codec === "uastc"
        ? [["astc", "ASTC_4x4", 16, 16], ["bptc", "BC7", 16, 16], ["etc2", "ETC1 (RGB_ETC2)", 8, 16, "ETC2_RGBA"], ["dxt", "BC1", 8, 16, "BC3"]]
        : [["etc2", "ETC1 (RGB_ETC2)", 8, 16, "ETC2_RGBA"], ["bptc", "BC7", 16, 16], ["dxt", "BC1", 8, 16, "BC3"]];
    for (const [cap, name, bRGB, bRGBA, nameA] of opts) if (dev[cap]) return { format: hasAlpha ? nameA ?? name : name, blockBytes: hasAlpha ? bRGBA : bRGB };
    return { format: "RGBA8", blockBytes: 64 };
}
function gpuBytes(info, dev) {
    const t = transcodeTarget(info.codec, info.hasAlpha, dev);
    let bytes = 0;
    for (let l = 0; l < info.levels; l++) {
        const w = Math.max(1, info.width >> l);
        const h = Math.max(1, info.height >> l);
        bytes += Math.ceil(w / 4) * Math.ceil(h / 4) * t.blockBytes;
    }
    return { bytes, format: t.format };
}
const MiB = (b) => +(b / 2 ** 20).toFixed(2);
const MB = (b) => +(b / 1e6).toFixed(3);

// linear mean of a picture (the factor that stands in for a texture a tier doesn't load)
async function linearMean(path) {
    const { data, info } = await sharp(path).removeAlpha().resize(256, 256, { fit: "fill" }).raw().toBuffer({ resolveWithObject: true });
    const lut = Array.from({ length: 256 }, (_, i) => srgbToLin(i / 255));
    const s = [0, 0, 0];
    for (let i = 0; i < data.length; i += info.channels) for (let c = 0; c < 3; c++) s[c] += lut[data[i + c]];
    const n = data.length / info.channels;
    return s.map((x) => +(x / n).toFixed(5));
}

// What every tier downloads before its first frame besides the files: the Basis transcoder and the
// loaders' code (new to the site: no GLTFLoader / KTX2Loader / meshopt in src today)
function runtimeCodeBytes() {
    const sizes = (buf) => ({ raw: buf.length, gzip: gzipSync(buf, { level: 9 }).length, brotli: brotliCompressSync(buf).length });
    const basis = join(REPO, "node_modules/three/examples/jsm/libs/basis");
    const transcoder = {};
    for (const f of ["basis_transcoder.js", "basis_transcoder.wasm"]) transcoder[f] = sizes(readFileSync(join(basis, f)));
    let loaders = null;
    const esbuild = join(REPO, "node_modules/.bin/esbuild");
    if (existsSync(esbuild)) {
        const jsm = join(REPO, "node_modules/three/examples/jsm");
        const entry = join(WORK, "loaders-entry.mjs");
        const out = join(WORK, "loaders.min.js");
        writeFileSync(entry, `export { GLTFLoader } from "${jsm}/loaders/GLTFLoader.js";\nexport { KTX2Loader } from "${jsm}/loaders/KTX2Loader.js";\nexport { MeshoptDecoder } from "${jsm}/libs/meshopt_decoder.module.js";\n`);
        execFileSync(esbuild, [entry, "--bundle", "--minify", "--format=esm", "--external:three", `--outfile=${out}`], { stdio: "ignore" });
        loaders = { what: "GLTFLoader + KTX2Loader (+ WorkerPool, ktx-parse, zstddec) + MeshoptDecoder, bundled and minified by esbuild, three external", ...sizes(readFileSync(out)) };
    }
    const sum = (k) => Object.values(transcoder).reduce((a, s) => a + s[k], 0) + (loaders ? loaders[k] : 0);
    return { transcoder, loaders, raw: sum("raw"), gzip: sum("gzip"), brotli: sum("brotli") };
}

// ── 1. Detail textures: one KTX2 per (key, size) ────────────────────────────────────────────
const SRC = {};
for (const [k, t] of Object.entries(TEXINFO)) {
    if (k === "posters-atlas") SRC[k] = { 2048: join(REPO, t.files["2048"]), 1024: join(REPO, t.files["1024"]) };
    else if (k === "camo") SRC[k] = join(REPO, t.file);
    else SRC[k] = join(EXPORT, "textures", t.file);
}
// art left out at export (--exclude-art): its atlas cells are blanked (alpha 0) so the picture isn't shipped
const EXCLUDED_ART = EXPORT_REPORT.excluded_art?.art ?? [];
const LAYOUT = JSON.parse(readFileSync(join(REPO, "art/posters-layout.json")));
function excludedCells() {
    if (!EXCLUDED_ART.length) return [];
    const ids = LAYOUT.art.map((a) => a.id);
    const keep = new Set(LAYOUT.placements.filter((p) => !EXCLUDED_ART.includes(ids[p.art])).map((p) => p.cell));
    const cells = [...new Set(LAYOUT.placements.filter((p) => EXCLUDED_ART.includes(ids[p.art])).map((p) => p.cell))];
    const shared = cells.filter((c) => keep.has(c));
    if (shared.length) fail(`--exclude-art: cells ${shared} are also used by art that stays`);
    return cells.map((c) => LAYOUT.cells[c].rect);
}
async function sourcePng(key, size) {
    // ktx create reads PNG/JPEG: the WebPs (camo, posters) go through sharp first, losslessly
    let src = SRC[key];
    if (key === "posters-atlas") src = src[sizeOf(size)[0] >= 2048 ? 2048 : 1024];
    if (!/\.webp$/i.test(src)) return src;
    const rects = key === "posters-atlas" ? excludedCells() : [];
    const png = join(WORK, `${basename(src, ".webp")}${rects.length ? "-without-" + sha(Buffer.from(EXCLUDED_ART.join(","))) : ""}.png`);
    if (!existsSync(png)) {
        let img = sharp(src);
        if (rects.length) {
            const meta = await sharp(src).metadata();
            const k = meta.width / LAYOUT.atlas.size;
            img = img.composite(rects.map(([x, y, w, h]) => ({ input: { create: { width: Math.ceil((w + 4) * k), height: Math.ceil((h + 4) * k), channels: 4, background: { r: 0, g: 0, b: 0, alpha: 1 } } }, left: Math.max(0, Math.floor((x - 2) * k)), top: Math.max(0, Math.floor((y - 2) * k)), blend: "dest-out" })));
        }
        await img.png({ compressionLevel: 1 }).toFile(png);
    }
    return png;
}
const TEX_DIR = join(WORK, "ktx2");
// the spec's normal-map arguments, verbatim (UASTC q2, RDO 0.5, zstd 18, mipmaps)
const NORMAL_ARGS = SPEC.detail_textures.ktx_args.normal;
mkdirSync(TEX_DIR, { recursive: true });
const encoded = {}; // `${key}@${sizeTag}` -> { path, bytes, info, args, seconds }
async function encode(key, size) {
    const id = `${key}@${sizeTag(size)}`;
    if (encoded[id]) return encoded[id];
    const t = TEXINFO[key];
    if (!t) fail(`texture ${key} is not in ${EXPORT}/textures.json`);
    const [w, h] = sizeOf(size);
    const src = await sourcePng(key, size);
    let args;
    const alpha = t.kind === "albedo-alpha";
    const lin = t.space === "linear";
    const fmt = ["--format", `R8G8B8${alpha ? "A8" : ""}_${lin ? "UNORM" : "SRGB"}`, "--assign-tf", lin ? "linear" : "srgb"];
    if (t.kind === "normal") args = [...NORMAL_ARGS]; // the spec's, verbatim: UASTC q2, RDO 0.5, zstd 18, linear, mipmaps
    else if (CODEC[key] === "uastc") args = [...fmt, "--encode", "uastc", "--uastc-quality", "2", "--uastc-rdo", "--uastc-rdo-l", "0.5", "--zstd", "18", "--generate-mipmap"];
    else args = [...fmt, "--encode", "basis-lz", "--clevel", "2", "--qlevel", "192", "--generate-mipmap"];
    const srcSize = await sharp(src).metadata();
    if (srcSize.width !== w || srcSize.height !== h) args.push("--width", String(w), "--height", String(h));
    // the cache is keyed by the source's bytes and the arguments: a changed source re-encodes
    const out = join(TEX_DIR, `${key}-${sizeTag(size)}-${sha(Buffer.concat([readFileSync(src), Buffer.from(JSON.stringify(args))]))}.ktx2`);
    if (!existsSync(out)) run(["create", ...args, src, out]);
    const buf = readFileSync(out);
    encoded[id] = { path: out, bytes: buf.length, buf, info: ktxInfo(out), args, source: src.replace(REPO + "/", "") };
    return encoded[id];
}

// ── 2. Lightmaps: the bake's KTX2s, checked and copied ──────────────────────────────────────
for (const [id, l] of Object.entries(LM)) {
    const info = ktxInfo(l.path);
    const problems = [];
    if (info.codec !== "uastc") problems.push(`codec ${info.codec}`);
    if (!info.zstd) problems.push("no zstd");
    if (info.levels !== 1) problems.push(`${info.levels} levels`);
    if (!/LINEAR/.test(String(info.transfer))) problems.push(`transfer ${info.transfer}`);
    if (problems.length) fail(`${basename(l.path)}: not the spec's lightmap encoding (${problems.join(", ")})`);
    Object.assign(l, { bytes: statSync(l.path).size, buf: readFileSync(l.path), info });
}
log("lightmaps:", Object.keys(LM).join(", "), TEST ? "(test sizes)" : "");

// ── 3. The shared glb: geometry + materials + the first-frame textures ──────────────────────
await MeshoptEncoder.ready;
await MeshoptDecoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ "meshopt.encoder": MeshoptEncoder, "meshopt.decoder": MeshoptDecoder });
const doc = await io.read(join(EXPORT, "room-baked-raw.glb"));
const root = doc.getRoot();
doc.createExtension(KHRTextureBasisu).setRequired(true);
const xform = doc.createExtension(KHRTextureTransform);
const rawStats = { bytes: statSync(join(EXPORT, "room-baked-raw.glb")).size };
await doc.transform(dedup(), weld(), prune({ keepAttributes: true, keepExtras: true }));

const roomOf = (mat) => mat?.getExtras()?.room ?? fail(`material ${mat?.getName()} has no extras.room`);
const readsUv0 = (room) => !!(room.detail || room.mr || room.occlusion || room.normal);
// attributes a material doesn't read go: TEXCOORD_0 where no texture samples it, COLOR_0 where the
// material takes no vertex colour (the exporter writes white there). Fewer bytes, and every
// primitive of a material then has the same attributes (one draw call each after the merge)
const dropped = { TEXCOORD_0: 0, COLOR_0: 0 };
for (const mesh of root.listMeshes())
    for (const prim of mesh.listPrimitives()) {
        const room = roomOf(prim.getMaterial());
        if (!readsUv0(room) && prim.getAttribute("TEXCOORD_0")) {
            prim.setAttribute("TEXCOORD_0", null);
            dropped.TEXCOORD_0++;
        }
        if (!room.vc && prim.getAttribute("COLOR_0")) {
            prim.setAttribute("COLOR_0", null);
            dropped.COLOR_0++;
        }
    }
// TEXCOORD_0 in metres (tiling materials) is outside [0, 1], which glTF Transform's quantize skips
// (it stayed float: 0.23 MiB). Per material: u' = (u - u0) / range into [0, 1], and the same affine
// folded into every texture transform of that material (exact), so it quantises to 16 bits
const uvNorm = {};
{
    const byMat = new Map();
    for (const mesh of root.listMeshes())
        for (const prim of mesh.listPrimitives()) {
            if (!prim.getAttribute("TEXCOORD_0")) continue;
            const m = prim.getMaterial();
            if (!byMat.has(m)) byMat.set(m, []);
            byMat.get(m).push(prim);
        }
    for (const [mat, prims] of byMat) {
        const lo = [Infinity, Infinity];
        const hi = [-Infinity, -Infinity];
        for (const p of prims) {
            const a = p.getAttribute("TEXCOORD_0");
            const mn = a.getMin([]);
            const mx = a.getMax([]);
            for (let i = 0; i < 2; i++) {
                lo[i] = Math.min(lo[i], mn[i]);
                hi[i] = Math.max(hi[i], mx[i]);
            }
        }
        if (lo[0] >= 0 && lo[1] >= 0 && hi[0] <= 1 && hi[1] <= 1) continue;
        const R = [Math.max(hi[0] - lo[0], 1e-6), Math.max(hi[1] - lo[1], 1e-6)];
        uvNorm[mat.getName()] = { u0: [r6(lo[0]), r6(lo[1])], range: [r6(R[0]), r6(R[1])] };
        const n = uvNorm[mat.getName()];
        for (const p of prims) {
            const a = p.getAttribute("TEXCOORD_0").clone();
            const arr = a.getArray();
            for (let i = 0; i < arr.length; i += 2) {
                arr[i] = Math.min(1, Math.max(0, (arr[i] - n.u0[0]) / n.range[0]));
                arr[i + 1] = Math.min(1, Math.max(0, (arr[i + 1] - n.u0[1]) / n.range[1]));
            }
            a.setArray(arr);
            p.setAttribute("TEXCOORD_0", a);
        }
    }
}
const texCache = new Map();
function gltfTexture(key, enc) {
    const id = `${key}@${enc.info.width}x${enc.info.height}`;
    if (texCache.has(id)) return texCache.get(id);
    const tex = doc.createTexture(key).setMimeType("image/ktx2").setImage(new Uint8Array(enc.buf)).setURI(`${key}.ktx2`);
    texCache.set(id, tex);
    return tex;
}
function tiling(t) {
    // look-dev samples at (u, (v - foot) / tile) with Blender's image rows bottom-up; glTF flips v
    // (v = 1 - z) and rows run top-down, so the same texel is at scale 1/tile, offset_v = frac(1 - (1 - foot) / tile)
    if (!t) return null;
    const s = 1 / t.tile_m;
    const foot = t.foot_m ?? 0;
    const ov = (((1 - (1 - foot) * s) % 1) + 1) % 1;
    return { scale: [s, s], offset: [0, ov] };
}
function fold(tf, norm, repeat) {
    // the texture transform after the material's UV normalisation (u = u0 + range * u')
    if (!norm) return tf ? { scale: tf.scale.map(r6), offset: tf.offset.map(r6) } : null;
    const t = tf ?? { scale: [1, 1], offset: [0, 0] };
    const off = [0, 1].map((i) => t.scale[i] * norm.u0[i] + t.offset[i]);
    return { scale: [0, 1].map((i) => r6(t.scale[i] * norm.range[i])), offset: off.map((o) => r6(repeat ? ((o % 1) + 1) % 1 : o)) };
}
function setInfo(info, tf, texCoord = 0) {
    info.setTexCoord(texCoord);
    if (tf) info.setExtension("KHR_texture_transform", xform.createTransform().setScale(tf.scale).setOffset(tf.offset));
}
const materialPlan = {}; // material -> { room, factor, transforms per slot, first: slot -> key }
const means = {};
for (const mat of root.listMaterials()) {
    const room = roomOf(mat);
    const name = mat.getName();
    const factor = mat.getBaseColorFactor().slice(0, 3);
    const norm = uvNorm[name];
    const tf = fold(tiling(room.tiling), norm, !!room.tiling);
    if (room.alpha === "BLEND") mat.setAlphaMode("BLEND");
    if (room.alpha === "MASK") mat.setAlphaMode("MASK").setAlphaCutoff(0.5);
    const plan = { room, factor, tf, first: {}, slotTf: { baseColorTexture: tf, normalTexture: tf, metallicRoughnessTexture: fold(null, norm, false) } };
    if (room.detail) {
        const firstSize = TABLE[room.detail].first;
        if (firstSize) {
            const enc = await encode(room.detail, firstSize);
            mat.setBaseColorTexture(gltfTexture(room.detail, enc));
            setInfo(mat.getBaseColorTextureInfo(), tf);
            plan.first.baseColorTexture = room.detail;
        } else {
            // not in the first-frame set: the texture's mean stands in (bake spec 5.2: colour only)
            means[room.detail] ??= await linearMean(await sourcePng(room.detail, TABLE[room.detail].high));
            const f = factor.map((x, i) => +(x * means[room.detail][i]).toFixed(5));
            mat.setBaseColorFactor([...f, 1]);
            plan.firstFactor = f;
        }
    }
    if (room.mr) {
        const enc = await encode(room.mr, TABLE[room.mr].first);
        mat.setMetallicRoughnessTexture(gltfTexture(room.mr, enc));
        setInfo(mat.getMetallicRoughnessTextureInfo(), plan.slotTf.metallicRoughnessTexture);
        plan.first.metallicRoughnessTexture = room.mr;
    }
    if (room.occlusion) {
        const o = room.occlusion;
        const otf = fold(o.transform ?? tiling(o.tiling), norm, true);
        plan.slotTf.occlusionTexture = otf;
        plan.occlusion = { key: o.texture, gain: o.gain };
        const firstSize = TABLE[o.texture].first;
        if (!firstSize) fail(`${name}: its occlusion texture ${o.texture} has no first-frame size`);
        const enc = await encode(o.texture, firstSize);
        mat.setOcclusionTexture(gltfTexture(o.texture, enc)).setOcclusionStrength(1);
        setInfo(mat.getOcclusionTextureInfo(), otf);
        plan.first.occlusionTexture = o.texture;
    }
    materialPlan[name] = plan;
}

// ── Merge by material (draw calls): everything except the front-wall group and the posters ──
// The live room hides the front wall and the shutter together when the camera looks in from above
// the opening (Shell.tsx), and draws the posters transparent in paste order: those stay their own
// nodes. Every other receiver is static and lit only by the lightmap, so its geometry is merged
// per material (and attribute set). Each merged node's extras.room.parts keeps what it stands in
// for: the part's name, the live meshes it replaces, and its world bounds (for the runtime's
// alignment assertion against the live parts)
const KEEP_NODES = ["shell.wall-front", "shell.shutter.metal", "shell.posters"];
const partBounds = (node) => {
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    for (const p of node.getMesh().listPrimitives()) {
        const a = p.getAttribute("POSITION");
        const mn = a.getMin([]);
        const mx = a.getMax([]);
        for (let i = 0; i < 3; i++) {
            lo[i] = Math.min(lo[i], mn[i]);
            hi[i] = Math.max(hi[i], mx[i]);
        }
    }
    return { min: lo.map((x) => +x.toFixed(4)), max: hi.map((x) => +x.toFixed(4)) };
};
const primKey = (p) => `${p.getMaterial().getName()}|${p.listSemantics().sort().join("+")}`;
const mergeReport = { merged: MERGE, kept: KEEP_NODES, before: root.listMeshes().reduce((a, m) => a + m.listPrimitives().length, 0) };
if (MERGE) {
    const partsByKey = {};
    for (const node of root.listNodes()) {
        const name = node.getName();
        if (!node.getMesh() || KEEP_NODES.includes(name)) continue;
        const room = node.getExtras()?.room ?? {};
        const part = { name, replaces: room.replaces, rebuilt: room.rebuilt ?? false, bounds: partBounds(node) };
        for (const p of node.getMesh().listPrimitives()) (partsByKey[primKey(p)] ??= []).push(part);
        node.setName("");
        node.getMesh().setName("");
        node.setExtras({});
    }
    await doc.transform(joinPrims({ keepNamed: true, keepMeshes: false }));
    await doc.transform(prune({ keepAttributes: true, keepExtras: true }));
    for (const node of root.listNodes()) {
        if (!node.getMesh() || node.getName()) continue;
        const prims = node.getMesh().listPrimitives();
        const mats = prims.map((p) => p.getMaterial().getName());
        let nm = `room.merged.${mats.join("+")}`;
        for (let k = 2; root.listNodes().some((n) => n !== node && n.getName() === nm); k++) nm = `room.merged.${mats.join("+")}.${k}`;
        node.setName(nm);
        node.getMesh().setName(nm);
        const parts = [];
        for (const p of prims) for (const part of partsByKey[primKey(p)] ?? []) if (!parts.includes(part)) parts.push(part);
        node.setExtras({ room: { receiver: true, merged: true, lightmap: { texcoord: 1 }, materials: mats, parts, space: "world (transforms applied), Y-up, metres" } });
    }
}
mergeReport.after = root.listMeshes().reduce((a, m) => a + m.listPrimitives().length, 0);
log(`draw calls: ${mergeReport.before} -> ${mergeReport.after}${MERGE ? " (merged by material)" : ""}; dropped unread TEXCOORD_0 on ${dropped.TEXCOORD_0}, COLOR_0 on ${dropped.COLOR_0} primitives; metre UVs normalised on ${Object.keys(uvNorm).length} materials`);

// The posters' triangle order is their paste order: the live room draws them transparent, without
// depth writes, in index order (Shell.tsx: depthWrite false, renderOrder 1), and the quads of
// successive layers are only 0.01 mm apart. meshopt's reorder() may re-sort indexed triangles for
// the vertex cache, so the posters go in unindexed, which reorder() skips, and their order is
// checked on the written file below.
const postersMesh = root.listNodes().find((n) => n.getName() === "shell.posters").getMesh();
for (const prim of postersMesh.listPrimitives()) unweldPrimitive(prim);
await doc.transform(meshopt({ encoder: MeshoptEncoder, level: "high", quantizePosition: 16, quantizeNormal: 8, quantizeTexcoord: 16, quantizeColor: 12, quantizationVolume: "scene" }));
// one quantisation volume: every node got the same dequantising transform; record it
const nodeTransforms = new Set(root.listNodes().map((n) => JSON.stringify([n.getTranslation(), n.getScale(), n.getRotation()])));
if (nodeTransforms.size !== 1) fail(`nodes have ${nodeTransforms.size} different transforms after quantize`);
const [qT, qS] = JSON.parse([...nodeTransforms][0]);
const glbBytes = Buffer.from(await io.writeBinary(doc));
const glbName = hashed("room-baked.glb", glbBytes);
log(`glb ${glbName}: ${MB(glbBytes.length)} MB (raw export ${MB(rawStats.bytes)} MB)`);

// geometry statistics from the written file (what three uploads after the meshopt decode)
const check = await io.readBinary(glbBytes);
let triangles = 0;
let drawCalls = 0;
let vertexGpu = 0;
const seenAcc = new Set();
const perNode = {};
for (const node of check.getRoot().listNodes()) {
    const mesh = node.getMesh();
    if (!mesh) continue;
    let t = 0;
    for (const prim of mesh.listPrimitives()) {
        drawCalls++;
        const idx = prim.getIndices();
        t += (idx ? idx.getCount() : prim.getAttribute("POSITION").getCount()) / 3;
        for (const acc of prim.listAttributes()) {
            if (seenAcc.has(acc)) continue;
            seenAcc.add(acc);
            vertexGpu += acc.getCount() * Math.ceil((acc.getElementSize() * acc.getComponentSize()) / 4) * 4; // vertex attributes: 4-byte aligned elements
        }
        if (idx && !seenAcc.has(idx)) {
            seenAcc.add(idx);
            vertexGpu += idx.getCount() * idx.getComponentSize(); // indices: as stored (uint16 = 2 B)
        }
        const names = prim.listSemantics();
        if (!names.includes("TEXCOORD_1")) fail(`${node.getName()}: lost TEXCOORD_1 (${names})`);
        if (readsUv0(roomOf(prim.getMaterial())) && !names.includes("TEXCOORD_0")) fail(`${node.getName()}: ${prim.getMaterial().getName()} reads TEXCOORD_0 and lost it`);
    }
    perNode[node.getName()] = { triangles: t, primitives: mesh.listPrimitives().length, materials: mesh.listPrimitives().map((p) => p.getMaterial()?.getName()), parts: node.getExtras()?.room?.parts?.length ?? 1 };
    triangles += t;
}
// paste order: each poster triangle's centre -> nearest placement centre; the sequence must not go back
const PLACE = JSON.parse(readFileSync(join(EXPORT, "posters-placements.json"))).placements;
const postersOrder = (() => {
    const node = check.getRoot().listNodes().find((n) => n.getName() === "shell.posters");
    const m = node.getWorldMatrix();
    const prim = node.getMesh().listPrimitives()[0];
    const pos = prim.getAttribute("POSITION");
    const idx = prim.getIndices();
    const n = idx ? idx.getCount() : pos.getCount();
    const el = [0, 0, 0];
    const world = (i) => {
        pos.getElement(i, el);
        return [0, 1, 2].map((r) => m[r] * el[0] + m[4 + r] * el[1] + m[8 + r] * el[2] + m[12 + r]);
    };
    const seq = [];
    let unmatched = 0;
    for (let t = 0; t < n; t += 3) {
        const vs = [0, 1, 2].map((k) => world(idx ? idx.getScalar(t + k) : t + k));
        const hit = PLACE.find((p) => vs.every((v) => p.corners.some((c) => Math.hypot(c[0] - v[0], c[1] - v[1], c[2] - v[2]) < 1e-3)));
        if (!hit) unmatched++;
        else seq.push(hit.placement);
    }
    let back = 0;
    for (let i = 1; i < seq.length; i++) if (seq[i] < seq[i - 1]) back++;
    return { triangles: n / 3, matched: seq.length, unmatched, indexed: !!idx, out_of_order: back, placements_seen: new Set(seq).size };
})();
if (postersOrder.out_of_order || postersOrder.unmatched) fail(`posters lost their paste order: ${JSON.stringify(postersOrder)}`);
log(`posters: ${postersOrder.triangles} triangles in paste order (${postersOrder.placements_seen} placements)`);
const gz = gzipSync(glbBytes, { level: 9 }).length;
const br = brotliCompressSync(glbBytes).length;
const CODE = runtimeCodeBytes();
log(`runtime code before the first frame: transcoder + loaders ${MB(CODE.raw)} MB raw, ${MB(CODE.brotli)} MB brotli`);

// ── 4. Per tier: files, upgrades, measurements, budgets ──────────────────────────────────────
const bakeHash = BAKE_MAN.bake_hash;
const enc = BAKE_MAN.encoding;
const atlas = BAKE_MAN.atlas;
const BASE = "/room/bake/";
const site = new Map(); // file name -> bytes (the flat folder, every tier's files once)
const report = { generated: new Date().toISOString(), test: TEST, bake: { version: BAKE_MAN.version, bake_hash: bakeHash, dir: BAKE.replace(REPO + "/", "") }, glb: {}, tiers: {}, manifests: {} };
const lmFirstSize = TABLE["lm-rest"].first;
const firstLm = LM[`lm-rest@${lmFirstSize}`];
site.set(glbName, glbBytes);
const manifests = {};
for (const tier of TIERS) {
    const files = [];
    const put = (name, buf, meta) => {
        const fname = hashed(name, buf);
        site.set(fname, buf);
        const gpu = meta.info ? Object.fromEntries(Object.entries(DEVICES).map(([d, dev]) => [d, gpuBytes(meta.info, dev)])) : null;
        const row = { file: fname, bytes: buf.length, ...meta, gpu };
        delete row.info;
        if (meta.info) row.texture = { width: meta.info.width, height: meta.info.height, levels: meta.info.levels, codec: meta.info.codec, alpha: meta.info.hasAlpha };
        files.push(row);
        return fname;
    };
    // first frame: the glb (with its embedded first-frame textures) + the first lightmap
    const embedded = [];
    for (const [id, e] of Object.entries(encoded)) {
        const [key, tag] = id.split("@");
        const first = TABLE[key].first;
        if (first && sizeTag(first) === tag) embedded.push({ key, size: tag, bytes: e.bytes, codec: e.info.codec, gpu: Object.fromEntries(Object.entries(DEVICES).map(([d, dev]) => [d, gpuBytes(e.info, dev)])) });
    }
    embedded.sort((a, b) => a.key.localeCompare(b.key));
    files.push({ file: glbName, bytes: glbBytes.length, role: "first-frame", what: "geometry + materials + the first-frame textures (embedded KTX2)", embedded });
    const lmFirst = put(`lm-rest-${lmFirstSize}.ktx2`, firstLm.buf, { role: "first-frame", what: "lightmap, rest layer (RGB, log-encoded irradiance)", key: "lm-rest", info: firstLm.info });
    // later: the tier's own lightmaps (on devices with ASTC or BPTC) and textures
    const lmSize = TABLE["lm-rest"][tier];
    let lmTier = lmFirst;
    if (lmSize !== lmFirstSize) lmTier = put(`lm-rest-${lmSize}.ktx2`, LM[`lm-rest@${lmSize}`].buf, { role: "later", requires: LM_REQUIRES, what: "lightmap, rest layer, the tier's size (same layout: swap the texture, nothing else)", key: "lm-rest", info: LM[`lm-rest@${lmSize}`].info });
    let lmDyn = null;
    const dynSize = TABLE["lm-dyn"][tier];
    if (dynSize) lmDyn = put(`lm-dyn-${dynSize}.ktx2`, LM[`lm-dyn@${dynSize}`].buf, { role: "later", requires: LM_REQUIRES, what: "lightmap, flicker layers: R tube 3 (ch1), G pendant (ch2), B wall screen in white (ch3), luminance", key: "lm-dyn", info: LM[`lm-dyn@${dynSize}`].info });
    const upgrades = [];
    for (const [mname, plan] of Object.entries(materialPlan)) {
        const slots = [];
        if (plan.room.detail) slots.push(["baseColorTexture", plan.room.detail]);
        if (plan.room.mr) slots.push(["metallicRoughnessTexture", plan.room.mr]);
        if (plan.room.normal) slots.push(["normalTexture", plan.room.normal]);
        if (plan.occlusion) slots.push(["occlusionTexture", plan.occlusion.key]);
        for (const [slot, key] of slots) {
            const size = TABLE[key][tier];
            const first = TABLE[key].first;
            if (!size || (first && sizeTag(size) === sizeTag(first))) continue;
            const e = await encode(key, size);
            const fname = files.find((f) => f.key === key && f.size === sizeTag(size))?.file ?? put(`${key}-${sizeTag(size)}.ktx2`, e.buf, { role: "later", what: TEXINFO[key].source, key, size: sizeTag(size), info: e.info });
            const up = { material: mname, slot, file: fname, texCoord: 0 };
            const tf = plan.slotTf[slot];
            if (tf) up.transform = tf;
            if (slot === "baseColorTexture" && plan.firstFactor) up.baseColorFactor = plan.factor; // the first frame used factor x mean; with the texture the factor goes back
            const ug = plan.room.upgrade_calibration?.[`${key}@${sizeTag(size)}`];
            if (ug != null) up.lightMapIntensity = ug; // calibration that comes with this texture: set it with the swap
            // the glb has no tangents, so three derives them and GLTFLoader flips normalScale.y: do the same
            if (slot === "normalTexture") up.normalScale = [plan.room.normal_scale, -plan.room.normal_scale];
            up.colorSpace = TEXINFO[key].space === "linear" ? "NoColorSpace" : "SRGBColorSpace";
            up.sampler = { wrapS: "RepeatWrapping", wrapT: "RepeatWrapping", minFilter: "LinearMipmapLinearFilter", magFilter: "LinearFilter", flipY: false };
            upgrades.push(up);
        }
    }
    // per-material runtime settings the glTF can't carry
    const materials = {};
    for (const [mname, plan] of Object.entries(materialPlan)) {
        const m = {};
        if (plan.occlusion) m.aoMapIntensity = plan.occlusion.gain;
        if (plan.room.calibration != null) m.lightMapIntensity = plan.room.calibration;
        if (Object.keys(m).length) materials[mname] = m;
    }
    // measurements
    const isPhone = IS_PHONE[tier];
    const firstBytes = files.filter((f) => f.role === "first-frame").reduce((a, f) => a + f.bytes, 0);
    const laterBytes = files.filter((f) => f.role === "later").reduce((a, f) => a + f.bytes, 0);
    const replaced = new Set(upgrades.map((u) => `${u.material}|${u.slot}`));
    const sumGpu = (dev, which) => {
        let tex = 0;
        // an embedded first-frame texture stays bound while any (material, slot) still uses it
        for (const e of files[0].embedded) {
            const stillUsed = Object.entries(materialPlan).some(([m, p]) => Object.entries(p.first).some(([slot, key]) => key === e.key && !replaced.has(`${m}|${slot}`)));
            if (which === "peak" || stillUsed) tex += e.gpu[dev].bytes;
        }
        const lmBig = DEVICES[dev].astc || DEVICES[dev].bptc;
        for (const f of files) {
            if (!f.gpu) continue;
            if (f.requires && !lmBig) continue; // this device never loads it
            if (which !== "peak" && f.file === lmFirst && lmTier !== lmFirst && lmBig) continue; // disposed after the swap
            tex += f.gpu[dev].bytes;
        }
        return tex;
    };
    const gpu = {};
    for (const dev of Object.keys(DEVICES)) gpu[dev] = { steady_textures_mib: MiB(sumGpu(dev, "steady")), peak_textures_mib: MiB(sumGpu(dev, "peak")), geometry_mib: MiB(vertexGpu), steady_total_mib: MiB(sumGpu(dev, "steady") + vertexGpu), peak_total_mib: MiB(sumGpu(dev, "peak") + vertexGpu) };
    const planKey = { high: "high", "mid-desktop": "mid_desktop", "mid-phone": "mid_phone", low: "low" }[tier];
    const tb = TIER_BUDGETS[BUDGET_TIER[tier]];
    const devForBudget = tier === "mid-phone" ? ["phone", "etc2only"] : tier === "low" ? ["phone", "desktop", "etc2only"] : ["desktop", "phone"];
    const worstSteady = Math.max(...devForBudget.map((d) => gpu[d].steady_total_mib));
    const worstPeak = Math.max(...devForBudget.map((d) => gpu[d].peak_total_mib));
    const maxDim = Math.max(...files.flatMap((f) => [f.texture?.width ?? 0, f.texture?.height ?? 0]), ...Object.entries(encoded).filter(([id]) => TABLE[id.split("@")[0]].first && sizeTag(TABLE[id.split("@")[0]].first) === id.split("@")[1]).map(([, e]) => Math.max(e.info.width, e.info.height)));
    const firstTotal = firstBytes + CODE.raw;
    const firstTotalBr = firstBytes - glbBytes.length + br + CODE.brotli;
    const flags = [];
    if (worstSteady > PLAN_GPU_MIB[planKey]) flags.push(`GPU ${worstSteady} MiB > plan ${PLAN_GPU_MIB[planKey]} MiB`);
    if (worstPeak > PLAN_GPU_MIB[planKey]) flags.push(`GPU peak during the swap ${worstPeak} MiB > plan ${PLAN_GPU_MIB[planKey]} MiB`);
    const textureBudget = isPhone === false ? tb.textureMB : isPhone ? tb.textureMBPhone : Math.min(tb.textureMB, tb.textureMBPhone);
    if (worstPeak > textureBudget) flags.push(`GPU ${worstPeak} MiB > TIER_BUDGETS texture ${textureBudget} MB`);
    if (MB(firstTotal) > PLAN_FIRST_MB[planKey]) flags.push(`first frame ${MB(firstTotal)} MB (files + transcoder + loaders, uncompressed) > plan ${PLAN_FIRST_MB[planKey]} MB`);
    if (MB(firstTotal) > tb.firstFrameMB) flags.push(`first frame ${MB(firstTotal)} MB (files + transcoder + loaders, uncompressed) > TIER_BUDGETS.firstFrameMB ${tb.firstFrameMB}`);
    if (maxDim > tb.maxTextureSize) flags.push(`a texture is ${maxDim} px > maxTextureSize ${tb.maxTextureSize}`);
    if (drawCalls > tb.maxDrawCalls) flags.push(`${drawCalls} draw calls > maxDrawCalls ${tb.maxDrawCalls}`);
    if (drawCalls > tb.maxDrawCalls / 2) flags.push(`the static room alone takes ${drawCalls} of the tier's ${tb.maxDrawCalls} draw calls (${Math.round((100 * drawCalls) / tb.maxDrawCalls)}%)`);
    if (triangles > tb.maxTriangles) flags.push(`${triangles} triangles > maxTriangles ${tb.maxTriangles}`);
    const scale = lmSize / atlas.page_size;
    const manifest = {
        schema: 2,
        tier,
        budget_tier: BUDGET_TIER[tier],
        phone: isPhone,
        base_path: BASE,
        bake: { version: BAKE_MAN.version, bake_hash: bakeHash, inputs_hash: BAKE_MAN.inputs_hash, posters: { ...BAKE_MAN.posters, excluded_art: EXCLUDED_ART }, test: TEST },
        load_order: [
            `0. early (intro or gate): KTX2Loader.setTranscoderPath(<self-hosted, versioned>).detectSupport(renderer) and init(); setWorkerLimit(1-2) on phones; MeshoptDecoder.ready`,
            `1. ${glbName} + ${lmFirst}: GLTFLoader (setKTX2Loader, setMeshoptDecoder); add gltf.scene whole; patch every receiver (lightmap-material.mjs, materials below); first frame`,
            ...(lmTier !== lmFirst || lmDyn || upgrades.length
                ? [
                      `2. only with ${LM_REQUIRES.any_of.join(" or ")}: ${[lmTier !== lmFirst ? lmTier : null, lmDyn].filter(Boolean).join(" + ")}: swap material.lightMap${lmDyn ? ", set uLmDyn and define LM_DYN" : ""}; dispose ${lmFirst} after every receiver swapped`,
                      `3. at idle, after the zones: the upgrades below, each file loaded once and clone()d per transform (shared Source, one upload); set texture, transform, colorSpace, sampler, and the factor / normalScale / lightMapIntensity given; dispose an embedded texture once no material slot uses it`,
                  ]
                : ["(Low: nothing more)"]),
        ],
        files,
        glb: {
            file: glbName,
            bytes: glbBytes.length,
            gzip_bytes: gz,
            brotli_bytes: br,
            triangles,
            draw_calls: drawCalls,
            nodes: Object.keys(perNode).length,
            materials: Object.keys(materialPlan).length,
            vertex_gpu_mib: MiB(vertexGpu),
            space: "world space (transforms applied at export), glTF Y-up, metres",
            quantisation: { extension: "KHR_mesh_quantization + EXT_meshopt_compression", volume: "one for the whole scene: every node carries the same dequantising transform", translation: qT, scale: qS, note: "add gltf.scene (or keep each node's matrix): moving a bare geometry into another object drops the dequantisation" },
            texcoords: { TEXCOORD_0: "uv: detail, only on primitives whose material samples a texture (metre UVs normalised per material, the affine folded into its KHR_texture_transform)", TEXCOORD_1: "uv1: LightUV, the bake's atlas (one page, every receiver)" },
            nodes_kept: KEEP_NODES,
            merge: mergeReport,
            posters: { paste_order: postersOrder, draw: "transparent (alphaMode BLEND: GLTFLoader turns depthWrite off), renderOrder 1 as Shell.tsx, triangles in index order = paste order (later placements on top)" },
            names: "shell.wall-front, shell.shutter.metal and shell.posters are their own nodes (the front-wall cut-away hides the first two together; the posters are clickable). Every other receiver is merged by material into room.merged.<materials> nodes whose extras.room.parts list each part: name, the live meshes it replaces (export name, live scene path, PartBuilder part) and world bounds (Y-up, metres). three's GLTFLoader sanitises object names (shell.posters becomes object.name 'shellposters'): use object.userData.name; the extras are object.userData.room",
        },
        lightmap: {
            texcoord: 1,
            sampler: { minFilter: "LinearFilter", magFilter: "LinearFilter", generateMipmaps: false, colorSpace: "NoColorSpace", flipY: false, channel: 1 },
            first_frame: lmFirst,
            rest: lmTier,
            dyn: lmDyn,
            requires: lmTier !== lmFirst || lmDyn ? LM_REQUIRES : null,
            encoding: { curve: enc.curve, E0: enc.E0, Emax: enc.Emax, K: enc.K, decode_glsl: enc.decode_glsl, transfer: "linear-tagged 8-bit codes (decode in the shader, never as sRGB)", orientation: enc.orientation },
            layers: { rest: "RGB irradiance of every light at rest gain (the approved look)", dyn: lmDyn ? { R: "L1: tube 3 alone (channel 1, the failing tube), luminance", G: "L2: the pendant alone (channel 2), luminance", B: "L3: the wall screen alone in WHITE (channel 3) + its bias strip, luminance" } : "none on this tier: the flicker shows on the emitter meshes only, bounce light stays at rest" },
            constants: { c1: BAKE_MAN.constants.c1, c2: BAKE_MAN.constants.c2, c3rest: BAKE_MAN.constants.c3rest },
            formula: lmDyn ? "E = dec(rest) + (g1-1)*dec(dyn).r*c1 + (g2-1)*dec(dyn).g*c2 + dec(dyn).b*(c3 - c3rest); irradiance = max(E, 0) * PI" : "E = dec(rest); irradiance = E * PI",
            runtime: { g1: "failingTube(t) in [0.38, 1]", g2: "pendant(t) in about [0.68, 1.05]", c3: "screenGlow.color / luma(screenGlow.color) * screenGlow.level (luminance-normalised; == c3rest at rest)" },
            shader: "scripts/room/bake/lightmap-material.mjs (patchReceiver): the receiver is lit by the lightmap ALONE (the site's hemisphere, point lights and scene.environment irradiance are dropped on receivers; IBL specular only with LM_KEEP_IBL_SPECULAR, for the reflection-probe stage), with Cycles' dielectric energy conservation (computeMultiscattering at the view angle) and aoMap as a gain (ao = texel.r * aoMapIntensity). Replace '#include <lights_fragment_maps>' and '#include <aomap_fragment>' whole at onBeforeCompile (a replace inside an include does nothing: they are not expanded yet); customProgramCacheKey per LM_DYN variant",
            texel_density_per_m: Object.fromEntries(Object.entries(atlas.texels_per_m_achieved_at_4096).map(([k, v]) => [k, +(v * scale).toFixed(1)])),
            texel_density_note: `classes A/B/C/D at this tier's ${lmSize} px page (${atlas.page_size} px: A ${atlas.texels_per_m_achieved_at_4096.A}); ${(atlas.uv_coverage * 100).toFixed(1)}% of the page covered, ${atlas.islands} islands, 8 px gutters and every island at least ${atlas.min_island_width?.px_at_4096_nominal ?? "?"} px wide at 4096`,
        },
        materials,
        upgrades,
        measurements: {
            download_mb: {
                first_frame_files: MB(firstBytes),
                runtime_code: MB(CODE.raw),
                first_frame_total: MB(firstTotal),
                first_frame_total_if_brotli: MB(firstTotalBr),
                later: MB(laterBytes),
                total_files: MB(firstBytes + laterBytes),
            },
            runtime_code: CODE,
            gpu_mib: gpu,
            devices: Object.fromEntries(Object.entries(DEVICES).map(([d, v]) => [d, v.label])),
            triangles,
            draw_calls: drawCalls,
            max_texture_px: maxDim,
        },
        budgets: {
            plan_static_room_gpu_mib: PLAN_GPU_MIB[planKey],
            plan_first_frame_mb: PLAN_FIRST_MB[planKey],
            tier_budgets: { ...tb, textureMB_for_this_tier: textureBudget },
            gpu_checked_on: devForBudget,
            first_frame_checked: "files + Basis transcoder (js + wasm) + loaders' minified code, uncompressed (whether Vercel compresses .glb and .wasm is unverified)",
            flags,
        },
        notes: [
            "MB = 10^6 bytes (downloads), MiB = 2^20 bytes (GPU, as textureBudgetBytes)",
            "GPU bytes follow three 0.185 KTX2Loader's format priority per device class; geometry = the decoded vertex (4-byte aligned) and index buffers",
            "the static room's share only: the room's code, HUD, covers, stock and the live-lit pieces are not counted here",
            "serve " + BASE + "* with Cache-Control: public, max-age=31536000, immutable (every name is content-hashed); import this manifest at build time (it is deterministic) rather than fetching it from a fixed URL",
        ],
    };
    const body = JSON.stringify(manifest, null, 1);
    manifests[tier] = body;
    report.manifests[tier] = { file: `manifest.${tier}.json`, sha256_10: sha(Buffer.from(body)) };
    report.tiers[tier] = { files: files.map((f) => ({ file: f.file, bytes: f.bytes, role: f.role })), measurements: manifest.measurements, budgets: manifest.budgets, upgrades: upgrades.length };
    log(`${tier}: first ${MB(firstBytes)} MB (+ code ${MB(CODE.raw)} = ${MB(firstTotal)}), later ${MB(laterBytes)} MB; GPU steady ${devForBudget.map((d) => `${d} ${gpu[d].steady_total_mib}`).join(" / ")} MiB; ${flags.length ? "FLAGS: " + flags.join("; ") : "within budgets"}`);
}

// ── 5. Write: a temporary sibling, renamed into place when complete ─────────────────────────
const tmp = join(OUT, `.site-tmp-${process.pid}`);
rmSync(tmp, { recursive: true, force: true });
mkdirSync(tmp, { recursive: true });
for (const [name, buf] of site) writeFileSync(join(tmp, name), buf);
for (const [tier, body] of Object.entries(manifests)) writeFileSync(join(tmp, `manifest.${tier}.json`), body);
const final = join(OUT, "site");
rmSync(final, { recursive: true, force: true });
renameSync(tmp, final);
for (const legacy of TIERS) rmSync(join(OUT, legacy), { recursive: true, force: true }); // the per-tier layout of the first pack
report.site = { dir: final.replace(REPO + "/", ""), files: site.size, bytes: [...site.values()].reduce((a, b) => a + b.length, 0) };
report.glb = { posters_paste_order: postersOrder, file: glbName, bytes: glbBytes.length, gzip_bytes: gz, brotli_bytes: br, triangles, draw_calls: drawCalls, vertex_gpu_mib: MiB(vertexGpu), merge: mergeReport, nodes: perNode, export_triangles: EXPORT_REPORT.triangles, uv_normalised: uvNorm, dropped_attributes: dropped };
report.textures = Object.fromEntries(Object.entries(encoded).map(([id, e]) => [id, { bytes: e.bytes, width: e.info.width, height: e.info.height, levels: e.info.levels, codec: e.info.codec, alpha: e.info.hasAlpha, args: e.args, source: e.source }]));
report.lightmaps = Object.fromEntries(Object.entries(LM).map(([id, l]) => [id, { bytes: l.bytes, ...l.info }]));
report.means_for_absent_textures = means;
report.spec_deviations = SPEC_DEVIATIONS;
report.codec_overrides = CODEC;
report.excluded_art = EXCLUDED_ART;
report.runtime_code = CODE;
report.seconds = +((Date.now() - T0) / 1000).toFixed(1);
writeFileSync(join(OUT, "pack-report.json"), JSON.stringify(report, null, 1));
log(`done: ${final} (${site.size} files, ${MB(report.site.bytes)} MB)`);
