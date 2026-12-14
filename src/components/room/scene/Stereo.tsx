"use client";
"use no memo";

import { useEffect, useState } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import {
    AdditiveBlending,
    BoxGeometry,
    BufferAttribute,
    BufferGeometry,
    CanvasTexture,
    CatmullRomCurve3,
    CircleGeometry,
    Color,
    CylinderGeometry,
    DoubleSide,
    Euler,
    Group,
    InstancedMesh,
    LatheGeometry,
    LinearFilter,
    LinearMipmapLinearFilter,
    Matrix4,
    Mesh,
    MeshBasicMaterial,
    MeshMatcapMaterial,
    Object3D,
    PlaneGeometry,
    Quaternion,
    RepeatWrapping,
    SRGBColorSpace,
    TorusGeometry,
    TubeGeometry,
    Vector2,
    Vector3,
    type Camera,
    type Texture,
} from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { withoutUnfeatured } from "@/lib/credits";
import { tracksFor, type CrateItem, type RoomTrack } from "@/lib/room/catalog";
import { damp, settled } from "@/lib/room/crate-math";
import { ANCHORS, inspectAnchor, type Vec3 } from "@/lib/room/stations";
import { roomTextureSizes, type RoomTextureSizes } from "@/lib/room/texture-sizes";
import { TIER_BUDGETS } from "@/lib/room/tier";
import { pause, playTrack } from "../player-bridge";
import { playRoomSfx, selectAmbientOn, selectBaked, useRoomStore, type RoomState } from "../store";
import { createLcd, type LcdDisplay } from "../textures/lcd-canvas";
import { Hotspot } from "./Hotspot";

/*
 * The stereo: a silver 2000s mini system (3-disc changer, VFD display, chrome knobs, twin
 * tape decks) on the shell's cabinet against the back wall, between two tall silver speakers.
 * Our own LOAF badge; no real brand's trade dress.
 *
 * It is a skin on the global MusicPlayer: every control goes through the store and
 * player-bridge by track id, and the display mirrors store.player.
 *
 * Draw calls are kept to about ten: static parts are merged per material (satin and chrome
 * matcaps with vertex colours, so the stereo looks lit on every tier without real lights),
 * the cones, trays and discs are instanced, and all print sits in one decal atlas.
 */

// ── Dimensions (metres; the unit's front faces +z, into the room) ─────────────

const UNIT_X = ANCHORS.stereoUnit[0];
/** The stand's top: the unit's base */
const BASE_Y = ANCHORS.stereoUnit[1];
const UNIT_Z = ANCHORS.stereoUnit[2];
const UNIT_W = ANCHORS.stereoUnitWidth;
const UNIT_H = 0.36;
const UNIT_D = 0.3;
/** The front of the face plate; controls and print sit on it */
const FACE_Z = UNIT_Z + UNIT_D / 2 + 0.004;

const TRAY_X = [-0.19, 0, 0.19] as const;
const TRAY_Y = 0.33;
const TRAY_TRAVEL = 0.14;
/** Low only: how far the camera can be (metres) and a disc in an open drawer still be drawn */
const DISC_SIGHT = 6;
/** Where a disc sits in an open tray, relative to the tray front */
const TRAY_WELL_Z = -0.072;

const LCD_Y = 0.215;
const LCD_W = 0.31;
const LCD_H = 0.0775;
const KNOB_Y = LCD_Y;
const VOLUME = { x: 0.232, r: 0.042 };
const BASS = { x: -0.232, r: 0.034 };
const TRANSPORT_Y = 0.128;
const DISC_BUTTON_Y = 0.3;

const SPEAKER = { w: 0.38, h: 1.12, d: 0.34, plinth: 0.03 };
const SPEAKER_X = [ANCHORS.speakerLeft[0], ANCHORS.speakerRight[0]] as const;
const SPEAKER_Z = ANCHORS.speakerLeft[2];
/** The front of the speakers' silver baffles */
const SPK_FACE_Z = SPEAKER_Z + SPEAKER.d / 2 + 0.011;
const WOOFER = { y: 0.47, r: 0.142 };
const MID = { y: 0.82, r: 0.088 };
const TWEETER_Y = 1.0;
const PORT_Y = 0.17;


// Colours (sRGB hex; vertex colours multiply the matcaps)
const SILVER = "#c3c7cc";
const SILVER_LIGHT = "#dde0e4";
const GRAPHITE = "#2a2c30";
const BLACK = "#0a0b0c";
const RUBBER = "#1b1c1e";
const CHROME = "#ffffff";

/** Fake music: a steady 92 BPM pulse the cones and spectrum ride */
const BPM = 92;
const EQ_BANDS = 14;

// ── Controls ──────────────────────────────────────────────────────────────────

interface ControlSpec {
    id: string;
    label: string;
    /** Centre on the unit's face, relative to (UNIT_X, BASE_Y) */
    x: number;
    y: number;
    w: number;
    h: number;
    act: () => void;
}

function get(): RoomState {
    return useRoomStore.getState();
}

/** The crate item and its songs for what the player is on now */
function nowPlaying(state: RoomState): { item: CrateItem | undefined; songs: RoomTrack[] } {
    const album = state.player.album;
    if (!album) return { item: undefined, songs: [] };
    const item = state.items.find((entry) => entry.albumName === album);
    return { item, songs: item ? tracksFor(item, state.tracks) : state.tracks.filter((track) => track.album === album) };
}

/** The crate item loaded in changer slot `slot` (0–2) */
function itemInSlot(state: RoomState, slot: number): CrateItem | undefined {
    const name = state.discs[slot];
    return name ? state.items.find((item) => (item.albumName ?? item.title) === name) : undefined;
}

/**
 * The stereo's transport, shared by the 3D buttons and the DOM StereoPanel. Everything goes
 * through the store (which plays by track id) or player-bridge.
 */
export const stereoControls = {
    togglePlay(): void {
        const state = get();
        if (state.player.isPlaying) {
            pause();
            return;
        }
        // Playing the current id again resumes it
        if (state.player.trackId) {
            playTrack(state.player.trackId);
            return;
        }
        const next = itemInSlot(state, 0) ?? state.items.find((item) => tracksFor(item, state.tracks).length > 0);
        if (next) state.playItem(next.slug);
    },
    stop(): void {
        if (get().player.isPlaying) pause();
    },
    /** Previous or next song within the album, wrapping */
    skip(direction: 1 | -1): void {
        const state = get();
        const { item, songs } = nowPlaying(state);
        if (songs.length === 0) return;
        const index = songs.findIndex((song) => song.id === state.player.trackId);
        const target = index < 0 ? songs[0] : songs[(index + direction + songs.length) % songs.length];
        if (item) state.playItem(item.slug, { trackId: target.id, flyDisc: false });
        else playTrack(target.id);
    },
    toggleTray(): void {
        const state = get();
        state.setTrayOpen(!state.trayOpen);
        playRoomSfx("clunk");
    },
    /** Play the album in changer slot 0–2 (or pause/resume it if it's the one playing) */
    playDisc(slot: number): void {
        const state = get();
        const item = itemInSlot(state, slot);
        if (!item) return;
        if (item.albumName === state.player.album) {
            stereoControls.togglePlay();
            return;
        }
        playRoomSfx("clunk");
        state.playItem(item.slug, { flyDisc: false });
    },
};

const CONTROLS: ControlSpec[] = [
    { id: "stereo:prev", label: "Previous track", x: -0.12, y: TRANSPORT_Y, w: 0.04, h: 0.014, act: () => stereoControls.skip(-1) },
    { id: "stereo:play", label: "Play / pause", x: -0.06, y: TRANSPORT_Y, w: 0.04, h: 0.014, act: () => stereoControls.togglePlay() },
    { id: "stereo:stop", label: "Stop", x: 0, y: TRANSPORT_Y, w: 0.04, h: 0.014, act: () => stereoControls.stop() },
    { id: "stereo:next", label: "Next track", x: 0.06, y: TRANSPORT_Y, w: 0.04, h: 0.014, act: () => stereoControls.skip(1) },
    { id: "stereo:open", label: "Open / close", x: 0.12, y: TRANSPORT_Y, w: 0.04, h: 0.014, act: () => stereoControls.toggleTray() },
    ...TRAY_X.map(
        (x, slot): ControlSpec => ({
            id: `stereo:disc${slot + 1}`,
            label: `Disc ${slot + 1}`,
            x: x + 0.052,
            y: DISC_BUTTON_Y,
            w: 0.026,
            h: 0.009,
            act: () => stereoControls.playDisc(slot),
        })
    ),
];

