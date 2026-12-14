"use client";
"use no memo";

import {
    AnimationMixer,
    LinearFilter,
    LinearMipmapLinearFilter,
    LoopOnce,
    LoopRepeat,
    Matrix4,
    SRGBColorSpace,
    Sphere,
    Texture,
    Vector3,
    type AnimationAction,
    type AnimationClip,
    type Bone,
    type Group,
    type Object3D,
    type SkinnedMesh,
} from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { CASHIER_BASE, CASHIER_MANIFEST, type CashierClip, type CashierTextureSize } from "@/lib/room/cashier/manifest.generated";
import { CASHIER_MOVES, type CashierMove } from "@/lib/room/cashier/moves.generated";
import { CASHIER } from "@/lib/room/stations";

/**
 * The cashier's files (public/room/cashier: one meshopt glb with his mesh, 24 joints and six
 * clips, and his colour texture as WebP), loaded once per visit and kept in module scope, as the
 * baked room is: a tier change, the context-loss ladder or the film-look rebuild remount the
 * canvas, and the new scene/Cashier takes the same objects (no download, no parse; three uploads
 * the kept CPU data again on first use). Never add `root` with <primitive>: add it to a
 * React-owned group imperatively and remove it in the cleanup.
 *
 * His own GLTFLoader with meshopt and nothing else: the bake's loaders carry the KTX2 transcoder,
 * are not booted under ?bake=0 and are released after the bake's upgrades. The texture is fetched,
 * decoded off the main thread (createImageBitmap) and wrapped; the bitmap is kept (not closed),
 * so a restored context or a new renderer can upload it again.
 *
 * Nothing here runs before the room is ready: scene/Cashier asks at the first idle moment after.
 *
 * His second file (cashier-moves: nine more clips for the same 24 joints, no mesh, no texture) is
 * asked for later still, once he is in the room and showing (loadCashierMoves), and bound to the
 * same mixer by joint name. It is allowed to be missing: without it he keeps the counter routine,
 * the living idle and his lines, and never goes wandering.
 */

/** The joints the scene reads or turns */
const JOINTS = ["Hips", "Spine", "neck", "Head", "head_end", "headfront", "LeftShoulder", "RightShoulder", "LeftFoot", "RightFoot", "LeftToeBase", "RightToeBase", "LeftHand", "RightHand"] as const;
export type CashierJoint = (typeof JOINTS)[number];

export interface CashierAsset {
    /** gltf.scene: the armature and the skinned mesh. Moved and turned as a whole */
    root: Group;
    mesh: SkinnedMesh;
    joints: Record<CashierJoint, Bone>;
    clips: Record<CashierClip, AnimationClip>;
    /** One mixer for the visit: the pose he is in survives a canvas remount */
    mixer: AnimationMixer;
    actions: Record<CashierClip, AnimationAction>;
    /** The nine clips of his second file on the same mixer; null until (unless) it is in */
    moves: Record<CashierMove, AnimationAction> | null;
    /** His colour texture at the size loaded now (the bitmap is its image) */
    texture: Texture;
    size: CashierTextureSize;
}

const CLIP_NAMES = Object.keys(CASHIER_MANIFEST.clips) as CashierClip[];
const MOVE_NAMES = Object.keys(CASHIER_MOVES.clips) as CashierMove[];

/**
 * Fetch, parse and decode must be done in this long, or the room goes on without him. Long on
 * purpose: slow is not broken. His half megabyte shares the line with the room's own late
 * downloads, and at 1 Mbps it took more than the 8 s this used to be, which dropped him for the
 * whole visit of exactly the phone visitor who opens at New releases to see him. A real failure
 * (a 404, a blocked or broken file) still rejects at once; only a request that never answers
 * waits this long, and nothing waits on him meanwhile.
 */
const LOAD_TIMEOUT_MS = 45_000;

let cached: CashierAsset | null = null;
let pending: Promise<CashierAsset> | null = null;
/** The texture size the latest caller asked for (the tier's): whatever lands, this is the size he ends up with */
let wanted: CashierTextureSize | null = null;
/** A texture swap under way */
let swapping: Promise<void> | null = null;
/** Bumped by disposeCashier, so a load that lands afterwards is thrown away */
let generation = 0;
/** His second file on its way, whether its absence has been said, and whether it already failed this visit (it is not asked for again on every canvas remount) */
let movesPending: Promise<boolean> | null = null;
let movesWarned = false;
let movesFailed = false;

export function cashierUrl(file: string): string {
    return `${CASHIER_BASE}${file}`;
}

/** The texture size a tier draws him with: 512 on Low (1.3 MB on the GPU), 1024 on Mid and High (5.3 MB) */
export function cashierTextureSize(tier: "low" | "mid" | "high"): CashierTextureSize {
    return tier === "low" ? 512 : 1024;
}

/** The loaded cashier, or null before (or after disposeCashier) */
export function peekCashier(): CashierAsset | null {
    return cached;
}

