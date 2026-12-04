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
