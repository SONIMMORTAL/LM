/**
 * One resource for several holders: made on first use, dropped when the last holder lets go,
 * made afresh if anyone asks again. The TV corner's decal sheet uses it (components/room/
 * textures/crt-canvas): the TV's bezel print and the DVD tower's badge share one texture. Pure,
 * so the tests can walk the counting.
 */
export interface SharedResource<T> {
    /** The current resource, made if there is none. Doesn't hold it */
    peek(): T;
    /** Hold the current resource (made if there is none): it, and the function that lets go (once) */
    hold(): { value: T; release: () => void };
    /** The current resource if there is one, without making it */
    readonly current: T | null;
    /** How many hold the current resource */
    readonly holders: number;
}

export function sharedResource<T>(make: () => T, drop: (value: T) => void): SharedResource<T> {
    let entry: { value: T; holders: number } | null = null;
    const ensure = () => (entry ??= { value: make(), holders: 0 });
    return {
        peek: () => ensure().value,
        hold() {
            const held = ensure();
            held.holders += 1;
            let holding = true;
            const release = () => {
                if (!holding) return;
                holding = false;
                held.holders -= 1;
                if (held.holders > 0) return;
                if (entry === held) entry = null;
                drop(held.value);
            };
            return { value: held.value, release };
        },
        get current() {
            return entry?.value ?? null;
        },
        get holders() {
            return entry?.holders ?? 0;
        },
    };
}

/**
 * Point `holder.map` at `current`. A different texture it held (one made for it during render
 * and let go since, its last holder having unmounted first) is disposed again, in case a frame
 * uploaded it in between. True when the map changed, so the caller can ask for a frame.
 */
export function swapToCurrent<T extends { dispose(): void }>(holder: { map: T | null }, current: T): boolean {
    const stale = holder.map;
    if (stale === current) return false;
    holder.map = current;
    stale?.dispose();
    return true;
}
