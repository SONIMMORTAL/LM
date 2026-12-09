/**
 * Where the collage goes: the wall zones the pieces fill, the spots kept clear, and the
 * paste-up layout itself (scripts/room/posters.mts runs it).
 *
 * Coordinates: every wall is seen from inside the room. `along` is world x on the back wall
 * and the counter front, world z on the side walls. Within a zone, u runs from the zone's left
 * edge as you face the wall (the back wall's -x end, the right wall's -z end, the left wall's
 * +z end) and v is height above the floor, in metres.
 */

export type Wall = "back" | "left" | "right" | "counter";

export interface Zone {
    id: string;
    wall: Wall;
    /** World x (back, counter) or z (sides), low to high */
    along: readonly [number, number];
    /** Heights, metres */
    v: readonly [number, number];
    /** Texture detail: 1 where the camera comes close, lower where it never does */
    weight: number;
    /** How many torn scraps of older paste-ups go under the newer pieces */
    scraps: number;
    /** 0…1: how old and weathered this patch looks */
    age: number;
    /**
     * How much of the zone ends up covered (0…1): gaps left after the manifest's own pieces
     * are filled with more copies of the posters already in the atlas, pasted as older layers
     */
    fill: number;
    note: string;
}

export interface KeepOut {
    id: string;
    wall: Wall;
    along: readonly [number, number];
    v: readonly [number, number];
    /** "furniture" keeps posters out from behind things; "reserved" is a future feature's wall space */
    kind: "furniture" | "reserved";
    note: string;
}

export const ZONES: readonly Zone[] = [
    { id: "back-tv", wall: "back", along: [2.8, 4.4], v: [1.62, 2.88], weight: 1, scraps: 7, age: 0.15, fill: 0.93, note: "Over the TV corner: the newest release in a run" },
    { id: "back-arcade", wall: "back", along: [1.72, 2.8], v: [2.0, 2.88], weight: 1, scraps: 4, age: 0.1, fill: 0.9, note: "Over the arcade cabinet's spot, right of the Black Panther Party collage: the God Is Good run moved up here" },
    { id: "back-hero-r", wall: "back", along: [0.97, 1.7], v: [2.0, 2.88], weight: 1, scraps: 0, age: 0.05, fill: 0, note: "Right of the wall screen, over the arcade spot: the Black Panther Party collage, framed, on bare brick. Its right edge stays inside the phone's overview (about x 1.7)" },
    { id: "back-screen-r", wall: "back", along: [0.97, 1.28], v: [1.4, 1.98], weight: 0.9, scraps: 1, age: 0.15, fill: 0.85, note: "Right of the screen, over the right speaker, under the collage" },
    { id: "back-hero-l", wall: "back", along: [-1.7, -0.97], v: [1.9, 2.88], weight: 1, scraps: 0, age: 0.05, fill: 0, note: "Left of the wall screen: the Malcolm X poster's place of honour (plan 3.3), on bare brick, in the desktop and phone overviews" },
    { id: "back-screen-l", wall: "back", along: [-1.7, -0.97], v: [1.36, 1.88], weight: 0.9, scraps: 2, age: 0.15, fill: 0.85, note: "Left of the screen, over the left speaker, under Malcolm X" },
    { id: "back-acc-gap", wall: "back", along: [-1.7, -1.25], v: [0.25, 1.34], weight: 0.9, scraps: 3, age: 0.2, fill: 0.88, note: "Between the accessory board and the left speaker, floor to the speaker's top" },
    { id: "back-acc-top", wall: "back", along: [-3.38, -1.74], v: [2.3, 2.88], weight: 0.7, scraps: 2, age: 0.2, fill: 0.35, note: "Over the accessory board: the crew's LOAF tag, sprayed" },
    { id: "back-corner", wall: "back", along: [-4.22, -3.42], v: [0.2, 2.88], weight: 0.7, scraps: 5, age: 0.4, fill: 0.88, note: "The back-left corner, floor to pipes" },
    { id: "right-tv", wall: "right", along: [-3.45, -2.3], v: [1.62, 2.9], weight: 1, scraps: 4, age: 0.15, fill: 0.9, note: "Over the DVD tower: the tapes" },
    { id: "right-main", wall: "right", along: [-2.24, -0.1], v: [0.15, 2.9], weight: 1, scraps: 12, age: 0.25, fill: 0.93, note: "The main paste-up, floor to ceiling, between the tower and the crate" },
    { id: "right-crate", wall: "right", along: [-0.1, 1.1], v: [1.35, 2.9], weight: 0.8, scraps: 3, age: 0.2, fill: 0.55, note: "Over the crate, kept high so the CDs stay the subject" },
    { id: "left-rack-top", wall: "left", along: [-3.25, 0.35], v: [2.3, 3.02], weight: 0.8, scraps: 4, age: 0.15, fill: 0.85, note: "Over the rack's whitewashed bay: the crew mural" },
    { id: "left-counter", wall: "left", along: [0.4, 1.9], v: [1.15, 2.95], weight: 0.7, scraps: 4, age: 0.25, fill: 0.8, note: "Behind the counter: the badge and the counter's own paper" },
    { id: "left-front", wall: "left", along: [1.95, 3.42], v: [0.15, 2.95], weight: 0.5, scraps: 8, age: 0.6, fill: 0.9, note: "The front-left corner by the shutter: the oldest layers" },
    { id: "counter", wall: "counter", along: [-4.36, -2.54], v: [0.22, 0.9], weight: 0.8, scraps: 0, age: 0.1, fill: 0, note: "The counter's front panel: stickers and the packs sign" },
];

