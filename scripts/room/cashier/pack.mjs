#!/usr/bin/env node
// Pack the cashier for the site: the rigged model with its six clips as one meshopt glb with no
// texture inside, the approved colour texture as WebP at two sizes, and nine more clips as a second,
// animation-only glb the room fetches after he is in. Offline: no Blender, no Meshy, no network.
//
//   node scripts/room/cashier/pack.mjs [--check]
//
// Reads (git-ignored, this machine only):
//   local-assets/cashier/model/cashier-anims.glb          the mesh, the skeleton and five clips
//   local-assets/cashier/model/cashier-walk.glb           the same mesh and skeleton, the walk
//   local-assets/cashier/model/cashier_base_color_final.png   THE texture (the approved shoes)
//   local-assets/cashier/model/cashier-anims2.glb         the same mesh and skeleton, ten more clips
// Writes:
//   public/room/cashier/cashier.<hash>.glb
//   public/room/cashier/cashier-1024.<hash>.webp          Mid and High
//   public/room/cashier/cashier-512.<hash>.webp           Low
//   public/room/cashier/cashier-moves.<hash>.glb          nine clips, no mesh (moves.mjs cuts and measures them)
//   src/lib/room/cashier/manifest.generated.ts            names, bytes, clip lengths, the walk's stride
//   src/lib/room/cashier/moves.generated.ts               the second file's name, bytes, clips and measures
// Every name carries sha256(content)[:10], so /room/cashier/* is served immutable (next.config.ts).
// Older hashes in the folder are deleted. --check packs to memory and compares with what is there.
//
// The texture embedded in cashier-anims.glb and cashier-anims2.glb is the OLD one (the wrong shoes):
// it is dropped here and never shipped. The texture is only resized and compressed, never repainted.
//
// Tools: glTF Transform 4.5.1 (~/.local/opt/gltf-transform-4.5.1, or GLTF_TRANSFORM_HOME), sharp
// and three (the repo's own; three only for the bone maths that measures the walk's stride).
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "../../..");
const SDK = process.env.GLTF_TRANSFORM_HOME ?? join(homedir(), ".local/opt/gltf-transform-4.5.1");
const sdk = createRequire(join(SDK, "package.json"));
const repo = createRequire(join(REPO, "package.json"));
const { NodeIO } = await import(sdk.resolve("@gltf-transform/core"));
const { ALL_EXTENSIONS, EXTMeshoptCompression } = await import(sdk.resolve("@gltf-transform/extensions"));
const { dedup, prune, quantize, reorder, resample } = await import(sdk.resolve("@gltf-transform/functions"));
const { MeshoptEncoder, MeshoptDecoder } = await import(sdk.resolve("meshoptimizer"));
// glTF Transform's own sharp where it has one (two copies of libvips in one process warn), else the repo's
const sharp = (() => {
    try {
        return sdk("sharp");
    } catch {
        return repo("sharp");
    }
})();
const THREE = await import(repo.resolve("three"));
const { MOVES, MOVES_CAP, MOVES_SOURCE, buildMoves, renderMoves } = await import("./moves.mjs");

const CHECK = process.argv.includes("--check");
const SRC = join(REPO, "local-assets/cashier/model");
const OUT = join(REPO, "public/room/cashier");
const MANIFEST = join(REPO, "src/lib/room/cashier/manifest.generated.ts");
const MOVES_MANIFEST = join(REPO, "src/lib/room/cashier/moves.generated.ts");
const fail = (message) => {
    console.error(`cashier pack: ${message}`);
    process.exit(1);
};
const log = (...args) => console.log("[cashier]", ...args);

/** Meshy's clip names → the room's */
const CLIP_NAMES = {
    Idle: "idle",
    Stand_Talking_Angry: "talk",
    Short_Breathe_and_Look_Around: "look",
    Checkout_Gesture: "checkout",
    Hand_on_Hip_Gesture: "hip",
};
const WALK_SOURCE = "Armature|walking_man|baselayer";
const CLIPS = ["idle", "walk", "talk", "look", "checkout", "hip"];
/** Seconds kept of a clip: the open-palms "well?" shrug out of 20.8 s of talking */
const TRIM = { talk: [0.6, 5.4] };
/** What the model must be (measured on the source; a new export that differs must be looked at, not shipped) */
const EXPECT = { triangles: 12256, joints: 24, meshes: 1, skins: 1 };
/** Byte caps: the download is the glb and one texture */
const CAPS = { glb: 350_000, 1024: 230_000, 512: 100_000 };
const TEXTURE_SIZES = [1024, 512];
const HEIGHT = 1.45;

