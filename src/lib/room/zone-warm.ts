/**
 * Counts the lazy zones that are showing and tells waiters once all of them are. Pure, so
 * `node --test` walks it; scene/ZoneLoader holds the room's one counter. A waiter can leave
 * before then (its unsubscribe), so nothing it holds (a renderer, a scene, the baked room)
 * stays reachable from here after it's gone.
 */
export interface WarmCounter {
    /** A zone started (+1) or stopped (-1) showing */
    warmed: (delta: number) => void;
    /** Calls `callback` once every zone shows (at once if they already do); returns an unsubscribe */
    onWarm: (callback: () => void) => () => void;
    /** Waiters still registered (for the tests) */
    waiting: () => number;
}

export function createWarmCounter(count: number): WarmCounter {
    let warm = 0;
    const waiters = new Set<() => void>();
    return {
        warmed(delta) {
            warm += delta;
            if (warm < count) return;
            const due = [...waiters];
            waiters.clear();
            due.forEach((callback) => callback());
        },
        onWarm(callback) {
            if (warm >= count) {
                callback();
                return () => {};
            }
            waiters.add(callback);
            return () => {
                waiters.delete(callback);
            };
        },
        waiting: () => waiters.size,
    };
}
