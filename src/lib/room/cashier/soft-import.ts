/**
 * A lazy chunk that is allowed to be missing. The cashier is decoration: if his code (or his
 * speech bubble's) can't be downloaded, a few seconds after the room has opened, the import's
 * rejection must not reach the room's error boundary, which would throw the whole 3D room away
 * for the still poster. The import resolves to `fallback` instead (a component that renders
 * nothing) and `onFail` is told once.
 */
export function softImport<T>(load: () => Promise<{ default: T }>, fallback: T, onFail: (error: unknown) => void): Promise<{ default: T }> {
    let chunk: Promise<{ default: T }>;
    try {
        chunk = load();
    } catch (error) {
        chunk = Promise.reject(error);
    }
    return chunk.catch((error: unknown) => {
        onFail(error);
        return { default: fallback };
    });
}
