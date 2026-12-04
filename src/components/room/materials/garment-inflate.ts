"use client";
"use no memo";

import {
    Box3,
    BufferGeometry,
    DoubleSide,
    Float32BufferAttribute,
    NormalBlending,
    PlaneGeometry,
    ShaderMaterial,
    Sphere,
    Vector3,
    type Texture,
} from "three";
import { FRAME_ASPECT, type GarmentForm } from "@/lib/room/garment-rail";
import { RACK_RAIL } from "@/lib/room/stations";

/** HangerParts' HANGER_CENTRE_Y and HOOK_SHIFT (kept here so materials don't import scene code) */
const HANGER_CENTRE_Y = -RACK_RAIL.hookDrop - 0.008;
const HOOK_SHIFT = 0.0115;

/**
 * The rack's garments as photographs with volume. Each garment is one mesh of two sheets, a
 * front and a back, over a grid laid on its render frame. The vertex shader lifts them apart
 * by the garment's shape field (textures: the Poisson "volume" in G, so a strip rounds into a
 * tube and the chest into a dome; the distance to the outline in R, which keeps a thin flat
 * seam where the picture's outline cuts the sheets, so front and back close exactly there),
 * folds the collar's back or a hood back behind the hook, wraps the shoulders round the body
 * and bends the hem as the garment swings. At 90° you see a believable side profile.
 *
 * Shading keeps the photograph: Printful's renders already carry their light, so the colour is
 * the picture itself, decoded from sRGB and written back out (not tone mapped), times a gentle
 * term from the sheet's own normal (1 where it faces the way the photo was taken, about 0.8 on
 * the turned-away sides) and a faint sheen at grazing angles. Nothing relights the print.
 *
 * Pictures are stored premultiplied by alpha (textures/garment-stream), so filtering and mips
 * never pull a dark or white fringe in from the transparent ground. Edges: the picture's alpha
 * sharpened to about a pixel, then alpha to coverage on Mid and High (multisampled) and a
 * clean cut at the edge on Low (no multisampling there; an ordered dither only for fades).
 * Both draw opaque, so a garment's own sleeve or hood never hides the body behind its soft
 * edge.
 *
 * Variants: the rail (instanced; per-instance form, a texture-array layer for the shape, the
 * small atlas picture and, for garments near the camera, a sharp 720 px layer it crossfades
 * to), and the close-up (one garment; 2D textures for front and back in two colours, A → B,
 * for the top-to-bottom colour wipe). Inside faces (seen through an open hem) are the fabric,
 * darkened.
 */

// ── Geometry ───────────────────────────────────────────────────────────────────

/**
 * Two sheets over the unit square (uv 0…1, v = 1 at the frame's top), `side` 0 front and 1
 * back, wound to face +z and −z. Positions are placed by the vertex shader; the bounds are
 * set by hand to hold any garment hanging from the origin.
 */
