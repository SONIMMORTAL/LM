#!/usr/bin/env node
// Copies the packed bake (pack_baked.mjs's out/site/) into the site, and writes the typed
// manifests the runtime imports at build time.
//
//   node scripts/room/bake/sync-site.mjs [--from local-assets/room/blender/bake/out/site] [--check]
//
// - public/room/bake/: the glb and every KTX2 any manifest references, flat, names unchanged
//   (content-addressed: <key>-<size>.<sha256 first 10 hex>.<ext>). Stale hashed files are removed.
// - public/room/basis/<three version>/: KTX2Loader's Basis transcoder, from node_modules/three.
// - src/lib/room/bake/first-frame.generated.ts: the two first-frame names (the gate's prefetch
//   imports only these, so the manifests stay out of the main bundle).
// - src/lib/room/bake/manifests.generated.ts: the four manifests, trimmed to what the runtime
//   reads, plus every glb node's parts and bounds; written compactly (it counts toward Low's
//   first-frame budget).
// - src/lib/room/bake/budgets.generated.ts: each tier's measurements and budgets (tests only).
//
// Node built-ins only. Never writes into the --from folder. --check changes nothing and exits 1
// if anything would change. Running it twice in a row prints "copied 0, removed 0".
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const TIERS = ["low", "mid-phone", "mid-desktop", "high"];
const HASHED = /^[a-z0-9-]+\.([0-9a-f]{10})\.(glb|ktx2)$/;
const SEMVER = /^\d+\.\d+\.\d+$/;
const BAKE_DIR = path.join(ROOT, "public/room/bake");
const BASIS_ROOT = path.join(ROOT, "public/room/basis");
const GEN_DIR = path.join(ROOT, "src/lib/room/bake");
const BASIS_FILES = ["basis_transcoder.js", "basis_transcoder.wasm"];

function args(argv) {
    const out = { from: "local-assets/room/blender/bake/out/site", check: false };
    for (let i = 0; i < argv.length; i++) {
        if (argv[i] === "--check") out.check = true;
        else if (argv[i] === "--from") out.from = argv[++i];
        else throw new Error(`unknown argument ${argv[i]}`);
    }
    out.from = path.resolve(ROOT, out.from);
    return out;
}

const fail = (message) => {
    console.error(`sync-site: ${message}`);
    process.exit(2);
};

