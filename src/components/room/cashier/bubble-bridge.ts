"use client";

/**
 * Where the cashier's head is on screen, written by scene/Cashier whenever a frame is drawn with
 * him in it and read by hud/CashierBubble, which moves itself by a direct style write: no React
 * render and no frames of its own. Outside the store because it changes every frame while he or
 * the camera moves (the same pattern as store stationDrag).
 */
export interface CashierHead {
    /** A point just over his hair, CSS px from the stage's top-left */
    x: number;
    y: number;
    /** His head's height on screen, px (hair to chin, about): where his face is under the point */
    size: number;
    /** The point is in front of the camera and inside the stage, and he is drawn */
    onScreen: boolean;
}

export const cashierHead: CashierHead = { x: 0, y: 0, size: 0, onScreen: false };

const listeners = new Set<() => void>();

/** The bubble listens while it is up */
export function onCashierHead(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

export function writeCashierHead(x: number, y: number, size: number, onScreen: boolean): void {
    if (cashierHead.onScreen === onScreen && Math.abs(cashierHead.x - x) < 0.25 && Math.abs(cashierHead.y - y) < 0.25 && Math.abs(cashierHead.size - size) < 0.5) return;
    cashierHead.x = x;
    cashierHead.y = y;
    cashierHead.size = size;
    cashierHead.onScreen = onScreen;
    listeners.forEach((listener) => listener());
}
