"use client";
"use no memo";

import { CanvasTexture, Color, LinearMipmapLinearFilter, RepeatWrapping, ShaderMaterial, SRGBColorSpace, type Texture } from "three";
import { LIGHT_GLSL, lightUniforms, type RackLight } from "./garment-cloth";

/**
 * The rack's hard parts, lit like its cloth (the same key over the rack and hemisphere fill,
 * so wood, chrome and fabric agree on every tier without real-time lights):
 *  - "wood": light maple hangers with a grain map along their length and a soft lacquer shine
 *  - "chrome": hooks and clips; a fake reflection of the room (bright ceiling, dark floor, the
 *    tube as a streak), so they read as chrome without an environment map on Low
 *  - "tag": the kraft swing tags, reading their face, back or string from the tag atlas
 *  - "hanger": the cable rail's hanger set (HangerParts hangerSetGeometry): wood bars, the
 *    chrome hook and the price tag in one geometry; each instance keeps its own hanger
 *    (aHanger.y: 1 contoured, 2 clips), its bar stretched to aHanger.x and moved under the
 *    hook's shank, and its tag (aTag: where it ties on, its turn and tilt; aCell: its face)
 *  - "hardware": the cable, its standoffs, the bay's LED bar and the bay's painted wall (steel;
 *    `aGlow` 1 marks the bar's diffuser, drawn as lit, 2 the wall, drawn from its picture)
 * All are instanced (or static); non-uniform instance scale keeps correct normals.
 */

export type PropKind = "wood" | "chrome" | "tag" | "hanger" | "hardware";

/** How far above the card's tie line the string loops round the hook's shank (metres) */
const TAG_TIE_RISE = 0.02;

const VERTEX = /* glsl */ `
#define TAG_TIE_RISE ${TAG_TIE_RISE.toFixed(4)}
#ifdef MIXED_METAL
attribute float aMetal;
varying float vMetal;
#endif
#ifdef HANGER_SET
attribute float aVariant;
/** The bar's length and which hanger (1 contoured, 2 clips) */
attribute vec2 aHanger;
/** The swing tag (variant 3): its card's tie point's y and z in the hook frame, its turn toward the camera, and its tilt back to plumb */
attribute vec4 aTag;
/** The card's sideways offset (x, hook frame) and whether the tag shows at all (0 hidden) */
attribute vec2 aTagSide;
/** The tag's face in the tag atlas */
attribute vec4 aCell;
/** Tag parts: 0 face, 1 back, 2 string (−1 not a tag) */
attribute float aPart;
uniform float uHookShift;
uniform vec4 uBack;
uniform vec2 uString;
varying vec2 vMapUv;
varying float vTag;
#endif
#ifdef GLOW
attribute float aGlow;
varying float vGlow;
#endif
#ifdef TAG
attribute float aPart;
attribute vec4 aCell;
uniform vec4 uBack;
uniform vec2 uString;
varying vec2 vMapUv;
#endif
varying vec3 vWorldPos;
varying vec3 vNormalW;
varying vec2 vUv;

void main() {
    mat4 model = modelMatrix;
#ifdef USE_INSTANCING
    model = modelMatrix * instanceMatrix;
#endif
    vec3 local = position;
    vec3 localNormal = normal;
#ifdef HANGER_SET
    // Another hanger's parts collapse off screen; the bar stretches to its span under the shank
    if (aVariant > 0.5 && aVariant < 2.5 && abs(aVariant - aHanger.y) > 0.5) {
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        return;
    }
    vTag = 0.0;
    vMapUv = vec2(0.0);
    if (aVariant > 0.5 && aVariant < 2.5) {
        // Turned side on, the bar draws its arms in a little: inside the garment the cloth
        // hides the tips, but its two sheets can't wrap them that closely at a grazing angle,
        // so a full-length bar would poke its ends out through the side seam
        vec3 frontW = mat3(model) * vec3(0.0, 0.0, 1.0);
        vec3 toCamera = cameraPosition - (model * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
        float sideOn = 1.0 - abs(dot(normalize(frontW.xz + vec2(1e-5)), normalize(toCamera.xz + vec2(1e-5))));
        float span = aHanger.x * mix(1.0, 0.72, smoothstep(0.15, 0.6, sideOn));
        local.x = local.x * span - uHookShift;
        localNormal.x /= max(span, 0.05);
    } else if (aVariant > 2.5) {
        if (aTagSide.y < 0.5) {
            gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
            return;
        }
        // The swing tag on its string: tilted back to hang plumb, turned toward the camera, at its tie
        float ca = cos(aTag.w);
        float sa = sin(aTag.w);
        vec3 p1 = vec3(local.x, local.y * ca - local.z * sa, local.y * sa + local.z * ca);
        vec3 n1 = vec3(localNormal.x, localNormal.y * ca - localNormal.z * sa, localNormal.y * sa + localNormal.z * ca);
        float ct = cos(aTag.z);
        float st = sin(aTag.z);
        local = vec3(p1.x * ct + p1.z * st, p1.y, -p1.x * st + p1.z * ct) + vec3(-uHookShift + aTagSide.x, aTag.x, aTag.y);
        localNormal = vec3(n1.x * ct + n1.z * st, n1.y, -n1.x * st + n1.z * ct);
        // The string is looped round the hook's neck, just above the collar: its top end goes
        // there (not to a point in the air in front of the chest), so it runs down and out to
        // the card's hole whichever way the garment is turned
        if (aPart > 1.5 && position.y > -0.001) {
            local = vec3(-uHookShift + position.x, aTag.x + TAG_TIE_RISE, position.z + 0.0035);
        }
        vTag = 1.0;
        if (aPart < 0.5) vMapUv = aCell.xy + uv * aCell.zw;
        else if (aPart < 1.5) vMapUv = uBack.xy + uv * uBack.zw;
        else vMapUv = uString;
    }
#endif
#ifdef GLOW
    vGlow = aGlow;
#endif
    vec4 world = model * vec4(local, 1.0);
    mat3 m = mat3(model);
    vec3 n = localNormal / vec3(dot(m[0], m[0]), dot(m[1], m[1]), dot(m[2], m[2]));
    vNormalW = normalize(m * n);
    vWorldPos = world.xyz;
    vUv = uv;
#ifdef MIXED_METAL
    vMetal = aMetal;
#endif
#ifdef TAG
    if (aPart < 0.5) vMapUv = aCell.xy + uv * aCell.zw;
    else if (aPart < 1.5) vMapUv = uBack.xy + uv * uBack.zw;
    else vMapUv = uString;
#endif
    gl_Position = projectionMatrix * viewMatrix * world;
}
`;

