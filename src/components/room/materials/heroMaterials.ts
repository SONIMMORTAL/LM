"use client";
"use no memo";

import {
    DataTexture,
    DoubleSide,
    Group,
    Mesh,
    MeshBasicMaterial,
    MeshPhysicalMaterial,
    PlaneGeometry,
    SRGBColorSpace,
    type Material,
    type MeshBasicMaterialParameters,
    type Object3D,
    type Texture,
    type WebGLRenderer,
} from "three";
import { TIER_BUDGETS, type QualityTier } from "@/lib/room/tier";
import { createJewelPlastic, disposeJewelPlastic } from "./jewelPlastic";

/**
 * The lifted item's materials, made so a lift never compiles a shader:
 *  - every printed part starts with a 1×1 white placeholder map, so the art landing later only
 *    swaps a uniform and keeps the program;
 *  - one "keeper" of each hero material variant lives on a hidden mesh for the whole canvas, so
 *    Readiness's compile warms its program and disposing a hero (which drops its own copies)
 *    never takes the program's last user away.
 * Per renderer: a tier change or a context-loss remount builds a new canvas and a new kit.
 */

/** Mid+ gets the physical plastic and the iridescent disc (both need the room's environment, which those tiers always make) */
export function heroPhysical(tier: QualityTier): boolean {
    const budget = TIER_BUDGETS[tier];
    return budget.physicalPlastic && budget.envMap;
}

interface HeroKit {
    placeholder: Texture;
    keepers: Group;
    dispose(): void;
}

const kits = new WeakMap<WebGLRenderer, HeroKit>();

function makePlaceholder(): Texture {
    const texture = new DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    texture.colorSpace = SRGBColorSpace;
    texture.needsUpdate = true;
    return texture;
}

/** The white 1×1 map every printed hero part starts with, for this renderer */
export function heroPlaceholder(gl: WebGLRenderer): Texture {
    let kit = kits.get(gl);
    if (!kit) {
        const placeholder = makePlaceholder();
        kit = { placeholder, keepers: new Group(), dispose: () => placeholder.dispose() };
        kits.set(gl, kit);
    }
    return kit.placeholder;
}

/** An unlit printed part: white placeholder map, tinted by `color` until its art arrives */
export function heroPrint(placeholder: Texture, color = "#ffffff", extra: MeshBasicMaterialParameters = {}): MeshBasicMaterial {
    return new MeshBasicMaterial({ color, map: placeholder, toneMapped: false, ...extra });
}

/** The disc: iridescent physical on Mid+, unlit on Low; its label (with the centre hole cut out by alphaTest) replaces the placeholder */
export function heroDisc(physical: boolean, placeholder: Texture): Material {
    if (!physical) return heroPrint(placeholder, "#ffffff", { alphaTest: 0.5, side: DoubleSide });
    return new MeshPhysicalMaterial({
        color: 0xffffff,
        map: placeholder,
        metalness: 0.55,
        roughness: 0.2,
        iridescence: 1,
        iridescenceIOR: 1.45,
        iridescenceThicknessRange: [180, 560],
        alphaTest: 0.5,
        side: DoubleSide,
    });
}

/** The vertex-shaded unlit boxes (trays, the cassette shell, the book's boards) */
export function heroShaded(): MeshBasicMaterial {
    return new MeshBasicMaterial({ vertexColors: true, toneMapped: false });
}

/**
 * Mount the keepers for this renderer under `parent` (hidden: three's compile still visits
 * them, the render loop doesn't). Returns the unmount, which disposes the kit.
 */
export function mountHeroKeepers(gl: WebGLRenderer, tier: QualityTier, parent: Object3D): () => void {
    const placeholder = heroPlaceholder(gl);
    const kit = kits.get(gl);
    if (!kit) return () => {};
    const physical = heroPhysical(tier);
    const geometry = new PlaneGeometry(0.01, 0.01);
    const plastic = createJewelPlastic(physical ? tier : "low");
    const materials: Material[] = [heroPrint(placeholder), heroDisc(physical, placeholder), heroShaded()];
    for (const material of [...materials, plastic]) {
        const mesh = new Mesh(geometry, material);
        mesh.frustumCulled = false;
        kit.keepers.add(mesh);
    }
    kit.keepers.visible = false;
    kit.keepers.name = "HeroKeepers";
    parent.add(kit.keepers);
    return () => {
        parent.remove(kit.keepers);
        kit.keepers.clear();
        geometry.dispose();
        materials.forEach((material) => material.dispose());
        disposeJewelPlastic(plastic);
        kit.dispose();
        if (kits.get(gl) === kit) kits.delete(gl);
    };
}