for (const file of ["cashier-anims.glb", "cashier-walk.glb", "cashier_base_color_final.png", MOVES_SOURCE]) {
    if (!existsSync(join(SRC, file))) fail(`${join(SRC, file)} is missing (local-assets is not in git: this script only runs where the model is)`);
}

await MeshoptEncoder.ready;
await MeshoptDecoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ "meshopt.encoder": MeshoptEncoder, "meshopt.decoder": MeshoptDecoder });
const sha = (buffer) => createHash("sha256").update(buffer).digest("hex");

const animsBytes = readFileSync(join(SRC, "cashier-anims.glb"));
const walkBytes = readFileSync(join(SRC, "cashier-walk.glb"));
const textureBytes = readFileSync(join(SRC, "cashier_base_color_final.png"));
const movesBytes = readFileSync(join(SRC, MOVES_SOURCE));
const doc = await io.readBinary(new Uint8Array(animsBytes));
const walkDoc = await io.readBinary(new Uint8Array(walkBytes));
const root = doc.getRoot();
const buffer = root.listBuffers()[0];
const nodesByName = new Map(root.listNodes().map((node) => [node.getName(), node]));

// ── The source's corners, for the UV check at the end ─────────────────────────────────────
const sourcePrim = root.listMeshes()[0].listPrimitives()[0];
const cornerUvs = (prim) => {
    const uv = prim.getAttribute("TEXCOORD_0");
    const index = prim.getIndices();
    const out = new Float64Array(index.getCount() * 2);
    const element = [0, 0];
    for (let i = 0; i < index.getCount(); i++) {
        uv.getElement(index.getScalar(i), element);
        out[i * 2] = element[0];
        out[i * 2 + 1] = element[1];
    }
    return out;
};
const sourceUvs = cornerUvs(sourcePrim);
{
    // The walk file must be the same mesh, or its clip would not fit this one
    const walkPrim = walkDoc.getRoot().listMeshes()[0].listPrimitives()[0];
    const walkUvs = cornerUvs(walkPrim);
    if (walkUvs.length !== sourceUvs.length) fail("cashier-walk.glb is a different mesh (corner count)");
    let worst = 0;
    for (let i = 0; i < walkUvs.length; i++) worst = Math.max(worst, Math.abs(walkUvs[i] - sourceUvs[i]));
    if (worst > 1e-5) fail(`cashier-walk.glb's UVs differ from cashier-anims.glb's by ${worst}`);
}

// ── 1. Clip names ──────────────────────────────────────────────────────────────────────────
for (const animation of root.listAnimations()) {
    const name = CLIP_NAMES[animation.getName()];
    if (!name) fail(`unexpected clip "${animation.getName()}" in cashier-anims.glb`);
    animation.setName(name);
}

// ── 2. The walk, copied by joint name and rebased to start at 0 ────────────────────────────
{
    const source = walkDoc.getRoot().listAnimations().find((animation) => animation.getName() === WALK_SOURCE);
    if (!source) fail(`cashier-walk.glb has no clip "${WALK_SOURCE}"`);
    const walk = doc.createAnimation("walk");
    for (const channel of source.listChannels()) {
        const sampler = channel.getSampler();
        const node = nodesByName.get(channel.getTargetNode().getName());
        if (!node) fail(`the walk moves a joint the model lacks: ${channel.getTargetNode().getName()}`);
        const times = sampler.getInput().getArray();
        const input = doc.createAccessor().setType("SCALAR").setArray(Float32Array.from(times, (t) => t - times[0])).setBuffer(buffer);
        const output = doc.createAccessor().setType(sampler.getOutput().getType()).setArray(sampler.getOutput().getArray().slice()).setBuffer(buffer);
        const copy = doc.createAnimationSampler().setInput(input).setOutput(output).setInterpolation(sampler.getInterpolation());
        walk.addSampler(copy);
        walk.addChannel(doc.createAnimationChannel().setTargetNode(node).setTargetPath(channel.getTargetPath()).setSampler(copy));
    }
}