export function createGarmentGeometry(columns: number, rows: number): BufferGeometry {
    const positions: number[] = [];
    const uvs: number[] = [];
    const sides: number[] = [];
    const indices: number[] = [];
    for (let surface = 0; surface < 2; surface++) {
        const base = positions.length / 3;
        for (let j = 0; j <= rows; j++) {
            for (let i = 0; i <= columns; i++) {
                const u = i / columns;
                const v = j / rows;
                positions.push(u - 0.5, v - 1, 0);
                uvs.push(u, v);
                sides.push(surface);
            }
        }
        const row = columns + 1;
        for (let j = 0; j < rows; j++) {
            for (let i = 0; i < columns; i++) {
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
    geometry.boundingBox = new Box3(new Vector3(-0.6, -1.1, -0.35), new Vector3(0.6, 0.15, 0.35));
    geometry.boundingSphere = new Sphere(new Vector3(0, -0.45, 0), 0.85);
    return geometry;
}

/** Grid density: the near rail (and the close-up) bend smoothly; the bunched garments need little */
export function garmentGrid(tier: "low" | "mid" | "high", kind: "near" | "far" | "hero"): [number, number] {
    if (kind === "far") return [10, 12];
    if (kind === "hero") return tier === "low" ? [48, 54] : [72, 80];
    // Low: 20 × 24 for the open window (the bunch takes the far grid on every tier), which
    // leaves the overview headroom under Low's 150k-triangle budget with every zone in view
    return tier === "low" ? [20, 24] : tier === "mid" ? [46, 52] : [56, 62];
}

// ── Shaders ────────────────────────────────────────────────────────────────────

const COMMON = /* glsl */ `
#define FRAME_ASPECT ${FRAME_ASPECT.toFixed(6)}
/** Picture rows run top to bottom (uploaded unflipped): v = 1 is the frame's top */
vec2 img(vec2 uv) {
    return vec2(uv.x, 1.0 - uv.y);
}
vec2 mirrored(vec2 uv) {
    return vec2(1.0 - uv.x, uv.y);
}
`;

const VERTEX = /* glsl */ `
attribute float side;
${COMMON}
/** The contoured hanger's bar (HangerParts): its middle under the hook top, and the shank's offset */
#define HANGER_Y ${HANGER_CENTRE_Y.toFixed(5)}
#define HOOK_SHIFT ${HOOK_SHIFT.toFixed(5)}
uniform float uGrid;
#ifdef HERO
uniform vec4 uFormA;
uniform vec4 uFormB;
uniform vec4 uMotion;
uniform sampler2D uShape;
#else
/** width, frame top y, shoulder (fraction from the top), front thickness */
attribute vec4 aFormA;
/** neck half width (fraction), hood, squash, back ratio */
attribute vec4 aFormB;
/** hem bend (m), hem flare, opacity, the contoured hanger's span (0: none, the clip bar) */
attribute vec4 aMotion;
/** shape layer, atlas layer, sharp layer (−1: none), sharp mix */
attribute vec4 aTex;
uniform sampler2DArray uShape;
varying vec4 vTex;
#endif

varying vec2 vUv;
varying vec3 vWorldPos;
varying vec3 vNormalW;
varying float vSide;
varying float vFacing;
varying float vOpacity;
/** The way the garment's front faces, world space */
varying vec3 vFacingW;
/** Distance from the outline in grid cells (0 on the flat seam) */
varying float vEdge;

vec4 gA;
vec4 gB;
vec4 gM;
float gLayer;

vec4 shapeAt(vec2 uv) {
    uv = clamp(uv, vec2(0.0), vec2(1.0));
#ifdef HERO
    return textureLod(uShape, img(uv), 0.0);
#else
    return textureLod(uShape, vec3(img(uv), gLayer), 0.0);
#endif
}

vec3 clothPoint(vec2 uv, float s) {
    float W = gA.x;
    float H = W * FRAME_ASPECT;
    float top = gA.y;
    float squash = gB.z;
    vec4 f = shapeAt(uv);
    // The seam: both sheets come down to the middle plane at the outline (snapVertex puts the
    // vertices next to it on it) and stay there for most of a cell more, then rise over about
    // a cell and a half. A triangle the picture's outline cuts then has every vertex on (or
    // all but on) the middle plane, so the two sheets' silhouettes meet even edge-on: no
    // dashed slit of wall down the side seam between snapped vertices
    float d = f.r * 0.1 * W;
    float cell = W / uGrid;
    // (capped in metres: on Low's coarse grid a band of cells would flatten the shoulders, where
    // the hanger's arms have to fit)
    float bandTo = min(cell * 2.4, 0.042);
    float band = smoothstep(min(cell * 0.8, bandTo * 0.4), bandTo, d);
    float t = gA.w * squash * pow(max(f.g, 0.0), 0.72) * band;
    float x = (uv.x - 0.5) * W;
    float y = top - (1.0 - uv.y) * H;
    float ys = top - gA.z * H;
    float below = clamp((ys - y) / max(H * (1.0 - gA.z), 0.05), 0.0, 1.0);
    // Round the body: the sides wrap back a little, more at the shoulders where the hanger shapes it
    float xn = clamp(x / 0.24, -1.7, 1.7);
    float curve = -0.026 * xn * xn * mix(1.0, 0.35, below) * squash;
    x *= 1.0 + gM.y * below * below;
    float z = (s < 0.5 ? t : -t * gB.w) + curve + gM.x * below * below;
    // Above the shoulders, round the neck: the collar's back (or the hood) rolls back behind the
    // hook over a radius, a hood far enough to hang down behind the hanger
    float h = y - ys;
    float hood = gB.y;
    float reach = gB.x * W * mix(1.35, 1.12, hood);
    float across = 1.0 - smoothstep(reach * 0.8, reach * 1.3, abs(x));
    // Round the neck the fabric sits back behind the hook (and thinner: a collar, a hood's base),
    // so the hook stands clear in front of it
    float neck = across * smoothstep(ys - 0.022, ys + 0.004, y);
    z = mix(z, z * 0.4 - 0.016, neck);
    // The contoured hanger inside holds the shoulders out: along its arms (not at the neck,
    // where the hook comes up) the sheets clear its wood by a few millimetres, so seen side on
    // its tips stay inside. Never at the outline itself, which stays a closed seam
    float span = gM.w;
    if (span > 0.0) {
        float a = abs(x + HOOK_SHIFT) / (0.5 * span);
        float ease = smoothstep(0.35, 0.85, a);
        float barY = HANGER_Y - 0.046 * pow(min(a, 1.0), 1.7);
        float barZ = -0.009 * a * a;
        float halfDepth = 0.0055 + 0.0055 * ease + 0.0035;
        float halfHeight = 0.0085 + 0.0035 * ease;
        float k = smoothstep(0.3, 0.5, a) * (1.0 - smoothstep(1.0, 1.16, a));
        k *= 1.0 - smoothstep(halfHeight + 0.004, halfHeight + 0.026, abs(y - barY));
        k *= smoothstep(0.003, 0.016, d);
        z = s < 0.5 ? mix(z, max(z, barZ + halfDepth), k) : mix(z, min(z, barZ - halfDepth), k);
    }
    if (h > 0.0) {
        // Pressed into the bunch, a hood packs down flat rather than standing out behind
        h *= mix(0.45, 1.0, clamp((squash - 0.25) / 0.6, 0.0, 1.0) * hood + (1.0 - hood));
        // A hood rolls back over the hook and hangs down the back: its radius is set so that after
        // the half turn it lies on the back sheet (not out behind it as a fin), its top just under
        // the cable, behind the hook's curl
        float backFace = gA.w * gB.w * squash;
        float k = 1.0 / mix(0.05, clamp((backFace - 0.004) * 0.5, 0.016, 0.036), hood);
        float most = mix(0.55, 3.0, hood) * across;
        float arc = min(h, most / k);
        float a = k * arc;
        float rest = h - arc;
        float cy = sin(a) / k + rest * cos(a);
        float cz = -(1.0 - cos(a)) / k - rest * sin(a);
        float zp = -0.012;
        float dz = z - zp;
        y = ys + cy + dz * sin(a);
        z = zp + cz + dz * cos(a);
    }
    return vec3(x, y, z);
}

/**
 * A grid vertex just inside the outline moves out onto it (along the distance field's slope),
 * so the triangles the picture's outline cuts are flat there and the front and back sheets
 * close exactly where it cuts them: no slit to see the wall through at a grazing angle
 */
vec2 snapVertex(vec2 uv) {
    float W = gA.x;
    float H = W * FRAME_ASPECT;
    float cell = W / uGrid;
    float d = shapeAt(uv).r * 0.1 * W;
    if (d <= 0.0 || d > cell * 0.8) return uv;
    vec2 e = vec2(1.0 / 180.0, 1.0 / 200.0);
    float gx = (shapeAt(uv + vec2(e.x, 0.0)).r - shapeAt(uv - vec2(e.x, 0.0)).r) * 0.1 * W / (2.0 * e.x * W);
    float gy = (shapeAt(uv + vec2(0.0, e.y)).r - shapeAt(uv - vec2(0.0, e.y)).r) * 0.1 * W / (2.0 * e.y * H);
    float g = length(vec2(gx, gy));
    if (g < 0.2) return uv;
    vec2 move = -vec2(gx, gy) / g * d;
    return uv + vec2(move.x / W, move.y / H);
}

void main() {
#ifdef HERO
    gA = uFormA;
    gB = uFormB;
    gM = uMotion;
    gLayer = 0.0;
    vOpacity = uMotion.z;
#else
    gA = aFormA;
    gB = aFormB;
    gM = aMotion;
    gLayer = aTex.x;
    vTex = aTex;
    vOpacity = aMotion.z;
#endif
    float e = 0.6 / uGrid;
    vec2 at = snapVertex(uv);
    vec3 p = clothPoint(at, side);
    vec3 du = clothPoint(at + vec2(e, 0.0), side) - p;
    vec3 dv = clothPoint(at + vec2(0.0, e), side) - p;
    vec3 n = normalize(cross(du, dv));
    if (side > 0.5) n = -n;
    // How square on the sheet is to the way its photo was taken (front: +z, back: −z)
    vFacing = side < 0.5 ? n.z : -n.z;

    mat4 model = modelMatrix;
#ifdef USE_INSTANCING
    model = modelMatrix * instanceMatrix;
#endif
    vec4 world = model * vec4(p, 1.0);
    vWorldPos = world.xyz;
    vNormalW = normalize(mat3(model) * n);
    vFacingW = normalize(mat3(model) * vec3(0.0, 0.0, 1.0));
    vEdge = shapeAt(at).r * 0.1 * uGrid;
    vUv = at;
    vSide = side;
    gl_Position = projectionMatrix * viewMatrix * world;
}
`;

const FRAGMENT = /* glsl */ `
${COMMON}
#ifdef HERO
uniform sampler2D uFrontA;
uniform sampler2D uFrontB;
uniform sampler2D uBackA;
uniform sampler2D uBackB;
/** Real back pictures: x for A, y for B */
uniform vec2 uHasBack;
uniform float uWipe;
/** The garment's top and bottom in v, for the wipe */
uniform vec2 uWipeRange;
#else
uniform sampler2DArray uAtlas;
uniform sampler2DArray uSharp;
varying vec4 vTex;
#endif
uniform float uExposure;

varying vec2 vUv;
varying vec3 vWorldPos;
varying vec3 vNormalW;
varying float vSide;
varying float vFacing;
varying float vOpacity;
varying vec3 vFacingW;
varying float vEdge;

/** A 4 × 4 ordered-dither threshold, 1/32 … 31/32 */
float bayer4(vec2 p) {
    ivec2 q = ivec2(mod(p, 4.0));
    int i = q.x + q.y * 4;
    int m[16] = int[16](0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5);
    return (float(m[i]) + 0.5) / 16.0;
}

vec3 toLinear(vec3 c) {
    return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c));
}

#ifdef HERO
/**
 * One colour's picture for this sheet, premultiplied. The outline is the picture of the side
 * the camera is on (front and back renders don't share an outline exactly: a back is often
 * framed a little larger), so from the front you see exactly the front's outline and from
 * behind the back's; the colour is the sheet's own picture, or the other side's where only
 * that one reaches
 */
vec4 heroSide(sampler2D front, sampler2D back, float hasBack, bool frontView) {
    vec4 f = texture(front, img(vUv));
    vec4 b = hasBack > 0.5 ? texture(back, img(mirrored(vUv))) : f;
    vec4 own = vSide < 0.5 ? f : b;
    vec4 other = vSide < 0.5 ? b : f;
    float coverage = frontView ? f.a : b.a;
    vec3 colour = own.a > 0.5 ? own.rgb / own.a : other.rgb / max(other.a, 1e-4);
    return vec4(colour * coverage, coverage);
}
#endif

void main() {
    vec4 tex;
    float seam = 0.0;
#ifdef HERO
    float span = max(uWipeRange.x - uWipeRange.y, 0.05);
    float fromTop = (uWipeRange.x - vUv.y) / span;
    float soft = 0.06;
    float edge = mix(-soft, 1.0 + soft, uWipe);
    float toB = 1.0 - smoothstep(edge - soft, edge + soft, fromTop);
    bool frontView = dot(cameraPosition - vWorldPos, vFacingW) >= 0.0;
    vec4 a = heroSide(uFrontA, uBackA, uHasBack.x, frontView);
    vec4 b = toB > 0.001 ? heroSide(uFrontB, uBackB, uHasBack.y, frontView) : a;
    tex = mix(a, b, toB);
    seam = (1.0 - smoothstep(0.0, soft, abs(fromTop - edge))) * step(0.001, uWipe) * step(uWipe, 0.999);
#else
    vec2 st = img(vUv);
    tex = texture(uAtlas, vec3(st, vTex.y));
    if (vTex.z >= 0.0 && vTex.w > 0.001) tex = mix(tex, texture(uSharp, vec3(st, vTex.z)), vTex.w);
#endif
    // The picture's own edge, sharpened to about a pixel (the minified alpha would otherwise
    // leave a soft band); then the garment's fade
    float alpha = clamp((tex.a - 0.5) / max(fwidth(tex.a), 1e-4) + 0.5, 0.0, 1.0) * vOpacity;
    if (alpha < 0.01) discard;
    // On the flat seam the two sheets lie together: only the outside of the one facing you draws
    // (and a sheet's dark inside never shows along an edge where a fold lifts the other sheet)
    if (!gl_FrontFacing && vEdge < 0.8) discard;
    vec3 albedo = toLinear(clamp(tex.rgb / max(tex.a, 1e-4), 0.0, 1.0));

    vec3 N = normalize(vNormalW) * (gl_FrontFacing ? 1.0 : -1.0);
    vec3 V = normalize(cameraPosition - vWorldPos);
    float facing = clamp(vFacing, 0.0, 1.0);
    // The photo's own light where the sheet faces the way it was taken, falling off round the sides
    float shade = mix(0.76, 1.0, pow(facing, 0.85));
    // A touch of the bay's top light on surfaces that face up, a little less on those that face down
    shade *= 0.97 + 0.06 * clamp(N.y * 0.5 + 0.5, 0.0, 1.0);
    float grazing = pow(1.0 - clamp(abs(dot(N, V)), 0.0, 1.0), 4.0);
    vec3 colour = albedo * shade * uExposure + grazing * (albedo * 0.35 + vec3(0.025));
    colour += seam * 0.05;
    // Inside (an open hem, a sleeve, the hood): the same fabric in its own shadow. Turned side
    // on, though, a sheet's inside is what shows where two sheets can't quite round the side
    // seam: there it takes the outside's light, a shade darker, so a turned garment reads as one
    // closed piece instead of showing a dark slot down its side
    if (!gl_FrontFacing) {
        float sideOn = 1.0 - abs(dot(normalize(V.xz + vec2(1e-5)), normalize(vFacingW.xz + vec2(1e-5))));
        colour = mix(albedo * 0.28, colour * 0.86, smoothstep(0.08, 0.35, sideOn));
    }

    gl_FragColor = vec4(colour, 1.0);
    #include <colorspace_fragment>
#ifdef ALPHA_TO_COVERAGE
    // Mid and High: multisampled coverage, drawn opaque (no blending order to get wrong)
    gl_FragColor.a = alpha;
#else
    // Low (no multisampling): a clean cut at the picture's own edge (dithering that one pixel
    // left a dotted fringe round every garment), and an ordered dither only for a fade
    if (tex.a < 0.5 || vOpacity < bayer4(gl_FragCoord.xy)) discard;
    gl_FragColor.a = 1.0;
#endif
}
`;

export interface GarmentMaterialOptions {
    hero: boolean;
    /** Alpha to coverage (the canvas has MSAA: Mid and High); else a dithered one-pixel edge */
    coverage: boolean;
    /** Grid columns of the geometry this draws (the seam width follows it) */
    grid: number;
    /** The rail: the arrays. The close-up: a first texture for every slot */
    atlas?: Texture;
    /** The rail's sharp layers as a uniform the textures swap in place (allocated on demand) */
    sharp?: { value: Texture };
    shape: Texture;
    placeholder?: Texture;
}

/** The garment cloth: both faces (the inside shows through an open hem) */
export function createGarmentMaterial(options: GarmentMaterialOptions): ShaderMaterial {
    const uniforms: Record<string, { value: unknown }> = {
        uGrid: { value: options.grid },
        uExposure: { value: 1 },
        uShape: { value: options.shape },
    };
    if (options.hero) {
        const placeholder = options.placeholder ?? options.shape;
        Object.assign(uniforms, {
            uFrontA: { value: placeholder },
            uFrontB: { value: placeholder },
            uBackA: { value: placeholder },
            uBackB: { value: placeholder },
            uHasBack: { value: [0, 0] },
            uWipe: { value: 0 },
            uWipeRange: { value: [1, 0] },
            uFormA: { value: [0.9, 0, 0.2, 0.05] },
            uFormB: { value: [0.1, 0, 1, 0.85] },
            uMotion: { value: [0, 0, 1, 0] },
        });
    } else {
        Object.assign(uniforms, { uAtlas: { value: options.atlas }, uSharp: options.sharp ?? { value: null } });
    }
    const defines: Record<string, string> = {};
    if (options.hero) defines.HERO = "";
    if (options.coverage) defines.ALPHA_TO_COVERAGE = "";
    const material = new ShaderMaterial({
        uniforms,
        vertexShader: VERTEX,
        fragmentShader: FRAGMENT,
        defines,
        transparent: false,
        depthWrite: true,
        side: DoubleSide,
        toneMapped: false,
    });
    material.alphaToCoverage = options.coverage;
    return material;
}

/** A form as the shader's vectors (squash 1 and opacity 1 unless given) */
export function formVectors(form: GarmentForm, squash = 1): { a: [number, number, number, number]; b: [number, number, number, number] } {
    return {
        a: [form.width, form.frameTop, form.shoulder, form.thickness],
        b: [form.neckHalf, form.hood ? 1 : 0, squash, form.backRatio],
    };
}

// ── The shadows on the bay wall ────────────────────────────────────────────────

const SHADOW_VERTEX = /* glsl */ `
attribute vec4 aShadow;
varying vec2 vUv;
varying vec2 vShadow;
void main() {
    vUv = uv;
    vShadow = aShadow.xy;
    gl_Position = projectionMatrix * viewMatrix * modelMatrix * instanceMatrix * vec4(position, 1.0);
}
`;

const SHADOW_FRAGMENT = /* glsl */ `
uniform sampler2DArray uShape;
uniform vec3 uTint;
varying vec2 vUv;
varying vec2 vShadow;
void main() {
    float mask = texture(uShape, vec3(vUv.x, 1.0 - vUv.y, vShadow.x)).b;
    float alpha = mask * vShadow.y;
    if (alpha < 0.004) discard;
    gl_FragColor = vec4(uTint * alpha, alpha);
}
`;

/**
 * A garment's soft shadow on the whitewashed wall: a quad in the wall's plane (facing +x) with
 * its outline blurred (the shape field's B), stretched to how wide the garment reads from the
 * light and offset down and along by its distance from the wall. Instanced: aShadow = (shape
 * layer, opacity)
 */
export function createShadowMaterial(shape: Texture): ShaderMaterial {
    return new ShaderMaterial({
        uniforms: { uShape: { value: shape }, uTint: { value: [0.035, 0.03, 0.026] } },
        vertexShader: SHADOW_VERTEX,
        fragmentShader: SHADOW_FRAGMENT,
        transparent: true,
        premultipliedAlpha: true,
        blending: NormalBlending,
        depthWrite: false,
        toneMapped: false,
    });
}

/** The unit quad the shadows stretch: in the y–z plane facing +x, centred, uv across it */
export function createShadowGeometry(): PlaneGeometry {
    const plane = new PlaneGeometry(1, 1);
    // PlaneGeometry faces +z with u along +x; turn it to face +x with u along −z (screen left to right)
    plane.rotateY(Math.PI / 2);
    return plane;
}
