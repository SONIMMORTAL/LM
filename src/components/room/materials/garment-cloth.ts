"use client";
"use no memo";

import { Box3, BufferGeometry, Color, Float32BufferAttribute, ShaderMaterial, Sphere, SRGBColorSpace, Vector3, type Texture } from "three";
import { RACK_RAIL, type Vec3 } from "@/lib/room/stations";
import type { QualityTier } from "@/lib/room/tier";
import type { RoomMerch } from "@/lib/room/rack";
import type { PreparedGarment } from "../textures/garment-images";

/**
 * The rack's cloth: every garment (and every accessory on the wall) is a two-surface card,
 * a front sheet and a back sheet that meet at the garment's own outline (the picture's alpha)
 * and puff apart inside it (how deep inside the outline a point is, read in the vertex
 * shader), so the wooden hanger sits inside the garment the way it would. The sheet hangs
 * with a slight drape and flare, curves round the body, and a hood rolls back over the hanger
 * and hangs behind. Light is computed here, the same on every tier: a soft key from the tube
 * above the rack, a hemisphere fill, a fleece sheen at grazing angles, a normal from the
 * picture's luminance (so the folds and the print catch the light), and the dark of the gaps
 * between hangers. Colours are sampled as sRGB (decoded by the GPU) and written back out
 * through three's colour-space chunk; not tone mapped, so prints keep their colours.
 *
 * Two variants share the code: the rail (instanced, one texture array with a layer per
 * product, per-instance shape) and the hero (the picked garment at full resolution, two
 * picture sets A → B for the colour wipe). The puff's "how deep inside the outline" comes
 * from a coarse mip of the picture's alpha, read in the vertex shader.
 */

// ── Where a garment hangs from its hook ────────────────────────────────────────

/** A garment's cloth shape, in the hook-top frame (metres; front is +z) */
export interface ClothShape {
    /** The square frame's side */
    side: number;
    /** Local y of the frame's top edge */
    top: number;
    /** Fraction of the frame from its top where the hood rolls back (or the flare starts) */
    pivot: number;
    /** 0 none, 2 the hood rolls back over the hanger */
    fold: number;
    /** How far the front sheet puffs forward inside the outline (the back goes 0.8 of it) */
    bulge: number;
    /** Extra width at the hem */
    flare: number;
    /** 1 for a print (flat, no drape) */
    flat: number;
    /** The plain fabric, linear RGB */
    tint: Vec3;
    /** The garment's outline in the hook frame: centre and size, for hit boxes and labels */
    centre: Vec3;
    width: number;
    height: number;
    /** The hanger: contoured wood, or a flat bar with two clips */
    hanger: "contoured" | "clips";
    /** Hanger length (the clips sit inside its ends) */
    span: number;
    /** Where the price tag's string ties on, hook frame */
    tagAt: Vec3;
}

const HOOK_DROP = RACK_RAIL.hookDrop;

/** Hanging height of each kind of garment, outline top to hem (a hood counts until it rolls back) */
function garmentHeight(item: RoomMerch): number {
    const name = item.name.toLowerCase();
    if (item.audience === "kids") return /toddler/.test(name) ? 0.4 : 0.47;
    switch (item.category) {
        case "Hoodies":
            return /crop/.test(name) ? 0.6 : 0.74;
        case "Outerwear":
            return 0.72;
        case "Shorts":
            return 0.48;
        case "Dresses":
            return 0.86;
        default:
            return /crop/.test(name) ? 0.48 : 0.7;
    }
}

/** Accessory size limits: [most width, most height] in metres */
const ACCESSORY_SIZE: Record<string, readonly [number, number]> = {
    shoes: [0.33, 0.2],
    "phone-case": [0.09, 0.17],
    backpack: [0.33, 0.44],
    pillow: [0.4, 0.4],
    other: [0.26, 0.26],
};

function linear(rgb: readonly [number, number, number], scale = 1): Vec3 {
    const color = new Color().setRGB(rgb[0], rgb[1], rgb[2], SRGBColorSpace);
    return [color.r * scale, color.g * scale, color.b * scale];
}