// ── 3. Trims ───────────────────────────────────────────────────────────────────────────────
for (const animation of root.listAnimations()) {
    const window = TRIM[animation.getName()];
    if (!window) continue;
    const [from, to] = window;
    for (const sampler of animation.listSamplers()) {
        const times = sampler.getInput().getArray();
        const values = sampler.getOutput().getArray();
        const size = sampler.getOutput().getElementSize();
        if (times.length <= 2) {
            // A constant track: clamp its two keys to the new length
            sampler.setInput(doc.createAccessor().setType("SCALAR").setArray(Float32Array.from(times, (t) => Math.min(t, to - from))).setBuffer(buffer));
            continue;
        }
        const keep = [];
        for (let i = 0; i < times.length; i++) if (times[i] >= from - 1e-4 && times[i] <= to + 1e-4) keep.push(i);
        if (keep.length < 2) fail(`trimming ${animation.getName()} left a track with ${keep.length} keys`);
        const nextTimes = new Float32Array(keep.length);
        const nextValues = new Float32Array(keep.length * size);
        keep.forEach((key, i) => {
            nextTimes[i] = times[key] - times[keep[0]];
            for (let j = 0; j < size; j++) nextValues[i * size + j] = values[key * size + j];
        });
        sampler.setInput(doc.createAccessor().setType("SCALAR").setArray(nextTimes).setBuffer(buffer));
        sampler.setOutput(doc.createAccessor().setType(sampler.getOutput().getType()).setArray(nextValues).setBuffer(buffer));
    }
}

// ── The walk's stride, measured before anything is dropped: how far a planted foot travels ──
const walkFacts = measureWalk();

// ── 4. Tracks that never move: every scale, every translation but the hips', the two head ends ──
// Each is constant in every clip and the same in all six, so the joint's rest value stands in for
// it. Where the clips' constant is a hair off the bind pose (the upper legs, 1.2 mm), the rest
// value is set to the clips', so the animation is unchanged to the last digit.
let dropped = 0;
/** `${joint}.${path}` → the constant every clip holds it at */
const held = new Map();
const heldIn = new Map();
/** The ones whose rest value was moved to the clips' constant */
const movedRest = new Set();
for (const animation of root.listAnimations()) {
    for (const channel of animation.listChannels()) {
        const path = channel.getTargetPath();
        const node = channel.getTargetNode();
        const name = node.getName();
        const constantByDesign = path === "scale" || (path === "translation" && name !== "Hips") || name === "head_end" || name === "headfront";
        if (!constantByDesign) continue;
        const sampler = channel.getSampler();
        const output = sampler.getOutput();
        const min = output.getMin([]);
        const max = output.getMax([]);
        const range = Math.max(...max.map((value, i) => value - min[i]));
        // Bone units are centimetres (the armature is scaled 0.01): 1e-3 is a hundredth of a millimetre
        if (range > 1e-3) fail(`${animation.getName()}: ${name}.${path} moves by ${range} and would be dropped`);
        const value = output.getElement(0, []);
        const key = `${name}.${path}`;
        heldIn.set(key, (heldIn.get(key) ?? 0) + 1);
        const before = held.get(key);
        if (before && Math.max(...value.map((v, i) => Math.abs(v - before[i]))) > 1e-3) fail(`${key} is held at different values in different clips`);
        if (!before) {
            held.set(key, value);
            const rest = path === "scale" ? node.getScale() : path === "translation" ? node.getTranslation() : node.getRotation();
            const off = Math.max(...value.map((v, i) => Math.abs(v - rest[i])));
            if (off > (path === "translation" ? 0.5 : 1e-3)) fail(`${key} sits ${off} off the rest pose: too far to stand in for it`);
            if (off > 1e-3) {
                movedRest.add(key);
                if (path === "scale") node.setScale(value);
                else if (path === "translation") node.setTranslation(value);
                else node.setRotation(value);
            }
        }
        animation.removeChannel(channel);
        channel.dispose();
        animation.removeSampler(sampler);
        sampler.dispose();
        dropped++;
    }
}
// Every clip must have held each one: a clip without the track would have used the old rest value
// (unless the clips' constant IS the rest value: the walk has no track for the two head ends)
for (const [key, count] of heldIn) {
    if (count !== root.listAnimations().length && movedRest.has(key)) fail(`${key} is held in only ${count} of ${root.listAnimations().length} clips, and not at the rest value`);
}

