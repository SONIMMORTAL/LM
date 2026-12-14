"use client";

/**
 * Who, besides the room's own ambient loops, wants frames and wants the room kept awake. Module
 * state (like Ticker's `continuous` set) that the room's clock (Ticker) reads:
 *  - a pace: frames a second at somebody's own rate (the cashier breathing at 20 while nothing
 *    else in the room moves). The largest one asked for wins. 0 takes the entry away.
 *  - an awake hold: keep the room awake until this long after the visitor's last touch
 *    (Infinity: never sleep). The longest wins. 0 takes it away.
 *  - mid-move: somebody is in a move that should finish before the room sleeps (Ticker waits a
 *    bounded while for it).
 * Nothing here draws or sets a timer: with every entry gone the room behaves exactly as it did.
 * The cashier is the only user today (scene/Cashier), and he sets all three to nothing whenever
 * he is out of the picture, still (reduced motion) or the room is not drawing.
 */

const paces = new Map<string, number>();
const holds = new Map<string, number>();
const moves = new Set<string>();
const listeners = new Set<() => void>();

function changed(): void {
    listeners.forEach((listener) => listener());
}

export function setPace(key: string, fps: number): void {
    const now = fps > 0 ? fps : 0;
    if ((paces.get(key) ?? 0) === now) return;
    if (now > 0) paces.set(key, now);
    else paces.delete(key);
    changed();
}

/** The frame rate asked for, frames a second; 0: nobody asks */
export function paceFps(): number {
    let most = 0;
    for (const fps of paces.values()) if (fps > most) most = fps;
    return most;
}

export function setAwakeHold(key: string, ms: number): void {
    const now = ms > 0 ? ms : 0;
    if ((holds.get(key) ?? 0) === now) return;
    if (now > 0) holds.set(key, now);
    else holds.delete(key);
    changed();
}

/** How long after the visitor's last touch the room is asked to stay awake, milliseconds; 0: nobody asks; Infinity: never sleep */
export function awakeHoldMs(): number {
    let most = 0;
    for (const ms of holds.values()) if (ms > most) most = ms;
    return most;
}

export function setMidMove(key: string, on: boolean): void {
    if (moves.has(key) === on) return;
    if (on) moves.add(key);
    else moves.delete(key);
    changed();
}

export function midMove(): boolean {
    return moves.size > 0;
}

/** Told whenever a pace, a hold or a mid-move changes (Ticker starts or stops its clock and looks at its sleep timer again) */
export function onPaceChange(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

/**
 * When the visitor last did anything, as the room's sleep timer counts it (Ticker writes it:
 * pointer, wheel, touch, keys, a station change, a tap on the cashier), performance.now()
 * milliseconds. The cashier reads how much of the awake window is left from it.
 */
const attention = { lastInput: 0 };

export function markInput(now: number): void {
    attention.lastInput = now;
}

export function idleMs(now: number): number {
    return Math.max(0, now - attention.lastInput);
}
