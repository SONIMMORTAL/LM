"use client";
"use no memo";

import { CanvasTexture, MeshBasicMaterial, MeshPhysicalMaterial, SRGBColorSpace, type Material, type Texture } from "three";
import { TIER_BUDGETS, type QualityTier } from "@/lib/room/tier";

/**
 * A soft diagonal glare for the unlit plastic, so the Low tier's lid still reads as a clear
 * shell over the art rather than a grey haze
 */
function glareTexture(): CanvasTexture {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 128;
    const ctx = canvas.getContext("2d");
    if (ctx) {
        ctx.fillStyle = "rgba(255,255,255,0.05)";
        ctx.fillRect(0, 0, 128, 128);
        const band = ctx.createLinearGradient(0, 0, 128, 128);
        band.addColorStop(0.18, "rgba(255,255,255,0)");
        band.addColorStop(0.27, "rgba(255,255,255,0.32)");
        band.addColorStop(0.34, "rgba(255,255,255,0.06)");
        band.addColorStop(0.42, "rgba(255,255,255,0.18)");
        band.addColorStop(0.5, "rgba(255,255,255,0)");
        ctx.fillStyle = band;
        ctx.fillRect(0, 0, 128, 128);
    }
    const texture = new CanvasTexture(canvas);
    texture.colorSpace = SRGBColorSpace;
    return texture;
}

/**
 * The jewel case's clear plastic. Low (TIER_BUDGETS.physicalPlastic false): unlit, transparent,
 * with a painted glare. Mid+: MeshPhysical with clearcoat, lit by `envMap` or else the scene's
 * environment. Never transmission (an extra render pass per frame). Dispose with
 * disposeJewelPlastic so the glare texture goes too.
 */
export function createJewelPlastic(tier: QualityTier, envMap: Texture | null = null): Material {
    if (!TIER_BUDGETS[tier].physicalPlastic) {
        const material = new MeshBasicMaterial({
            map: glareTexture(),
            transparent: true,
            depthWrite: false,
            toneMapped: false,
        });
        material.name = "jewel-plastic-basic";
        return material;
    }
    const material = new MeshPhysicalMaterial({
        color: 0xffffff,
        metalness: 0,
        roughness: 0.08,
        clearcoat: 1,
        clearcoatRoughness: 0.03,
        ior: 1.5,
        specularIntensity: 1,
        envMap,
        envMapIntensity: 1.3,
        transparent: true,
        opacity: 0.16,
        depthWrite: false,
    });
    material.name = "jewel-plastic-physical";
    return material;
}

/** Dispose the plastic and the glare texture it made for itself */
export function disposeJewelPlastic(material: Material): void {
    if (material instanceof MeshBasicMaterial) material.map?.dispose();
    material.dispose();
}
