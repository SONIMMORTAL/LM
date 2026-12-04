"use client";
"use no memo";

/**
 * Where the CRT's picture is on screen, shared between the scene and the DOM player.
 *
 * CrtTv projects lib/room/stations crtScreenCorners() with the camera every frame while a
 * video is on the TV and publishes the result here; hud/TvPlayer subscribes and places the
 * YouTube iframe over it. `rest` is true once two frames in a row projected the same
 * rectangle (the camera has stopped), which is when the iframe may cover the glass and the
 * canvas may stop drawing under it.
 *
 * No three.js and no React here, so the HUD can import it without pulling the scene in.
 */

export interface CrtScreenRect {
    /** CSS pixels from the canvas's (and the stage's) top-left corner */
    left: number;
    top: number;
    width: number;
    height: number;
    /** The picture's rounded corners, in CSS pixels */
    radius: number;
    /** The canvas size it was measured against */
    viewWidth: number;
    viewHeight: number;
    /** The camera hasn't moved since the last frame */
    rest: boolean;
}

let current: CrtScreenRect | null = null;
const listeners = new Set<() => void>();

export function getCrtScreenRect(): CrtScreenRect | null {
    return current;
}

export function subscribeCrtScreenRect(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

function same(a: CrtScreenRect | null, b: CrtScreenRect | null): boolean {
    if (a === b) return true;
    if (!a || !b) return false;
    return (
        a.rest === b.rest &&
        Math.abs(a.left - b.left) < 0.5 &&
        Math.abs(a.top - b.top) < 0.5 &&
        Math.abs(a.width - b.width) < 0.5 &&
        Math.abs(a.height - b.height) < 0.5 &&
        a.viewWidth === b.viewWidth &&
        a.viewHeight === b.viewHeight
    );
}

/** CrtTv's side: a new measurement, or null when the TV isn't showing a video */
export function publishCrtScreenRect(rect: CrtScreenRect | null): void {
    if (same(current, rect)) return;
    current = rect;
    listeners.forEach((listener) => listener());
}
