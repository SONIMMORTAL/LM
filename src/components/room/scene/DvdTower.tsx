"use client";
"use no memo";

import { useEffect, useMemo, useRef } from "react";
import { useFrame, useThree, type ThreeEvent } from "@react-three/fiber";
import { useGesture } from "@use-gesture/react";
import {
    DynamicDrawUsage,
    InstancedBufferAttribute,
    Matrix4,
    MeshBasicMaterial,
    MeshStandardMaterial,
    Vector3,
    type Group,
    type InstancedMesh,
    type Material,
} from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { DVD_TOWER, localToWorld, type Vec3 } from "@/lib/room/stations";
import { roomTextureSizes } from "@/lib/room/texture-sizes";
import { TIER_BUDGETS, type QualityTier } from "@/lib/room/tier";
import { towerFace, towerRotation, towerTurnFor, videosInFilter } from "@/lib/room/videos";
import { CASE_COVER, CASE_SIZE, CASE_SPINE, CASE_STATE, createAmarayMaterial, type CaseMaps } from "../materials/amarayCase";
import { peekBakedRoom } from "../bake/baked-room";
import { selectBakedPart, useRoomStore } from "../store";
import { crtDecalSheet, decalRect, holdCrtDecals, repaintCrtDecalsWithFonts } from "../textures/crt-canvas";
import { buildSpineAtlas, createSleeveAtlas, type SleeveAtlas } from "../textures/dvd-atlas";
import { whenInsertFontsReady } from "../textures/insert-canvas";
import { useLateInsertFonts } from "./useLateInsertFonts";
import { addTowerBody, CAP_TOP, presentedPose, pullPose, towerBadgeGeometry, towerLayout, type TowerLayout } from "./DvdParts";
import { Hotspot } from "./Hotspot";
import { noRaycast } from "./Lights";
import { PartBuilder, type VertexShade } from "./Shell";
import { cornerShade } from "./CrtParts";
import { setContinuous } from "./Ticker";

/**
 * The rotating DVD "power tower" beside the CRT (DvdParts builds it): four faces of racked
 * Amaray cases on a turntable base (the base is baked with the TV corner in CrtTv), a cap
 * with the LOAF badge and a T carry handle, and a few cases fanned on top. Every video in
 * store.videos is one case: its title on the spine (one canvas atlas for all of them), its
 * YouTube thumbnail on the front sleeve (a small atlas filled only for the cases whose front
 * can be seen: the fanned ones and the one pulled out). All cases are one InstancedMesh.
 *
 *  - Turning: drag sideways (at the tower), the wheel over it, or ←/→ (keyboard.ts →
 *    turnTower). It follows a drag, then settles on the nearest face; otherwise it springs to
 *    store.tv.towerTurn. Picking a case on another face turns that face round first.
 *  - Hover slides a case 2 cm out of its slot; a click slides it out and brings it round to
 *    stand facing the camera in front of the tower (selectVideo: VideoPanel shows it);
 *    clicking the case that's out plays it on the TV (playVideo), so a double-click plays.
 *    While it plays the case goes back in its slot (the disc is in the player).
 *  - The unmarked cases between the videos are decoration: no title, no print, and they
 *    never answer the pointer.
 *  - The filter chips (store.tv.filter) dim the cases outside the filter and nudge the
 *    matching ones forward.
 * Frames are asked for only while something moves; under reduced motion everything cuts.
 */

/** Where a case pulled out stands, in the tower's rest frame: in front, toward the TV */
const SHOWN_LOCAL: Vec3 = [-0.2, 0.9, 0.55];
const SHOWN_WORLD: Vec3 = localToWorld(DVD_TOWER.base, DVD_TOWER.yaw, SHOWN_LOCAL);
/** Hover nudge, and the nudge of the cases a filter picks */
const HOVER_SLIDE = 0.02;
const FILTER_SLIDE = 0.008;
/** Seconds for a case to come out and round to the front */
const PULL_SECONDS = 0.75;

const BLOCKING_TARGETS = "button, a, input, select, textarea, label, [role='dialog'], [data-room-ui]";

function blocked(target: EventTarget | null): boolean {
    return target instanceof Element && target.closest(BLOCKING_TARGETS) !== null;
}

function setCursor(element: HTMLElement, cursor: string): void {
    if (element.style.cursor !== cursor) element.style.cursor = cursor;
}

