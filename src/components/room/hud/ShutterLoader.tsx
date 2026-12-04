"use client";

import { useEffect, useRef, useState } from "react";
import { useProgress } from "@react-three/drei";
import { playRoomSfx, useRoomStore } from "../store";

/*
 * Galvanised corrugation: each 26px slat is a rounded ridge (light on top, shadow under),
 * lit from the street lamp above, with grime pooling toward the bottom rail.
 */
const SLATS =
    "repeating-linear-gradient(180deg, #5b5f64 0px, #8c9096 3px, #c9ccd0 8px, #e9ebed 12px, #b5b9be 17px, #7d8187 22px, #4e5257 25px, #3d4045 26px)";
const LIGHT = "linear-gradient(180deg, rgba(255,246,228,0.16) 0%, rgba(0,0,0,0) 38%, rgba(0,0,0,0.28) 100%)";
const GRIME =
    "radial-gradient(120% 60% at 18% 100%, rgba(42,30,20,0.38), transparent 60%), radial-gradient(90% 50% at 85% 96%, rgba(42,30,20,0.3), transparent 55%)";

/** The roll-up, seconds: hitch up, drop back, then the long pull */
const ROLL_S = 1.44;

/** GSAP-style curves as CSS easings */
const EASE = {
    cubicOut: "cubic-bezier(0.215, 0.61, 0.355, 1)",
    cubicIn: "cubic-bezier(0.55, 0.055, 0.675, 0.19)",
    quadIn: "cubic-bezier(0.55, 0.085, 0.68, 0.53)",
    quartInOut: "cubic-bezier(0.77, 0, 0.175, 1)",
};

/**
 * The roll-up shutter over the stage while the room loads: "LOADING n%" from the store's
 * progress (and drei's loader for anything that goes through three's loaders). It waits for
 * the intro, then rolls up once P0 is ready, with a hitch and a clunk like a real one, and
 * the camera glides in from the street as it goes. Under reduced motion it fades. Unmounts
 * itself when it's up.
 */
