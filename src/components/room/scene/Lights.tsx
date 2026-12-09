"use client";
"use no memo";

import { useEffect, useMemo, useRef } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import {
    AdditiveBlending,
    BoxGeometry,
    BufferAttribute,
    CanvasTexture,
    Color,
    CylinderGeometry,
    Float32BufferAttribute,
    Matrix4,
    MeshBasicMaterial,
    PlaneGeometry,
    PMREMGenerator,
    PointLight,
    SphereGeometry,
    SRGBColorSpace,
    Vector3,
    DoubleSide,
    type BufferGeometry,
    type WebGLRenderTarget,
} from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { ANCHORS, WALL_SCREEN, type Vec3 } from "@/lib/room/stations";
import { TIER_BUDGETS } from "@/lib/room/tier";
import { bakeUniforms } from "../bake/baked-room";
import { selectAmbientOn, selectBaked, useRoomStore } from "../store";
import { ACCESSORY_LED_COLOR, ACCESSORY_LED_GAIN, accessoryLedBoxes } from "./accessory-leds";

/**
 * The room's practical lights: fluorescent tube fixtures, the bare bulb over the table and the
 * wall screen over the stereo (StereoScreen). Their glowing parts and the soft light pools they
 * throw are drawn here; the shell bakes their steady light into its vertex colours (see Shell).
 * The tubes and the bulb each belong to a channel whose gain follows a flicker curve: at most 3
 * dips a second and never below a third of full brightness (WCAG 2.3.1), steady under reduced
 * motion and while the room sleeps. The screen doesn't flicker: its channel takes the colour of
 * the picture (screenGlow, which StereoScreen eases toward the frame on screen).
 *
 * Real-time lights exist for the props other modules draw with lit materials: a hemisphere fill
 * on every tier, and on Mid+ up to TIER_BUDGETS.pointLights point lights following the same
 * curves (High's fourth is the screen's), plus RoomEnvironment through PMREM (once) for the
 * chrome and plastic.
 *
 * With the baked lighting (store bake.mode "baked") the room's light is in the lightmaps: the fake
 * glows (floor and ceiling pools, tube and bulb halos, the table's pool, the screen's halo and
 * floor pool) are not built, and the receivers ignore the real-time lights (they light only the
 * live pieces). The flicker reaches the lightmaps through the receivers' shared uniforms, written
 * in the same frame callback that drives the emitters (nothing new animates by itself). The
 * emitter mesh gains the new-release header's LED, the wall screen's bias strip and the
 * accessory wall's LED strips (the pegboard is the glb's).
 */

/** 0 steady tubes, 1 the failing tube, 2 the pendant bulb, 3 the wall screen */
export type LightChannel = 0 | 1 | 2 | 3;

export interface TubeFixture {
    /** Centre of the fixture's tubes */
    centre: Vec3;
    /** The tubes run along this axis */
    axis: "x" | "z";
    channel: 0 | 1;
}

export const TUBE_LENGTH = 1.22;
/** The two tubes in a fixture sit this far either side of its centre line */
export const TUBE_SPACING = 0.035;

export const TUBE_FIXTURES: ReadonlyArray<TubeFixture> = [
    { centre: [3.0, 2.9, 0.6], axis: "z", channel: 0 }, // over the crate
    { centre: [0, 2.9, -2.45], axis: "x", channel: 0 }, // over the stereo
    { centre: [-3.0, 2.9, -1.3], axis: "z", channel: 1 }, // over the rack: the one that's going
    { centre: [-3.15, 2.9, 1.25], axis: "x", channel: 0 }, // over the counter
    { centre: [1.3, 2.9, 2.4], axis: "x", channel: 0 }, // inside the shutter
];

export const PENDANT_BULB: Vec3 = ANCHORS.pendant;

