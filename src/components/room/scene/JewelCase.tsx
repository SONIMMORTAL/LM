"use client";
"use no memo";

import { useFrame, useThree, type ThreeEvent } from "@react-three/fiber";
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import {
    BoxGeometry,
    BufferAttribute,
    CircleGeometry,
    Color,
    Group,
    MeshBasicMaterial,
    PlaneGeometry,
    Quaternion,
    SRGBColorSpace,
    Texture,
    Vector3,
    type BufferGeometry,
    type Camera,
    type Material,
    type WebGLRenderer,
} from "three";
import { insertLines, type CrateItem, type CrateKind } from "@/lib/room/catalog";
import { damp, settled } from "@/lib/room/crate-math";
import { inspectAnchor } from "@/lib/room/stations";
import { TIER_BUDGETS, type QualityTier } from "@/lib/room/tier";
import { heroDisc, heroPhysical, heroPlaceholder, heroPrint, heroShaded } from "../materials/heroMaterials";
import { createJewelPlastic, disposeJewelPlastic } from "../materials/jewelPlastic";
import { useRoomStore } from "../store";
import { power2Out, power3InOut, Timeline } from "./timeline";
import { loadImage, type AtlasRect } from "../textures/cover-atlas";
import {
    BACK_INSERT_REGIONS,
    drawBackInsert,
    drawBookletPage,
    drawDiscLabel,
    drawFallbackFront,
    drawSpine,
    whenInsertFontsReady,
} from "../textures/insert-canvas";
import { optimizedUrl } from "../textures/optimized-url";
import type { HeroItemProps } from "../types";

// ── Real-world sizes, shared with the crate's instances ─────────────────────

export interface CaseSize {
    width: number;
    height: number;
    depth: number;
}

/** Metres. A jewel case is 142 × 125 × 10.4 mm; the audio book is a deeper 2:3 box; a Norelco cassette case stands 109.5 tall */
export const CASE_SIZES: Record<CrateKind, CaseSize> = {
    cd: { width: 0.142, height: 0.125, depth: 0.0104 },
    book: { width: 0.135, height: 0.19, depth: 0.026 },
    tape: { width: 0.0695, height: 0.1095, depth: 0.017 },
};

/** The printed front each kind shows through its lid, and how far right of centre it sits (the hinge strip is on the left) */
export const FACE_SIZES: Record<CrateKind, { width: number; height: number; x: number }> = {
    cd: { width: 0.12, height: 0.12, x: 0.0075 },
    book: { width: 0.124, height: 0.1856, x: 0 },
    tape: { width: 0.0635, height: 0.1016, x: 0 },
};

/** How far from the lens each kind floats while held: the inspect anchor's direction, at a distance that frames it */
const HERO_DISTANCE: Record<CrateKind, number> = { cd: 0.44, book: 0.56, tape: 0.36 };

const PORTRAIT_BACKOFF = 1.2;

/** The open pose turns the case a little left so the lid's inside and the tray both face the lens */
export const OPEN_YAW = -0.6;

const LIFT_SECONDS = 0.75;
const RETURN_SECONDS = 0.6;
/** How high the arc rises above the crate on the way out (and back in), unless the hero's `arc` says otherwise */
const ARC_RISE = 0.22;
const ARC_UP: readonly [number, number, number] = [0, ARC_RISE, 0];
const PITCH_LIMIT = 0.6;

// ── Geometry helpers ────────────────────────────────────────────────────────

const FACE_SHADE = [0.62, 0.72, 1, 0.3, 0.86, 0.5];

/** Bake a soft key light into a box's vertex colours, per face, for the unlit materials */
export function shadeBox(geometry: BoxGeometry, base: Color, shades: ReadonlyArray<number> = FACE_SHADE): BoxGeometry {
    const count = geometry.getAttribute("position").count;
    const colors = new Float32Array(count * 3);
    const perFace = count / 6;
    for (let i = 0; i < count; i++) {
        const shade = shades[Math.floor(i / perFace)] ?? 1;
        colors[i * 3] = base.r * shade;
        colors[i * 3 + 1] = base.g * shade;
        colors[i * 3 + 2] = base.b * shade;
    }
    geometry.setAttribute("color", new BufferAttribute(colors, 3));
    return geometry;
}