export const KEEP_OUTS: readonly KeepOut[] = [
    { id: "accessory-board", wall: "back", along: [-3.38, -1.72], v: [0.25, 2.28], kind: "furniture", note: "The lit accessory board" },
    { id: "neon-panel", wall: "back", along: [-0.95, 0.95], v: [1.88, 2.86], kind: "furniture", note: "The wall screen over the stereo (named for the LOAF neon panel it replaced)" },
    { id: "stereo", wall: "back", along: [-1.22, 1.22], v: [0, 1.32], kind: "furniture", note: "The stereo cabinet and both speakers" },
    { id: "arcade-cabinet", wall: "back", along: [1.3, 2.8], v: [0, 1.98], kind: "reserved", note: "The LOAF ARCADE cabinet's spot (plan 3.10): 0.66 x 0.80 x 1.78 m upright, angled ~12 degrees toward the couch" },
    { id: "tv-corner-back", wall: "back", along: [2.75, 4.5], v: [0, 1.6], kind: "furniture", note: "The CRT on its stand and the DVD tower" },
    { id: "corner-pipe-back", wall: "back", along: [-4.5, -4.25], v: [0, 3.2], kind: "furniture", note: "The riser pipe in the back-left corner" },
    { id: "ceiling-pipes", wall: "back", along: [-4.5, 4.5], v: [2.9, 3.2], kind: "furniture", note: "The pipes along the top of the back wall" },
    { id: "graffiti-wall", wall: "right", along: [1.15, 3.35], v: [0, 3.2], kind: "reserved", note: "The paintable graffiti wall (plan 3.6): about 2.0 x 1.9 m from 0.8 m up, between the crate and the corner shelf. Plain painted brick until then" },
    { id: "tv-corner-right", wall: "right", along: [-3.5, -2.25], v: [0, 1.6], kind: "furniture", note: "The DVD tower and the TV" },
    { id: "rack-bay", wall: "left", along: [-3.56, 0.38], v: [0, 2.28], kind: "furniture", note: "The rack's whitewashed display bay and LED bar: the garments' backdrop" },
    { id: "counter-left", wall: "left", along: [0.3, 1.95], v: [0, 1.1], kind: "furniture", note: "The counter against the left wall" },
    { id: "corner-pipe-left", wall: "left", along: [-3.5, -3.25], v: [0, 3.2], kind: "furniture", note: "The riser pipe in the back-left corner" },
];

