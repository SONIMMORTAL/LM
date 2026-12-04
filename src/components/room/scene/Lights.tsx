"use client";
"use no memo";

import { useEffect, useMemo, useRef } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import {
    AdditiveBlending,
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
    Vector4,
    DoubleSide,
    type BufferGeometry,
    type WebGLRenderTarget,
} from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { ANCHORS, type Vec3 } from "@/lib/room/stations";
import { TIER_BUDGETS } from "@/lib/room/tier";
import { selectAmbientOn, useRoomStore } from "../store";

/**
 * The room's practical lights: fluorescent tube fixtures, the bare bulb over the table and the
 * LOAF neon. Their glowing parts and the soft light pools they throw are drawn here; the shell
 * bakes their steady light into its vertex colours (see Shell). Every emitter belongs to a
 * channel whose gain follows a flicker curve: at most 3 dips a second and never below a third
 * of full brightness (WCAG 2.3.1), steady under reduced motion and while the room sleeps.
 *
 * Real-time lights exist for the props other modules draw with lit materials: a hemisphere fill
 * on every tier, and on Mid+ up to TIER_BUDGETS.pointLights point lights following the same
 * curves, plus RoomEnvironment through PMREM (once) for the chrome and plastic.
 */

/** 0 steady tubes, 1 the failing tube, 2 the pendant bulb, 3 the neon */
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
/** The neon's plane: centre and size on the back wall */
export const NEON = { centre: ANCHORS.neonLoaf, width: 1.5, height: 0.66 } as const;

/** Linear-light colours, also used by the shell's bake */
export const TUBE_COLOR = new Color(0.82, 0.94, 1.0);
export const BULB_COLOR = new Color(1.0, 0.66, 0.36);
export const NEON_COLOR = new Color(1.0, 0.12, 0.16);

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

function neon(t: number): number {
    const hum = 0.96 + 0.035 * Math.sin(t * 2 * Math.PI * 2.1) * Math.sin(t * 2 * Math.PI * 0.37);
    const index = Math.floor(t / 9);
    const at = index * 9 + 1 + hash(index + 21) * 6;
    const blink = hash(index + 5) < 0.45 ? Math.min(dip(t, at, 0.12, 0.5), dip(t, at + 0.38, 0.12, 0.55)) : 1;
    return hum * blink;
}

// ── Materials ──────────────────────────────────────────────────────────────────

/**
 * MeshBasic whose colour is scaled per vertex by the gain of the vertex's `channel`
 * attribute, so every emitter (or every light pool) is a single draw call
 */