function damp(current: number, target: number, lambda: number, dt: number): number {
    return target + (current - target) * Math.exp(-lambda * dt);
}

function createBodyMaterial(tier: QualityTier): Material {
    if (tier === "low") return new MeshBasicMaterial({ vertexColors: true });
    return new MeshStandardMaterial({ vertexColors: true, metalness: 0, roughness: 0.5, envMapIntensity: 0.7 });
}

/** The body is built in the tower's own frame; its light is baked where it stands at rest */
function bodyShade(tier: QualityTier): VertexShade {
    const shade = cornerShade(tier);
    const rest = new Matrix4().makeRotationY(DVD_TOWER.yaw).setPosition(DVD_TOWER.base[0], 0, DVD_TOWER.base[2]);
    const p = new Vector3();
    const n = new Vector3();
    return (position, normal, out) => {
        p.copy(position).applyMatrix4(rest);
        n.copy(normal).transformDirection(rest);
        shade(p, n, out);
    };
}

interface CaseAssets {
    layout: TowerLayout;
    geometry: RoundedBoxGeometry;
    spine: InstancedBufferAttribute;
    cover: InstancedBufferAttribute;
    state: InstancedBufferAttribute;
    /** Per case: hover/filter slide (m), pull-out progress (0…1), highlight (0…1) */
    slide: Float32Array;
    pull: Float32Array;
    lit: Float32Array;
}

function createCaseAssets(layout: TowerLayout, tier: QualityTier): CaseAssets {
    const count = Math.max(1, layout.cases.length);
    // About 110 triangles a case on Low, 300 above (a hundred-odd cases)
    const geometry = new RoundedBoxGeometry(CASE_SIZE.length, CASE_SIZE.thickness, CASE_SIZE.width, tier === "low" ? 1 : 2, 0.0022);
    const spine = new InstancedBufferAttribute(new Float32Array(count * 4), 4);
    const cover = new InstancedBufferAttribute(new Float32Array(count * 4), 4);
    const state = new InstancedBufferAttribute(new Float32Array(count * 4), 4);
    state.setUsage(DynamicDrawUsage);
    layout.cases.forEach((entry, i) => state.setXYZW(i, 0, 0, entry.shade, 0));
    geometry.setAttribute(CASE_SPINE, spine);
    geometry.setAttribute(CASE_COVER, cover);
    geometry.setAttribute(CASE_STATE, state);
    return { layout, geometry, spine, cover, state, slide: new Float32Array(count), pull: new Float32Array(count), lit: new Float32Array(count) };
}

const _matrix = new Matrix4();
const _group = new Matrix4();
const _shown = new Matrix4();
const _offset = new Vector3();
const _camera = new Vector3();