export interface LayoutItem {
    /** The atlas cell this placement draws */
    cell: string;
    piece: string;
    /** The paper's own size, metres */
    w: number;
    h: number;
    /** Margins round the paper inside the cell, metres */
    margins: { side: number; top: number; bottom: number };
    cls: "scrap" | "fill" | "big" | "mid" | "small" | "spray";
    fixed?: { u: number; v: number; tilt: number };
}

export interface Placed {
    item: LayoutItem;
    zone: Zone;
    /** The paper's centre: u from the zone's left edge, v height, metres; tilt degrees (counter-clockwise as seen) */
    u: number;
    v: number;
    tilt: number;
}

export function zoneWidth(zone: Zone): number {
    return zone.along[1] - zone.along[0];
}

/** World `along` for a u measured from the zone's left edge as you face the wall */
export function worldAlong(zone: Zone, u: number): number {
    return zone.wall === "left" ? zone.along[1] - u : zone.along[0] + u;
}

interface Rect {
    x0: number;
    x1: number;
    y0: number;
    y1: number;
}

function rectOf(u: number, v: number, w: number, h: number, tilt = 0): Rect {
    // The bounding box of the tilted paper
    const t = (Math.abs(tilt) * Math.PI) / 180;
    const bw = w * Math.cos(t) + h * Math.sin(t);
    const bh = w * Math.sin(t) + h * Math.cos(t);
    return { x0: u - bw / 2, x1: u + bw / 2, y0: v - bh / 2, y1: v + bh / 2 };
}

function overlapArea(a: Rect, b: Rect): number {
    const w = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
    const h = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
    return w > 0 && h > 0 ? w * h : 0;
}

const area = (r: Rect) => (r.x1 - r.x0) * (r.y1 - r.y0);

/** The middle of a poster, where a flyer taped over it would hide what it's for */
function core(r: Rect): Rect {
    const w = r.x1 - r.x0;
    const h = r.y1 - r.y0;
    return { x0: r.x0 + w * 0.22, x1: r.x1 - w * 0.22, y0: r.y0 + h * 0.25, y1: r.y1 - h * 0.18 };
}

/**
 * One zone's paste-up, in paint order:
 *  1. older posters filling the gaps: more copies of posters already in the atlas, in runs,
 *     so the wall reads as solid paper (the zone's `fill`), all under the newer layers
 *  2. torn scraps of older paste-ups over those
 *  3. the manifest's posters in rows from the top (runs of the same poster side by side,
 *     overlapping a little, each row over the bottom of the one above)
 *  4. anything sprayed, 5. flyers and prints taped over the posters' edges, 6. stickers in clusters
 */