function withTimeout<T>(promise: Promise<T>, what: string): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        const timer = window.setTimeout(() => reject(new Error(`${what} took over ${LOAD_TIMEOUT_MS / 1000} s`)), LOAD_TIMEOUT_MS);
        promise.then(
            (value) => {
                window.clearTimeout(timer);
                resolve(value);
            },
            (error: unknown) => {
                window.clearTimeout(timer);
                reject(error instanceof Error ? error : new Error(String(error)));
            },
        );
    });
}

async function fetchBitmap(size: CashierTextureSize): Promise<ImageBitmap> {
    const response = await fetch(cashierUrl(CASHIER_MANIFEST.textures[size].file));
    if (!response.ok) throw new Error(`texture ${response.status}`);
    const blob = await response.blob();
    // As stored: no flip (glTF UVs), no colour conversion, no premultiplying
    return createImageBitmap(blob, { imageOrientation: "none", premultiplyAlpha: "none", colorSpaceConversion: "none" });
}

function wrapBitmap(bitmap: ImageBitmap): Texture {
    const texture = new Texture(bitmap);
    texture.name = "cashier-base";
    texture.flipY = false;
    texture.colorSpace = SRGBColorSpace;
    texture.generateMipmaps = true;
    texture.minFilter = LinearMipmapLinearFilter;
    texture.magFilter = LinearFilter;
    texture.anisotropy = 4;
    texture.needsUpdate = true;
    return texture;
}

function noRaycast(): void {}

function build(scene: Group, animations: AnimationClip[], bitmap: ImageBitmap, size: CashierTextureSize): CashierAsset {
    let mesh: SkinnedMesh | null = null;
    const bones = new Map<string, Bone>();
    scene.traverse((object: Object3D) => {
        if ((object as SkinnedMesh).isSkinnedMesh) mesh = object as SkinnedMesh;
        if ((object as Bone).isBone) bones.set(object.name, object as Bone);
    });
    const skinned = mesh as SkinnedMesh | null;
    if (!skinned) throw new Error("no skinned mesh in the cashier glb");
    const joints = {} as Record<CashierJoint, Bone>;
    for (const name of JOINTS) {
        const bone = bones.get(name);
        if (!bone) throw new Error(`the cashier glb has no joint ${name}`);
        joints[name] = bone;
    }
    const clips = {} as Record<CashierClip, AnimationClip>;
    for (const name of CLIP_NAMES) {
        const clip = animations.find((candidate) => candidate.name === name);
        if (!clip) throw new Error(`the cashier glb has no clip ${name}`);
        clips[name] = clip;
    }

    // He is never picked through his mesh (a SkinnedMesh ray test skins every triangle): the
    // scene's hotspot is the hit box
    skinned.raycast = noRaycast;
    // A fixed sphere round his middle, big enough for every pose, in place of three's per-pose
    // one (which skins all 10k vertices to measure it). In the mesh's own frame, which the packer's
    // quantisation scales
    scene.updateMatrixWorld(true);
    const toMesh = new Matrix4().copy(skinned.matrixWorld).invert();
    skinned.boundingSphere = new Sphere(new Vector3(0, CASHIER.height / 2, 0.05), 0.8).applyMatrix4(toMesh);
    skinned.frustumCulled = true;

    const mixer = new AnimationMixer(scene);
    const actions = {} as Record<CashierClip, AnimationAction>;
    for (const name of CLIP_NAMES) {
        const action = mixer.clipAction(clips[name]);
        const loops = name === "walk" || name === "look";
        action.setLoop(loops ? LoopRepeat : LoopOnce, loops ? Infinity : 1);
        action.clampWhenFinished = true;
        action.enabled = true;
        action.setEffectiveWeight(0);
        action.play();
        // The walk's time comes from the distance walked, never from the clock
        if (name === "walk") action.paused = true;
        actions[name] = action;
    }
    return { root: scene, mesh: skinned, joints, clips, mixer, actions, moves: null, texture: wrapBitmap(bitmap), size };
}

/**
 * His second file: nine more clips, bound to the mixer he already has. Call once he is in the
 * room. Resolves true when they are in (at once if they already are), false if they can't be had
 * (a blocked or broken file, a timeout, or he was disposed meanwhile): never rejects, and says so
 * once. Their time is set by the routine, never by the clock, so every action stays paused.
 */
