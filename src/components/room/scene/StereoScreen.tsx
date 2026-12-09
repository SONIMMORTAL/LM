"use client";
"use no memo";

import { useEffect, useMemo, useRef, useState } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import {
    Box3,
    Frustum,
    LinearMipmapLinearFilter,
    Matrix4,
    PlaneGeometry,
    ShaderMaterial,
    SRGBColorSpace,
    Texture,
    Vector2,
    Vector3,
    VideoTexture,
} from "three";
import { WALL_SCREEN, wallScreenBounds } from "@/lib/room/stations";
import { useFilmLookActive } from "../materials/postfxSettings";
import { readDeviceHints } from "../probe";
import { selectBaked, useRoomStore } from "../store";
import { SCREEN_STILL_LUMA, SCREEN_STILL_TINT, noRaycast, screenGlow } from "./Lights";
import {
    STEREO_SCREEN_STILL,
    screenLightFrom,
    stereoScreenMayLoad,
    stereoScreenPicture,
    stereoScreenShouldPlay,
    type ScreenLight,
} from "./stereoScreenPolicy";

/**
 * The flat screen on the back wall over the stereo, where the LOAF neon hung, looping the LOAF
 * train piece (the owner's clip). Its body (panel, bezel, mount, cable) is baked into the shell
 * (Shell addWallScreen); this is the glass: one draw call, unlit, with a faint reflection.
 *
 * What it shows (stereoScreenPolicy): the still, then on Mid and High the clip once its first
 * frame is in (a short crossfade). The clip's <video> is made only after the room is on screen
 * and only when it would play, so the first load never fetches it; Low, reduced motion and
 * Save-Data never fetch it at all.
 *
 * Battery: it plays only while some of the set is in the camera's view and the room is awake,
 * drawing and visible; otherwise it's paused. It asks for a frame only when the video presents
 * a new one (requestVideoFrameCallback; a 15 fps clock where that's missing or silent), so on its
 * own the room draws at the clip's 15 fps, and at 0 once asleep.
 *
 * Light: a few times a second the frame on screen is averaged in a tiny canvas, and screenGlow
 * (Lights: the wall halo and floor pool, High's point light) eases toward its colour and
 * brightness, on the frames the clip already draws. The brightness is measured against the
 * still read through the same canvas, so a frame like the still gives the baked level. On the
 * still it stays at the still's tint.
 *
 * Refused autoplay (iOS Low Power Mode, a browser set to block it): nothing of the clip loads
 * (preload "none"), the still stays, and the visitor's next tap, click or key starts it.
 *
 * Film look (High): the brightest sparks are pushed a little past white so they bloom; the
 * yellow and cyan paint stays under the bloom's threshold.
 */

const GLASS_W = WALL_SCREEN.picture.width + 2 * WALL_SCREEN.border;
const GLASS_H = WALL_SCREEN.picture.height + 2 * WALL_SCREEN.border;

/** The set's outer box: when none of it is in the camera's view the clip pauses */
const SCREEN_BOX = (() => {
    const { left, right, bottom, top } = wallScreenBounds();
    return new Box3(new Vector3(left, bottom, WALL_SCREEN.glassZ - 0.03), new Vector3(right, top, WALL_SCREEN.glassZ + 0.005));
})();

/** The clip's frame rate: the fallback clock's */
const CLIP_FPS = 15;
/** How often the light reads the frame on screen */
const SAMPLE_MS = 250;
/** How fast the light eases toward a sample (1/s): a frame's change takes about half a second */
const GLOW_RATE = 3;
/** The still → clip crossfade */
const FADE_SECONDS = 0.35;
/** With the film look, how far past white the brightest sparks go (so they bloom a little) */
const FILM_SPARK = 0.6;
/** A requestVideoFrameCallback that hasn't fired this long into playback is treated as missing */
const CALLBACK_GRACE_MS = 800;

// ── The glass ──────────────────────────────────────────────────────────────────