/** JSON with sorted keys, for comparing the shared fields */
function canonical(value) {
    if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
    if (value && typeof value === "object") {
        return `{${Object.keys(value)
            .sort()
            .map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`)
            .join(",")}}`;
    }
    return JSON.stringify(value);
}

const sha10 = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex").slice(0, 10);
const same = (a, b) => a.length === b.length && a.equals(b);
const readIf = (file) => (fs.existsSync(file) ? fs.readFileSync(file) : null);
const get = (obj, dotted) => dotted.split(".").reduce((o, k) => (o == null ? undefined : o[k]), obj);

/** The GLB's JSON chunk */
function glbJson(bytes) {
    if (bytes.readUInt32LE(0) !== 0x46546c67) throw new Error("not a GLB");
    const length = bytes.readUInt32LE(12);
    if (bytes.readUInt32LE(16) !== 0x4e4f534a) throw new Error("GLB's first chunk is not JSON");
    return JSON.parse(bytes.subarray(20, 20 + length).toString("utf8"));
}

const round4 = (v) => Math.round(v * 1e4) / 1e4;

/**
 * World bounds of a kept node (they carry no extras bounds): its primitives' POSITION min/max,
 * dequantised (normalized SHORT / 32767) through the node's translation and scale.
 */
function nodeBounds(gltf, node) {
    const mesh = gltf.meshes[node.mesh];
    const t = node.translation ?? [0, 0, 0];
    const s = node.scale ?? [1, 1, 1];
    if (node.rotation && node.rotation.some((v, i) => v !== (i === 3 ? 1 : 0))) throw new Error(`${node.name}: rotated node, bounds not supported`);
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (const p of mesh.primitives) {
        const a = gltf.accessors[p.attributes.POSITION];
        const unit = !a.normalized ? 1 : a.componentType === 5122 ? 32767 : a.componentType === 5120 ? 127 : a.componentType === 5123 ? 65535 : a.componentType === 5121 ? 255 : 1;
        for (let i = 0; i < 3; i++) {
            const lo = t[i] + s[i] * Math.max(-1, a.min[i] / unit);
            const hi = t[i] + s[i] * Math.max(-1, a.max[i] / unit);
            min[i] = Math.min(min[i], lo, hi);
            max[i] = Math.max(max[i], lo, hi);
        }
    }
    return { min: min.map(round4), max: max.map(round4) };
}

function partsOf(gltf) {
    const parts = [];
    for (const node of gltf.nodes) {
        const room = node.extras?.room;
        if (!room) continue;
        if (Array.isArray(room.parts)) {
            for (const part of room.parts) {
                if (!part.bounds) throw new Error(`${node.name} / ${part.name}: no bounds`);
                parts.push({
                    node: node.name,
                    name: part.name,
                    replaces: part.replaces.map((r) => r.export_name),
                    min: part.bounds.min,
                    max: part.bounds.max,
                });
            }
        } else if (Array.isArray(room.replaces)) {
            const { min, max } = nodeBounds(gltf, node);
            parts.push({ node: node.name, name: node.name, replaces: room.replaces.map((r) => r.export_name), min, max });
        }
    }
    return parts;
}

function sharedOf(m, gltf) {
    const L = m.lightmap;
    return {
        version: m.bake.version,
        bakeHash: m.bake.bake_hash,
        glb: { file: m.glb.file, bytes: m.glb.bytes, triangles: m.glb.triangles, drawCalls: m.glb.draw_calls },
        firstLightmap: L.first_frame,
        encoding: { E0: L.encoding.E0, Emax: L.encoding.Emax, K: L.encoding.K },
        constants: { c1: L.constants.c1, c2: L.constants.c2, c3rest: L.constants.c3rest },
        materials: m.materials,
        posters: { atlasVersion: m.bake.posters.atlas_version, placements: m.glb.posters.paste_order.placements_seen },
        kept: m.glb.nodes_kept,
        parts: partsOf(gltf),
    };
}

function upgradeOf(u) {
    const out = { material: u.material, slot: u.slot, file: u.file, texCoord: u.texCoord };
    if (u.transform) out.transform = { scale: u.transform.scale, offset: u.transform.offset };
    out.colorSpace = u.colorSpace;
    out.sampler = { wrapS: u.sampler.wrapS, wrapT: u.sampler.wrapT, minFilter: u.sampler.minFilter, magFilter: u.sampler.magFilter, flipY: u.sampler.flipY };
    if (u.baseColorFactor) out.baseColorFactor = u.baseColorFactor;
    if (u.normalScale) out.normalScale = u.normalScale;
    if (u.lightMapIntensity != null) out.lightMapIntensity = u.lightMapIntensity;
    return out;
}

function tierOf(m) {
    const meas = m.measurements;
    const dl = meas.download_mb;
    const code = meas.runtime_code;
    const tb = m.budgets.tier_budgets;
    const gpu = {};
    for (const [cls, g] of Object.entries(meas.gpu_mib)) gpu[cls] = { steady: g.steady_textures_mib, peak: g.peak_textures_mib };
    const geometryMiB = Object.values(meas.gpu_mib)[0]?.geometry_mib ?? 0;
    return {
        key: m.tier,
        tier: m.budget_tier,
        phone: m.phone ?? null,
        lightmap: { rest: m.lightmap.rest, dyn: m.lightmap.dyn ?? null, requiresAnyOf: m.lightmap.requires?.any_of ?? null },
        upgrades: m.upgrades.map(upgradeOf),
        files: m.files.map((f) => ({ file: f.file, bytes: f.bytes, role: f.role })),
        budget: {
            firstFrameFilesMB: dl.first_frame_files,
            runtimeCodeMB: dl.runtime_code,
            firstFrameTotalMB: dl.first_frame_total,
            firstFrameIfBrotliMB: dl.first_frame_total_if_brotli,
            laterMB: dl.later,
            runtimeCodeBytes: {
                transcoderJs: code.transcoder["basis_transcoder.js"].raw,
                transcoderWasm: code.transcoder["basis_transcoder.wasm"].raw,
                loaders: code.loaders.raw,
            },
            gpuMiB: gpu,
            geometryMiB,
            gpuCheckedOn: m.budgets.gpu_checked_on,
            maxTexturePx: meas.max_texture_px,
            drawCalls: meas.draw_calls,
            triangles: meas.triangles,
            planStaticRoomGpuMiB: m.budgets.plan_static_room_gpu_mib,
            planFirstFrameMB: m.budgets.plan_first_frame_mb,
            tierBudgets: {
                textureMB: tb.textureMB,
                textureMBPhone: tb.textureMBPhone,
                maxTextureSize: tb.maxTextureSize,
                firstFrameMB: tb.firstFrameMB,
                maxDrawCalls: tb.maxDrawCalls,
                maxTriangles: tb.maxTriangles,
            },
        },
    };
}

const HEADER = (from, shared) => `// GENERATED by scripts/room/bake/sync-site.mjs from ${path.relative(ROOT, from)}
// (bake v${shared.version}, hash ${shared.bakeHash}). Do not edit: re-run the script after a re-pack.
`;

function writeGenerated(from, shared, tiers, threeVersion) {
    const firstBytes = tiers.low.files.filter((f) => f.role === "first-frame").reduce((sum, f) => sum + f.bytes, 0);
    const base = "/room/bake/";
    const basis = `/room/basis/${threeVersion}/`;
    const firstFrame = `${HEADER(from, shared)}
