"use client";
"use no memo";

import { useEffect, useMemo, useRef } from "react";
import { useFrame, useThree, type ThreeEvent } from "@react-three/fiber";
import {
    AdditiveBlending,
    Color,
    Matrix4,
    MeshBasicMaterial,
    MeshStandardMaterial,
    SRGBColorSpace,
    Vector3,
    VideoTexture,
    type BufferGeometry,
    type Material,
    type PerspectiveCamera,
} from "three";
import { CRT, CRT_ORIGIN, DVD_TOWER, ZONE_BOXES, boxCentre, crtScreenCorners, crtToWorld } from "@/lib/room/stations";
import type { QualityTier } from "@/lib/room/tier";
import { createCrtScreenMaterial } from "../materials/crtScreen";
import { selectBaked, selectBakedPart, selectVideo, useRoomStore } from "../store";
import { createScreenCanvas, crtDecalSheet, drawInputScreen, drawMenuScreen, drawSpillTexture, holdCrtDecals, repaintCrtDecalsWithFonts } from "../textures/crt-canvas";
import { loadThumbnail } from "../textures/dvd-atlas";
import { averageColor, whenInsertFontsReady } from "../textures/insert-canvas";
import { useLateInsertFonts } from "./useLateInsertFonts";
import { addCrtSet, addTvStand, cornerShade, decalGeometry, poolGeometry, screenGlassGeometry, type DecalState } from "./CrtParts";
import { publishCrtScreenRect } from "./CrtScreenRect";
import { addTowerBase } from "./DvdParts";
import { Hotspot } from "./Hotspot";
import { noRaycast } from "./Lights";
import { PartBuilder } from "./Shell";
import { setContinuous } from "./Ticker";

/**
 * The 27-inch CRT in the back-right corner and everything around it that doesn't move: the
 * set (charcoal bezel, deep cabinet tapering into the tube's housing, chin grilles, buttons,
 * rabbit ears) on a low walnut stand with a DVD player and tapes, plus the DVD tower's round
 * base, baked into one draw call; the bulged glass (materials/crtScreen); the printed bits
 * (the invented "LOAF VISION" badge, labels, the power LED, the player's display) as one
 * decal mesh; and a soft pool of screen light on the floor.
 *
 * What the screen shows:
 *  - a case pulled out of the tower: its DVD menu (the video's own thumbnail, title and
 *    credits), "STARTING…" once Play is pressed until the DOM player covers the glass;
 *  - nothing picked, at the TV corner: on Mid/High a muted 12 s loop cut from the Crunch Time tape
 *    (a VideoTexture that exists only while the corner is on screen and is paused whenever
 *    the room isn't drawing), soft static until its first frame; on Low and under reduced
 *    motion, the set's blue input screen (a still);
 *  - elsewhere in the room: soft static on Mid/High (it steps at about 12 fps on the frames
 *    the ambient clock already draws, and freezes when that stops); Low switches the set
 *    off (dark glass, red standby LED).
 *
 * While a video plays at the TV, every drawn frame projects the picture's corners
 * (lib/room/stations crtScreenCorners) with the camera and publishes the rectangle
 * (CrtScreenRect) for hud/TvPlayer; `rest` is true once two frames in a row agree.
 */

/**
 * 12 s cut from /crunch-time-tape-lite.mp4 (from 0:06), 320 × 180, no audio track: about 190 KB
 * where the whole 3.7 MB tape used to stream in for a picture about 250 px wide
 */
const LOOP_SRC = "/room/crt-idle-loop.mp4";
/** Static's colour, for the floor spill */
const STATIC_TINT = new Color(0.62, 0.68, 0.8);
const POWER_ON_SECONDS = 0.32;

type ScreenMode = "off" | "static" | "loop" | "poster" | "menu";

/** The TV's frame: origin under the middle of the shell on the stand top, +z out of the screen */
const TV_FRAME = new Matrix4().makeRotationY(CRT.yaw).setPosition(CRT_ORIGIN[0], CRT_ORIGIN[1], CRT_ORIGIN[2]);

function createShellMaterial(tier: QualityTier): Material {
    if (tier === "low") return new MeshBasicMaterial({ vertexColors: true });
    // Moulded plastic and lacquered veneer: a soft sheen, not the shell's matte
    return new MeshStandardMaterial({ vertexColors: true, metalness: 0, roughness: 0.52, envMapIntensity: 0.75 });
}

interface LoopVideo {
    video: HTMLVideoElement;
    texture: VideoTexture;
}

const _corner = new Vector3();
const _matrix = new Matrix4();

