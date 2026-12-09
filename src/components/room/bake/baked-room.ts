"use client";
"use no memo";

import type { Group, Material, Mesh, MeshStandardMaterial, Object3D, Texture } from "three";
import type { KTX2Loader } from "three/examples/jsm/loaders/KTX2Loader.js";
import { BAKE_BASE, BAKE_FIRST_FRAME_URLS, BAKE_SHARED } from "@/lib/room/bake/manifest";
import { clearPrefetched, takePrefetched } from "@/lib/room/bake/prefetch";
import { textureCache } from "../textures/texture-cache";
import { bakedUniforms, checkThreeChunks, lightmapTexture, patchReceiver, type BakedUniforms } from "./lightmap-material";
import { disposeBakeLoaders, gltfLoader, ktx2Loader, lightmapKtx2Loader, releaseLightmapKtx2Loader, whenBakeLoadersReady } from "./loaders";

/**
 * The baked room (public/room/bake: one glb for every tier + lm-rest-1024), loaded once per
 * visit and kept in module scope: a tier change, the context-loss ladder or the film-look
 * rebuild remount the canvas, and the new Shell takes the same object (no download, no
 * transcode; three uploads the kept CPU data again on first use). Never add these objects with
 * <primitive>: add them imperatively to a React-owned group and remove them in the cleanup.
 *
 * disposeBake() ends it (the room unmounting, or the fallback to the live room).
 */

export interface BakedRoom {
    /** gltf.scene, whole (every node carries the dequantising transform; every parent is identity) */
    root: Group;
    /** Node "shell.posters" (renderOrder 1; transparent, no depth writes; triangles in paste order) */
    posters: Mesh;
    /** Node "shell.wall-front" (a Group of 3 meshes): the front-wall cut-away hides it with the shutter */
    wallFront: Object3D;
    /** Node "shell.shutter.metal" */
    shutter: Object3D;
    /** By glTF node name (userData.name: GLTFLoader strips dots from .name) */
    nodes: ReadonlyMap<string, Object3D>;
    /** By glTF material name: every instance (GLTFLoader clones for vertex colours) */
    materials: ReadonlyMap<string, MeshStandardMaterial[]>;
    /** `${material}|${property}` → the glb's own texture (CPU data kept, for a step-down) */
    embedded: ReadonlyMap<string, Texture>;
    /** lm-rest-1024, through lightmapTexture() */
    firstLightmap: Texture;
    /** What the receivers use now; gains: material name → lightMapIntensity */
    state: { rest: Texture; dyn: Texture | null; gains: Map<string, number> };
}

/** The material properties a glb texture can sit in */
const TEXTURE_PROPERTIES = ["map", "roughnessMap", "metalnessMap", "normalMap", "aoMap", "emissiveMap"] as const;

let uniforms: BakedUniforms | null = null;
let cached: BakedRoom | null = null;
let pending: Promise<BakedRoom> | null = null;
/** Bumped by disposeBake, so a load that lands afterwards is thrown away */
let generation = 0;
/** Cache keys registered by registerBakeTexture (without the "bake:" prefix) */
const registered = new Set<string>();

/** The receivers' shared uniforms (module singleton, from BAKE_SHARED.constants; exists before any load) */
export function bakeUniforms(): BakedUniforms {
    uniforms ??= bakedUniforms(BAKE_SHARED.constants);
    return uniforms;
}

/** The loaded room, or null before (or after disposeBake) */
export function peekBakedRoom(): BakedRoom | null {
    return cached;
}

/** Register a bake texture in the room's texture cache, pinned (once per Source: callers pass the source texture, not each clone) */
export function registerBakeTexture(key: string, texture: Texture): void {
    registered.add(key);
    textureCache.put(`bake:${key}`, texture, { pinned: true });
}

/**
 * Free a bake texture's GPU copy and forget its cache entry. The Texture object (and its CPU
 * mipmaps) stays usable: three uploads it again if a material still uses it. three frees a
 * Source's GPU texture only once every Texture object using it (clones) is disposed.
 */
export function releaseBakeTexture(key: string): void {
    registered.delete(key);
    textureCache.release(`bake:${key}`);
}

