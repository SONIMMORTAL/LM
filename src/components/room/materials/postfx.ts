"use client";
"use no memo";

import {
    AddEquation,
    BufferGeometry,
    Color,
    CustomBlending,
    Float32BufferAttribute,
    HalfFloatType,
    LinearFilter,
    LinearSRGBColorSpace,
    Mesh,
    NoBlending,
    OneFactor,
    OrthographicCamera,
    ShaderMaterial,
    Vector2,
    Vector3,
    Vector4,
    WebGLRenderTarget,
    type Camera,
    type Object3D,
    type WebGLRenderer,
} from "three";
import { GRADE_GLSL } from "../bake/lightmap-material";
import { bloomSizes, BLOOM_LEVELS } from "./postfxPolicy";

/**
 * The film look on fast desktops: a glow on the tubes, the bulb and the wall screen's brightest
 * sparks, a split-tone grade in the label's colours (deep green shadows, warm tungsten
 * highlights), a soft vignette, a touch of red halation round the hottest lights, and fine grain.
 *
 * How it keeps the room's colours exactly as they were:
 *  - The scene renders into a half-float target that three treats like the screen
 *    (`isXRRenderTarget`, the flag three's own WebXR targets carry): every material tone maps
 *    (Khronos Neutral) and sRGB-encodes in its own shader, exactly as it does onto the canvas,
 *    and its shader programs are the very ones already compiled for the canvas. Blending
 *    happens on the same encoded values, so the base frame matches the plain canvas.
 *  - Nothing tone maps twice: the composite only clamps, adds the glow and grades.
 *  - The half floats keep what the canvas would clip: tone-mapped surfaces never reach 1.0
 *    (Neutral is asymptotic) and unlit art tops out at 1.0, so only the emitters that skip tone
 *    mapping on purpose (Lights: the tubes and the bulb; StereoScreen: only its hottest sparks,
 *    lifted up to 1.6× while the film look runs) go above it. The bloom's threshold sits just
 *    above 1.0, which is why white tees, album art and the screen's paint never glow.
 *
 * Passes: the scene (MSAA, see postfxPolicy msaaSamples) → a thresholded ½ downsample → four
 * 13-tap downsamples to 1/32 → four tent upsamples added back up the chain → one composite onto
 * the canvas. 10 full-screen draws on top of the scene's own.
 *
 * The scene buffer follows the drawing buffer exactly (a glide's lower DPR resizes it, as it
 * does the canvas: a smaller MSAA buffer is cheaper to draw and resolve than part of a big one).
 * The bloom levels are allocated once for the screen at the tier's full DPR and a glide draws
 * into their lower-left part (viewport, and uv scaled and clamped to it).
 */

const VERTEX = /* glsl */ `
varying vec2 vUv;
void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

/** ½-res: each output pixel thresholds its own 2×2 source texels (thin tubes stay bright), then averages */
const PREFILTER = /* glsl */ `
precision highp float;
uniform sampler2D tSource;
uniform ivec2 uSourceMax;
uniform float uThreshold;
uniform float uKnee;

vec3 bright(ivec2 p) {
    vec3 c = min(texelFetch(tSource, min(p, uSourceMax), 0).rgb, vec3(4.0));
    float br = max(c.r, max(c.g, c.b));
    float soft = clamp(br - uThreshold + uKnee, 0.0, 2.0 * uKnee);
    soft = soft * soft / (4.0 * uKnee + 1e-4);
    return c * (max(soft, br - uThreshold) / max(br, 1e-4));
}

void main() {
    ivec2 p = ivec2(gl_FragCoord.xy) * 2;
    vec3 sum = bright(p) + bright(p + ivec2(1, 0)) + bright(p + ivec2(0, 1)) + bright(p + ivec2(1, 1));
    gl_FragColor = vec4(sum * 0.25, 1.0);
}
`;

/**
 * Sampling the used part of a buffer: uv scaled into it, and clamped to its last texel centre
 * so the filter never reads what an earlier, larger frame left beyond it
 */
const REGION = /* glsl */ `
uniform sampler2D tSource;
uniform vec2 uTexel;
uniform vec2 uScale;
uniform vec2 uMax;
varying vec2 vUv;

