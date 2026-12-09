"use client";

import { useEffect, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { bakeManifestKey } from "@/lib/room/bake/manifest";
import { textureBudgetBytes, TIER_BUDGETS, tierSource } from "@/lib/room/tier";
import { peekBakedRoom } from "../bake/baked-room";
import { frameStats, renderDiag, textureMeter } from "../frame-stats";
import { useRoomStore } from "../store";
import { textureCache } from "../textures/texture-cache";

interface Sample {
    fps: number;
    frames: number;
    calls: number;
    triangles: number;
    textures: number;
    geometries: number;
    cacheMB: number;
    /** Every texture on the GL context (gpu-texture-meter), or −1 without the meter */
    gpuMB: number;
    gpuCount: number;
    idleMs: number;
    /** The baked lighting: mode · manifest · lightmap size · dyn · status (· reason) */
    bake: string;
    /** The canvas: DPR · drawing buffer */
    canvas: string;
    /** The tier's DPR range here · the still / moving ceilings */
    dprs: string;
    /** The bare rAF cadence, and FRAME CAP when it is one */
    cadence: string;
    frameCap: boolean;
    /** The runtime monitor's last decline and what came of it */
    monitor: string;
}

/** The debug row for the baked lighting, read when sampled (the loaded room lives outside the store) */
function bakeRow(): string {
    const { bake, tier, isPhone } = useRoomStore.getState();
    const room = peekBakedRoom();
    const image = room?.state.rest.image as { width?: number } | undefined;
    const parts = [bake.mode, bakeManifestKey(tier, isPhone), `lm ${image?.width ?? "-"}`, `dyn ${room?.state.dyn ? "on" : "off"}`, bake.status];
    if (bake.reason) parts.push(bake.reason);
    if (bake.liveParts.length) parts.push(`live: ${bake.liveParts.join(", ")}`);
    return parts.join(" · ");
}

const MB = 1024 * 1024;

function DebugPanel() {
    const [sample, setSample] = useState<Sample | null>(null);
    const room = useRoomStore(
        useShallow((state) => ({
            tier: state.tier,
            isPhone: state.isPhone,
            tierReason: state.tierReason,
            quality: state.quality,
            renderer: state.renderer,
            station: state.station,
            focus: state.focus,
            renderPaused: state.renderPaused,
            asleep: state.asleep,
            contextLost: state.contextLost,
        }))
    );

    useEffect(() => {
        let lastFrames = frameStats.frames;
        let lastAt = performance.now();
        const id = window.setInterval(() => {
            const now = performance.now();
            const frames = frameStats.frames;
            const fps = ((frames - lastFrames) * 1000) / Math.max(1, now - lastAt);
            lastFrames = frames;
            lastAt = now;
            setSample({
                fps,
                frames,
                calls: frameStats.calls,
                triangles: frameStats.triangles,
                textures: frameStats.textures,
                geometries: frameStats.geometries,
                cacheMB: (frameStats.textureBytes || textureCache.bytes) / MB,
                gpuMB: textureMeter.current ? textureMeter.current.bytes / MB : -1,
                gpuCount: textureMeter.current?.count ?? 0,
                idleMs: frameStats.lastFrameAt ? now - frameStats.lastFrameAt : 0,
                bake: bakeRow(),
                canvas: `${renderDiag.dpr.toFixed(2)}x · ${renderDiag.bufferW}×${renderDiag.bufferH}`,
                dprs: `${renderDiag.range[0]}–${renderDiag.range[1]} · ${renderDiag.still} / ${renderDiag.moving}`,
                cadence: renderDiag.cadenceHz ? `${renderDiag.cadenceHz.toFixed(0)} Hz${renderDiag.frameCap ? " · FRAME CAP" : ""}` : "not measured",
                frameCap: renderDiag.frameCap,
                monitor: renderDiag.monitor || "—",
            });
        }, 250);
        return () => window.clearInterval(id);
    }, []);

    const budget = TIER_BUDGETS[room.tier];
    const textureMB = textureBudgetBytes(room.tier, room.isPhone) / MB;
    const over = (value: number, limit: number) => (value > limit ? "text-[#ff8a7a]" : "text-[#9EC294]");
    const rows: Array<[string, string, string?]> = sample
        ? [
              ["fps", sample.fps.toFixed(0)],
              ["frames", String(sample.frames)],
              ["draw calls", `${sample.calls} / ${budget.maxDrawCalls}`, over(sample.calls, budget.maxDrawCalls)],
              ["triangles", `${(sample.triangles / 1000).toFixed(1)}k / ${budget.maxTriangles / 1000}k`, over(sample.triangles, budget.maxTriangles)],
              ["textures", String(sample.textures)],
              ["geometries", String(sample.geometries)],
              ["tex cache", `${sample.cacheMB.toFixed(1)} MB`],
              ...(sample.gpuMB >= 0
                  ? ([["GPU textures", `${sample.gpuMB.toFixed(1)} / ${textureMB} MB (${sample.gpuCount})`, over(sample.gpuMB, textureMB)]] as Array<[string, string, string]>)
                  : []),
              ["bake", sample.bake],
              ["canvas", sample.canvas],
              ["dpr", sample.dprs],
              ["rAF cadence", sample.cadence, sample.frameCap ? "text-[#ffcf6b]" : undefined],
              ["monitor", sample.monitor],
              ["last frame", sample.idleMs > 1000 ? `${(sample.idleMs / 1000).toFixed(1)} s ago` : "now"],
          ]
        : [];

    return (
        <div
            aria-hidden
            className="pointer-events-none absolute bottom-28 right-3 z-[44] w-60 rounded-xl border border-white/15 bg-black/75 p-3 font-mono text-[10px] leading-relaxed text-zinc-200 backdrop-blur-sm xl:bottom-6"
        >
            <p className="mb-1 font-bold uppercase tracking-[0.2em] text-[#9EC294]">Room debug</p>
            {rows.map(([name, value, tone]) => (
                <div key={name} className="flex justify-between gap-2">
                    <span className="text-zinc-400">{name}</span>
                    <span className={tone ?? "text-white"}>{value}</span>
                </div>
            ))}
            <div className="mt-1.5 border-t border-white/10 pt-1.5">
                <div className="flex justify-between gap-2">
                    <span className="text-zinc-400">tier</span>
                    <span className="text-white">
                        {room.tier} ({room.quality}) · {tierSource(room.tierReason)}
                    </span>
                </div>
                <p className="truncate text-zinc-400" title={room.tierReason}>
                    {room.tierReason || "—"}
                </p>
                <p className="truncate text-zinc-500" title={room.renderer ?? ""}>
                    {room.renderer ?? "renderer unknown"}
                </p>
                <p className="text-zinc-400">
                    {room.station} · {room.focus}
                    {room.renderPaused ? " · paused" : ""}
                    {room.asleep ? " · asleep" : ""}
                    {room.contextLost ? " · CONTEXT LOST" : ""}
                </p>
            </div>
        </div>
    );
}

/** ?debug=room: render counters polled from frame-stats at 4 Hz, the tier and why, and the render policy flags */
export function DebugOverlay() {
    const debug = useRoomStore((state) => state.debug);
    return debug ? <DebugPanel /> : null;
}
