/**
 * Render counters the scene writes after each frame and the DOM debug overlay reads on a
 * timer. A plain mutable object, so writing it never re-renders React.
 */

export interface FrameStats {
    /** Frames rendered since the canvas mounted: must stop climbing when the room is idle */
    frames: number;
    /** renderer.info.render for the last frame */
    calls: number;
    triangles: number;
    /** renderer.info.memory */
    textures: number;
    geometries: number;
    /** Bytes held by the texture cache */
    textureBytes: number;
    /** performance.now() of the last frame */
    lastFrameAt: number;
}

export const frameStats: FrameStats = {
    frames: 0,
    calls: 0,
    triangles: 0,
    textures: 0,
    geometries: 0,
    textureBytes: 0,
    lastFrameAt: 0,
};

export function resetFrameStats(): void {
    Object.assign(frameStats, { frames: 0, calls: 0, triangles: 0, textures: 0, geometries: 0, textureBytes: 0, lastFrameAt: 0 });
}

/** What the debug overlay reads from the GPU texture meter (gpu-texture-meter, loaded only with ?debug=room) */
export interface TextureMeterReading {
    readonly bytes: number;
    readonly count: number;
    top(n: number): string[];
    detach(): void;
}

/** The meter on the current context, when ?debug=room installed one */
export const textureMeter: { current: TextureMeterReading | null } = { current: null };

/**
 * How the canvas is drawing and what the frame pacing looks like, for the debug overlay (so a
 * visitor's screenshot of ?debug=room says why the room looks the way it does). RoomCanvas and
 * the cadence probe (cadence.ts) write it; nothing reads it for a decision.
 */
export interface RenderDiag {
    /** The canvas's DPR right now, and its drawing buffer */
    dpr: number;
    bufferW: number;
    bufferH: number;
    /** The monitor's still and moving DPR ceilings, and the tier's range on this device */
    still: number;
    moving: number;
    range: [number, number];
    /** The last bare requestAnimationFrame cadence, Hz (0 before the first probe) */
    cadenceHz: number;
    /** That cadence is a frame cap (Low Power Mode, a battery saver, Energy Saver) */
    frameCap: boolean;
    /** The monitor's last verdict and what came of it */
    monitor: string;
}

export const renderDiag: RenderDiag = {
    dpr: 0,
    bufferW: 0,
    bufferH: 0,
    still: 0,
    moving: 0,
    range: [0, 0],
    cadenceHz: 0,
    frameCap: false,
    monitor: "",
};