/** Every receiver patched from room.state and BAKE_SHARED.materials (after a lightmap or gain change) */
export function repatchAll(room: BakedRoom): void {
    const u = bakeUniforms();
    u.uLmDyn.value = room.state.dyn;
    for (const [name, list] of room.materials) {
        for (const material of list) {
            patchReceiver(material, u, {
                rest: room.state.rest,
                dyn: room.state.dyn,
                encoding: BAKE_SHARED.encoding,
                bakeHash: BAKE_SHARED.bakeHash,
                aoGain: BAKE_SHARED.materials[name]?.aoMapIntensity ?? null,
                lightGain: room.state.gains.get(name) ?? 1,
                // The sign's face under the header LED strip, baked far too bright (lightmap-material)
                headerRolloff: name === HEADER_ROLLOFF_MATERIAL,
            });
        }
    }
}

/**
 * The cut-out (alphaTest) receivers whose edge shows: the rack bay's whitewash, whose torn top
 * edge is deliberately brick-shaped and sits bright under the rack's LED bar against the grey
 * brick. Without alpha-to-coverage that edge is one hard stair-step per rendered pixel.
 */
const COVERAGE_MATERIALS = ["bay-whitewash"];

/**
 * Alpha-to-coverage on the cut-out receivers where the frame is multisampled (the canvas's own
 * MSAA on Mid and High, or the grade's MSAA buffer on High): the edge gets the samples' softening.
 * Off without MSAA, where one sample would only dither it. Recompiles only on a change.
 */
export function setCutoutCoverage(room: BakedRoom, on: boolean): void {
    for (const name of COVERAGE_MATERIALS) {
        for (const material of room.materials.get(name) ?? []) {
            if (material.alphaToCoverage === on) continue;
            material.alphaToCoverage = on;
            material.needsUpdate = true;
        }
    }
}

/** The receiver whose print's upper half gets the header light roll-off */
export const HEADER_ROLLOFF_MATERIAL = "newrelease-stand";

/** The manifest's light gains */
export function manifestGains(): Map<string, number> {
    const gains = new Map<string, number>();
    for (const [name, m] of Object.entries(BAKE_SHARED.materials)) if (m.lightMapIntensity != null) gains.set(name, m.lightMapIntensity);
    return gains;
}

function parseKtx2(loader: KTX2Loader, buffer: ArrayBuffer): Promise<Texture> {
    return new Promise<Texture>((resolve, reject) => {
        loader.parse(buffer, resolve, reject);
    });
}

/**
 * How long the glb parse and the lightmap transcode may take once their bytes and the transcoder
 * are in. three's Basis worker never answers when its wasm fails to compile (a proxy or captive
 * portal mangling it), so without this the room would wait out Readiness's whole bake wait.
 */
const PARSE_TIMEOUT_MS = 5000;

const noRaycast = () => {};

function disposeObject(root: Object3D): void {
    root.traverse((object) => {
        const mesh = object as Mesh;
        if (!mesh.isMesh) return;
        mesh.geometry.dispose();
        const materials: Material[] = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const material of materials) material.dispose();
    });
}

function build(root: Group, lightmap: Texture): BakedRoom {
    const nodes = new Map<string, Object3D>();
    const materials = new Map<string, MeshStandardMaterial[]>();
    root.updateMatrixWorld(true);
    root.traverse((object) => {
        const name = object.userData?.name as string | undefined;
        if (name && !nodes.has(name)) nodes.set(name, object);
        object.updateMatrix();
        object.matrixAutoUpdate = false;
        const mesh = object as Mesh;
        if (!mesh.isMesh) return;
        // Static, and never picked: the posters' clicks go to Shell's own hit mesh
        mesh.raycast = noRaycast;
        const material = mesh.material as MeshStandardMaterial;
        if (Array.isArray(material)) throw new Error(`${name ?? mesh.name}: multi-material mesh`);
        const list = materials.get(material.name) ?? [];
        if (!list.includes(material)) list.push(material);
        materials.set(material.name, list);
    });

    const embedded = new Map<string, Texture>();
    for (const [name, list] of materials) {
        for (const property of TEXTURE_PROPERTIES) {
            const texture = list[0][property] as Texture | null;
            if (texture) embedded.set(`${name}|${property}`, texture);
        }
    }

    const node = (name: string) => {
        const found = nodes.get(name);
        if (!found) throw new Error(`the baked glb has no node ${name}`);
        return found;
    };
    const posters = node("shell.posters") as Mesh;
    if (!posters.isMesh) throw new Error("shell.posters is not a single mesh");
    posters.renderOrder = 1;

    const firstLightmap = lightmapTexture(lightmap);
    firstLightmap.name = BAKE_SHARED.firstLightmap;
    return {
        root,
        posters,
        wallFront: node("shell.wall-front"),
        shutter: node("shell.shutter.metal"),
        nodes,
        materials,
        embedded,
        firstLightmap,
        state: { rest: firstLightmap, dyn: null, gains: manifestGains() },
    };
}

