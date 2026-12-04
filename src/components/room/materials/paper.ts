"use client";
"use no memo";

import {
    BackSide,
    CanvasTexture,
    Color,
    DataTexture,
    FrontSide,
    MeshLambertMaterial,
    MeshPhysicalMaterial,
    MeshStandardMaterial,
    NoColorSpace,
    RepeatWrapping,
    SRGBColorSpace,
    Vector2,
    type Material,
    type Side,
    type Texture,
} from "three";
import type { QualityTier } from "@/lib/room/tier";
import { makeCanvas } from "../textures/book-pages";
import { seededRandom } from "../textures/procedural";

/**
 * Paper and binding materials for the table's black book and magazine.
 *  - Low: Lambert (the room's hemisphere fill only), the page art as drawn.
 *  - Mid / High: Standard, sketchbook stock rough with a faint fibre normal; the magazine's
 *    coated stock smoother (High adds a thin clearcoat for the gloss).
 * Every page material starts with a 1×1 paper-coloured map, so a page's art arriving only
 * swaps the map uniform and never recompiles. Each material also lifts its shadows a little
 * with the page art as emissive, standing in for the light the paper bounces about (the room
 * keeps its real lights few).
 */

/** A 1×1 texture of one colour: the map a page shows until its art is drawn */
export function solidTexture(color: string): Texture {
    const c = new Color(color).convertLinearToSRGB();
    const texture = new DataTexture(new Uint8Array([c.r * 255, c.g * 255, c.b * 255, 255]), 1, 1);
    texture.colorSpace = SRGBColorSpace;
    texture.needsUpdate = true;
    return texture;
}

/** A small tiling normal map of paper tooth and fibres */
export function fibreNormal(size = 256, seed = 5): Texture {
    const random = seededRandom(seed);
    const heights = new Float32Array(size * size);
    for (let i = 0; i < heights.length; i++) heights[i] = random() * 0.35;
    // Fibres: short raised strokes, wrapped round the tile
    for (let f = 0; f < size * 0.9; f++) {
        let x = random() * size;
        let y = random() * size;
        const angle = random() * Math.PI * 2;
        const length = 6 + random() * 22;
        for (let s = 0; s < length; s++) {
            x += Math.cos(angle);
            y += Math.sin(angle);
            const i = ((Math.floor(y) % size) + size) % size;
            const j = ((Math.floor(x) % size) + size) % size;
            heights[i * size + j] += 0.6;
        }
    }
    const [canvas, ctx] = makeCanvas(size, size);
    const image = ctx.createImageData(size, size);
    const at = (x: number, y: number) => heights[(((y % size) + size) % size) * size + (((x % size) + size) % size)];
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            let nx = -(at(x + 1, y) - at(x - 1, y)) * 0.9;
            let ny = (at(x, y + 1) - at(x, y - 1)) * 0.9;
            let nz = 1;
            const length = Math.hypot(nx, ny, nz);
            nx /= length;
            ny /= length;
            nz /= length;
            const i = (y * size + x) * 4;
            image.data[i] = (nx * 0.5 + 0.5) * 255;
            image.data[i + 1] = (ny * 0.5 + 0.5) * 255;
            image.data[i + 2] = (nz * 0.5 + 0.5) * 255;
            image.data[i + 3] = 255;
        }
    }
    ctx.putImageData(image, 0, 0);
    const texture = new CanvasTexture(canvas);
    texture.colorSpace = NoColorSpace;
    texture.wrapS = texture.wrapT = RepeatWrapping;
    texture.repeat.set(9, 12);
    return texture;
}

export interface PaperOptions {
    /** The map to start with (a solidTexture placeholder) */
    placeholder: Texture;
    /** Coated magazine stock instead of sketchbook cartridge */
    gloss?: boolean;
    /** The fibre normal (Mid+) */
    normal?: Texture | null;
    /** BackSide for the back of a turning leaf */
    side?: Side;
    /** How much the page art lifts its own shadows (emissive), 0…1 */
    bounce?: number;
    /**
     * The gutter's shadow: pages darken toward the spine, which runs down u = 0.5 of every
     * spread texture (and of the binding atlas's endpaper). `strength` at the spine, falling off
     * over `width` in u; only where v ≥ `vFrom` (the page area, not the page-edge strip below it)
     */
    gutter?: { strength: number; width: number; vFrom: number };
}

