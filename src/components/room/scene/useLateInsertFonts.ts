"use client";

import { useEffect, useState } from "react";
import { insertFontsLoaded, whenInsertFontsReady, whenInsertFontsSettled } from "../textures/insert-canvas";

/**
 * 0, then 1 if the site's fonts (Bebas Neue, Inter) arrive after whenInsertFontsReady's 1.5 s
 * wait gave up on them. A canvas print painted once after that wait (the TV's picture and bezel,
 * the DVD tower's spines, sleeves and badge) puts this in its effect's dependencies, so it paints
 * again with the real faces: one repaint and one frame, never a loop, so the idle room still
 * draws nothing.
 */
export function useLateInsertFonts(): number {
    const [late, setLate] = useState(0);
    useEffect(() => {
        let alive = true;
        void whenInsertFontsReady().then(() => {
            if (!alive || insertFontsLoaded()) return;
            void whenInsertFontsSettled().then((loaded) => {
                if (alive && loaded) setLate(1);
            });
        });
        return () => {
            alive = false;
        };
    }, []);
    return late;
}