export function layoutZone(
    zone: Zone,
    items: LayoutItem[],
    scrapItems: LayoutItem[],
    fillers: LayoutItem[],
    random: () => number,
    warn: (message: string) => void
): Placed[] {
    const W = zoneWidth(zone);
    const [v0, v1] = zone.v;
    const H = v1 - v0;
    const jitter = (amount: number) => (random() * 2 - 1) * amount;
    const fixed = items.filter((item) => item.fixed);
    const fixedRects = fixed.map((item) => rectOf(item.fixed!.u, v0 + item.fixed!.v, item.w, item.h, item.fixed!.tilt));
    const inside = (r: Rect) => r.x0 >= -0.005 && r.x1 <= W + 0.005 && r.y0 >= v0 - 0.005 && r.y1 <= v1 + 0.005;
    const layers: Record<LayoutItem["cls"], Placed[]> = { fill: [], scrap: [], big: [], spray: [], mid: [], small: [] };

    // What's covered, on a 3 cm grid, for the gap filling
    const GRID = 0.03;
    const nx = Math.max(1, Math.ceil(W / GRID));
    const ny = Math.max(1, Math.ceil(H / GRID));
    const covered = new Uint8Array(nx * ny);
    const mark = (r: Rect) => {
        // A little in from the edges: tears and tilt don't cover their whole box
        for (let j = Math.max(0, Math.ceil((r.y0 + 0.015 - v0) / GRID)); j < Math.min(ny, Math.floor((r.y1 - 0.015 - v0) / GRID)); j++) {
            for (let i = Math.max(0, Math.ceil((r.x0 + 0.015) / GRID)); i < Math.min(nx, Math.floor((r.x1 - 0.015) / GRID)); i++) covered[j * nx + i] = 1;
        }
    };
    const newCover = (r: Rect) => {
        let total = 0;
        let fresh = 0;
        for (let j = Math.max(0, Math.ceil((r.y0 - v0) / GRID)); j < Math.min(ny, Math.floor((r.y1 - v0) / GRID)); j++) {
            for (let i = Math.max(0, Math.ceil(r.x0 / GRID)); i < Math.min(nx, Math.floor(r.x1 / GRID)); i++) {
                total++;
                if (!covered[j * nx + i]) fresh++;
            }
        }
        return total ? fresh / total : 0;
    };
    const coverage = () => covered.reduce((sum, c) => sum + c, 0) / covered.length;

    // Posters: fixed ones first (murals, the badge), then rows from the top
    const bigRects: Rect[] = [];
    for (const item of fixed.filter((entry) => entry.cls === "big")) {
        const { u, v, tilt } = item.fixed!;
        layers.big.push({ item, zone, u, v: v0 + v, tilt });
        bigRects.push(rectOf(u, v0 + v, item.w, item.h));
    }
    for (const r of fixedRects) mark(r);

    /** Rows of `queue` from `top` down; returns where the next row would start */
    const rows = (queue: LayoutItem[], top: number, layer: Placed[], keepRuns: boolean): number => {
        let guard = 0;
        while (queue.length && guard++ < 60) {
            const row: Array<{ item: LayoutItem; u: number }> = [];
            let cursor = 0;
            const room = top - v0;
            for (let i = 0; i < queue.length; ) {
                const item = queue[i];
                const gap = row.length ? jitter(0.012) - 0.012 : 0;
                let u = cursor + gap + item.w / 2;
                // Step past fixed pieces in this band
                for (const r of fixedRects) {
                    const candidate = rectOf(u, top - item.h / 2, item.w, item.h);
                    if (overlapArea(candidate, r) > area(candidate) * 0.08) u = r.x1 + 0.01 + item.w / 2;
                }
                if (item.h <= room + 0.005 && u + item.w / 2 <= W + 0.005) {
                    row.push({ item, u });
                    cursor = u + item.w / 2;
                    queue.splice(i, 1);
                } else if (keepRuns) i++;
                else break;
            }
            if (!row.length) {
                // Nothing fits beside the fixed pieces at this height: try a little lower
                if (top - 0.05 - v0 < Math.min(...queue.map((item) => item.h))) break;
                top -= 0.05;
                continue;
            }
            const rowHeight = Math.max(...row.map((entry) => entry.item.h));
            // Spread the leftover so rows don't all start at the zone's edge
            const shift = Math.max(0, W - cursor) * random();
            for (const { item, u } of row) {
                const v = top - item.h / 2 - Math.abs(jitter(0.012));
                const tilt = jitter(1.3);
                const fits = inside(rectOf(u + shift, v, item.w, item.h, tilt));
                const placed = { item, zone, u: fits ? u + shift : u, v, tilt: fits ? tilt : 0 };
                layer.push(placed);
                const r = rectOf(placed.u, v, item.w, item.h);
                if (layer === layers.big) bigRects.push(r);
                mark(r);
            }
            top = top - rowHeight + 0.015 + random() * 0.035;
        }
        return top;
    };
    const queue = items.filter((item) => item.cls === "big" && !item.fixed);
    const below = rows(queue, v1 - random() * 0.015, layers.big, true);
    for (const item of queue) warn(`${zone.id}: no room for ${item.piece} (${item.w.toFixed(2)} x ${item.h.toFixed(2)} m)`);

    // Older paste-ups under it all: carry on the rows down the wall in runs of the gap posters,
    // then plug what's left. They go under the manifest's own pieces, so they only fill gaps
    const pool = fillers.filter((item) => item.w <= W && item.h <= H);
    if (zone.fill > 0 && pool.length) {
        let pick = Math.floor(random() * pool.length);
        const nextRun = () => {
            const item = pool[pick++ % pool.length];
            const copies = Math.max(1, Math.min(4, Math.floor(W / (item.w * 0.98))));
            return Array.from({ length: 1 + Math.floor(random() * copies) }, () => item);
        };
        const runs: LayoutItem[] = [];
        for (let k = 0; k < 30; k++) runs.push(...nextRun());
        if (coverage() < zone.fill) rows(runs, below, layers.fill, false);
        for (let attempt = 0; attempt < 400 && coverage() < zone.fill; attempt++) {
            // A gap, and a poster that covers mostly gap there
            const empty: number[] = [];
            for (let i = 0; i < covered.length; i++) if (!covered[i]) empty.push(i);
            if (!empty.length) break;
            const at = empty[Math.floor(random() * empty.length)];
            const gx = ((at % nx) + 0.5) * GRID;
            const gy = v0 + (Math.floor(at / nx) + 0.5) * GRID;
            const item = pool[Math.floor(random() * pool.length)];
            const u = Math.min(W - item.w / 2, Math.max(item.w / 2, gx + jitter(item.w * 0.3)));
            const v = Math.min(v1 - item.h / 2, Math.max(v0 + item.h / 2, gy + jitter(item.h * 0.3)));
            const tilt = jitter(2);
            const r = rectOf(u, v, item.w, item.h, tilt);
            if (!inside(r) || newCover(r) < 0.3) continue;
            layers.fill.push({ item, zone, u, v, tilt });
            mark(r);
        }
    }

    // Torn scraps of older layers, mostly where the paper shows
    if (scrapItems.length) {
        for (let n = 0; n < zone.scraps; n++) {
            const item = scrapItems[Math.floor(random() * scrapItems.length)];
            if (item.w > W || item.h > H) continue;
            const u = item.w / 2 + random() * (W - item.w);
            const v = v0 + item.h / 2 + random() * (H - item.h);
            layers.scrap.push({ item, zone, u, v, tilt: jitter(5) });
        }
    }

    // Sprayed straight on: fixed spots, or anywhere
    for (const item of items.filter((entry) => entry.cls === "spray")) {
        if (item.fixed) layers.spray.push({ item, zone, u: item.fixed.u, v: v0 + item.fixed.v, tilt: item.fixed.tilt });
        else layers.spray.push({ item, zone, u: item.w / 2 + random() * Math.max(0, W - item.w), v: v0 + item.h / 2 + random() * Math.max(0, H - item.h), tilt: jitter(4) });
    }

    // Taped flyers and prints: over a poster's edge, never over another flyer or a poster's middle
    const midRects: Rect[] = [];
    for (const item of items.filter((entry) => entry.cls === "mid")) {
        if (item.fixed) {
            layers.mid.push({ item, zone, u: item.fixed.u, v: v0 + item.fixed.v, tilt: item.fixed.tilt });
            midRects.push(rectOf(item.fixed.u, v0 + item.fixed.v, item.w, item.h));
            continue;
        }
        if (item.w > W + 0.01 || item.h > H + 0.01) {
            warn(`${zone.id}: ${item.piece} is bigger than the zone`);
            continue;
        }
        let best: { u: number; v: number; score: number } | null = null;
        for (let attempt = 0; attempt < 60; attempt++) {
            const u = item.w / 2 + random() * Math.max(0, W - item.w);
            const v = v0 + item.h / 2 + random() * Math.max(0, H - item.h);
            const r = rectOf(u, v, item.w, item.h);
            let score = 0;
            for (const other of midRects) score += (overlapArea(r, other) / area(r)) * 8;
            for (const fr of fixedRects) score += (overlapArea(r, fr) / area(r)) * 6;
            let onBig = 0;
            for (const big of bigRects) {
                score += (overlapArea(r, core(big)) / area(r)) * 5;
                onBig += overlapArea(r, big);
            }
            // A flyer looks taped up when it half sits on a poster
            score += Math.abs(onBig / area(r) - 0.35) * 0.8;
            // Eye level is where people tape things
            score += Math.abs(v - 1.6) * 0.08;
            if (!best || score < best.score) best = { u, v, score };
        }
        if (best) {
            layers.mid.push({ item, zone, u: best.u, v: best.v, tilt: jitter(3.5) });
            midRects.push(rectOf(best.u, best.v, item.w, item.h));
        }
    }

    // Stickers, in clusters (people stick where someone already stuck)
    const smalls = items.filter((entry) => entry.cls === "small");
    if (smalls.length) {
        const clusters = Math.max(1, Math.round(smalls.length / 4));
        const centres = Array.from({ length: clusters }, () => ({ u: 0.1 + random() * Math.max(0, W - 0.2), v: v0 + 0.1 + random() * Math.max(0, H - 0.2) }));
        const smallRects: Rect[] = [];
        smalls.forEach((item, index) => {
            if (item.fixed) {
                layers.small.push({ item, zone, u: item.fixed.u, v: v0 + item.fixed.v, tilt: item.fixed.tilt });
                return;
            }
            const centre = centres[index % clusters];
            let best: { u: number; v: number; score: number } | null = null;
            for (let attempt = 0; attempt < 30; attempt++) {
                const u = Math.min(W - item.w / 2, Math.max(item.w / 2, centre.u + jitter(0.16)));
                const v = Math.min(v1 - item.h / 2, Math.max(v0 + item.h / 2, centre.v + jitter(0.16)));
                const r = rectOf(u, v, item.w, item.h);
                let score = 0;
                for (const other of smallRects) score += overlapArea(r, other) / area(r);
                for (const fr of fixedRects) score += (overlapArea(r, core(fr)) / area(r)) * 3;
                if (!best || score < best.score) best = { u, v, score };
            }
            if (best) {
                layers.small.push({ item, zone, u: best.u, v: best.v, tilt: jitter(14) });
                smallRects.push(rectOf(best.u, best.v, item.w, item.h));
            }
        });
    }
    return [...layers.fill, ...layers.scrap, ...layers.big, ...layers.spray, ...layers.mid, ...layers.small];
}
/** A placed piece's paper rect in world terms, for the keep-out check */
export function paperBounds(p: Placed): { wall: Wall; along: [number, number]; v: [number, number] } {
    const r = rectOf(p.u, p.v, p.item.w, p.item.h, p.tilt);
    const a = worldAlong(p.zone, r.x0);
    const b = worldAlong(p.zone, r.x1);
    return { wall: p.zone.wall, along: [Math.min(a, b), Math.max(a, b)], v: [r.y0, r.y1] };
}

/** Keep-outs a placed piece's paper crosses by more than `tolerance` metres */
export function keepOutHits(p: Placed, tolerance = 0.02): KeepOut[] {
    const bounds = paperBounds(p);
    return KEEP_OUTS.filter(
        (keep) =>
            keep.wall === bounds.wall &&
            Math.min(bounds.along[1], keep.along[1]) - Math.max(bounds.along[0], keep.along[0]) > tolerance &&
            Math.min(bounds.v[1], keep.v[1]) - Math.max(bounds.v[0], keep.v[0]) > tolerance
    );
}
