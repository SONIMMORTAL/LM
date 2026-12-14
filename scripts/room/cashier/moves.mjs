// The cashier's second file: nine more clips for the same skeleton, and nothing else. No mesh, no
// skin, no material, no texture: the room fetches it after he is in, and its clips drive the first
// file's skeleton by joint name. Called by pack.mjs (which owns the reading, the writing and
// --check); this module cuts the clips, measures them and builds the glb.
//
// Source: local-assets/cashier/model/cashier-anims2.glb (ten clips on the same 24-joint rig; the
// texture inside it is the OLD one, the wrong shoes, and is dropped here with the mesh).
//
// Every clip is written on plain 30 fps keys (the source's own), one shared list of key times a
// clip. That packs smaller than reduced keys, where every track carries its own times.

export const MOVES_FPS = 30;
/** Byte cap for the second file */
export const MOVES_CAP = 190_000;
export const MOVES_SOURCE = "cashier-anims2.glb";

/**
 * The room's name for each clip, where it comes from and what is kept of it (seconds of the
 * source). Two `keep` windows are joined with a cross-fade `join` seconds long, centred on the
 * join. `close`: the last key is made equal to the first by spreading the difference over that
 * many seconds, so the loop does not tick.
 */
export const MOVES = {
    stroll: { source: "Casual_Walk_inplace", loop: true, close: 0.3 },
    groove: { source: "Hip_Hop_Dance_1", loop: true, close: 0.3 },
    scratch: { source: "Confused_Scratch", loop: false, keep: [[0, 6.5]] },
    shrug: { source: "Shrug", loop: false },
    dig: { source: "Male_Bend_Over_Pick_Up", loop: false, keep: [[0, 1], [2, 7.1667]], join: 0.6 },
    sitDown: { source: "Stand_to_Sit_Transition_M", loop: false, keep: [[1, 4.7333]] },
    sitIdle: { source: "Chair_Sit_Idle_M", loop: true },
    sitStretch: { source: "Sit_Hands_on_Head_Lean_Back", loop: false, keep: [[0, 1], [3.3, 4.8]], join: 0.3 },
    standUp: { source: "Sit_to_Stand_Transition_M", loop: false, keep: [[1, 4.2]] },
};
/** Bought, not shipped: he crosses his arms and stays so (it neither loops nor returns) */
export const MOVES_UNUSED = ["Sit_on_Chair_Arms_Crossed"];
/** Seconds into sitStretch where his hands are on his head (the join): the room may hold him there */
export const SIT_STRETCH_HOLD = 1;
/** What the clips must measure (a new export that differs must be looked at, not shipped) */
const EXPECT = {
    joints: 24,
    channels: 23,
    stroll: { cycles: 3, stride: 0.674, strideTolerance: 0.03 },
    /** The lowest the top of his head (the head_end joint) may go in the trimmed bend-over */
    digHeadMin: 0.75,
    /** …and in the stretch with the recline cut out */
    stretchHeadMin: 1.1,
    /** Hips joint height standing and seated, metres */
    hips: { standing: 0.7, seated: 0.445, tolerance: 0.02 },
};
const STILL = new Set(["head_end", "headfront"]);
const RAD = 180 / Math.PI;

/**
 * @param ctx { io, THREE, prune, dedup, EXTMeshoptCompression, bytes, shippedRoot, shippedClips, sourceUvs, cornerUvs, fail, log }
 *   `shippedRoot`: the first glb read back (its joints' rest values are what a dropped track falls back to)
 * @returns { glb: Buffer, facts }
 */