export function ShutterLoader() {
    const introDone = useRoomStore((state) => state.introDone);
    const ready = useRoomStore((state) => state.ready);
    const loadProgress = useRoomStore((state) => state.loadProgress);
    const reducedMotion = useRoomStore((state) => state.reducedMotion);
    const { progress: loaderProgress, total: loaderTotal } = useProgress();
    const [gone, setGone] = useState(false);
    const curtainRef = useRef<HTMLDivElement>(null);
    const housingRef = useRef<HTMLDivElement>(null);

    const fraction = ready ? 1 : loaderTotal > 0 ? loadProgress * 0.75 + (loaderProgress / 100) * 0.25 : loadProgress;
    const percent = Math.min(100, Math.round(fraction * 100));

    useEffect(() => {
        if (!introDone || !ready || gone) return;
        const curtain = curtainRef.current;
        const housing = housingRef.current;
        if (!curtain || !housing) return;
        // The camera starts its glide in from the street as the shutter lifts
        useRoomStore.getState().enter();

        let animations: Animation[];
        if (reducedMotion) {
            const fade = { opacity: [1, 0] };
            const timing: KeyframeAnimationOptions = { duration: 450, easing: "ease-out", fill: "forwards" };
            animations = [curtain.animate(fade, timing), housing.animate(fade, timing)];
        } else {
            playRoomSfx("clunk");
            animations = [
                // The hitch: it catches, drops back a little, then the spring takes it
                curtain.animate(
                    [
                        { transform: "translateY(0%)", easing: EASE.cubicOut },
                        { transform: "translateY(-6%)", offset: 0.2 / ROLL_S, easing: EASE.quadIn },
                        { transform: "translateY(-4.5%)", offset: 0.34 / ROLL_S, easing: EASE.quartInOut },
                        { transform: "translateY(-104%)" },
                    ],
                    { duration: ROLL_S * 1000, fill: "forwards" }
                ),
                housing.animate([{ transform: "translateY(0%)", opacity: 1 }, { transform: "translateY(-100%)", opacity: 0 }], {
                    duration: 400,
                    delay: (ROLL_S - 0.25) * 1000,
                    easing: EASE.cubicIn,
                    fill: "forwards",
                }),
            ];
        }
        let cancelled = false;
        Promise.all(animations.map((animation) => animation.finished)).then(
            () => {
                if (!cancelled) setGone(true);
            },
            () => undefined
        );
        return () => {
            cancelled = true;
            animations.forEach((animation) => animation.cancel());
        };
    }, [introDone, ready, gone, reducedMotion]);

    if (gone) return null;

    return (
        <div className="absolute inset-0 z-[45] overflow-hidden" aria-hidden={ready && introDone}>
            <div
                ref={curtainRef}
                role="progressbar"
                aria-label="Opening the trap house"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={percent}
                className="absolute inset-0 will-change-transform"
                style={{ backgroundImage: `${GRIME}, ${LIGHT}, ${SLATS}` }}
            >
                {/* The tag: LOAF RECORDS sprayed in white tiger camo, outlined in black */}
                <div className="absolute inset-x-0 top-[24%] flex flex-col items-center px-6 text-center">
                    <span
                        className="font-display uppercase leading-[0.82] tracking-[0.02em] text-transparent [-webkit-text-stroke:2px_#141714] [paint-order:stroke_fill]"
                        style={{
                            fontSize: "clamp(4.2rem, 15vw, 13rem)",
                            backgroundImage: "url(/brand/tiger-camo-tile.webp)",
                            backgroundSize: "300px 300px",
                            WebkitBackgroundClip: "text",
                            backgroundClip: "text",
                            filter: "drop-shadow(0 6px 0 rgba(20,23,20,0.55)) drop-shadow(0 14px 22px rgba(0,0,0,0.35))",
                            transform: "rotate(-3deg)",
                        }}
                    >
                        Loaf Records
                    </span>
                    <span
                        className="mt-3 rounded-sm bg-[#141714] px-3 py-1 font-mono text-[10px] font-bold uppercase tracking-[0.42em] text-[#9EC294] sm:text-xs"
                        style={{ transform: "rotate(-3deg)" }}
                    >
                        Trap house · Brooklyn NY
                    </span>
                </div>

                {/* Stencilled load counter on a strip of gaffer tape */}
                <div className="absolute inset-x-0 bottom-[15%] flex flex-col items-center gap-3">
                    <div className="flex items-baseline gap-3 rounded-[3px] bg-[#141714]/90 px-4 py-2 shadow-[0_3px_0_rgba(0,0,0,0.35)]">
                        <span className="font-mono text-[10px] font-bold uppercase tracking-[0.4em] text-zinc-300">
                            {ready ? (introDone ? "Opening" : "Ready") : "Loading"}
                        </span>
                        <span className="min-w-[4ch] text-right font-display text-3xl leading-none text-white tabular-nums">{percent}%</span>
                    </div>
                    <div className="h-1 w-48 overflow-hidden rounded-full bg-[#141714]/40">
                        <div className="h-full bg-[#9EC294] transition-[width] duration-300 ease-out" style={{ width: `${percent}%` }} />
                    </div>
                </div>

                {/* Bottom rail: the handle and the padlock hasp */}
                <div className="absolute inset-x-0 bottom-0 h-7 border-t-2 border-[#2b2e31] bg-gradient-to-b from-[#6b6f74] to-[#34373b] shadow-[0_-4px_10px_rgba(0,0,0,0.35)]">
                    <span className="absolute left-1/2 top-1.5 h-3 w-24 -translate-x-1/2 rounded-full border-2 border-[#1c1e21] bg-gradient-to-b from-[#d9dcdf] to-[#8c9096]" />
                    <span className="absolute right-[18%] top-1 h-4 w-3 rounded-[2px] bg-[#b08d3a] shadow-[inset_0_-2px_0_rgba(0,0,0,0.35)]" />
                </div>
            </div>

            {/* The housing the shutter rolls up into */}
            <div
                ref={housingRef}
                className="absolute inset-x-0 top-0 h-10 border-b-2 border-[#1c1e21] bg-gradient-to-b from-[#2f3236] to-[#4b4f54] shadow-[0_6px_14px_rgba(0,0,0,0.45)]"
            >
                <div aria-hidden className="tiger-camo-strip h-1.5 w-full opacity-80" />
                {[8, 30, 50, 70, 92].map((left) => (
                    <span
                        key={left}
                        className="absolute top-4 h-2 w-2 rounded-full bg-gradient-to-br from-[#c9ccd0] to-[#55595e]"
                        style={{ left: `${left}%` }}
                    />
                ))}
            </div>
        </div>
    );
}
