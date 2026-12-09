#!/usr/bin/env node
// Writes local-assets/room/blender/export/room-spec.json: the room's numbers for the Blender
// build (phase 2 of docs/head-and-shoulders-plan.md), in three.js space (metres, Y-up, the
// site's own frame) and the same converted to Blender's Z-up (what the glTF importer does:
// blender = (x, -z, y)).
//
//   node scripts/room/bake/write-spec.mts [--report local-assets/room/blender/export/room-export.report.json]
//
// Positions and sizes come from src/lib/room/stations.ts (imported directly) and from the
// literals in scene/Lights.tsx, Shell.tsx, AccessoryWall.tsx, GarmentBay.tsx and CrtTv.tsx,
// which are checked against those files first: if any literal has changed there, this stops
// and says which, rather than writing a stale spec.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as S from "../../../src/lib/room/stations.ts";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "../../..");
const argv = process.argv.slice(2);
const reportPath = argv.includes("--report") ? argv[argv.indexOf("--report") + 1] : join(repo, "local-assets/room/blender/export/room-export.report.json");
const outPath = argv.includes("--out") ? argv[argv.indexOf("--out") + 1] : join(repo, "local-assets/room/blender/export/room-spec.json");

type V3 = readonly [number, number, number];

// ── Literals from the scene files, checked against the source ──────────────────
const CHECKS: Array<[string, string]> = [
    ["src/components/room/scene/Lights.tsx", '{ centre: [3.0, 2.9, 0.6], axis: "z", channel: 0 }, // over the crate'],
    ["src/components/room/scene/Lights.tsx", '{ centre: [0, 2.9, -2.45], axis: "x", channel: 0 }, // over the stereo'],
    ["src/components/room/scene/Lights.tsx", '{ centre: [-3.0, 2.9, -1.3], axis: "z", channel: 1 }, // over the rack: the one that\'s going'],
    ["src/components/room/scene/Lights.tsx", '{ centre: [-3.15, 2.9, 1.25], axis: "x", channel: 0 }, // over the counter'],
    ["src/components/room/scene/Lights.tsx", '{ centre: [1.3, 2.9, 2.4], axis: "x", channel: 0 }, // inside the shutter'],
    ["src/components/room/scene/Lights.tsx", "export const TUBE_LENGTH = 1.22;"],
    ["src/components/room/scene/Lights.tsx", "export const TUBE_SPACING = 0.035;"],
    ["src/components/room/scene/Lights.tsx", "new CylinderGeometry(0.0135, 0.0135, TUBE_LENGTH, 10, 1, true)"],
    ["src/components/room/scene/Lights.tsx", "export const TUBE_COLOR = new Color(0.82, 0.94, 1.0);"],
    ["src/components/room/scene/Lights.tsx", "export const BULB_COLOR = new Color(1.0, 0.66, 0.36);"],
    ["src/components/room/scene/Lights.tsx", "export const SCREEN_STILL_TINT = new Color(1.0, 0.74, 0.505);"],
    ["src/components/room/scene/Lights.tsx", "new SphereGeometry(0.048, 16, 12)"],
    ["src/components/room/scene/Lights.tsx", "{ position: [3.0, 2.75, 0.6], color: TUBE_COLOR, intensity: 7, distance: 6, channel: 0 }"],
    ["src/components/room/scene/Lights.tsx", "color: BULB_COLOR, intensity: 3.5, distance: 4.5, channel: 2 }"],
    ["src/components/room/scene/Lights.tsx", "{ position: SCREEN_LIGHT_AT, color: SCREEN_STILL_TINT, intensity: 1.2, distance: 4, channel: 3 }"],
    ["src/components/room/scene/Lights.tsx", '<hemisphereLight args={["#d6e2ef", "#4a3a2c", pointCount ? 1.15 : 2.4]} />'],
    ["src/components/room/scene/Lights.tsx", "scene.environmentIntensity = 0.32;"],
    ["src/components/room/scene/Shell.tsx", "intensity: fixture.channel === 1 ? 0.34 : 0.42,"],
    ["src/components/room/scene/Shell.tsx", "samples.push({ position: new Vector3(...PENDANT_BULB), color: BULB_COLOR, intensity: 0.8, radius: 1.15, inside: true });"],
    ["src/components/room/scene/Shell.tsx", "samples.push({ position: new Vector3(...SCREEN_LIGHT_AT), color: SCREEN_STILL_TINT, intensity: 0.26, radius: 1.2, inside: true });"],
    ["src/components/room/scene/Shell.tsx", "samples.push({ position: new Vector3(-2.5, 4.2, 7.5), color: new Color(1, 0.6, 0.3), intensity: 0.5, radius: 3.2, inside: false });"],
    ["src/components/room/scene/Shell.tsx", "const WALL_THICKNESS = 0.25;"],
    ["src/components/room/scene/AccessoryWall.tsx", "const warm = [1, 0.95, 0.84].map((c) => c * brightness);"],
    ["src/components/room/scene/AccessoryWall.tsx", "strip(width - 0.04, 0.012, 0.01, cx, top - 0.02, z + 0.012);"],
    ["src/components/room/scene/AccessoryWall.tsx", "for (const y of shelves) strip(width - 0.12, 0.006, 0.006, cx, y - 0.03, z + shelfDepth - 0.014);"],
    ["src/components/room/scene/AccessoryWall.tsx", "for (const x of [xFrom + 0.015, xTo - 0.015]) strip(0.008, height - 0.06, 0.008, x, bottom + height / 2, z + 0.01);"],
    ["src/components/room/scene/GarmentBay.tsx", "const diffuser = new BoxGeometry(0.03, 0.004, length - 0.02);"],
    ["src/components/room/scene/GarmentBay.tsx", "diffuser.translate(ledX - 0.002, RACK_BAY.ledY - 0.0145, middle);"],
    ["src/components/room/materials/garment-props.ts", 'uniforms.uGlowColor = { value: new Color(options.glow ?? "#fff3df").multiplyScalar(1.35) };'],
    ["src/components/room/scene/CrtTv.tsx", "const STATIC_TINT = new Color(0.62, 0.68, 0.8);"],
    ["src/components/room/scene/CameraRig.tsx", "const OVERVIEW_PULLBACK_Z = 5.4;"],
    ["src/components/room/scene/CameraRig.tsx", "const OVERVIEW_HALF_WIDTH = 3.95;"],
    ["src/components/room/scene/CameraRig.tsx", "const OVERVIEW_MAX_FOV = 56;"],
    ["src/components/room/scene/RoomCanvas.tsx", "camera={{ fov: 40, near: 0.05, far: 40,"],
    ["src/components/room/scene/RoomCanvas.tsx", "toneMapping: NeutralToneMapping,"],
];
const stale = CHECKS.filter(([file, text]) => !readFileSync(join(repo, file), "utf8").includes(text));
if (stale.length) {
    console.error("The scene files changed; update write-spec.mts first:\n" + stale.map(([f, t]) => `  ${f}: ${t}`).join("\n"));
    process.exit(1);
}