// ── 5. The old texture out ────────────────────────────────────────────────────────────────
for (const material of root.listMaterials()) {
    material.setBaseColorTexture(null).setMetallicRoughnessTexture(null).setNormalTexture(null).setEmissiveTexture(null).setOcclusionTexture(null);
    material.setMetallicFactor(0).setRoughnessFactor(1).setName("cashier");
}
for (const texture of root.listTextures()) texture.dispose();

// ── 6. Tidy, resample, meshopt ────────────────────────────────────────────────────────────
// keepAttributes: the UVs have no texture in the file to justify them; keepLeaves: head_end and
// headfront are joints with no children and no tracks, and the look-at needs them
await doc.transform(prune({ keepAttributes: true, keepLeaves: true }), resample({ tolerance: 1e-4 }), dedup());
await doc.transform(
    reorder({ encoder: MeshoptEncoder, level: "medium" }),
    quantize({ quantizePosition: 14, quantizeNormal: 10, quantizeTexcoord: 12, quantizeWeight: 8 }),
);
doc.createExtension(EXTMeshoptCompression).setRequired(true).setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.FILTER });
const glb = Buffer.from(await io.writeBinary(doc));

// ── 7. The texture: resized and compressed, nothing else ──────────────────────────────────
const sourceMeta = await sharp(textureBytes).metadata();
if (sourceMeta.width !== sourceMeta.height || sourceMeta.width < 1024) fail(`the texture is ${sourceMeta.width}x${sourceMeta.height}: expected a square of 1024 or more`);
const textures = {};
for (const size of TEXTURE_SIZES) {
    textures[size] = await sharp(textureBytes)
        .resize(size, size, { kernel: "lanczos3" })
        .webp({ quality: 90, effort: 6, smartSubsample: true })
        .toBuffer();
}

// ── 10. Checks on what was written (read back through the decoder) ────────────────────────
const packed = await io.readBinary(new Uint8Array(glb));
const packedRoot = packed.getRoot();
const facts = checkPacked(packedRoot);

const files = {
    glb: { file: `cashier.${sha(glb).slice(0, 10)}.glb`, bytes: glb.length, data: glb },
    1024: { file: `cashier-1024.${sha(textures[1024]).slice(0, 10)}.webp`, bytes: textures[1024].length, data: textures[1024] },
    512: { file: `cashier-512.${sha(textures[512]).slice(0, 10)}.webp`, bytes: textures[512].length, data: textures[512] },
};
for (const key of ["glb", 1024, 512]) if (files[key].bytes > CAPS[key]) fail(`${files[key].file} is ${files[key].bytes} bytes, over its cap of ${CAPS[key]}`);

const manifest = renderManifest();

// ── 11. The second file: nine more clips for the same skeleton, nothing else (moves.mjs) ───
const moves = await buildMoves({ io, THREE, prune, dedup, EXTMeshoptCompression, bytes: movesBytes, shippedRoot: packedRoot, shippedClips: true, sourceUvs, cornerUvs, fail, log });
files.moves = { file: `cashier-moves.${sha(moves.glb).slice(0, 10)}.glb`, bytes: moves.glb.length, data: moves.glb };
if (files.moves.bytes > MOVES_CAP) fail(`${files.moves.file} is ${files.moves.bytes} bytes, over its cap of ${MOVES_CAP}`);
const movesManifest = renderMoves({ file: files.moves.file, bytes: files.moves.bytes, facts: moves.facts, sourceSha: sha(movesBytes) });
const FILE_KEYS = ["glb", 1024, 512, "moves"];