const FRAGMENT = /* glsl */ `
${LIGHT_GLSL}
uniform vec3 uColor;
uniform float uShine;
uniform float uGloss;
#ifdef GRAIN
uniform sampler2D uGrain;
#endif
#ifdef TAG
uniform sampler2D uTagMap;
varying vec2 vMapUv;
#endif
#ifdef MIXED_METAL
varying float vMetal;
#endif
#ifdef GLOW
varying float vGlow;
uniform vec3 uGlowColor;
uniform sampler2D uWall;
#endif
#ifdef HANGER_SET
uniform sampler2D uTagMap;
varying vec2 vMapUv;
varying float vTag;
#endif
varying vec3 vWorldPos;
varying vec3 vNormalW;
varying vec2 vUv;

/** Chrome: a fake reflection of the room (bright ceiling, dark floor) and the tube as a streak */
vec3 chrome(vec3 albedo, vec3 N, vec3 V, vec3 L, vec3 H, vec3 diffuse) {
    vec3 R = reflect(-V, N);
    float sky = smoothstep(-0.35, 0.55, R.y);
    vec3 env = mix(uGround * 1.6, uSky * 3.2 + vec3(0.1), sky);
    float streak = pow(max(dot(R, L), 0.0), 48.0) * 4.0 + pow(max(dot(N, H), 0.0), 220.0) * 6.0;
    float fresnel = 0.55 + 0.45 * pow(1.0 - max(dot(N, V), 0.0), 3.0);
    return albedo * (env * fresnel + uKeyColor * streak * uExposure) + diffuse * 0.05;
}

void main() {
    vec3 N = normalize(vNormalW);
    vec3 V = normalize(cameraPosition - vWorldPos);
    vec3 albedo = uColor;
#ifdef GRAIN
    albedo *= texture(uGrain, vUv).rgb;
#endif
#ifdef TAG
    vec4 tag = texture(uTagMap, vMapUv);
    if (tag.a < 0.5) discard;
    albedo = tag.rgb;
#endif
#ifdef HANGER_SET
    bool isTag = vTag > 0.5;
    if (isTag) {
        vec4 card = texture(uTagMap, vMapUv);
        if (card.a < 0.5) discard;
        albedo = card.rgb;
    }
#endif
#ifdef GLOW
    // The bay's painted wall: its light is in its picture
    if (vGlow > 1.5) {
        vec4 paint = texture(uWall, vUv);
        if (paint.a < 0.5) discard;
        gl_FragColor = vec4(paint.rgb, 1.0);
        #include <colorspace_fragment>
        return;
    }
#endif
    vec3 L;
    vec3 diffuse = rackDiffuse(N, vWorldPos, 1.0, L);
    vec3 H = normalize(L + V);
#ifdef CHROME
    vec3 color = chrome(albedo, N, V, L, H, diffuse);
#ifdef GLOW
    if (vGlow > 0.5) color = uGlowColor;
#endif
#else
    float spec = pow(max(dot(N, H), 0.0), uGloss) * uShine;
    vec3 color = albedo * diffuse + uKeyColor * spec * uExposure;
#ifdef MIXED_METAL
#ifdef HANGER_SET
    if (vMetal > 0.5 && !isTag) color = chrome(vec3(0.84, 0.86, 0.87), N, V, L, H, diffuse);
    if (isTag) color = albedo * diffuse * 0.92 + uKeyColor * pow(max(dot(N, H), 0.0), 12.0) * 0.04 * uExposure;
#else
    if (vMetal > 0.5) color = chrome(vec3(0.84, 0.86, 0.87), N, V, L, H, diffuse);
#endif
#endif
#endif
    gl_FragColor = vec4(color, 1.0);
    #include <colorspace_fragment>
}
`;