// ── Conversions ───────────────────────────────────────────────────────────────
const r4 = (x: number) => Math.round(x * 1e4) / 1e4;
const v = (p: V3) => p.map(r4) as unknown as V3;
/** three.js (Y-up) → Blender (Z-up), as the glTF importer converts */
const zup = (p: V3): V3 => v([p[0], -p[2], p[1]]);
const both = (p: V3) => ({ yUp: v(p), zUp: zup(p) });
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const norm = (a: V3): V3 => {
    const l = Math.hypot(a[0], a[1], a[2]) || 1;
    return [a[0] / l, a[1] / l, a[2] / l];
};
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const DEG = Math.PI / 180;

/** Linear sRGB → correlated colour temperature (McCamy), and the sRGB hex of the colour at full strength */
function kelvin(rgb: V3): number {
    const [r, g, b] = rgb;
    const X = 0.4124 * r + 0.3576 * g + 0.1805 * b;
    const Y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const Z = 0.0193 * r + 0.1192 * g + 0.9505 * b;
    const x = X / (X + Y + Z);
    const y = Y / (X + Y + Z);
    const n = (x - 0.332) / (0.1858 - y);
    return Math.round((449 * n ** 3 + 3525 * n ** 2 + 6823.3 * n + 5520.33) / 50) * 50;
}
function hex(rgb: V3): string {
    const m = Math.max(...rgb, 1e-6);
    return "#" + rgb.map((c) => c / Math.max(m, 1)).map((c) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055)).map((c) => Math.round(Math.min(1, Math.max(0, c)) * 255).toString(16).padStart(2, "0")).join("");
}
function colour(rgb: V3) {
    return { linear: v(rgb), srgbHex: hex(rgb), approxKelvin: kelvin(rgb) };
}