interface ScreenUniforms {
    uStill: { value: Texture | null };
    uVideo: { value: Texture | null };
    uStillAspect: { value: number };
    uVideoAspect: { value: number };
    /** 0 the still, 1 the clip */
    uMix: { value: number };
    /** 0 dark glass until the still has arrived */
    uOn: { value: number };
    uSpark: { value: number };
    uGlass: { value: Vector2 };
    uPicture: { value: Vector2 };
}

const vertexShader = /* glsl */ `
varying vec2 vUv;
varying vec3 vPosW;
void main() {
    vUv = uv;
    vec4 world = modelMatrix * vec4(position, 1.0);
    vPosW = world.xyz;
    gl_Position = projectionMatrix * viewMatrix * world;
}
`;

const fragmentShader = /* glsl */ `
uniform sampler2D uStill;
uniform sampler2D uVideo;
uniform float uStillAspect;
uniform float uVideoAspect;
uniform float uMix;
uniform float uOn;
uniform float uSpark;
uniform vec2 uGlass;
uniform vec2 uPicture;
varying vec2 vUv;
varying vec3 vPosW;

const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);

/** The content filling the picture, cropped (by a hair: the clip is 568 × 320) to keep its shape */
vec2 cover(vec2 uv, float aspect) {
    float target = uPicture.x / uPicture.y;
    vec2 scale = aspect > target ? vec2(target / aspect, 1.0) : vec2(1.0, aspect / target);
    return (uv - 0.5) * scale + 0.5;
}

void main() {
    // Metres from the middle of the glass; the lit picture leaves a thin black border
    vec2 p = (vUv - 0.5) * uGlass;
    vec2 puv = p / uPicture + 0.5;
    vec2 edge = 0.5 * uPicture - abs(p);
    vec2 aa = fwidth(p) + 1e-5;
    float inside = clamp(min(edge.x / aa.x, edge.y / aa.y) + 0.5, 0.0, 1.0);

    vec3 still = texture2D(uStill, cover(puv, uStillAspect)).rgb;
    // three uploads a video's frames as they are (no sRGB texture format) and decodes them in its
    // own materials' map chunk; a ShaderMaterial has to do that itself
    vec3 clip = sRGBTransferEOTF(texture2D(uVideo, cover(puv, uVideoAspect))).rgb;
    vec3 picture = mix(still, clip, uMix);
    // The film look's bloom starts just above white: lift only the hottest sparks past it
    picture *= 1.0 + uSpark * smoothstep(0.62, 0.95, dot(picture, LUMA));
    // An LCD's black is a faint backlit grey (linear light: 0.0005 is about 2/255 on screen)
    vec3 color = (picture + vec3(0.00045, 0.0005, 0.0006)) * inside * uOn;

    // The glass: a faint reflection of the room behind the viewer (the lit ceiling above, the
    // dark floor below) and a soft diagonal sheen, both sliding as the camera moves; a bright
    // picture washes them out. Kept low: the clip is a night piece, and its blacks (5/255 in
    // the still) should stay about 10-12/255 on the wall, not read as grey haze
    vec3 V = normalize(cameraPosition - vPosW);
    vec3 R = reflect(-V, vec3(0.0, 0.0, 1.0));
    float fresnel = 0.035 + 0.965 * pow(1.0 - clamp(V.z, 0.0, 1.0), 5.0);
    vec3 room = mix(vec3(0.0007, 0.0007, 0.00065), vec3(0.0027, 0.0028, 0.003), smoothstep(-0.25, 0.35, R.y));
    vec2 s = p / uGlass.y;
    float band = exp(-pow((s.x * 0.45 + s.y - 0.16 + R.x * 0.25 - R.y * 0.35) / 0.12, 2.0));
    vec3 reflection = room * (0.1 + fresnel * 8.0) + vec3(0.0035, 0.0036, 0.0039) * band * (0.6 + fresnel * 6.0);
    reflection *= 1.0 - clamp(dot(color, LUMA) * 3.0, 0.0, 0.9);

    gl_FragColor = vec4(color + reflection, 1.0);
    #include <colorspace_fragment>
}
`;