/** Darken the page toward the spine: the paper curving down into the binding catches less light */
function withGutter<T extends Material>(material: T, gutter: PaperOptions["gutter"]): T {
    if (!gutter || gutter.strength <= 0) return material;
    material.onBeforeCompile = (shader) => {
        shader.uniforms.uGutter = { value: [gutter.strength, gutter.width, gutter.vFrom] };
        shader.fragmentShader = shader.fragmentShader
            .replace("void main() {", "uniform vec3 uGutter;\nvoid main() {")
            .replace(
                "#include <map_fragment>",
                [
                    "#include <map_fragment>",
                    "float gutterShade = 1.0;",
                    "#ifdef USE_MAP",
                    "if (vMapUv.y >= uGutter.z) gutterShade = 1.0 - uGutter.x * exp(-abs(vMapUv.x - 0.5) / uGutter.y);",
                    "#endif",
                    "diffuseColor.rgb *= gutterShade;",
                ].join("\n")
            )
            .replace("#include <emissivemap_fragment>", "#include <emissivemap_fragment>\ntotalEmissiveRadiance *= gutterShade;");
    };
    material.customProgramCacheKey = () => "paper-gutter";
    return material;
}

/** A page's material for the tier */
export function createPaperMaterial(tier: QualityTier, options: PaperOptions): Material {
    return withGutter(paperMaterial(tier, options), options.gutter);
}

function paperMaterial(tier: QualityTier, options: PaperOptions): Material {
    const side = options.side ?? FrontSide;
    const bounce = options.bounce ?? 0.18;
    if (tier === "low") {
        const material = new MeshLambertMaterial({ map: options.placeholder, side, emissive: new Color(bounce, bounce, bounce), emissiveMap: options.placeholder });
        material.name = "paper-lambert";
        return material;
    }
    const shared = {
        map: options.placeholder,
        side,
        metalness: 0,
        emissive: new Color(bounce, bounce, bounce),
        emissiveMap: options.placeholder,
    };
    if (options.gloss) {
        if (tier === "high") {
            const material = new MeshPhysicalMaterial({ ...shared, roughness: 0.46, clearcoat: 0.45, clearcoatRoughness: 0.16, envMapIntensity: 1.1 });
            material.name = "paper-gloss-physical";
            return material;
        }
        const material = new MeshStandardMaterial({ ...shared, roughness: 0.34, envMapIntensity: 1.1 });
        material.name = "paper-gloss";
        return material;
    }
    const material = new MeshStandardMaterial({
        ...shared,
        roughness: 0.9,
        normalMap: options.normal ?? null,
        normalScale: new Vector2(0.28, 0.28),
        envMapIntensity: 0.5,
    });
    material.name = "paper-cartridge";
    return material;
}

/** Point a page material at a texture (map and its bounce together). No recompile: both always have a map */
export function setPaperMap(material: Material, texture: Texture): void {
    const m = material as MeshStandardMaterial;
    if (m.map === texture) return;
    m.map = texture;
    m.emissiveMap = texture;
}

export interface BindingTextures {
    map: Texture;
    normal: Texture;
    roughness: Texture;
}

/** The black book's boards, spine, elastic and ribbon (textures/book-cover's atlas) */
export function createBindingMaterial(tier: QualityTier, textures: BindingTextures): Material {
    if (tier === "low") {
        const material = new MeshLambertMaterial({ map: textures.map, side: FrontSide, emissive: new Color(0.12, 0.12, 0.12), emissiveMap: textures.map });
        material.name = "binding-lambert";
        return material;
    }
    const material = new MeshStandardMaterial({
        map: textures.map,
        normalMap: textures.normal,
        normalScale: new Vector2(0.9, 0.9),
        roughnessMap: textures.roughness,
        roughness: 1,
        metalness: 0,
        envMapIntensity: 0.9,
        emissive: new Color(0.1, 0.1, 0.1),
        emissiveMap: textures.map,
    });
    material.name = "binding";
    return material;
}

/** The side a leaf's back faces */
export const LEAF_BACK: Side = BackSide;
