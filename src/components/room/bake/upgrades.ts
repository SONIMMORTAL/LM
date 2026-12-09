"use client";
"use no memo";

import {
    ClampToEdgeWrapping,
    LinearFilter,
    LinearMipmapLinearFilter,
    LinearMipmapNearestFilter,
    LinearSRGBColorSpace,
    MirroredRepeatWrapping,
    NearestFilter,
    NearestMipmapLinearFilter,
    NearestMipmapNearestFilter,
    NoColorSpace,
    RepeatWrapping,
    SRGBColorSpace,
    Vector2,
    type Camera,
    type Color,
    type MagnificationTextureFilter,
    type MeshStandardMaterial,
    type MinificationTextureFilter,
    type Scene,
    type Texture,
    type WebGLRenderer,
    type Wrapping,
} from "three";
import { BAKE_SHARED, SLOT_PROPERTY, bakeUrl, type BakeTierManifest, type BakeUpgrade } from "@/lib/room/bake/manifest";
import { useRoomStore } from "../store";
import { textureCache } from "../textures/texture-cache";
import { compileScene, onZonesWarm } from "../scene/ZoneLoader";
import { manifestGains, registerBakeTexture, releaseBakeTexture, repatchAll, type BakedRoom } from "./baked-room";
import { lightmapTexture } from "./lightmap-material";
import { bigLightmapSupported, ktx2Loader, releaseBakeWorkers } from "./loaders";

/**
 * The baked room's later textures (plan section 7). The first frame is the glb's own textures
 * and lm-rest-1024 on every tier; Mid and High then load their manifest's `files` with role
 * "later" at idle, after the zones are warm, and swap them in at once:
 *
 *  - every upgrade file is loaded once, and each (material, slot) gets a clone() of it (its own
 *    uv channel and KHR_texture_transform; a shared Source is one upload, because every clone of
 *    a file has the same sampler, colour space and anisotropy);
 *  - the big rest lightmap and lm-dyn only with ASTC or BPTC (ETC1 errs 14-25 codes) and only
 *    when they fit the GPU's texture size;
 *  - after the swap, a glb texture no slot uses any more frees its GPU copy (its CPU data stays
 *    in room.embedded for a step-down), and so does lm-rest-1024 once a bigger one replaced it.
 *
 * applyBakeTier makes the room match a tier from what is held: a tier change (the canvas
 * remounts) keeps the files the new tier lists and drops the others at once.
 */

/** A loaded upgrade file: its source texture (registered in the cache) and the clones on the materials */
interface Held {
    source: Texture;
    clones: Set<Texture>;
}

const held = new Map<string, Held>();
/** Loaded rest and dyn lightmaps (through lightmapTexture), by file */
const heldLightmaps = new Map<string, Texture>();
/** Each receiver's colour and normal scale as the glb set them, before any upgrade changed them */
const originals = new WeakMap<MeshStandardMaterial, { color: Color; normalScale: Vector2 }>();

/** The material properties an upgrade or the glb can fill */
const PROPERTIES = ["map", "roughnessMap", "metalnessMap", "normalMap", "aoMap"] as const;
type Property = (typeof PROPERTIES)[number];

const WRAPPING: Record<string, Wrapping> = { RepeatWrapping, ClampToEdgeWrapping, MirroredRepeatWrapping };
const MIN_FILTER: Record<string, MinificationTextureFilter> = {
    NearestFilter,
    LinearFilter,
    NearestMipmapNearestFilter,
    NearestMipmapLinearFilter,
    LinearMipmapNearestFilter,
    LinearMipmapLinearFilter,
};
const MAG_FILTER: Record<string, MagnificationTextureFilter> = { NearestFilter, LinearFilter };

/** An upgrade's slot as material properties (the metallic-roughness picture fills both) */
function slotProperties(upgrade: BakeUpgrade): Property[] {
    const property = SLOT_PROPERTY[upgrade.slot];
    return property === "roughnessMap" ? ["roughnessMap", "metalnessMap"] : [property];
}