/** Maple grain along u, a few faint rings across: one small canvas, repeated */
export function createGrainTexture(): CanvasTexture {
    const canvas = document.createElement("canvas");
    canvas.width = 512;
    canvas.height = 64;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("2D canvas unavailable");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, 512, 64);
    let seed = 7;
    const rand = () => {
        seed = (seed * 9301 + 49297) % 233280;
        return seed / 233280;
    };
    for (let i = 0; i < 70; i++) {
        const y = rand() * 64;
        const amplitude = 1 + rand() * 4;
        const wave = 0.01 + rand() * 0.03;
        const phase = rand() * 6.28;
        ctx.strokeStyle = `rgba(${120 + rand() * 40}, ${78 + rand() * 30}, ${40 + rand() * 20}, ${0.05 + rand() * 0.14})`;
        ctx.lineWidth = 0.6 + rand() * 1.6;
        ctx.beginPath();
        for (let x = 0; x <= 512; x += 8) {
            const yy = y + Math.sin(x * wave + phase) * amplitude;
            if (x === 0) ctx.moveTo(x, yy);
            else ctx.lineTo(x, yy);
        }
        ctx.stroke();
    }
    const texture = new CanvasTexture(canvas);
    texture.colorSpace = SRGBColorSpace;
    texture.wrapS = texture.wrapT = RepeatWrapping;
    texture.minFilter = LinearMipmapLinearFilter;
    texture.generateMipmaps = true;
    return texture;
}

export interface PropMaterialOptions {
    kind: PropKind;
    light: RackLight;
    color?: string;
    grain?: Texture;
    /** Geometry with an `aMetal` attribute: those vertices are drawn as chrome (a clip hanger's clips) */
    mixedMetal?: boolean;
    tagMap?: Texture;
    tagBack?: readonly [number, number, number, number];
    tagString?: readonly [number, number];
    /** "hanger": how far the bars sit from the hook's contact point (HangerParts HOOK_SHIFT) */
    hookShift?: number;
    /** "hardware": the LED diffuser's colour */
    glow?: string;
    /** "hardware": the bay's painted wall, drawn unlit where `aGlow` is 2 */
    wall?: Texture;
}

export function createPropMaterial(options: PropMaterialOptions): ShaderMaterial {
    const { kind, light } = options;
    const woody = kind === "wood" || kind === "hanger";
    const color = new Color(options.color ?? (woody ? "#d9b68b" : kind === "chrome" || kind === "hardware" ? "#d6dade" : "#ffffff"));
    const uniforms: Record<string, { value: unknown }> = {
        ...lightUniforms(light),
        uColor: { value: color },
        uShine: { value: woody ? 0.22 : 0.08 },
        uGloss: { value: woody ? 48 : 12 },
    };
    const defines: Record<string, string> = {};
    if (kind === "wood" && options.grain) {
        uniforms.uGrain = { value: options.grain };
        defines.GRAIN = "";
    }
    if (kind === "chrome" || kind === "hardware") defines.CHROME = "";
    if (kind === "hardware") {
        defines.GLOW = "";
        uniforms.uGlowColor = { value: new Color(options.glow ?? "#fff3df").multiplyScalar(1.35) };
        uniforms.uWall = { value: options.wall ?? null };
    }
    if (kind === "wood" && options.mixedMetal) defines.MIXED_METAL = "";
    if (kind === "hanger") {
        defines.MIXED_METAL = "";
        defines.HANGER_SET = "";
        uniforms.uHookShift = { value: options.hookShift ?? 0 };
        uniforms.uTagMap = { value: options.tagMap ?? null };
        uniforms.uBack = { value: options.tagBack ? [...options.tagBack] : [0, 0, 1, 1] };
        uniforms.uString = { value: options.tagString ? [...options.tagString] : [0, 0] };
        if (options.grain) {
            uniforms.uGrain = { value: options.grain };
            defines.GRAIN = "";
        }
    }
    if (kind === "tag") {
        defines.TAG = "";
        uniforms.uTagMap = { value: options.tagMap ?? null };
        uniforms.uBack = { value: options.tagBack ? [...options.tagBack] : [0, 0, 1, 1] };
        uniforms.uString = { value: options.tagString ? [...options.tagString] : [0, 0] };
    }
    return new ShaderMaterial({ uniforms, defines, vertexShader: VERTEX, fragmentShader: FRAGMENT, toneMapped: false });
}