/** How a prepared picture hangs (or stands) as cloth */
export function clothShape(item: RoomMerch, prepared: Pick<PreparedGarment, "box" | "hoodBase" | "shoulder" | "fabric" | "photo">): ClothShape {
    const { box, photo } = prepared;
    const tint = linear(prepared.fabric);

    if (item.kind === "accessory") {
        const [maxW, maxH] = photo ? (item.accessory === "phone-case" ? [0.2, 0.2] : [0.38, 0.38]) : ACCESSORY_SIZE[item.accessory] ?? ACCESSORY_SIZE.other;
        const side = Math.min(maxW / Math.max(box.w, 0.05), maxH / Math.max(box.h, 0.05));
        const bottom = box.y + box.h;
        const bulge = photo ? 0 : item.accessory === "backpack" ? 0.07 : item.accessory === "shoes" ? 0.035 : item.accessory === "phone-case" ? 0.004 : 0.05;
        const width = box.w * side;
        const height = box.h * side;
        return {
            side,
            top: bottom * side,
            pivot: 0,
            fold: 0,
            bulge,
            flare: 0,
            flat: photo ? 1 : 0.6,
            tint,
            centre: [(box.x + box.w / 2 - 0.5) * side, height / 2, 0],
            width,
            height,
            hanger: "clips",
            span: 0,
            tagAt: [0, 0, 0],
        };
    }

    const kids = item.audience === "kids";
    const style = photo ? "clips" : item.hanger;
    const targetHeight = photo ? 0.5 : garmentHeight(item);
    let side = targetHeight / Math.max(box.h, 0.05);
    // Sleeves spread flat make some pictures wide: keep the widest to about 72 cm
    const maxWidth = kids ? 0.5 : 0.72;
    if (box.w * side > maxWidth) side = maxWidth / box.w;
    const hood = style === "hoodie" && prepared.hoodBase !== null;

    let top: number;
    let pivot: number;
    if (hood) {
        pivot = prepared.hoodBase as number;
        // The neckline sits just under the hanger's neck; the hood rolls back behind the hook
        top = -HOOK_DROP - 0.006 + pivot * side;
    } else if (style === "clips") {
        pivot = box.y;
        // The waistband (or the print's top) hangs from the clips under the bar
        top = -HOOK_DROP - 0.032 + box.y * side;
    } else {
        pivot = box.y + 0.12 * box.h;
        // The back of the collar rides a centimetre and a half over the hanger's bar
        top = -HOOK_DROP + 0.016 + box.y * side;
    }

    const shoulderWidth = prepared.shoulder * side;
    const span = style === "clips"
        ? Math.min(0.4, Math.max(0.26, box.w * side * 0.92))
        : Math.min(kids ? 0.32 : 0.44, Math.max(kids ? 0.24 : 0.3, shoulderWidth * (hood ? 0.86 : 0.9)));
    const bulge = photo ? 0 : kids ? 0.022 : item.category === "Hoodies" ? 0.045 : item.category === "Outerwear" ? 0.04 : item.category === "Shorts" ? 0.03 : 0.026;
    const flare = photo ? 0 : item.category === "Dresses" ? 0.1 : item.category === "Shorts" ? 0.04 : 0.025;

    const width = box.w * side;
    const visibleTop = hood ? top - pivot * side : top - box.y * side;
    const bottom = top - (box.y + box.h) * side;
    const height = visibleTop - bottom;
    return {
        side,
        top,
        pivot,
        fold: hood ? 2 : 0,
        bulge,
        flare,
        flat: photo ? 1 : 0,
        tint,
        centre: [(box.x + box.w / 2 - 0.5) * side, (visibleTop + bottom) / 2, 0],
        width,
        height,
        hanger: style === "clips" ? "clips" : "contoured",
        span,
        // The camera-side end of the hanger (local −x), just under the arm, in front of the cloth
        tagAt: style === "clips" ? [-span * 0.4, -HOOK_DROP - 0.012, 0.016] : [-span * 0.42, -HOOK_DROP - 0.03, bulge * 0.7 + 0.014],
    };
}