/** Linear-light colours, also used by the shell's bake */
export const TUBE_COLOR = new Color(0.82, 0.94, 1.0);
export const BULB_COLOR = new Color(1.0, 0.66, 0.36);
/**
 * The wall screen's light at rest: the hue of its still (public/room/stereo-screen-still.webp,
 * averaged in linear light: 0.094, 0.070, 0.048, scaled so its strongest channel is 1). The
 * shell bakes it, Low keeps it, and Mid and High start from it until the clip's frames come in
 */
export const SCREEN_STILL_TINT = new Color(1.0, 0.74, 0.505);
/**
 * The still's mean luminance (linear) as StereoScreen's frame sampler reads it (shrunk to 16 × 9
 * in sRGB, then averaged in linear light; the full-size linear average is 0.0732): the clip's
 * reference brightness, until the screen has read the still itself in this browser
 */
export const SCREEN_STILL_LUMA = 0.053;
/** Where the screen's light comes from: a little in front of the middle of the picture */
export const SCREEN_LIGHT_AT: Vec3 = [WALL_SCREEN.centre[0], WALL_SCREEN.centre[1], WALL_SCREEN.glassZ + 0.45];

/**
 * The screen's light right now, written by StereoScreen (eased toward each sampled frame) and
 * read every frame here: `color` is its hue with the strongest channel at 1 (linear), `level`
 * how bright the picture is next to the still, both read the same way (the clip's frames run
 * 0.51…1.14 of it, 0.93 on average, measured in Chrome; screenLightFrom clamps to 0.45…1.6)
 */
export const screenGlow = { color: SCREEN_STILL_TINT.clone(), level: 1 };

// ── Flicker curves ─────────────────────────────────────────────────────────────

/** Deterministic 0…1 hash of an integer, so a window's events don't change between frames */
function hash(n: number): number {
    const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
    return x - Math.floor(x);
}

/** A soft dip: 1 outside the window, `depth` at its middle; `width` seconds long */
function dip(t: number, at: number, width: number, depth: number): number {
    const x = (t - at) / width;
    if (x < 0 || x > 1) return 1;
    return 1 - (1 - depth) * Math.sin(x * Math.PI);
}

/** The failing tube: now and then three stutters 0.4 s apart (2.5 Hz), then a short warm-up */
function failingTube(t: number): number {
    const window = 7;
    const index = Math.floor(t / window);
    if (hash(index) < 0.25) return 1;
    const start = index * window + 0.5 + hash(index + 99) * 4.5;
    let gain = 1;
    for (let i = 0; i < 3; i++) gain = Math.min(gain, dip(t, start + i * 0.4, 0.14, 0.38));
    const after = t - (start + 1.0);
    if (after > 0 && after < 0.5) gain = Math.min(gain, 0.72 + 0.28 * (after / 0.5));
    return gain;
}

function pendant(t: number): number {
    const wobble = 1 + 0.03 * Math.sin(t * 2 * Math.PI * 0.6) + 0.018 * Math.sin(t * 2 * Math.PI * 1.7 + 1.3);
    const index = Math.floor(t / 11);
    const at = index * 11 + 2 + hash(index + 7) * 7;
    return wobble * (hash(index + 3) < 0.5 ? dip(t, at, 0.16, 0.7) : 1);
}

// ── Materials ──────────────────────────────────────────────────────────────────

/**
 * MeshBasic whose colour is scaled per vertex by the gain of the vertex's `channel` attribute
 * (channels 0–2, the flicker curves) or tinted by the screen's light (channel 3), so every
 * emitter (or every light pool) is a single draw call
 */