/** Where the packed bake is served (public/room/bake/, immutable: every name is a content hash) */
export const BAKE_BASE = ${JSON.stringify(base)};
/** KTX2Loader's Basis transcoder, self-hosted under three's version */
export const BASIS_PATH = ${JSON.stringify(basis)};
/** The first frame's two files, the same for every tier (the gate prefetches them) */
export const BAKE_FIRST_GLB = ${JSON.stringify(shared.glb.file)};
export const BAKE_FIRST_LIGHTMAP = ${JSON.stringify(shared.firstLightmap)};
/** Their bytes together (the prefetch's progress, for the room's slow-link check) */
export const BAKE_FIRST_BYTES = ${firstBytes};
`;
    const manifests = `${HEADER(from, shared)}
import type { BakeManifestKey, BakePart, BakeSampler, BakeShared, BakeSlot, BakeTierManifest, BakeUpgrade } from "./types.ts";

export { BAKE_BASE, BASIS_PATH } from "./first-frame.generated.ts";

${compactManifests(shared, tiers)}
`;
    const budgets = `${HEADER(from, shared)}
// The pack's measurements and budgets per tier: for the tests only (the runtime never imports it).

import type { BakeManifestKey, BakeTierBudget } from "./types.ts";

export const BAKE_BUDGETS: Record<BakeManifestKey, BakeTierBudget> = ${JSON.stringify(Object.fromEntries(Object.entries(tiers).map(([k, t]) => [k, t.budget])), null, 2)};
`;
    return [
        [path.join(GEN_DIR, "first-frame.generated.ts"), Buffer.from(firstFrame)],
        [path.join(GEN_DIR, "manifests.generated.ts"), Buffer.from(manifests)],
        [path.join(GEN_DIR, "budgets.generated.ts"), Buffer.from(budgets)],
    ];
}

/**
 * The manifests module, compact: it ships in the room's chunk and counts toward Low's first-frame
 * budget. Every file name, sampler and upgrade is written once and the tiers point at them (by
 * index); a part that replaces only itself leaves its list out. Builds exactly the objects the
 * plain JSON would (the tests read them).
 */
function compactManifests(shared, tiers) {
    const j = (v) => JSON.stringify(v);
    const names = [];
    const bytes = [];
    const nameIndex = (file, size) => {
        let i = names.indexOf(file);
        if (i < 0) {
            i = names.push(file) - 1;
            bytes.push(size);
        } else if (size !== undefined && bytes[i] !== size) throw new Error(`${file}: two sizes`);
        return i;
    };
    for (const t of Object.values(tiers)) for (const f of t.files) nameIndex(f.file, f.bytes);
    const samplers = [];
    const upgrades = [];
    const upgradeIndex = (u) => {
        const { material, slot, file, texCoord, colorSpace, sampler, ...extra } = u;
        let s = samplers.indexOf(j(sampler));
        if (s < 0) s = samplers.push(j(sampler)) - 1;
        const fi = nameIndex(file);
        if (bytes[fi] === undefined) throw new Error(`${file}: an upgrade outside the files`);
        const call = `u(${j(material)},${j(slot)},${fi},${texCoord},${j(colorSpace)},${s}${Object.keys(extra).length ? `,${j(extra)}` : ""})`;
        let i = upgrades.indexOf(call);
        if (i < 0) i = upgrades.push(call) - 1;
        return i;
    };
    const roles = new Set();
    const tierText = Object.entries(tiers).map(([key, t]) => {
        for (const f of t.files) roles.add(f.role);
        const files = t.files.map((f) => `[${nameIndex(f.file)},${j(f.role)}]`).join(",");
        const ups = t.upgrades.map((u) => `U[${upgradeIndex(u)}]`).join(",");
        return `  ${j(key)}: { key: ${j(t.key)}, tier: ${j(t.tier)}, phone: ${j(t.phone)}, lightmap: ${j(t.lightmap)}, upgrades: [${ups}], files: files([${files}]) }`;
    });
    for (const role of roles) if (role !== "first-frame" && role !== "later") throw new Error(`unknown file role ${role}`);
    const parts = shared.parts.map((part) => {
        const own = part.replaces.length === 1 && part.replaces[0] === part.name;
        return `  p(${j(part.node)},${j(part.name)},${j(part.min)},${j(part.max)}${own ? "" : `,${j(part.replaces)}`})`;
    });
    const rest = { ...shared };
    delete rest.parts;
    return `/** Every packed file the tiers name, and its bytes */
