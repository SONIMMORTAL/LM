#!/usr/bin/env node
// The cashier's light probes: what the room's own light is at his chest, on a grid over the floor,
// so he can pick up its colour, its direction and its level where he stands. Baked in Blender from
// a COPY of the room's scene, packed into one generated module. No texture, no file to fetch.
//
//   node scripts/room/cashier/probes.mjs --work <folder> [--samples 1024] [--picture <file.png>] [--reuse]
//   node scripts/room/cashier/probes.mjs --check [--work <folder>]
//
// Reads (git-ignored, this machine only):
//   local-assets/room/blender/room.blend                 the room's scene (never opened: cloned into --work)
//   local-assets/room/blender/bake/bake-spec.json        the room bake's settings (read by bake-probes.py)
//   local-assets/room/blender/bake/v<N>/bake-manifest.json   the room bake these probes belong to
// Writes:
//   src/lib/room/cashier/probes.generated.ts             the grid and 9,072 bytes of light, base64
//   <work>/probes-raw.json, <work>/probes-raw.meta.json, <work>/blender.log     (scratch, kept for --reuse and --check)
//
// --work is required to bake: room.blend is cloned into it, Blender (headless, factory startup) runs
// bake-probes.py on the clone, nothing is saved in Blender, and the clone is deleted afterwards. The
// folder must be outside the repo. --reuse skips Blender when the folder already holds a bake of
// this very scene with this very script (to redraw the picture, or to pack again).
//
// --check runs no Blender: it compares the module with the room bake it must belong to, with the
// scene and the script it was baked from, and, when --work still holds that bake, byte for byte.
//
// What a probe is: a 2 cm white cube no ray can see, 1.0 m up. Cycles bakes DIFFUSE direct +
// indirect onto its six faces: E, "what a white wall facing that way would show", the quantity the
// room's lightmaps store. Four layers, as the lightmap has them: rest (RGB), and the luminance of
// L1 (the failing tube over the rack), L2 (the pendant), L3 (the wall screen), so the runtime adds
// them up with the room's live gains exactly as the walls do:
//   E = rest + (uG1 - 1) * L1 * c1 + (uG2 - 1) * L2 * c2 + L3 * (uC3 - uC3rest)
// (c1, c2, c3rest: BAKE_SHARED.constants; the gains: scene/Lights.tsx).
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "../../..");
const repo = createRequire(join(REPO, "package.json"));
const BLENDER = process.env.BLENDER ?? "/Applications/Blender 5.2.app/Contents/MacOS/Blender";
const ROOM_DIR = join(REPO, "local-assets/room/blender");
const ROOM_BLEND = join(ROOM_DIR, "room.blend");
const BAKE_SCRIPT = join(HERE, "bake-probes.py");
const LAYER_RIG = join(REPO, "scripts/room/bake/bake_layers.py");
const ROOM_MANIFESTS = join(REPO, "src/lib/room/bake/manifests.generated.ts");
const MODULE = join(REPO, "src/lib/room/cashier/probes.generated.ts");

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const CHECK = flag("--check");
const REUSE = flag("--reuse");
const WORK = option("--work") ? resolve(option("--work")) : null;
const PICTURE = option("--picture") ? resolve(option("--picture")) : null;
const SAMPLES = Number(option("--samples") ?? 1024);

const fail = (message) => {
    console.error(`cashier probes: ${message}`);
    process.exit(1);
};
const log = (...parts) => console.log("[probes]", ...parts);
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const shaOf = (path) => sha(readFileSync(path));

// ── What the grid is (the plan's, and what the runtime reads) ──────────────────────────────
const GRID = { origin: [-4.25, -3.25], step: 0.5, nx: 18, nz: 14, height: 1.0 };
const N = GRID.nx * GRID.nz;
/** Faces in this order, three.js axes */
const FACES = ["+x", "-x", "+y", "-y", "+z", "-z"];
const NORMALS = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
/** Bytes a probe: six faces of rest r, g, b, then six of L1, six of L2, six of L3 */
const STRIDE = 36;
/**
 * The largest E a byte holds: byte = round(255 * sqrt(E / EMAX)). 8, not the plan's 4: one metre in
 * front of the television its light alone is over 4 on the faces that look at it (measured: 4.3 and
 * 7.0 at the two probes nearest where he stands to watch it). At 8 a step is 3 % at E 0.5.
 */