/** A packed file's largest side, from its name (`…-2048x1024.<hash>.ktx2`, `lm-rest-4096.<hash>.ktx2`) */
export function bakeFileSize(file: string): number {
    const match = /-(\d+)(?:x(\d+))?\.[0-9a-f]{10}\.ktx2$/.exec(file);
    if (!match) return 0;
    return Math.max(Number(match[1]), Number(match[2] ?? 0));
}

/** Anisotropy for a tier's upgrade textures: one value for every clone of a file (Mid 4, High 8) */
function anisotropyFor(manifest: BakeTierManifest, gl: WebGLRenderer): number {
    return Math.min(manifest.tier === "high" ? 8 : 4, gl.capabilities.getMaxAnisotropy());
}

function cloneFor(upgrade: BakeUpgrade, entry: Held, anisotropy: number): Texture {
    const texture = entry.source.clone();
    texture.userData = { ...texture.userData, bakeFile: upgrade.file };
    texture.channel = upgrade.texCoord;
    texture.colorSpace = upgrade.colorSpace === "SRGBColorSpace" ? SRGBColorSpace : NoColorSpace;
    texture.wrapS = WRAPPING[upgrade.sampler.wrapS] ?? RepeatWrapping;
    texture.wrapT = WRAPPING[upgrade.sampler.wrapT] ?? RepeatWrapping;
    texture.minFilter = MIN_FILTER[upgrade.sampler.minFilter] ?? LinearMipmapLinearFilter;
    texture.magFilter = MAG_FILTER[upgrade.sampler.magFilter] ?? LinearFilter;
    texture.flipY = upgrade.sampler.flipY;
    if (upgrade.transform) {
        texture.repeat.fromArray(upgrade.transform.scale);
        texture.offset.fromArray(upgrade.transform.offset);
    } else {
        texture.repeat.set(1, 1);
        texture.offset.set(0, 0);
    }
    texture.anisotropy = anisotropy;
    texture.needsUpdate = true;
    entry.clones.add(texture);
    return texture;
}

function dropHeld(file: string): void {
    const entry = held.get(file);
    if (!entry) return;
    held.delete(file);
    releaseBakeTexture(file);
    for (const clone of entry.clones) clone.dispose();
    entry.source.dispose();
}

function dropLightmap(file: string): void {
    const texture = heldLightmaps.get(file);
    if (!texture) return;
    heldLightmaps.delete(file);
    releaseBakeTexture(file);
    texture.dispose();
}

/** The room the held files belong to: a new visit's room (after disposeBake) starts with none */
let heldFor: BakedRoom | null = null;

function adopt(room: BakedRoom): void {
    if (heldFor === room) return;
    disposeBakeUpgrades();
    heldFor = room;
}

const glbKey = (texture: Texture) => `glb:${texture.name || texture.source.uuid}`;

/**
 * GPU bookkeeping after the slots changed: a glb texture whose Source no slot uses frees its GPU
 * copy (every Texture object on it: GLTFLoader clones one per KHR_texture_transform), one in
 * use again is registered again; lm-rest-1024 the same
 */
function settleEmbedded(room: BakedRoom): void {
    const inUse = new Set<unknown>();
    for (const list of room.materials.values()) {
        for (const material of list) {
            for (const property of PROPERTIES) {
                const texture = material[property];
                if (texture) inUse.add(texture.source);
            }
        }
    }
    const bySource = new Map<unknown, Texture[]>();
    for (const texture of room.embedded.values()) {
        const list = bySource.get(texture.source) ?? [];
        if (!list.includes(texture)) list.push(texture);
        bySource.set(texture.source, list);
    }
    for (const [source, textures] of bySource) {
        // The first one per Source is the one baked-room registered
        const key = glbKey(textures[0]);
        if (inUse.has(source)) {
            if (!textureCache.has(`bake:${key}`)) registerBakeTexture(key, textures[0]);
        } else {
            if (textureCache.has(`bake:${key}`)) releaseBakeTexture(key);
            for (const texture of textures) texture.dispose();
        }
    }
    const first = BAKE_SHARED.firstLightmap;
    if (room.state.rest === room.firstLightmap) {
        if (!textureCache.has(`bake:${first}`)) registerBakeTexture(first, room.firstLightmap);
    } else if (textureCache.has(`bake:${first}`)) releaseBakeTexture(first);
}