function channelMaterial(gains: Vector3, screenTint: Color, options: ConstructorParameters<typeof MeshBasicMaterial>[0]): MeshBasicMaterial {
    const material = new MeshBasicMaterial(options);
    material.onBeforeCompile = (shader) => {
        shader.uniforms.uChannelGains = { value: gains };
        shader.uniforms.uScreenTint = { value: screenTint };
        shader.vertexShader = shader.vertexShader
            .replace(
                "#include <common>",
                "#include <common>\nattribute float channel;\nuniform vec3 uChannelGains;\nuniform vec3 uScreenTint;\nvarying vec3 vChannelTint;"
            )
            .replace(
                "#include <begin_vertex>",
                "#include <begin_vertex>\nvChannelTint = channel < 2.5 ? vec3(channel < 0.5 ? uChannelGains.x : channel < 1.5 ? uChannelGains.y : uChannelGains.z) : uScreenTint;"
            );
        shader.fragmentShader = shader.fragmentShader
            .replace("#include <common>", "#include <common>\nvarying vec3 vChannelTint;")
            .replace(
                "vec4 diffuseColor = vec4( diffuse, opacity );",
                "vec4 diffuseColor = vec4( diffuse * vChannelTint, opacity );"
            );
    };
    material.customProgramCacheKey = () => "room-channel-tint";
    return material;
}

/** Soft round falloff for the light pools and halos */
function glowTexture(): CanvasTexture {
    const size = 128;
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size;
    const context = canvas.getContext("2d");
    if (context) {
        const gradient = context.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
        gradient.addColorStop(0, "rgba(255,255,255,1)");
        gradient.addColorStop(0.25, "rgba(255,255,255,0.55)");
        gradient.addColorStop(0.6, "rgba(255,255,255,0.14)");
        gradient.addColorStop(1, "rgba(255,255,255,0)");
        context.fillStyle = gradient;
        context.fillRect(0, 0, size, size);
    }
    const texture = new CanvasTexture(canvas);
    texture.colorSpace = SRGBColorSpace;
    return texture;
}

// ── Geometry ───────────────────────────────────────────────────────────────────

function withChannel(geometry: BufferGeometry, channel: LightChannel, color: Color): BufferGeometry {
    const count = geometry.getAttribute("position").count;
    geometry.setAttribute("channel", new BufferAttribute(new Float32Array(count).fill(channel), 1));
    const colors = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) colors.set([color.r, color.g, color.b], i * 3);
    geometry.setAttribute("color", new Float32BufferAttribute(colors, 3));
    return geometry;
}

function tubeAxisMatrix(fixture: TubeFixture, across: number): Matrix4 {
    const [x, y, z] = fixture.centre;
    // Cylinders are built along y; lay them along x or z
    return fixture.axis === "x"
        ? new Matrix4().makeRotationZ(Math.PI / 2).setPosition(x, y, z + across)
        : new Matrix4().makeRotationX(Math.PI / 2).setPosition(x + across, y, z);
}

/** The new-release display's header LED (approved in the bake's look: 0.42 x 0.016 x 0.012 m, facing (0.64, 0, 0.77)) */
const HEADER_LED = { size: [0.42, 0.012, 0.016] as Vec3, centre: [-2.597, 1.678, 1.675] as Vec3, facing: [0.64, 0.77] as const };
/** The pegboard strips' warm LED */
const LED_COLOR = new Color(...ACCESSORY_LED_COLOR).multiplyScalar(ACCESSORY_LED_GAIN);
/** The wall screen's bias strip: on the panel's back, 2.2 cm off the brick, facing the wall */
const BIAS_Z = -3.478;

/** The baked room's extra emitters: the header LED, the bias strip and the accessory wall's strips */
function bakedEmitters(): BufferGeometry[] {
    const parts: BufferGeometry[] = [];
    const header = new BoxGeometry(...HEADER_LED.size);
    // Its local +z turned to face (0.64, 0, 0.77)
    header.rotateY(Math.atan2(HEADER_LED.facing[0], HEADER_LED.facing[1]));
    header.translate(...HEADER_LED.centre);
    parts.push(withChannel(header, 0, LED_COLOR));

    const [sx, sy] = WALL_SCREEN.centre;
    const hw = WALL_SCREEN.picture.width / 2 + 0.02 - 0.05;
    const hh = WALL_SCREEN.picture.height / 2 + 0.03 - 0.05;
    const white = new Color(1, 1, 1);
    const strip = (w: number, h: number, x: number, y: number) => {
        const quad = new PlaneGeometry(w, h);
        // Facing −z, toward the wall
        quad.rotateY(Math.PI);
        quad.translate(x, y, BIAS_Z);
        parts.push(withChannel(quad, 3, white));
    };
    strip(2 * hw, 0.012, sx, sy + hh);
    strip(2 * hw, 0.012, sx, sy - hh);
    strip(0.012, 2 * hh, sx - hw, sy);
    strip(0.012, 2 * hh, sx + hw, sy);

    for (const { size, centre } of accessoryLedBoxes()) {
        const box = new BoxGeometry(...size);
        box.translate(...centre);
        parts.push(withChannel(box, 0, LED_COLOR));
    }
    return parts;
}