const CONTROL_BY_ID = new Map(CONTROLS.map((control) => [control.id, control]));

/** What the display says: album, track number and title, artist; credits tidied like the rest of the site */
function lcdText(state: RoomState): { text: string; disc: number | null; track: number | null } {
    const { player } = state;
    if (!player.trackId || !player.title) return { text: "", disc: state.discs.length ? 1 : null, track: null };
    const { item, songs } = nowPlaying(state);
    const shown = withoutUnfeatured({ title: player.title, artist: player.artist ?? "" });
    const index = songs.findIndex((song) => song.id === player.trackId);
    const track = index >= 0 ? index + 1 : null;
    const slot = player.album ? state.discs.indexOf(player.album) : -1;
    const title = `${track ? `${String(track).padStart(2, "0")} ` : ""}${shown.title}`;
    const text = [item?.title ?? player.album, title, shown.artist].filter(Boolean).join("  ·  ");
    return { text, disc: slot >= 0 ? slot + 1 : null, track };
}

// ── Canvas textures ───────────────────────────────────────────────────────────

function canvas2d(width: number, height: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D | null } {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    return { canvas, ctx: canvas.getContext("2d") };
}

function srgbTexture(canvas: HTMLCanvasElement, mipmaps = true): CanvasTexture {
    const texture = new CanvasTexture(canvas);
    texture.colorSpace = SRGBColorSpace;
    texture.generateMipmaps = mipmaps;
    texture.minFilter = mipmaps ? LinearMipmapLinearFilter : LinearFilter;
    return texture;
}

/**
 * A matcap: what a sphere of the material looks like in this room. Top is the warm ceiling
 * light, the bottom the concrete floor's bounce.
 */
function matcap(kind: "chrome" | "satin"): CanvasTexture {
    const size = 256;
    const { canvas, ctx } = canvas2d(size, size);
    if (ctx) {
        const r = size / 2;
        ctx.fillStyle = kind === "chrome" ? "#3a3632" : "#5d5a57";
        ctx.fillRect(0, 0, size, size);
        ctx.save();
        ctx.beginPath();
        ctx.arc(r, r, r, 0, Math.PI * 2);
        ctx.clip();
        if (kind === "chrome") {
            // A mirror: bright ceiling, a dark horizon, warm floor
            const sky = ctx.createLinearGradient(0, 0, 0, size);
            sky.addColorStop(0, "#fffaf1");
            sky.addColorStop(0.3, "#e4e1dc");
            sky.addColorStop(0.46, "#9a9ea4");
            sky.addColorStop(0.53, "#24262a");
            sky.addColorStop(0.62, "#6b5b4b");
            sky.addColorStop(1, "#231b15");
            ctx.fillStyle = sky;
            ctx.fillRect(0, 0, size, size);
            const spots: Array<[number, number, number, number]> = [
                [0.36, 0.22, 0.16, 0.95],
                [0.7, 0.3, 0.08, 0.7],
                [0.52, 0.12, 0.05, 0.8],
            ];
            for (const [x, y, radius, alpha] of spots) {
                const spot = ctx.createRadialGradient(x * size, y * size, 0, x * size, y * size, radius * size);
                spot.addColorStop(0, `rgba(255, 252, 244, ${alpha})`);
                spot.addColorStop(1, "rgba(255, 252, 244, 0)");
                ctx.fillStyle = spot;
                ctx.fillRect(0, 0, size, size);
            }
            // A cool kiss of the display's cyan from below
            const cyan = ctx.createRadialGradient(r, size * 0.78, 0, r, size * 0.78, size * 0.3);
            cyan.addColorStop(0, "rgba(80, 230, 220, 0.18)");
            cyan.addColorStop(1, "rgba(80, 230, 220, 0)");
            ctx.fillStyle = cyan;
            ctx.fillRect(0, 0, size, size);
        } else {
            // Brushed satin: a broad soft highlight up and to the left
            const body = ctx.createRadialGradient(size * 0.4, size * 0.3, 0, r, r, r * 1.05);
            body.addColorStop(0, "#ffffff");
            body.addColorStop(0.35, "#e2e1de");
            body.addColorStop(0.72, "#a19e9a");
            body.addColorStop(1, "#5a5652");
            ctx.fillStyle = body;
            ctx.fillRect(0, 0, size, size);
            const floor = ctx.createLinearGradient(0, size * 0.55, 0, size);
            floor.addColorStop(0, "rgba(96, 66, 40, 0)");
            floor.addColorStop(1, "rgba(96, 66, 40, 0.32)");
            ctx.fillStyle = floor;
            ctx.fillRect(0, 0, size, size);
        }
        // Edges fall off a little, which reads as a curved, lit surface
        const rim = ctx.createRadialGradient(r, r, r * 0.7, r, r, r);
        rim.addColorStop(0, "rgba(0, 0, 0, 0)");
        rim.addColorStop(1, `rgba(0, 0, 0, ${kind === "chrome" ? 0.18 : 0.28})`);
        ctx.fillStyle = rim;
        ctx.fillRect(0, 0, size, size);
        ctx.restore();
    }
    return srgbTexture(canvas, false);
}

/** Fine horizontal brushing, multiplied over the satin parts */
function brushedTexture(): CanvasTexture {
    const size = 256;
    const { canvas, ctx } = canvas2d(size, size);
    if (ctx) {
        ctx.fillStyle = "#ececec";
        ctx.fillRect(0, 0, size, size);
        // Seeded so the brushing is the same every visit
        let seed = 7;
        const random = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
        for (let i = 0; i < 900; i += 1) {
            const y = random() * size;
            const shade = random() > 0.5 ? 255 : 0;
            ctx.fillStyle = `rgba(${shade}, ${shade}, ${shade}, ${0.025 + random() * 0.05})`;
            ctx.fillRect(random() * size - 40, y, 30 + random() * 220, 0.6 + random() * 0.8);
        }
    }
    const texture = srgbTexture(canvas);
    texture.wrapS = texture.wrapT = RepeatWrapping;
    return texture;
}