/** The rest lightmap a tier runs here, if it is held: the big ones only with ASTC/BPTC and when they fit */
function lightmapAllowed(file: string | null, gl: WebGLRenderer): boolean {
    return !!file && bigLightmapSupported() && bakeFileSize(file) <= gl.capabilities.maxTextureSize;
}

/**
 * Make the room match `manifest` from what is held now: each slot gets the tier's upgrade
 * texture when its file is loaded (kept if it is already on), else the glb's own; colour,
 * normal scale and light gains follow; the lightmaps the same; files the tier doesn't list are
 * dropped (GPU and CPU). Then every receiver is patched again. Called on every Shell mount (a
 * tier change remounts the canvas) and by the upgrade swap.
 */
export function applyBakeTier(room: BakedRoom, manifest: BakeTierManifest, gl: WebGLRenderer): void {
    adopt(room);
    const anisotropy = anisotropyFor(manifest, gl);
    const gains = manifestGains();
    for (const [name, list] of room.materials) {
        const upgrades = manifest.upgrades.filter((upgrade) => upgrade.material === name && held.has(upgrade.file));
        for (const material of list) {
            let original = originals.get(material);
            if (!original) {
                original = { color: material.color.clone(), normalScale: material.normalScale.clone() };
                originals.set(material, original);
            }
            const next: Record<Property, Texture | null> = {
                map: null,
                roughnessMap: null,
                metalnessMap: null,
                normalMap: null,
                aoMap: null,
            };
            for (const property of PROPERTIES) next[property] = room.embedded.get(`${name}|${property}`) ?? null;
            material.color.copy(original.color);
            material.normalScale.copy(original.normalScale);
            for (const upgrade of upgrades) {
                const entry = held.get(upgrade.file);
                if (!entry) continue;
                const properties = slotProperties(upgrade);
                const current = material[properties[0]];
                const texture =
                    current && current.userData?.bakeFile === upgrade.file && entry.clones.has(current)
                        ? current
                        : cloneFor(upgrade, entry, anisotropy);
                if (texture.anisotropy !== anisotropy) {
                    texture.anisotropy = anisotropy;
                    texture.needsUpdate = true;
                }
                for (const property of properties) next[property] = texture;
                if (upgrade.baseColorFactor) material.color.setRGB(...upgrade.baseColorFactor, LinearSRGBColorSpace);
                if (upgrade.normalScale) material.normalScale.set(...upgrade.normalScale);
                if (upgrade.lightMapIntensity != null) gains.set(name, upgrade.lightMapIntensity);
            }
            for (const property of PROPERTIES) {
                if (material[property] === next[property]) continue;
                material[property] = next[property];
                material.needsUpdate = true;
            }
        }
    }

    // Clones no slot holds any more (a tier with another transform, or none) go
    for (const entry of held.values()) {
        for (const clone of [...entry.clones]) {
            let used = false;
            for (const list of room.materials.values()) {
                for (const material of list) if (PROPERTIES.some((property) => material[property] === clone)) used = true;
            }
            if (!used) {
                entry.clones.delete(clone);
                clone.dispose();
            }
        }
    }

    const rest = manifest.lightmap.rest;
    const dyn = manifest.lightmap.dyn;
    const bigRest = rest !== BAKE_SHARED.firstLightmap && lightmapAllowed(rest, gl) ? heldLightmaps.get(rest) : undefined;
    const bigDyn = lightmapAllowed(dyn, gl) && dyn ? heldLightmaps.get(dyn) : undefined;
    room.state = { rest: bigRest ?? room.firstLightmap, dyn: bigDyn ?? null, gains };

    // What this tier doesn't list goes now (High → Mid drops lm-rest-4096 at once)
    const listed = new Set(manifest.files.map((file) => file.file));
    for (const file of [...held.keys()]) if (!listed.has(file)) dropHeld(file);
    for (const [file, texture] of [...heldLightmaps]) if (texture !== room.state.rest && texture !== room.state.dyn) dropLightmap(file);

    settleEmbedded(room);
    repatchAll(room);
}

