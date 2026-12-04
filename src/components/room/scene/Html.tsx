"use client";
"use no memo";

import { useCallback, useLayoutEffect, useRef, type CSSProperties, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useFrame, useThree } from "@react-three/fiber";
import { OrthographicCamera, PerspectiveCamera, Vector3, type Camera, type Group } from "three";

/**
 * A DOM label pinned to a point in the scene: a drop-in for the subset of drei's <Html> the
 * room uses (position, center, zIndexRange, pointerEvents, className, style).
 *
 * drei's version unmounts its React root synchronously in an effect cleanup. When the whole
 * room unmounts because the visitor follows a link to another page, that cleanup runs inside
 * React DOM's commit, and React reports "Attempted to synchronously unmount a root while React
 * was already rendering". This one lets the commit finish first, then unmounts.
 */

interface HtmlProps {
    position?: readonly [number, number, number];
    center?: boolean;
    /** z-index from nearest to farthest, as in drei */
    zIndexRange?: readonly [number, number];
    pointerEvents?: CSSProperties["pointerEvents"];
    className?: string;
    style?: CSSProperties;
    children?: ReactNode;
}

const _object = new Vector3();
const _camera = new Vector3();
const _direction = new Vector3();

function behindCamera(object: Group, camera: Camera): boolean {
    _object.setFromMatrixPosition(object.matrixWorld);
    _camera.setFromMatrixPosition(camera.matrixWorld);
    camera.getWorldDirection(_direction);
    return _object.sub(_camera).angleTo(_direction) > Math.PI / 2;
}

function zIndexFor(object: Group, camera: Camera, range: readonly [number, number]): number | null {
    if (!(camera instanceof PerspectiveCamera || camera instanceof OrthographicCamera)) return null;
    _object.setFromMatrixPosition(object.matrixWorld);
    _camera.setFromMatrixPosition(camera.matrixWorld);
    const distance = _object.distanceTo(_camera);
    const a = (range[1] - range[0]) / (camera.far - camera.near);
    const b = range[1] - a * camera.far;
    return Math.round(a * distance + b);
}

interface LabelState {
    el: HTMLDivElement;
    root: Root;
    shown: boolean;
    x: number;
    y: number;
    zoom: number;
}

export function Html({ position, center = false, zIndexRange = [16777271, 0], pointerEvents = "auto", className, style, children }: HtmlProps) {
    const gl = useThree((state) => state.gl);
    const camera = useThree((state) => state.camera);
    const size = useThree((state) => state.size);
    const connected = useThree((state) => state.events.connected) as HTMLElement | undefined;
    const group = useRef<Group>(null);
    const label = useRef<LabelState | null>(null);

    const target = connected ?? (gl.domElement.parentNode as HTMLElement | null);

    /** Moves the label to its point on screen */
    const place = useCallback(() => {
        const object = group.current;
        const state = label.current;
        if (!object || !state) return;
        camera.updateMatrixWorld();
        object.updateWorldMatrix(true, false);
        _object.setFromMatrixPosition(object.matrixWorld).project(camera);
        const x = _object.x * (size.width / 2) + size.width / 2;
        const y = -(_object.y * (size.height / 2)) + size.height / 2;
        const zoom = camera instanceof OrthographicCamera ? camera.zoom : 1;
        if (Math.abs(state.x - x) < 0.001 && Math.abs(state.y - y) < 0.001 && state.zoom === zoom) return;
        state.x = x;
        state.y = y;
        state.zoom = zoom;
        const visible = !behindCamera(object, camera);
        if (visible !== state.shown) {
            state.shown = visible;
            state.el.style.display = visible ? "block" : "none";
        }
        const z = zIndexFor(object, camera, zIndexRange);
        if (z !== null) state.el.style.zIndex = `${z}`;
        state.el.style.transform = `translate3d(${x}px,${y}px,0)`;
    }, [camera, size, zIndexRange]);

    useLayoutEffect(() => {
        if (!target) return;
        const el = document.createElement("div");
        el.style.cssText = "position:absolute;top:0;left:0;transform-origin:0 0;will-change:transform;";
        const root = createRoot(el);
        label.current = { el, root, shown: true, x: Number.NaN, y: Number.NaN, zoom: Number.NaN };
        // Start where it belongs, not in the corner until the next frame
        place();
        target.appendChild(el);
        return () => {
            label.current = null;
            el.style.display = "none";
            // Unmount after React has finished the commit that removed us
            setTimeout(() => {
                root.unmount();
                el.remove();
            }, 0);
        };
        // place is re-run every frame; mounting only depends on where the label lives
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [target]);

    useLayoutEffect(() => {
        const state = label.current;
        if (!state) return;
        state.el.style.pointerEvents = pointerEvents ?? "auto";
        state.root.render(
            <div className={className} style={{ position: "absolute", transform: center ? "translate3d(-50%,-50%,0)" : undefined, ...style }}>
                {children}
            </div>
        );
    });

    useFrame(place);

    return <group ref={group} position={position ? [position[0], position[1], position[2]] : undefined} />;
}