// What was measured, before anything is compared or written (so --check prints it too)
log(`dropped ${dropped} constant tracks; ${facts.channels} channels left`);
log(`clips: ${CLIPS.map((name) => `${name} ${facts.clips[name].toFixed(3)} s`).join(", ")}`);
log(`walk: cycle ${walkFacts.cycleSeconds.toFixed(4)} s, stride ${walkFacts.strideMetres.toFixed(4)} m (${(walkFacts.strideMetres / walkFacts.cycleSeconds).toFixed(3)} m/s), hips drift ${walkFacts.hipsDrift.toFixed(3)} m, planted-foot speed spread ${walkFacts.speedSpread.toFixed(3)} m/s`);
log(`uv check: ${facts.uvTriangles} triangles matched, worst corner off by ${facts.uvWorst.toExponential(2)} (12-bit steps are ${(1 / 4095).toExponential(2)})`);
for (const note of moves.facts.notes) log(`moves: ${note}`);
{
    const f = moves.facts;
    log(`moves: stroll ${f.stroll.cycleSeconds.toFixed(4)} s a cycle (three in the clip), stride ${f.stroll.strideMetres.toFixed(4)} m (${f.stroll.speed.toFixed(3)} m/s), hips drift ${f.stroll.drift.toFixed(3)} m, planted-foot speed spread ${f.stroll.spread.toFixed(3)} m/s`);
    log(`moves: dig: head top never under ${f.dig.headTopMin} m; wrists reach ${f.dig.wristAhead} m ahead of him, fingertips ${f.dig.fingersAhead} m (at ${f.dig.fingersHeight.join(" to ")} m up while more than 0.3 ahead), the furthest of the whole mesh ${f.dig.meshAhead} m; the join turns a joint at most ${f.dig.joinDegreesAFrame} degrees a frame (${f.dig.clipDegreesAFrame} in the whole clip)`);
    log(`moves: dig: lowest part of him beyond each distance ahead: ${f.dig.lowestBeyond.map(([ahead, low]) => `${ahead} m: ${low ?? "nothing"}`).join(", ")}`);
    log(`moves: sitStretch: head top ${f.sitStretch.headTop.join(" to ")} m, hands at ${f.sitStretch.handsAtHold.join(" and ")} m at the hold; the join turns a joint at most ${f.sitStretch.joinDegreesAFrame} degrees a frame (${f.sitStretch.clipDegreesAFrame} in the whole clip)`);
    for (const [name, seat] of Object.entries(f.seat)) log(`moves: seat, ${name}: hips joint ${seat.hipsY} m, his seat under it ${seat.under} m, soles ${seat.sole} m, heels ${seat.heelAhead} m ahead of the joint, his back ${seat.backBehind} m behind it`);
    log(`moves: pelvis from the end of one sitting clip to the start of the next, metres: ${Object.entries(f.pelvisGaps).map(([pair, gap]) => `${pair} ${gap}`).join(", ")}`);
    log(`moves: stance at the first frame, degrees: ${Object.entries(f.stance).map(([name, yaw]) => `${name} ${yaw}`).join(", ")}`);
    log(`moves: stance, middle through the clip: ${Object.entries(f.stanceMid).map(([name, yaw]) => `${name} ${yaw}`).join(", ")}; the first file's by the same measure: ${Object.entries(f.shippedStance).map(([name, yaw]) => `${name} ${yaw}`).join(", ")}`);
    log(`moves: ${Object.keys(MOVES).length} clips, ${f.seconds} s; packing moved a joint by at most ${f.packing.rotationDegrees.toFixed(4)} degrees and the hips by ${(f.packing.hipsCentimetres * 10).toFixed(3)} mm; dropped tracks sit at most ${f.packing.heldOffRest.toExponential(1)} cm off the first file's rest values`);
}
for (const key of FILE_KEYS) log(`${files[key].file}  ${files[key].bytes} bytes`);
log(`download before he appears: ${files.glb.bytes + files[1024].bytes} bytes (Mid, High), ${files.glb.bytes + files[512].bytes} bytes (Low); with the moves: ${files.glb.bytes + files[1024].bytes + files.moves.bytes} and ${files.glb.bytes + files[512].bytes + files.moves.bytes}`);

