/**
 * The baked room's manifests as the site reads them (generated into manifests.generated.ts by
 * scripts/room/bake/sync-site.mjs from pack_baked.mjs's manifest.<tier>.json). Type-only.
 *
 * MB = 10^6 bytes (downloads), MiB = 2^20 bytes (GPU, as textureBudgetBytes).
 */

export type BakeManifestKey = "low" | "mid-phone" | "mid-desktop" | "high";

/** A glTF material slot an upgrade replaces (SLOT_PROPERTY maps it to MeshStandardMaterial) */
export type BakeSlot = "baseColorTexture" | "metallicRoughnessTexture" | "normalTexture" | "occlusionTexture";

/** Sampler settings, as three's constant names (THREE[wrapS] …) */
export interface BakeSampler {
    wrapS: string;
    wrapT: string;
    minFilter: string;
    magFilter: string;
    flipY: boolean;
}

/** A bigger texture loaded at idle after the first frame (Mid/High), for one material slot */
export interface BakeUpgrade {
    material: string;
    slot: BakeSlot;
    file: string;
    texCoord: number;
    /** KHR_texture_transform: texture.repeat = scale, texture.offset = offset */
    transform?: { scale: [number, number]; offset: [number, number] };
    colorSpace: "SRGBColorSpace" | "NoColorSpace";
    sampler: BakeSampler;
    /** Linear; set with the texture */
    baseColorFactor?: [number, number, number];
    normalScale?: [number, number];
    /** The material's light gain that comes with this texture (replaces BAKE_SHARED.materials[m].lightMapIntensity) */
    lightMapIntensity?: number;
}

/**
 * One part of a glb node: the live meshes it replaces (export names) and its world bounds.
 * Merged nodes list theirs in extras.room.parts; the three kept nodes (shell.wall-front,
 * shell.shutter.metal, shell.posters) are one part each, named after the node, with bounds
 * from their quantised POSITION min/max (exact to about 0.2 mm).
 */
export interface BakePart {
    /** The glTF node name (Object3D.userData.name: GLTFLoader strips the dots from .name) */
    node: string;
    name: string;
    replaces: string[];
    min: [number, number, number];
    max: [number, number, number];
}

/** What every tier's manifest has in common (sync-site.mjs checks they agree) */
export interface BakeShared {
    version: number;
    bakeHash: string;
    glb: { file: string; bytes: number; triangles: number; drawCalls: number };
    /** The first frame's lightmap on every tier (lm-rest-1024) */
    firstLightmap: string;
    /** The lightmap's 8-bit log curve: E = E0 * (exp2(code * K) - 1) */
    encoding: { E0: number; Emax: number; K: number };
    /** The flicker layers' colours (lm-dyn R, G, B) */
    constants: { c1: [number, number, number]; c2: [number, number, number]; c3rest: [number, number, number] };
    /** Per glTF material name: light gain (calibration) and AO gain */
    materials: Record<string, { lightMapIntensity?: number; aoMapIntensity?: number }>;
    /** The poster atlas the glb's posters were packed from, and how many placements they hold */
    posters: { atlasVersion: string; placements: number };
    /** Nodes kept out of the merge: shell.wall-front, shell.shutter.metal, shell.posters */
    kept: string[];
    parts: BakePart[];
}

export interface BakeTierManifest {
    key: BakeManifestKey;
    tier: "low" | "mid" | "high";
    /** true/false for the Mid split; null on Low and wherever it doesn't matter */
    phone: boolean | null;
    lightmap: {
        /** The rest lightmap this tier ends on (== BAKE_SHARED.firstLightmap on Low) */
        rest: string;
        /** The flicker layers (Mid/High), null on Low */
        dyn: string | null;
        /** WebGL extensions, any of which allows `rest` (when bigger) and `dyn`; null on Low */
        requiresAnyOf: string[] | null;
    };
    upgrades: BakeUpgrade[];
    files: Array<{ file: string; bytes: number; role: "first-frame" | "later" }>;
}

/** The pack's measurements and budgets for a tier (budgets.generated.ts: the tests read them, the runtime doesn't) */
export interface BakeTierBudget {
    /** The first frame's files (glb + lm-rest-1024), MB */
    firstFrameFilesMB: number;
    /** Basis transcoder js + wasm + the loaders' minified code, MB */
    runtimeCodeMB: number;
    /** The two above: what TIER_BUDGETS[tier].firstFrameMB is checked against (uncompressed) */
    firstFrameTotalMB: number;
    firstFrameIfBrotliMB: number;
    laterMB: number;
    runtimeCodeBytes: { transcoderJs: number; transcoderWasm: number; loaders: number };
    /** GPU texture MiB per device class (phone = ASTC/ETC2 incl. Apple-silicon Macs; desktop = BC7/S3TC; etc2only) */
    gpuMiB: Partial<Record<"phone" | "desktop" | "etc2only", { steady: number; peak: number }>>;
    /** The glb's decoded vertex and index buffers, MiB */
    geometryMiB: number;
    /** The device classes this tier runs on */
    gpuCheckedOn: string[];
    maxTexturePx: number;
    drawCalls: number;
    triangles: number;
    planStaticRoomGpuMiB: number;
    planFirstFrameMB: number;
    /** lib/room/tier TIER_BUDGETS as the pack saw it (a test checks they still agree) */
    tierBudgets: {
        textureMB: number;
        textureMBPhone: number;
        maxTextureSize: number;
        firstFrameMB: number;
        maxDrawCalls: number;
        maxTriangles: number;
    };
}