function createScreenMaterial(): ShaderMaterial & { uniforms: ScreenUniforms } {
    const uniforms: ScreenUniforms = {
        uStill: { value: null },
        uVideo: { value: null },
        uStillAspect: { value: 16 / 9 },
        uVideoAspect: { value: 16 / 9 },
        uMix: { value: 0 },
        uOn: { value: 0 },
        uSpark: { value: 0 },
        uGlass: { value: new Vector2(GLASS_W, GLASS_H) },
        uPicture: { value: new Vector2(WALL_SCREEN.picture.width, WALL_SCREEN.picture.height) },
    };
    // Emissive: not lit by the room, and not tone mapped (the picture keeps its colours)
    const material = new ShaderMaterial({ uniforms: uniforms as unknown as ShaderMaterial["uniforms"], vertexShader, fragmentShader, toneMapped: false });
    material.name = "wall-screen";
    return material as ShaderMaterial & { uniforms: ScreenUniforms };
}

/**
 * The glass and everything it holds between frames: its uniforms (the still, the clip, the
 * crossfade) and where the light is easing to. The component drives it through these methods
 */
class ScreenGlass {
    readonly geometry = new PlaneGeometry(GLASS_W, GLASS_H);
    readonly material = createScreenMaterial();
    /** Where screenGlow is easing to: the still's tint, or the last sampled frame */
    private readonly goal = { color: SCREEN_STILL_TINT.clone(), level: 1 };

    setSpark(on: boolean): void {
        this.material.uniforms.uSpark.value = on ? FILM_SPARK : 0;
    }

    showStill(texture: Texture, aspect: number): void {
        const u = this.material.uniforms;
        u.uStill.value = texture;
        u.uStillAspect.value = aspect;
        u.uOn.value = 1;
    }

    dropStill(texture: Texture | null): void {
        if (this.material.uniforms.uStill.value === texture) this.material.uniforms.uStill.value = null;
    }

    /** The clip is going: off the glass before its element is emptied, back to the still at once */
    dropVideo(texture: Texture): void {
        const u = this.material.uniforms;
        if (u.uVideo.value === texture) u.uVideo.value = null;
        u.uMix.value = 0;
        this.goal.color.copy(SCREEN_STILL_TINT);
        this.goal.level = 1;
    }

    /** A sampled frame's light */
    aimLight(light: ScreenLight): void {
        this.goal.color.setRGB(light.r, light.g, light.b);
        this.goal.level = light.level;
    }

    /**
     * One drawn frame: the clip replaces the still once it has a frame (a short crossfade), and
     * the light eases toward the picture. True while the crossfade wants another frame
     */
    update(screen: ScreenVideo | null, delta: number, instant: boolean): boolean {
        const u = this.material.uniforms;
        const live = screen !== null && screen.hasFrame;
        if (live) {
            u.uVideo.value = screen.texture;
            if (screen.video.videoHeight) u.uVideoAspect.value = screen.video.videoWidth / screen.video.videoHeight;
            // Lit even if the still never arrived
            u.uOn.value = 1;
        }
        const target = live ? 1 : 0;
        let fading = false;
        if (u.uMix.value !== target) {
            const step = instant ? 1 : Math.min(delta, 1 / 20) / FADE_SECONDS;
            u.uMix.value = target > u.uMix.value ? Math.min(target, u.uMix.value + step) : Math.max(target, u.uMix.value - step);
            fading = u.uMix.value !== target;
        }
        // The light eases on frames that are drawn anyway (it never asks for one)
        const k = 1 - Math.exp(-Math.min(delta, 0.5) * GLOW_RATE);
        screenGlow.color.lerp(live ? this.goal.color : SCREEN_STILL_TINT, k);
        screenGlow.level += ((live ? this.goal.level : 1) - screenGlow.level) * k;
        return fading;
    }