if (CHECK) {
    let stale = false;
    for (const key of FILE_KEYS) {
        const path = join(OUT, files[key].file);
        if (!existsSync(path) || sha(readFileSync(path)) !== sha(files[key].data)) {
            console.error(`cashier pack --check: ${files[key].file} is not in public/room/cashier`);
            stale = true;
        }
    }
    if (!existsSync(MANIFEST) || readFileSync(MANIFEST, "utf8") !== manifest) {
        console.error("cashier pack --check: manifest.generated.ts is out of date");
        stale = true;
    }
    if (!existsSync(MOVES_MANIFEST) || readFileSync(MOVES_MANIFEST, "utf8") !== movesManifest) {
        console.error("cashier pack --check: moves.generated.ts is out of date");
        stale = true;
    }
    if (stale) process.exit(1);
    log("up to date");
} else {
    mkdirSync(OUT, { recursive: true });
    mkdirSync(dirname(MANIFEST), { recursive: true });
    const keep = new Set(FILE_KEYS.map((key) => files[key].file));
    for (const name of readdirSync(OUT)) if (/^cashier(-\d+|-moves)?\.[0-9a-f]{10}\.(glb|webp)$/.test(name) && !keep.has(name)) rmSync(join(OUT, name));
    // A file that is already there with these bytes is left alone (its date too)
    for (const key of FILE_KEYS) {
        const path = join(OUT, files[key].file);
        if (!existsSync(path) || sha(readFileSync(path)) !== sha(files[key].data)) writeFileSync(path, files[key].data);
    }
    if (!existsSync(MANIFEST) || readFileSync(MANIFEST, "utf8") !== manifest) writeFileSync(MANIFEST, manifest);
    if (!existsSync(MOVES_MANIFEST) || readFileSync(MOVES_MANIFEST, "utf8") !== movesManifest) writeFileSync(MOVES_MANIFEST, movesManifest);
}

// ───────────────────────────────────────────────────────────────────────────────────────────

/** Forward kinematics over the walk: the cycle's length and how far a planted foot travels in it */
function measureWalk() {
    const animation = root.listAnimations().find((candidate) => candidate.getName() === "walk");
    const parentOf = new Map();
    for (const node of root.listNodes()) for (const child of node.listChildren()) parentOf.set(child, node);
    const tracks = new Map();
    let duration = 0;
    for (const channel of animation.listChannels()) {
        const sampler = channel.getSampler();
        tracks.set(`${channel.getTargetNode().getName()}.${channel.getTargetPath()}`, {
            times: sampler.getInput().getArray(),
            values: sampler.getOutput().getArray(),
            size: sampler.getOutput().getElementSize(),
        });
        duration = Math.max(duration, sampler.getInput().getMax([])[0]);
    }
    const sample = (node, path, t, rest) => {
        const track = tracks.get(`${node.getName()}.${path}`);
        if (!track) return rest;
        const { times, values, size } = track;
        let i = 0;
        while (i < times.length - 1 && times[i + 1] <= t) i++;
        const j = Math.min(i + 1, times.length - 1);
        const a = values.slice(i * size, i * size + size);
        const b = values.slice(j * size, j * size + size);
        const u = j === i ? 0 : Math.min(1, Math.max(0, (t - times[i]) / (times[j] - times[i])));
        if (size === 4) return new THREE.Quaternion().fromArray(a).slerp(new THREE.Quaternion().fromArray(b), u).toArray();
        return Array.from(a, (value, k) => value + (b[k] - value) * u);
    };
    const worldAt = (node, t, cache) => {
        if (cache.has(node)) return cache.get(node);
        const matrix = new THREE.Matrix4().compose(
            new THREE.Vector3(...sample(node, "translation", t, node.getTranslation())),
            new THREE.Quaternion(...sample(node, "rotation", t, node.getRotation())),
            new THREE.Vector3(...sample(node, "scale", t, node.getScale())),
        );
        const parent = parentOf.get(node);
        if (parent) matrix.premultiply(worldAt(parent, t, cache));
        cache.set(node, matrix);
        return matrix;
    };
    const joint = (name) => nodesByName.get(name) ?? fail(`no joint ${name}`);
    const at = (name, t) => new THREE.Vector3().setFromMatrixPosition(worldAt(joint(name), t, new Map()));
    const step = 1 / 120;
    const frames = [];
    for (let t = 0; t <= duration + 1e-6; t += step) {
        frames.push({ t, left: at("LeftFoot", t), right: at("RightFoot", t), leftToe: at("LeftToeBase", t), rightToe: at("RightToeBase", t), hips: at("Hips", t) });
    }
    // A foot is planted flat while its ankle and its toe are both within 12 mm of their lowest
    // (heel strike and toe-off roll the foot, so the joints move at other speeds there). While
    // planted, the ankle travels back at the walking speed
    const speeds = [];
    for (const side of ["left", "right"]) {
        const ankleFloor = Math.min(...frames.map((frame) => frame[side].y));
        const toeFloor = Math.min(...frames.map((frame) => frame[`${side}Toe`].y));
        const flat = (frame) => frame[side].y - ankleFloor < 0.012 && frame[`${side}Toe`].y - toeFloor < 0.012;
        for (let i = 1; i < frames.length; i++) {
            if (!flat(frames[i]) || !flat(frames[i - 1])) continue;
            speeds.push(-(frames[i][side].z - frames[i - 1][side].z) / step);
        }
    }
    if (speeds.length < 20) fail("the walk has no planted-foot frames to measure");
    speeds.sort((a, b) => a - b);
    const speed = speeds[Math.floor(speeds.length / 2)];
    const spread = speeds[Math.floor(speeds.length * 0.9)] - speeds[Math.floor(speeds.length * 0.1)];
    const hipsZ = frames.map((frame) => frame.hips.z);
    const hipsDrift = Math.max(...hipsZ) - Math.min(...hipsZ);
    if (!(speed > 0.5 && speed < 2)) fail(`the walk's planted-foot speed is ${speed} m/s: is this still an in-place walk facing +z?`);
    if (hipsDrift > 0.08) fail(`the walk's hips travel ${hipsDrift} m: it has root motion now, and the room moves him in code`);
    return { cycleSeconds: duration, strideMetres: speed * duration, hipsDrift, speedSpread: spread };
}

