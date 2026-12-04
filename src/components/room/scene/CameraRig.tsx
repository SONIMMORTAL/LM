"use client";
"use no memo";

import { useEffect, useMemo, useRef } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import { CameraControlsImpl } from "@react-three/drei";
import { easing } from "maath";
import {
    Box3,
    MathUtils,
    Matrix4,
    PerspectiveCamera,
    Quaternion,
    Raycaster,
    Sphere,
    Spherical,
    Vector2,
    Vector3,
    Vector4,
} from "three";
import {
    ANCHORS,
    CAMERA_BOUNDARY,
    DESKTOP_STATIONS,
    GLIDE_SMOOTH_TIME,
    OVERVIEW_PARALLAX_DEG,
    PHONE_FIT_PADDING,
    PHONE_MAP_POSE,
    STATION_CLAMP_DEG,
    fovFor,
    isPortrait,
    usesBoxFraming,
    zoneShot,
    type PhoneFrame,
    type PhonePadding,
    type StationId,
    type StationPose,
} from "@/lib/room/stations";
import { selectShotRequest, useRoomStore, type RoomState } from "../store";
import { setContinuous } from "./Ticker";

/**
 * The camera. drei's CameraControlsImpl (camera-controls) is used only as a damped pose
 * animator: it is never connected to the DOM, so there is no free orbit, no wheel zoom and no
 * touch-action change on the stage. Poses come from lib/room/stations:
 *  - Desktop and landscape: DESKTOP_STATIONS, gliding with setLookAt(..., true) at
 *    GLIDE_SMOOTH_TIME (cuts under reduced motion and on the first pose). The overview is
 *    pulled back and widened just enough that the crate is in frame on 16:9 screens (see
 *    overviewShot). While inspecting, a focal offset slides the room left behind the item.
 *  - Zones come from lib/room/stations zoneShot(selectShotRequest(state)): the station's pose,
 *    or a closer shot inside it (the TV while a video plays, the open book or magazine, the
 *    rack trucking along its rail to the garment in focus), with its own focal offset.
 *  - Portrait phones: PHONE_MAP_POSE for the overview; each zone (or closer shot) is framed
 *    from its desktop viewing direction so its frame fills the band between
 *    PHONE_FIT_PADDING's top and bottom, keeping the bottom of the screen for the sheet and
 *    the player pill.
 *  - At rest, azimuth and polar are clamped to ±STATION_CLAMP_DEG around the pose; the
 *    overview follows a fine pointer by ±OVERVIEW_PARALLAX_DEG.
 * FOV follows fovFor() (damped), store.portrait follows the viewport, and the canvas is
 * invalidated only while the camera actually moves.
 */

let installed = false;
function installControls(): void {
    if (installed) return;
    installed = true;
    CameraControlsImpl.install({
        THREE: { Box3, MathUtils: { clamp: MathUtils.clamp }, Matrix4, Quaternion, Raycaster, Sphere, Spherical, Vector2, Vector3, Vector4 },
    });
}

interface Shot {
    position: Vector3;
    target: Vector3;
    /** camera-controls focal offset: +x moves the camera right, +y moves it down */
    focal: Vector3;
    fov: number;
}

/** How far the camera slides right while inspecting, so the room sits left behind the item */
const INSPECT_FOCAL_X = 0.1;
/** The overview steps back to here (inside CAMERA_BOUNDARY) to fit the room's width */
const OVERVIEW_PULLBACK_Z = 5.4;
/** Half-width the overview should show at the crate's depth: the crate and a little air */
const OVERVIEW_HALF_WIDTH = 3.95;
const OVERVIEW_MAX_FOV = 56;
/** Behind the phone map, for the moment before the shutter rolls up */
const PHONE_ENTRANCE: StationPose = { position: [0, 3.2, 5.6], target: PHONE_MAP_POSE.target };

const DEG = Math.PI / 180;

/**
 * A glide is over once the camera is this close (metres) to where it's going. camera-controls'
 * own update() keeps reporting movement until every delta is under 1e-5, which is seconds of
 * invisible creep: rendering at display rate, the moving DPR and no 3D pointer events
 */
const ARRIVED_EPSILON = 0.002;
const _now = new Vector3();
const _end = new Vector3();

function arrived(controls: CameraControlsImpl): boolean {
    return (
        controls.getPosition(_now, false).distanceTo(controls.getPosition(_end, true)) < ARRIVED_EPSILON &&
        controls.getTarget(_now, false).distanceTo(controls.getTarget(_end, true)) < ARRIVED_EPSILON &&
        controls.getFocalOffset(_now, false).distanceTo(controls.getFocalOffset(_end, true)) < ARRIVED_EPSILON
    );
}

function vec(v: readonly [number, number, number]): Vector3 {
    return new Vector3(v[0], v[1], v[2]);
}