    dispose(): void {
        this.geometry.dispose();
        this.material.dispose();
    }
}

// ── The clip ───────────────────────────────────────────────────────────────────

interface ScreenVideo {
    video: HTMLVideoElement;
    texture: VideoTexture;
    /** A frame is in: the clip can replace the still */
    hasFrame: boolean;
    dispose: () => void;
}

/**
 * A muted looping <video> (never in the page) and its texture. `onFrame` runs once per new
 * frame it plays: from requestVideoFrameCallback where the browser has it, else (or if it stays
 * silent for a video outside the page) from a clock at the clip's rate. A frame shown while
 * paused (a browser presenting the first one after loading) doesn't count: until the clip
 * actually plays, the still stays on the glass
 */
function createScreenVideo(src: string, onFrame: (video: HTMLVideoElement) => void): ScreenVideo {
    const video = document.createElement("video");
    video.muted = true;
    video.defaultMuted = true;
    video.loop = true;
    video.playsInline = true;
    video.disablePictureInPicture = true;
    // Nothing until it plays: play() starts the download, and a refused autoplay (iOS Low Power
    // Mode, a browser set to block it) fetches nothing ("metadata" still took the whole 780 KB
    // clip in Chrome: it is small enough to come in one response)
    video.preload = "none";
    video.setAttribute("muted", "");
    video.setAttribute("playsinline", "");
    video.src = src;
    const texture = new VideoTexture(video);
    texture.colorSpace = SRGBColorSpace;
    // From across the room the picture is a few hundred pixels wide: mipmaps keep it from shimmering
    texture.generateMipmaps = true;
    texture.minFilter = LinearMipmapLinearFilter;

    const screen: ScreenVideo = { video, texture, hasFrame: false, dispose: () => {} };
    const frame = () => {
        if (video.paused) return;
        screen.hasFrame = true;
        // three's VideoTexture marks itself from its own frame callback; the clock and the first
        // frame have to do it here
        texture.needsUpdate = true;
        onFrame(video);
    };

    let callback = 0;
    let lastCallbackAt = 0;
    let clock = 0;
    let watchdog = 0;
    let useClock = typeof video.requestVideoFrameCallback !== "function";
    const onVideoFrame: VideoFrameRequestCallback = () => {
        callback = video.requestVideoFrameCallback(onVideoFrame);
        lastCallbackAt = performance.now();
        frame();
    };
    if (!useClock) callback = video.requestVideoFrameCallback(onVideoFrame);

    const tick = () => {
        if (!video.paused && video.readyState >= 2) frame();
    };
    const startClock = () => {
        if (!clock) clock = window.setInterval(tick, 1000 / CLIP_FPS);
    };
    const onPlaying = () => {
        if (useClock) return startClock();
        // A frame callback that never comes (some browsers skip it for a video outside the page)
        window.clearTimeout(watchdog);
        const from = video.currentTime;
        const playingAt = performance.now();
        watchdog = window.setTimeout(() => {
            if (video.paused || lastCallbackAt >= playingAt || video.currentTime === from) return;
            useClock = true;
            startClock();
        }, CALLBACK_GRACE_MS);
    };
    const onPause = () => {
        window.clearTimeout(watchdog);
        window.clearInterval(clock);
        clock = 0;
    };
    video.addEventListener("playing", onPlaying);
    video.addEventListener("pause", onPause);

    screen.dispose = () => {
        video.removeEventListener("playing", onPlaying);
        video.removeEventListener("pause", onPause);
        onPause();
        if (callback && typeof video.cancelVideoFrameCallback === "function") video.cancelVideoFrameCallback(callback);
        video.pause();
        texture.dispose();
        video.removeAttribute("src");
        video.load();
    };
    return screen;
}

// ── The light the picture throws ───────────────────────────────────────────────