const N: string[] = ${j(names)};
const B: number[] = ${j(bytes)};
const S: BakeSampler[] = [${samplers.join(",")}];
const files = (list: Array<[number, "first-frame" | "later"]>): BakeTierManifest["files"] => list.map(([i, role]) => ({ file: N[i], bytes: B[i], role }));
const u = (material: string, slot: BakeSlot, file: number, texCoord: number, colorSpace: BakeUpgrade["colorSpace"], sampler: number, extra?: Partial<BakeUpgrade>): BakeUpgrade => ({ material, slot, file: N[file], texCoord, colorSpace, sampler: S[sampler], ...extra });
const p = (node: string, name: string, min: BakePart["min"], max: BakePart["max"], replaces: string[] = [name]): BakePart => ({ node, name, replaces, min, max });
const U: BakeUpgrade[] = [
${upgrades.map((c) => `  ${c}`).join(",\n")},
];

export const BAKE_SHARED: BakeShared = { ...${j(rest)}, parts: [
${parts.join(",\n")},
] };

export const BAKE_TIERS: Record<BakeManifestKey, BakeTierManifest> = {
${tierText.join(",\n")},
};`;
}

function main() {
    const opts = args(process.argv.slice(2));
    if (!fs.existsSync(opts.from)) fail(`no packed bake at ${opts.from}`);

    // 1. the four manifests
    const manifests = {};
    for (const t of TIERS) {
        const file = path.join(opts.from, `manifest.${t}.json`);
        if (!fs.existsSync(file)) fail(`missing ${file}`);
        manifests[t] = JSON.parse(fs.readFileSync(file, "utf8"));
        if (manifests[t].tier !== t) fail(`${file} says tier ${manifests[t].tier}`);
    }

    // 2. the fields the runtime reads once for every tier must be the same in all four
    const SHARED = ["base_path", "bake.version", "bake.bake_hash", "bake.posters", "glb.file", "glb.bytes", "glb.triangles", "glb.draw_calls", "glb.posters", "glb.nodes_kept", "lightmap.first_frame", "lightmap.encoding", "lightmap.constants", "materials"];
    for (const key of SHARED) {
        const ref = canonical(get(manifests.low, key));
        for (const t of TIERS) if (canonical(get(manifests[t], key)) !== ref) fail(`${key} differs between low and ${t}`);
    }
    if (manifests.low.base_path !== "/room/bake/") fail(`base_path is ${manifests.low.base_path}, expected /room/bake/`);

    // 3. the referenced files exist and their bytes match the hash in their names
    const referenced = new Set([manifests.low.glb.file]);
    for (const t of TIERS) for (const f of manifests[t].files) referenced.add(f.file);
    const sources = new Map();
    for (const name of [...referenced].sort()) {
        const match = HASHED.exec(name);
        if (!match) fail(`${name} is not a content-addressed name`);
        const file = path.join(opts.from, name);
        if (!fs.existsSync(file)) fail(`missing ${file}`);
        const bytes = fs.readFileSync(file);
        if (sha10(bytes) !== match[1]) fail(`${name}: sha256 starts ${sha10(bytes)}, not ${match[1]}`);
        sources.set(name, bytes);
    }

    const changes = [];
    let copied = 0;
    let removed = 0;
    let unchanged = 0;
    let bytesCopied = 0;
    let bytesHeld = 0;

    // 4. copy what is missing or different
    for (const [name, bytes] of sources) {
        const dest = path.join(BAKE_DIR, name);
        bytesHeld += bytes.length;
        const have = readIf(dest);
        if (have && same(have, bytes)) {
            unchanged++;
            continue;
        }
        changes.push(`copy ${name}`);
        copied++;
        bytesCopied += bytes.length;
        if (!opts.check) {
            fs.mkdirSync(BAKE_DIR, { recursive: true });
            fs.writeFileSync(dest, bytes);
        }
    }

    // 5. remove stale hashed files; leave anything else (with a warning)
    if (fs.existsSync(BAKE_DIR)) {
        for (const name of fs.readdirSync(BAKE_DIR).sort()) {
            if (sources.has(name)) continue;
            if (HASHED.test(name)) {
                changes.push(`remove ${name}`);
                removed++;
                if (!opts.check) fs.rmSync(path.join(BAKE_DIR, name));
            } else console.warn(`sync-site: leaving public/room/bake/${name} (not a packed file)`);
        }
    }

    // 6. the transcoder, under three's version
    const threePkg = JSON.parse(fs.readFileSync(path.join(ROOT, "node_modules/three/package.json"), "utf8"));
    const version = threePkg.version;
    if (!SEMVER.test(version)) fail(`three's version ${version} is not x.y.z`);
    const basisDir = path.join(BASIS_ROOT, version);
    for (const name of BASIS_FILES) {
        const bytes = fs.readFileSync(path.join(ROOT, "node_modules/three/examples/jsm/libs/basis", name));
        const dest = path.join(basisDir, name);
        const have = readIf(dest);
        if (have && same(have, bytes)) {
            unchanged++;
            continue;
        }
        changes.push(`copy basis/${version}/${name}`);
        copied++;
        bytesCopied += bytes.length;
        if (!opts.check) {
            fs.mkdirSync(basisDir, { recursive: true });
            fs.writeFileSync(dest, bytes);
        }
    }
    if (fs.existsSync(BASIS_ROOT)) {
        for (const name of fs.readdirSync(BASIS_ROOT)) {
            if (name === version || !SEMVER.test(name)) continue;
            changes.push(`remove basis/${name}/`);
            removed++;
            if (!opts.check) fs.rmSync(path.join(BASIS_ROOT, name), { recursive: true });
        }
    }

    // 7-8. the generated modules
    const gltf = glbJson(sources.get(manifests.low.glb.file));
    const shared = sharedOf(manifests.low, gltf);
    const tiers = Object.fromEntries(TIERS.map((t) => [t, tierOf(manifests[t])]));
    for (const [file, text] of writeGenerated(opts.from, shared, tiers, version)) {
        const have = readIf(file);
        if (have && same(have, text)) {
            unchanged++;
            continue;
        }
        changes.push(`write ${path.relative(ROOT, file)}`);
        if (!opts.check) {
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.writeFileSync(file, text);
        }
    }

    // 9. report
    const mb = (b) => (b / 1e6).toFixed(3);
    console.log(
        `sync-site${opts.check ? " --check" : ""}: bake v${shared.version} ${shared.bakeHash}, ${sources.size} files (${mb(bytesHeld)} MB), ` +
            `three ${version}: copied ${copied} (${mb(bytesCopied)} MB), removed ${removed}, unchanged ${unchanged}`,
    );
    for (const c of changes) console.log(`  ${opts.check ? "would " : ""}${c}`);
    if (opts.check && changes.length) process.exit(1);
}

main();