export async function buildMoves(ctx) {
    const { io, THREE, prune, dedup, EXTMeshoptCompression, bytes, shippedRoot, sourceUvs, cornerUvs, fail, log } = ctx;
    const Quaternion = THREE.Quaternion;
    const Vector3 = THREE.Vector3;
    const Matrix4 = THREE.Matrix4;

    const doc = await io.readBinary(new Uint8Array(bytes));
    const root = doc.getRoot();
    const buffer = root.listBuffers()[0];

    // ── The same mesh and the same rig as the first file ─────────────────────────────────────
    if (root.listMeshes().length !== 1 || root.listSkins().length !== 1) fail(`${MOVES_SOURCE}: ${root.listMeshes().length} meshes, ${root.listSkins().length} skins`);
    const prim = root.listMeshes()[0].listPrimitives()[0];
    {
        const uvs = cornerUvs(prim);
        if (uvs.length !== sourceUvs.length) fail(`${MOVES_SOURCE} is a different mesh (corner count)`);
        let worst = 0;
        for (let i = 0; i < uvs.length; i++) worst = Math.max(worst, Math.abs(uvs[i] - sourceUvs[i]));
        if (worst > 1e-5) fail(`${MOVES_SOURCE}'s UVs differ from cashier-anims.glb's by ${worst}`);
    }
    const skin = root.listSkins()[0];
    const jointNames = skin.listJoints().map((joint) => joint.getName());
    const shippedSkin = shippedRoot.listSkins()[0];
    const shippedNames = shippedSkin.listJoints().map((joint) => joint.getName());
    if (jointNames.length !== EXPECT.joints || jointNames.join() !== shippedNames.join()) fail(`${MOVES_SOURCE}: its joints are not the first file's (${jointNames.join()})`);
    const shippedNode = new Map(shippedRoot.listNodes().map((node) => [node.getName(), node]));
    const sourceNode = new Map(root.listNodes().map((node) => [node.getName(), node]));
    const parentName = (rootOf, node) => {
        for (const candidate of rootOf.listNodes()) if (candidate.listChildren().includes(node)) return candidate.getName();
        return null;
    };
    for (const name of jointNames) {
        if (parentName(root, sourceNode.get(name)) !== parentName(shippedRoot, shippedNode.get(name))) fail(`${MOVES_SOURCE}: ${name} hangs from another joint than in the first file`);
    }

    // ── The skeleton as the room has it: the first file's rest values ─────────────────────────
    // Every joint and what it hangs from, parents first
    const rig = [];
    {
        const visit = (node, parent) => {
            rig.push({ name: node.getName(), parent, t: node.getTranslation(), r: node.getRotation(), s: node.getScale(), joint: jointNames.includes(node.getName()) });
            const index = rig.length - 1;
            for (const child of node.listChildren()) if (!child.getMesh()) visit(child, index);
        };
        for (const scene of shippedRoot.listScenes()) for (const node of scene.listChildren()) visit(node, -1);
    }
    const rigIndex = new Map(rig.map((entry, i) => [entry.name, i]));
    for (const name of jointNames) if (!rigIndex.has(name)) fail(`the first file's scene has no joint ${name}`);
    /** The joints with a rotation track, in the skin's order */
    const turning = jointNames.filter((name) => !STILL.has(name));

    // ── Read a source clip onto whole frames ─────────────────────────────────────────────────
    const found = root.listAnimations().map((animation) => animation.getName());
    const wanted = [...Object.values(MOVES).map((move) => move.source), ...MOVES_UNUSED];
    if (found.length !== wanted.length || wanted.some((name) => !found.includes(name))) fail(`${MOVES_SOURCE}: its clips are ${found.join(", ")}`);
    let worstHeld = 0;
    const readClip = (animation) => {
        let duration = 0;
        for (const sampler of animation.listSamplers()) duration = Math.max(duration, sampler.getInput().getMax([])[0]);
        const last = Math.round(duration * MOVES_FPS);
        if (Math.abs(duration * MOVES_FPS - last) > 1e-3) fail(`${animation.getName()}: ${duration} s is not a whole number of ${MOVES_FPS} fps frames`);
        const rot = new Map();
        let hips = null;
        for (const channel of animation.listChannels()) {
            const name = channel.getTargetNode().getName();
            const path = channel.getTargetPath();
            const sampler = channel.getSampler();
            const times = sampler.getInput().getArray();
            const values = sampler.getOutput().getArray();
            const size = sampler.getOutput().getElementSize();
            const moving = (path === "rotation" && !STILL.has(name)) || (path === "translation" && name === "Hips");
            if (!moving) {
                // Constant by design: the first file dropped these and the joint's rest value stands in.
                // The same must hold here, against the first file's rest values (bone units are centimetres)
                const min = sampler.getOutput().getMin([]);
                const max = sampler.getOutput().getMax([]);
                const range = Math.max(...max.map((value, i) => value - min[i]));
                if (range > 1e-3) fail(`${animation.getName()}: ${name}.${path} moves by ${range} and would be dropped`);
                const node = shippedNode.get(name) ?? fail(`${animation.getName()} moves ${name}, which the first file lacks`);
                const rest = path === "scale" ? node.getScale() : path === "translation" ? node.getTranslation() : node.getRotation();
                const off = Math.max(...rest.map((value, i) => Math.abs(value - values[i])));
                if (off > 1e-3) fail(`${animation.getName()}: ${name}.${path} is held ${off} off the first file's rest value`);
                worstHeld = Math.max(worstHeld, off);
                continue;
            }
            const out = new Float64Array((last + 1) * size);
            if (times.length === last + 1) {
                for (let i = 0; i <= last; i++) if (Math.abs(times[i] - times[0] - i / MOVES_FPS) > 1e-4) fail(`${animation.getName()}: ${name}.${path} has a key off the ${MOVES_FPS} fps grid`);
                out.set(values);
            } else if (times.length === 2) {
                // Two keys: a track that holds still through this clip
                for (let j = 0; j < size; j++) if (Math.abs(values[j] - values[size + j]) > 1e-6) fail(`${animation.getName()}: ${name}.${path} has two keys that differ`);
                for (let i = 0; i <= last; i++) for (let j = 0; j < size; j++) out[i * size + j] = values[j];
            } else fail(`${animation.getName()}: ${name}.${path} has ${times.length} keys for ${last + 1} frames`);
            if (path === "rotation") rot.set(name, out);
            else hips = out;
        }
        for (const name of turning) if (!rot.has(name)) fail(`${animation.getName()} has no rotation for ${name}`);
        if (!hips) fail(`${animation.getName()} has no hips translation`);
        return { last, rot, hips };
    };

    // ── Cut, join and close ──────────────────────────────────────────────────────────────────
    const smooth = (u) => (u <= 0 ? 0 : u >= 1 ? 1 : u * u * (3 - 2 * u));
    const qa = new Quaternion();
    const qb = new Quaternion();
    /**
     * The turn from quaternion `a` to `b`, degrees. Not Quaternion.angleTo: its arc cosine turns a
     * rounding error of 1e-7 in a quaternion's length into 0.05 degrees
     */
    const turnBetween = (a, b) => {
        const la = Math.hypot(a.x, a.y, a.z, a.w);
        const lb = Math.hypot(b.x, b.y, b.z, b.w);
        const w = (a.x * b.x + a.y * b.y + a.z * b.z + a.w * b.w) / (la * lb);
        const x = (a.w * b.x - a.x * b.w - a.y * b.z + a.z * b.y) / (la * lb);
        const y = (a.w * b.y + a.x * b.z - a.y * b.w - a.z * b.x) / (la * lb);
        const z = (a.w * b.z - a.x * b.y + a.y * b.x - a.z * b.w) / (la * lb);
        return 2 * Math.atan2(Math.hypot(x, y, z), Math.abs(w)) * RAD;
    };
    const emptyClip = (last) => ({ last, rot: new Map(turning.map((name) => [name, new Float64Array((last + 1) * 4)])), hips: new Float64Array((last + 1) * 3) });
    /** out[frame] = a[fa] turned `w` of the way to b[fb] */
    const mix = (out, frame, a, fa, b, fb, w) => {
        for (const name of turning) {
            qa.fromArray(a.rot.get(name), fa * 4);
            if (w > 0) qa.slerp(qb.fromArray(b.rot.get(name), fb * 4), w);
            qa.toArray(out.rot.get(name), frame * 4);
        }
        for (let j = 0; j < 3; j++) out.hips[frame * 3 + j] = a.hips[fa * 3 + j] + (b.hips[fb * 3 + j] - a.hips[fa * 3 + j]) * w;
    };
    const frameOf = (seconds, clip) => Math.min(clip.last, Math.round(seconds * MOVES_FPS));
    const cut = (source, move) => {
        const keep = move.keep ?? [[0, source.last / MOVES_FPS]];
        const [a0, a1] = [frameOf(keep[0][0], source), frameOf(keep[0][1], source)];
        if (keep.length === 1) {
            const out = emptyClip(a1 - a0);
            for (let frame = 0; frame <= out.last; frame++) mix(out, frame, source, a0 + frame, source, a0 + frame, 0);
            return out;
        }
        // Two windows: the first runs on a little past its end and the second starts a little
        // before its start, and each joint turns from the one to the other across the join
        const [b0, b1] = [frameOf(keep[1][0], source), frameOf(keep[1][1], source)];
        const joinAt = a1 - a0;
        const half = (move.join * MOVES_FPS) / 2;
        const out = emptyClip(joinAt + (b1 - b0));
        for (let frame = 0; frame <= out.last; frame++) {
            const w = smooth((frame - (joinAt - half)) / (2 * half));
            const fa = Math.min(source.last, a0 + frame);
            const fb = Math.max(0, b0 + frame - joinAt);
            if (w >= 1) mix(out, frame, source, fb, source, fb, 0);
            else mix(out, frame, source, fa, source, fb, w);
        }
        return out;
    };
    /** The last key made the first: what is left between them is spread over the last `seconds` */
    const close = (clip, seconds) => {
        const span = Math.round(seconds * MOVES_FPS);
        const delta = new Quaternion();
        const identity = new Quaternion();
        let worstTurn = 0;
        for (const name of turning) {
            const values = clip.rot.get(name);
            // delta * last = first
            delta.fromArray(values, 0).multiply(qa.fromArray(values, clip.last * 4).invert());
            worstTurn = Math.max(worstTurn, 2 * Math.atan2(Math.hypot(delta.x, delta.y, delta.z), Math.abs(delta.w)) * RAD);
            for (let frame = clip.last - span + 1; frame <= clip.last; frame++) {
                const w = smooth((frame - (clip.last - span)) / span);
                qb.copy(identity).slerp(delta, w).multiply(qa.fromArray(values, frame * 4)).toArray(values, frame * 4);
            }
        }
        const gap = [0, 1, 2].map((j) => clip.hips[j] - clip.hips[clip.last * 3 + j]);
        for (let frame = clip.last - span + 1; frame <= clip.last; frame++) {
            const w = smooth((frame - (clip.last - span)) / span);
            for (let j = 0; j < 3; j++) clip.hips[frame * 3 + j] += gap[j] * w;
        }
        return { turn: worstTurn, hips: Math.hypot(...gap) };
    };
    /** Neighbouring keys on the same side of the quaternion sphere (q and -q are one rotation) */
    const untangle = (clip) => {
        for (const values of clip.rot.values()) {
            for (let frame = 1; frame <= clip.last; frame++) {
                const a = (frame - 1) * 4;
                const b = frame * 4;
                if (values[a] * values[b] + values[a + 1] * values[b + 1] + values[a + 2] * values[b + 2] + values[a + 3] * values[b + 3] < 0) for (let j = 0; j < 4; j++) values[b + j] = -values[b + j];
            }
        }
    };

    // ── Forward kinematics over a clip: where each joint is, metres, his own frame (he faces +z) ──
    const world = rig.map(() => new Matrix4());
    const local = new Matrix4();
    const position = new Vector3();
    const scale = new Vector3();
    /** `frame` may fall between two keys (the stroll is measured at 120 a second) */
    const pose = (clip, frame) => {
        const f0 = Math.min(clip.last, Math.floor(frame));
        const f1 = Math.min(clip.last, f0 + 1);
        const u = frame - f0;
        for (let i = 0; i < rig.length; i++) {
            const entry = rig[i];
            const values = clip.rot.get(entry.name);
            if (values) {
                qa.fromArray(values, f0 * 4);
                if (u > 0) qa.slerp(qb.fromArray(values, f1 * 4), u);
            } else qa.fromArray(entry.r);
            if (entry.name === "Hips") position.set(...[0, 1, 2].map((j) => clip.hips[f0 * 3 + j] + (clip.hips[f1 * 3 + j] - clip.hips[f0 * 3 + j]) * u));
            else position.fromArray(entry.t);
            local.compose(position, qa, scale.fromArray(entry.s));
            if (entry.parent < 0) world[i].copy(local);
            else world[i].multiplyMatrices(world[entry.parent], local);
        }
        return world;
    };
    const at = (matrices, name) => new Vector3().setFromMatrixPosition(matrices[rigIndex.get(name)]);
    /** The way his hips face: the yaw of the line between his hip joints, degrees, + to his left */
    const hipYaw = (matrices) => {
        const line = at(matrices, "LeftUpLeg").sub(at(matrices, "RightUpLeg"));
        return Math.atan2(-line.z, line.x) * RAD;
    };

    // ── The skinned mesh over a clip (the source's own vertices: the same mesh as the first file's) ──
    const vertexPositions = prim.getAttribute("POSITION").getArray();
    const vertexJoints = prim.getAttribute("JOINTS_0").getArray();
    const vertexWeights = prim.getAttribute("WEIGHTS_0").getArray();
    const inverseBind = skin.getInverseBindMatrices().getArray();
    const vertexCount = vertexPositions.length / 3;
    /** The joint that holds most of each vertex */
    const owner = new Array(vertexCount);
    for (let i = 0; i < vertexCount; i++) {
        let best = 0;
        for (let k = 1; k < 4; k++) if (vertexWeights[i * 4 + k] > vertexWeights[i * 4 + best]) best = k;
        owner[i] = jointNames[vertexJoints[i * 4 + best]];
    }
    const skinMatrices = jointNames.map(() => new Matrix4());
    const skinned = new Float32Array(vertexCount * 3);
    const corner = new Vector3();
    const sum = new Vector3();
    const skinAt = (clip, frame) => {
        const matrices = pose(clip, frame);
        jointNames.forEach((name, i) => skinMatrices[i].multiplyMatrices(matrices[rigIndex.get(name)], local.fromArray(inverseBind, i * 16)));
        for (let i = 0; i < vertexCount; i++) {
            sum.set(0, 0, 0);
            for (let k = 0; k < 4; k++) {
                const weight = vertexWeights[i * 4 + k];
                if (!weight) continue;
                sum.addScaledVector(corner.fromArray(vertexPositions, i * 3).applyMatrix4(skinMatrices[vertexJoints[i * 4 + k]]), weight);
            }
            sum.toArray(skinned, i * 3);
        }
        return skinned;
    };

    // ── Build the nine ───────────────────────────────────────────────────────────────────────
    const sources = new Map(root.listAnimations().map((animation) => [animation.getName(), animation]));
    const clips = {};
    const notes = [];
    for (const [name, move] of Object.entries(MOVES)) {
        const clip = cut(readClip(sources.get(move.source)), move);
        if (move.close) {
            const closed = close(clip, move.close);
            notes.push(`${name}: loop closed over the last ${move.close} s (the last key was ${closed.turn.toFixed(1)} degrees and ${(closed.hips / 100).toFixed(4)} m from the first)`);
        }
        untangle(clip);
        clips[name] = clip;
    }
    // A looping clip that was not closed must already meet itself
    for (const [name, move] of Object.entries(MOVES)) {
        if (!move.loop) continue;
        const clip = clips[name];
        let worst = 0;
        for (const values of clip.rot.values()) worst = Math.max(worst, turnBetween(qa.fromArray(values, 0), qb.fromArray(values, clip.last * 4)));
        if (worst > 1.5) fail(`${name} loops but its last key is ${worst.toFixed(1)} degrees from its first`);
        notes.push(`${name}: loops, last key ${worst.toFixed(2)} degrees from the first`);
    }

    // ── Measure ──────────────────────────────────────────────────────────────────────────────
    const round = (value, digits = 4) => +value.toFixed(digits);
    const xyz = (v) => [round(v.x), round(v.y), round(v.z)];
    const xz = (v) => [round(v.x), round(v.z)];
    const facts = { clips: {}, pelvis: {}, ankles: {}, stance: {}, stanceMid: {}, notes };
    for (const [name, clip] of Object.entries(clips)) {
        const first = pose(clip, 0);
        const start = { hips: at(first, "Hips"), left: at(first, "LeftFoot"), right: at(first, "RightFoot"), yaw: hipYaw(first) };
        const lastPose = pose(clip, clip.last);
        const end = { hips: at(lastPose, "Hips"), left: at(lastPose, "LeftFoot"), right: at(lastPose, "RightFoot") };
        let yawMin = Infinity;
        let yawMax = -Infinity;
        for (let frame = 0; frame <= clip.last; frame++) {
            const yaw = hipYaw(pose(clip, frame));
            yawMin = Math.min(yawMin, yaw);
            yawMax = Math.max(yawMax, yaw);
        }
        facts.clips[name] = { duration: round(clip.last / MOVES_FPS), loop: MOVES[name].loop, frames: clip.last + 1 };
        facts.pelvis[name] = { start: xyz(start.hips), end: xyz(end.hips) };
        facts.ankles[name] = { start: { left: xz(start.left), right: xz(start.right) }, end: { left: xz(end.left), right: xz(end.right) } };
        facts.stance[name] = round(start.yaw, 1);
        facts.stanceMid[name] = round((yawMin + yawMax) / 2, 1);
    }

    // The stroll: an in-place walk, three cycles. How far a planted foot travels back in one
    {
        const clip = clips.stroll;
        const step = 1 / 120;
        const frames = [];
        for (let t = 0; t <= clip.last / MOVES_FPS + 1e-6; t += step) {
            const matrices = pose(clip, t * MOVES_FPS);
            frames.push({ left: at(matrices, "LeftFoot"), right: at(matrices, "RightFoot"), leftToe: at(matrices, "LeftToeBase"), rightToe: at(matrices, "RightToeBase"), hips: at(matrices, "Hips") });
        }
        // A foot is planted flat while its ankle and its toe are both within 12 mm of their lowest
        const speeds = [];
        for (const side of ["left", "right"]) {
            const ankleFloor = Math.min(...frames.map((frame) => frame[side].y));
            const toeFloor = Math.min(...frames.map((frame) => frame[`${side}Toe`].y));
            const flat = (frame) => frame[side].y - ankleFloor < 0.012 && frame[`${side}Toe`].y - toeFloor < 0.012;
            for (let i = 1; i < frames.length; i++) if (flat(frames[i]) && flat(frames[i - 1])) speeds.push(-(frames[i][side].z - frames[i - 1][side].z) / step);
        }
        if (speeds.length < 40) fail("the stroll has no planted-foot frames to measure");
        speeds.sort((a, b) => a - b);
        const speed = speeds[Math.floor(speeds.length / 2)];
        const spread = speeds[Math.floor(speeds.length * 0.9)] - speeds[Math.floor(speeds.length * 0.1)];
        // One cycle each time the left foot passes the right going forward
        let cycles = 0;
        for (let i = 1; i < frames.length; i++) if (frames[i - 1].left.z - frames[i - 1].right.z <= 0 && frames[i].left.z - frames[i].right.z > 0) cycles++;
        const hipsZ = frames.map((frame) => frame.hips.z);
        const drift = Math.max(...hipsZ) - Math.min(...hipsZ);
        const cycleSeconds = clip.last / MOVES_FPS / cycles;
        const strideMetres = speed * cycleSeconds;
        if (cycles !== EXPECT.stroll.cycles) fail(`the stroll has ${cycles} cycles, expected ${EXPECT.stroll.cycles}`);
        if (Math.abs(strideMetres - EXPECT.stroll.stride) > EXPECT.stroll.strideTolerance) fail(`the stroll's stride is ${strideMetres.toFixed(3)} m, expected ${EXPECT.stroll.stride} +/- ${EXPECT.stroll.strideTolerance}`);
        if (drift > 0.08) fail(`the stroll's hips travel ${drift} m: it has root motion, and the room moves him in code`);
        facts.stroll = { cycleSeconds: round(cycleSeconds), strideMetres: round(strideMetres), speed, spread, drift };
    }

    // The joined clips: what the plan's trims promised, measured on the result
    const headAndHands = (clip) => {
        let headMin = Infinity;
        let headMax = -Infinity;
        let handAhead = -Infinity;
        for (let frame = 0; frame <= clip.last; frame++) {
            const matrices = pose(clip, frame);
            const head = at(matrices, "head_end").y;
            headMin = Math.min(headMin, head);
            headMax = Math.max(headMax, head);
            handAhead = Math.max(handAhead, at(matrices, "LeftHand").z, at(matrices, "RightHand").z);
        }
        return { headMin, headMax, handAhead };
    };
    /** The largest turn any joint makes between two neighbouring keys, degrees: a pop at a join would show here */
    const fastest = (clip, from, to) => {
        let worst = 0;
        for (const values of clip.rot.values()) for (let frame = Math.max(1, from); frame <= Math.min(clip.last, to); frame++) worst = Math.max(worst, turnBetween(qa.fromArray(values, (frame - 1) * 4), qb.fromArray(values, frame * 4)));
        return worst;
    };
    {
        const clip = clips.dig;
        const { headMin, handAhead } = headAndHands(clip);
        if (headMin < EXPECT.digHeadMin) fail(`dig: the top of his head goes down to ${headMin.toFixed(3)} m, under ${EXPECT.digHeadMin}`);
        // The mesh itself: how far ahead of him anything of his gets, and how low he is beyond each
        // distance ahead (the crate stop stands him behind the pallet: this is what could touch it)
        const aheads = Array.from({ length: 16 }, (_, k) => +(0.4 + k * 0.02).toFixed(2));
        const lowest = aheads.map(() => Infinity);
        let meshAhead = -Infinity;
        let fingersAhead = -Infinity;
        let fingersLow = Infinity;
        let fingersHigh = -Infinity;
        for (let frame = 0; frame <= clip.last; frame++) {
            const vertices = skinAt(clip, frame);
            for (let i = 0; i < vertexCount; i++) {
                const y = vertices[i * 3 + 1];
                const z = vertices[i * 3 + 2];
                if (z > meshAhead) meshAhead = z;
                for (let k = 0; k < aheads.length; k++) if (z > aheads[k] && y < lowest[k]) lowest[k] = y;
                if (owner[i] === "LeftHand" || owner[i] === "RightHand") {
                    if (z > fingersAhead) fingersAhead = z;
                    if (z > 0.3) {
                        fingersLow = Math.min(fingersLow, y);
                        fingersHigh = Math.max(fingersHigh, y);
                    }
                }
            }
        }
        const joinFrame = Math.round(MOVES.dig.keep[0][1] * MOVES_FPS);
        facts.dig = {
            headTopMin: round(headMin, 3),
            wristAhead: round(handAhead, 3),
            fingersAhead: round(fingersAhead, 3),
            meshAhead: round(meshAhead, 3),
            fingersHeight: [round(fingersLow, 3), round(fingersHigh, 3)],
            lowestBeyond: aheads.map((ahead, k) => [ahead, Number.isFinite(lowest[k]) ? round(lowest[k], 3) : null]),
            joinDegreesAFrame: round(fastest(clip, joinFrame - 6, joinFrame + 6), 2),
            clipDegreesAFrame: round(fastest(clip, 1, clip.last), 2),
        };
    }
    {
        const clip = clips.sitStretch;
        const { headMin, headMax } = headAndHands(clip);
        if (headMin < EXPECT.stretchHeadMin) fail(`sitStretch: the top of his head goes down to ${headMin.toFixed(3)} m, under ${EXPECT.stretchHeadMin}: is the recline still in it?`);
        const joinFrame = Math.round(MOVES.sitStretch.keep[0][1] * MOVES_FPS);
        const matrices = pose(clip, joinFrame);
        const hands = [at(matrices, "LeftHand").y, at(matrices, "RightHand").y];
        facts.sitStretch = {
            headTop: [round(headMin, 3), round(headMax, 3)],
            handsAtHold: hands.map((y) => round(y, 3)),
            joinDegreesAFrame: round(fastest(clip, joinFrame - 6, joinFrame + 6), 2),
            clipDegreesAFrame: round(fastest(clip, 1, clip.last), 2),
        };
    }
    // Seated: the hips joint's height, and the mesh under it (what rests on the cushion) and behind it
    {
        const seatOf = (clip, frame) => {
            const matrices = pose(clip, frame);
            const hips = at(matrices, "Hips");
            const vertices = skinAt(clip, frame);
            let under = Infinity;
            let heel = Infinity;
            let sole = Infinity;
            let back = Infinity;
            for (let i = 0; i < vertexCount; i++) {
                const y = vertices[i * 3 + 1];
                const z = vertices[i * 3 + 2] - hips.z;
                // (his pelvis and thighs only: in the sitting clips his heels and calves are tucked right under the joint)
                if ((owner[i] === "Hips" || owner[i] === "LeftUpLeg" || owner[i] === "RightUpLeg") && z > -0.2 && z <= 0 && y < under) under = y;
                if (y < 0.12 && z < heel) heel = z;
                if (y < sole) sole = y;
                if (y > hips.y - 0.1 && y < hips.y + 0.1 && z < back) back = z;
            }
            return { hipsY: round(hips.y, 3), under: round(under, 3), heelAhead: round(heel, 3), sole: round(sole, 3), backBehind: round(-back, 3) };
        };
        facts.seat = {
            sitDown: seatOf(clips.sitDown, clips.sitDown.last),
            sitIdle: seatOf(clips.sitIdle, 0),
            sitStretch: seatOf(clips.sitStretch, 0),
            standUp: seatOf(clips.standUp, 0),
        };
        const standing = facts.pelvis.sitDown.start[1];
        const seated = facts.pelvis.sitDown.end[1];
        if (Math.abs(standing - EXPECT.hips.standing) > EXPECT.hips.tolerance || Math.abs(seated - EXPECT.hips.seated) > EXPECT.hips.tolerance) fail(`sitDown takes his hips from ${standing} to ${seated} m, expected ${EXPECT.hips.standing} to ${EXPECT.hips.seated}`);
        for (const name of ["sitIdle", "sitStretch"]) if (Math.abs(facts.pelvis[name].start[1] - EXPECT.hips.seated) > EXPECT.hips.tolerance) fail(`${name}: his hips sit at ${facts.pelvis[name].start[1]} m, expected ${EXPECT.hips.seated}`);
        facts.hips = { standing: round(standing, 3), seated: round(seated, 3) };
    }
    // The pelvis between the clips the room fades across: why the room holds the pelvis, not the root
    {
        const gap = (a, b) => round(Math.hypot(...[0, 1, 2].map((j) => facts.pelvis[a].end[j] - facts.pelvis[b].start[j])), 3);
        facts.pelvisGaps = { "sitDown>sitIdle": gap("sitDown", "sitIdle"), "sitIdle>sitStretch": gap("sitIdle", "sitStretch"), "sitStretch>sitIdle": gap("sitStretch", "sitIdle"), "sitIdle>standUp": gap("sitIdle", "standUp") };
    }
    // The first file's clips through the same measure, to show the stance means what CLIP_STANCE means
    if (ctx.shippedClips) {
        facts.shippedStance = {};
        for (const animation of shippedRoot.listAnimations()) {
            let duration = 0;
            const tracks = new Map();
            for (const channel of animation.listChannels()) {
                const sampler = channel.getSampler();
                duration = Math.max(duration, sampler.getInput().getMax([])[0]);
                tracks.set(`${channel.getTargetNode().getName()}.${channel.getTargetPath()}`, sampler);
            }
            const last = Math.round(duration * MOVES_FPS);
            const clip = emptyClip(last);
            const sampleInto = (sampler, out, size, rest) => {
                for (let frame = 0; frame <= last; frame++) {
                    if (!sampler) {
                        for (let j = 0; j < size; j++) out[frame * size + j] = rest[j];
                        continue;
                    }
                    const times = sampler.getInput().getArray();
                    const values = sampler.getOutput().getArray();
                    const t = frame / MOVES_FPS;
                    let i = 0;
                    while (i < times.length - 1 && times[i + 1] <= t) i++;
                    const j = Math.min(i + 1, times.length - 1);
                    const u = j === i ? 0 : Math.min(1, Math.max(0, (t - times[i]) / (times[j] - times[i])));
                    if (size === 4) qa.fromArray(values, i * 4).normalize().slerp(qb.fromArray(values, j * 4).normalize(), u).toArray(out, frame * 4); // read back as 16-bit integers
                    else for (let k = 0; k < size; k++) out[frame * size + k] = values[i * size + k] + (values[j * size + k] - values[i * size + k]) * u;
                }
            };
            for (const name of turning) sampleInto(tracks.get(`${name}.rotation`), clip.rot.get(name), 4, shippedNode.get(name).getRotation());
            sampleInto(tracks.get("Hips.translation"), clip.hips, 3, shippedNode.get("Hips").getTranslation());
            let yawMin = Infinity;
            let yawMax = -Infinity;
            for (let frame = 0; frame <= last; frame++) {
                const yaw = hipYaw(pose(clip, frame));
                yawMin = Math.min(yawMin, yaw);
                yawMax = Math.max(yawMax, yaw);
            }
            facts.shippedStance[animation.getName()] = round((yawMin + yawMax) / 2, 1);
        }
    }

    // ── The glb: the joints and the nine clips, nothing else ──────────────────────────────────
    for (const animation of root.listAnimations()) {
        for (const channel of animation.listChannels()) channel.dispose();
        for (const sampler of animation.listSamplers()) sampler.dispose();
        animation.dispose();
    }
    for (const node of root.listNodes()) {
        if (node.getMesh()) {
            node.dispose();
            continue;
        }
        // The first file's rest values (two upper legs sit 1.2 mm from the source's): a dropped track means these
        const shipped = shippedNode.get(node.getName());
        if (shipped) node.setTranslation(shipped.getTranslation()).setRotation(shipped.getRotation()).setScale(shipped.getScale());
    }
    for (const mesh of root.listMeshes()) {
        for (const primitive of mesh.listPrimitives()) primitive.dispose();
        mesh.dispose();
    }
    for (const entry of root.listSkins()) entry.dispose();
    for (const material of root.listMaterials()) material.dispose();
    for (const texture of root.listTextures()) texture.dispose();
    for (const [name, clip] of Object.entries(clips)) {
        const animation = doc.createAnimation(name);
        const times = doc.createAccessor().setType("SCALAR").setArray(Float32Array.from({ length: clip.last + 1 }, (_, frame) => frame / MOVES_FPS)).setBuffer(buffer);
        const add = (node, path, type, values) => {
            const output = doc.createAccessor().setType(type).setArray(Float32Array.from(values)).setBuffer(buffer);
            const sampler = doc.createAnimationSampler().setInput(times).setOutput(output).setInterpolation("LINEAR");
            animation.addSampler(sampler);
            animation.addChannel(doc.createAnimationChannel().setTargetNode(node).setTargetPath(path).setSampler(sampler));
        };
        add(sourceNode.get("Hips"), "translation", "VEC3", clip.hips);
        for (const name of turning) add(sourceNode.get(name), "rotation", "VEC4", clip.rot.get(name));
    }
    // keepLeaves: head_end and headfront have no tracks and no children, and are joints all the same
    await doc.transform(prune({ keepAttributes: true, keepLeaves: true }), dedup());
    doc.createExtension(EXTMeshoptCompression).setRequired(true).setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.FILTER });
    const glb = Buffer.from(await io.writeBinary(doc));

    // ── Read it back: what the room will load ────────────────────────────────────────────────
    const packed = (await io.readBinary(new Uint8Array(glb))).getRoot();
    if (packed.listMeshes().length || packed.listSkins().length || packed.listMaterials().length || packed.listTextures().length) {
        fail(`moves: ${packed.listMeshes().length} meshes, ${packed.listSkins().length} skins, ${packed.listMaterials().length} materials, ${packed.listTextures().length} textures are still inside`);
    }
    const packedNames = new Set(packed.listNodes().map((node) => node.getName()));
    for (const name of jointNames) if (!packedNames.has(name)) fail(`moves: no joint ${name}`);
    const packedClips = packed.listAnimations();
    if (packedClips.length !== Object.keys(MOVES).length || packedClips.some((animation) => !MOVES[animation.getName()])) fail(`moves: clips are ${packedClips.map((animation) => animation.getName()).join(", ")}`);
    let worstRotation = 0;
    let worstHips = 0;
    for (const animation of packedClips) {
        const clip = clips[animation.getName()];
        const channels = animation.listChannels();
        if (channels.length !== EXPECT.channels) fail(`moves: ${animation.getName()} has ${channels.length} tracks, expected ${EXPECT.channels}`);
        for (const channel of channels) {
            const name = channel.getTargetNode().getName();
            const path = channel.getTargetPath();
            const times = channel.getSampler().getInput().getArray();
            const values = channel.getSampler().getOutput().getArray();
            if (times.length !== clip.last + 1 || Math.abs(times[clip.last] - clip.last / MOVES_FPS) > 1e-5) fail(`moves: ${animation.getName()} ${name}.${path} has ${times.length} keys to ${times[times.length - 1]} s`);
            if (path === "rotation") {
                const want = clip.rot.get(name) ?? fail(`moves: ${animation.getName()} turns ${name}`);
                for (let frame = 0; frame <= clip.last; frame++) worstRotation = Math.max(worstRotation, turnBetween(qa.fromArray(want, frame * 4), qb.fromArray(values, frame * 4)));
            } else if (path === "translation" && name === "Hips") {
                for (let i = 0; i < values.length; i++) worstHips = Math.max(worstHips, Math.abs(values[i] - clip.hips[i]));
            } else fail(`moves: ${animation.getName()} has a ${name}.${path} track`);
        }
    }
    // The packer stores rotations in 16 bits and the hips in a short float: both must stay invisible
    if (worstRotation > 0.05) fail(`moves: packing turned a joint by ${worstRotation} degrees`);
    if (worstHips > 0.05) fail(`moves: packing moved the hips by ${worstHips} cm`);
    if (glb.length > MOVES_CAP) fail(`the moves glb is ${glb.length} bytes, over its cap of ${MOVES_CAP}`);
    facts.packing = { rotationDegrees: worstRotation, hipsCentimetres: worstHips, heldOffRest: worstHeld };
    facts.seconds = round(Object.values(facts.clips).reduce((total, clip) => total + clip.duration, 0), 2);
    log(`moves: ${Object.entries(facts.clips).map(([name, clip]) => `${name} ${clip.duration.toFixed(3)} s${clip.loop ? " (loop)" : ""}`).join(", ")}`);
    return { glb, facts };
}