/** The packed file is what the room expects: one skinned mesh, the joints, the clips, the same UVs, no texture */
function checkPacked(packedRoot) {
    const meshes = packedRoot.listMeshes();
    const skins = packedRoot.listSkins();
    if (meshes.length !== EXPECT.meshes || meshes[0].listPrimitives().length !== 1) fail(`packed: ${meshes.length} meshes`);
    if (skins.length !== EXPECT.skins || skins[0].listJoints().length !== EXPECT.joints) fail(`packed: ${skins.length} skins, ${skins[0]?.listJoints().length} joints`);
    if (packedRoot.listTextures().length !== 0) fail("packed: a texture is still inside the glb");
    const prim = meshes[0].listPrimitives()[0];
    const triangles = prim.getIndices().getCount() / 3;
    if (triangles !== EXPECT.triangles) fail(`packed: ${triangles} triangles, expected ${EXPECT.triangles}`);
    for (const semantic of ["POSITION", "NORMAL", "TEXCOORD_0", "JOINTS_0", "WEIGHTS_0"]) if (!prim.getAttribute(semantic)) fail(`packed: no ${semantic}`);
    const names = skins[0].listJoints().map((jointNode) => jointNode.getName());
    for (const name of ["Hips", "neck", "Head", "head_end", "headfront", "LeftToeBase", "RightToeBase", "LeftShoulder", "RightShoulder"]) if (!names.includes(name)) fail(`packed: no joint ${name}`);

    const clips = {};
    let channels = 0;
    const found = packedRoot.listAnimations().map((animation) => animation.getName());
    if (found.length !== CLIPS.length || CLIPS.some((name) => !found.includes(name))) fail(`packed: clips are ${found.join(", ")}`);
    for (const animation of packedRoot.listAnimations()) {
        let duration = 0;
        for (const sampler of animation.listSamplers()) duration = Math.max(duration, sampler.getInput().getMax([])[0]);
        clips[animation.getName()] = duration;
        channels += animation.listChannels().length;
        for (const channel of animation.listChannels()) if (channel.getTargetPath() === "scale") fail(`packed: ${animation.getName()} still has a scale track`);
    }

    // Per-corner UVs: every source triangle is in the packed mesh with the same three UVs. The
    // packer reorders triangles and vertices, so they are matched by where they sit on the texture
    const packedUvs = cornerUvs(prim);
    if (packedUvs.length !== sourceUvs.length) fail("packed: corner count changed");
    const cell = 1 / 2048;
    const keyOf = (u, v) => `${Math.floor(u / cell)}:${Math.floor(v / cell)}`;
    const grid = new Map();
    const centroid = (uvs, t) => [(uvs[t * 6] + uvs[t * 6 + 2] + uvs[t * 6 + 4]) / 3, (uvs[t * 6 + 1] + uvs[t * 6 + 3] + uvs[t * 6 + 5]) / 3];
    for (let t = 0; t < triangles; t++) {
        const [u, v] = centroid(packedUvs, t);
        const key = keyOf(u, v);
        if (!grid.has(key)) grid.set(key, []);
        grid.get(key).push(t);
    }
    const used = new Uint8Array(triangles);
    const tolerance = 1.5 / 4095;
    let worst = 0;
    for (let t = 0; t < triangles; t++) {
        const [u, v] = centroid(sourceUvs, t);
        let best = -1;
        let bestError = Infinity;
        for (let du = -1; du <= 1; du++) {
            for (let dv = -1; dv <= 1; dv++) {
                for (const candidate of grid.get(keyOf(u + du * cell, v + dv * cell)) ?? []) {
                    if (used[candidate]) continue;
                    // The corners may start anywhere round the triangle, but keep their winding
                    for (let shift = 0; shift < 3; shift++) {
                        let error = 0;
                        for (let corner = 0; corner < 3; corner++) {
                            const a = t * 6 + corner * 2;
                            const b = candidate * 6 + ((corner + shift) % 3) * 2;
                            error = Math.max(error, Math.abs(sourceUvs[a] - packedUvs[b]), Math.abs(sourceUvs[a + 1] - packedUvs[b + 1]));
                        }
                        if (error < bestError) {
                            bestError = error;
                            best = candidate;
                        }
                    }
                }
            }
        }
        if (best < 0 || bestError > tolerance) fail(`packed: source triangle ${t} has no triangle with its UVs (nearest is off by ${bestError})`);
        used[best] = 1;
        worst = Math.max(worst, bestError);
    }
    return { clips, channels, uvTriangles: triangles, uvWorst: worst };
}