vec3 tap(float x, float y) {
    return texture2D(tSource, min(vUv * uScale + uTexel * vec2(x, y), uMax)).rgb;
}
`;

/** The 13-tap downsample (Jimenez, "Next generation post processing in Call of Duty: AW") */
const DOWNSAMPLE = /* glsl */ `
precision highp float;
${REGION}
void main() {
    vec3 a = tap(-2.0, 2.0);
    vec3 b = tap(0.0, 2.0);
    vec3 c = tap(2.0, 2.0);
    vec3 d = tap(-2.0, 0.0);
    vec3 e = tap(0.0, 0.0);
    vec3 f = tap(2.0, 0.0);
    vec3 g = tap(-2.0, -2.0);
    vec3 h = tap(0.0, -2.0);
    vec3 i = tap(2.0, -2.0);
    vec3 j = tap(-1.0, 1.0);
    vec3 k = tap(1.0, 1.0);
    vec3 l = tap(-1.0, -1.0);
    vec3 m = tap(1.0, -1.0);
    vec3 color = e * 0.125 + (a + c + g + i) * 0.03125 + (b + d + f + h) * 0.0625 + (j + k + l + m) * 0.125;
    gl_FragColor = vec4(color, 1.0);
}
`;

/** A 3×3 tent upsample of the smaller level, added (blending one + one) onto the larger one */
const UPSAMPLE = /* glsl */ `
precision highp float;
uniform float uScatter;
${REGION}
void main() {
    vec3 sum = tap(0.0, 0.0) * 4.0;
    sum += (tap(-1.0, 0.0) + tap(1.0, 0.0) + tap(0.0, -1.0) + tap(0.0, 1.0)) * 2.0;
    sum += tap(-1.0, -1.0) + tap(1.0, -1.0) + tap(-1.0, 1.0) + tap(1.0, 1.0);
    gl_FragColor = vec4(sum * (uScatter / 16.0), 1.0);
}
`;

/**
 * Onto the canvas: clamp the scene where the canvas would have, screen the glow on, grade,
 * vignette, grain. All on display-encoded values; no tone mapping and no colour conversion
 * (the scene's materials did both, once).
 */
const COMPOSITE = /* glsl */ `
precision highp float;
uniform sampler2D tScene;
uniform sampler2D tBloom;
uniform sampler2D tHalo;
uniform vec4 uBloomRegion;
uniform vec4 uHaloRegion;
uniform float uBloom;
uniform float uHalation;
uniform float uGrade;
uniform float uVignette;
uniform float uGrain;
uniform float uSeed;
uniform float uGrainScale;
uniform float uAspect;
uniform vec3 uShadowGain;
uniform vec3 uHighlightGain;
uniform vec3 uLift;
uniform float uContrast;
varying vec2 vUv;

const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);
/** Film halation: light scattered back through the red-sensitive layer */
const vec3 HALATION_TINT = vec3(1.0, 0.3, 0.1);

/** Hash without sine (Dave Hoskins, MIT) */
float hash12(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}