const EMAX = 8;
const LUMA = [0.2126, 0.7152, 0.0722];
const lum = (c) => c[0] * LUMA[0] + c[1] * LUMA[1] + c[2] * LUMA[2];
/** A probe inside furniture reads black on all six faces: its mean E is under this… */
const INSIDE_BELOW = 0.004;
/** …and no probe in the open may be under this (measured: the dimmest, behind the television, is 0.033). Between the two, someone must look */
const OPEN_ABOVE = 0.02;
/** His radius: furniture grown by this is where his middle cannot be */
const RADIUS = 0.22;
/**
 * The furniture's footprints, metres (x from, x to, z from, z to), measured from the Blender scene
 * (the plan's table). Used to say where a black or an over-bright probe is, and for the picture
 */
const FURNITURE = [
    ["counter", -4.5, -2.35, 1.3, 1.95],
    ["counter return", -2.9, -2.35, 0.3, 1.3],
    ["rack", -4.5, -3.63, -3.5, 0.32],
    ["accessory wall", -3.32, -1.78, -3.5, -3.18],
    ["stereo", -1.2, 1.2, -3.5, -2.87],
    ["TV and DVD tower", 2.75, 3.99, -3.4, -2.46],
    ["pallet and crate", 2.68, 4.12, -0.07, 1.27],
    ["coffee table", -0.62, 0.62, -0.12, 0.52],
    ["couch", -1.05, 1.05, 0.96, 1.85],
    ["boxes", 3.7, 4.4, 1.5, 2.1],
    ["shelving", 3.13, 4.37, 2.98, 3.48],
    ["boxes", -2.5, -1.8, 2.85, 3.45],
];
/** Where the plan stands him (x, z): printed and drawn, nothing more (the runtime has its own table) */
const PLACES = [
    ["stand post", -3.25, 0.81],
    ["room post", -2.85, -0.62],
    ["aisle", -1.6, -1.05],
    ["stereo stop", 0.85, -2.25],
    ["TV stop", 2.3, -1.45],
    ["crate stop", 3.35, -0.5],
    ["right of the table", 1.05, -0.5],
    ["couch seat", 0.55, 1.0],
];

// ── The room bake these belong to ──────────────────────────────────────────────────────────
const roomManifests = readFileSync(ROOM_MANIFESTS, "utf8");
const shared = /"version":(\d+),"bakeHash":"([0-9a-f]+)"/.exec(roomManifests) ?? fail(`no bake version and hash in ${ROOM_MANIFESTS}`);
const BAKE_VERSION = Number(shared[1]);
const BAKE_HASH = shared[2];
const sharedConstants = JSON.parse((/"constants":(\{[^}]*\})/.exec(roomManifests) ?? fail(`no constants in ${ROOM_MANIFESTS}`))[1]);
const BAKE_MANIFEST = join(ROOM_DIR, `bake/v${BAKE_VERSION}/bake-manifest.json`);
for (const path of [ROOM_BLEND, BAKE_MANIFEST, join(ROOM_DIR, "bake/bake-spec.json")]) {
    if (!existsSync(path)) fail(`${path} is missing (local-assets is not in git: this script only runs where the room's scene is)`);
}
{
    const local = JSON.parse(readFileSync(BAKE_MANIFEST, "utf8"));
    if (local.bake_hash !== BAKE_HASH) fail(`the site's room bake is ${BAKE_HASH} and ${relative(REPO, BAKE_MANIFEST)} is ${local.bake_hash}: sync the room first`);
    if (statSync(ROOM_BLEND).mtimeMs > statSync(BAKE_MANIFEST).mtimeMs) log(`WARNING: room.blend is newer than the v${BAKE_VERSION} bake: the probes would not match the walls. Re-bake the room first`);
}
const sourcesNow = () => ({ "room.blend": shaOf(ROOM_BLEND), "bake-probes.py": shaOf(BAKE_SCRIPT), "bake_layers.py": shaOf(LAYER_RIG) });