export function DvdTower() {
    const station = useRoomStore((state) => state.station);
    const inspecting = useRoomStore((state) => state.inspectSlug !== null);
    const videos = useRoomStore((state) => state.videos);
    const tier = useRoomStore((state) => state.tier);
    const isPhone = useRoomStore((state) => state.isPhone);
    const sizes = roomTextureSizes(tier, isPhone);
    const videoId = useRoomStore((state) => state.tv.videoId);
    const gl = useThree((state) => state.gl);
    const invalidate = useThree((state) => state.invalidate);
    const connected = useThree((state) => state.events.connected) as HTMLElement | undefined;
    const element = connected ?? gl.domElement;
    const corner = station === "tv" || station === "dvd";

    const group = useRef<Group>(null);
    const cases = useRef<InstancedMesh>(null);

    // ── The frame: one baked draw call that turns with the tower ────────────
    // With the baked room it is the glb's dvd.tower-body, moved into the tower's group (below)
    const bakedBody = useRoomStore(selectBakedPart("dvd.tower-body"));
    const bakeVersion = useRoomStore((state) => state.bake.version);
    const body = useMemo(() => {
        if (bakedBody) return null;
        const parts = new PartBuilder();
        addTowerBody(parts);
        return parts.build(bodyShade(tier));
    }, [tier, bakedBody]);
    const bodyMaterial = useMemo(() => createBodyMaterial(tier), [tier]);
    useEffect(() => () => body?.dispose(), [body]);
    // The glb's body was exported at rest (turn 0): in the group's frame it turns with the cases
    useEffect(() => {
        const target = group.current;
        const room = bakedBody ? peekBakedRoom() : null;
        const node = room?.nodes.get("room.merged.dvd-tower-body");
        if (!room || !node || !target) return;
        const original = node.matrix.clone();
        const rest = new Matrix4().makeRotationY(DVD_TOWER.yaw).setPosition(DVD_TOWER.base[0], 0, DVD_TOWER.base[2]);
        node.matrix.copy(rest.invert().multiply(original));
        target.add(node);
        invalidate();
        return () => {
            node.matrix.copy(original);
            room.root.add(node);
        };
    }, [bakedBody, bakeVersion, invalidate]);
    useEffect(() => () => bodyMaterial.dispose(), [bodyMaterial]);

    // The cap's badge, on the decal sheet the TV shares (painted again once the fonts are in)
    const badge = useMemo(() => {
        const geometry = towerBadgeGeometry(decalRect("towerBadge"));
        const material = new MeshBasicMaterial({
            map: crtDecalSheet(),
            transparent: true,
            depthWrite: false,
            toneMapped: false,
            polygonOffset: true,
            polygonOffsetFactor: -2,
            polygonOffsetUnits: -2,
        });
        return { geometry, material };
    }, []);
    useEffect(() => holdCrtDecals(badge.material, invalidate), [badge, invalidate]);
    // Fonts that arrive after the 1.5 s wait: the badge, spines and sleeves paint once more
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
    }, [badge, invalidate, lateFonts]);
    useEffect(
        () => () => {
            badge.geometry.dispose();
            badge.material.dispose();
        },
        [badge]
    );

    // ── The cases ────────────────────────────────────────────────────────────
    const layout = useMemo(() => towerLayout(videos), [videos]);
    const caseAssets = useMemo(() => createCaseAssets(layout, tier), [layout, tier]);
    useEffect(() => () => caseAssets.geometry.dispose(), [caseAssets]);

    const maps = useMemo<CaseMaps>(() => ({ spine: { value: null }, cover: { value: null } }), []);
    const caseMaterial = useMemo(() => createAmarayMaterial(tier, maps), [tier, maps]);
    useEffect(() => () => caseMaterial.dispose(), [caseMaterial]);

    // Spines: every title in one atlas, drawn once the fonts are in
    useEffect(() => {
        let alive = true;
        let atlas: ReturnType<typeof buildSpineAtlas> | null = null;
        void whenInsertFontsReady().then(() => {
            if (!alive) return;
            atlas = buildSpineAtlas(videos, sizes.dvdSpineCell, TIER_BUDGETS[tier].maxTextureSize);
            atlas.texture.anisotropy = Math.min(tier === "low" ? 2 : 8, gl.capabilities.getMaxAnisotropy());
            maps.spine.value = atlas.texture;
            caseAssets.layout.cases.forEach((entry, i) => {
                const rect = entry.video >= 0 ? atlas?.rects.get(videos[entry.video].youtubeId) : undefined;
                if (rect) caseAssets.spine.setXYZW(i, rect[0], rect[1], rect[2], rect[3]);
                else caseAssets.spine.setXYZW(i, 0, 0, 0, 0);
            });
            caseAssets.spine.needsUpdate = true;
            invalidate();
        });
        return () => {
            alive = false;
            if (atlas && maps.spine.value === atlas.texture) maps.spine.value = null;
            atlas?.dispose();
        };
    }, [caseAssets, videos, tier, sizes.dvdSpineCell, maps, gl, invalidate, lateFonts]);

    // Front sleeves: a few at a time, for the fanned cases and the one pulled out
    const sleeves = useRef<SleeveAtlas | null>(null);
    useEffect(() => {
        const atlas = createSleeveAtlas(() => invalidate(), sizes.dvdSleeveCell);
        sleeves.current = atlas;
        maps.cover.value = atlas.texture;
        return () => {
            if (maps.cover.value === atlas.texture) maps.cover.value = null;
            if (sleeves.current === atlas) sleeves.current = null;
            atlas.dispose();
        };
        // lateFonts: a fresh atlas, so the sleeves already drawn with the fallback face are drawn again
    }, [maps, invalidate, sizes.dvdSleeveCell, lateFonts]);

    useEffect(() => {
        const atlas = sleeves.current;
        if (!atlas) return;
        const wanted = caseAssets.layout.cases.filter((entry) => entry.kind === "fan").map((entry) => videos[entry.video]);
        const picked = videoId ? videos.find((video) => video.youtubeId === videoId) : undefined;
        if (picked) wanted.unshift(picked);
        void whenInsertFontsReady().then(() => {
            if (sleeves.current !== atlas) return;
            const rects = atlas.sync(wanted);
            caseAssets.layout.cases.forEach((entry, i) => {
                const rect = entry.video >= 0 ? rects.get(videos[entry.video].youtubeId) : undefined;
                if (rect) caseAssets.cover.setXYZW(i, rect[0], rect[1], rect[2], rect[3]);
                else caseAssets.cover.setXYZW(i, 0, 0, 0, 0);
            });
            caseAssets.cover.needsUpdate = true;
            invalidate();
        });
        // The cell size too: a new size makes a new, empty atlas (the effect above), which needs filling
    }, [caseAssets, videos, videoId, invalidate, sizes.dvdSleeveCell, lateFonts]);

    // A case picked on another face: bring that face round first
    useEffect(() => {
        if (!videoId) return;
        const index = caseAssets.layout.byId.get(videoId);
        const entry = index === undefined ? undefined : caseAssets.layout.cases[index];
        if (!entry || entry.kind !== "video") return;
        const store = useRoomStore.getState();
        if (towerFace(store.tv.towerTurn, DVD_TOWER.faces) !== entry.face) store.setTowerTurn(towerTurnFor(entry.face, store.tv.towerTurn, DVD_TOWER.faces));
    }, [videoId, caseAssets]);

    // ── Motion ───────────────────────────────────────────────────────────────
    const motion = useRef({
        /** The tower's turn as it's drawn (a float while it spins) */
        turn: useRoomStore.getState().tv.towerTurn,
        /** A drag in progress: where it started and where the pointer has it now */
        drag: null as { start: number; turn: number } | null,
        dragging: false,
        over: false,
        wheelAcc: 0,
        wheelAt: 0,
        wheelStepAt: 0,
        dirty: true,
        moving: false,
    });

    // Matrices, slides and highlights need writing again for new cases
    useEffect(() => {
        motion.current.dirty = true;
        invalidate();
    }, [caseAssets, invalidate]);

    useEffect(() => () => setContinuous("dvd", false), []);

    useFrame((state, delta) => {
        const m = motion.current;
        const mesh = cases.current;
        const tower = group.current;
        if (!mesh || !tower) return;
        const store = useRoomStore.getState();
        const reduced = store.reducedMotion;
        const dt = Math.min(delta, 1 / 20);
        let moving = false;

        // The turn
        const targetTurn = m.drag ? m.drag.turn : store.tv.towerTurn;
        const turn = reduced || Math.abs(m.turn - targetTurn) < 1e-4 ? targetTurn : damp(m.turn, targetTurn, m.drag ? 22 : 7, dt);
        if (turn !== m.turn) {
            m.turn = turn;
            moving = true;
        }
        if (m.turn !== targetTurn) moving = true;
        tower.rotation.y = towerRotation(m.turn, DVD_TOWER.yaw, DVD_TOWER.faces);

        // What each case wants
        const { layout: current, slide, pull, lit, state: caseState } = caseAssets;
        const hovered = store.hoveredId?.startsWith("video:") ? current.byId.get(store.hoveredId.slice(6)) : undefined;
        const picked = store.tv.videoId ? current.byId.get(store.tv.videoId) : undefined;
        const filter = store.tv.filter;
        const matching = filter === "all" ? null : new Set(videosInFilter(store.videos, filter).map((video) => video.youtubeId));
        let anyPulled = false;
        let statesChanged = m.dirty;
        current.cases.forEach((entry, i) => {
            const isVideo = entry.video >= 0;
            const match = isVideo && (!matching || matching.has(store.videos[entry.video]?.youtubeId ?? ""));
            const slideTo = i === hovered && i !== picked ? HOVER_SLIDE : matching && match ? FILTER_SLIDE : 0;
            // While it plays the disc is in the player: the case goes back in its slot
            const pullTo = i === picked && !store.tv.playing ? 1 : 0;
            const litTo = i === hovered || i === picked ? 1 : 0;
            const dimTo = matching && !match && i !== picked ? 1 : 0;

            if (slide[i] !== slideTo) {
                slide[i] = reduced || Math.abs(slide[i] - slideTo) < 2e-4 ? slideTo : damp(slide[i], slideTo, 16, dt);
                moving = true;
            }
            if (pull[i] !== pullTo) {
                const step = dt / PULL_SECONDS;
                pull[i] = reduced ? pullTo : pullTo > pull[i] ? Math.min(pullTo, pull[i] + step) : Math.max(pullTo, pull[i] - step * 1.4);
                moving = true;
            }
            if (pull[i] > 0) anyPulled = true;
            if (lit[i] !== litTo) {
                lit[i] = reduced || Math.abs(lit[i] - litTo) < 0.01 ? litTo : damp(lit[i], litTo, 14, dt);
                moving = true;
            }
            if (caseState.getX(i) !== dimTo || caseState.getY(i) !== lit[i]) {
                caseState.setX(i, dimTo);
                caseState.setY(i, lit[i]);
                statesChanged = true;
            }
        });
        if (statesChanged) caseState.needsUpdate = true;

        // Matrices: while anything moves, while a case is out (it faces the moving camera) or once after a change
        if (moving || anyPulled || m.dirty) {
            if (anyPulled) {
                _group.makeRotationY(tower.rotation.y).setPosition(DVD_TOWER.base[0], 0, DVD_TOWER.base[2]).invert();
                state.camera.getWorldPosition(_camera);
                _shown.copy(presentedPose(SHOWN_WORLD, [_camera.x, _camera.y, _camera.z])).premultiply(_group);
            }
            current.cases.forEach((entry, i) => {
                if (pull[i] > 0) pullPose(entry.rest, entry.out, _shown, pull[i], _matrix);
                else {
                    _offset.copy(entry.out).multiplyScalar(slide[i]);
                    _matrix.copy(entry.rest);
                    _matrix.elements[12] += _offset.x;
                    _matrix.elements[13] += _offset.y;
                    _matrix.elements[14] += _offset.z;
                }
                mesh.setMatrixAt(i, _matrix);
            });
            mesh.instanceMatrix.needsUpdate = true;
            mesh.computeBoundingSphere();
        }
        m.dirty = false;

        if (moving) invalidate();
        if (moving !== m.moving) {
            m.moving = moving;
            setContinuous("dvd", moving);
        }
    });

    // ── Gestures: drag to turn (at the tower), the wheel over it ─────────────
    useGesture(
        {
            onDrag: ({ first, last, tap, movement: [mx], velocity: [vx], direction: [dx], event }) => {
                const m = motion.current;
                const store = useRoomStore.getState();
                if (tap) {
                    m.drag = null;
                    m.dragging = false;
                    return;
                }
                if (first) {
                    m.dragging = false;
                    if (blocked(event.target) || store.focus !== "tower" || store.inspectSlug) return;
                    m.dragging = true;
                    m.drag = { start: m.turn, turn: m.turn };
                    if (store.hoveredId?.startsWith("video:")) store.setHovered(null);
                }
                if (!m.dragging || !m.drag) return;
                const pxPerFace = Math.min(420, Math.max(180, element.clientWidth * 0.3));
                m.drag.turn = m.drag.start + mx / pxPerFace;
                if (last) {
                    // A flick carries on to the next face
                    const flick = Math.abs(vx) > 0.45 ? Math.sign(dx) * 0.45 : 0;
                    const landing = Math.round(m.drag.turn + flick);
                    m.drag = null;
                    m.dragging = false;
                    store.setTowerTurn(landing);
                }
                invalidate();
            },
            onWheel: ({ event }) => {
                const m = motion.current;
                const store = useRoomStore.getState();
                if (!m.over || (store.focus !== "tower" && store.focus !== "tv") || store.tv.playing || blocked(event.target)) return;
                event.preventDefault();
                const wheel = event as WheelEvent;
                const unit = wheel.deltaMode === 1 ? 16 : wheel.deltaMode === 2 ? 400 : 1;
                const delta = (Math.abs(wheel.deltaY) >= Math.abs(wheel.deltaX) ? wheel.deltaY : wheel.deltaX) * unit;
                const now = performance.now();
                if (now - m.wheelAt > 220 || Math.sign(delta) !== Math.sign(m.wheelAcc)) m.wheelAcc = 0;
                m.wheelAt = now;
                m.wheelAcc += delta;
                // One face per notch; a trackpad's burst counts once
                if (Math.abs(m.wheelAcc) >= 60 && now - m.wheelStepAt > 260) {
                    store.turnTower(m.wheelAcc > 0 ? -1 : 1);
                    m.wheelAcc = 0;
                    m.wheelStepAt = now;
                }
            },
        },
        {
            target: element,
            eventOptions: { passive: false },
            drag: { filterTaps: true, threshold: 6, axis: "x" },
        }
    );

    // ── Pointer on the cases ──────────────────────────────────────────────────
    const caseAt = (instanceId: number | undefined) => {
        if (instanceId === undefined) return null;
        const entry = caseAssets.layout.cases[instanceId];
        return entry && entry.video >= 0 ? videos[entry.video] ?? null : null;
    };

    const onCaseMove = (event: ThreeEvent<PointerEvent>) => {
        const store = useRoomStore.getState();
        if (motion.current.dragging || store.inspectSlug || store.tv.playing) return;
        event.stopPropagation();
        const video = caseAt(event.instanceId);
        const id = video ? `video:${video.youtubeId}` : null;
        if (store.hoveredId !== id) store.setHovered(id);
        setCursor(element, video ? "pointer" : "");
    };

    const onCaseOut = () => {
        const store = useRoomStore.getState();
        if (store.hoveredId?.startsWith("video:")) store.setHovered(null);
        setCursor(element, "");
    };

    const onCaseClick = (event: ThreeEvent<MouseEvent>) => {
        if (event.delta > 6) return;
        const store = useRoomStore.getState();
        if (store.inspectSlug) return;
        const video = caseAt(event.instanceId);
        if (!video) return;
        event.stopPropagation();
        // The case that's already out plays: a double-click plays straight away
        if (store.tv.videoId === video.youtubeId) store.playVideo(video.youtubeId);
        else store.selectVideo(video.youtubeId);
    };

    // The tower itself: the wheel counts over it; at the TV, a click on it (not on a case) goes to it
    const onTowerClick = (event: ThreeEvent<MouseEvent>) => {
        if (event.delta > 6) return;
        if (event.intersections.some((hit) => hit.object === cases.current)) return;
        const store = useRoomStore.getState();
        if (store.station === "tv" && !store.tv.playing && !store.inspectSlug) {
            event.stopPropagation();
            store.goTo("dvd");
        }
    };

    const [bx, , bz] = DVD_TOWER.base;
    const caseCount = caseAssets.layout.cases.length;
    return (
        <>
            <group ref={group} position={[bx, 0, bz]} rotation={[0, DVD_TOWER.yaw, 0]}>
                {body && <mesh geometry={body} material={bodyMaterial} raycast={noRaycast} />}
                <mesh geometry={badge.geometry} material={badge.material} raycast={noRaycast} renderOrder={1} />
                {caseCount > 0 && (
                    <instancedMesh
                        key={`cases-${caseCount}-${caseAssets.geometry.uuid}`}
                        ref={cases}
                        args={[caseAssets.geometry, caseMaterial, caseCount]}
                        frustumCulled={false}
                        onPointerMove={corner ? onCaseMove : undefined}
                        onPointerOut={corner ? onCaseOut : undefined}
                        onClick={corner ? onCaseClick : undefined}
                    />
                )}
            </group>
            {corner ? (
                <mesh
                    position={[bx, (CAP_TOP + 0.2) / 2, bz]}
                    onPointerOver={() => (motion.current.over = true)}
                    onPointerOut={() => (motion.current.over = false)}
                    onClick={onTowerClick}
                >
                    <cylinderGeometry args={[DVD_TOWER.baseRadius + 0.02, DVD_TOWER.baseRadius + 0.02, CAP_TOP + 0.2, 12]} />
                    <meshBasicMaterial visible={false} />
                </mesh>
            ) : (
                <Hotspot
                    id="dvd"
                    label="DVD tower"
                    position={[bx, (CAP_TOP + 0.2) / 2, bz]}
                    size={[0.36, CAP_TOP + 0.24, 0.36]}
                    onSelect={() => useRoomStore.getState().goTo("dvd")}
                    disabled={inspecting || station === "entrance"}
                />
            )}
        </>
    );
}