function poseShot(pose: StationPose, fov: number, focal = new Vector3()): Shot {
    return { position: vec(pose.position), target: vec(pose.target), focal, fov };
}

/**
 * The overview from DESKTOP_STATIONS, moved back along its line of sight and widened only as
 * much as the aspect needs to keep the crate (x ≈ 3.4) in frame. Ultrawide screens get the
 * plan's pose at the base FOV, just stepped back.
 */
function overviewShot(pose: StationPose, aspect: number, baseFov: number): Shot {
    const position = vec(pose.position);
    position.z = Math.max(position.z, OVERVIEW_PULLBACK_Z);
    const depth = position.z - ANCHORS.crate[2];
    const tanHalfV = OVERVIEW_HALF_WIDTH / depth / Math.max(aspect, 0.5);
    const fov = MathUtils.clamp(2 * Math.atan(tanHalfV) / DEG, baseFov, OVERVIEW_MAX_FOV);
    return { position, target: vec(pose.target), focal: new Vector3(), fov };
}

/**
 * Portrait framing for a zone: look along the desktop pose's direction and back off until
 * every corner of the shot's phone frame fits the band left by its padding (zoneShot's, else PHONE_FIT_PADDING; fractions of the
 * screen), then lift the picture into that band with a focal offset
 */
function fitZoneShot(pose: StationPose, frame: PhoneFrame, aspect: number, fov: number, padding: PhonePadding = PHONE_FIT_PADDING): Shot {
    const centre = vec(frame.centre);
    const forward = vec(pose.target).sub(vec(pose.position)).normalize();
    const right = new Vector3().crossVectors(forward, new Vector3(0, 1, 0)).normalize();
    const up = new Vector3().crossVectors(right, forward);
    const { paddingTop, paddingBottom, paddingLeft, paddingRight } = padding;
    const halfX = 1 - paddingLeft - paddingRight;
    const halfY = 1 - paddingTop - paddingBottom;
    const centreY = paddingBottom - paddingTop;
    const centreX = paddingLeft - paddingRight;
    const tanV = Math.tan((fov * DEG) / 2);
    const tanH = tanV * aspect;
    let distance = 0.6;
    const corner = new Vector3();
    for (const [x, y, z] of frame.corners) {
        corner.set(x, y, z).sub(centre);
        const along = corner.dot(forward);
        distance = Math.max(
            distance,
            Math.abs(corner.dot(right)) / (halfX * tanH) - along,
            Math.abs(corner.dot(up)) / (halfY * tanV) - along
        );
    }
    return {
        position: centre.clone().addScaledVector(forward, -distance),
        target: centre,
        focal: new Vector3(-centreX * distance * tanH, centreY * distance * tanV, 0),
        fov,
    };
}

/** ±STATION_CLAMP_DEG around a pose's azimuth and polar, or no limits while a glide is set up */
function setClamps(controls: CameraControlsImpl, around: Spherical | null): void {
    const clamp = STATION_CLAMP_DEG * DEG;
    controls.minAzimuthAngle = around ? around.theta - clamp : -Infinity;
    controls.maxAzimuthAngle = around ? around.theta + clamp : Infinity;
    controls.minPolarAngle = around ? Math.max(0.01, around.phi - clamp) : 0;
    controls.maxPolarAngle = around ? Math.min(Math.PI - 0.01, around.phi + clamp) : Math.PI;
}

function setFov(camera: PerspectiveCamera, fov: number): void {
    camera.fov = fov;
    camera.updateProjectionMatrix();
}

function shotFor(state: RoomState, aspect: number): Shot {
    const baseFov = fovFor(state.isPhone, aspect);
    const boxFraming = usesBoxFraming(state.isPhone, aspect);
    const station: StationId = state.station;
    if (station === "entrance") return boxFraming ? poseShot(PHONE_ENTRANCE, baseFov) : overviewShot(DESKTOP_STATIONS.entrance, aspect, baseFov);
    if (station === "overview") return boxFraming ? poseShot(PHONE_MAP_POSE, baseFov) : overviewShot(DESKTOP_STATIONS.overview, aspect, baseFov);
    const request = selectShotRequest(state);
    const zone = request ? zoneShot(request) : { pose: DESKTOP_STATIONS[station], focalX: 0, frame: null };
    if (boxFraming && zone.frame) return fitZoneShot(zone.pose, zone.frame, aspect, baseFov, "padding" in zone ? zone.padding : undefined);
    const focal = new Vector3(state.inspectSlug ? INSPECT_FOCAL_X : zone.focalX, 0, 0);
    return poseShot(zone.pose, baseFov, focal);
}

/** What changes the shot: compared so unrelated store writes don't re-aim the camera */
function shotKey(state: RoomState): string {
    const request = selectShotRequest(state);
    const railZ = request?.railZ;
    return `${state.station}|${state.inspectSlug ? "inspect" : ""}|${state.isPhone}|${request?.sub ?? ""}|${typeof railZ === "number" ? railZ.toFixed(3) : ""}`;
}