/** A plane whose 0…1 uv covers only `rect` of its texture */
export function regionPlane(width: number, height: number, rect: AtlasRect): PlaneGeometry {
    const geometry = new PlaneGeometry(width, height);
    const uv = geometry.getAttribute("uv");
    for (let i = 0; i < uv.count; i++) {
        uv.setXY(i, rect[0] + uv.getX(i) * rect[2], rect[1] + uv.getY(i) * rect[3]);
    }
    return geometry;
}

export function imageTexture(image: HTMLImageElement): Texture {
    const texture = new Texture(image);
    texture.colorSpace = SRGBColorSpace;
    texture.needsUpdate = true;
    return texture;
}

/** A front for when the real cover won't load */
export function fallbackFrontTexture(item: CrateItem, width: number, height: number): Texture {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (ctx) drawFallbackFront(ctx, item, 0, 0, width, height);
    const texture = new Texture(canvas);
    texture.colorSpace = SRGBColorSpace;
    texture.needsUpdate = true;
    return texture;
}

/** Swap in a part's art. Hero materials start with a placeholder map, so this keeps the program */
export function setMap(material: Material, texture: Texture): void {
    const target = material as MeshBasicMaterial;
    if (!target.map) material.needsUpdate = true;
    target.map = texture;
}

/**
 * Paint and upload a hero's printed parts one per animation frame, so the canvases, the
 * uploads and their mipmaps don't all land in one frame of the lift. Each job returns its
 * texture, which is uploaded (initTexture) before the job's `apply` puts it on a material.
 * Returns the cancel.
 */
export function stageHeroArt(
    gl: WebGLRenderer,
    jobs: ReadonlyArray<{ make: () => Texture; apply: (texture: Texture) => void }>,
    invalidate: () => void
): () => void {
    let index = 0;
    let raf = 0;
    const next = () => {
        const job = jobs[index++];
        if (!job) return;
        const texture = job.make();
        gl.initTexture(texture);
        job.apply(texture);
        invalidate();
        if (index < jobs.length) raf = requestAnimationFrame(next);
    };
    next();
    return () => cancelAnimationFrame(raf);
}

// ── Shared hero behaviour: the arc, the hold, drag-to-turn, the open timeline ──

/** What the crate's gesture layer drives while something is held */
export interface HeroHandle {
    drag(dx: number, dy: number, phase: "start" | "move" | "end"): void;
    turn(direction: 1 | -1): void;
}

let activeHero: HeroHandle | null = null;

/** The held item's controls, for the crate's drag gesture */
export function heroInput(): HeroHandle | null {
    return activeHero;
}

/** Flip the held item front ↔ back (←/→ in inspect). False when nothing is held */
export function turnHero(direction: 1 | -1): boolean {
    if (!activeHero) return false;
    activeHero.turn(direction);
    return true;
}

const easeInOutCubic = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
const smooth01 = (t: number) => {
    const c = Math.min(1, Math.max(0, t));
    return c * c * (3 - 2 * c);
};

function bezier(out: Vector3, a: Vector3, control: Vector3, b: Vector3, t: number): Vector3 {
    const u = 1 - t;
    return out
        .copy(a)
        .multiplyScalar(u * u)
        .addScaledVector(control, 2 * u * t)
        .addScaledVector(b, t * t);
}

const _anchorLocal = new Vector3();
const _control = new Vector3();
const _arc = new Vector3();
const _scale = new Vector3();

/** Where a held item floats: along the inspect anchor's direction, HERO_DISTANCE from the lens, facing it */
function anchorPose(camera: Camera, portrait: boolean, kind: CrateKind, position: Vector3, quaternion: Quaternion): void {
    const [x, y, z] = inspectAnchor(portrait);
    // A portrait screen is narrow: back off so an opened case (lid swung out) still fits across it
    const k = (HERO_DISTANCE[kind] * (portrait ? PORTRAIT_BACKOFF : 1)) / Math.max(-z, 1e-3);
    camera.updateMatrixWorld();
    position.copy(_anchorLocal.set(x * k, y * k, z * k)).applyMatrix4(camera.matrixWorld);
    camera.getWorldQuaternion(quaternion);
}

type FlightMode = "lifting" | "held" | "leaving" | "gone";