/** The glowing parts: tubes and the bulb (the screen is StereoScreen's own), and with the bake its extra emitters */
function buildEmitters(baked: boolean): BufferGeometry {
    const parts: BufferGeometry[] = [];
    const hot = new Color(1.6, 1.75, 1.8);
    for (const fixture of TUBE_FIXTURES) {
        for (const across of [-TUBE_SPACING, TUBE_SPACING]) {
            const tube = new CylinderGeometry(0.0135, 0.0135, TUBE_LENGTH, 10, 1, true);
            tube.applyMatrix4(tubeAxisMatrix(fixture, across));
            parts.push(withChannel(tube, fixture.channel, hot));
        }
    }
    const bulb = new SphereGeometry(0.048, 16, 12);
    bulb.scale(1, 1.25, 1);
    bulb.translate(PENDANT_BULB[0], PENDANT_BULB[1], PENDANT_BULB[2]);
    parts.push(withChannel(bulb, 2, new Color(2.4, 1.6, 0.9)));
    if (baked) parts.push(...bakedEmitters());
    const flat = parts.map((part) => {
        const out = part.index ? part.toNonIndexed() : part;
        // One attribute set for every part (a plane and a box carry the same ones)
        for (const name of Object.keys(out.attributes)) if (!["position", "normal", "uv", "channel", "color"].includes(name)) out.deleteAttribute(name);
        return out;
    });
    const merged = mergeGeometries(flat);
    if (!merged) throw new Error("emitter geometry failed to merge");
    return merged;
}

/** A glow quad: `normal` "up" lies flat facing +y, "down" faces −y, "z" faces +z, "x" faces +x */
function glowQuad(centre: Vec3, width: number, depth: number, facing: "up" | "down" | "z" | "x", channel: LightChannel, color: Color): BufferGeometry {
    const quad = new PlaneGeometry(width, depth);
    if (facing === "up") quad.rotateX(-Math.PI / 2);
    else if (facing === "down") quad.rotateX(Math.PI / 2);
    else if (facing === "x") quad.rotateY(Math.PI / 2);
    quad.translate(centre[0], centre[1], centre[2]);
    return withChannel(quad.toNonIndexed(), channel, color);
}

