"use client";

/**
 * The cashier's code is its own chunk (scene/Cashier, loaded after the room is ready), but the
 * room has to end him when it unmounts, synchronously, as it ends the baked room. The chunk
 * registers how when it loads; RoomExperience calls this either way. A room that unmounts before
 * the chunk ever loaded has nothing to end.
 */
let disposer: (() => void) | null = null;

export function registerCashierDisposer(dispose: () => void): void {
    disposer = dispose;
}

/** His files, his mixer and his routine's state: gone, so the next visit to the room starts him afresh */
export function disposeCashierIfLoaded(): void {
    disposer?.();
}