// ── Geometry ───────────────────────────────────────────────────────────────────

/**
 * A front and a back sheet over the unit square (uv 0…1, `side` 0 front, 1 back), wound so
 * each faces its own way. The vertex shader places every vertex, so positions are only a
 * stand-in; the bounds are set by hand to hold any shape.
 */
export function createClothGeometry(segmentsX: number, segmentsY: number): BufferGeometry {
    const positions: number[] = [];
    const uvs: number[] = [];
    const sides: number[] = [];
    const indices: number[] = [];
    for (let surface = 0; surface < 2; surface++) {
        const base = positions.length / 3;
        for (let j = 0; j <= segmentsY; j++) {
            for (let i = 0; i <= segmentsX; i++) {
                const u = i / segmentsX;
                const v = j / segmentsY;
                positions.push(u - 0.5, v - 1, 0);
                uvs.push(u, v);
                sides.push(surface);
            }
        }
        const row = segmentsX + 1;
        for (let j = 0; j < segmentsY; j++) {
            for (let i = 0; i < segmentsX; i++) {
                const a = base + j * row + i;
                const b = a + 1;
                const c = a + row;
                const d = c + 1;
                if (surface === 0) indices.push(a, b, d, a, d, c);
                else indices.push(a, d, b, a, c, d);
            }
        }
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
    geometry.setAttribute("uv", new Float32BufferAttribute(uvs, 2));
    geometry.setAttribute("side", new Float32BufferAttribute(sides, 1));
    geometry.setIndex(indices);
    // The shader places the cloth anywhere within a metre-wide frame hanging under the hook (or
    // standing on its base): bounds that hold every shape, so frustum culling stays correct
    geometry.boundingBox = new Box3(new Vector3(-0.5, -1.0, -0.2), new Vector3(0.5, 0.55, 0.2));
    geometry.boundingSphere = new Sphere(new Vector3(0, -0.22, 0), 0.92);
    return geometry;
}

/** Grid density per tier: the puff and the hood roll need vertices to bend */
export function clothSegments(tier: QualityTier): [number, number] {
    return tier === "low" ? [12, 17] : tier === "mid" ? [20, 28] : [26, 36];
}

// ── Light ──────────────────────────────────────────────────────────────────────

export interface RackLight {
    keyPos: { value: Vector3 };
    keyColor: { value: Color };
    sky: { value: Color };
    ground: { value: Color };
    exposure: { value: number };
}

/** Light uniforms shared by every material in one zone (one object, so one write moves them all) */
export function createRackLight(keyPos: Vec3, exposure = 1): RackLight {
    return {
        keyPos: { value: new Vector3(keyPos[0], keyPos[1], keyPos[2]) },
        keyColor: { value: new Color(1.0, 0.95, 0.88) },
        sky: { value: new Color(0.3, 0.33, 0.37) },
        ground: { value: new Color(0.13, 0.11, 0.095) },
        exposure: { value: exposure },
    };
}

export function lightUniforms(light: RackLight): Record<string, { value: unknown }> {
    return { uKeyPos: light.keyPos, uKeyColor: light.keyColor, uSky: light.sky, uGround: light.ground, uExposure: light.exposure };
}

/** The shared lighting chunk: soft key with falloff, wrapped diffuse, hemisphere fill */
export const LIGHT_GLSL = /* glsl */ `
uniform vec3 uKeyPos;
uniform vec3 uKeyColor;
uniform vec3 uSky;
uniform vec3 uGround;
uniform float uExposure;

vec3 rackDiffuse(vec3 N, vec3 P, float ao, out vec3 L) {
    vec3 toKey = uKeyPos - P;
    float dist = length(toKey);
    L = toKey / max(dist, 1e-3);
    float wrapped = max(0.0, (dot(N, L) + 0.4) / 1.4);
    float fall = 1.25 / (1.0 + 0.09 * dist * dist);
    vec3 hemi = mix(uGround, uSky, N.y * 0.5 + 0.5);
    return (uKeyColor * wrapped * fall * mix(0.55, 1.0, ao) + hemi * ao) * uExposure;
}

float rackHash(vec2 p) {
    return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453);
}
`;

// ── The cloth shader ───────────────────────────────────────────────────────────

/**
 * Pictures are stored with their rows top to bottom and uploaded as they are (no flip), so
 * the shader reads v upside down: img(uv) is the picture point under a cloth uv (v = 1 at the
 * top). The rail reads one layer of a texture array per garment; the hero reads 2D textures.
 */
const COMMON_GLSL = /* glsl */ `
vec2 img(vec2 uv) {
    return vec2(uv.x, 1.0 - uv.y);
}
vec2 mirrored(vec2 uv) {
    return vec2(1.0 - uv.x, uv.y);
}
`;

const VERTEX = /* glsl */ `
attribute float side;
${COMMON_GLSL}
uniform float uThickLod;
#ifdef HERO
uniform vec4 uShapeA;
uniform vec4 uShapeB;
uniform vec4 uMiscA;
uniform vec4 uMiscB;
uniform vec4 uTintA;
uniform vec4 uTintB;
uniform sampler2D uFrontA;
uniform sampler2D uFrontB;
uniform sampler2D uBackA;
uniform sampler2D uBackB;
uniform vec4 uHas;
uniform float uWipe;
uniform float uHeroReveal;
#else
attribute vec4 aShape;
attribute vec4 aMisc;
attribute vec4 aTint;
attribute float aLayer;
uniform sampler2DArray uAtlas;
varying float vLayer;
#endif

varying vec2 vUv;
varying vec3 vWorldPos;
varying vec3 vNormalW;
varying vec3 vTangentW;
varying vec3 vBitangentW;
varying float vSide;
varying float vRoll;
varying float vThick;
varying float vReveal;
varying vec4 vTint;

vec4 gShape;
vec4 gMisc;

/**
 * How deep inside the outline a point is: the alpha of a coarse mip (a ~32 px box blur; the
 * close-up's finer grid reads one level coarser, so its bulge rises over several cells and its
 * edge seen at an angle is a smooth curve rather than a staircase of cells)
 */
float thickAt(vec2 uv) {
    uv = clamp(uv, 0.0, 1.0);
#ifdef HERO
    float lod = uThickLod + 1.0;
    float a = uHas.x > 0.5 ? textureLod(uFrontA, img(uv), lod).a : textureLod(uBackA, img(mirrored(uv)), lod).a;
    float b = uHas.y > 0.5 ? textureLod(uFrontB, img(uv), lod).a : textureLod(uBackB, img(mirrored(uv)), lod).a;
    return mix(a, b, uWipe);
#else
    return textureLod(uAtlas, vec3(img(uv), aLayer), uThickLod).a;
#endif
}

vec3 clothPoint(vec2 uv, float s, out float roll) {
    float L = gShape.x;
    float yTop = gShape.y;
    float pivot = gShape.z;
    float fold = gShape.w;
    float bulge = gMisc.x;
    float flare = gMisc.y;
    float shaping = 1.0 - gMisc.z;
    float t = 1.0 - uv.y;
    // Flat right at the outline (the coarse alpha is about 0.5 there), so the two sheets meet
    // in a seam and the alpha cut runs over near-flat triangles: a smooth edge from any angle
    float puff = smoothstep(0.46, 0.94, thickAt(uv));
    float below = clamp((t - pivot) / max(1.0 - pivot, 0.05), 0.0, 1.0);
    float x = (uv.x - 0.5) * L * (1.0 + flare * below * below);
    float facing = s < 0.5 ? 1.0 : -0.8;
    float curve = -0.2 * L * (uv.x - 0.5) * (uv.x - 0.5) * shaping;
    float belly = (0.014 * sin(3.14159 * below) - 0.012 * below * below) * shaping;
    float z = bulge * puff * facing + curve + belly;
    float y = yTop - t * L;
    roll = 0.0;
    if (fold > 1.5 && t < pivot + 0.07) {
        // The hood: the neckline curves back, the hood rolls over a 26 mm radius behind the
        // hook and hangs down the back
        float yP = yTop - pivot * L;
        float zBack = -0.4 * bulge + curve;
        float offset = s < 0.5 ? 0.003 : -0.003;
        if (t >= pivot) {
            z = mix(z, zBack + offset, smoothstep(pivot + 0.07, pivot, t));
        } else {
            float r = 0.026;
            float arcLength = 3.14159 * r;
            float travelled = (pivot - t) * L;
            vec2 p;
            vec2 n;
            float phi;
            if (travelled < arcLength) {
                phi = travelled / r;
                p = vec2(r * sin(phi), -r * (1.0 - cos(phi)));
                n = vec2(sin(phi), cos(phi));
            } else {
                phi = 3.14159;
                p = vec2(-(travelled - arcLength), -2.0 * r);
                n = vec2(0.0, -1.0);
            }
            y = yP + p.x + n.x * offset;
            z = zBack + p.y + n.y * offset;
            roll = clamp(phi / 3.14159, 0.0, 1.0);
        }
    }
    return vec3(x, y, z);
}

void main() {
#ifdef HERO
    gShape = mix(uShapeA, uShapeB, uWipe);
    gMisc = mix(uMiscA, uMiscB, uWipe);
    vTint = mix(uTintA, uTintB, uWipe);
    vReveal = uHeroReveal;
#else
    gShape = aShape;
    gMisc = aMisc;
    vTint = aTint;
    vLayer = aLayer;
    vReveal = aMisc.w;
#endif
    float roll;
    float ignored;
    vec3 p = clothPoint(uv, side, roll);
    vec3 du = clothPoint(uv + vec2(0.012, 0.0), side, ignored) - p;
    vec3 dv = clothPoint(uv + vec2(0.0, 0.012), side, ignored) - p;
    vec3 n = normalize(cross(du, dv));
    if (side > 0.5) n = -n;

    mat4 model = modelMatrix;
#ifdef USE_INSTANCING
    model = modelMatrix * instanceMatrix;
#endif
    vec4 world = model * vec4(p, 1.0);
    mat3 basis = mat3(model);
    vWorldPos = world.xyz;
    vNormalW = normalize(basis * n);
    vTangentW = normalize(basis * du);
    vBitangentW = normalize(basis * dv);
    vUv = uv;
    vSide = side;
    vRoll = roll;
    vThick = thickAt(uv);
    gl_Position = projectionMatrix * viewMatrix * world;
}
`;

const FRAGMENT = /* glsl */ `
${LIGHT_GLSL}
${COMMON_GLSL}
#ifdef HERO
uniform sampler2D uFrontA;
uniform sampler2D uFrontB;
uniform sampler2D uBackA;
uniform sampler2D uBackB;
/** Real pictures: x front A, y front B, z back A, w back B */
uniform vec4 uHas;
uniform float uWipe;
#else
uniform sampler2DArray uAtlas;
varying float vLayer;
#endif
uniform vec2 uTexel;
uniform float uBump;

varying vec2 vUv;
varying vec3 vWorldPos;
varying vec3 vNormalW;
varying vec3 vTangentW;
varying vec3 vBitangentW;
varying float vSide;
varying float vRoll;
varying float vThick;
varying float vReveal;
varying vec4 vTint;

float perceived(vec3 c) {
    return sqrt(max(dot(c, vec3(0.299, 0.587, 0.114)), 0.0));
}

/** The picture's brightness slope: folds and print edges as a normal tilt */
vec2 luminanceSlope(sampler2D map, vec2 uv, vec2 texel) {
    float l = perceived(textureLod(map, uv - vec2(texel.x, 0.0), 0.0).rgb);
    float r = perceived(textureLod(map, uv + vec2(texel.x, 0.0), 0.0).rgb);
    float d = perceived(textureLod(map, uv + vec2(0.0, texel.y), 0.0).rgb);
    float u = perceived(textureLod(map, uv - vec2(0.0, texel.y), 0.0).rgb);
    return clamp(vec2(r - l, u - d), -0.35, 0.35);
}

#ifndef HERO
vec2 luminanceSlope(sampler2DArray map, vec2 uv, float layer, vec2 texel) {
    float l = perceived(textureLod(map, vec3(uv - vec2(texel.x, 0.0), layer), 0.0).rgb);
    float r = perceived(textureLod(map, vec3(uv + vec2(texel.x, 0.0), layer), 0.0).rgb);
    float d = perceived(textureLod(map, vec3(uv + vec2(0.0, texel.y), layer), 0.0).rgb);
    float u = perceived(textureLod(map, vec3(uv - vec2(0.0, texel.y), layer), 0.0).rgb);
    return clamp(vec2(r - l, u - d), -0.35, 0.35);
}
#endif

#ifdef HERO
vec4 heroFace(sampler2D front, sampler2D back, float hasFront, float hasBack, vec3 tint) {
    if (vSide < 0.5) {
        if (hasFront > 0.5) return texture(front, img(vUv));
        return vec4(tint, texture(back, img(mirrored(vUv))).a);
    }
    if (hasBack > 0.5) return texture(back, img(mirrored(vUv)));
    // No picture of the back: the plain fabric, a shade darker, in the front's outline
    return vec4(tint * 0.9, texture(front, img(vUv)).a);
}
#endif

void main() {
    if (vReveal < 0.999 && rackHash(floor(gl_FragCoord.xy)) > vReveal) discard;
    vec3 albedo;
    float alpha;
    vec2 slope = vec2(0.0);
    float seam = 0.0;
#ifdef HERO
    float fromTop = 1.0 - vUv.y;
    float soft = 0.045;
    float edge = uWipe * (1.0 + 2.0 * soft) - soft;
    float toB = 1.0 - smoothstep(edge - soft, edge + soft, fromTop);
    seam = (1.0 - smoothstep(0.0, soft, abs(fromTop - edge))) * step(0.001, uWipe) * step(uWipe, 0.999);
    vec4 a = heroFace(uFrontA, uBackA, uHas.x, uHas.z, vTint.rgb);
    vec4 b = heroFace(uFrontB, uBackB, uHas.y, uHas.w, vTint.rgb);
    vec4 face = mix(a, b, toB);
    albedo = face.rgb;
    alpha = face.a;
    if (vSide < 0.5) {
        if (toB > 0.5 && uHas.y > 0.5) slope = luminanceSlope(uFrontB, img(vUv), uTexel);
        else if (toB <= 0.5 && uHas.x > 0.5) slope = luminanceSlope(uFrontA, img(vUv), uTexel);
    } else {
        if (toB > 0.5 && uHas.w > 0.5) slope = luminanceSlope(uBackB, img(mirrored(vUv)), uTexel) * vec2(-1.0, 1.0);
        else if (toB <= 0.5 && uHas.z > 0.5) slope = luminanceSlope(uBackA, img(mirrored(vUv)), uTexel) * vec2(-1.0, 1.0);
    }
#else
    vec4 tex = texture(uAtlas, vec3(img(vUv), vLayer));
    alpha = tex.a;
    if (vSide < 0.5) {
        albedo = tex.rgb;
        slope = luminanceSlope(uAtlas, img(vUv), vLayer, uTexel);
    } else {
        albedo = vTint.rgb * 0.9;
    }
#endif
    // The rolled hood's outside is plain fabric
    albedo = mix(albedo, vTint.rgb * 0.88, smoothstep(0.3, 0.65, vRoll));

#ifdef ALPHA_TO_COVERAGE
    float coverage = clamp((alpha - 0.5) / max(fwidth(alpha), 1e-4) + 0.5, 0.0, 1.0);
    if (coverage < 0.01) discard;
#else
    if (alpha < 0.5) discard;
    float coverage = 1.0;
#endif

    vec3 N = normalize(vNormalW);
    vec3 T = normalize(vTangentW);
    vec3 B = normalize(vBitangentW);
    float facing = vSide < 0.5 ? 1.0 : -1.0;
    N = normalize(N - uBump * facing * (slope.x * T + slope.y * B));
    vec3 V = normalize(cameraPosition - vWorldPos);
    if (dot(N, V) < 0.0) N = normalize(N + V * (0.01 - dot(N, V)));

    // Occlusion: deep in the gap between hangers (toward local +x while they hang fanned),
    // the creases near the outline, and the underside of a rolled hood
    float gap = 1.0 - vTint.w * 0.62 * smoothstep(0.08, 1.0, vUv.x);
    float crease = mix(0.74, 1.0, smoothstep(0.18, 0.85, vThick));
    float hoodShade = mix(1.0, 0.72, smoothstep(0.4, 1.0, vRoll));
    float ao = gap * crease * hoodShade;

    vec3 L;
    vec3 light = rackDiffuse(N, vWorldPos, ao, L);
    float grazing = pow(1.0 - max(dot(N, V), 0.0), 3.0);
    vec3 sheen = uKeyColor * grazing * 0.22 * max(0.0, dot(N, L) + 0.3) * ao * uExposure;
    vec3 color = albedo * light + sheen * (0.35 + albedo) + seam * 0.06;

    gl_FragColor = vec4(color, coverage);
    #include <colorspace_fragment>
}
`;

export interface ClothMaterialOptions {
    tier: QualityTier;
    light: RackLight;
    hero: boolean;
    /** The rail's texture array, or the hero's first pictures (replaced as they load) */
    placeholder: Texture;
    /** Texel size of the pictures, for the luminance normal */
    texel: number;
    /** The mip level whose alpha is ~32 px across: log2(size / 32) */
    thickLod: number;
}

/** The cloth ShaderMaterial; alpha to coverage where the canvas has MSAA (Mid and High) */
export function createClothMaterial(options: ClothMaterialOptions): ShaderMaterial {
    const { tier, light, hero, placeholder, texel, thickLod } = options;
    const a2c = tier !== "low";
    const uniforms: Record<string, { value: unknown }> = {
        ...lightUniforms(light),
        uTexel: { value: [texel, texel] },
        uBump: { value: hero ? 1.1 : 1.35 },
        uThickLod: { value: thickLod },
    };
    if (hero) {
        Object.assign(uniforms, {
            uFrontA: { value: placeholder },
            uFrontB: { value: placeholder },
            uBackA: { value: placeholder },
            uBackB: { value: placeholder },
            uHas: { value: [1, 1, 0, 0] },
            uWipe: { value: 0 },
            uHeroReveal: { value: 1 },
            uShapeA: { value: [0.8, 0, 0, 0] },
            uShapeB: { value: [0.8, 0, 0, 0] },
            uMiscA: { value: [0, 0, 0, 1] },
            uMiscB: { value: [0, 0, 0, 1] },
            uTintA: { value: [0.1, 0.1, 0.1, 0] },
            uTintB: { value: [0.1, 0.1, 0.1, 0] },
        });
    } else {
        Object.assign(uniforms, { uAtlas: { value: placeholder } });
    }
    const material = new ShaderMaterial({
        uniforms,
        vertexShader: VERTEX,
        fragmentShader: FRAGMENT,
        defines: { ...(hero ? { HERO: "" } : {}), ...(a2c ? { ALPHA_TO_COVERAGE: "" } : {}) },
        toneMapped: false,
    });
    material.alphaToCoverage = a2c;
    return material;
}

/** A cloth shape as the shader's four vectors: shape, misc (w is the reveal), tint (w is the gap shade) */
export function shapeVectors(shape: ClothShape, reveal: number, gap: number): { shape: [number, number, number, number]; misc: [number, number, number, number]; tint: [number, number, number, number] } {
    return {
        shape: [shape.side, shape.top, shape.pivot, shape.fold],
        misc: [shape.bulge, shape.flare, shape.flat, reveal],
        tint: [shape.tint[0], shape.tint[1], shape.tint[2], gap],
    };
}