/** A Blender camera looking from `position` to `target` (both Y-up): location, rotation, lens */
function camera(position: V3, target: V3, fovDeg: number, width: number, height: number, note: string) {
    const loc = zup(position);
    const tgt = zup(target);
    const f = norm(sub(tgt, loc));
    const right = norm(cross(f, [0, 0, 1]));
    const up = cross(right, f);
    // Columns: X = right, Y = up, Z = −forward
    const m = [
        [right[0], up[0], -f[0]],
        [right[1], up[1], -f[1]],
        [right[2], up[2], -f[2]],
    ];
    const trace = m[0][0] + m[1][1] + m[2][2];
    let q: [number, number, number, number];
    if (trace > 0) {
        const s = 0.5 / Math.sqrt(trace + 1);
        q = [0.25 / s, (m[2][1] - m[1][2]) * s, (m[0][2] - m[2][0]) * s, (m[1][0] - m[0][1]) * s];
    } else if (m[0][0] > m[1][1] && m[0][0] > m[2][2]) {
        const s = 2 * Math.sqrt(1 + m[0][0] - m[1][1] - m[2][2]);
        q = [(m[2][1] - m[1][2]) / s, 0.25 * s, (m[0][1] + m[1][0]) / s, (m[0][2] + m[2][0]) / s];
    } else if (m[1][1] > m[2][2]) {
        const s = 2 * Math.sqrt(1 + m[1][1] - m[0][0] - m[2][2]);
        q = [(m[0][2] - m[2][0]) / s, (m[0][1] + m[1][0]) / s, 0.25 * s, (m[1][2] + m[2][1]) / s];
    } else {
        const s = 2 * Math.sqrt(1 + m[2][2] - m[0][0] - m[1][1]);
        q = [(m[1][0] - m[0][1]) / s, (m[0][2] + m[2][0]) / s, (m[1][2] + m[2][1]) / s, 0.25 * s];
    }
    // Euler XYZ (Blender's default order): R = Rz · Ry · Rx
    const ey = Math.asin(-Math.max(-1, Math.min(1, m[2][0])));
    const ex = Math.atan2(m[2][1], m[2][2]);
    const ez = Math.atan2(m[1][0], m[0][0]);
    return {
        note,
        yUp: { position: v(position), target: v(target), up: [0, 1, 0] },
        zUp: { location: loc, target: tgt, rotationQuaternionWXYZ: q.map(r4), rotationEulerXYZDeg: [ex, ey, ez].map((a) => r4(a / DEG)) },
        verticalFovDeg: r4(fovDeg),
        resolution: [width, height],
        aspect: r4(width / height),
        clip: { start: 0.05, end: 40 },
        blender: { sensor_fit: "VERTICAL", angle_y_rad: Math.round(fovDeg * DEG * 1e6) / 1e6, sensor_height_mm: 24, lens_mm: r4(24 / 2 / Math.tan((fovDeg * DEG) / 2)) },
    };
}