export function loadCashierMoves(): Promise<boolean> {
    const asset = cached;
    if (!asset) return Promise.resolve(false);
    if (asset.moves) return Promise.resolve(true);
    if (movesFailed) return Promise.resolve(false);
    if (movesPending) return movesPending;
    const startedIn = generation;
    const load = (async () => {
        try {
            const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
            const gltf = await withTimeout(loader.loadAsync(cashierUrl(CASHIER_MOVES.glb.file)), "the cashier's moves");
            if (startedIn !== generation || cached !== asset) return false;
            const found = new Map<CashierMove, AnimationClip>();
            for (const name of MOVE_NAMES) {
                const clip = gltf.animations.find((candidate) => candidate.name === name);
                if (!clip) throw new Error(`the cashier's moves have no clip ${name}`);
                // Every track must drive a joint he has: a track that binds to nothing would leave that joint to the bind pose
                for (const track of clip.tracks) {
                    const joint = track.name.slice(0, track.name.lastIndexOf("."));
                    if (!asset.root.getObjectByName(joint)) throw new Error(`the cashier has no joint ${joint} (clip ${name})`);
                }
                found.set(name, clip);
            }
            const moves = {} as Record<CashierMove, AnimationAction>;
            for (const name of MOVE_NAMES) {
                const action = asset.mixer.clipAction(found.get(name) as AnimationClip);
                const loops = CASHIER_MOVES.clips[name].loop;
                action.setLoop(loops ? LoopRepeat : LoopOnce, loops ? Infinity : 1);
                action.clampWhenFinished = true;
                action.enabled = true;
                action.setEffectiveWeight(0);
                action.play();
                action.paused = true;
                moves[name] = action;
            }
            asset.moves = moves;
            return true;
        } catch (error) {
            if (startedIn === generation) movesFailed = true;
            if (startedIn === generation && !movesWarned) {
                movesWarned = true;
                console.warn("[room] the cashier stays at the counter this visit:", error instanceof Error ? error.message : error);
            }
            return false;
        }
    })();
    movesPending = load;
    const settle = () => {
        if (movesPending === load) movesPending = null;
    };
    void load.then(settle, settle);
    return load;
}

/**
 * The cashier, once per visit, with the texture for `size`. Rejects on any fetch, parse or decode
 * error or after LOAD_TIMEOUT_MS: the caller leaves the room without him. The size asked for last
 * wins: a tier change while his files (or another size) are still on their way chains a swap, so
 * he never keeps the wrong size for the tier. A swap that fails leaves him with the size he has.
 */
export function loadCashier(size: CashierTextureSize): Promise<CashierAsset> {
    wanted = size;
    const base = cached ? Promise.resolve(cached) : (pending ?? startLoad(size));
    return base.then(matchSize);
}

function startLoad(size: CashierTextureSize): Promise<CashierAsset> {
    const startedIn = generation;
    const load = (async () => {
        const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
        const [gltf, bitmap] = await withTimeout(Promise.all([loader.loadAsync(cashierUrl(CASHIER_MANIFEST.glb.file)), fetchBitmap(size)]), "the cashier");
        if (startedIn !== generation) {
            bitmap.close();
            throw new Error("cashier disposed while loading");
        }
        cached = build(gltf.scene, gltf.animations, bitmap, size);
        return cached;
    })();
    pending = load;
    const settle = () => {
        if (pending === load) pending = null;
    };
    load.then(settle, settle);
    return load;
}

/** Swap until his texture is the size last asked for (one swap at a time; a newer ask is picked up on the next round) */
async function matchSize(asset: CashierAsset): Promise<CashierAsset> {
    const startedIn = generation;
    for (let round = 0; round < 4 && wanted !== null && asset.size !== wanted && startedIn === generation; round++) {
        swapping ??= swapCashierTexture(asset, wanted).finally(() => {
            swapping = null;
        });
        try {
            await swapping;
        } catch (error) {
            if (startedIn !== generation) throw error;
            // The other size can't be had (the line dropped mid-visit): he keeps the one he has
            console.warn("[room] the cashier keeps his texture:", error instanceof Error ? error.message : error);
            break;
        }
    }
    if (startedIn !== generation) throw new Error("cashier disposed while loading");
    return asset;
}

/** A tier change between Low and the others: the other size replaces the texture's image, and the old bitmap is let go */
async function swapCashierTexture(asset: CashierAsset, size: CashierTextureSize): Promise<void> {
    const startedIn = generation;
    const bitmap = await withTimeout(fetchBitmap(size), "the cashier's texture");
    // Disposed meanwhile, already this size, or no longer the size wanted (the tier changed again while this was on its way)
    if (cached !== asset || startedIn !== generation || asset.size === size || size !== wanted) {
        bitmap.close();
        return;
    }
    const old = asset.texture.image as ImageBitmap | null;
    // Free the GPU copy at the old size; three uploads the new image on the next draw
    asset.texture.dispose();
    asset.texture.image = bitmap;
    asset.texture.needsUpdate = true;
    asset.size = size;
    old?.close?.();
}

/** Free what a renderer holds of him (its buffers, bone texture and texture); the CPU data stays for the next one */
export function releaseCashierGpu(asset: CashierAsset): void {
    asset.mesh.geometry.dispose();
    asset.mesh.skeleton.dispose();
    asset.texture.dispose();
}

/** The end of the cashier for this visit (the room unmounting) */
export function disposeCashier(): void {
    generation++;
    const asset = cached;
    cached = null;
    pending = null;
    wanted = null;
    movesPending = null;
    movesWarned = false;
    movesFailed = false;
    if (!asset) return;
    asset.root.removeFromParent();
    asset.mixer.stopAllAction();
    asset.mixer.uncacheRoot(asset.root);
    releaseCashierGpu(asset);
    const material = asset.mesh.material;
    for (const one of Array.isArray(material) ? material : [material]) one.dispose();
    (asset.texture.image as ImageBitmap | null)?.close?.();
}