/** Register the room's textures: each glb image once per Source, and the first lightmap */
function registerRoomTextures(room: BakedRoom): void {
    const sources = new Set<unknown>();
    for (const texture of room.embedded.values()) {
        if (sources.has(texture.source)) continue;
        sources.add(texture.source);
        registerBakeTexture(`glb:${texture.name || texture.source.uuid}`, texture);
    }
    registerBakeTexture(BAKE_SHARED.firstLightmap, room.firstLightmap);
}

/**
 * The baked room, once per visit: waits for the renderer (attachBakeRenderer), takes the
 * gate's prefetched bytes (or fetches), parses the glb and transcodes lm-rest-1024, checks
 * three's shader chunks, patches every receiver and registers its textures. Rejects on any
 * fetch, parse, decode or patch error; callers fall back to the live room.
 */
export function loadBakedRoom(): Promise<BakedRoom> {
    if (cached) return Promise.resolve(cached);
    if (pending) return pending;
    const startedIn = generation;
    const load = (async () => {
        await whenBakeLoadersReady();
        const lightmapLoader = lightmapKtx2Loader();
        // The transcoder first: if it can't load, fail now, before GLTFLoader starts (and logs) every texture
        const [glb, lm] = await Promise.all([
            takePrefetched(BAKE_FIRST_FRAME_URLS.glb),
            takePrefetched(BAKE_FIRST_FRAME_URLS.lightmap),
            ktx2Loader().init(),
            lightmapLoader.init(),
        ]);
        const parsing = Promise.all([gltfLoader().parseAsync(glb, BAKE_BASE), parseKtx2(lightmapLoader, lm)]);
        let timer = 0;
        const [gltf, lightmap] = await Promise.race([
            parsing,
            new Promise<never>((_, reject) => {
                timer = window.setTimeout(() => reject(new Error(`parse over ${PARSE_TIMEOUT_MS / 1000} s`)), PARSE_TIMEOUT_MS);
            }),
        ])
            .catch((error: unknown) => {
                // A parse that lands after the timeout is thrown away
                parsing.then(
                    ([late, lateLightmap]) => {
                        disposeObject(late.scene);
                        lateLightmap.dispose();
                    },
                    () => {},
                );
                throw error;
            })
            .finally(() => {
                window.clearTimeout(timer);
                // Its own worker (where the lightmap needed one) is done
                releaseLightmapKtx2Loader();
            });
        if (startedIn !== generation) {
            disposeObject(gltf.scene);
            lightmap.dispose();
            throw new Error("baked room disposed while loading");
        }
        let room: BakedRoom;
        try {
            checkThreeChunks();
            room = build(gltf.scene, lightmap);
            repatchAll(room);
        } catch (error) {
            disposeObject(gltf.scene);
            lightmap.dispose();
            throw error;
        }
        registerRoomTextures(room);
        cached = room;
        return room;
    })();
    pending = load;
    load.then(
        () => {
            if (pending === load) pending = null;
        },
        () => {
            if (pending === load) pending = null;
        },
    );
    return load;
}

/**
 * The end of the baked room for this visit: release every bake texture, dispose geometries,
 * materials and textures, forget the cache and the prefetch, and stop the loaders' workers.
 */
export function disposeBake(): void {
    generation++;
    for (const key of [...registered]) releaseBakeTexture(key);
    const room = cached;
    cached = null;
    pending = null;
    if (room) {
        room.root.removeFromParent();
        room.posters.removeFromParent();
        room.wallFront.removeFromParent();
        room.shutter.removeFromParent();
        disposeObject(room.root);
        disposeObject(room.posters);
        disposeObject(room.wallFront);
        disposeObject(room.shutter);
        const textures = new Set<Texture>([room.firstLightmap, room.state.rest, ...room.embedded.values()]);
        if (room.state.dyn) textures.add(room.state.dyn);
        for (const list of room.materials.values()) {
            for (const material of list) {
                for (const property of TEXTURE_PROPERTIES) {
                    const texture = material[property] as Texture | null;
                    if (texture) textures.add(texture);
                }
            }
        }
        for (const texture of textures) texture.dispose();
    }
    if (uniforms) uniforms.uLmDyn.value = null;
    clearPrefetched();
    disposeBakeLoaders();
}