export function CameraRig() {
    const camera = useThree((state) => state.camera) as PerspectiveCamera;
    const size = useThree((state) => state.size);
    const invalidate = useThree((state) => state.invalidate);
    const get = useThree((state) => state.get);
    const stage = useThree((state) => state.events.connected) as HTMLElement | undefined;

    const controls = useMemo(() => {
        installControls();
        const instance = new CameraControlsImpl(camera);
        instance.smoothTime = GLIDE_SMOOTH_TIME;
        instance.restThreshold = ARRIVED_EPSILON;
        instance.setBoundary(new Box3(vec(CAMERA_BOUNDARY.min), vec(CAMERA_BOUNDARY.max)));
        return instance;
    }, [camera]);

    const rig = useRef({
        aimed: false,
        gliding: false,
        moving: false,
        fov: 40,
        /** The pose's own azimuth/polar, which parallax and the clamps centre on */
        theta: 0,
        phi: 0,
        parallax: false,
    });

    useEffect(() => () => controls.dispose(), [controls]);

    const aspect = size.width / Math.max(1, size.height);

    // Aim at the store's station: on mount (a cut), on station/inspect changes and on resize
    useEffect(() => {
        const aim = (state: RoomState, transition: boolean) => {
            const shot = shotFor(state, aspect);
            const r = rig.current;
            const glide = transition && r.aimed && !state.reducedMotion;
            setClamps(controls, null);
            controls.normalizeRotations();
            void controls.setLookAt(
                shot.position.x,
                shot.position.y,
                shot.position.z,
                shot.target.x,
                shot.target.y,
                shot.target.z,
                glide
            );
            void controls.setFocalOffset(shot.focal.x, shot.focal.y, shot.focal.z, glide);
            const offset = new Spherical().setFromVector3(shot.position.clone().sub(shot.target));
            r.theta = offset.theta;
            r.phi = offset.phi;
            setClamps(controls, offset);
            r.parallax = state.station === "overview" && !usesBoxFraming(state.isPhone, aspect);
            r.fov = shot.fov;
            if (!glide) {
                setFov(camera, shot.fov);
                controls.update(0);
            }
            r.gliding = glide;
            r.aimed = true;
            invalidate();
        };

        const state = useRoomStore.getState();
        // First aim is a cut; a resize re-aims without gliding too
        aim(state, false);
        state.setPortrait(isPortrait(aspect));

        let key = shotKey(state);
        return useRoomStore.subscribe((next) => {
            const nextKey = shotKey(next);
            if (nextKey === key) return;
            key = nextKey;
            aim(next, true);
        });
    }, [aspect, camera, controls, invalidate]);

    // Overview parallax from a fine pointer
    useEffect(() => {
        if (!stage || typeof window === "undefined" || !window.matchMedia("(pointer: fine)").matches) return;
        const amount = Math.min(OVERVIEW_PARALLAX_DEG, STATION_CLAMP_DEG) * DEG;
        const onMove = (event: PointerEvent) => {
            const r = rig.current;
            if (!r.parallax || useRoomStore.getState().reducedMotion) return;
            const rect = stage.getBoundingClientRect();
            const nx = MathUtils.clamp(((event.clientX - rect.left) / rect.width) * 2 - 1, -1, 1);
            const ny = MathUtils.clamp(((event.clientY - rect.top) / rect.height) * 2 - 1, -1, 1);
            void controls.rotateTo(r.theta - nx * amount, r.phi + ny * amount * 0.6, true);
            invalidate();
        };
        stage.addEventListener("pointermove", onMove, { passive: true });
        return () => stage.removeEventListener("pointermove", onMove);
    }, [stage, controls, invalidate]);

    useFrame((_, delta) => {
        const r = rig.current;
        // After an idle gap the first delta can be seconds long; never let it skip the glide
        const dt = Math.min(delta, 1 / 30);
        let moving = controls.update(dt);
        if (moving && arrived(controls)) {
            // Snap the last millimetres; this frame's render draws the final pose
            controls.stop();
            controls.update(0);
            moving = false;
        }
        if (Math.abs(camera.fov - r.fov) > 0.01) {
            easing.damp(camera, "fov", r.fov, GLIDE_SMOOTH_TIME * 0.5, dt);
            camera.updateProjectionMatrix();
            moving = true;
        }
        if (moving) {
            invalidate();
            // Drop to the tier's moving DPR during station glides (RoomCanvas reads performance.current)
            if (r.gliding) get().performance.regress();
        } else r.gliding = false;
        if (moving !== r.moving) {
            r.moving = moving;
            setContinuous("camera", moving);
        }
    }, -1);

    useEffect(() => () => setContinuous("camera", false), []);

    return null;
}