interface HeroMotionOptions extends HeroItemProps {
    root: RefObject<Group | null>;
    spin: RefObject<Group | null>;
    /** Extra yaw the open timeline animates */
    openYaw: { value: number };
}

/**
 * The flight out of the crate (a rising arc to the anchor, turning to face the lens), the hold
 * (following the camera), drag-to-turn with a clamped pitch that springs back to the nearest
 * face, and the flight home when `leaving`. Renders on demand: invalidates only while moving.
 */
export function useHeroMotion(options: HeroMotionOptions): void {
    const invalidate = useThree((state) => state.invalidate);
    const latest = useRef(options);
    const motion = useRef({
        mode: (options.from ? "lifting" : "held") as FlightMode,
        t: 0,
        start: new Vector3(),
        startQuat: new Quaternion(),
        end: new Vector3(),
        endQuat: new Quaternion(),
        current: new Vector3(),
        currentQuat: new Quaternion(),
        placed: false,
        yaw: 0,
        pitch: 0,
        yawTarget: 0,
        pitchTarget: 0,
        dragging: false,
        dragBase: [0, 0] as [number, number],
    });

    useEffect(() => {
        latest.current = options;
    });

    // Where the flight starts: the instance's pose in the crate
    useEffect(() => {
        const m = motion.current;
        if (options.from) options.from.decompose(m.start, m.startQuat, _scale);
        // Arriving straight at the anchor still has to tell the store it's held
        if (!options.from && useRoomStore.getState().inspectPhase === "lifting") useRoomStore.getState().setInspectPhase("held");
        invalidate();
        // Only the first `from` matters; a later one is the return target, read when leaving starts
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // Leaving flies home from wherever it is; un-leaving (picked again mid-return) lifts again
    useEffect(() => {
        const m = motion.current;
        const { from, onReturned } = latest.current;
        if (options.leaving) {
            if (!from || useRoomStore.getState().reducedMotion || !m.placed) {
                m.mode = "gone";
                onReturned();
                return;
            }
            from.decompose(m.end, m.endQuat, _scale);
            m.start.copy(m.current);
            m.startQuat.copy(m.currentQuat);
            m.mode = "leaving";
            m.t = 0;
            m.yawTarget = 0;
            m.pitchTarget = 0;
        } else if (m.mode === "leaving") {
            m.start.copy(m.current);
            m.startQuat.copy(m.currentQuat);
            m.mode = "lifting";
            m.t = 0;
        }
        invalidate();
    }, [options.leaving, invalidate]);

    // The crate's gestures and the keyboard reach the held item through this handle
    useEffect(() => {
        if (options.leaving) return;
        const m = motion.current;
        const handle: HeroHandle = {
            drag(dx, dy, phase) {
                if (phase === "start") {
                    m.dragging = true;
                    m.dragBase = [m.yawTarget, m.pitchTarget];
                } else {
                    m.yawTarget = m.dragBase[0] + dx * 0.009;
                    m.pitchTarget = Math.min(PITCH_LIMIT, Math.max(-PITCH_LIMIT, m.dragBase[1] + dy * 0.006));
                }
                if (phase === "end") {
                    // Snap back: upright, showing whichever face is nearer
                    m.dragging = false;
                    m.yawTarget = Math.round(m.yawTarget / Math.PI) * Math.PI;
                    m.pitchTarget = 0;
                }
                invalidate();
            },
            turn(direction) {
                m.yawTarget = Math.round(m.yawTarget / Math.PI) * Math.PI + direction * Math.PI;
                invalidate();
            },
        };
        activeHero = handle;
        return () => {
            if (activeHero === handle) activeHero = null;
        };
    }, [options.leaving, invalidate]);

    useFrame((state, delta) => {
        const root = latest.current.root.current;
        const spin = latest.current.spin.current;
        if (!root || !spin) return;
        const m = motion.current;
        if (m.mode === "gone") return;
        const store = useRoomStore.getState();
        const dt = Math.min(delta, 1 / 20);
        const { kind } = latest.current.item;
        let moving = false;

        if (m.mode === "leaving") {
            m.t = store.reducedMotion ? 1 : Math.min(1, m.t + dt / RETURN_SECONDS);
            const e = easeInOutCubic(m.t);
            const [ax, ay, az] = latest.current.arc ?? ARC_UP;
            _control.copy(m.end).add(_arc.set(ax, ay, az));
            bezier(m.current, m.start, _control, m.end, e);
            m.currentQuat.slerpQuaternions(m.startQuat, m.endQuat, smooth01(e * 1.25));
            moving = true;
            if (m.t >= 1) {
                m.mode = "gone";
                latest.current.onReturned();
            }
        } else {
            anchorPose(state.camera, store.portrait, kind, m.end, m.endQuat);
            if (m.mode === "lifting") {
                m.t = store.reducedMotion ? 1 : Math.min(1, m.t + dt / LIFT_SECONDS);
                const e = easeInOutCubic(m.t);
                const [ax, ay, az] = latest.current.arc ?? ARC_UP;
                _control.copy(m.start).add(_arc.set(ax, ay, az));
                bezier(m.current, m.start, _control, m.end, e);
                m.currentQuat.slerpQuaternions(m.startQuat, m.endQuat, smooth01((e - 0.12) / 0.8));
                moving = true;
                if (m.t >= 1) {
                    m.mode = "held";
                    if (store.inspectPhase === "lifting") store.setInspectPhase("held");
                }
            } else {
                m.current.copy(m.end);
                m.currentQuat.copy(m.endQuat);
            }
        }
        m.placed = true;
        root.position.copy(m.current);
        root.quaternion.copy(m.currentQuat);

        if (m.dragging || store.reducedMotion) {
            m.yaw = m.yawTarget;
            m.pitch = m.pitchTarget;
        } else {
            m.yaw = damp(m.yaw, m.yawTarget, 10, dt);
            m.pitch = damp(m.pitch, m.pitchTarget, 10, dt);
            if (settled(m.yaw, m.yawTarget, 1e-4)) m.yaw = m.yawTarget;
            else moving = true;
            if (settled(m.pitch, m.pitchTarget, 1e-4)) m.pitch = m.pitchTarget;
            else moving = true;
        }
        spin.rotation.set(m.pitch, m.yaw + latest.current.openYaw.value, 0, "XYZ");
        if (moving) invalidate();
    });
}

export interface OpenParts {
    lid: RefObject<Group | null>;
    /** The disc or the cassette: rises out of the tray */
    inner: RefObject<Group | null>;
    /** The booklet or J-card: slides out of the lid */
    booklet: RefObject<Group | null>;
    openYaw: { value: number };
    lidAngle: number;
    innerLift: number;
    innerTurn: number;
    bookletSlide: number;
}

interface OpenRest {
    lidY: number;
    innerZ: number;
    innerTurn: number;
    bookletX: number;
    bookletZ: number;
    bookletTurn: number;
}

/**
 * The open timeline, played when store.inspectPhase becomes "open" and reversed (a little
 * faster) on any other phase (Close, Back, leaving). Under reduced motion it jumps to either end.
 */
export function useOpenTimeline(parts: OpenParts, key: unknown): void {
    const invalidate = useThree((state) => state.invalidate);
    const timelineRef = useRef<Timeline | null>(null);
    const restRef = useRef<OpenRest | null>(null);
    const progressRef = useRef(0);
    useEffect(() => {
        const lid = parts.lid.current;
        const inner = parts.inner.current;
        const booklet = parts.booklet.current;
        if (!lid || !inner || !booklet) return;
        // Built from the parts' rest pose whatever pose they're in now (a rebuilt part set
        // mid-open), then put back at the progress the last timeline had reached
        const rest = (restRef.current ??= {
            lidY: lid.rotation.y,
            innerZ: inner.position.z,
            innerTurn: inner.rotation.z,
            bookletX: booklet.position.x,
            bookletZ: booklet.position.z,
            bookletTurn: booklet.rotation.z,
        });
        const progress = progressRef.current;
        parts.openYaw.value = 0;
        lid.rotation.y = rest.lidY;
        inner.position.z = rest.innerZ;
        inner.rotation.z = rest.innerTurn;
        booklet.position.x = rest.bookletX;
        booklet.position.z = rest.bookletZ;
        booklet.rotation.z = rest.bookletTurn;
        const timeline = new Timeline()
            .to(parts.openYaw, { value: OPEN_YAW }, 0, 0.95, power3InOut)
            .to(lid.rotation, { y: rest.lidY - parts.lidAngle }, 0.05, 0.85, power3InOut)
            .to(inner.position, { z: rest.innerZ + parts.innerLift }, 0.45, 0.6, power2Out)
            .to(inner.rotation, { z: rest.innerTurn + parts.innerTurn }, 0.45, 0.9, power2Out)
            .to(booklet.position, { x: rest.bookletX + parts.bookletSlide, z: rest.bookletZ - 0.0025 }, 0.55, 0.65, power3InOut)
            .to(booklet.rotation, { z: rest.bookletTurn + 0.05 }, 0.55, 0.65, power3InOut);
        timeline.jump(progress);
        timelineRef.current = timeline;

        const apply = (phase: string) => {
            const open = phase === "open";
            if (useRoomStore.getState().reducedMotion) timeline.jump(open ? 1 : 0);
            else if (open) timeline.play(1);
            else if (timeline.progress > 0) timeline.play(-1.4);
            invalidate();
        };
        apply(useRoomStore.getState().inspectPhase);
        const unsubscribe = useRoomStore.subscribe((state, previous) => {
            if (state.inspectPhase !== previous.inspectPhase) apply(state.inspectPhase);
        });
        return () => {
            unsubscribe();
            progressRef.current = timeline.progress;
            if (timelineRef.current === timeline) timelineRef.current = null;
        };
        // The refs and numbers are fixed for a mounted part set; `key` changes with it
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [key, invalidate]);

    useFrame(() => {
        if (timelineRef.current?.step(performance.now())) invalidate();
    });
}

/** Click the held item to open or close it (a drag that ends on it doesn't count) */
export function toggleOpenOnClick(event: ThreeEvent<MouseEvent>): void {
    event.stopPropagation();
    if (event.delta > 4) return;
    const store = useRoomStore.getState();
    if (store.inspectPhase === "held") store.setInspectPhase("open");
    else if (store.inspectPhase === "open") store.setInspectPhase("held");
}

/**
 * Pixel widths for the printed parts. A held case fills well under 1000 device pixels, so 1024
 * is plenty; High on desktop gets 1536 for the small print on the back. The audio book's back
 * insert is 1.3× taller than wide, which keeps it inside every tier's maxTextureSize
 */
export function printWidth(tier: QualityTier): number {
    return tier === "high" && !useRoomStore.getState().isPhone ? 1536 : 1024;
}

// ── The jewel case (and the audio book's box) ───────────────────────────────

interface JewelParts {
    size: CaseSize;
    lidThickness: number;
    trayDepth: number;
    geometries: BufferGeometry[];
    materials: Material[];
    tray: BufferGeometry;
    lidPlate: BufferGeometry;
    face: BufferGeometry;
    back: BufferGeometry;
    spine: BufferGeometry;
    disc: BufferGeometry;
    trayMaterial: Material;
    lidMaterial: Material;
    /** The book's printed lid board shows the cover outside too */
    lidFaceMaterial: Material | null;
    faceMaterial: Material;
    pageMaterial: Material;
    backMaterial: Material;
    spineMaterial: Material;
    discMaterial: Material;
    dispose(): void;
}

function buildJewelParts(item: CrateItem, tier: QualityTier, physical: boolean, placeholder: Texture): JewelParts {
    const kind = item.kind === "book" ? "book" : "cd";
    const size = CASE_SIZES[kind];
    const face = FACE_SIZES[kind];
    const lidThickness = kind === "book" ? 0.0025 : 0.0016;
    // Back to front: tray, the disc on it, the booklet held in the lid, the lid plate
    const trayDepth = size.depth - lidThickness - 0.0035;
    const accent = new Color(item.accent);

    const tray = shadeBox(
        new BoxGeometry(size.width - 0.0008, size.height - 0.0008, trayDepth),
        kind === "book" ? accent.clone().multiplyScalar(0.35) : new Color("#1c1c20")
    );
    const lidPlate =
        kind === "book"
            ? shadeBox(new BoxGeometry(size.width, size.height, lidThickness), accent.clone().multiplyScalar(0.3))
            : new BoxGeometry(size.width, size.height, lidThickness);
    const facePlane = new PlaneGeometry(face.width, face.height);
    const back = regionPlane(size.width - 0.005, size.height - 0.007, BACK_INSERT_REGIONS.back);
    const spine = new PlaneGeometry(size.height * 0.94, trayDepth * 0.86);
    const disc = new CircleGeometry(0.06, 72);

    // All from materials/heroMaterials, whose keepers hold these programs for the whole visit
    const trayMaterial = heroShaded();
    const lidMaterial = kind === "book" ? heroShaded() : createJewelPlastic(physical ? tier : "low");
    const lidFaceMaterial = kind === "book" ? heroPrint(placeholder) : null;
    const faceMaterial = heroPrint(placeholder);
    const pageMaterial = heroPrint(placeholder);
    const backMaterial = heroPrint(placeholder);
    const spineMaterial = heroPrint(placeholder, item.accent);
    const discMaterial = heroDisc(physical, placeholder);

    const geometries = [tray, lidPlate, facePlane, back, spine, disc];
    const materials = [trayMaterial, faceMaterial, pageMaterial, backMaterial, spineMaterial, discMaterial];
    if (lidFaceMaterial) materials.push(lidFaceMaterial);
    return {
        size,
        lidThickness,
        trayDepth,
        geometries,
        materials,
        tray,
        lidPlate,
        face: facePlane,
        back,
        spine,
        disc,
        trayMaterial,
        lidMaterial,
        lidFaceMaterial,
        faceMaterial,
        pageMaterial,
        backMaterial,
        spineMaterial,
        discMaterial,
        dispose() {
            geometries.forEach((geometry) => geometry.dispose());
            materials.forEach((material) => material.dispose());
            if (kind === "book") lidMaterial.dispose();
            else disposeJewelPlastic(lidMaterial);
        },
    };
}

/**
 * The hero jewel case, 142 × 125 × 10.4 mm (the deeper 2:3 box for kind "book"), with named
 * groups Lid / Booklet / InsertFront / Tray / Disc / InsertBack. Arcs from `from` to the
 * inspect anchor, drag-turns, and opens on store.inspectPhase "open": lid 110°, disc lifts,
 * booklet slides out. Cover at the tier's heroCoverWidth, back insert drawn from the real
 * credits (or Lost City's real back art); every texture is disposed when it unmounts.
 */
export function JewelCase(props: HeroItemProps) {
    const { item } = props;
    const tier = useRoomStore((state) => state.tier);
    const invalidate = useThree((state) => state.invalidate);
    const gl = useThree((state) => state.gl);
    const physical = heroPhysical(tier);
    const placeholder = heroPlaceholder(gl);
    const parts = useMemo(() => buildJewelParts(item, tier, physical, placeholder), [item, tier, physical, placeholder]);
    useEffect(() => () => parts.dispose(), [parts]);

    const root = useRef<Group>(null);
    const spin = useRef<Group>(null);
    const lid = useRef<Group>(null);
    const disc = useRef<Group>(null);
    const booklet = useRef<Group>(null);
    const [openYaw] = useState(() => ({ value: 0 }));

    useHeroMotion({ ...props, root, spin, openYaw });
    useOpenTimeline(
        { lid, inner: disc, booklet, openYaw, lidAngle: (110 * Math.PI) / 180, innerLift: 0.032, innerTurn: -0.9, bookletSlide: 0.075 },
        parts
    );

    // Art: the cover at hero size, the printed parts drawn once the fonts are in, one per frame
    useEffect(() => {
        let cancelled = false;
        let cancelStaging = () => {};
        const owned: Texture[] = [];
        const { tracks, tapeTracklists } = useRoomStore.getState();
        const lines = insertLines(item, tracks, tapeTracklists);
        const coverWidth = TIER_BUDGETS[tier].heroCoverWidth;
        const width = printWidth(tier);
        const anisotropy = Math.min(8, gl.capabilities.getMaxAnisotropy());
        const own = (texture: Texture) => {
            texture.anisotropy = anisotropy;
            owned.push(texture);
            return texture;
        };
        Promise.all([
            loadImage(optimizedUrl(item.cover, coverWidth, 85)).catch(() => null),
            item.backCover ? loadImage(optimizedUrl(item.backCover, coverWidth, 85)).catch(() => null) : Promise.resolve(null),
            whenInsertFontsReady(),
        ]).then(([cover, backArt]) => {
            if (cancelled) return;
            const face = FACE_SIZES[item.kind];
            // The back panel's printed height, so the insert keeps its proportions on the taller book box
            const backPanel = BACK_INSERT_REGIONS.back[2];
            const backHeight = (width * backPanel * (parts.size.height - 0.007)) / (parts.size.width - 0.005);
            cancelStaging = stageHeroArt(
                gl,
                [
                    {
                        make: () => own(cover ? imageTexture(cover) : fallbackFrontTexture(item, 640, Math.round((640 * face.height) / face.width))),
                        apply: (front) => {
                            setMap(parts.faceMaterial, front);
                            if (parts.lidFaceMaterial) setMap(parts.lidFaceMaterial, front);
                        },
                    },
                    {
                        make: () => own(drawDiscLabel(item, width / 2, cover)),
                        apply: (label) => setMap(parts.discMaterial, label),
                    },
                    {
                        make: () => own(drawBookletPage(item, lines, width / 2, Math.round(((width / 2) * face.height) / face.width), cover)),
                        apply: (page) => setMap(parts.pageMaterial, page),
                    },
                    {
                        make: () => own(drawBackInsert(item, lines, width, backArt, backHeight)),
                        apply: (back) => setMap(parts.backMaterial, back),
                    },
                    {
                        make: () => own(drawSpine(item, width / 2)),
                        apply: (spine) => {
                            setMap(parts.spineMaterial, spine);
                            (parts.spineMaterial as MeshBasicMaterial).color.set("#ffffff");
                        },
                    },
                ],
                invalidate
            );
        });
        return () => {
            cancelled = true;
            cancelStaging();
            owned.forEach((texture) => texture.dispose());
        };
    }, [item, parts, tier, gl, invalidate]);

    const { size, lidThickness, trayDepth } = parts;
    const face = FACE_SIZES[item.kind];
    const trayZ = -size.depth / 2 + trayDepth / 2;
    const lidZ = size.depth / 2 - lidThickness / 2;
    const isBook = item.kind === "book";

    return (
        <group ref={root} onClick={toggleOpenOnClick}>
            <group ref={spin}>
                <group name="Tray">
                    <mesh geometry={parts.tray} material={parts.trayMaterial} position={[0, 0, trayZ]} />
                    <group name="Disc" ref={disc} position={[0.004, 0, -size.depth / 2 + trayDepth + 0.0005]}>
                        <mesh geometry={parts.disc} material={parts.discMaterial} />
                    </group>
                    <group name="InsertBack">
                        <mesh
                            geometry={parts.back}
                            material={parts.backMaterial}
                            position={[0, 0, -size.depth / 2 - 0.0003]}
                            rotation={[0, Math.PI, 0]}
                        />
                        <mesh
                            geometry={parts.spine}
                            material={parts.spineMaterial}
                            position={[-size.width / 2 - 0.0003, 0, trayZ]}
                            rotation={[0, -Math.PI / 2, Math.PI / 2]}
                        />
                        <mesh
                            geometry={parts.spine}
                            material={parts.spineMaterial}
                            position={[size.width / 2 + 0.0003, 0, trayZ]}
                            rotation={[0, Math.PI / 2, -Math.PI / 2]}
                        />
                    </group>
                </group>
                <group name="Lid" ref={lid} position={[-size.width / 2, 0, lidZ]}>
                    <mesh geometry={parts.lidPlate} material={parts.lidMaterial} position={[size.width / 2, 0, 0]} renderOrder={2} />
                    {isBook && parts.lidFaceMaterial && (
                        <mesh
                            name="InsertFront"
                            geometry={parts.face}
                            material={parts.lidFaceMaterial}
                            position={[size.width / 2 + face.x, 0, lidThickness / 2 + 0.0003]}
                        />
                    )}
                    <group name="Booklet" ref={booklet} position={[size.width / 2 + face.x, 0, -lidThickness / 2 - 0.0008]}>
                        <mesh name={isBook ? undefined : "InsertFront"} geometry={parts.face} material={parts.faceMaterial} position={[0, 0, 0.0003]} />
                        <mesh geometry={parts.face} material={parts.pageMaterial} position={[0, 0, -0.0003]} rotation={[0, Math.PI, 0]} />
                    </group>
                </group>
            </group>
        </group>
    );
}
