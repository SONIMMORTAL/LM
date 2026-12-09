"use client";
"use no memo";

import type { WebGLRenderer } from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { KTX2Loader } from "three/examples/jsm/loaders/KTX2Loader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { BASIS_PATH } from "@/lib/room/bake/manifest";
import { useRoomStore } from "../store";

/**
 * The baked room's loaders, one of each for the page (KTX2Loader warns about more than one):
 * GLTFLoader with KTX2 (Basis, self-hosted transcoder under three's version) and meshopt.
 *
 *  - bootBakeLoaders: RoomExperience's setup, before the canvas exists. Starts fetching the
 *    transcoder at once (init() needs no renderer).
 *  - attachBakeRenderer: every canvas mount (RoomCanvas onCreated), before the first frame.
 *    detectSupport reads only renderer.extensions; the workers are created lazily at the first
 *    transcode and read the config then, so this is in time. Same device on every remount.
 *  - releaseBakeWorkers: once nothing is left to transcode for this tier (Low after its first
 *    frame, Mid/High after their upgrade swap). Ends the workers and their wasm heaps; the
 *    loaders come back at the next ktx2Loader() (a tier change's upgrades), the transcoder from
 *    the immutable HTTP cache.
 *  - disposeBakeLoaders: the room unmounting (terminates the workers).
 */

export interface BakeFormats {
    astc: boolean;
    bptc: boolean;
    etc2: boolean;
    s3tc: boolean;
    maxTextureSize: number;
}

let booted = false;
let workerLimit = 1;
let gltf: GLTFLoader | null = null;
let ktx2: KTX2Loader | null = null;
/** The renderer of the last canvas (detectSupport for a loader made again later) */
let renderer: WebGLRenderer | null = null;
/** The first lightmap's own loader where it would otherwise come out as ETC1 or BC1 (see lightmapKtx2Loader) */
let rgba: KTX2Loader | null = null;
/** Whether the shared loader's UASTC transcode lands in a block format other than ASTC or BPTC */
let lossyLightmap = false;
let formats: BakeFormats = { astc: false, bptc: false, etc2: false, s3tc: false, maxTextureSize: 0 };
let resolveReady: () => void = () => {};
let ready: Promise<void> = newReady();

function newReady(): Promise<void> {
    return new Promise<void>((resolve) => {
        resolveReady = resolve;
    });
}

function makeLoaders(): void {
    ktx2 = new KTX2Loader().setTranscoderPath(BASIS_PATH).setWorkerLimit(workerLimit);
    // Starts the transcoder's js + wasm now; a failure surfaces in init() or the first transcode (loadBakedRoom rejects)
    ktx2.init().catch(() => {});
    if (renderer) ktx2.detectSupport(renderer);
    gltf = new GLTFLoader().setKTX2Loader(ktx2).setMeshoptDecoder(MeshoptDecoder);
}

/** Idempotent: one set of loaders until disposeBakeLoaders */
export function bootBakeLoaders(isPhone: boolean): void {
    if (booted) return;
    booted = true;
    workerLimit = isPhone ? 1 : 2;
    makeLoaders();
}

/**
 * Detect the compressed formats on this renderer and let loads start. A device without WebGL2
 * or with textures under 1024 px can't take the bake: the room goes live. No-op when the
 * loaders weren't booted (?bake=0, or already live). Returns whether the bake can run here.
 */
export function attachBakeRenderer(gl: WebGLRenderer): boolean {
    if (!booted) return false;
    const caps = gl.capabilities;
    if (!caps.isWebGL2 || caps.maxTextureSize < 1024) {
        useRoomStore.getState().fallBackToLive("device");
        return false;
    }
    renderer = gl;
    ktx2?.detectSupport(gl);
    const has = (name: string) => gl.extensions.has(name);
    formats = {
        astc: has("WEBGL_compressed_texture_astc"),
        bptc: has("EXT_texture_compression_bptc"),
        etc2: has("WEBGL_compressed_texture_etc"),
        s3tc: has("WEBGL_compressed_texture_s3tc"),
        maxTextureSize: caps.maxTextureSize,
    };
    // The same test as KTX2Loader.detectSupport's UASTC target order (ASTC, BPTC, then ETC/S3TC/PVRTC)
    const otherBlock =
        has("WEBGL_compressed_texture_etc1") || formats.etc2 || formats.s3tc || has("WEBGL_compressed_texture_pvrtc") || has("WEBKIT_WEBGL_compressed_texture_pvrtc");
    lossyLightmap = !formats.astc && !formats.bptc && otherBlock;
    resolveReady();
    return true;
}

/** Resolves after the first attachBakeRenderer since boot */
export function whenBakeLoadersReady(): Promise<void> {
    return ready;
}

export function gltfLoader(): GLTFLoader {
    if (!booted) throw new Error("bake loaders not booted");
    if (!gltf) makeLoaders();
    return gltf!;
}

export function ktx2Loader(): KTX2Loader {
    if (!booted) throw new Error("bake loaders not booted");
    if (!ktx2) makeLoaders();
    return ktx2!;
}

/** End the shared loaders' workers (nothing left to transcode for now); ktx2Loader() makes them again */
export function releaseBakeWorkers(): void {
    ktx2?.dispose();
    ktx2 = null;
    gltf = null;
    releaseLightmapKtx2Loader();
}

/**
 * The loader for lm-rest-1024 (the first frame's lightmap, every tier). The shared loader picks
 * ASTC, then BPTC, then ETC2/ETC1, then S3TC: without ASTC or BPTC the lightmap would land as
 * ETC1 or BC1, whose colour blocks show as green and blue blotches on the white walls. There it
 * gets its own loader with every block format off, so it decodes to RGBA8 (4 MiB on the GPU, not
 * 0.5); the glb's own textures keep the shared loader's choice. Created at the first call;
 * releaseLightmapKtx2Loader ends it once the lightmap is in.
 */
export function lightmapKtx2Loader(): KTX2Loader {
    if (!lossyLightmap) return ktx2Loader();
    if (!rgba) {
        rgba = new KTX2Loader().setTranscoderPath(BASIS_PATH).setWorkerLimit(1);
        rgba.workerConfig = {
            astcSupported: false,
            astcHDRSupported: false,
            etc1Supported: false,
            etc2Supported: false,
            dxtSupported: false,
            bptcSupported: false,
            pvrtcSupported: false,
        };
    }
    return rgba;
}

/** End lightmapKtx2Loader's own loader (its worker and transcoder), if it made one */
export function releaseLightmapKtx2Loader(): void {
    rgba?.dispose();
    rgba = null;
}

/** What the last attached renderer supports (all false before attachBakeRenderer) */
export function bakeFormats(): BakeFormats {
    return formats;
}

/** The manifests' requires.any_of: the big lightmaps and lm-dyn need ASTC or BPTC (ETC1 transcoding errs 14-25 codes) */
export function bigLightmapSupported(): boolean {
    return formats.astc || formats.bptc;
}

export function disposeBakeLoaders(): void {
    releaseBakeWorkers();
    booted = false;
    renderer = null;
    lossyLightmap = false;
    formats = { astc: false, bptc: false, etc2: false, s3tc: false, maxTextureSize: 0 };
    ready = newReady();
}