/** What this tier still has to load here: its big lightmaps (when allowed) and its upgrade files */
function pendingFiles(manifest: BakeTierManifest, gl: WebGLRenderer): { lightmaps: string[]; files: string[] } {
    const lightmaps: string[] = [];
    const { rest, dyn } = manifest.lightmap;
    if (rest !== BAKE_SHARED.firstLightmap && lightmapAllowed(rest, gl) && !heldLightmaps.has(rest)) lightmaps.push(rest);
    if (dyn && lightmapAllowed(dyn, gl) && !heldLightmaps.has(dyn)) lightmaps.push(dyn);
    const max = gl.capabilities.maxTextureSize;
    const files = [...new Set(manifest.upgrades.map((upgrade) => upgrade.file))].filter((file) => !held.has(file) && bakeFileSize(file) <= max);
    return { lightmaps, files };
}

export interface UpgradeOptions {
    room: BakedRoom;
    manifest: BakeTierManifest;
    gl: WebGLRenderer;
    scene: Scene;
    camera: Camera;
    invalidate: () => void;
    isCancelled: () => boolean;
}

/** Upgrade loads in flight (on any canvas): the workers are only released when there are none */
let loading = 0;

/** How often a swap waiting on a lost context looks again */
const CONTEXT_POLL_MS = 250;

/** Resolves true once the context is usable (at once if it is), false if the swap was cancelled first */
function whenContextUsable(gl: WebGLRenderer, isCancelled: () => boolean): Promise<boolean> {
    const usable = () => !useRoomStore.getState().contextLost && !gl.getContext().isContextLost();
    if (usable()) return Promise.resolve(!isCancelled());
    return new Promise<boolean>((resolve) => {
        const check = () => {
            if (isCancelled()) return resolve(false);
            if (usable()) return resolve(true);
            window.setTimeout(check, CONTEXT_POLL_MS);
        };
        window.setTimeout(check, CONTEXT_POLL_MS);
    });
}

