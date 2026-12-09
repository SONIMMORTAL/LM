"use client";
"use no memo";

import { create } from "zustand";
import { selectFilmBaked, useRoomStore } from "../store";
import {
    FILM_CHOICE_KEY,
    FILM_PARAM,
    FILM_SLOW_KEY,
    filmLookAvailable,
    filmLookOn,
    parseFilmChoice,
    type FilmChoice,
} from "./postfxPolicy";

/**
 * The film look's preference, beside the room store (which stays the room's own): the
 * visitor's choice (saved), whether this GPU can run it (the canvas checks), and the renderer
 * the Auto guard found too slow (this visit only). The HUD reads `useFilmLook` for a "Film look" toggle;
 * the scene reads `useFilmLookActive` to mount the pipeline.
 */

interface FilmState {
    choice: FilmChoice;
    /** ?film= for this visit only: wins over the saved choice and isn't saved */
    forced: FilmChoice | null;
    /** Half-float render targets: null until a canvas has checked */
    supported: boolean | null;
    /** The renderer string Auto switched it off for, this visit (never saved: see FILM_SLOW_KEY) */
    slowRenderer: string | null;
    setChoice: (choice: FilmChoice) => void;
    setSupported: (supported: boolean) => void;
    markSlow: (renderer: string | null) => void;
}

function read(key: string): string | null {
    try {
        return localStorage.getItem(key);
    } catch {
        return null;
    }
}

function write(key: string, value: string | null): void {
    try {
        if (value === null) localStorage.removeItem(key);
        else localStorage.setItem(key, value);
    } catch {
        /* private mode: the choice lasts this visit */
    }
}

function readForced(): FilmChoice | null {
    try {
        return parseFilmChoice(new URLSearchParams(window.location.search).get(FILM_PARAM));
    } catch {
        return null;
    }
}

const browser = typeof window !== "undefined";

export const useFilmStore = create<FilmState>()((set) => ({
    choice: (browser && parseFilmChoice(read(FILM_CHOICE_KEY))) || "auto",
    forced: browser ? readForced() : null,
    supported: null,
    slowRenderer: null,
    setChoice: (choice) => {
        write(FILM_CHOICE_KEY, choice === "auto" ? null : choice);
        set({ choice, forced: null });
    },
    setSupported: (supported) => set({ supported }),
    markSlow: (renderer) => set({ slowRenderer: renderer ?? "" }),
}));

// The guard used to save its verdict per renderer; a frame cap made it stick. Forget old ones
if (browser) write(FILM_SLOW_KEY, null);

function effectiveChoice(film: Pick<FilmState, "choice" | "forced">): FilmChoice {
    return film.forced ?? film.choice;
}

/** Whether the pipeline should run on this canvas right now */
export function useFilmLookActive(): boolean {
    const tier = useRoomStore((state) => state.tier);
    const isPhone = useRoomStore((state) => state.isPhone);
    const renderer = useRoomStore((state) => state.renderer);
    const choice = useFilmStore(effectiveChoice);
    const supported = useFilmStore((state) => state.supported);
    const slowRenderer = useFilmStore((state) => state.slowRenderer);
    const baked = useRoomStore(selectFilmBaked);
    return filmLookOn({ tier, isPhone, supported, choice, slow: slowRenderer !== null && slowRenderer === (renderer ?? ""), baked });
}

export interface FilmLookControl {
    /** Show the toggle: desktop Mid or High, on a GPU that can run it */
    available: boolean;
    /** The film look is drawing */
    on: boolean;
    choice: FilmChoice;
    /** Flip it, saved as an explicit on or off */
    toggle: () => void;
    /** Auto, on or off; "auto" clears the saved choice */
    setChoice: (choice: FilmChoice) => void;
}

/**
 * The HUD's hook for a "Film look" item in the Quality menu (a menuitemcheckbox whose
 * aria-checked is `on`, rendered only when `available`):
 *   const film = useFilmLook();
 *   film.available && <button role="menuitemcheckbox" aria-checked={film.on} onClick={film.toggle}>Film look</button>
 */
export function useFilmLook(): FilmLookControl {
    const tier = useRoomStore((state) => state.tier);
    const isPhone = useRoomStore((state) => state.isPhone);
    const supported = useFilmStore((state) => state.supported);
    const choice = useFilmStore(effectiveChoice);
    const on = useFilmLookActive();
    const setChoice = useFilmStore((state) => state.setChoice);
    const baked = useRoomStore(selectFilmBaked);
    return {
        available: filmLookAvailable(tier, isPhone, supported, baked),
        on,
        choice,
        toggle: () => setChoice(on ? "off" : "on"),
        setChoice,
    };
}

/**
 * ?debug=room: window.__roomFilm, to switch and tune the look from the console. PostFXMount
 * installs it; the running pipeline adds its strengths (`tuning`) and live uniforms.
 *   __roomFilm.setChoice("off"); __roomFilm.tuning.bloom = 1.4; __roomFilm.invalidate()
 */
export interface FilmDebugHook {
    setChoice: (choice: FilmChoice) => void;
    state: () => Pick<FilmState, "choice" | "forced" | "supported" | "slowRenderer">;
    invalidate: () => void;
    renderer: unknown;
    tuning?: Record<string, number>;
    uniforms?: Record<string, unknown>;
}

export function filmDebugHook(): FilmDebugHook | undefined {
    return typeof window === "undefined" ? undefined : (window as unknown as { __roomFilm?: FilmDebugHook }).__roomFilm;
}

export function setFilmDebugHook(hook: FilmDebugHook | undefined): void {
    const target = window as unknown as { __roomFilm?: FilmDebugHook };
    if (hook) target.__roomFilm = hook;
    else delete target.__roomFilm;
}
