/**
 * The clothing rail as a carousel: the row of garments slides along the cable past a camera
 * that stays square on to the display bay (stations RACK_RAIL.bayZ), like a shop app's swipe
 * along a wire. The garment in focus hangs at the bay's middle; `window` garments either side
 * of it hang `pitch` apart, turned side-on toward the camera; past them the rest of the row is
 * pushed together toward the cable's ends, the way a full rail bunches when you part it to
 * look. The squeeze eases in (a logistic), so as the row slides a garment opens out of the
 * bunch smoothly rather than jumping. A garment turned to face you keeps its neighbours
 * `parting` away. Everything stays on the cable: if the bunch at one end can't fit at its usual
 * spacing it squeezes tighter (down to `minBunchPitch`), and only then does the row shift.
 *
 * Pure maths with relative imports, so node's test runner can load it.
 */

import { RACK_RAIL, cableY, clamp, type Vec3 } from "./stations.ts";

/** How softly the lit window gives way to the bunch, in garments */
export const RAIL_EASE = 0.42;
/** Browsing, the row's end garment stops this many pitches from the bay's middle (about the view's edge) */
export const END_VIEW = 2.5;
/** Kept clear at each end of the cable, for the standoff's eye */
export const CABLE_INSET = 0.07;
/**
 * While browsing, each garment turns this far from facing the camera (radians): about 70°, so
 * you see its side with real depth and a sliver of its front, the front toward screen-left
 */
export const BROWSE_SIDE_ANGLE = 1.22;
/** Bunched garments hang fully side-on */
export const BUNCHED_SIDE_ANGLE = Math.PI / 2 - 0.03;

export interface CarouselOptions {
    /** The garment turned to face you (an index), if any */
    picked?: number | null;
    /** How far its neighbours have parted, 0…1 (animated by the scene) */
    parting?: number;
    /**
     * Browsing, 0…1: near either end of the list the row stops at the end of the view instead
     * of leaving the bay half empty, so the first garment hangs left of the middle (a carousel
     * doesn't scroll past its ends). 0 keeps the focus at the bay's middle (a garment turned to
     * you is always centred for the close-up)
     */
    endStop?: number;
    /** How many pitches from the middle the end garment stops (about the view's half width); END_VIEW by default */
    endView?: number;
    pitch?: number;
    window?: number;
    bunchPitch?: number;
    minBunchPitch?: number;
}

export interface CarouselSlot {
    /** The hook's place on the cable (world z) and the cable's top there */
    z: number;
    y: number;
    /** 1 in the lit window, easing to 0 in the bunch */
    open: number;
    /** Distance to its nearer neighbour along the cable, metres */
    gap: number;
}

function softplus(x: number): number {
    return x > 30 ? x : Math.log1p(Math.exp(x));
}

/** 1 within `window` garments of the focus, easing to 0 past it */
export function openness(offset: number, window: number = RACK_RAIL.window, ease = RAIL_EASE): number {
    return 1 / (1 + Math.exp((Math.abs(offset) - window) / ease));
}

/** ∫₀ᵗ openness: how many "open" spacings lie between the focus and offset t (t ≥ 0) */
function openSpan(t: number, window: number, ease: number): number {
    return t - ease * softplus((t - window) / ease) + ease * softplus(-window / ease);
}

/** Distance along the cable from the focus to offset t ≥ 0, with spacing `pitch` easing to `bunch` */
function along(t: number, pitch: number, bunch: number, window: number, ease: number): number {
    return bunch * t + (pitch - bunch) * openSpan(t, window, ease);
}

/** The bunch spacing that fits `extent` garments (offset) into `room` metres, within [min, bunch] */
function fittedBunch(extent: number, room: number, pitch: number, bunch: number, min: number, window: number, ease: number): number {
    if (extent <= 0) return bunch;
    const open = openSpan(extent, window, ease);
    const rest = extent - open;
    if (rest < 1e-6) return bunch;
    return clamp((room - pitch * open) / rest, min, bunch);
}

/**
 * Where every garment hangs for a (continuous) focus index. Index 0 is the left end as the
 * camera sees it (+z); higher indices hang toward −z.
 */