// ── The overview shot as CameraRig builds it on a desktop (overviewShot) ──────────
function overviewDesktop(width: number, height: number) {
    const pose = S.DESKTOP_STATIONS.overview;
    const aspect = width / height;
    const position: V3 = [pose.position[0], pose.position[1], Math.max(pose.position[2], 5.4)];
    const depth = position[2] - S.ANCHORS.crate[2];
    const tanHalfV = 3.95 / depth / Math.max(aspect, 0.5);
    const fov = Math.min(56, Math.max(S.fovFor(false, aspect), (2 * Math.atan(tanHalfV)) / DEG));
    return { position, target: pose.target as V3, fov };
}
const desk = overviewDesktop(1440, 900);
const phoneFov = S.fovFor(true, 390 / 844);

// ── Lights ────────────────────────────────────────────────────────────────────
const TUBE = { length: 1.22, spacing: 0.035, radius: 0.0135 };
const TUBE_COLOR: V3 = [0.82, 0.94, 1.0];
const BULB_COLOR: V3 = [1.0, 0.66, 0.36];
const SCREEN_TINT: V3 = [1.0, 0.74, 0.505];
const SODIUM: V3 = [1, 0.6, 0.3];
const LED_WARM: V3 = [1, 0.95, 0.84];
const BAY_LED: V3 = (() => {
    const c = [0xff, 0xf3, 0xdf].map((x) => x / 255).map((x) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
    return [c[0], c[1], c[2]] as V3;
})();
const FIXTURES = [
    { id: "tube-1-over-crate", centre: [3.0, 2.9, 0.6] as V3, axis: "z", channel: 0 },
    { id: "tube-2-over-stereo", centre: [0, 2.9, -2.45] as V3, axis: "x", channel: 0 },
    { id: "tube-3-over-rack-failing", centre: [-3.0, 2.9, -1.3] as V3, axis: "z", channel: 1 },
    { id: "tube-4-over-counter", centre: [-3.15, 2.9, 1.25] as V3, axis: "x", channel: 0 },
    { id: "tube-5-inside-shutter", centre: [1.3, 2.9, 2.4] as V3, axis: "x", channel: 0 },
];
const DOWN: V3 = [0, -1, 0];
const screenLightAt: V3 = [S.WALL_SCREEN.centre[0], S.WALL_SCREEN.centre[1], S.WALL_SCREEN.glassZ + 0.45];

const AW = S.ACCESSORY_WALL;
const awCx = (AW.xFrom + AW.xTo) / 2;
const awW = AW.xTo - AW.xFrom;
const awH = AW.top - AW.bottom;
const bayLength = S.RACK_BAY.zTo - S.RACK_BAY.zFrom - 0.16;
const bayMiddle = (S.RACK_BAY.zFrom + S.RACK_BAY.zTo) / 2;
const crtCentre = S.crtScreenCentre();
const crtFacing = S.facing(S.CRT.yaw);

const lights = [
    ...FIXTURES.map((f) => ({
        id: f.id,
        kind: "twin-tube fluorescent fixture",
        blenderType: "AREA (RECTANGLE) facing down, or emission on the two tube meshes (light.<id> in the GLB)",
        channel: f.channel === 1 ? 1 : "steady",
        centre: both(f.centre),
        direction: both(DOWN),
        tubes: {
            count: 2,
            length: TUBE.length,
            radius: TUBE.radius,
            axis: { yUp: f.axis, zUp: f.axis === "x" ? "x" : "y" },
            offsetsAcross: [-TUBE.spacing, TUBE.spacing],
        },
        areaSize: f.axis === "x" ? { alongX: TUBE.length, alongZ_yUp: 0.1 } : { alongX: 0.1, alongZ_yUp: TUBE.length },
        housing: { size_yUp: f.axis === "x" ? [TUBE.length + 0.1, 0.05, 0.16] : [0.16, 0.05, TUBE.length + 0.1], centreY: 2.955, colour: "#d9dad5 enamel" },
        colour: colour(TUBE_COLOR),
        relativeIntensity: { shellBake: f.channel === 1 ? 0.34 : 0.42, shellBakeHalfDistance: 1.4, note: "per sample, three samples along the tube; the failing tube is baked dimmer" },
        runtimePointLight: f.id === "tube-1-over-crate" || f.id === "tube-2-over-stereo" ? { position: both([f.centre[0], 2.75, f.centre[2]]), intensity: 7, distance: 6, decay: 2 } : null,
        planSays: "about 4,000 K (the code's TUBE_COLOR is a cooler blue-white)",
    })),
    {
        id: "pendant-bulb",
        kind: "bare bulb on a pull cord over the coffee table",
        blenderType: "POINT (radius ~0.048) at the bulb, or emission on light.pendant-bulb",
        channel: 2,
        centre: both(S.ANCHORS.pendant),
        size: { sphereRadius: 0.048, yScale: 1.25 },
        colour: colour(BULB_COLOR),
        relativeIntensity: { shellBake: 0.8, shellBakeHalfDistance: 1.15 },
        runtimePointLight: { position: both([S.ANCHORS.pendant[0], S.ANCHORS.pendant[1] - 0.06, S.ANCHORS.pendant[2]]), intensity: 3.5, distance: 4.5, decay: 2 },
        planSays: "warm, 2,700 K",
    },
    {
        id: "wall-screen",
        kind: "16:9 wall screen over the stereo (replaced the LOAF neon)",
        blenderType: "AREA (RECTANGLE) 1.4 x 0.7875 m facing into the room, emission = public/room/stereo-screen-still.webp (wallscreen.picture in the GLB)",
        channel: 3,
        centre: both(S.WALL_SCREEN.centre),
        direction: both([0, 0, 1]),
        size: { width: S.WALL_SCREEN.picture.width, height: S.WALL_SCREEN.picture.height },
        emissionPicture: "public/room/stereo-screen-still.webp (568 x 320)",
        colour: { ...colour(SCREEN_TINT), note: "the still's hue, strongest channel 1; its mean linear luminance is 0.0732 (full size)" },
        relativeIntensity: { shellBake: 0.26, shellBakeHalfDistance: 1.2, bakedFrom: both(screenLightAt) },
        runtimePointLight: { position: both(screenLightAt), intensity: 1.2, distance: 4, decay: 2, note: "High only; colour and level follow the clip (0.51-1.14 of the still, 0.93 average)" },
    },
    {
        id: "sodium-street-light",
        kind: "sodium street lamp up the block, outside the shutter",
        blenderType: "POINT or SPOT, outdoors; lights the sidewalk and facade and spills in through the opening",
        channel: "steady",
        centre: both([-2.5, 4.2, 7.5]),
        colour: { ...colour(SODIUM), planSays: "2,000 K" },
        relativeIntensity: { shellBake: 0.5, shellBakeHalfDistance: 3.2, note: "baked only (no runtime light); inside lights reach outdoors only through the opening and vice versa" },
    },
    {
        id: "accessory-led-frame",
        kind: "warm LED strips framing the accessory pegboard and under its two shelf lips",
        blenderType: "emission on accessory.led-strips (or thin AREA lights)",
        channel: "steady",
        strips_yUp: [
            { name: "top", centre: v([awCx, AW.top - 0.02, AW.z + 0.012]), size: v([awW - 0.04, 0.012, 0.01]) },
            ...AW.shelves.map((y, i) => ({ name: `under-shelf-${i + 1}`, centre: v([awCx, y - 0.03, AW.z + AW.shelfDepth - 0.014]), size: v([awW - 0.12, 0.006, 0.006]) })),
            ...[AW.xFrom + 0.015, AW.xTo - 0.015].map((x, i) => ({ name: i ? "right" : "left", centre: v([x, AW.bottom + awH / 2, AW.z + 0.01]), size: v([0.008, awH - 0.06, 0.008]) })),
        ],
        colour: { ...colour(LED_WARM), emissiveScale: 1.7 },
        relativeIntensity: { note: "not in the shell bake; the board's picture had the wash painted in (stripped in the export)" },
        cardKeyLight: both([awCx, AW.top - 0.05, AW.z + 0.55]),
    },
    {
        id: "rack-bay-led-bar",
        kind: "aluminium LED bar over the clothing rack's whitewashed bay, diffuser on its underside",
        blenderType: "emission on rack.led-bar-diffuser (or a thin AREA light facing down)",
        channel: "steady",
        centre: both([S.ROOM.min[0] + S.RACK_BAY.ledOut - 0.002, S.RACK_BAY.ledY - 0.0145, bayMiddle]),
        direction: both(DOWN),
        size_yUp: v([0.03, 0.004, bayLength - 0.02]),
        colour: { ...colour(BAY_LED), emissiveScale: 1.35 },
        relativeIntensity: { note: "not in the shell bake; the bay's picture had its wash painted in (stripped in the export)" },
        clothKeyLight: both([-3.0, 2.75, S.RACK_RAIL.bayZ + 0.4]),
    },
    {
        id: "crt-spill",
        kind: "the CRT's screen: soft static at the overview, the idle loop at the TV station; not a light channel, only a small spill",
        blenderType: "emission on crt.screen at low strength",
        channel: "steady",
        centre: both(crtCentre),
        direction: both(crtFacing),
        size: { width: S.CRT.screen.width, height: S.CRT.screen.height },
        colour: { ...colour([0.62, 0.68, 0.8]), note: "STATIC_TINT, the floor spill's colour" },
    },
];

// ── Screens ───────────────────────────────────────────────────────────────────
const ws = S.WALL_SCREEN;
const wsCorners: V3[] = [
    [ws.centre[0] - ws.picture.width / 2, ws.centre[1] + ws.picture.height / 2, ws.glassZ],
    [ws.centre[0] + ws.picture.width / 2, ws.centre[1] + ws.picture.height / 2, ws.glassZ],
    [ws.centre[0] + ws.picture.width / 2, ws.centre[1] - ws.picture.height / 2, ws.glassZ],
    [ws.centre[0] - ws.picture.width / 2, ws.centre[1] - ws.picture.height / 2, ws.glassZ],
];

// ── Poster layout ─────────────────────────────────────────────────────────────
const posters = JSON.parse(readFileSync(join(repo, "art/posters-layout.json"), "utf8"));

const report = existsSync(reportPath) ? JSON.parse(readFileSync(reportPath, "utf8")) : null;

const spec = {
    about:
        "The room as the site builds it today (Next.js + R3F), for the Blender bake (plan phase 2). Units metres. yUp = three.js/site frame (+y up, shutter at +z, back wall at -z); zUp = Blender after the glTF importer: (x, y, z)_three -> (x, -z, y)_blender.",
    generatedBy: "scripts/room/bake/write-spec.mts",
    generatedAt: new Date().toISOString(),
    files: {
        glb: "local-assets/room/blender/export/room-export.glb",
        report: "local-assets/room/blender/export/room-export.report.json",
    },
    axes: { yUpToZUp: "(x, y, z) -> (x, -z, y)", frontOfRoom: { yUp: "+z (the shutter)", zUp: "-y" }, backWall: { yUp: "z = -3.5", zUp: "y = +3.5" } },
    room: {
        size: { width: S.ROOM.width, depth: S.ROOM.depth, height: S.ROOM.height },
        bounds: { yUp: { min: S.ROOM.min, max: S.ROOM.max }, zUp: { min: zup([S.ROOM.min[0], S.ROOM.min[1], S.ROOM.max[2]]), max: zup([S.ROOM.max[0], S.ROOM.max[1], S.ROOM.min[2]]) } },
        wallThickness: 0.25,
        shutterOpening: { centre: both(S.ROOM.shutter.centre), width: S.ROOM.shutter.width, height: S.ROOM.shutter.height, top: S.ROOM.shutter.centre[1] + S.ROOM.shutter.height / 2 },
        outside: { sidewalk_yUp: { x: [-6, 6], z: [S.ROOM.max[2], 8] }, facade_yUp: { z: S.ROOM.max[2] + 0.25, x: [-6, 6], y: [0, 4] } },
        wallFinish: { dado: "dark wainscot #4f524b below 1.02 m", camoBand: "full-strength tiger camo 1.02-1.2 m", upper: "cream #dedad1 painted brick with a 24% camo wash", facade: "#7d746c" },
        frontWallCutAway: "the site hides the front wall/facade/shutter only when the camera is outside (z > 3.5) AND above y 2.55; neither overview pose does",
        counter: S.COUNTER,
        anchors: Object.fromEntries(Object.entries(S.ANCHORS).filter(([, p]) => Array.isArray(p)).map(([k, p]) => [k, both(p as V3)])),
    },
    lights,
    lightChannels: {
        steady: "tubes 1, 2, 4, 5, the sodium lamp, the LED strips and bar, the CRT spill",
        "1": { id: "tube-3-over-rack-failing", flicker: "in 75% of 7 s windows: three dips to 0.38 of full, 0.4 s apart (2.5 Hz), each 0.14 s, then a 0.5 s warm-up from 0.72; never below a third (WCAG 2.3.1)" },
        "2": { id: "pendant-bulb", flicker: "a +-3% / +-1.8% wobble (0.6 and 1.7 Hz); in half of 11 s windows one 0.16 s dip to 0.7" },
        "3": { id: "wall-screen", flicker: "no flicker: colour and level follow the clip on screen (screenGlow), 0.45-1.6 clamp" },
        bakePlan: "plan 3.2 step 5: one steady layer plus one layer per flicker channel; the neon and CRT channels of the plan are gone (neon -> wall screen; CRT is a spill only)",
    },
    runtimeOnly: {
        note: "fill lights the site adds for its real-time props; in Blender the path tracer's own bounce replaces them. Do not add them.",
        hemisphere: { sky: "#d6e2ef", ground: "#4a3a2c", intensity: 1.15 },
        environment: { kind: "three RoomEnvironment through PMREM", intensity: 0.32 },
        fakeLightNotExported: ["Lights.tsx glow quads (floor and ceiling pools, tube halos, bulb halo, the screen's wall halo and floor pool)", "Shell.tsx light baked into vertex colours (walls, floor, ceiling, posters, props)", "contact-shadow quads", "additive sheens and the CRT floor spill quad", "the light painted into the rack bay's and the pegboard's pictures"],
        toneMapping: "Khronos PBR Neutral (NeutralToneMapping), exposure 1, sRGB output: use Blender's 'Khronos PBR Neutral' view transform to compare like with like",
        filmLook: "High desktop runs the film look by default (materials/postfx.ts): bloom 1.1 over 1.04, split tone (shadows deep green, highlights warm tungsten), vignette 0.26, grain 0.026. Plan 3.4 wants the grade rebuilt from the Blender still with teal-leaning shadows and warm highlights. Render look-dev neutral and grade as a separate variant.",
    },
    cameras: {
        desktopOverview: {
            ...camera(desk.position, desk.target, desk.fov, 1440, 900, "what CameraRig actually shows at 1440 x 900: DESKTOP_STATIONS.overview pulled back to z 5.4 (outside, looking in through the shutter) and widened so the crate stays in frame"),
            stationPose: { position: S.DESKTOP_STATIONS.overview.position, target: S.DESKTOP_STATIONS.overview.target, fovDeg: 40, note: "the raw pose in stations.ts (z 4.6, FOV 40) before overviewShot; not what a 16:10 screen sees" },
            widening: "fov = clamp(2 atan(3.95 / (z - 0.6) / aspect), 40, 56) deg, z = max(4.6, 5.4)",
            liveCheck: report ? { camera: report.camera, viewport: report.viewport } : null,
        },
        phoneOverview: camera(S.PHONE_MAP_POSE.position, S.PHONE_MAP_POSE.target, phoneFov, 390, 844, "PHONE_MAP_POSE on a 390 x 844 portrait phone: fovFor(true, 390/844) = 55"),
        stations: Object.fromEntries(
            (["stereo", "crate", "table", "shelf", "tv", "dvd", "rack", "accessories", "entrance"] as const).map((id) => [id, camera(S.DESKTOP_STATIONS[id].position, S.DESKTOP_STATIONS[id].target, S.fovFor(false, 1440 / 900), 1440, 900, `DESKTOP_STATIONS.${id} (focal offsets: ${S.STATION_FOCAL_X[id as keyof typeof S.STATION_FOCAL_X] ?? 0} m along camera x)`)])
        ),
    },
    screens: {
        wallScreen: {
            picture: { width: ws.picture.width, height: ws.picture.height, centre: both(ws.centre), cornersTL_TR_BR_BL: { yUp: wsCorners.map(v), zUp: wsCorners.map(zup) }, facing: both([0, 0, 1]) },
            bounds_yUp: S.wallScreenBounds(),
            glassZ_yUp: ws.glassZ,
            standoff: ws.standoff,
        },
        crt: {
            picture: { width: S.CRT.screen.width, height: S.CRT.screen.height, centre: both(crtCentre), cornersTL_TR_BR_BL: { yUp: S.crtScreenCorners().map(v), zUp: S.crtScreenCorners().map(zup) }, facing: both(crtFacing), bulge: S.CRT.screen.bulge, cornerRadius: S.CRT.screen.cornerRadius },
            set: { base: both(S.CRT.base), yawDeg: r4(S.CRT.yaw / DEG), shellSize: S.CRT.size, standTop: S.CRT.standTop },
            showsAtOverview: "soft static (mode 1); exported as a static still (crt.screen emissive)",
        },
    },
    posters: {
        note: posters.note,
        atlas: posters.atlas,
        placements: posters.placements.length,
        keepClear: posters.keepClear,
        zones: posters.zones,
        malcolmX: "the owner's Malcolm X poster and the framed Black Panther Party collage hang either side of the wall screen (zones back-hero-l / back-screen-l and back-hero-r / back-screen-r)",
    },
    reserved: {
        arcadeCabinet: {
            source: "plan 3.10 and posters keepClear 'arcade-cabinet': back wall x 1.3-2.8, between the right speaker and the TV",
            size: { width: 0.66, depth: 0.8, height: 1.78 },
            proposedStandIn: { centre: both([2.05, 0.89, -3.02]), yawDeg: -12, note: "a shadow-casting box for the first bake (plan 3.2 step 10); turned ~12 deg toward the couch. Not in the GLB (the GLB is the room as it is)" },
        },
        graffitiWall: { source: "posters keepClear 'graffiti-wall'", wall: "right (x = 4.5, faces -x)", zRange_yUp: [1.15, 3.35], yRange: [0, 3.2], paintable: "about 2.0 x 1.9 m from 0.8 m up; plain painted brick until then" },
    },
    exportSummary: report
        ? {
              nodes: report.nodes.length,
              triangles: report.totalTris,
              glbBytes: report.glbBytes,
              emitters: report.nodes.filter((n: { emitter?: boolean }) => n.emitter).map((n: { name: string }) => n.name),
              vertexColoursKept: report.nodes.filter((n: { vertexColors: boolean }) => n.vertexColors).map((n: { name: string; albedo?: string }) => `${n.name} (${n.albedo})`),
              soldItems: report.nodes.filter((n: { sold?: boolean }) => n.sold).map((n: { name: string }) => n.name),
              excluded: report.excluded,
          }
        : null,
};

writeFileSync(outPath, JSON.stringify(spec, null, 1));
console.log(`wrote ${outPath}`);
console.log("desktop overview:", JSON.stringify(spec.cameras.desktopOverview.zUp), "fov", spec.cameras.desktopOverview.verticalFovDeg);
console.log("kelvin: tube", kelvin(TUBE_COLOR), "bulb", kelvin(BULB_COLOR), "screen", kelvin(SCREEN_TINT), "sodium", kelvin(SODIUM), "led", kelvin(LED_WARM), "bay", kelvin(BAY_LED));