const SRGB_TO_LINEAR = Float32Array.from({ length: 256 }, (_, i) => {
    const v = i / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
});

/**
 * A 16 × 9 canvas the frame is drawn into, averaged in linear light. The canvas shrinks the
 * picture in sRGB, which reads darker than a true linear average (the still: 0.053 here against
 * 0.073 at full size), so the reference a frame is measured against is the still put through
 * this same sampler, never a number measured another way
 */
class FrameSampler {
    private readonly canvas = document.createElement("canvas");
    private readonly context: CanvasRenderingContext2D | null;

    constructor() {
        this.canvas.width = 16;
        this.canvas.height = 9;
        this.context = this.canvas.getContext("2d", { willReadFrequently: true });
        if (this.context) {
            this.context.imageSmoothingEnabled = true;
            this.context.imageSmoothingQuality = "medium";
        }
    }

    /** The picture's mean colour (linear), or null if it couldn't be read */
    sample(source: HTMLVideoElement | HTMLImageElement): [number, number, number] | null {
        const context = this.context;
        if (!context || (source instanceof HTMLVideoElement && source.readyState < 2)) return null;
        try {
            context.drawImage(source, 0, 0, 16, 9);
            const data = context.getImageData(0, 0, 16, 9).data;
            let r = 0;
            let g = 0;
            let b = 0;
            for (let i = 0; i < data.length; i += 4) {
                r += SRGB_TO_LINEAR[data[i]];
                g += SRGB_TO_LINEAR[data[i + 1]];
                b += SRGB_TO_LINEAR[data[i + 2]];
            }
            const count = data.length / 4;
            return [r / count, g / count, b / count];
        } catch {
            return null;
        }
    }

    dispose(): void {
        this.canvas.width = this.canvas.height = 0;
    }
}

// ── ?debug=room ────────────────────────────────────────────────────────────────

/**
 * ?debug=room: window.__roomScreen, to check the screen from the console: which picture and
 * why, the clip's element (null until it first plays), and how many frames the clip has asked
 * the room for (one per new video frame)
 */
interface ScreenDebugHook {
    picture: string;
    video: HTMLVideoElement | null;
    frameRequests: number;
    /** The browser refused to start the clip without a tap or a key (it waits for one) */
    refused: boolean;
    /** The still's luma through the frame sampler: what a frame's brightness is measured against */
    reference: number;
    light: () => { r: number; g: number; b: number; level: number };
}

function screenDebugHook(): ScreenDebugHook | null {
    if (typeof window === "undefined" || !useRoomStore.getState().debug) return null;
    const target = window as unknown as { __roomScreen?: ScreenDebugHook };
    target.__roomScreen ??= {
        picture: "",
        video: null,
        frameRequests: 0,
        refused: false,
        reference: SCREEN_STILL_LUMA,
        light: () => ({ r: screenGlow.color.r, g: screenGlow.color.g, b: screenGlow.color.b, level: screenGlow.level }),
    };
    return target.__roomScreen;
}

/** Events the browser counts as the visitor's say-so to start media (HTML's activation-triggering input events) */
const GESTURES = ["pointerdown", "pointerup", "touchend", "keydown"] as const;

// ── Readiness ──────────────────────────────────────────────────────────────────

let stillReady: Promise<void> = Promise.resolve();

/** Resolves once the still is on the glass (or failed), for P0's wait (RoomScene Readiness) */
export function whenStereoScreenReady(): Promise<void> {
    return stillReady;
}

// ── Component ──────────────────────────────────────────────────────────────────

const _frustum = new Frustum();
const _viewProjection = new Matrix4();