// ── --check ────────────────────────────────────────────────────────────────────────────────
if (CHECK) {
    if (!existsSync(MODULE)) fail("--check: probes.generated.ts is missing");
    const text = readFileSync(MODULE, "utf8");
    const field = (pattern, what) => (pattern.exec(text) ?? fail(`--check: no ${what} in probes.generated.ts`))[1];
    let stale = false;
    const differ = (message) => {
        console.error(`cashier probes --check: ${message}`);
        stale = true;
    };
    if (field(/bakeHash: "([0-9a-f]+)"/, "bake hash") !== BAKE_HASH) differ(`the probes belong to another room bake than the site's ${BAKE_HASH}`);
    const now = sourcesNow();
    for (const [name, hash] of Object.entries(now)) if (field(new RegExp(`"${name.replace(".", "\\.")}": "([0-9a-f]{64})"`), name) !== hash) differ(`${name} has changed since the probes were baked`);
    const data = Buffer.from(field(/data: "([A-Za-z0-9+/=]+)"/, "data"), "base64");
    if (data.length !== N * STRIDE) differ(`the data is ${data.length} bytes, expected ${N * STRIDE}`);
    if (Number(field(/emax: ([0-9.]+)/, "emax")) !== EMAX) differ(`emax is not ${EMAX}`);
    if (WORK && existsSync(join(WORK, "probes-raw.json")) && existsSync(join(WORK, "probes-raw.meta.json"))) {
        const meta = JSON.parse(readFileSync(join(WORK, "probes-raw.meta.json"), "utf8"));
        if (Object.entries(now).every(([name, hash]) => meta.sources[name] === hash)) {
            const built = build(JSON.parse(readFileSync(join(WORK, "probes-raw.json"), "utf8")), now, false);
            if (built.module !== text) {
                // Two bakes of the same scene differ in the last digit (the GPU's arithmetic): say how far this one is
                let differing = 0;
                let furthest = 0;
                for (let k = 0; k < Math.min(data.length, built.bytes.length); k++) {
                    if (data[k] !== built.bytes[k]) differing++;
                    furthest = Math.max(furthest, Math.abs(data[k] - built.bytes[k]));
                }
                differ(`packing ${join(WORK, "probes-raw.json")} again does not give probes.generated.ts: ${differing} of ${data.length} bytes differ, by ${furthest} steps at most (a second bake of the same scene was measured to differ by one step in 2 bytes)`);
            } else log("the bake kept in --work packs to the same module, byte for byte");
        } else log("--work holds a bake of another scene or script: not compared");
    } else log("no bake kept to compare byte for byte (give the --work folder it was baked in): the scene, the script and the room bake are compared");
    if (stale) process.exit(1);
    log(`up to date (room bake ${BAKE_HASH}, ${N} probes, ${data.length} bytes)`);
    process.exit(0);
}