function sameMatrix(a: Matrix4, b: Matrix4): boolean {
    const x = a.elements;
    const y = b.elements;
    for (let i = 0; i < 16; i++) if (Math.abs(x[i] - y[i]) > 1e-7) return false;
    return true;
}

export function CrtTv() {
    const station = useRoomStore((state) => state.station);
    const inspecting = useRoomStore((state) => state.inspectSlug !== null);
    const tier = useRoomStore((state) => state.tier);
    const reducedMotion = useRoomStore((state) => state.reducedMotion);
    const video = useRoomStore(selectVideo);
    const playing = useRoomStore((state) => state.tv.playing);
    const count = useRoomStore((state) => state.videos.length);
    const invalidate = useThree((state) => state.invalidate);

    const corner = station === "tv" || station === "dvd";
    const mode: ScreenMode = video
        ? "menu"
        : tier === "low"
          ? corner
              ? "poster"
              : "off"
          : reducedMotion
            ? "poster"
            : corner
              ? "loop"
              : "static";

    // ── The set, the stand and the tower's base: one baked draw call ─────────
    // (the baked room's glb draws them: crt.set-and-stand)
    const bakedSet = useRoomStore(selectBakedPart("crt.set-and-stand"));
    const shell = useMemo(() => {
        if (bakedSet) return null;
        const parts = new PartBuilder();
        addCrtSet(parts, TV_FRAME);
        addTvStand(parts, TV_FRAME);
        addTowerBase(parts, new Matrix4().makeRotationY(DVD_TOWER.yaw).setPosition(DVD_TOWER.base[0], 0, DVD_TOWER.base[2]));
        return parts.build(cornerShade(tier));
    }, [tier, bakedSet]);
    const shellMaterial = useMemo(() => createShellMaterial(tier), [tier]);
    useEffect(() => () => shell?.dispose(), [shell]);
    useEffect(() => () => shellMaterial.dispose(), [shellMaterial]);

    // ── Glass, decals, the floor spill ──────────────────────────────────────
    const assets = useMemo(() => {
        const glass = screenGlassGeometry(tier === "low" ? 16 : 24, tier === "low" ? 12 : 18);
        const screen = createCrtScreenMaterial();
        const picture = createScreenCanvas(tier === "low");
        // The decal sheet is shared with the DVD tower's badge: held below, never disposed here
        const decalMaterial = new MeshBasicMaterial({
            map: crtDecalSheet(),
            transparent: true,
            depthWrite: false,
            toneMapped: false,
            polygonOffset: true,
            polygonOffsetFactor: -2,
            polygonOffsetUnits: -2,
        });
        return { glass, screen, picture, decalMaterial };
    }, [tier]);
    // The light the picture throws on the floor: the baked room has the CRT's steady spill in its lightmap
    const bakedSpill = useRoomStore(selectBaked);
    const spill = useMemo(() => {
        if (bakedSpill) return null;
        const map = drawSpillTexture();
        const geometry = poolGeometry([0, -CRT.standTop + 0.004, 0.86], [1.5, 1.15]);
        geometry.applyMatrix4(TV_FRAME);
        const material = new MeshBasicMaterial({
            map,
            color: STATIC_TINT.clone(),
            transparent: true,
            depthWrite: false,
            blending: AdditiveBlending,
            toneMapped: false,
            opacity: 0,
        });
        return { map, geometry, material };
    }, [bakedSpill]);
    useEffect(
        () => () => {
            spill?.map.dispose();
            spill?.geometry.dispose();
            spill?.material.dispose();
        },
        [spill]
    );
    useEffect(
        () => () => {
            assets.glass.dispose();
            assets.screen.dispose();
            assets.picture.texture.dispose();
            assets.decalMaterial.dispose();
        },
        [assets]
    );

    useEffect(() => holdCrtDecals(assets.decalMaterial, invalidate), [assets, invalidate]);

    // The printing waits for the site's fonts (Bebas Neue, Inter); paint it again once they're
    // in, and once more if they only arrive after the wait gave up (lateFonts)
    const lateFonts = useLateInsertFonts();
    useEffect(() => {
        let alive = true;
        void whenInsertFontsReady().then(() => {
            if (!alive) return;
            repaintCrtDecalsWithFonts();
            invalidate();
        });
        return () => {
            alive = false;
        };
    }, [assets, invalidate, lateFonts]);

    const decalState: DecalState = { led: mode === "off" ? "red" : "green", vfd: playing ? "play" : "idle" };
    const decalKey = `${decalState.led}|${decalState.vfd}`;
    const decals = useMemo<BufferGeometry>(() => {
        const geometry = decalGeometry(decalState);
        geometry.applyMatrix4(TV_FRAME);
        return geometry;
        // decalKey says when decalState changed
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [decalKey]);
    useEffect(() => () => decals.dispose(), [decals]);

    // ── The picture canvas: the DVD menu or the input screen ───────────────
    const spillTint = useRef(STATIC_TINT.clone());
    const videoKey = video?.youtubeId ?? "";
    useEffect(() => {
        if (mode !== "menu" && mode !== "poster") return;
        let alive = true;
        const { canvas, ctx, texture } = assets.picture;
        const draw = (image: HTMLImageElement | null) => {
            if (!alive) return;
            if (video) {
                drawMenuScreen(ctx, canvas.width, canvas.height, video, image, playing ? "loading" : "menu");
                spillTint.current.set(image ? averageColor(image) : "#3a4150").multiplyScalar(1.6);
            } else {
                drawInputScreen(ctx, canvas.width, canvas.height, count);
                spillTint.current.set("#2c4bd8");
            }
            texture.needsUpdate = true;
            invalidate();
        };
        void whenInsertFontsReady().then(() => {
            if (!alive) return;
            draw(null);
            if (video) void loadThumbnail(video).then(draw);
        });
        return () => {
            alive = false;
        };
        // videoKey stands for `video`
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [assets, mode, videoKey, playing, count, invalidate, lateFonts]);

    // ── The idle loop: only while the corner is on screen, paused whenever nothing draws ──
    const loopRef = useRef<LoopVideo | null>(null);
    useEffect(() => {
        if (mode !== "loop") return;
        const element = document.createElement("video");
        element.muted = true;
        element.defaultMuted = true;
        element.loop = true;
        element.playsInline = true;
        // Never offered to iOS Picture-in-Picture (as StereoScreen's loop): it's a texture, not a player
        element.disablePictureInPicture = true;
        element.preload = "auto";
        element.setAttribute("muted", "");
        element.setAttribute("playsinline", "");
        element.src = LOOP_SRC;
        const texture = new VideoTexture(element);
        texture.colorSpace = SRGBColorSpace;
        texture.generateMipmaps = false;
        const loop: LoopVideo = { video: element, texture };
        loopRef.current = loop;
        const onFrame = () => invalidate();
        element.addEventListener("loadeddata", onFrame);
        const sync = () => {
            const state = useRoomStore.getState();
            const run = !state.renderPaused && !state.asleep;
            if (run && element.paused) void element.play().catch(() => {});
            else if (!run && !element.paused) element.pause();
        };
        sync();
        const unsubscribe = useRoomStore.subscribe((state, previous) => {
            if (state.renderPaused !== previous.renderPaused || state.asleep !== previous.asleep) sync();
        });
        return () => {
            unsubscribe();
            element.removeEventListener("loadeddata", onFrame);
            element.pause();
            // Off the glass before the element is emptied, so nothing uploads a frame it no longer has
            if (assets.screen.uniforms.uMap.value === texture) assets.screen.uniforms.uMap.value = null;
            texture.dispose();
            element.removeAttribute("src");
            element.load();
            if (loopRef.current === loop) loopRef.current = null;
        };
    }, [mode, assets, invalidate]);

    // ── Per frame: the screen's uniforms, power-on, the spill, and the DOM player's rectangle ──
    const motion = useRef({
        power: mode === "off" ? 0 : 1,
        lastMode: mode as ScreenMode,
        previousView: new Matrix4(),
        previousProjection: new Matrix4(),
        previousSize: "",
        measuring: false,
    });

    useEffect(
        () => () => {
            publishCrtScreenRect(null);
            setContinuous("crt", false);
        },
        []
    );

    const corners = useMemo(() => crtScreenCorners(), []);

    useFrame((state, delta) => {
        const m = motion.current;
        const store = useRoomStore.getState();
        const u = assets.screen.uniforms;

        // Which picture, falling back to static until the loop has a frame
        let shown: ScreenMode = mode;
        const loop = loopRef.current;
        if (shown === "loop" && !(loop && loop.video.readyState >= 2)) shown = "static";

        // Switching on: the picture opens from a bright line
        if (m.lastMode === "off" && shown !== "off") m.power = store.reducedMotion ? 1 : 0;
        m.lastMode = shown;
        let animating = false;
        if (shown === "off") m.power = 0;
        else if (m.power < 1) {
            m.power = Math.min(1, m.power + Math.min(delta, 1 / 30) / POWER_ON_SECONDS);
            animating = m.power < 1;
        }
        u.uPower.value = m.power;

        switch (shown) {
            case "off":
                u.uMode.value = 0;
                break;
            case "static":
                u.uMode.value = 1;
                break;
            case "loop":
                u.uMode.value = 2;
                u.uMap.value = loop?.texture ?? null;
                u.uMapAspect.value = loop && loop.video.videoHeight ? loop.video.videoWidth / loop.video.videoHeight : 16 / 9;
                break;
            default:
                u.uMode.value = 2;
                u.uMap.value = assets.picture.texture;
                u.uMapAspect.value = 4 / 3;
        }
        // Static and the loop move only on frames the ambient clock already draws; frozen otherwise
        if (!store.reducedMotion && !store.asleep) u.uTime.value = state.clock.elapsedTime;
        u.uBright.value = shown === "static" ? 0.9 : 1;

        // The light the picture throws on the floor
        const lit = shown === "off" ? 0 : m.power;
        if (spill) {
            spill.material.opacity = lit * (shown === "static" ? 0.07 : 0.11);
            spill.material.color.copy(shown === "menu" || shown === "poster" ? spillTint.current : STATIC_TINT);
        }

        if (animating) invalidate();
        setContinuous("crt", animating);

        // The DOM player's rectangle while a video plays at the TV
        if (store.station === "tv" && store.tv.playing && store.tv.videoId) {
            const camera = state.camera as PerspectiveCamera;
            camera.updateMatrixWorld();
            const { width, height } = state.size;
            let left = Infinity;
            let top = Infinity;
            let right = -Infinity;
            let bottom = -Infinity;
            for (const point of corners) {
                _corner.set(point[0], point[1], point[2]).project(camera);
                const x = ((_corner.x + 1) / 2) * width;
                const y = ((1 - _corner.y) / 2) * height;
                left = Math.min(left, x);
                right = Math.max(right, x);
                top = Math.min(top, y);
                bottom = Math.max(bottom, y);
            }
            const sizeKey = `${width}x${height}`;
            const still =
                m.measuring &&
                sizeKey === m.previousSize &&
                sameMatrix(_matrix.copy(camera.matrixWorld), m.previousView) &&
                sameMatrix(camera.projectionMatrix, m.previousProjection);
            m.previousView.copy(camera.matrixWorld);
            m.previousProjection.copy(camera.projectionMatrix);
            m.previousSize = sizeKey;
            m.measuring = true;
            const pictureWidth = right - left;
            publishCrtScreenRect({
                left,
                top,
                width: pictureWidth,
                height: bottom - top,
                radius: (pictureWidth / CRT.screen.width) * CRT.screen.cornerRadius,
                viewWidth: width,
                viewHeight: height,
                rest: still,
            });
            // One more frame to see whether the camera has stopped
            if (!still) invalidate();
        } else if (m.measuring) {
            m.measuring = false;
            publishCrtScreenRect(null);
        }
    });

    // ── Pointer ──────────────────────────────────────────────────────────────
    const onScreenClick = (event: ThreeEvent<MouseEvent>) => {
        const store = useRoomStore.getState();
        if (event.delta > 6 || store.inspectSlug) return;
        if (store.station !== "tv" && store.station !== "dvd") return;
        event.stopPropagation();
        if (store.tv.videoId && !store.tv.playing) store.playVideo();
        else if (store.station === "dvd") store.goTo("tv");
    };

    const screenPosition = useMemo(() => crtToWorld(CRT.screen.centre), []);
    const box = ZONE_BOXES.tv;
    return (
        <>
            {shell && <mesh geometry={shell} material={shellMaterial} raycast={noRaycast} />}
            <mesh
                geometry={assets.glass}
                material={assets.screen}
                position={screenPosition}
                rotation={[0, CRT.yaw, 0]}
                onClick={corner ? onScreenClick : undefined}
            />
            <mesh geometry={decals} material={assets.decalMaterial} raycast={noRaycast} renderOrder={1} />
            {spill && <mesh geometry={spill.geometry} material={spill.material} raycast={noRaycast} renderOrder={2} visible={mode !== "off"} />}
            {!corner && (
                <Hotspot
                    id="tv"
                    label="TV & DVDs"
                    position={boxCentre(box)}
                    size={[box.max[0] - box.min[0], box.max[1] - box.min[1], box.max[2] - box.min[2]]}
                    onSelect={() => useRoomStore.getState().goTo("tv")}
                    disabled={inspecting || station === "entrance"}
                />
            )}
        </>
    );
}