function channelMaterial(gains: Vector4, options: ConstructorParameters<typeof MeshBasicMaterial>[0]): MeshBasicMaterial {
    const material = new MeshBasicMaterial(options);
    material.onBeforeCompile = (shader) => {
        shader.uniforms.uChannelGains = { value: gains };
        shader.vertexShader = shader.vertexShader
            .replace(
                "#include <common>",
                "#include <common>\nattribute float channel;\nuniform vec4 uChannelGains;\nvarying float vChannelGain;"
            )
            .replace(
                "#include <begin_vertex>",
                "#include <begin_vertex>\nvChannelGain = channel < 0.5 ? uChannelGains.x : channel < 1.5 ? uChannelGains.y : channel < 2.5 ? uChannelGains.z : uChannelGains.w;"
            );
        shader.fragmentShader = shader.fragmentShader
            .replace("#include <common>", "#include <common>\nvarying float vChannelGain;")
            .replace(
                "vec4 diffuseColor = vec4( diffuse, opacity );",
                "vec4 diffuseColor = vec4( diffuse * vChannelGain, opacity );"
            );
    };
    material.customProgramCacheKey = () => "room-channel";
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

/** "LOAF" in red tube with a smaller cool-white "RECORDS" under it, on transparent black */
function neonTexture(): CanvasTexture {
    const width = 1024;
    const height = Math.round((width * NEON.height) / NEON.width);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (context) {
        context.lineJoin = "round";
        context.lineCap = "round";
        context.textAlign = "center";
        context.textBaseline = "middle";
        const tube = (text: string, font: string, y: number, glow: string, core: string, width: number) => {
            context.font = font;
            // Glow passes, widest first, then the hot core
            for (const [blur, line, alpha] of [
                [48, width * 3, 0.45],
                [20, width * 1.7, 0.75],
                [6, width, 1],
            ] as const) {
                context.shadowColor = glow;
                context.shadowBlur = blur;
                context.globalAlpha = alpha;
                context.strokeStyle = glow;
                context.lineWidth = line;
                context.strokeText(text, canvas.width / 2, y);
            }
            context.shadowBlur = 0;
            context.globalAlpha = 1;
            context.strokeStyle = core;
            context.lineWidth = Math.max(2, width * 0.38);
            context.strokeText(text, canvas.width / 2, y);
        };
        tube("LOAF", `italic 900 ${Math.round(height * 0.6)}px "Arial Black", "Helvetica Neue", Arial, sans-serif`, height * 0.4, "#ff1428", "#ff8a94", 15);
        tube("RECORDS", `700 ${Math.round(height * 0.16)}px "Helvetica Neue", Arial, sans-serif`, height * 0.84, "#5fd2ff", "#d8f6ff", 6);
    }
    const texture = new CanvasTexture(canvas);
    texture.colorSpace = SRGBColorSpace;
    texture.anisotropy = 4;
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

/** The glowing parts: tubes and the bulb (neon is its own textured plane) */
function buildEmitters(): BufferGeometry {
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
    return mergeGeometries(parts.map((part) => part.toNonIndexed()));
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

/** Light pools on the floor and ceiling, halos round the tubes and bulb, the neon's wall wash */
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
    const [nx, ny, nz] = NEON.centre;
    parts.push(glowQuad([nx, ny - 0.02, -3.478], 2.6, 1.5, "z", 3, NEON_COLOR.clone().multiplyScalar(0.5)));
    parts.push(glowQuad([nx, 0.012, nz + 0.9], 3.2, 1.6, "up", 3, NEON_COLOR.clone().multiplyScalar(0.05)));
    return mergeGeometries(parts);
}

/** Point lights for lit props, in priority order: the crate, the stereo, the pendant, the neon */
const POINT_LIGHTS: ReadonlyArray<{ position: Vec3; color: Color; intensity: number; distance: number; channel: LightChannel }> = [
    { position: [3.0, 2.75, 0.6], color: TUBE_COLOR, intensity: 7, distance: 6, channel: 0 },
    { position: [0, 2.75, -2.45], color: TUBE_COLOR, intensity: 7, distance: 6, channel: 0 },
    { position: [PENDANT_BULB[0], PENDANT_BULB[1] - 0.06, PENDANT_BULB[2]], color: BULB_COLOR, intensity: 3.5, distance: 4.5, channel: 2 },
    { position: [NEON.centre[0], NEON.centre[1], NEON.centre[2] + 0.35], color: NEON_COLOR, intensity: 1.6, distance: 3.5, channel: 3 },
];

export function Lights() {
    const tier = useRoomStore((state) => state.tier);
    const budget = TIER_BUDGETS[tier];
    const gl = useThree((state) => state.gl);
    const get = useThree((state) => state.get);
    const invalidate = useThree((state) => state.invalidate);

    const gains = useMemo(() => new Vector4(1, 1, 1, 1), []);
    const assets = useMemo(() => {
        const glow = glowTexture();
        const neonMap = neonTexture();
        return {
            emitters: buildEmitters(),
            emitterMaterial: channelMaterial(gains, { vertexColors: true, toneMapped: false }),
            glows: buildGlows(),
            glowMaterial: channelMaterial(gains, {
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
            neon: new PlaneGeometry(NEON.width, NEON.height),
            neonMaterial: new MeshBasicMaterial({
                map: neonMap,
                transparent: true,
                depthWrite: false,
                blending: AdditiveBlending,
                toneMapped: false,
            }),
            textures: [glow, neonMap],
        };
    }, [gains]);

    useEffect(
        () => () => {
            assets.emitters.dispose();
            assets.glows.dispose();
            assets.neon.dispose();
            assets.emitterMaterial.dispose();
            assets.glowMaterial.dispose();
            assets.neonMaterial.dispose();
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
        gains.set(1, steady ? 1 : failingTube(t), steady ? 1 : pendant(t), steady ? 0.97 : neon(t));
        const channelGain = [gains.x, gains.y, gains.z, gains.w];
        for (let i = 0; i < pointCount; i++) {
            const light = lightRefs.current[i];
            if (light) light.intensity = POINT_LIGHTS[i].intensity * channelGain[POINT_LIGHTS[i].channel];
        }
        // Above 1 on purpose: the sign isn't tone mapped and should bloom past the wall's white
        assets.neonMaterial.color.setScalar(gains.w * 1.6);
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
            <mesh geometry={assets.glows} material={assets.glowMaterial} raycast={noRaycast} renderOrder={2} />
            <mesh
                geometry={assets.neon}
                material={assets.neonMaterial}
                position={[NEON.centre[0], NEON.centre[1], -3.44]}
                raycast={noRaycast}
                renderOrder={3}
            />
        </>
    );
}

/** Decoration never takes pointer hits */
export function noRaycast(): void {}