// ── Bake ───────────────────────────────────────────────────────────────────────────────────
if (!WORK) fail("give --work <folder> (outside the repo): room.blend is cloned into it and baked there");
if (!relative(REPO, WORK).startsWith("..")) fail(`--work must be outside the repo (${WORK})`);
if (!Number.isInteger(SAMPLES) || SAMPLES < 16) fail(`--samples ${option("--samples")}`);
mkdirSync(WORK, { recursive: true });
const RAW = join(WORK, "probes-raw.json");
const META = join(WORK, "probes-raw.meta.json");
const sources = sourcesNow();
const kept = existsSync(RAW) && existsSync(META) ? JSON.parse(readFileSync(META, "utf8")) : null;
const usable = kept && kept.samples === SAMPLES && Object.entries(sources).every(([name, hash]) => kept.sources[name] === hash);
if (REUSE && usable) log(`reusing ${RAW} (the same scene, script and samples)`);
else {
    if (REUSE) log("nothing to reuse in --work: baking");
    if (!existsSync(BLENDER)) fail(`no Blender at ${BLENDER} (set BLENDER)`);
    const clone = join(WORK, "room-probes.blend");
    rmSync(clone, { force: true });
    try {
        // An APFS clone: no bytes copied, and the original cannot be touched through it
        execFileSync("cp", ["-c", ROOM_BLEND, clone]);
    } catch {
        copyFileSync(ROOM_BLEND, clone);
    }
    rmSync(RAW, { force: true });
    rmSync(META, { force: true });
    const started = Date.now();
    const run = spawnSync(
        BLENDER,
        ["-b", "--factory-startup", clone, "--python", BAKE_SCRIPT, "--", "--out", RAW, "--originals", ROOM_DIR, "--samples", String(SAMPLES), "--step", String(GRID.step), "--height", String(GRID.height)],
        { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
    );
    writeFileSync(join(WORK, "blender.log"), `${run.stdout ?? ""}\n--- stderr ---\n${run.stderr ?? ""}`);
    for (const line of (run.stdout ?? "").split("\n")) if (line.startsWith("[probes]") || line.startsWith("[layers]")) console.log(line);
    const seconds = (Date.now() - started) / 1000;
    // Nothing was saved: the clone still is the scene, and the scene still is what it was
    const after = sourcesNow();
    if (after["room.blend"] !== sources["room.blend"]) fail("room.blend changed during the bake");
    if (existsSync(clone) && shaOf(clone) !== sources["room.blend"]) fail("the clone was written to during the bake (nothing may be saved in Blender)");
    rmSync(clone, { force: true });
    rmSync(`${clone}1`, { force: true });
    if (run.status !== 0 || !existsSync(RAW)) fail(`Blender ended with ${run.status}: see ${join(WORK, "blender.log")}`);
    writeFileSync(META, `${JSON.stringify({ sources, samples: SAMPLES, bakeHash: BAKE_HASH, seconds }, null, 2)}\n`);
    log(`Blender: ${seconds.toFixed(1)} s in all (load, four layers, exit)`);
}

const raw = JSON.parse(readFileSync(RAW, "utf8"));
const built = build(raw, sources, true);
if (!existsSync(MODULE) || readFileSync(MODULE, "utf8") !== built.module) {
    writeFileSync(MODULE, built.module);
    log(`wrote ${relative(REPO, MODULE)} (${built.module.length} characters; the data is ${built.bytes.length} bytes, ${built.base64.length} characters of base64)`);
} else log(`${relative(REPO, MODULE)} is unchanged`);
if (PICTURE) {
    const sharp = repo("sharp");
    const svg = draw(raw, built);
    writeFileSync(PICTURE.replace(/\.png$/, ".svg"), svg);
    await sharp(Buffer.from(svg), { density: 144 }).png().toFile(PICTURE);
    log(`drew ${PICTURE}`);
}

// ───────────────────────────────────────────────────────────────────────────────────────────

/** Check the raw bake, fill the probes that sit inside furniture, pack to bytes, render the module */
function build(raw, sources, verbose) {
    const say = verbose ? log : () => {};
    if (raw.nx !== GRID.nx || raw.nz !== GRID.nz || raw.step !== GRID.step || raw.height !== GRID.height || Math.abs(raw.origin[0] - GRID.origin[0]) > 1e-9 || Math.abs(raw.origin[1] - GRID.origin[1]) > 1e-9) {
        fail(`the bake's grid is ${raw.nx} x ${raw.nz} from ${raw.origin} at ${raw.step} m, ${raw.height} m up: not the grid the room reads`);
    }
    for (const key of ["c1", "c2", "c3rest"]) {
        if (raw.constants[key].some((value, i) => Math.abs(value - sharedConstants[key][i]) > 1e-4)) fail(`the scene's ${key} is ${raw.constants[key]} and the site's room bake has ${sharedConstants[key]}: this scene is not the one the walls were baked from`);
    }
    /** probes[i] = { rest: 6 x [r, g, b], L1: 6, L2: 6, L3: 6 } */
    const probes = [];
    for (let i = 0; i < N; i++) {
        const probe = { rest: raw.layers.rest[i].map((face) => face.slice()), L1: raw.layers.L1[i].slice(), L2: raw.layers.L2[i].slice(), L3: raw.layers.L3[i].slice() };
        if (probe.rest.length !== 6 || probe.L1.length !== 6 || probe.L2.length !== 6 || probe.L3.length !== 6) fail(`probe ${i} has not six faces in every layer`);
        for (const value of [...probe.rest.flat(), ...probe.L1, ...probe.L2, ...probe.L3]) if (!Number.isFinite(value) || value < -1e-6) fail(`probe ${i} holds ${value}`);
        probes.push(probe);
    }
    const where = (i) => [GRID.origin[0] + (i % GRID.nx) * GRID.step, GRID.origin[1] + Math.floor(i / GRID.nx) * GRID.step];
    const tell = (i) => `(${where(i)[0]}, ${where(i)[1]})`;
    const meanOf = (probe) => probe.rest.reduce((total, face) => total + lum(face), 0) / 6;
    const within = (i, grow) => FURNITURE.filter(([, x0, x1, z0, z1]) => where(i)[0] >= x0 - grow && where(i)[0] <= x1 + grow && where(i)[1] >= z0 - grow && where(i)[1] <= z1 + grow).map(([name]) => name);

    // ── Probes inside furniture: black on every face. Filled from the lit ones beside them, or he
    // would darken as he came near (the runtime blends the four probes round him)
    const inside = [];
    for (let i = 0; i < N; i++) {
        const mean = meanOf(probes[i]);
        if (mean < INSIDE_BELOW) inside.push(i);
        else if (mean < OPEN_ABOVE) fail(`the probe at ${tell(i)} reads ${mean.toFixed(4)}: neither black (inside something) nor lit. Look at it`);
    }
    for (const i of inside) if (!within(i, 0.01).length) fail(`the probe at ${tell(i)} is black and inside no furniture: a hole in the light over open floor`);
    const filled = new Set();
    const valid = probes.map((_, i) => !inside.includes(i));
    for (let pass = 0; pass < N && valid.includes(false); pass++) {
        const next = [];
        for (const i of inside) {
            if (valid[i]) continue;
            const ix = i % GRID.nx;
            const iz = Math.floor(i / GRID.nx);
            const beside = [[ix - 1, iz], [ix + 1, iz], [ix, iz - 1], [ix, iz + 1]].filter(([x, z]) => x >= 0 && z >= 0 && x < GRID.nx && z < GRID.nz && valid[z * GRID.nx + x]).map(([x, z]) => probes[z * GRID.nx + x]);
            if (!beside.length) continue;
            const average = (pick) => beside.reduce((total, probe) => total + pick(probe), 0) / beside.length;
            next.push([i, {
                rest: FACES.map((_, f) => [0, 1, 2].map((c) => average((probe) => probe.rest[f][c]))),
                L1: FACES.map((_, f) => average((probe) => probe.L1[f])),
                L2: FACES.map((_, f) => average((probe) => probe.L2[f])),
                L3: FACES.map((_, f) => average((probe) => probe.L3[f])),
            }]);
        }
        if (!next.length) fail("probes inside furniture with no lit probe beside any of them");
        for (const [i, probe] of next) {
            probes[i] = probe;
            valid[i] = true;
            filled.add(i);
        }
    }
    say(`inside furniture, filled from the probes beside them: ${inside.length} of ${N}: ${inside.map((i) => `${tell(i)} ${within(i, 0.01)[0]}`).join("; ")}`);
    for (let i = 0; i < N; i++) if (meanOf(probes[i]) < OPEN_ABOVE) fail(`the probe at ${tell(i)} is still black after the fill`);

    // ── Pack ─────────────────────────────────────────────────────────────────────────────────
    const bytes = Buffer.alloc(N * STRIDE);
    const clamped = new Map();
    let largest = 0;
    let largestAt = "";
    const pack = (i, f, value, offset) => {
        if (value > largest) {
            largest = value;
            largestAt = `${tell(i)} ${FACES[f]}`;
        }
        if (value > EMAX) clamped.set(i, Math.max(clamped.get(i) ?? 0, value));
        bytes[i * STRIDE + offset] = Math.round(255 * Math.sqrt(Math.min(Math.max(value, 0), EMAX) / EMAX));
    };
    for (let i = 0; i < N; i++) {
        for (let f = 0; f < 6; f++) {
            for (let c = 0; c < 3; c++) pack(i, f, probes[i].rest[f][c], f * 3 + c);
            pack(i, f, probes[i].L1[f], 18 + f);
            pack(i, f, probes[i].L2[f], 24 + f);
            pack(i, f, probes[i].L3[f], 30 + f);
        }
    }
    say(`largest E anywhere: ${largest.toFixed(2)} at ${largestAt}; a byte holds up to ${EMAX}`);
    // Over the top only where he cannot stand: hard against a lamp, inside a piece of furniture's reach
    for (const [i, value] of clamped) {
        if (!within(i, RADIUS).length) fail(`the probe at ${tell(i)} reads ${value.toFixed(2)}, over what a byte holds (${EMAX}), on floor he can stand on: raise EMAX`);
    }
    say(`clipped to ${EMAX}: ${clamped.size} probes, all where he cannot stand: ${[...clamped].map(([i, value]) => `${tell(i)} ${value.toFixed(1)} (${within(i, RADIUS)[0]})`).join("; ") || "none"}`);

    // ── Does it look like the room? ──────────────────────────────────────────────────────────
    const decode = (byte) => (EMAX * byte * byte) / 65025;
    const up = (i) => lum([0, 1, 2].map((c) => decode(bytes[i * STRIDE + 2 * 3 + c])));
    const median = (values) => values.slice().sort((a, b) => a - b)[Math.floor(values.length / 2)];
    const open = probes.map((_, i) => i).filter((i) => !filled.has(i));
    const medianUp = median(open.map(up));
    const medianMean = median(open.map((i) => meanOf(probes[i])));
    if (raw.lamps) {
        // The ceiling tubes shine down: the probe under each is brighter from above than most of the room
        const tubes = raw.lamps.filter((lamp) => /^L\.tube-\d/.test(lamp.name) && !lamp.name.endsWith("-up"));
        if (tubes.length < 4) fail(`only ${tubes.length} ceiling tubes in the scene`);
        for (const tube of tubes) {
            let best = -1;
            let bestDistance = Infinity;
            for (const i of open) {
                const distance = Math.hypot(where(i)[0] - tube.at[0], where(i)[1] - tube.at[2]);
                if (distance < bestDistance) {
                    bestDistance = distance;
                    best = i;
                }
            }
            say(`under ${tube.name} (${tube.at[0]}, ${tube.at[2]}): the probe at ${tell(best)} takes ${up(best).toFixed(2)} from above (the room's median is ${medianUp.toFixed(2)})`);
            if (up(best) <= medianUp) fail(`the probe under ${tube.name} is no brighter from above than the room's median`);
        }
    }
    const corners = [0, GRID.nx - 1, N - GRID.nx, N - 1];
    for (const i of corners) if (meanOf(probes[i]) >= medianMean) fail(`the corner probe at ${tell(i)} (${meanOf(probes[i]).toFixed(2)}) is not dimmer than the room's median (${medianMean.toFixed(2)})`);
    say(`corners: ${corners.map((i) => `${tell(i)} ${meanOf(probes[i]).toFixed(2)}`).join(", ")}; the room's median ${medianMean.toFixed(2)}, its mean ${(open.reduce((total, i) => total + meanOf(probes[i]), 0) / open.length).toFixed(2)}`);
    if (raw.noise) say(`sampling noise of a face's mean, relative (half the faces under / nine in ten under): ${Object.entries(raw.noise).map(([layer, noise]) => `${layer} ${(noise.p50 * 100).toFixed(1)} % / ${(noise.p90 * 100).toFixed(1)} %`).join(", ")}; ${raw.samples} samples x ${raw.texels_a_face} texels a face; bake ${Object.entries(raw.seconds).map(([layer, seconds]) => `${layer} ${seconds} s`).join(", ")}`);

    // ── What he gets where the plan stands him (from the packed bytes, as the runtime will read them) ──
    const sample = (x, z) => {
        const fx = Math.min(GRID.nx - 1, Math.max(0, (x - GRID.origin[0]) / GRID.step));
        const fz = Math.min(GRID.nz - 1, Math.max(0, (z - GRID.origin[1]) / GRID.step));
        const ix = Math.min(GRID.nx - 2, Math.floor(fx));
        const iz = Math.min(GRID.nz - 2, Math.floor(fz));
        const tx = fx - ix;
        const tz = fz - iz;
        const out = new Float64Array(STRIDE);
        for (const [dx, dz, weight] of [[0, 0, (1 - tx) * (1 - tz)], [1, 0, tx * (1 - tz)], [0, 1, (1 - tx) * tz], [1, 1, tx * tz]]) {
            const at = ((iz + dz) * GRID.nx + ix + dx) * STRIDE;
            for (let k = 0; k < STRIDE; k++) out[k] += weight * decode(bytes[at + k]);
        }
        return out;
    };
    const places = PLACES.map(([name, x, z]) => {
        const s = sample(x, z);
        const faces = FACES.map((_, f) => [s[f * 3], s[f * 3 + 1], s[f * 3 + 2]]);
        const lums = faces.map(lum);
        const mean = lums.reduce((a, b) => a + b) / 6;
        const colour = [0, 1, 2].map((c) => faces.reduce((total, face) => total + face[c], 0) / 6 / mean);
        const share = (from, weight) => [0, 1, 2, 3, 4, 5].reduce((total, f) => total + s[from + f], 0) / 6 * weight / mean;
        return { name, x, z, lums, mean, colour, shares: [share(18, lum(sharedConstants.c1)), share(24, lum(sharedConstants.c2)), share(30, lum(sharedConstants.c3rest))] };
    });
    const stand = places[0];
    say("where the plan stands him (E, white-wall units; from the packed bytes):");
    say(`  ${"place".padEnd(20)} mean  of stand   up    down   +x    -x    +z    -z    colour (r, g, b)     failing tube / pendant / wall screen`);
    for (const place of places) {
        const l = place.lums;
        say(`  ${place.name.padEnd(20)} ${place.mean.toFixed(3)}  ${(place.mean / stand.mean).toFixed(2)}     ${l[2].toFixed(2)}  ${l[3].toFixed(2)}  ${l[0].toFixed(2)}  ${l[1].toFixed(2)}  ${l[4].toFixed(2)}  ${l[5].toFixed(2)}   ${place.colour.map((value) => value.toFixed(2)).join(", ")}   ${place.shares.map((value) => `${Math.round(value * 100)} %`).join(" / ")}`);
    }
    if (stand.lums[2] < Math.max(...stand.lums)) fail("at the stand post the light does not come from above");

    const base64 = bytes.toString("base64");
    const module = `// GENERATED by scripts/room/cashier/probes.mjs. Do not edit: re-run the script after the room is
// re-baked. Imported at build time by the cashier's own lazy code, never by the room's first frame.

/**
 * The room's light at his chest, on a grid over the floor: ${N} probes, six directions each, baked
 * in Blender from the scene the walls were baked from. E is "what a white wall facing that way
 * shows", the quantity the room's lightmaps store, in four layers: rest (r, g, b), and the luminance
 * of L1 (the failing tube over the rack), L2 (the pendant) and L3 (the wall screen). Live:
 *   E = rest + (uG1 - 1) * L1 * c1 + (uG2 - 1) * L2 * c2 + L3 * (uC3 - uC3rest)
 * with c1, c2 and c3rest from BAKE_SHARED.constants.
 */
export const CASHIER_PROBES = {
    /** The room bake these belong to (BAKE_SHARED.bakeHash): a test fails when the room is re-baked and these are not */
    bakeHash: "${BAKE_HASH}",
    /** Metres: the first probe's x and z, the spacing, the counts along x and z, the height */
    origin: [${GRID.origin[0]}, ${GRID.origin[1]}],
    step: ${GRID.step},
    nx: ${GRID.nx},
    nz: ${GRID.nz},
    height: ${GRID.height},
    /** E = emax * (byte / 255) ** 2, that is byte = round(255 * sqrt(E / emax)) */
    emax: ${EMAX},
    /** Bytes a probe: six faces of rest r, g, b (18), then six of L1, six of L2, six of L3 */
    stride: ${STRIDE},
    /** The six faces, in order (three.js axes: +y is up, +z toward the shutter) */
    faces: ["+x", "-x", "+y", "-y", "+z", "-z"],
    /** Probes that sit inside furniture (black in the bake), filled from the lit probes beside them: index = iz * nx + ix */
    filled: [${[...filled].sort((a, b) => a - b).join(", ")}],
    /** Probes hard against a lamp whose brightest face is clipped to emax; he cannot stand at any of them */
    clipped: [${[...clamped.keys()].sort((a, b) => a - b).join(", ")}],
    /** Cycles samples a texel (${raw.texels_a_face} texels a face) */
    samples: ${raw.samples},
    /** base64 of nx * nz * stride bytes; probes row by row, z outer, x inner */
    data: "${base64}",
    /** sha256 of what it was baked from and with */
    sources: {
${Object.entries(sources).map(([name, hash]) => `        "${name}": "${hash}",`).join("\n")}
    },
} as const;
`;
    return { module, bytes, base64, probes, filled, clamped, places, where, meanOf };
}

/** The probes over the floor plan: colour = the light's colour, size = how much, number = mean E, tick = the side most of it comes from */
function draw(raw, built) {
    const S = 110; // pixels a metre
    const PAD = { left: 40, top: 70, right: 40, bottom: 190 };
    const W = 9 * S + PAD.left + PAD.right;
    const H = 7 * S + PAD.top + PAD.bottom;
    const px = (x) => PAD.left + (x + 4.5) * S;
    const pz = (z) => PAD.top + (z + 3.5) * S;
    const out = [];
    out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="Helvetica, Arial, sans-serif">`);
    out.push(`<rect width="${W}" height="${H}" fill="#15161a"/>`);
    out.push(`<text x="${PAD.left}" y="30" fill="#f2efe6" font-size="20" font-weight="bold">The cashier's light probes: ${N} at ${GRID.height.toFixed(1)} m, every ${GRID.step} m (room bake ${BAKE_HASH}, ${raw.samples} samples)</text>`);
    out.push(`<text x="${PAD.left}" y="52" fill="#a9a595" font-size="13">Seen from above. Top: the back wall (stereo, wall screen). Bottom: the shutter and the street. The visitor looks in from the bottom.</text>`);
    out.push(`<rect x="${px(-4.5)}" y="${pz(-3.5)}" width="${9 * S}" height="${7 * S}" fill="#23252b" stroke="#6d6a5e" stroke-width="2"/>`);
    for (const [name, x0, x1, z0, z1] of FURNITURE) {
        out.push(`<rect x="${px(x0)}" y="${pz(z0)}" width="${(x1 - x0) * S}" height="${(z1 - z0) * S}" fill="#2f3138" stroke="#7b786b" stroke-width="1"/>`);
    }
    for (const lamp of raw.lamps ?? []) {
        if (lamp.name.endsWith("-up") || lamp.at[2] > 3.5) continue;
        const tube = /^L\.tube-/.test(lamp.name);
        const colour = lamp.channel === "1" ? "#ff8a5c" : lamp.channel === "2" ? "#ffc36b" : lamp.channel === "3" ? "#7fb4ff" : "#fff3a8";
        if (tube) out.push(`<rect x="${px(lamp.at[0]) - 0.6 * S}" y="${pz(lamp.at[2]) - 4}" width="${1.2 * S}" height="8" rx="4" fill="none" stroke="${colour}" stroke-width="2" stroke-dasharray="6 4"/>`);
        else out.push(`<path d="M ${px(lamp.at[0]) - 7} ${pz(lamp.at[2])} h 14 M ${px(lamp.at[0])} ${pz(lamp.at[2]) - 7} v 14" stroke="${colour}" stroke-width="2"/>`);
    }
    const display = (value) => Math.round(255 * Math.min(1, Math.max(0, value)) ** (1 / 2.2));
    for (let i = 0; i < N; i++) {
        const [x, z] = built.where(i);
        const probe = built.probes[i];
        const mean = built.meanOf(probe);
        const rgb = [0, 1, 2].map((c) => probe.rest.reduce((total, face) => total + face[c], 0) / 6);
        const peak = Math.max(...rgb, 1e-6);
        // The colour at a fixed brightness (so a cast shows in a dim corner too); the size says how much
        const fill = `rgb(${rgb.map((value) => display((value / peak) * 0.95)).join(",")})`;
        const radius = Math.max(3, Math.min(0.17 * S, 0.15 * S * Math.sqrt(mean)));
        const lums = probe.rest.map(lum);
        const toward = [0, 2].map((axis) => NORMALS.reduce((total, normal, f) => total + normal[axis] * lums[f], 0));
        const length = Math.hypot(...toward);
        const hollow = built.filled.has(i);
        out.push(`<circle cx="${px(x)}" cy="${pz(z)}" r="${radius.toFixed(1)}" fill="${hollow ? "none" : fill}" stroke="${built.clamped.has(i) ? "#ff5c5c" : hollow ? "#b9b5a4" : "#000"}" stroke-width="${built.clamped.has(i) ? 2.5 : hollow ? 1.5 : 0.5}"${hollow ? ' stroke-dasharray="3 3"' : ""}/>`);
        if (length > 1e-4 && !hollow) {
            const reach = radius + 4 + Math.min(14, (length / Math.max(mean, 1e-4)) * 6);
            out.push(`<line x1="${px(x)}" y1="${pz(z)}" x2="${(px(x) + (toward[0] / length) * reach).toFixed(1)}" y2="${(pz(z) + (toward[1] / length) * reach).toFixed(1)}" stroke="#f2efe6" stroke-width="1.5"/>`);
        }
        out.push(`<text x="${px(x)}" y="${pz(z) + 0.17 * S + 9}" fill="#d8d4c4" font-size="9.5" text-anchor="middle" stroke="#15161a" stroke-width="2.5" paint-order="stroke">${mean.toFixed(2)}</text>`);
    }
    // The names last, over the dots, each with a dark edge so it reads
    for (const [name, x0, , z0] of FURNITURE) out.push(`<text x="${px(x0) + 4}" y="${pz(z0) + 12}" fill="#e0b97a" font-size="11" font-weight="bold" stroke="#15161a" stroke-width="3" paint-order="stroke">${name}</text>`);
    for (const place of built.places) {
        out.push(`<path d="M ${px(place.x) - 6} ${pz(place.z) - 6} l 12 12 m 0 -12 l -12 12" stroke="#6ef2b0" stroke-width="2"/>`);
        out.push(`<text x="${px(place.x) + 9}" y="${pz(place.z) - 8}" fill="#6ef2b0" font-size="12" font-weight="bold" stroke="#15161a" stroke-width="3" paint-order="stroke">${place.name} ${place.mean.toFixed(2)}</text>`);
    }
    const legendY = PAD.top + 7 * S + 26;
    const legend = [
        "Dot: one probe. Colour = the colour of the light there (shown at a fixed brightness). Size = how much light.",
        "Number = mean E over its six faces (E 1 = what a white wall shows at full light).",
        "White tick = the side most of the light comes from; longer = more one-sided.",
        `Dashed ring: the probe sits inside furniture and reads black; filled from the lit probes beside it (${built.filled.size} of ${N}).`,
        `Red ring: hard against the television's lamp, clipped to E ${EMAX} (${built.clamped.size}); he cannot stand there.`,
        "Dashed bars: the ceiling tubes (orange: the failing one). Crosses: other lamps (amber: the pendant, blue: the wall screen's glow).",
        "Green: where the plan stands him, with the mean light he gets there.",
    ];
    legend.forEach((line, k) => out.push(`<text x="${PAD.left}" y="${legendY + k * 20}" fill="#c9c5b5" font-size="13">${line.replace(/&/g, "&amp;")}</text>`));
    out.push("</svg>");
    return out.join("\n");
}