export function carouselLayout(count: number, focus: number, options: CarouselOptions = {}): CarouselSlot[] {
    if (count <= 0) return [];
    const pitch = options.pitch ?? RACK_RAIL.pitch;
    const window = options.window ?? RACK_RAIL.window;
    const bunch = options.bunchPitch ?? RACK_RAIL.bunchPitch;
    const minBunch = options.minBunchPitch ?? RACK_RAIL.minBunchPitch;
    const ease = RAIL_EASE;
    const f = clamp(focus, 0, count - 1);
    // What hangs at the bay's middle: the focus, or (browsing near an end) the garment that keeps
    // the view full, so the row stops at its end and the focus sits off to that side
    const endStop = clamp(options.endStop ?? 0, 0, 1);
    const view = Math.max(0, options.endView ?? END_VIEW);
    const lo = Math.min(view, (count - 1) / 2);
    const hi = Math.max(count - 1 - view, (count - 1) / 2);
    const c = f + endStop * (clamp(f, lo, hi) - f);
    const picked = options.picked ?? null;
    const parting = picked === null ? 0 : clamp(options.parting ?? 1, 0, 1);
    const extra = Math.max(0, RACK_RAIL.parting - pitch) * parting;

    // Room either side of the bay's middle (toward −z is "right", the higher indices)
    const roomRight = RACK_RAIL.bayZ - (RACK_RAIL.zFrom + CABLE_INSET);
    const roomLeft = RACK_RAIL.zTo - CABLE_INSET - RACK_RAIL.bayZ;
    const extentRight = count - 1 - c;
    const extentLeft = c;
    const partRight = picked !== null && picked < count - 1 ? extra : 0;
    const partLeft = picked !== null && picked > 0 ? extra : 0;
    const bunchRight = fittedBunch(extentRight, roomRight - partRight, pitch, bunch, minBunch, window, ease);
    const bunchLeft = fittedBunch(extentLeft, roomLeft - partLeft, pitch, bunch, minBunch, window, ease);

    const u: number[] = [];
    for (let i = 0; i < count; i++) {
        const t = i - c;
        let distance = t >= 0 ? along(t, pitch, bunchRight, window, ease) : -along(-t, pitch, bunchLeft, window, ease);
        if (picked !== null) {
            // The parting eases in over the picked garment's own spacing, so order is kept as it opens
            const side = i - picked;
            distance += extra * clamp(side, -1, 1);
        }
        u.push(distance);
    }
    let shift = 0;
    // Still too long for the cable (a very full rail): slide the row as little as it takes
    const last = u[count - 1] + shift;
    const first = u[0] + shift;
    if (last > roomRight) shift += roomRight - last;
    else if (first < -roomLeft) shift += -roomLeft - first;

    const slots: CarouselSlot[] = [];
    for (let i = 0; i < count; i++) {
        const z = RACK_RAIL.bayZ - (u[i] + shift);
        const before = i > 0 ? u[i] - u[i - 1] : Infinity;
        const after = i < count - 1 ? u[i + 1] - u[i] : Infinity;
        const gap = Math.min(before, after);
        slots.push({ z, y: cableY(z), open: openness(i - c, window, ease), gap: Number.isFinite(gap) ? gap : pitch });
    }
    return slots;
}

/** The focus index nearest a carousel position, clamped to the list */
export function nearestIndex(focus: number, count: number): number {
    return count <= 0 ? 0 : clamp(Math.round(focus), 0, count - 1);
}

/** The yaw that turns a garment's front (local +z) toward `camera` from its hook at `at` */
export function yawToward(at: Vec3, camera: Vec3): number {
    return Math.atan2(camera[0] - at[0], camera[2] - at[2]);
}

/**
 * How thin a garment is pressed in the bunch: its full depth fits a gap of `gap` metres with a
 * centimetre to spare, never thinner than a quarter
 */
export function squashFor(gap: number, depth: number): number {
    if (depth <= 0) return 1;
    return clamp((gap - 0.01) / depth, 0.25, 1);
}

/** Wrap an angle to the one nearest `reference` (so springs turn the short way) */
export function nearestAngle(angle: number, reference: number): number {
    return reference + Math.atan2(Math.sin(angle - reference), Math.cos(angle - reference));
}

// ── A garment's size and form ──────────────────────────────────────────────────

/** The render frame's height over its width (720 × 800) */
export const FRAME_ASPECT = 800 / 720;

export interface GarmentForm {
    /** The render frame's width in metres (the picture is laid over a frame this wide) */
    width: number;
    /** Local y of the frame's top edge, in the hook frame (the hook's top, on the cable, is 0) */
    frameTop: number;
    /** The shoulder line (or a hood's base, or a waistband), as a fraction of the frame from its top */
    shoulder: number;
    /** Local y of the shoulder line */
    shoulderY: number;
    /** Half the collar's or hood's width, as a fraction of the frame width */
    neckHalf: number;
    hood: boolean;
    /** The front sheet's deepest bulge, metres (the back bulges `backRatio` of it) */
    thickness: number;
    backRatio: number;
    /** The garment's own box in the hook frame: top and bottom y, half its width */
    top: number;
    bottom: number;
    halfWidth: number;
    /** The hanger: contoured wood, or a bar with two clips (shorts); its length */
    clips: boolean;
    span: number;
}