void main() {
    vec3 color = clamp(texture2D(tScene, vUv).rgb, 0.0, 1.0);

    // The tubes' and the screen's sparks' glow, screened on so it rolls off instead of clipping
    vec3 bloom = texture2D(tBloom, min(vUv * uBloomRegion.xy, uBloomRegion.zw)).rgb;
    vec3 halo = texture2D(tHalo, min(vUv * uHaloRegion.xy, uHaloRegion.zw)).rgb;
    vec3 glow = bloom * uBloom + halo * (uHalation * HALATION_TINT);
    color = 1.0 - (1.0 - color) * exp(-glow);

    // Split tone: the shadows lean deep green, the highlights warm tungsten. Each is a per-channel
    // gain whose luminance is 1, so the tint never brightens or darkens; then a little more
    // midtone contrast, and the blacks lifted to a green-black
    float luma = dot(color, LUMA);
    vec3 gain = 1.0 + uShadowGain * (1.0 - smoothstep(0.05, 0.5, luma)) + uHighlightGain * smoothstep(0.35, 0.95, luma);
    vec3 graded = clamp(color * gain, 0.0, 1.0);
    graded = mix(graded, graded * graded * (3.0 - 2.0 * graded), uContrast);
    graded = graded * (1.0 - uLift) + uLift;
    color = mix(color, graded, uGrade);

    // Vignette: an ellipse fitted to the frame, falling off only in the outer third
    vec2 p = (vUv - 0.5) * vec2(uAspect, 1.0);
    float r = length(p) / length(vec2(uAspect, 1.0) * 0.5);
    color *= 1.0 - uVignette * smoothstep(0.42, 1.08, r);

    // Grain: one cell per CSS pixel, strongest in the midtones; a new pattern only on frames
    // that render anyway (the seed moves per rendered frame, never on its own)
    vec2 cell = floor(gl_FragCoord.xy / uGrainScale);
    float n = hash12(cell + uSeed * 517.0) + hash12(cell.yx * 1.31 + uSeed * 271.0 + 19.0) - 1.0;
    float m = clamp(dot(color, LUMA), 0.0, 1.0);
    color += n * uGrain * (0.35 + 2.6 * m * (1.0 - m));

    gl_FragColor = vec4(clamp(color, 0.0, 1.0), 1.0);
}
`;

/**
 * A per-channel gain toward `color`'s hue, minus 1: the colour divided by its own luminance
 * (so the gain's luminance is exactly 1), blended in by `strength`
 */
function tintGain(color: Color, strength: number): Vector3 {
    const luma = 0.2126 * color.r + 0.7152 * color.g + 0.0722 * color.b;
    return new Vector3(color.r / luma - 1, color.g / luma - 1, color.b / luma - 1).multiplyScalar(strength);
}

/** The label's deep green (#365332) and a warm tungsten (~3000 K), in display values */
const SHADOW_GAIN = tintGain(new Color().setRGB(0x36 / 255, 0x53 / 255, 0x32 / 255), 0.2);
const HIGHLIGHT_GAIN = tintGain(new Color().setRGB(1.0, 0.83, 0.64), 0.16);
/** Blacks sit on a green-black, never pure black */
const LIFT = new Vector3(0.006, 0.011, 0.008);

/** The look's settings for one frame */
export interface FilmFrame {
    /** 0 neutral (true colours while a product is in hand) … 1 the full grade */
    grade: number;
    bloom: number;
    halation: number;
    vignette: number;
    grain: number;
    /** 0…1, moved once per rendered frame (held still under reduced motion) */
    seed: number;
    /** Device pixels per grain cell: the DPR, so a cell is one CSS pixel */
    grainScale: number;
}

export const FILM_DEFAULTS: Omit<FilmFrame, "grade" | "seed" | "grainScale"> = {
    bloom: 1.1,
    halation: 0.35,
    vignette: 0.26,
    grain: 0.026,
};

/** The bloom's knee: values from 1.0 to 1.08 fade in, so plain white (1.0) never glows */
const THRESHOLD = 1.04;
const KNEE = 0.04;
/** How much of each smaller level is added back on the way up */
const SCATTER = 0.85;

function pass(fragmentShader: string, uniforms: ShaderMaterial["uniforms"], additive = false): ShaderMaterial {
    const material = new ShaderMaterial({
        vertexShader: VERTEX,
        fragmentShader,
        uniforms,
        depthTest: false,
        depthWrite: false,
        toneMapped: false,
    });
    if (additive) {
        material.blending = CustomBlending;
        material.blendEquation = AddEquation;
        material.blendSrc = OneFactor;
        material.blendDst = OneFactor;
    } else {
        material.blending = NoBlending;
    }
    return material;
}

function regionUniforms(): ShaderMaterial["uniforms"] {
    return { tSource: { value: null }, uTexel: { value: new Vector2() }, uScale: { value: new Vector2(1, 1) }, uMax: { value: new Vector2(1, 1) } };
}

function halfFloatTarget(samples = 0, depth = false): WebGLRenderTarget {
    return new WebGLRenderTarget(1, 1, {
        type: HalfFloatType,
        minFilter: LinearFilter,
        magFilter: LinearFilter,
        depthBuffer: depth,
        stencilBuffer: false,
        // Nothing reads the scene's depth afterwards: the MSAA resolve blits colour only
        resolveDepthBuffer: false,
        generateMipmaps: false,
        samples,
    });
}

/** A buffer and the part of it this frame uses */
interface Region {
    target: WebGLRenderTarget;
    width: number;
    height: number;
}

/** A level's uv scale into its buffer (xy) and its last texel centre (zw), for the composite */
function regionOf(region: Region, out: Vector4): void {
    const { width, height } = region.target;
    out.set(region.width / width, region.height / height, (region.width - 0.5) / width, (region.height - 0.5) / height);
}

/** The pipeline's GPU objects for one canvas: build once, setSize every frame, dispose on unmount */
export class FilmPipeline {
    /** The scene, tone mapped and encoded by its own materials, in half floats */
    private readonly scene: Region;
    private readonly mips: Region[] = [];
    private readonly prefilter: ShaderMaterial;
    private readonly down: ShaderMaterial;
    private readonly up: ShaderMaterial;
    private readonly composite: ShaderMaterial;
    private readonly triangle: Mesh;
    private readonly camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
    /** The allocated size */
    private capacityWidth = 0;
    private capacityHeight = 0;
    private samples = 0;

    constructor() {
        const sceneTarget = halfFloatTarget(0, true);
        // Render into it as if it were the screen: tone mapping and sRGB output in each material
        (sceneTarget as WebGLRenderTarget & { isXRRenderTarget: boolean }).isXRRenderTarget = true;
        this.scene = { target: sceneTarget, width: 1, height: 1 };
        for (let i = 0; i < BLOOM_LEVELS; i++) this.mips.push({ target: halfFloatTarget(), width: 1, height: 1 });

        this.prefilter = pass(PREFILTER, {
            tSource: { value: null },
            // An ivec2: three uploads a Vector2 to it with uniform2i
            uSourceMax: { value: new Vector2(0, 0) },
            uThreshold: { value: THRESHOLD },
            uKnee: { value: KNEE },
        });
        this.down = pass(DOWNSAMPLE, regionUniforms());
        this.up = pass(UPSAMPLE, { ...regionUniforms(), uScatter: { value: SCATTER } }, true);
        this.composite = pass(COMPOSITE, {
            tScene: { value: null },
            tBloom: { value: null },
            tHalo: { value: null },
            uBloomRegion: { value: new Vector4() },
            uHaloRegion: { value: new Vector4() },
            uBloom: { value: FILM_DEFAULTS.bloom },
            uHalation: { value: FILM_DEFAULTS.halation },
            uGrade: { value: 1 },
            uVignette: { value: FILM_DEFAULTS.vignette },
            uGrain: { value: FILM_DEFAULTS.grain },
            uSeed: { value: 0 },
            uGrainScale: { value: 1 },
            uAspect: { value: 1 },
            uShadowGain: { value: SHADOW_GAIN.clone() },
            uHighlightGain: { value: HIGHLIGHT_GAIN.clone() },
            uLift: { value: LIFT.clone() },
            uContrast: { value: 0.1 },
        });
        // One triangle covering the viewport (uv 0…1 across it)
        const geometry = new BufferGeometry();
        geometry.setAttribute("position", new Float32BufferAttribute([-1, 3, 0, -1, -1, 0, 3, -1, 0], 3));
        geometry.setAttribute("uv", new Float32BufferAttribute([0, 2, 0, 0, 2, 0], 2));
        this.triangle = new Mesh(geometry, this.composite);
        this.triangle.frustumCulled = false;
    }

    /**
     * This frame's drawing-buffer size, the size the bloom levels are allocated for (the screen
     * at the tier's full DPR; never less than this frame's) and the MSAA samples. The scene
     * buffer reallocates when the drawing buffer changes size; the bloom levels only when the
     * capacity does (a window resize, not a glide).
     */
    setSize(width: number, height: number, capacityWidth: number, capacityHeight: number, samples: number): void {
        width = Math.max(1, Math.round(width));
        height = Math.max(1, Math.round(height));
        capacityWidth = Math.max(width, Math.round(capacityWidth));
        capacityHeight = Math.max(height, Math.round(capacityHeight));
        const target = this.scene.target;
        if (samples !== this.samples) {
            this.samples = samples;
            target.samples = samples;
            // The sample count is read when the target's framebuffers are built
            target.dispose();
        }
        target.setSize(width, height);
        this.use(this.scene, width, height);
        if (capacityWidth !== this.capacityWidth || capacityHeight !== this.capacityHeight) {
            this.capacityWidth = capacityWidth;
            this.capacityHeight = capacityHeight;
            bloomSizes(capacityWidth, capacityHeight).forEach(([w, h], i) => this.mips[i].target.setSize(w, h));
        }
        bloomSizes(width, height).forEach(([w, h], i) => this.use(this.mips[i], w, h));
    }

    private use(region: Region, width: number, height: number): void {
        region.width = width;
        region.height = height;
        region.target.viewport.set(0, 0, width, height);
    }

    private draw(gl: WebGLRenderer, material: ShaderMaterial, target: WebGLRenderTarget | null): void {
        this.triangle.material = material;
        gl.setRenderTarget(target);
        gl.render(this.triangle, this.camera);
    }

    /** Point a REGION pass at the used part of `source` */
    private sample(material: ShaderMaterial, source: Region): void {
        const uniforms = material.uniforms;
        const { width, height } = source.target;
        uniforms.tSource.value = source.target.texture;
        (uniforms.uTexel.value as Vector2).set(1 / width, 1 / height);
        (uniforms.uScale.value as Vector2).set(source.width / width, source.height / height);
        (uniforms.uMax.value as Vector2).set((source.width - 0.5) / width, (source.height - 0.5) / height);
    }

    /** One frame: the scene, the bloom chain, the composite onto the canvas */
    render(gl: WebGLRenderer, scene: Object3D, camera: Camera, frame: FilmFrame): void {
        const output = gl.getRenderTarget();
        const autoClear = gl.autoClear;

        // The scene, as the canvas would have drawn it (the target's colour space is the canvas's)
        this.scene.target.texture.colorSpace = gl.outputColorSpace;
        gl.setRenderTarget(this.scene.target);
        gl.render(scene, camera);

        // Every pass below writes every pixel it covers (or adds onto what's there): no clears
        gl.autoClear = false;
        const prefilter = this.prefilter.uniforms;
        prefilter.tSource.value = this.scene.target.texture;
        (prefilter.uSourceMax.value as Vector2).set(this.scene.width - 1, this.scene.height - 1);
        this.draw(gl, this.prefilter, this.mips[0].target);

        for (let i = 1; i < this.mips.length; i++) {
            this.sample(this.down, this.mips[i - 1]);
            this.draw(gl, this.down, this.mips[i].target);
        }
        for (let i = this.mips.length - 2; i >= 0; i--) {
            this.sample(this.up, this.mips[i + 1]);
            this.draw(gl, this.up, this.mips[i].target);
        }

        const composite = this.composite.uniforms;
        composite.tScene.value = this.scene.target.texture;
        composite.tBloom.value = this.mips[0].target.texture;
        regionOf(this.mips[0], composite.uBloomRegion.value as Vector4);
        composite.tHalo.value = this.mips[1].target.texture;
        regionOf(this.mips[1], composite.uHaloRegion.value as Vector4);
        composite.uBloom.value = frame.bloom;
        composite.uHalation.value = frame.halation;
        composite.uGrade.value = frame.grade;
        composite.uVignette.value = frame.vignette;
        composite.uGrain.value = frame.grain;
        composite.uSeed.value = frame.seed;
        composite.uGrainScale.value = Math.max(1, frame.grainScale);
        composite.uAspect.value = this.scene.width / this.scene.height;
        this.draw(gl, this.composite, output);

        gl.autoClear = autoClear;
    }

    /** ?debug=room: the live uniforms, for tuning the look from the console (window.__roomFilm) */
    debugUniforms(): Record<string, ShaderMaterial["uniforms"]> {
        return { prefilter: this.prefilter.uniforms, up: this.up.uniforms, composite: this.composite.uniforms };
    }

    dispose(): void {
        this.scene.target.dispose();
        this.mips.forEach((mip) => mip.target.dispose());
        this.prefilter.dispose();
        this.down.dispose();
        this.up.dispose();
        this.composite.dispose();
        this.triangle.geometry.dispose();
    }
}

// ── The baked room's grade (High only) ─────────────────────────────────────────

const GRADE_FRAGMENT = /* glsl */ `
uniform sampler2D tFrame;
uniform float uGrade;
varying vec2 vUv;
${GRADE_GLSL}
void main() {
    vec3 c = texture2D( tFrame, vUv ).rgb;
    c = mix( c, roomGrade( c ), uGrade );
    gl_FragColor = vec4( c, 1.0 );
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
}
`;

/**
 * The approved High look with the baked lighting (scripts/room/bake README "Look decisions"):
 * the scene in linear HDR (a plain half-float target: three neither tone maps nor encodes into
 * it), the split-tone grade (GRADE_GLSL) in scene linear, then the canvas's own Khronos Neutral
 * tone mapping and sRGB, in one full-screen triangle. Exactly the bake viewer's draw(). No bloom,
 * halation, vignette or grain (the approved stills have none): 2 draws a frame on top of the scene's.
 *
 * Unlike the film look, every material goes through the tone mapping once here, including the
 * ones that skip it on the canvas (emitters, the crate's cardboard, screens): Neutral is near
 * identity below about 0.76, so only their brightest values roll off.
 */
export class GradePipeline {
    private readonly target: WebGLRenderTarget;
    private readonly material: ShaderMaterial;
    private readonly triangle: Mesh;
    private readonly camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
    private samples = 0;

    constructor() {
        this.target = new WebGLRenderTarget(1, 1, {
            type: HalfFloatType,
            colorSpace: LinearSRGBColorSpace,
            minFilter: LinearFilter,
            magFilter: LinearFilter,
            depthBuffer: true,
            stencilBuffer: false,
            resolveDepthBuffer: false,
            generateMipmaps: false,
            samples: 0,
        });
        this.material = new ShaderMaterial({
            vertexShader: VERTEX,
            fragmentShader: GRADE_FRAGMENT,
            uniforms: { tFrame: { value: null }, uGrade: { value: 1 } },
            depthTest: false,
            depthWrite: false,
            toneMapped: true,
        });
        this.material.blending = NoBlending;
        const geometry = new BufferGeometry();
        geometry.setAttribute("position", new Float32BufferAttribute([-1, 3, 0, -1, -1, 0, 3, -1, 0], 3));
        geometry.setAttribute("uv", new Float32BufferAttribute([0, 2, 0, 0, 2, 0], 2));
        this.triangle = new Mesh(geometry, this.material);
        this.triangle.frustumCulled = false;
    }

    /** This frame's drawing-buffer size and MSAA samples (the target follows the drawing buffer) */
    setSize(width: number, height: number, samples: number): void {
        width = Math.max(1, Math.round(width));
        height = Math.max(1, Math.round(height));
        if (samples !== this.samples) {
            this.samples = samples;
            this.target.samples = samples;
            this.target.dispose();
        }
        this.target.setSize(width, height);
    }

    /** One frame: the scene in linear HDR, then graded, tone mapped and encoded onto the canvas */
    render(gl: WebGLRenderer, scene: Object3D, camera: Camera, grade: number): void {
        const output = gl.getRenderTarget();
        gl.setRenderTarget(this.target);
        gl.render(scene, camera);
        this.material.uniforms.tFrame.value = this.target.texture;
        this.material.uniforms.uGrade.value = grade;
        gl.setRenderTarget(output);
        gl.render(this.triangle, this.camera);
    }

    dispose(): void {
        this.target.dispose();
        this.material.dispose();
        this.triangle.geometry.dispose();
    }
}
