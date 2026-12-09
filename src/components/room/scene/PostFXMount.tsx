"use client";
"use no memo";

import { Suspense, lazy, useEffect } from "react";
import { useThree } from "@react-three/fiber";
import { setFilmDebugHook, useFilmLookActive, useFilmStore } from "../materials/postfxSettings";
import { useRoomStore } from "../store";

/**
 * The film look (PostFX) in its own chunk: only desktops on Mid or High with the look on ever
 * download it; Low, phones and "Film look: off" never do. Until the chunk lands (or when the
 * look is switched off) R3F draws the scene straight onto the canvas as before.
 */
const PostFX = lazy(() => import("./PostFX"));

/** ?debug=room only: window.__roomFilm (postfxSettings FilmDebugHook) */
function FilmDebug() {
    const gl = useThree((state) => state.gl);
    const invalidate = useThree((state) => state.invalidate);
    useEffect(() => {
        setFilmDebugHook({
            setChoice: (choice) => useFilmStore.getState().setChoice(choice),
            state: () => {
                const { choice, forced, supported, slowRenderer } = useFilmStore.getState();
                return { choice, forced, supported, slowRenderer };
            },
            invalidate,
            renderer: gl,
        });
        return () => setFilmDebugHook(undefined);
    }, [gl, invalidate]);
    return null;
}

export function PostFXMount() {
    const active = useFilmLookActive();
    const debug = useRoomStore((state) => state.debug);
    return (
        <>
            {debug && <FilmDebug />}
            {active && (
                <Suspense fallback={null}>
                    <PostFX />
                </Suspense>
            )}
        </>
    );
}