/** Load what the tier still lacks, then one swap: slots, lightmaps, patch, compile, one frame */
async function runUpgrades(o: UpgradeOptions): Promise<void> {
    const { room, manifest, gl } = o;
    adopt(room);
    const store = useRoomStore.getState();
    const { lightmaps, files } = pendingFiles(manifest, gl);
    if (lightmaps.length === 0 && files.length === 0) {
        if (manifest.upgrades.length > 0 || manifest.lightmap.rest !== BAKE_SHARED.firstLightmap) store.setBakeStatus("upgraded");
        // A tier change in the middle of an upgrade (to Low: nothing to load) left it "upgrading"
        else if (store.bake.status === "upgrading") store.setBakeStatus("first-frame");
        return;
    }
    store.setBakeStatus("upgrading");
    const loader = ktx2Loader();
    const all = [...lightmaps, ...files];
    loading++;
    const results = await Promise.allSettled(all.map((file) => loader.loadAsync(bakeUrl(file)))).finally(() => loading--);
    const loaded = new Map<string, Texture>();
    let failed = 0;
    results.forEach((result, i) => {
        if (result.status === "fulfilled") loaded.set(all[i], result.value);
        else {
            failed++;
            console.warn("[room] bake upgrade failed", all[i], result.reason);
        }
    });
    // The swap uploads textures: never into a lost context (three starts over on the restore,
    // and an upload in between is one the restored renderer doesn't know about)
    const contextBack = await whenContextUsable(gl, o.isCancelled);
    if (!contextBack || o.isCancelled() || useRoomStore.getState().bake.mode !== "baked" || heldFor !== room) {
        for (const texture of loaded.values()) texture.dispose();
        return;
    }
    for (const [file, texture] of loaded) {
        texture.name = file;
        if (lightmaps.includes(file)) {
            heldLightmaps.set(file, lightmapTexture(texture));
        } else {
            held.set(file, { source: texture, clones: new Set() });
        }
        registerBakeTexture(file, texture);
    }

    // The swap: every slot and lightmap at once, the receivers patched (lm-dyn adds LM_DYN, a new
    // program variant), compiled off the main path, then one frame
    applyBakeTier(room, manifest, gl);
    for (const list of room.materials.values()) {
        for (const material of list) {
            for (const property of PROPERTIES) {
                const texture = material[property];
                if (texture) gl.initTexture(texture);
            }
        }
    }
    gl.initTexture(room.state.rest);
    if (room.state.dyn) gl.initTexture(room.state.dyn);
    // The crate's flaps follow the crate box's new picture
    useRoomStore.getState().bumpBakeVersion();
    await compileScene(gl, o.scene, o.camera, o.isCancelled);
    if (o.isCancelled()) return;
    useRoomStore.getState().setBakeStatus("upgraded", failed ? "partial" : "");
    o.invalidate();
}

/** How long after `ready` the upgrades start anyway, if the zones never warm */
const UPGRADE_CAP_MS = 8000;

/**
 * The upgrades for this canvas: once the zones are warm (or 8 s after this call, whichever is
 * first), at the next idle moment (Safari: 400 ms). Call it after `ready`. Low has nothing to
 * load. Returns a cancel (the Shell's unmount).
 */
export function scheduleBakeUpgrades(o: UpgradeOptions): () => void {
    let cancelled = false;
    let idle = 0;
    let timer = 0;
    let cap = 0;
    const isCancelled = () => cancelled || o.isCancelled();
    const options = { ...o, isCancelled };
    let started = false;
    const start = () => {
        if (started || isCancelled()) return;
        started = true;
        window.clearTimeout(cap);
        const run = () => {
            if (isCancelled()) return;
            runUpgrades(options)
                .catch((error: unknown) => {
                    console.warn("[room] bake upgrade failed", error);
                    if (!isCancelled()) useRoomStore.getState().setBakeStatus("upgraded", "partial");
                })
                .finally(() => {
                    // Nothing left to transcode for this tier: end the workers (a tier change makes them again)
                    if (!isCancelled() && loading === 0) releaseBakeWorkers();
                });
        };
        if (typeof window.requestIdleCallback === "function") idle = window.requestIdleCallback(run, { timeout: 3000 });
        else timer = window.setTimeout(run, 400);
    };
    const unsubscribe = onZonesWarm(start);
    cap = window.setTimeout(start, UPGRADE_CAP_MS);
    return () => {
        cancelled = true;
        unsubscribe();
        window.clearTimeout(cap);
        window.clearTimeout(timer);
        if (idle) window.cancelIdleCallback(idle);
    };
}

/** disposeBake's companion: forget every held upgrade (the room is gone) */
export function disposeBakeUpgrades(): void {
    for (const file of [...held.keys()]) dropHeld(file);
    for (const file of [...heldLightmaps.keys()]) dropLightmap(file);
    heldFor = null;
}

/** ?debug=room: what is held */
export function bakeUpgradeState(): { files: string[]; lightmaps: string[] } {
    return { files: [...held.keys()], lightmaps: [...heldLightmaps.keys()] };
}