export function StereoScreen() {
    const tier = useRoomStore((state) => state.tier);
    const isPhone = useRoomStore((state) => state.isPhone);
    const reducedMotion = useRoomStore((state) => state.reducedMotion);
    const invalidate = useThree((state) => state.invalidate);
    const film = useFilmLookActive();
    const [hints] = useState(readDeviceHints);
    const picture = stereoScreenPicture({ tier, isPhone, reducedMotion, saveData: hints.saveData, slowNetwork: hints.slowNetwork });
    const videoSrc = picture.video;
    useEffect(() => {
        const debug = screenDebugHook();
        if (debug) debug.picture = `${picture.video ?? picture.still} (${picture.reason})`;
    }, [picture.video, picture.still, picture.reason]);

    const glass = useMemo(() => new ScreenGlass(), []);
    useEffect(() => () => glass.dispose(), [glass]);

    // The sparks feed the film look's bloom; the baked room's grade has none
    const baked = useRoomStore(selectBaked);
    const spark = film && !baked;
    useEffect(() => {
        glass.setSpark(spark);
        invalidate();
    }, [glass, spark, invalidate]);

    // The still's luma as the frame sampler reads it: the clip's brightness reference (Lights'
    // SCREEN_STILL_LUMA, the same measured in Chrome, until the still has been read here)
    const reference = useRef(SCREEN_STILL_LUMA);

    // ── The still: on the glass from the first frame the shutter shows ──────
    useEffect(() => {
        let alive = true;
        let texture: Texture | null = null;
        let resolve = () => {};
        stillReady = new Promise<void>((done) => {
            resolve = done;
        });
        const image = new Image();
        image.decoding = "async";
        image.onload = () => {
            resolve();
            if (!alive) return;
            texture = new Texture(image);
            texture.colorSpace = SRGBColorSpace;
            texture.anisotropy = 4;
            texture.needsUpdate = true;
            glass.showStill(texture, image.naturalWidth / Math.max(1, image.naturalHeight));
            invalidate();
            // Read once, the way every frame of the clip is read, so a frame like the still
            // gives the still's light (level 1) in whatever way this browser shrinks pictures
            const sampler = new FrameSampler();
            const mean = sampler.sample(image);
            sampler.dispose();
            const luma = mean ? 0.2126 * mean[0] + 0.7152 * mean[1] + 0.0722 * mean[2] : 0;
            if (luma > 1e-4) reference.current = luma;
            const debug = screenDebugHook();
            if (debug) debug.reference = reference.current;
        };
        image.onerror = () => resolve();
        image.src = STEREO_SCREEN_STILL;
        return () => {
            alive = false;
            resolve();
            image.onload = image.onerror = null;
            glass.dropStill(texture);
            texture?.dispose();
        };
    }, [glass, invalidate]);

    // ── The gate: nothing of the clip loads until the room is on screen ──────
    const [shown, setShown] = useState(() => stereoScreenMayLoad(useRoomStore.getState()));
    useEffect(() => {
        if (shown) return;
        let idle = 0;
        let timer = 0;
        const open = () => {
            if (idle || timer) return;
            // After the shutter's first moments: the next idle moment (Safari has no requestIdleCallback)
            if (typeof window.requestIdleCallback === "function") idle = window.requestIdleCallback(() => setShown(true), { timeout: 1500 });
            else timer = window.setTimeout(() => setShown(true), 600);
        };
        if (stereoScreenMayLoad(useRoomStore.getState())) open();
        const unsubscribe = useRoomStore.subscribe((state) => {
            if (stereoScreenMayLoad(state)) open();
        });
        return () => {
            unsubscribe();
            if (idle) window.cancelIdleCallback(idle);
            window.clearTimeout(timer);
        };
    }, [shown]);

    // ── The clip: made the first time it should play, paused whenever it shouldn't ──
    const videoRef = useRef<ScreenVideo | null>(null);
    const onCamera = useRef(false);
    const syncRef = useRef<() => void>(() => {});
    useEffect(() => {
        if (!videoSrc || !shown) return;
        const sampler = new FrameSampler();
        const debug = screenDebugHook();
        let screen: ScreenVideo | null = null;
        let sampledAt = -Infinity;
        const onFrame = (video: HTMLVideoElement) => {
            invalidate();
            if (debug) debug.frameRequests++;
            const now = performance.now();
            if (now - sampledAt < SAMPLE_MS) return;
            sampledAt = now;
            const mean = sampler.sample(video);
            if (mean) glass.aimLight(screenLightFrom(mean[0], mean[1], mean[2], reference.current));
        };

        // A refused autoplay (iOS Low Power Mode, a browser set to block it): the still stays
        // and the clip waits for the visitor's next tap, click or key anywhere on the page,
        // where play() runs inside the gesture the browser asks for
        let live = true;
        let refused = false;
        const setRefused = (value: boolean) => {
            if (refused === value || (value && !live)) return;
            refused = value;
            if (debug) debug.refused = value;
            for (const type of GESTURES) {
                if (value) window.addEventListener(type, onGesture, { capture: true, passive: true });
                else window.removeEventListener(type, onGesture, { capture: true });
            }
        };
        const start = (video: HTMLVideoElement) => {
            video.play().then(
                () => setRefused(false),
                (error: unknown) => {
                    // An AbortError is a pause() that came first, not a refusal
                    if (error instanceof DOMException && error.name === "NotAllowedError") setRefused(true);
                }
            );
        };
        function onGesture() {
            if (!screen || !live) return;
            // Started by the gesture even if the set has just left the view: sync() pauses it again
            // if it shouldn't play now, and the browser lets this element play from then on
            screen.video.play().then(() => {
                setRefused(false);
                syncRef.current();
            }, () => {});
        }

        const sync = () => {
            const state = useRoomStore.getState();
            const play = stereoScreenShouldPlay({
                onCamera: onCamera.current,
                renderPaused: state.renderPaused,
                asleep: state.asleep,
                hidden: document.visibilityState === "hidden",
            });
            if (play) {
                if (!screen) {
                    screen = createScreenVideo(videoSrc, onFrame);
                    videoRef.current = screen;
                    if (debug) debug.video = screen.video;
                }
                if (screen.video.paused) start(screen.video);
            } else if (screen && !screen.video.paused) screen.video.pause();
        };
        syncRef.current = sync;
        sync();
        const unsubscribe = useRoomStore.subscribe((state, previous) => {
            if (state.renderPaused !== previous.renderPaused || state.asleep !== previous.asleep) sync();
        });
        document.addEventListener("visibilitychange", sync);
        return () => {
            unsubscribe();
            document.removeEventListener("visibilitychange", sync);
            live = false;
            setRefused(false);
            syncRef.current = () => {};
            if (screen) {
                // Off the glass before the element is emptied, so nothing uploads a frame it no longer has
                glass.dropVideo(screen.texture);
                screen.dispose();
                if (videoRef.current === screen) videoRef.current = null;
                if (debug?.video === screen.video) debug.video = null;
            }
            sampler.dispose();
            invalidate();
        };
    }, [videoSrc, shown, glass, invalidate]);

    // The light goes back to the still's when the screen leaves the room
    useEffect(
        () => () => {
            screenGlow.color.copy(SCREEN_STILL_TINT);
            screenGlow.level = 1;
        },
        []
    );

    // ── Per frame: in view or not, the crossfade, the light ──────────────────
    useFrame((state, delta) => {
        const camera = state.camera;
        camera.updateMatrixWorld();
        _frustum.setFromProjectionMatrix(_viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
        const visible = _frustum.intersectsBox(SCREEN_BOX);
        if (visible !== onCamera.current) {
            onCamera.current = visible;
            syncRef.current();
        }

        if (glass.update(videoRef.current, delta, useRoomStore.getState().reducedMotion)) invalidate();
    });

    return (
        <mesh
            name="wall-screen"
            geometry={glass.geometry}
            material={glass.material}
            position={[WALL_SCREEN.centre[0], WALL_SCREEN.centre[1], WALL_SCREEN.glassZ]}
            raycast={noRaycast}
        />
    );
}