/** Light pools on the floor and ceiling, halos round the tubes and bulb, the screen's glow on the wall and floor */
function buildGlows(): BufferGeometry {
    const parts: BufferGeometry[] = [];
    const tube = TUBE_COLOR.clone().multiplyScalar(0.075);
    for (const fixture of TUBE_FIXTURES) {
        const [x, , z] = fixture.centre;
        const along = fixture.axis === "x";
        const [w, d] = along ? [2.8, 1.7] : [1.7, 2.8];
        parts.push(glowQuad([x, 0.012, z], w, d, "up", fixture.channel, tube));
        parts.push(glowQuad([x, 3.185, z], along ? 2.2 : 0.9, along ? 0.9 : 2.2, "down", fixture.channel, tube.clone().multiplyScalar(4)));
        // A thin halo hugging the tubes, seen from below as bloom
        parts.push(glowQuad([x, 2.885, z], along ? 1.7 : 0.42, along ? 0.42 : 1.7, "down", fixture.channel, TUBE_COLOR.clone().multiplyScalar(0.8)));
    }
    const [bx, by, bz] = PENDANT_BULB;
    const warm = BULB_COLOR.clone();
    parts.push(glowQuad([bx, 0.012, bz], 2.6, 2.6, "up", 2, warm.clone().multiplyScalar(0.1)));
    parts.push(glowQuad([bx, ANCHORS.table[1] + 0.004, bz], 1.3, 0.75, "up", 2, warm.clone().multiplyScalar(0.2)));
    parts.push(glowQuad([bx, by, bz], 0.55, 0.55, "z", 2, warm.clone().multiplyScalar(0.9)));
    parts.push(glowQuad([bx, by, bz], 0.55, 0.55, "x", 2, warm.clone().multiplyScalar(0.9)));
    // The screen's channel is white here: the shader tints it with the picture's light. A soft
    // halo on the wall round the set (it hangs a few centimetres off it, behind the glow's
    // middle) and a faint pool on the floor in front of the stereo
    const [sx, sy] = WALL_SCREEN.centre;
    const white = new Color(1, 1, 1);
    parts.push(glowQuad([sx, sy - 0.03, -3.478], 2.3, 1.45, "z", 3, white.clone().multiplyScalar(0.16)));
    parts.push(glowQuad([sx, 0.012, -2.4], 3.0, 1.8, "up", 3, white.clone().multiplyScalar(0.045)));
    return mergeGeometries(parts);
}

/**
 * Point lights for lit props, in priority order: the crate, the stereo, the pendant, the wall
 * screen (its colour and strength follow screenGlow)
 */
const POINT_LIGHTS: ReadonlyArray<{ position: Vec3; color: Color; intensity: number; distance: number; channel: LightChannel }> = [
    { position: [3.0, 2.75, 0.6], color: TUBE_COLOR, intensity: 7, distance: 6, channel: 0 },
    { position: [0, 2.75, -2.45], color: TUBE_COLOR, intensity: 7, distance: 6, channel: 0 },
    { position: [PENDANT_BULB[0], PENDANT_BULB[1] - 0.06, PENDANT_BULB[2]], color: BULB_COLOR, intensity: 3.5, distance: 4.5, channel: 2 },
    { position: SCREEN_LIGHT_AT, color: SCREEN_STILL_TINT, intensity: 1.2, distance: 4, channel: 3 },
];

