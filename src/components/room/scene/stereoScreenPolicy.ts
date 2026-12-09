"use client";
"use no memo";

import type { QualityTier } from "@/lib/room/tier";

/**
 * The wall screen's decisions (scene/StereoScreen), pure so the tests can walk them: which
 * picture it shows, when the clip may start downloading, and when it plays.
 *
 * The picture is the LOAF train piece (the owner's own clip, 10 s at 15 fps, no audio):
 *  - High on a desktop: the 568 × 320 loop (about 780 KB);
 *  - Mid, and every phone: the 426 × 240 loop (about 340 KB);
 *  - Low, reduced motion, Save-Data or a 2G/3G connection: the still (a 28 KB frame of it), and
 *    no video is ever requested.
 * Where there is a clip, the still shows until its first frame is in.
 */

export const STEREO_SCREEN_STILL = "/room/stereo-screen-still.webp";
export const STEREO_SCREEN_LOOP = "/room/stereo-screen-loop.mp4";
export const STEREO_SCREEN_LOOP_SMALL = "/room/stereo-screen-loop-426.mp4";

export interface ScreenPictureInputs {
    tier: QualityTier;
    isPhone: boolean;
    reducedMotion: boolean;
    /** navigator.connection.saveData */
    saveData: boolean;
    /** navigator.connection.effectiveType is 2g or 3g */
    slowNetwork?: boolean;
}

export interface ScreenPicture {
    /** Always shown first, and the whole picture when `video` is null */
    still: string;
    /** The looping clip, or null for the still alone */
    video: string | null;
    /** Why, for the debug overlay and the tests */
    reason: string;
}

export function stereoScreenPicture(inputs: ScreenPictureInputs): ScreenPicture {
    const still = (reason: string): ScreenPicture => ({ still: STEREO_SCREEN_STILL, video: null, reason });
    if (inputs.tier === "low") return still("Low tier");
    if (inputs.reducedMotion) return still("reduced motion");
    if (inputs.saveData) return still("Save-Data");
    if (inputs.slowNetwork) return still("slow network");
    if (inputs.tier === "high" && !inputs.isPhone) return { still: STEREO_SCREEN_STILL, video: STEREO_SCREEN_LOOP, reason: "High desktop" };
    return { still: STEREO_SCREEN_STILL, video: STEREO_SCREEN_LOOP_SMALL, reason: inputs.isPhone ? "phone" : "Mid" };
}

/** The parts of the room store the download gate reads */
export interface ScreenGateState {
    ready: boolean;
    introDone: boolean;
    station: string;
}

/**
 * Whether the clip may start downloading: only once the room is on screen (LoafIntro handed
 * over, P0's first frame is drawn and the shutter has started up), so it never competes with
 * the first load
 */
export function stereoScreenMayLoad(state: ScreenGateState): boolean {
    return state.ready && state.introDone && state.station !== "entrance";
}

export interface ScreenPlayInputs {
    /** Some of the set is inside the camera's view */
    onCamera: boolean;
    /** Nothing renders: tab hidden, stage off screen, a dialog or the bag up, context lost */
    renderPaused: boolean;
    /** Attention sleep */
    asleep: boolean;
    /** document.visibilityState is "hidden" */
    hidden: boolean;
}

/** Whether the clip plays right now (it's paused otherwise, and asks for no frames) */
export function stereoScreenShouldPlay(inputs: ScreenPlayInputs): boolean {
    return inputs.onCamera && !inputs.renderPaused && !inputs.asleep && !inputs.hidden;
}

/** The light the picture throws, from a frame's mean colour in linear light */
export interface ScreenLight {
    /** Hue with the strongest channel at 1 */
    r: number;
    g: number;
    b: number;
    /** Brightness next to the still's (`reference`), clamped to 0.45…1.6 */
    level: number;
}

/**
 * A frame's mean linear colour as the screen's light: its hue (a little toward white, so a
 * red frame tints the wall rather than painting it) and its brightness relative to `reference`
 */
export function screenLightFrom(r: number, g: number, b: number, reference: number): ScreenLight {
    const peak = Math.max(r, g, b);
    const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const level = Math.min(1.6, Math.max(0.45, reference > 0 ? luma / reference : 1));
    if (!(peak > 1e-5)) return { r: 1, g: 1, b: 1, level };
    const toward = (channel: number) => 0.85 * (channel / peak) + 0.15;
    return { r: toward(r), g: toward(g), b: toward(b), level };
}
