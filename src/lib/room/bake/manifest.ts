/**
 * The baked room's manifest for a tier, read from the module sync-site.mjs generates (imported
 * at build time, never fetched). Pure, so `node --test` loads it (explicit .ts imports).
 */

import type { QualityTier } from "../tier.ts";
import { BAKE_BASE, BAKE_SHARED, BAKE_TIERS } from "./manifests.generated.ts";
import type { BakeManifestKey, BakeSlot, BakeTierManifest } from "./types.ts";

export { BAKE_BASE, BASIS_PATH, BAKE_SHARED, BAKE_TIERS } from "./manifests.generated.ts";
export type { BakeManifestKey, BakePart, BakeShared, BakeSlot, BakeTierBudget, BakeTierManifest, BakeUpgrade } from "./types.ts";

/** Which packed manifest a tier runs: Mid splits phone and desktop; High is one manifest for both (a high-end phone on High loads the 4096 lightmap too: measured 135 MiB peak on the full tour, within its 160 MB budget) */
export function bakeManifestKey(tier: QualityTier, isPhone: boolean): BakeManifestKey {
    if (tier === "low") return "low";
    if (tier === "mid") return isPhone ? "mid-phone" : "mid-desktop";
    return "high";
}

export function bakeManifest(tier: QualityTier, isPhone: boolean): BakeTierManifest {
    return BAKE_TIERS[bakeManifestKey(tier, isPhone)];
}

/** A packed file's URL */
export function bakeUrl(file: string): string {
    return BAKE_BASE + file;
}

/** glTF slot → MeshStandardMaterial property (metallicRoughnessTexture also sets metalnessMap) */
export const SLOT_PROPERTY: Record<BakeSlot, "map" | "roughnessMap" | "normalMap" | "aoMap"> = {
    baseColorTexture: "map",
    metallicRoughnessTexture: "roughnessMap",
    normalTexture: "normalMap",
    occlusionTexture: "aoMap",
};

/** The first frame's two files, the same for every tier */
export const BAKE_FIRST_FRAME_URLS: { glb: string; lightmap: string } = {
    glb: bakeUrl(BAKE_SHARED.glb.file),
    lightmap: bakeUrl(BAKE_SHARED.firstLightmap),
};