/** A disc's readable side: silver, the rainbow sheen, the clear hub, the hole */
function discTexture(): CanvasTexture {
    const size = 256;
    const r = size / 2;
    const { canvas, ctx } = canvas2d(size, size);
    if (ctx) {
        const silver = ctx.createRadialGradient(r, r, r * 0.3, r, r, r);
        silver.addColorStop(0, "#eef0f2");
        silver.addColorStop(1, "#b4b8be");
        ctx.fillStyle = silver;
        ctx.beginPath();
        ctx.arc(r, r, r - 1, 0, Math.PI * 2);
        ctx.fill();
        if ("createConicGradient" in ctx) {
            const sheen = ctx.createConicGradient(0.6, r, r);
            const hues = ["255,60,160", "60,140,255", "60,255,200", "255,240,80", "255,120,60", "255,60,160"];
            hues.forEach((rgb, index) => sheen.addColorStop(index / (hues.length - 1), `rgba(${rgb},0.32)`));
            ctx.fillStyle = sheen;
            ctx.beginPath();
            ctx.arc(r, r, r - 1, 0, Math.PI * 2);
            ctx.arc(r, r, r * 0.36, 0, Math.PI * 2, true);
            ctx.fill();
        }
        ctx.strokeStyle = "rgba(60, 64, 70, 0.08)";
        for (let ring = r * 0.4; ring < r - 2; ring += 3) {
            ctx.beginPath();
            ctx.arc(r, r, ring, 0, Math.PI * 2);
            ctx.stroke();
        }
        // The clear plastic hub and its stacking ring
        ctx.fillStyle = "rgba(225, 232, 238, 0.95)";
        ctx.beginPath();
        ctx.arc(r, r, r * 0.33, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = "rgba(120, 128, 136, 0.5)";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(r, r, r * 0.22, 0, Math.PI * 2);
        ctx.stroke();
        ctx.globalCompositeOperation = "destination-out";
        ctx.beginPath();
        ctx.arc(r, r, r * 0.125, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalCompositeOperation = "source-over";
    }
    return srgbTexture(canvas);
}

/** Soft contact shadow, white so the material's colour (black) and opacity decide it */
function shadowTexture(): CanvasTexture {
    const size = 128;
    const { canvas, ctx } = canvas2d(size, size);
    if (ctx) {
        const blob = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
        blob.addColorStop(0, "rgba(255,255,255,0.75)");
        blob.addColorStop(0.55, "rgba(255,255,255,0.4)");
        blob.addColorStop(1, "rgba(255,255,255,0)");
        ctx.fillStyle = blob;
        ctx.fillRect(0, 0, size, size);
    }
    return srgbTexture(canvas, false);
}

/** UV rectangle in a texture, 0…1 with v up */
interface UvRect {
    u: number;
    v: number;
    w: number;
    h: number;
}

/** Glow shapes for the additive layer: a ring (knobs), a dot (LEDs), an outline (display, hover) */
const GLOW_RECTS: Record<"ring" | "dot" | "frame", UvRect> = {
    ring: { u: 0, v: 0, w: 0.5, h: 1 },
    dot: { u: 0.5, v: 0.5, w: 0.25, h: 0.5 },
    frame: { u: 0.5, v: 0, w: 0.5, h: 0.5 },
};

function glowTexture(): CanvasTexture {
    const { canvas, ctx } = canvas2d(256, 128);
    if (ctx) {
        const ring = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
        ring.addColorStop(0, "rgba(255,255,255,0)");
        ring.addColorStop(0.64, "rgba(255,255,255,0)");
        ring.addColorStop(0.8, "rgba(255,255,255,1)");
        ring.addColorStop(0.88, "rgba(255,255,255,0.45)");
        ring.addColorStop(1, "rgba(255,255,255,0)");
        ctx.fillStyle = ring;
        ctx.fillRect(0, 0, 128, 128);
        const dot = ctx.createRadialGradient(160, 32, 0, 160, 32, 32);
        dot.addColorStop(0, "rgba(255,255,255,1)");
        dot.addColorStop(0.25, "rgba(255,255,255,0.8)");
        dot.addColorStop(1, "rgba(255,255,255,0)");
        ctx.fillStyle = dot;
        ctx.fillRect(128, 0, 64, 64);
        // Frame: v 0…0.5 is the canvas's lower half
        ctx.save();
        ctx.beginPath();
        ctx.rect(128, 64, 128, 64);
        ctx.clip();
        ctx.shadowColor = "rgba(255,255,255,1)";
        ctx.shadowBlur = 7;
        ctx.strokeStyle = "rgba(255,255,255,0.9)";
        ctx.lineWidth = 2.5;
        ctx.strokeRect(128 + 10, 64 + 10, 128 - 20, 64 - 20);
        ctx.restore();
    }
    return srgbTexture(canvas, false);
}

// ── Print (decal atlas) ───────────────────────────────────────────────────────

const INK = "#2a2c30";
const INK_LIGHT = "#c9cdd3";

interface DecalSpec {
    w: number;
    h: number;
    draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void;
}

function fontFamily(variable: string, fallback: string): string {
    const value = getComputedStyle(document.documentElement).getPropertyValue(variable).trim();
    return value ? `${value}, ${fallback}` : fallback;
}

function printText(ctx: CanvasRenderingContext2D, text: string, w: number, h: number, colour: string, family: string, weight = 600): void {
    ctx.fillStyle = colour;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    let size = h * 0.78;
    ctx.font = `${weight} ${size}px ${family}`;
    const width = ctx.measureText(text).width;
    if (width > w * 0.96) {
        size *= (w * 0.96) / width;
        ctx.font = `${weight} ${size}px ${family}`;
    }
    ctx.fillText(text, w / 2, h / 2 + size * 0.04);
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
}

type Glyph = "prev" | "play" | "stop" | "next" | "open";

function drawGlyph(ctx: CanvasRenderingContext2D, glyph: Glyph, w: number, h: number): void {
    const s = h * 0.62;
    const cx = w / 2;
    const cy = h / 2;
    ctx.fillStyle = INK;
    const tri = (x: number, dir: 1 | -1, size: number) => {
        ctx.beginPath();
        ctx.moveTo(x, cy - size / 2);
        ctx.lineTo(x + dir * size * 0.85, cy);
        ctx.lineTo(x, cy + size / 2);
        ctx.closePath();
        ctx.fill();
    };
    if (glyph === "play") {
        tri(cx - s * 0.95, 1, s);
        ctx.fillRect(cx + s * 0.1, cy - s / 2, s * 0.22, s);
        ctx.fillRect(cx + s * 0.45, cy - s / 2, s * 0.22, s);
    } else if (glyph === "stop") {
        ctx.fillRect(cx - s * 0.4, cy - s * 0.4, s * 0.8, s * 0.8);
    } else if (glyph === "next") {
        tri(cx - s * 0.9, 1, s);
        tri(cx - s * 0.1, 1, s);
        ctx.fillRect(cx + s * 0.68, cy - s / 2, s * 0.16, s);
    } else if (glyph === "prev") {
        tri(cx + s * 0.9, -1, s);
        tri(cx + s * 0.1, -1, s);
        ctx.fillRect(cx - s * 0.84, cy - s / 2, s * 0.16, s);
    } else {
        ctx.beginPath();
        ctx.moveTo(cx - s * 0.5, cy + s * 0.12);
        ctx.lineTo(cx, cy - s * 0.48);
        ctx.lineTo(cx + s * 0.5, cy + s * 0.12);
        ctx.closePath();
        ctx.fill();
        ctx.fillRect(cx - s * 0.5, cy + s * 0.28, s, s * 0.18);
    }
}

/** Tick marks around a knob, over the 270° a pot turns */
function drawTicks(ctx: CanvasRenderingContext2D, w: number, h: number, ticks: number): void {
    const cx = w / 2;
    const cy = h / 2;
    const outer = w * 0.48;
    ctx.strokeStyle = INK;
    ctx.lineCap = "round";
    for (let i = 0; i < ticks; i += 1) {
        const a = (-225 + (270 * i) / (ticks - 1)) * (Math.PI / 180);
        const major = i % 5 === 0;
        const inner = outer * (major ? 0.8 : 0.87);
        ctx.lineWidth = major ? w * 0.012 : w * 0.007;
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(a) * inner, cy + Math.sin(a) * inner);
        ctx.lineTo(cx + Math.cos(a) * outer, cy + Math.sin(a) * outer);
        ctx.stroke();
    }
}

function drawDeck(ctx: CanvasRenderingContext2D, w: number, h: number, name: string, sub: string, sans: string): void {
    // Smoked window with the two reels
    roundRect(ctx, w * 0.2, h * 0.24, w * 0.6, h * 0.56, h * 0.06);
    ctx.fillStyle = "rgba(0, 0, 0, 0.55)";
    ctx.fill();
    ctx.strokeStyle = "rgba(200, 206, 212, 0.45)";
    ctx.lineWidth = h * 0.02;
    ctx.stroke();
    for (const x of [0.38, 0.62]) {
        const cx = w * x;
        const cy = h * 0.52;
        ctx.fillStyle = "#26282b";
        ctx.beginPath();
        ctx.arc(cx, cy, h * 0.17, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = "rgba(160, 166, 174, 0.7)";
        ctx.lineWidth = h * 0.018;
        ctx.stroke();
        ctx.fillStyle = "rgba(205, 210, 216, 0.85)";
        for (let tooth = 0; tooth < 6; tooth += 1) {
            const a = (tooth / 6) * Math.PI * 2;
            ctx.fillRect(cx + Math.cos(a) * h * 0.07 - h * 0.012, cy + Math.sin(a) * h * 0.07 - h * 0.012, h * 0.024, h * 0.024);
        }
    }
    ctx.fillStyle = "rgba(60, 40, 30, 0.9)";
    ctx.fillRect(w * 0.38, h * 0.67, w * 0.24, h * 0.025);
    ctx.fillStyle = INK_LIGHT;
    ctx.textBaseline = "alphabetic";
    ctx.font = `700 ${h * 0.13}px ${sans}`;
    ctx.textAlign = "left";
    ctx.fillText(name, w * 0.04, h * 0.17);
    ctx.textAlign = "right";
    ctx.font = `600 ${h * 0.1}px ${sans}`;
    ctx.fillText(sub, w * 0.96, h * 0.95);
}

function decalSpecs(): Record<string, DecalSpec> {
    const display = fontFamily("--font-druk", "Impact, 'Arial Narrow', sans-serif");
    const sans = fontFamily("--font-sans", "'Helvetica Neue', Arial, sans-serif");
    const label = (text: string, w: number, h: number, colour = INK): DecalSpec => ({
        w,
        h,
        draw: (ctx, pw, ph) => printText(ctx, text, pw, ph, colour, sans, 700),
    });
    const glyph = (name: Glyph): DecalSpec => ({ w: 0.03, h: 0.01, draw: (ctx, pw, ph) => drawGlyph(ctx, name, pw, ph) });

    return {
        badge: {
            w: 0.084,
            h: 0.027,
            draw: (ctx, w, h) => {
                roundRect(ctx, 1, 1, w - 2, h - 2, h * 0.3);
                const plate = ctx.createLinearGradient(0, 0, 0, h);
                plate.addColorStop(0, "#1c1e22");
                plate.addColorStop(1, "#08090a");
                ctx.fillStyle = plate;
                ctx.fill();
                ctx.strokeStyle = "rgba(255,255,255,0.35)";
                ctx.lineWidth = 1.5;
                ctx.stroke();
                const ink = ctx.createLinearGradient(0, h * 0.2, 0, h * 0.8);
                ink.addColorStop(0, "#ffffff");
                ink.addColorStop(1, "#aeb3bb");
                ctx.fillStyle = ink;
                ctx.textAlign = "center";
                ctx.textBaseline = "middle";
                ctx.font = `400 ${h * 0.78}px ${display}`;
                if ("letterSpacing" in ctx) ctx.letterSpacing = `${Math.round(h * 0.1)}px`;
                ctx.fillText("LOAF", w / 2 + h * 0.05, h * 0.55);
                if ("letterSpacing" in ctx) ctx.letterSpacing = "0px";
                // Sage diamonds either side: the label's camo green
                ctx.fillStyle = "#9EC294";
                for (const x of [w * 0.12, w * 0.88]) {
                    ctx.beginPath();
                    ctx.moveTo(x, h * 0.38);
                    ctx.lineTo(x + h * 0.12, h * 0.5);
                    ctx.lineTo(x, h * 0.62);
                    ctx.lineTo(x - h * 0.12, h * 0.5);
                    ctx.closePath();
                    ctx.fill();
                }
            },
        },
        disc1: label("DISC 1", 0.04, 0.009),
        disc2: label("DISC 2", 0.04, 0.009),
        disc3: label("DISC 3", 0.04, 0.009),
        bezelTop: label("3-DISC CHANGER  ·  CD SYNCHRO  ·  HI-SPEED DUBBING", 0.26, 0.008, INK_LIGHT),
        bezelBottom: label("LOAF HI-FI  CX-3  ·  COMPONENT SYSTEM  ·  BROOKLYN NY", 0.28, 0.008, INK_LIGHT),
        glyphPrev: glyph("prev"),
        glyphPlay: glyph("play"),
        glyphStop: glyph("stop"),
        glyphNext: glyph("next"),
        glyphOpen: glyph("open"),
        transport: {
            w: 0.3,
            h: 0.008,
            draw: (ctx, w, h) => {
                ctx.fillStyle = INK;
                ctx.textAlign = "center";
                ctx.textBaseline = "middle";
                ctx.font = `700 ${h * 0.72}px ${sans}`;
                const words = ["SKIP", "PLAY/PAUSE", "STOP", "SKIP", "OPEN/CLOSE"];
                words.forEach((word, index) => ctx.fillText(word, w * ((-0.12 + index * 0.06 + 0.15) / 0.3), h / 2));
            },
        },
        volumeTicks: { w: 0.124, h: 0.124, draw: (ctx, w, h) => drawTicks(ctx, w, h, 31) },
        bassTicks: { w: 0.1, h: 0.1, draw: (ctx, w, h) => drawTicks(ctx, w, h, 11) },
        volumeLabel: label("VOLUME", 0.05, 0.008),
        bassLabel: label("SUPER LOAF BASS", 0.07, 0.008),
        powerLabel: label("POWER", 0.03, 0.006),
        deckA: { w: 0.19, h: 0.055, draw: (ctx, w, h) => drawDeck(ctx, w, h, "DECK A", "PLAY", sans) },
        deckB: { w: 0.19, h: 0.055, draw: (ctx, w, h) => drawDeck(ctx, w, h, "DECK B", "REC / PLAY · AUTO REVERSE", sans) },
        speakerTop: label("3-WAY  BASS REFLEX  SPEAKER SYSTEM", 0.2, 0.011),
        knobMark: {
            w: 0.003,
            h: 0.012,
            draw: (ctx, w, h) => {
                ctx.fillStyle = "#1c1e21";
                roundRect(ctx, 0, 0, w, h, w / 2);
                ctx.fill();
            },
        },
    };
}

interface DecalAtlas {
    texture: CanvasTexture;
    rects: Map<string, UvRect>;
    repaint: () => void;
}

/**
 * All print in one texture `width` px wide: shelf-packed regions, each drawn at `ppm` pixels per
 * metre of print (lib/room/texture-sizes: 2800, about 3× screen density at the stereo station,
 * in a 1024 atlas; half that on Low)
 */
function createDecalAtlas({ ppm, width }: RoomTextureSizes["stereoPrint"]): DecalAtlas {
    const padding = 3;
    const specs = decalSpecs();
    const entries = Object.entries(specs)
        .map(([key, spec]) => ({ key, pw: Math.ceil(spec.w * ppm), ph: Math.ceil(spec.h * ppm) }))
        .sort((a, b) => b.ph - a.ph);
    const placed: Array<{ key: string; x: number; y: number; pw: number; ph: number }> = [];
    let x = 0;
    let y = 0;
    let rowHeight = 0;
    for (const entry of entries) {
        if (x + entry.pw + padding * 2 > width) {
            x = 0;
            y += rowHeight;
            rowHeight = 0;
        }
        placed.push({ key: entry.key, x: x + padding, y: y + padding, pw: entry.pw, ph: entry.ph });
        x += entry.pw + padding * 2;
        rowHeight = Math.max(rowHeight, entry.ph + padding * 2);
    }
    const height = 2 ** Math.ceil(Math.log2(Math.max(64, y + rowHeight)));
    const { canvas, ctx } = canvas2d(width, height);
    const rects = new Map<string, UvRect>();
    for (const p of placed) {
        rects.set(p.key, { u: p.x / width, v: 1 - (p.y + p.ph) / height, w: p.pw / width, h: p.ph / height });
    }
    const texture = srgbTexture(canvas);

    const repaint = () => {
        if (!ctx) return;
        // Fonts may have arrived since the last paint, so read the families again
        const fresh = decalSpecs();
        ctx.clearRect(0, 0, width, height);
        for (const p of placed) {
            ctx.save();
            ctx.translate(p.x, p.y);
            ctx.beginPath();
            ctx.rect(0, 0, p.pw, p.ph);
            ctx.clip();
            fresh[p.key]?.draw(ctx, p.pw, p.ph);
            ctx.restore();
        }
        texture.needsUpdate = true;
    };
    repaint();
    return { texture, rects, repaint };
}

// ── Geometry ──────────────────────────────────────────────────────────────────

const tmpMatrix = new Matrix4();
const tmpQuat = new Quaternion();
const tmpEuler = new Euler();
const tmpPos = new Vector3();
const tmpScale = new Vector3();

function placeMatrix(position: Vec3, rotation: Vec3 = [0, 0, 0], scale: Vec3 = [1, 1, 1]): Matrix4 {
    tmpEuler.set(rotation[0], rotation[1], rotation[2]);
    tmpQuat.setFromEuler(tmpEuler);
    return tmpMatrix.compose(tmpPos.set(position[0], position[1], position[2]), tmpQuat, tmpScale.set(scale[0], scale[1], scale[2]));
}

/** Give every vertex one colour, or a colour per vertex from `pick` */
function paint(geometry: BufferGeometry, colour: string | ((vertex: number) => string)): BufferGeometry {
    const count = geometry.attributes.position.count;
    const data = new Float32Array(count * 3);
    const cache = new Map<string, Color>();
    const resolve = (hex: string) => {
        let c = cache.get(hex);
        if (!c) cache.set(hex, (c = new Color(hex)));
        return c;
    };
    for (let i = 0; i < count; i += 1) {
        const c = resolve(typeof colour === "string" ? colour : colour(i));
        data[i * 3] = c.r;
        data[i * 3 + 1] = c.g;
        data[i * 3 + 2] = c.b;
    }
    geometry.setAttribute("color", new BufferAttribute(data, 3));
    return geometry;
}

/** Geometry to merge into one mesh per material */
class PartList {
    private readonly parts: BufferGeometry[] = [];

    add(geometry: BufferGeometry, colour: string, position: Vec3, rotation?: Vec3, scale?: Vec3): void {
        // RoundedBoxGeometry comes unindexed, and merging needs all one way
        const part = geometry.index ? geometry.toNonIndexed() : geometry;
        if (part !== geometry) geometry.dispose();
        part.applyMatrix4(placeMatrix(position, rotation, scale));
        this.parts.push(paint(part, colour));
    }

    merge(): BufferGeometry {
        const merged = mergeGeometries(this.parts, false) ?? new BufferGeometry();
        this.parts.forEach((part) => part.dispose());
        this.parts.length = 0;
        return merged;
    }
}

const roundedBox = (w: number, h: number, d: number, radius: number, segments = 2) =>
    new RoundedBoxGeometry(w, h, d, segments, radius);

/** Revolve a profile (radius, forward) around the axis, then face it +z */
function lathe(points: Array<[number, number]>, segments: number): LatheGeometry {
    const geometry = new LatheGeometry(
        points.map(([r, y]) => new Vector2(r, y)),
        segments
    );
    geometry.rotateX(Math.PI / 2);
    return geometry;
}

/** A speaker cone of radius 1, facing +z: rubber surround, silver dish, bright dust cap */
function coneGeometry(): BufferGeometry {
    const points: Array<[number, number]> = [];
    const tones: string[] = [];
    for (let i = 0; i <= 6; i += 1) {
        const a = (i / 6) * Math.PI;
        points.push([0.93 + 0.07 * Math.cos(a), 0.07 * Math.sin(a)]);
        tones.push(RUBBER);
    }
    for (let i = 1; i <= 6; i += 1) {
        const t = i / 6;
        points.push([0.86 - t * 0.52, -0.22 * Math.pow(t, 0.8)]);
        tones.push(i === 1 ? "#9da2a8" : SILVER);
    }
    for (let i = 1; i <= 6; i += 1) {
        const a = (i / 6) * (Math.PI / 2);
        points.push([0.34 * Math.cos(a), -0.22 + 0.13 * Math.sin(a)]);
        tones.push(SILVER_LIGHT);
    }
    const geometry = lathe(points, 40);
    return paint(geometry, (vertex) => tones[vertex % points.length]);
}

/** A chrome knob of radius r: knurled-looking wall, slightly domed face */
function knobGeometry(r: number, depth: number): LatheGeometry {
    return lathe(
        [
            [0, depth + 0.003],
            [r * 0.5, depth + 0.0025],
            [r * 0.85, depth + 0.001],
            [r * 0.97, depth - 0.001],
            [r, depth - 0.004],
            [r, 0.003],
            [r * 1.05, 0],
        ],
        40
    );
}

function trayGeometry(): BufferGeometry {
    const parts = new PartList();
    parts.add(roundedBox(0.165, 0.022, 0.008, 0.003), SILVER_LIGHT, [0, 0, 0.004]);
    parts.add(new BoxGeometry(0.06, 0.0018, 0.001), GRAPHITE, [0, -0.006, 0.0085]);
    parts.add(new BoxGeometry(0.15, 0.008, 0.145), GRAPHITE, [0, -0.004, -0.0725]);
    parts.add(new CircleGeometry(0.062, 40), BLACK, [0, 0.0002, TRAY_WELL_Z], [-Math.PI / 2, 0, 0]);
    return parts.merge();
}

/** A quad with its UVs set to a region of an atlas */
function quad(w: number, h: number, rect: UvRect): PlaneGeometry {
    const geometry = new PlaneGeometry(w, h);
    const uv = geometry.attributes.uv as BufferAttribute;
    for (let i = 0; i < uv.count; i += 1) {
        uv.setXY(i, rect.u + uv.getX(i) * rect.w, rect.v + uv.getY(i) * rect.h);
    }
    return geometry;
}

const face = (x: number, y: number, dz = 0): Vec3 => [UNIT_X + x, BASE_Y + y, FACE_Z + dz];

function buildSatin(): BufferGeometry {
    const parts = new PartList();

    // The unit: silver body, lighter face plate, graphite feet
    parts.add(roundedBox(UNIT_W, UNIT_H - 0.012, UNIT_D, 0.016, 3), SILVER, [UNIT_X, BASE_Y + 0.012 + (UNIT_H - 0.012) / 2, UNIT_Z]);
    parts.add(roundedBox(UNIT_W - 0.016, UNIT_H - 0.024, 0.012, 0.005), SILVER_LIGHT, face(0, 0.186, -0.006));
    for (const fx of [-1, 1]) {
        for (const fz of [-1, 1]) {
            parts.add(new CylinderGeometry(0.018, 0.02, 0.012, 16), GRAPHITE, [UNIT_X + fx * 0.25, BASE_Y + 0.006, UNIT_Z + fz * 0.11]);
        }
    }
    // Changer: a dark band behind the three drawers
    parts.add(new BoxGeometry(UNIT_W - 0.03, 0.03, 0.004), BLACK, face(0, TRAY_Y, -0.001));
    // Display window and tape doors (smoked graphite)
    parts.add(roundedBox(0.34, 0.115, 0.008, 0.006), "#16181b", face(0, LCD_Y, 0.0));
    for (const side of [-1, 1]) parts.add(roundedBox(0.2, 0.062, 0.006, 0.004), GRAPHITE, face(side * 0.16, 0.058, -0.0002));
    // Buttons
    for (const control of CONTROLS) {
        const isDisc = control.id.startsWith("stereo:disc");
        parts.add(
            roundedBox(control.w, control.h, isDisc ? 0.006 : 0.008, isDisc ? 0.0028 : 0.004),
            control.id === "stereo:play" ? "#eef0f2" : "#d2d5da",
            face(control.x, control.y, 0.003)
        );
    }
    parts.add(roundedBox(0.02, 0.01, 0.006, 0.003), "#d2d5da", face(0.262, TRANSPORT_Y - 0.0005, 0.003));

    // Speakers: graphite cabinets, silver baffles, rubber-rimmed baskets, dark port and tweeter domes
    for (const x of SPEAKER_X) {
        parts.add(new BoxGeometry(SPEAKER.w + 0.02, SPEAKER.plinth, SPEAKER.d + 0.02), BLACK, [x, SPEAKER.plinth / 2, SPEAKER_Z]);
        parts.add(roundedBox(SPEAKER.w, SPEAKER.h, SPEAKER.d, 0.02), GRAPHITE, [x, SPEAKER.plinth + SPEAKER.h / 2, SPEAKER_Z]);
        parts.add(roundedBox(SPEAKER.w - 0.03, SPEAKER.h - 0.03, 0.014, 0.006), SILVER, [x, SPEAKER.plinth + SPEAKER.h / 2, SPK_FACE_Z - 0.007]);
        for (const driver of [WOOFER, MID]) {
            const depth = driver.r * 0.22 + 0.001;
            const basket = new CylinderGeometry(driver.r, driver.r * 0.96, depth, 40, 1, true);
            basket.rotateX(Math.PI / 2);
            parts.add(basket, RUBBER, [x, driver.y, SPK_FACE_Z + depth / 2]);
        }
        parts.add(new CircleGeometry(0.04, 32), "#050505", [x, PORT_Y, SPK_FACE_Z + 0.0015]);
        const dome = lathe([[0, 0.008], [0.008, 0.006], [0.013, 0.002], [0.014, 0]], 24);
        parts.add(dome, "#2e3034", [x, TWEETER_Y, SPK_FACE_Z + 0.002]);
        const horn = lathe([[0.014, 0.002], [0.018, 0.004], [0.026, 0.008], [0.034, 0.01]], 32);
        parts.add(horn, SILVER_LIGHT, [x, TWEETER_Y, SPK_FACE_Z]);
    }

    // Speaker wire from the unit's back, over the cabinet, down behind it to each speaker
    const speakerBack = SPEAKER_Z - SPEAKER.d / 2 - 0.005;
    for (const side of [-1, 1]) {
        const curve = new CatmullRomCurve3(
            ([
                [0.26, BASE_Y + 0.1, UNIT_Z - 0.16],
                [0.42, BASE_Y + 0.006, -3.4],
                [0.56, BASE_Y - 0.03, -3.475],
                [0.62, 0.3, -3.475],
                [0.72, 0.012, -3.4],
                [0.88, 0.012, -3.33],
                [0.98, 0.16, speakerBack],
            ] as Vec3[]).map(([px, py, pz]) => new Vector3(side * px, py, pz))
        );
        parts.add(new TubeGeometry(curve, 48, 0.0035, 5), "#101112", [0, 0, 0]);
    }
    return parts.merge();
}

function buildChrome(): BufferGeometry {
    const parts = new PartList();
    // Knobs, each in a chrome collar
    for (const knob of [VOLUME, BASS]) {
        parts.add(knobGeometry(knob.r, 0.024), CHROME, face(knob.x, KNOB_Y, 0));
        parts.add(new TorusGeometry(knob.r + 0.006, 0.0025, 8, 48), CHROME, face(knob.x, KNOB_Y, 0.0015));
    }
    // Badge plate between the tape doors
    parts.add(roundedBox(0.09, 0.032, 0.004, 0.0035), CHROME, face(0, 0.058, 0.0015));

    for (const x of SPEAKER_X) {
        for (const driver of [WOOFER, MID]) {
            const tube = driver === WOOFER ? 0.011 : 0.008;
            parts.add(new TorusGeometry(driver.r * 1.02, tube, 10, 56), CHROME, [x, driver.y, SPK_FACE_Z + driver.r * 0.22 + 0.002]);
        }
        // Six screws on the woofer ring
        for (let i = 0; i < 6; i += 1) {
            const a = (i / 6) * Math.PI * 2 + Math.PI / 6;
            const screw = new CylinderGeometry(0.0055, 0.0055, 0.004, 14);
            screw.rotateX(Math.PI / 2);
            const rr = WOOFER.r * 1.02;
            parts.add(screw, "#e8e8e8", [x + Math.cos(a) * rr, WOOFER.y + Math.sin(a) * rr, SPK_FACE_Z + WOOFER.r * 0.22 + 0.012]);
        }
        parts.add(new TorusGeometry(0.036, 0.006, 8, 40), CHROME, [x, TWEETER_Y, SPK_FACE_Z + 0.008]);
        parts.add(new TorusGeometry(0.045, 0.009, 8, 44), CHROME, [x, PORT_Y, SPK_FACE_Z + 0.006]);
    }
    return parts.merge();
}

interface DecalPlacement {
    key: string;
    at: Vec3;
    /** Defaults to the spec's size */
    size?: [number, number];
}

function buildDecals(atlas: DecalAtlas): BufferGeometry {
    const specs = decalSpecs();
    const lift = 0.0006;
    const placements: DecalPlacement[] = [
        { key: "badge", at: face(0, 0.058, 0.0035 + lift) },
        ...TRAY_X.map((x, slot): DecalPlacement => ({ key: `disc${slot + 1}`, at: face(x - 0.025, DISC_BUTTON_Y, lift) })),
        { key: "bezelTop", at: face(0, LCD_Y + 0.0475, 0.004 + lift) },
        { key: "bezelBottom", at: face(0, LCD_Y - 0.0475, 0.004 + lift) },
        { key: "glyphPrev", at: face(-0.12, TRANSPORT_Y, 0.007 + lift) },
        { key: "glyphPlay", at: face(-0.06, TRANSPORT_Y, 0.007 + lift) },
        { key: "glyphStop", at: face(0, TRANSPORT_Y, 0.007 + lift) },
        { key: "glyphNext", at: face(0.06, TRANSPORT_Y, 0.007 + lift) },
        { key: "glyphOpen", at: face(0.12, TRANSPORT_Y, 0.007 + lift) },
        { key: "transport", at: face(0, TRANSPORT_Y - 0.017, lift) },
        { key: "volumeTicks", at: face(VOLUME.x, KNOB_Y, lift) },
        { key: "bassTicks", at: face(BASS.x, KNOB_Y, lift) },
        { key: "volumeLabel", at: face(VOLUME.x, KNOB_Y - 0.063, lift) },
        { key: "bassLabel", at: face(BASS.x, KNOB_Y - 0.063, lift) },
        { key: "powerLabel", at: face(0.262, TRANSPORT_Y - 0.017, lift) },
        { key: "deckA", at: face(-0.16, 0.058, 0.0028 + lift) },
        { key: "deckB", at: face(0.16, 0.058, 0.0028 + lift) },
        { key: "knobMark", at: face(VOLUME.x - VOLUME.r * 0.42, KNOB_Y + VOLUME.r * 0.42, 0.0262 + lift) },
        { key: "knobMark", at: face(BASS.x + BASS.r * 0.42, KNOB_Y + BASS.r * 0.42, 0.0262 + lift) },
    ];
    for (const x of SPEAKER_X) {
        placements.push(
            { key: "badge", at: [x, 0.075, SPK_FACE_Z + lift], size: [0.093, 0.03] },
            { key: "speakerTop", at: [x, SPEAKER.plinth + SPEAKER.h - 0.04, SPK_FACE_Z + lift] }
        );
    }
    const parts = new PartList();
    for (const placement of placements) {
        const rect = atlas.rects.get(placement.key);
        const spec = specs[placement.key];
        if (!rect || !spec) continue;
        const [w, h] = placement.size ?? [spec.w, spec.h];
        // The knob marks lean with the knob's indicator angle
        const roll = placement.key === "knobMark" ? (placement.at[0] > UNIT_X ? Math.PI / 4 : -Math.PI / 4) : 0;
        parts.add(quad(w, h, rect), "#ffffff", placement.at, [0, 0, roll]);
    }
    return parts.merge();
}

function buildGlow(): BufferGeometry {
    const parts = new PartList();
    const cyan = "#56f0e2";
    parts.add(quad(0.118, 0.118, GLOW_RECTS.ring), cyan, face(VOLUME.x, KNOB_Y, 0.0009));
    parts.add(quad(0.094, 0.094, GLOW_RECTS.ring), cyan, face(BASS.x, KNOB_Y, 0.0009));
    parts.add(quad(LCD_W / 0.844, LCD_H / 0.6875, GLOW_RECTS.frame), cyan, face(0, LCD_Y, 0.0092));
    parts.add(quad(0.016, 0.016, GLOW_RECTS.dot), "#7dff9a", face(0.262, TRANSPORT_Y + 0.0002, 0.0065));
    return parts.merge();
}

/** The unit's soft shadow on the cabinet top (the shell darkens the floor under the furniture) */
function buildShadows(): BufferGeometry {
    const parts = new PartList();
    // Kept inside the cabinet top, which ends just in front of the unit
    parts.add(quad(UNIT_W + 0.1, UNIT_D + 0.02, { u: 0, v: 0, w: 1, h: 1 }), "#ffffff", [UNIT_X, BASE_Y + 0.0008, UNIT_Z - 0.01], [-Math.PI / 2, 0, 0]);
    return parts.merge();
}

// ── The kit: every object, and the per-frame update ───────────────────────────

interface StereoKit {
    root: Group;
    /** The contact shadow on the cabinet top: the baked room has it in its lightmap (hidden then) */
    showShadow(visible: boolean): void;
    /** Advance animations; true while something still needs frames */
    update(camera: Camera, delta: number, timeMs: number, state: RoomState): boolean;
    lcdDirty(): void;
    launchDisc(): void;
    repaintPrint(): void;
    setAnisotropy(level: number): void;
    dispose(): void;
}

interface Flight {
    /** Seconds since launch; null until the first frame after it */
    t: number | null;
    from: Vector3;
    fromQuat: Quaternion;
}

const FLIGHT_LAND = 1.1;
const FLIGHT_CLOSE = 1.45;
const FLIGHT_END = 2.1;

const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

function createStereoKit(print: RoomTextureSizes["stereoPrint"]): StereoKit {
    const root = new Group();
    root.name = "Stereo";

    const textures: Texture[] = [];
    const keep = <T extends Texture>(texture: T): T => {
        textures.push(texture);
        return texture;
    };
    const chromeCap = keep(matcap("chrome"));
    const satinCap = keep(matcap("satin"));
    const brushed = keep(brushedTexture());
    const disc = keep(discTexture());
    const glowTex = keep(glowTexture());
    const shadowTex = keep(shadowTexture());
    const atlas = createDecalAtlas(print);
    keep(atlas.texture);
    const lcd: LcdDisplay = createLcd(512, 128);

    const satin = new MeshMatcapMaterial({ matcap: satinCap, map: brushed, vertexColors: true, side: DoubleSide });
    const chrome = new MeshMatcapMaterial({ matcap: chromeCap, vertexColors: true, side: DoubleSide });
    const printMaterial = new MeshBasicMaterial({
        map: atlas.texture,
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
    });
    const lcdMaterial = new MeshBasicMaterial({ map: lcd.texture, toneMapped: false });
    const discMaterial = new MeshBasicMaterial({ map: disc, alphaTest: 0.5, side: DoubleSide });
    const glowMaterial = new MeshBasicMaterial({
        map: glowTex,
        vertexColors: true,
        transparent: true,
        opacity: 0.35,
        blending: AdditiveBlending,
        depthWrite: false,
        toneMapped: false,
    });
    const hoverMaterial = glowMaterial.clone();
    hoverMaterial.vertexColors = false;
    hoverMaterial.color.set("#bff8ff");
    hoverMaterial.opacity = 0;
    const shadowMaterial = new MeshBasicMaterial({
        color: "#000000",
        map: shadowTex,
        transparent: true,
        opacity: 0.5,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
    });
    const materials = [satin, chrome, printMaterial, lcdMaterial, discMaterial, glowMaterial, hoverMaterial, shadowMaterial];

    const geometries: BufferGeometry[] = [];
    const add = (geometry: BufferGeometry, material: MeshBasicMaterial | MeshMatcapMaterial, renderOrder = 0): Mesh => {
        geometries.push(geometry);
        const mesh = new Mesh(geometry, material);
        mesh.renderOrder = renderOrder;
        mesh.matrixAutoUpdate = false;
        root.add(mesh);
        return mesh;
    };
    const shadow = add(buildShadows(), shadowMaterial, 1);
    add(buildSatin(), satin);
    add(buildChrome(), chrome);
    add(buildDecals(atlas), printMaterial, 2);
    add(buildGlow(), glowMaterial, 3);

    const lcdGeometry = new PlaneGeometry(LCD_W, LCD_H);
    const lcdMesh = add(lcdGeometry, lcdMaterial);
    lcdMesh.position.set(...face(0, LCD_Y, 0.0085));
    lcdMesh.updateMatrix();

    const hoverGeometry = quad(1, 1, GLOW_RECTS.frame);
    const hoverMesh = add(hoverGeometry, hoverMaterial, 4);
    hoverMesh.visible = false;

    // Instanced moving parts
    const dummy = new Object3D();
    const coneGeo = coneGeometry();
    geometries.push(coneGeo);
    const cones = new InstancedMesh(coneGeo, satin, SPEAKER_X.length * 2);
    const coneRest = SPEAKER_X.flatMap((x) =>
        [WOOFER, MID].map((driver) => ({ x, y: driver.y, z: SPK_FACE_Z + driver.r * 0.22 + 0.001, r: driver.r, woofer: driver === WOOFER }))
    );
    cones.frustumCulled = false;
    root.add(cones);

    const trayGeo = trayGeometry();
    geometries.push(trayGeo);
    const trays = new InstancedMesh(trayGeo, satin, TRAY_X.length);
    trays.frustumCulled = false;
    root.add(trays);

    const discGeo = new CircleGeometry(0.06, 48);
    geometries.push(discGeo);
    // Three in the changer, one in flight
    const discs = new InstancedMesh(discGeo, discMaterial, TRAY_X.length + 1);
    discs.frustumCulled = false;
    root.add(discs);

    const trayOpen = [0, 0, 0];
    let flight: Flight | null = null;
    let lcdNeedsDraw = true;
    let lastLcdMs = -Infinity;
    let wasPlaying = false;
    let hoverOpacity = 0;
    let haloBoost = 0;
    const eq = new Array<number>(EQ_BANDS).fill(0);

    const flatQuat = new Quaternion().setFromEuler(new Euler(-Math.PI / 2, 0, 0));
    const spinQuat = new Quaternion();
    const zAxis = new Vector3(0, 0, 1);
    const pathPoint = new Vector3();
    const control = new Vector3();
    const landing = new Vector3();
    const hidden = new Matrix4().makeScale(0, 0, 0);

    const trayFront = (slot: number) =>
        tmpPos.set(UNIT_X + TRAY_X[slot], BASE_Y + TRAY_Y, FACE_Z + 0.001 + trayOpen[slot] * TRAY_TRAVEL);

    const placeCones = (kick: number, hat: number) => {
        coneRest.forEach((cone, index) => {
            const k = cone.woofer ? kick : hat * 0.6;
            dummy.position.set(cone.x, cone.y, cone.z + k * (cone.woofer ? 0.012 : 0.006));
            dummy.quaternion.identity();
            const s = cone.r * (1 + k * 0.025);
            dummy.scale.set(s, s, cone.r * (1 + k * 0.3));
            dummy.updateMatrix();
            cones.setMatrixAt(index, dummy.matrix);
        });
        cones.instanceMatrix.needsUpdate = true;
    };

    /** The changer's drawers, for the camera's distance to them */
    const changerAt = new Vector3(UNIT_X, BASE_Y + TRAY_Y, FACE_Z);

    const placeTraysAndDiscs = (loaded: number, discInFlight: boolean, discsInSight = true) => {
        let shown = discInFlight ? 1 : 0;
        for (let slot = 0; slot < TRAY_X.length; slot += 1) {
            dummy.position.copy(trayFront(slot));
            dummy.quaternion.identity();
            dummy.scale.set(1, 1, 1);
            dummy.updateMatrix();
            trays.setMatrixAt(slot, dummy.matrix);
            // A disc in a shut drawer lies 7 cm behind the unit's face, inside the body: nothing of it
            // can be seen, so it isn't drawn (a returning visitor's changer cost the room a draw call
            // for nothing, the one the Low tier needs for the cashier)
            const show = slot < loaded && !(discInFlight && slot === 0) && trayOpen[slot] > 0 && discsInSight;
            if (show) {
                shown += 1;
                dummy.position.y += 0.0016;
                dummy.position.z += TRAY_WELL_Z;
                dummy.quaternion.copy(flatQuat);
                dummy.updateMatrix();
                discs.setMatrixAt(slot, dummy.matrix);
            } else {
                discs.setMatrixAt(slot, hidden);
            }
        }
        trays.instanceMatrix.needsUpdate = true;
        discs.instanceMatrix.needsUpdate = true;
        // Every instance hidden (an empty changer or every drawer shut, nothing in flight): no draw call for nothing
        discs.visible = shown > 0;
    };

    placeCones(0, 0);
    placeTraysAndDiscs(0, false);
    discs.setMatrixAt(TRAY_X.length, hidden);

    /** The fake music: a kick on every beat, hats on the off-beats, a spectrum that follows */
    const music = (seconds: number) => {
        const beat = (seconds * BPM) / 60;
        const phase = beat % 1;
        const kick = Math.exp(-phase * 7);
        const hat = Math.exp(-((beat + 0.5) % 1) * 12);
        for (let b = 0; b < EQ_BANDS; b += 1) {
            const low = 1 - b / EQ_BANDS;
            const wobble =
                0.5 + 0.25 * Math.sin(seconds * (1.7 + b * 0.63) + b * 1.9) + 0.15 * Math.sin(seconds * (5.1 + b * 1.37) + b * 0.7);
            eq[b] = Math.min(1, Math.max(0.05, 0.18 + wobble * (0.45 + 0.25 * low) + kick * 0.45 * low * low + hat * 0.3 * (1 - low)));
        }
        return { kick, hat };
    };

    return {
        root,
        showShadow(visible) {
            shadow.visible = visible;
        },
        update(camera, delta, timeMs, state) {
            const dt = Math.min(delta, 1 / 20);
            const budget = TIER_BUDGETS[state.tier];
            const playing = state.player.isPlaying;
            const animate = playing && selectAmbientOn(state);
            let busy = false;

            // ── Music-driven parts (only while the ambient loop is allowed to run)
            let kick = 0;
            if (animate) {
                const beat = music(timeMs / 1000);
                kick = beat.kick;
                placeCones(beat.kick, beat.hat);
                // R3F restarts clock.elapsedTime at 0 whenever the frameloop is paused and resumed
                if (timeMs < lastLcdMs) lastLcdMs = -Infinity;
                if (timeMs - lastLcdMs >= 1000 / budget.lcdHz) lcdNeedsDraw = true;
            } else if (wasPlaying || eq[0] !== 0) {
                eq.fill(0);
                placeCones(0, 0);
                lcdNeedsDraw = true;
            }
            wasPlaying = animate;

            if (lcdNeedsDraw) {
                const info = lcdText(state);
                lcd.draw({ text: info.text, isPlaying: playing, disc: info.disc, track: info.track, eq }, state.reducedMotion ? 0 : timeMs);
                lastLcdMs = timeMs;
                lcdNeedsDraw = false;
            }

            // ── Display glow: brighter on hover, pulsing with the kick while playing
            const zoneHovered = state.hoveredId === "stereo";
            haloBoost = damp(haloBoost, zoneHovered ? 1 : 0, 10, dt);
            if (!settled(haloBoost, zoneHovered ? 1 : 0)) busy = true;
            const lift = 1 + haloBoost * 0.35;
            lcdMaterial.color.setScalar(lift);
            glowMaterial.opacity = (playing ? 0.5 + 0.35 * kick : 0.3) + haloBoost * 0.35;

            // ── Hover highlight around a front-panel button
            const hovered = state.station === "stereo" && state.hoveredId ? CONTROL_BY_ID.get(state.hoveredId) : undefined;
            if (hovered) {
                hoverMesh.position.set(...face(hovered.x, hovered.y, 0.0105));
                hoverMesh.scale.set(hovered.w / 0.844 + 0.012, hovered.h / 0.6875 + 0.012, 1);
                hoverMesh.updateMatrix();
            }
            hoverOpacity = damp(hoverOpacity, hovered ? 0.9 : 0, 14, dt);
            hoverMaterial.opacity = hoverOpacity;
            hoverMesh.visible = hoverOpacity > 0.01;
            if (!settled(hoverOpacity, hovered ? 0.9 : 0)) busy = true;

            // ── Disc flight: from in front of the lens into DISC 1, then the tray closes
            let discInFlight = false;
            if (flight) {
                if (flight.t === null) {
                    flight.t = 0;
                    const anchor = inspectAnchor(state.portrait);
                    flight.from.set(anchor[0], anchor[1] - 0.03, anchor[2]);
                    camera.localToWorld(flight.from);
                    flight.fromQuat.copy(camera.quaternion);
                } else {
                    flight.t += dt;
                }
                const t = flight.t;
                discInFlight = t < FLIGHT_LAND;
                if (discInFlight) {
                    const p = easeInOut(Math.min(1, t / FLIGHT_LAND));
                    landing.copy(trayFront(0));
                    landing.y += 0.0016;
                    landing.z += TRAY_WELL_Z;
                    control.copy(flight.from).add(landing).multiplyScalar(0.5);
                    control.y += 0.55;
                    // Quadratic Bézier from the lens over the room to the tray
                    pathPoint
                        .copy(flight.from)
                        .multiplyScalar((1 - p) * (1 - p))
                        .addScaledVector(control, 2 * (1 - p) * p)
                        .addScaledVector(landing, p * p);
                    dummy.position.copy(pathPoint);
                    dummy.quaternion.slerpQuaternions(flight.fromQuat, flatQuat, p);
                    spinQuat.setFromAxisAngle(zAxis, (1 - p) * Math.PI * 5);
                    dummy.quaternion.multiply(spinQuat);
                    dummy.scale.set(1, 1, 1);
                    dummy.updateMatrix();
                    discs.setMatrixAt(TRAY_X.length, dummy.matrix);
                } else {
                    discs.setMatrixAt(TRAY_X.length, hidden);
                }
                if (t >= FLIGHT_END) flight = null;
                busy = true;
            }

            // ── Trays: the playing album's drawer follows OPEN/CLOSE; DISC 1 opens for a flight
            const playingSlot = Math.max(0, state.player.album ? state.discs.indexOf(state.player.album) : 0);
            for (let slot = 0; slot < TRAY_X.length; slot += 1) {
                const forFlight = flight !== null && slot === 0 && (flight.t ?? 0) < FLIGHT_CLOSE;
                const target = forFlight || (state.trayOpen && slot === playingSlot) ? 1 : 0;
                if (state.reducedMotion) trayOpen[slot] = target;
                else trayOpen[slot] = damp(trayOpen[slot], target, 9, dt);
                if (settled(trayOpen[slot], target, 5e-4)) trayOpen[slot] = target;
                else busy = true;
            }
            // On Low, a disc in a drawer left open is drawn from the stations round the unit (all within
            // 4.2 m) and not from across the room (8.4 m: a line a pixel tall), where its draw call would
            // be the one over the tier's 60 while a hotspot is lit
            const discsInSight = state.tier !== "low" || camera.position.distanceToSquared(changerAt) < DISC_SIGHT * DISC_SIGHT;
            placeTraysAndDiscs(state.discs.length, discInFlight, discsInSight);

            return busy;
        },
        lcdDirty() {
            lcdNeedsDraw = true;
        },
        launchDisc() {
            if (useRoomStore.getState().reducedMotion) return;
            flight = { t: null, from: new Vector3(), fromQuat: new Quaternion() };
        },
        repaintPrint() {
            atlas.repaint();
        },
        setAnisotropy(level) {
            for (const texture of [atlas.texture, lcd.texture, brushed, disc]) {
                texture.anisotropy = level;
                texture.needsUpdate = true;
            }
            lcdNeedsDraw = true;
        },
        dispose() {
            root.clear();
            cones.dispose();
            trays.dispose();
            discs.dispose();
            geometries.forEach((geometry) => geometry.dispose());
            materials.forEach((material) => material.dispose());
            textures.forEach((texture) => texture.dispose());
            lcd.dispose();
        },
    };
}

// ── The component ─────────────────────────────────────────────────────────────

/** The whole stereo, for the zone's hotspot when the camera is elsewhere */
const ZONE_CENTRE: Vec3 = [0, 0.62, -3.12];
const ZONE_SIZE: Vec3 = [2.45, 1.24, 0.62];

export function Stereo() {
    // The canvas remounts on a tier change, so the tier read once here is the one it renders at
    const [kit] = useState(() => {
        const { tier, isPhone } = useRoomStore.getState();
        return createStereoKit(roomTextureSizes(tier, isPhone).stereoPrint);
    });
    const gl = useThree((state) => state.gl);
    const invalidate = useThree((state) => state.invalidate);
    const atStereo = useRoomStore((state) => state.station === "stereo");
    const discs = useRoomStore((state) => state.discs);
    const goTo = useRoomStore((state) => state.goTo);

    useEffect(() => () => kit.dispose(), [kit]);

    const baked = useRoomStore(selectBaked);
    useEffect(() => {
        kit.showShadow(!baked);
        invalidate();
    }, [kit, baked, invalidate]);

    useEffect(() => {
        kit.setAnisotropy(Math.min(8, gl.capabilities.getMaxAnisotropy()));
        invalidate();
    }, [kit, gl, invalidate]);

    // Print is drawn with the site's fonts; draw it again once they're surely in
    useEffect(() => {
        let live = true;
        document.fonts?.ready.then(() => {
            if (!live) return;
            kit.repaintPrint();
            kit.lcdDirty();
            invalidate();
        });
        return () => {
            live = false;
        };
    }, [kit, invalidate]);

    // Discrete changes that need a frame even when nothing else is animating
    useEffect(
        () =>
            useRoomStore.subscribe((state, previous) => {
                if (state.discFlight !== previous.discFlight) kit.launchDisc();
                if (
                    state.player !== previous.player ||
                    state.discs !== previous.discs ||
                    state.items !== previous.items ||
                    state.tracks !== previous.tracks ||
                    state.tier !== previous.tier ||
                    state.asleep !== previous.asleep
                ) {
                    kit.lcdDirty();
                }
                if (
                    state.discFlight !== previous.discFlight ||
                    state.player !== previous.player ||
                    state.discs !== previous.discs ||
                    state.trayOpen !== previous.trayOpen ||
                    state.hoveredId !== previous.hoveredId ||
                    state.asleep !== previous.asleep ||
                    state.station !== previous.station
                ) {
                    invalidate();
                }
            }),
        [kit, invalidate]
    );

    useFrame((state, delta) => {
        if (kit.update(state.camera, delta, state.clock.elapsedTime * 1000, useRoomStore.getState())) state.invalidate();
    });

    return (
        <>
            <primitive object={kit.root} />
            {/* One or the other: a hotspot stops the pointer even while disabled, so the
                zone's big box would otherwise sit in front of the buttons */}
            {atStereo ? (
                CONTROLS.map((control) => {
                    const slot = control.id.startsWith("stereo:disc") ? Number(control.id.slice(-1)) - 1 : -1;
                    const label = slot >= 0 ? `Disc ${slot + 1} · ${discs[slot] ?? "empty"}` : control.label;
                    return (
                        <Hotspot
                            key={control.id}
                            id={control.id}
                            label={label}
                            position={face(control.x, control.y, 0.008)}
                            size={[Math.max(control.w, 0.036) + 0.01, Math.max(control.h, 0.02) + 0.008, 0.03]}
                            labelOffset={[0, 0.03, 0]}
                            onSelect={control.act}
                            disabled={slot >= 0 && !discs[slot]}
                        />
                    );
                })
            ) : (
                <Hotspot id="stereo" label="Stereo" position={ZONE_CENTRE} size={ZONE_SIZE} onSelect={() => goTo("stereo")} />
            )}
        </>
    );
}