/** The generated module the room reads (src/lib/room/cashier/moves.generated.ts) */
export function renderMoves({ file, bytes, facts, sourceSha }) {
    const names = Object.keys(MOVES);
    const list = (values) => `[${values.map((value) => (value === null ? "null" : value)).join(", ")}]`;
    const clipLines = names.map((name) => `        ${name}: { duration: ${facts.clips[name].duration}, loop: ${facts.clips[name].loop} },`).join("\n");
    const pelvisLines = names.map((name) => `        ${name}: { start: ${list(facts.pelvis[name].start)}, end: ${list(facts.pelvis[name].end)} },`).join("\n");
    const ankle = (feet) => `{ left: ${list(feet.left)}, right: ${list(feet.right)} }`;
    const ankleLines = names.map((name) => `        ${name}: { start: ${ankle(facts.ankles[name].start)}, end: ${ankle(facts.ankles[name].end)} },`).join("\n");
    const stanceLine = (table) => names.map((name) => `${name}: ${table[name]}`).join(", ");
    return `// GENERATED by scripts/room/cashier/pack.mjs. Do not edit: re-run the script after the clips
// change. Imported at build time by the cashier's own lazy code, never by the room's first frame.

export const CASHIER_MOVES = {
    /** Nine more clips for the first file's skeleton, bound by joint name: no mesh, no skin, no material, no texture; meshopt */
    glb: { file: "${file}", bytes: ${bytes} },
    /** Clip lengths, seconds (plain ${MOVES_FPS} fps keys), and which ones meet themselves */
    clips: {
${clipLines}
    },
    /** The stroll is in place: one cycle (of three in the clip), and how far a planted foot travels back in it */
    stroll: { cycleSeconds: ${facts.stroll.cycleSeconds}, strideMetres: ${facts.stroll.strideMetres} },
    /** Seconds into sitStretch where his hands are on his head */
    sitStretchHold: ${SIT_STRETCH_HOLD},
    /** Metres, his own frame (he faces +z, +x is his left): the hips joint at the clip's first and last frame */
    pelvis: {
${pelvisLines}
    },
    /** Metres, his own frame: the ankles at the first and last frame, [x, z] */
    ankles: {
${ankleLines}
    },
    /** Degrees, + to his left: the way his hips face at the first frame… */
    stance: { ${stanceLine(facts.stance)} },
    /** …and the middle of where they face through the clip (what CLIP_STANCE holds for the first six) */
    stanceMid: { ${stanceLine(facts.stanceMid)} },
    /** Metres: the hips joint's height standing and seated (sitDown's first and last frame) */
    hips: { standing: ${facts.hips.standing}, seated: ${facts.hips.seated} },
    /**
     * The trimmed bend-over, measured on the skinned mesh, metres in his own frame: the lowest the
     * top of his head goes, how far ahead of him his wrists and his fingertips reach, how high his
     * hands are while they are more than 0.3 ahead, and the lowest any part of him is beyond each
     * distance ahead ([ahead, height]; null: nothing of his gets that far). "Ahead" is along the
     * clip's own +z from his root, before the room turns or shifts the root to plant his feet
     */
    dig: {
        headTopMin: ${facts.dig.headTopMin},
        wristAhead: ${facts.dig.wristAhead},
        fingersAhead: ${facts.dig.fingersAhead},
        fingersHeight: ${list(facts.dig.fingersHeight)},
        lowestBeyond: [${facts.dig.lowestBeyond.map((pair) => list(pair)).join(", ")}],
    },
    /**
     * Seated, metres: the hips joint's height in the clip, the lowest of his pelvis and thighs from
     * the joint back (what rests on a seat whose front edge is under the joint), how far ahead of the joint the backs of his heels are (negative:
     * behind it) and how far behind it his back is. sitDown at its last frame, the others at their first
     */
    seat: {
${["sitDown", "sitIdle", "sitStretch", "standUp"].map((name) => `        ${name}: { hips: ${facts.seat[name].hipsY}, under: ${facts.seat[name].under}, heelAhead: ${facts.seat[name].heelAhead}, backBehind: ${facts.seat[name].backBehind} },`).join("\n")}
    },
    /** sha256 of what it was packed from */
    sources: {
        "${MOVES_SOURCE}": "${sourceSha}",
    },
} as const;

export type CashierMove = keyof typeof CASHIER_MOVES.clips;
`;
}