function renderManifest() {
    const clipLines = CLIPS.map((name) => `        ${name}: { duration: ${+facts.clips[name].toFixed(4)} },`).join("\n");
    return `// GENERATED by scripts/room/cashier/pack.mjs. Do not edit: re-run the script after the model,
// its clips or its texture change. Imported at build time, never fetched.

/** Where the packed files are served from (public/room/cashier; immutable, the names are content hashes) */
export const CASHIER_BASE = "/room/cashier/";

export const CASHIER_MANIFEST = {
    /** The skinned mesh, its 24 joints and six clips; meshopt, no texture inside */
    glb: { file: "${files.glb.file}", bytes: ${files.glb.bytes} },
    /** The colour texture (WebP): 1024 on Mid and High, 512 on Low */
    textures: {
        1024: { file: "${files[1024].file}", bytes: ${files[1024].bytes} },
        512: { file: "${files[512].file}", bytes: ${files[512].bytes} },
    },
    /** Clip lengths, seconds */
    clips: {
${clipLines}
    },
    triangles: ${EXPECT.triangles},
    joints: ${EXPECT.joints},
    /** Metres, soles to the top of the hair in the bind pose */
    height: ${HEIGHT},
    /** The walk is in place: one cycle's length, and how far a planted foot travels back in it */
    walk: { cycleSeconds: ${+walkFacts.cycleSeconds.toFixed(4)}, strideMetres: ${+walkFacts.strideMetres.toFixed(4)} },
    /** sha256 of what it was packed from */
    sources: {
        "cashier-anims.glb": "${sha(animsBytes)}",
        "cashier-walk.glb": "${sha(walkBytes)}",
        "cashier_base_color_final.png": "${sha(textureBytes)}",
    },
} as const;

export type CashierClip = keyof typeof CASHIER_MANIFEST.clips;
export type CashierTextureSize = keyof typeof CASHIER_MANIFEST.textures;
`;
}