export interface ShapeLike {
    top: number;
    bottom: number;
    left: number;
    right: number;
    shoulder: number;
    neckHalf: number;
    chestHalf: number;
    hood: boolean;
}

export interface GarmentLike {
    name: string;
    category: string;
    audience: "adult" | "kids";
    hanger: "hoodie" | "shirt" | "clips";
}

/** Shoulder (or waistband) to hem, metres: what each kind of garment measures hanging, size L */
export function hangingLength(item: GarmentLike): number {
    const name = item.name.toLowerCase();
    if (item.audience === "kids") return /toddler/.test(name) ? 0.36 : 0.46;
    switch (item.category) {
        case "Hoodies":
            if (/crop/.test(name)) return 0.44;
            return /sweatshirt|crew/.test(name) ? 0.66 : 0.68;
        case "Outerwear":
            return 0.7;
        case "Shorts":
            return 0.5;
        case "Dresses":
            return 0.86;
        default:
            if (/crop/.test(name)) return 0.42;
            return /long sleeve/.test(name) ? 0.72 : 0.71;
    }
}

/** The front sheet's deepest bulge, metres: heavyweight fleece is deep, a tee is thin */
export function garmentThickness(item: GarmentLike): number {
    const name = item.name.toLowerCase();
    if (item.audience === "kids") return 0.022;
    switch (item.category) {
        case "Hoodies":
            if (/crop/.test(name)) return 0.042;
            return /sweatshirt|crew/.test(name) ? 0.05 : 0.058;
        case "Outerwear":
            return 0.052;
        case "Shorts":
            return 0.03;
        case "Dresses":
            return 0.028;
        default:
            return /crop/.test(name) ? 0.028 : 0.032;
    }
}

/** Widest a garment may hang (sleeves spread flat in the render make some pictures wide) */
const MAX_WIDTH = { adult: 0.82, kids: 0.52 } as const;
const DEFAULT_SHAPE: ShapeLike = { top: 0.06, bottom: 0.95, left: 0.04, right: 0.96, shoulder: 0.2, neckHalf: 0.1, chestHalf: 0.3, hood: false };

/** How a garment hangs from its hook, from what its shape picture measured */
export function garmentForm(item: GarmentLike, shape: ShapeLike | null | undefined, hookDrop: number = RACK_RAIL.hookDrop): GarmentForm {
    const s = shape ?? DEFAULT_SHAPE;
    const clips = item.hanger === "clips";
    const length = hangingLength(item);
    const lengthFraction = Math.max(0.2, s.bottom - s.shoulder);
    let width = length / (lengthFraction * FRAME_ASPECT);
    const garmentWidth = (s.right - s.left) * width;
    const most = MAX_WIDTH[item.audience];
    if (garmentWidth > most) width *= most / garmentWidth;
    const height = width * FRAME_ASPECT;
    // The shoulder line rides a couple of centimetres over the hanger's bar, so the bar sits inside
    // the garment's shoulders; a waistband hangs from the clips under it
    const hood = s.hood && item.hanger === "hoodie";
    // (a hood's base a centimetre and a half lower, so the rolled hood stays under the cable)
    const shoulderY = clips ? -hookDrop - 0.034 : hood ? -hookDrop + 0.011 : -hookDrop + 0.026;
    const frameTop = shoulderY + s.shoulder * height;
    const chest = s.chestHalf * 2 * width;
    // The bar stays inside the shoulders (a hanger a size small, the way shops hang them)
    const span = clips ? clamp((s.right - s.left) * width * 0.86, 0.26, 0.4) : clamp(chest * 0.72, item.audience === "kids" ? 0.22 : 0.28, item.audience === "kids" ? 0.3 : 0.38);
    return {
        width,
        frameTop,
        shoulder: s.shoulder,
        shoulderY,
        neckHalf: s.neckHalf,
        // Only a garment sold as hooded has a hood to fold back (a long sleeve's sloping sleeves can measure like one)
        hood,
        thickness: garmentThickness(item),
        backRatio: 0.85,
        top: frameTop - s.top * height,
        bottom: frameTop - s.bottom * height,
        halfWidth: ((s.right - s.left) * width) / 2,
        clips,
        span,
    };
}