export function Lights() {
    const tier = useRoomStore((state) => state.tier);
    const budget = TIER_BUDGETS[tier];
    const baked = useRoomStore(selectBaked);
    const gl = useThree((state) => state.gl);
    const get = useThree((state) => state.get);
    const invalidate = useThree((state) => state.invalidate);

    const gains = useMemo(() => new Vector3(1, 1, 1), []);
    const screenTint = useMemo(() => screenGlow.color.clone().multiplyScalar(screenGlow.level), []);
    const assets = useMemo(() => {
        const emitters = buildEmitters(baked);
        const emitterMaterial = channelMaterial(gains, screenTint, { vertexColors: true, toneMapped: false });
        // The baked room's light is in its lightmaps: no fake pools or halos
        if (baked) return { emitters, emitterMaterial, glows: null, glowMaterial: null, textures: [] };
        const glow = glowTexture();
        return {
            emitters,
            emitterMaterial,
            glows: buildGlows(),
            glowMaterial: channelMaterial(gains, screenTint, {
                vertexColors: true,
                map: glow,
                transparent: true,
                depthWrite: false,
                blending: AdditiveBlending,
                side: DoubleSide,
                toneMapped: false,
                polygonOffset: true,
                polygonOffsetFactor: -2,
                polygonOffsetUnits: -2,
            }),
            textures: [glow],
        };
    }, [gains, screenTint, baked]);

    useEffect(
        () => () => {
            assets.emitters.dispose();
            assets.glows?.dispose();
            assets.emitterMaterial.dispose();
            assets.glowMaterial?.dispose();
            assets.textures.forEach((texture) => texture.dispose());
        },
        [assets]
    );

    // RoomEnvironment through PMREM for chrome and clearcoat on Mid+: once per mount, and again
    // when a lost context is restored in place (a render target has no image to re-upload)
    useEffect(() => {
        if (!budget.envMap) return;
        const { scene } = get();
        const previous = scene.environment;
        let target: WebGLRenderTarget | null = null;
        const build = () => {
            const pmrem = new PMREMGenerator(gl);
            const room = new RoomEnvironment();
            const next = pmrem.fromScene(room, 0.04);
            room.dispose();
            pmrem.dispose();
            if (scene.environment === previous || scene.environment === target?.texture) scene.environment = next.texture;
            target?.dispose();
            target = next;
            scene.environmentIntensity = 0.32;
            invalidate();
        };
        build();
        // three's own restore handler was added with the renderer, so it has run by now
        const canvas = gl.domElement;
        canvas.addEventListener("webglcontextrestored", build);
        return () => {
            canvas.removeEventListener("webglcontextrestored", build);
            if (target && scene.environment === target.texture) scene.environment = previous;
            target?.dispose();
        };
    }, [budget.envMap, gl, get, invalidate]);

    const pointCount = Math.min(budget.pointLights, POINT_LIGHTS.length);
    const lightRefs = useRef<Array<PointLight | null>>([]);

    useFrame(({ clock }) => {
        const state = useRoomStore.getState();
        // Steady whenever the ambient clock is off (asleep, reduced motion, a station with nothing
        // flickering in view), so a frame drawn for some other reason never catches a dip
        const steady = !selectAmbientOn(state);
        const t = clock.elapsedTime;
        gains.set(1, steady ? 1 : failingTube(t), steady ? 1 : pendant(t));
        // The screen's light: no flicker, the picture's colour and brightness (StereoScreen)
        screenTint.copy(screenGlow.color).multiplyScalar(screenGlow.level);
        if (state.bake.mode === "baked") {
            // The lightmaps' flicker layers (LM_DYN on Mid and High; Low has none, so these go unread)
            const u = bakeUniforms();
            u.uG1.value = gains.y;
            u.uG2.value = gains.z;
            const c = screenGlow.color;
            const luma = Math.max(1e-4, 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b);
            u.uC3.value.set(c.r, c.g, c.b).multiplyScalar(screenGlow.level / luma);
        }
        const channelGain = [gains.x, gains.y, gains.z, screenGlow.level];
        for (let i = 0; i < pointCount; i++) {
            const light = lightRefs.current[i];
            if (!light) continue;
            light.intensity = POINT_LIGHTS[i].intensity * channelGain[POINT_LIGHTS[i].channel];
            if (POINT_LIGHTS[i].channel === 3) light.color.copy(screenGlow.color);
        }
    });

    return (
        <>
            {/* Fill for lit props: cool from the tubes above, warm bounce off the floor.
                Low has no point lights, so its fill carries more. */}
            <hemisphereLight args={["#d6e2ef", "#4a3a2c", pointCount ? 1.15 : 2.4]} />
            {POINT_LIGHTS.slice(0, pointCount).map((light, i) => (
                <pointLight
                    key={i}
                    ref={(node) => {
                        lightRefs.current[i] = node;
                    }}
                    position={[light.position[0], light.position[1], light.position[2]]}
                    color={light.color}
                    intensity={light.intensity}
                    distance={light.distance}
                    decay={2}
                />
            ))}
            <mesh geometry={assets.emitters} material={assets.emitterMaterial} raycast={noRaycast} />
            {assets.glows && assets.glowMaterial && <mesh geometry={assets.glows} material={assets.glowMaterial} raycast={noRaycast} renderOrder={2} />}
        </>
    );
}

/** Decoration never takes pointer hits */
export function noRaycast(): void {}
