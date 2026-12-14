/**
 * The room's floor plan and where the camera stands for each zone.
 *
 * Units are metres; +y is up; the room is 9 m wide (x −4.5…4.5), 7 m deep (z −3.5…3.5) and
 * 3.2 m high, with the roll-up shutter in the front wall at z = +3.5 and the stereo against
 * the back wall at z = −3.5. A camera at the shutter looking in faces −z.
 *
 * Desktop stations are fixed poses (camera position + look target); a few zones also have
 * closer shots inside them (zoneShot: the TV while a video plays, the open black book and
 * magazine, the rack trucking along its rail). Phones in portrait frame each shot's box
 * instead, keeping the bottom of the screen clear for the sheet and the global player pill.
 *
 * Every prop that stands somewhere has its anchor here, so the scene, the HUD's projections
 * and the tests agree on where things are. Turns are about +y, as three.js applies
 * rotation.y to a group: local +z (an object's front) points to (sin yaw, 0, cos yaw).
 */

export type Vec3 = readonly [number, number, number];

/**
 * "shelf" is the new-release display standing on the counter beside the register (the
 * counter has no zone of its own any more: the crew it used to stand for is in the magazine)
 */
export type StationId =
    | "entrance"
    | "overview"
    | "crate"
    | "shelf"
    | "stereo"
    | "dvd"
    | "tv"
    | "rack"
    | "accessories"
    | "table";

/** The zones a visitor can go to (every station but the shutter and the overview) */
export type ZoneId = Exclude<StationId, "entrance" | "overview">;

export interface StationPose {
    position: Vec3;
    target: Vec3;
}

export interface Box {
    min: Vec3;
    max: Vec3;
}

export const ROOM = {
    width: 9,
    depth: 7,
    height: 3.2,
    min: [-4.5, 0, -3.5] as Vec3,
    max: [4.5, 3.2, 3.5] as Vec3,
    /** The shutter opening in the front wall */
    shutter: { centre: [0, 1.3, 3.5] as Vec3, width: 3.2, height: 2.6 },
} as const;

const DEG = Math.PI / 180;

/**
 * The counter by the shutter: an L of a long front run along the front wall's side of the room
 * and a short return toward the back, a 1 m laminate carcass under a 5 cm butcher-block top
 * that overhangs it by 5 cm (z is the front run's front and back faces, x where it ends; the
 * return runs from `returnX` to `xEnd`, back to `returnZ`)
 */
export const COUNTER = { front: 1.9, back: 1.3, xWall: ROOM.min[0], xEnd: -2.4, returnX: -2.9, returnZ: 0.3, height: 1.0, top: 0.05, overhang: 0.05 } as const;

/** The counter's top surface, where the till and the new-release display stand */
export const COUNTER_TOP_Y = COUNTER.height + COUNTER.top;

/** The till's footprint on the counter (its body; the customer display leans out over the front) */
export const REGISTER_SIZE = { width: 0.36, depth: 0.3 } as const;

/** Where things stand (§3.4 of the plan). Heights are the base of each thing unless noted */
export const ANCHORS = {
    stereoCabinet: [0, 0, -3.2] as Vec3,
    /** The mini system's centre, 0.6 m wide, sitting on the cabinet */
    stereoUnit: [0, 0.75, -3.1] as Vec3,
    stereoUnitWidth: 0.6,
    speakerLeft: [-1.0, 0, -3.1] as Vec3,
    speakerRight: [1.0, 0, -3.1] as Vec3,
    /** The middle of the wall screen's picture over the stereo (WALL_SCREEN), where the LOAF neon hung */
    wallScreen: [0, 2.37, -3.4455] as Vec3,
    /** The cardboard crate's base centre, on a pallet table */
    crate: [3.4, 0.55, 0.6] as Vec3,
    loafmanAtCrate: [2.6, 0, 1.2] as Vec3,
    counterFrom: [-2.6, 0, 1.6] as Vec3,
    counterTo: [-4.2, 0, 0.4] as Vec3,
    /** The till's base centre on the counter top, left of the new-release display */
    register: [-3.25, COUNTER_TOP_Y, 1.6] as Vec3,
    /** Coffee table top centre */
    table: [0, 0.45, 0.2] as Vec3,
    couch: [0, 0, 1.4] as Vec3,
    pendant: [0, 2.6, 0.2] as Vec3,
} as const;

/**
 * The flat screen on the back wall over the stereo, where the LOAF neon hung: a 16:9 panel
 * playing the LOAF train piece (scene/StereoScreen), inside the posters' "neon-panel" keep-out
 * (back wall x −0.95…0.95, y 1.88…2.86; scripts/room/posters-layout). Sizes in metres; the
 * glass sits `glassZ` off the wall, the bezel's lip a few millimetres proud of it.
 */
export const WALL_SCREEN = {
    centre: ANCHORS.wallScreen,
    /** The lit picture */
    picture: { width: 1.4, height: 0.7875 },
    /** Unlit black glass between the picture and the bezel, each side */
    border: 0.008,
    /** The bezel's width at the top and sides, and the slightly deeper chin */
    bezel: 0.012,
    chin: 0.02,
    /** The panel's back is this far off the wall (a slim wall mount), its front face at glassZ */
    standoff: 0.025,
    glassZ: ANCHORS.wallScreen[2],
    /** How far the bezel's lip stands proud of the glass */
    lip: 0.0035,
} as const;

/** The screen's outer edges (bezel included) on the wall: x and y extents */
export function wallScreenBounds(): { left: number; right: number; bottom: number; top: number } {
    const { centre, picture, border, bezel, chin } = WALL_SCREEN;
    const halfW = picture.width / 2 + border + bezel;
    return {
        left: centre[0] - halfW,
        right: centre[0] + halfW,
        bottom: centre[1] - picture.height / 2 - border - chin,
        top: centre[1] + picture.height / 2 + border + bezel,
    };
}

// ── Turned frames ──────────────────────────────────────────────────────────────

/** A point in an object's own frame (turned `yaw` about +y, standing at `origin`) in world space */
export function localToWorld(origin: Vec3, yaw: number, local: Vec3): Vec3 {
    const cos = Math.cos(yaw);
    const sin = Math.sin(yaw);
    return [origin[0] + local[0] * cos + local[2] * sin, origin[1] + local[1], origin[2] - local[0] * sin + local[2] * cos];
}

/** The way an object turned `yaw` faces (its local +z), on the floor plane */
export function facing(yaw: number): Vec3 {
    return [Math.sin(yaw), 0, Math.cos(yaw)];
}

function add(a: Vec3, b: Vec3, scale = 1): Vec3 {
    return [a[0] + b[0] * scale, a[1] + b[1] * scale, a[2] + b[2] * scale];
}

// ── TV corner: the CRT and the DVD tower beside it (M2) ─────────────────────────

/**
 * A 27-inch CRT (outer shell 0.68 × 0.56 × 0.52 m) on a low stand in the back-right corner,
 * turned 30° toward the room. Its local frame: origin at the middle of the shell's underside
 * (sitting on the stand top), +x to the viewer's right, +z out of the screen.
 */
export const CRT = {
    /** The floor point under the TV's centre */
    base: [3.2, 0, -3.0] as Vec3,
    yaw: -30 * DEG,
    /** Top of the stand (milk crates or a low TV stand) the shell sits on */
    standTop: 0.44,
    /** Outer shell width, height, depth (front to back, before the tube's taper) */
    size: [0.68, 0.56, 0.52] as Vec3,
    screen: {
        /** Middle of the glass where it meets the bezel, local to the shell origin */
        centre: [0, 0.295, 0.252] as Vec3,
        /** The visible picture: a 27-inch 4:3 tube shows about 52 × 39 cm */
        width: 0.52,
        height: 0.39,
        /** How far the glass bulges forward at its centre */
        bulge: 0.014,
        cornerRadius: 0.03,
    },
} as const;

/** The CRT's shell origin (underside centre, on the stand) in world space */
export const CRT_ORIGIN: Vec3 = [CRT.base[0], CRT.standTop, CRT.base[2]];

/** A point in the CRT's local frame (see CRT) in world space */
export function crtToWorld(local: Vec3): Vec3 {
    return localToWorld(CRT_ORIGIN, CRT.yaw, local);
}

/** The middle of the screen glass, world space */
export function crtScreenCentre(): Vec3 {
    return crtToWorld(CRT.screen.centre);
}

/**
 * The picture's four corners in world space: top-left, top-right, bottom-right, bottom-left
 * as a viewer facing the screen sees them. Project these with the camera to place the DOM
 * player over the glass.
 */
export function crtScreenCorners(): [Vec3, Vec3, Vec3, Vec3] {
    const [cx, cy, cz] = CRT.screen.centre;
    const w = CRT.screen.width / 2;
    const h = CRT.screen.height / 2;
    return [
        crtToWorld([cx - w, cy + h, cz]),
        crtToWorld([cx + w, cy + h, cz]),
        crtToWorld([cx + w, cy - h, cz]),
        crtToWorld([cx - w, cy - h, cz]),
    ];
}

/**
 * The rotating DVD "power tower" right of the TV (as a viewer facing the screen sees it): a
 * round base, a tall square spine with a T handle on top, and four faces of racked cases.
 * Face 0 looks the same way as the TV screen at towerTurn 0; each quarter turn brings the
 * next face round (lib/room/videos towerFace).
 */
export const DVD_TOWER = {
    /** The floor point under the spine's axis: 0.68 m right of the TV's centre line */
    base: localToWorld(CRT.base, CRT.yaw, [0.68, 0, 0]),
    /** Face 0's facing at rest, the same as the screen's */
    yaw: CRT.yaw,
    /** Spine top (the T handle sits on it) */
    height: 1.3,
    /** The turntable base disc */
    baseRadius: 0.2,
    baseHeight: 0.04,
    /** Each face's width: an Amaray case (190 mm) lying in its slot, plus the frame */
    faceWidth: 0.23,
    faces: 4,
    /** The lowest and highest slot heights */
    slotsFrom: 0.12,
    slotsTo: 1.22,
} as const;

/** An Amaray DVD case: 135 mm wide, 190 mm tall, 14 mm thick */
export const DVD_CASE = { width: 0.135, height: 0.19, depth: 0.014 } as const;

// ── Clothing rack and accessory wall (M2) ───────────────────────────────────────

/**
 * The clothing rail along the left wall: a thin steel cable between two wall standoffs, in
 * front of a whitewashed display bay (the reference: a shop's wire across a bright backdrop).
 * Garments hang from it on wooden hangers whose hooks ride the cable, side-on to the room while
 * browsing; lib/room/garment-rail lays them out as a carousel (the row slides along the cable
 * past a fixed camera). The cable is 0.43 m off the wall, enough for a 72 cm garment hanging
 * side-on, and runs from the back wall's corner to just short of the counter.
 *
 * `pitchMin`/`pitchMax`/`endMargin`/`slide*` are lib/room/rack railLayout's (the first rail's
 * even spacing), kept for its contract; the room's rail uses the carousel fields below them.
 */
export const RACK_RAIL = {
    x: -4.07,
    /** Top of the cable at its standoffs, where the hanger hooks sit */
    y: 1.78,
    zFrom: -3.36,
    zTo: 0.26,
    /** The cable's radius (5 mm steel wire rope) */
    radius: 0.0025,
    /** How far the loaded cable sags at its middle */
    sag: 0.028,
    /** The standoffs' length out from the wall */
    standoff: 0.43,
    /** Unused by the cable (no floor feet); kept for the first rail's contract */
    footLength: 0.5,
    /** Room left at each end of the rail before the first hanger (railLayout) */
    endMargin: 0.2,
    /** Hanger spacing range along the rail (railLayout) */
    pitchMin: 0.11,
    pitchMax: 0.14,
    /** Hook top to the hanger's shoulder line */
    hookDrop: 0.075,
    /** How far a picked garment slides out toward the camera (+x) in railLayout */
    slideTurned: 0.16,
    slideCloseup: 0.34,
    /** The bay's middle along the wall: where the camera looks and the garment in focus hangs */
    bayZ: -1.53,
    /** The carousel: spacing in the lit middle, how many either side of the focus get it, and the squeezed spacing past them */
    pitch: 0.34,
    window: 3,
    bunchPitch: 0.075,
    minBunchPitch: 0.03,
    /** A garment turned to face you keeps its nearest neighbours this far away along the cable */
    parting: 0.52,
} as const;

/** The rack camera's distance from the cable while browsing: five to seven garments across a 16:10 screen */
export const RACK_BROWSE_DISTANCE = 1.95;
/** And close up: hook to hem fills most of the frame's height */
export const RACK_CLOSEUP_DISTANCE = 1.5;

/** The display bay: the whitewashed stretch of the left wall behind the rail, its LED bar on top */
export const RACK_BAY = {
    zFrom: RACK_RAIL.zFrom - 0.1,
    zTo: RACK_RAIL.zTo + 0.06,
    top: 2.24,
    /** The LED bar's height on the wall, and how far it stands out */
    ledY: 2.12,
    ledOut: 0.09,
} as const;

/** The cable's height (the top a hook rests on) at `z`: a shallow parabola between its standoffs */
export function cableY(z: number): number {
    const middle = (RACK_RAIL.zFrom + RACK_RAIL.zTo) / 2;
    const half = (RACK_RAIL.zTo - RACK_RAIL.zFrom) / 2;
    const t = clamp((z - middle) / half, -1, 1);
    return RACK_RAIL.y - RACK_RAIL.sag * (1 - t * t);
}

/**
 * The lit accessory wall on the back wall, left of the stereo: an LED-framed board with two
 * shelves. Slots by kind; lib/room/rack accessorySlots assigns products to them in order.
 */
export const ACCESSORY_WALL = {
    xFrom: -3.3,
    xTo: -1.8,
    /** The board's face, just off the back wall */
    z: -3.44,
    bottom: 0.3,
    top: 2.2,
    /** Shelf top heights and depth */
    shelves: [0.85, 1.36] as readonly number[],
    shelfDepth: 0.24,
} as const;

export type AccessoryKind = "pillow" | "phone-case" | "shoes" | "backpack" | "other";

export interface PropSlot {
    /** Where the item stands: the middle of its base on the surface, world space */
    position: Vec3;
    /** Turn about +y; 0 faces the room (+z) */
    yaw: number;
}

export const ACCESSORY_SLOTS: Record<AccessoryKind, ReadonlyArray<PropSlot>> = {
    shoes: [
        { position: [-3.06, 0.85, -3.3], yaw: 0.28 },
        { position: [-2.66, 0.85, -3.3], yaw: -0.22 },
    ],
    pillow: [{ position: [-2.13, 0.85, -3.36], yaw: 0 }],
    backpack: [{ position: [-2.98, 1.36, -3.32], yaw: 0.12 }],
    "phone-case": [
        { position: [-2.42, 1.36, -3.36], yaw: 0.08 },
        { position: [-2.17, 1.36, -3.36], yaw: -0.08 },
    ],
    other: [
        { position: [-1.98, 1.36, -3.34], yaw: 0 },
        { position: [-2.5, 1.36, -3.34], yaw: 0 },
    ],
};

// ── Coffee table: black book, magazine, spray cans (M2) ────────────────────────

export const TABLE_TOP_Y = ANCHORS.table[1];

/**
 * A black hardcover sketchbook, portrait A4 (21.5 × 30 cm closed, 3.2 cm thick with its cream
 * pages), lying on the left of the table. Its local frame: origin at the middle of its
 * underside, spine along the left edge (−x), page tops toward −z (away from the couch).
 * Open, it lies with its spine on `openSpine` so the spread clears the magazine.
 */
export const BLACK_BOOK = {
    position: [-0.27, TABLE_TOP_Y, 0.2] as Vec3,
    yaw: 0.1,
    width: 0.215,
    depth: 0.3,
    thickness: 0.032,
    /** Board thickness of each cover */
    board: 0.003,
    cornerRadius: 0.012,
    /** Where the spine lies while the book is open, straight on to the couch */
    openSpine: [-0.2, TABLE_TOP_Y, 0.2] as Vec3,
} as const;

/** A US magazine (21.3 × 27.6 cm, 4 mm thick) on the right of the table, same frame as the book */
export const MAGAZINE = {
    position: [0.26, TABLE_TOP_Y, 0.22] as Vec3,
    yaw: -0.16,
    width: 0.213,
    depth: 0.276,
    thickness: 0.004,
    openSpine: [0.25, TABLE_TOP_Y, 0.2] as Vec3,
} as const;

/** A 400 ml aerosol can: 66 mm across, 158 mm body, 200 mm to the top of the cap */
export const SPRAY_CAN = {
    radius: 0.033,
    bodyHeight: 0.158,
    height: 0.2,
} as const;

export interface SprayCanSpot {
    /** The middle of the can's base disc (lying down, its centre is `radius` off the floor) */
    position: Vec3;
    /** Euler XYZ about the base centre. Tipped over: z = ±π/2, then yaw */
    rotation: Vec3;
    surface: "table" | "floor";
    tipped: boolean;
}

const TIP = Math.PI / 2;

/** A few on the table (clear of the open magazine), a group on the floor under the right wall's pasted covers (one tipped over), a pair by the back wall */
export const SPRAY_CAN_SPOTS: ReadonlyArray<SprayCanSpot> = [
    // (the back pair toward the table's far edge, out of the open magazine's reading shot)
    { position: [0.49, TABLE_TOP_Y, -0.058], rotation: [0, 0.4, 0], surface: "table", tipped: false },
    { position: [0.558, TABLE_TOP_Y, -0.025], rotation: [0, 1.9, 0], surface: "table", tipped: false },
    { position: [0.5, TABLE_TOP_Y, 0.44], rotation: [0, -0.7, 0], surface: "table", tipped: false },
    { position: [4.3, 0, -1.58], rotation: [0, 0.2, 0], surface: "floor", tipped: false },
    { position: [4.37, 0, -1.45], rotation: [0, 2.6, 0], surface: "floor", tipped: false },
    { position: [4.24, 0, -1.36], rotation: [0, -1.1, 0], surface: "floor", tipped: false },
    { position: [4.08, SPRAY_CAN.radius, -1.16], rotation: [0, 0.65, TIP], surface: "floor", tipped: true },
    { position: [-1.56, 0, -3.32], rotation: [0, 0.9, 0], surface: "floor", tipped: false },
    { position: [-1.47, 0, -3.24], rotation: [0, -0.4, 0], surface: "floor", tipped: false },
];

// ── The counter's new-release display ─────────────────────────────────────────

/**
 * The new releases: a mini point-of-sale stand on the counter, beside the till at the corner
 * of the L, turned toward the room so it reads from the overview and from its own station.
 * Two S-curved side panels, a curved header across the top, four shelves with lips between
 * them. Its local frame: origin at the middle of its base on the counter top, +z out of its
 * front, +x to the right of someone facing it.
 */
export const NEW_RELEASE_DISPLAY = {
    base: [-2.66, COUNTER_TOP_Y, 1.6] as Vec3,
    /** Between the overview camera and the station's, so it reads from both */
    yaw: 40 * DEG,
    width: 0.42,
    height: 0.62,
    /** Front to back at the base; the S-curve takes the front edge back as it rises */
    depth: 0.22,
    /** Each side panel's thickness */
    panel: 0.018,
    /** Shelf tops above the base, the top shelf first: the CDs, the tapes, the tapes' second facing, the stock lying flat */
    shelves: [0.38, 0.255, 0.13, 0.03] as readonly number[],
    /** Shelf board thickness, and the lip's height over the shelf top */
    board: 0.012,
    lip: 0.012,
    /** The curved header: from here to the top, bowed forward by `headerBow` at its middle */
    headerBottom: 0.515,
    headerBow: 0.026,
} as const;

const smooth = (t: number) => {
    const c = clamp(t, 0, 1);
    return c * c * (3 - 2 * c);
};

/**
 * The side panels' front edge (local z) at height `y`: deep at the foot, curving back to the
 * shallow top shelf, then forward again under the header. The panels' back edge is straight
 * at −depth/2, so each shelf runs from there to this.
 */
export function displayFrontZ(y: number): number {
    const back = NEW_RELEASE_DISPLAY.depth / 2;
    return back - 0.125 * smooth((y - 0.04) / 0.38) + 0.06 * smooth((y - 0.4) / 0.16);
}

/** A point in the display's local frame in world space */
export function displayToWorld(local: Vec3): Vec3 {
    return localToWorld(NEW_RELEASE_DISPLAY.base, NEW_RELEASE_DISPLAY.yaw, local);
}

/** The display's bounds on the counter, axis-aligned, with a little room round it */
function displayBounds(pad: number): Box {
    const { width, height, depth } = NEW_RELEASE_DISPLAY;
    const corners: Vec3[] = [];
    for (const x of [-width / 2, width / 2]) for (const y of [0, height]) for (const z of [-depth / 2, depth / 2]) corners.push(displayToWorld([x, y, z]));
    const axis = (i: 0 | 1 | 2, pick: (...values: number[]) => number) => pick(...corners.map((corner) => corner[i]));
    return {
        min: [axis(0, Math.min) - pad, axis(1, Math.min), axis(2, Math.min) - pad],
        max: [axis(0, Math.max) + pad, axis(1, Math.max) + pad, axis(2, Math.max) + pad],
    };
}

// ── The cashier ────────────────────────────────────────────────────────────────

/**
 * The cashier (scene/Cashier, lib/room/cashier): a 1.45 m kid who tends the new releases. He has
 * two posts, tied to where the visitor is: at the stand behind the counter's return while the
 * visitor is at New releases, and at the open end of the counter by the clothing rack the rest of
 * the time, full height on the real floor. He walks between them round the end of the return.
 *
 * `step` is a stage trick, and nothing draws it: behind a 1.05 m counter a 1.45 m kid is a head
 * and nothing else, with his hands (so every gesture) under the top. Behind the return he stands
 * on a step this high, a milk crate's, so he shows from the belly up. No station's camera can see
 * the floor back there (tests/room-cashier.test.mts walks the sight lines). Set it to 0 for the
 * honest head-only version.
 */
export const CASHIER = {
    /** Soles to the top of the hair; drawn at scale 1 */
    height: 1.45,
    /** His axis at each post and the corner between them, [x, z] */
    roomPost: [-2.85, -0.62] as readonly [number, number],
    waypoint: [-3.25, 0.1] as readonly [number, number],
    standPost: [-3.25, 0.81] as readonly [number, number],
    /** The step behind the return, and the stretch of z over which he climbs it */
    step: 0.28,
    stepFrom: 0.15,
    stepTo: 0.45,
    /** The standing clips' soles sit about 2 cm under his origin */
    lift: 0.02,
    /** Half his width, shoulders and baggy jeans: what the path keeps off the counter and the rail */
    radius: 0.22,
    /** Where he stares off to: the TV, and the clothes on the rail beside him */
    stareTv: [CRT.base[0], 0.9, CRT.base[2]] as Vec3,
    stareRack: [RACK_RAIL.x, 1.3, -0.9] as Vec3,
    /** The camera comes no closer than this to his axis without him stepping out of the picture (the accessory wall's shot stands beside his room post) */
    cameraClearance: 0.55,
} as const;

/** How high the floor under him is at `z` along his path: 0 in the room, CASHIER.step behind the return */
export function cashierStepHeight(z: number): number {
    return CASHIER.step * smooth((z - CASHIER.stepFrom) / (CASHIER.stepTo - CASHIER.stepFrom));
}

/**
 * The New releases camera (desktops, tablets and phones held sideways; a portrait phone looks
 * along it). Square on to the stand the cashier can't be seen at all: the stand's top is at
 * 1.67 m and he is 1.45 m. So the shot swings `turn` round the stand toward the room, from where
 * the stand still reads and he stands beside it.
 */
export const SHELF_COUNTER_SHOT = { turn: 26 * DEG, distance: 1.45, above: 0.58 } as const;

/** The counter shot's pose: SHELF_COUNTER_SHOT from the stand's base, looking a little right of its middle */
export const SHELF_COUNTER_POSE: StationPose = (() => {
    const yaw = NEW_RELEASE_DISPLAY.yaw + SHELF_COUNTER_SHOT.turn;
    const [x, y, z] = NEW_RELEASE_DISPLAY.base;
    return {
        position: [x + Math.sin(yaw) * SHELF_COUNTER_SHOT.distance, y + SHELF_COUNTER_SHOT.above, z + Math.cos(yaw) * SHELF_COUNTER_SHOT.distance],
        target: displayToWorld([0.13, 0.33, 0.02]),
    };
})();

/**
 * The stand square on at standing height, a little above it: all four shelves and the header
 * fill most of the frame. A portrait phone's close-up (sub-shot "shelf-near"), one tap in from
 * the counter shot, where a release is big enough to tap. It was the station's only shot before
 * the cashier.
 */
export const SHELF_NEAR_POSE: StationPose = { position: displayToWorld([0, 0.56, 1.3]), target: displayToWorld([0, 0.33, 0.02]) };

// ── Desktop stations ───────────────────────────────────────────────────────────

/** The TV corner's shots look the way the screen faces, back toward it */
const TV_FRONT = facing(CRT.yaw);
/** Midway between the TV's left edge and the tower's far side, where the TV station looks */
const TV_CORNER_CENTRE: Vec3 = localToWorld(CRT.base, CRT.yaw, [0.27, 0.78, 0]);
/**
 * Where the DVD station looks: a little above the tower's half height (the fanned cases on
 * its cap stay in frame under the HUD), and 0.26 m from its axis toward the TV, so with the
 * station's focal offset the TV's glass (where a pulled-out case's DVD menu shows) and the
 * tower both sit right of the video panel on the left (424 px of a 1440 px screen)
 */
const DVD_SHOT_CENTRE: Vec3 = localToWorld(CRT.base, CRT.yaw, [0.42, 0.8, 0]);

/** Desktop camera poses (FOV 40°) */
export const DESKTOP_STATIONS: Record<StationId, StationPose> = {
    entrance: { position: [0, 1.7, 5.6], target: [0, 1.2, 0] },
    overview: { position: [0, 1.75, 4.6], target: [0, 1.1, -1.0] },
    // Close enough that the box fills the frame; its front turns to face this (CRATE_YAW)
    crate: { position: [2.75, 1.22, 1.05], target: [3.42, 0.62, 0.58] },
    // The counter shot (SHELF_COUNTER_POSE): the stand from 26° round toward the room, the cashier beside it
    shelf: SHELF_COUNTER_POSE,
    stereo: { position: [0, 1.2, -1.2], target: [0, 0.9, -3.1] },
    // The tower full height right of centre, the TV's whole screen beside it clear of the panel
    dvd: { position: add(add(DVD_SHOT_CENTRE, TV_FRONT, 2.65), [0, 0.22, 0]), target: DVD_SHOT_CENTRE },
    // The TV and the tower together, a couple of metres back: antenna and fanned cases in frame
    tv: { position: add(add(TV_CORNER_CENTRE, TV_FRONT, 2.6), [0, 0.4, 0]), target: TV_CORNER_CENTRE },
    // Square on to the bay: the row slides past (lib/room/garment-rail), so the camera stays put
    rack: { position: [RACK_RAIL.x + RACK_BROWSE_DISTANCE, 1.37, RACK_RAIL.bayZ], target: [RACK_RAIL.x, 1.31, RACK_RAIL.bayZ] },
    // Both shelves and the backpack's top with room for the HUD bar above and the list below
    accessories: { position: [-2.55, 1.42, -1.12], target: [-2.55, 1.3, -3.4] },
    table: { position: [0, 1.38, 1.15], target: [0, 0.48, 0.2] },
};

/**
 * The crate box (and the pallet table under it) turns its front, local +z, to the crate
 * station's camera, so its rows run back along local −z
 */
export const CRATE_YAW = Math.atan2(
    DESKTOP_STATIONS.crate.position[0] - ANCHORS.crate[0],
    DESKTOP_STATIONS.crate.position[2] - ANCHORS.crate[2]
);

/** A box turned about +y: its centre, half extents along its own axes, and the turn */
export interface OrientedBox {
    centre: Vec3;
    half: Vec3;
    yaw: number;
}

/** Each zone's bounds, for phone framing and hit volumes */
export const ZONE_BOXES: Record<ZoneId, Box> = {
    crate: { min: [3.0, 0.45, 0.25], max: [3.8, 0.95, 0.95] },
    shelf: displayBounds(0.02),
    stereo: { min: [-1.35, 0, -3.45], max: [1.35, 1.3, -2.75] },
    dvd: {
        min: [DVD_TOWER.base[0] - 0.22, 0, DVD_TOWER.base[2] - 0.22],
        max: [DVD_TOWER.base[0] + 0.22, DVD_TOWER.height + 0.08, DVD_TOWER.base[2] + 0.22],
    },
    tv: { min: [2.85, 0, -3.45], max: [4.05, 1.38, -2.4] },
    rack: { min: [RACK_RAIL.x - 0.38, 0.85, RACK_RAIL.zFrom - 0.05], max: [RACK_RAIL.x + 0.38, RACK_RAIL.y + 0.12, RACK_RAIL.zTo + 0.02] },
    accessories: { min: [ACCESSORY_WALL.xFrom - 0.05, ACCESSORY_WALL.bottom, -3.5], max: [ACCESSORY_WALL.xTo + 0.05, ACCESSORY_WALL.top, -3.12] },
    table: { min: [-0.6, 0, -0.1], max: [0.6, 0.66, 0.5] },
};

/**
 * Tighter phone framing where a zone's box is much bigger than what its station shows. The
 * crate's zone box is axis-aligned and covers the pallet table, but the crate itself is a
 * 0.33 m box turned toward its camera, so framing the zone box left the CDs tiny on a phone.
 * The crate frame is the box from its floor to just above the CDs, about 0.4 m front to back.
 * The TV corner is turned with the TV; the tower frame is the tower alone.
 */
export const PHONE_FRAMES: Partial<Record<ZoneId, OrientedBox>> = {
    crate: { centre: [ANCHORS.crate[0], ANCHORS.crate[1] + 0.09, ANCHORS.crate[2]], half: [0.19, 0.1, 0.21], yaw: CRATE_YAW },
    // The mini system on its cabinet and the speakers' inner halves: framing the whole 2.7 m
    // back wall put a portrait phone's camera behind the couch, with the stereo small over it
    stereo: { centre: [0, 0.78, -3.15], half: [0.78, 0.5, 0.3], yaw: 0 },
    // The counter display alone, header to base, so a portrait phone shows it big
    shelf: {
        centre: displayToWorld([0, NEW_RELEASE_DISPLAY.height / 2, 0]),
        half: [NEW_RELEASE_DISPLAY.width / 2 + 0.01, NEW_RELEASE_DISPLAY.height / 2 + 0.01, NEW_RELEASE_DISPLAY.depth / 2],
        yaw: NEW_RELEASE_DISPLAY.yaw,
    },
    tv: { centre: localToWorld(CRT.base, CRT.yaw, [0.27, 0.68, 0]), half: [0.62, 0.66, 0.3], yaw: CRT.yaw },
    // Floor to the top of the cases fanned on its cap (about 0.2 m over the spine)
    dvd: { centre: [DVD_TOWER.base[0], (DVD_TOWER.height + 0.2) / 2, DVD_TOWER.base[2]], half: [0.2, (DVD_TOWER.height + 0.2) / 2, 0.2], yaw: DVD_TOWER.yaw },
    table: { centre: [0, TABLE_TOP_Y + 0.08, 0.2], half: [0.6, 0.1, 0.3], yaw: 0 },
    // The two shelves and what stands on them, not the whole board: framing the board from a
    // phone put the camera back over the counter, inside its top
    accessories: { centre: [(ACCESSORY_WALL.xFrom + ACCESSORY_WALL.xTo) / 2, 1.32, ACCESSORY_WALL.z + 0.14], half: [0.64, 0.5, 0.14], yaw: 0 },
};

function orientedCorners(box: OrientedBox): Vec3[] {
    const { centre, half, yaw } = box;
    const corners: Vec3[] = [];
    for (const sx of [-1, 1]) {
        for (const sy of [-1, 1]) {
            for (const sz of [-1, 1]) corners.push(localToWorld(centre, yaw, [sx * half[0], sy * half[1], sz * half[2]]));
        }
    }
    return corners;
}

function boxCorners(box: Box): Vec3[] {
    const corners: Vec3[] = [];
    for (const x of [box.min[0], box.max[0]]) {
        for (const y of [box.min[1], box.max[1]]) {
            for (const z of [box.min[2], box.max[2]]) corners.push([x, y, z]);
        }
    }
    return corners;
}

/** What a portrait phone frames: a centre and 8 world-space corners */
export interface PhoneFrame {
    centre: Vec3;
    corners: Vec3[];
}

/** The centre and the 8 world-space corners a portrait phone frames for a zone */
export function phoneFrame(zone: ZoneId): PhoneFrame {
    const oriented = PHONE_FRAMES[zone];
    if (oriented) return { centre: oriented.centre, corners: orientedCorners(oriented) };
    const box = ZONE_BOXES[zone];
    return { centre: boxCentre(box), corners: boxCorners(box) };
}

// ── Shots inside a zone ────────────────────────────────────────────────────────

/**
 * Closer shots within a zone: the TV head-on while a video plays, the open black book and
 * magazine from the couch, and a garment on the rail turned toward you or close up.
 */
export type SubShot = "tv-watch" | "book" | "mag" | "rack-turned" | "rack-closeup" | "shelf-near";

export interface ShotRequest {
    station: ZoneId;
    sub?: SubShot | null;
    /** The rack: the z of the garment (or rail point) the camera centres on */
    railZ?: number | null;
}

export interface ZoneShot {
    /** The desktop and landscape pose */
    pose: StationPose;
    /**
     * camera-controls focal offset on desktop, metres along the camera's own x. Negative
     * moves the camera left, so the subject sits right of centre (a DOM card on the left)
     */
    focalX: number;
    /** What a portrait phone frames, looking along the pose's direction */
    frame: PhoneFrame;
    /**
     * The band a portrait phone frames it into, as fractions of the screen (PHONE_FIT_PADDING
     * unless the zone's panel needs more): the bar and the tab strip take the top ~14%, and a
     * zone whose sheet is open takes up to 45% at the bottom
     */
    padding?: PhonePadding;
}

export interface PhonePadding {
    paddingTop: number;
    paddingBottom: number;
    paddingLeft: number;
    paddingRight: number;
}

/**
 * The phone HUD (hud/RoomHud: a 48 px bar over a 44 px row of station chips) ends about 94 px
 * down, 11–14% of a portrait phone. Its sheets (hud/BottomSheet) float above the player pill
 * (the bottom 96 px) and open at a peek that ends under each panel's main controls, so their
 * tops sit 33–45% up the screen.
 *
 * Under the bar and its chips, over the video sheet's peek (the filters, or a case's Play)
 */
const PHONE_PADDING_TALL_SHEET: PhonePadding = { paddingTop: 0.14, paddingBottom: 0.42, paddingLeft: 0.06, paddingRight: 0.06 };
/** Over the table's and the book's or magazine's sheets */
const PHONE_PADDING_SHEET: PhonePadding = { paddingTop: 0.14, paddingBottom: 0.41, paddingLeft: 0.06, paddingRight: 0.06 };
/** Over the accessory wall's folded list */
const PHONE_PADDING_BAR: PhonePadding = { paddingTop: 0.14, paddingBottom: 0.22, paddingLeft: 0.06, paddingRight: 0.06 };
/** The counter display: under the bar and its chips, clear of the player pill, as big as the band allows (a lifted item's sheet covers its foot) */
const PHONE_PADDING_DISPLAY: PhonePadding = { paddingTop: 0.13, paddingBottom: 0.14, paddingLeft: 0.06, paddingRight: 0.06 };
/**
 * The counter shot on a portrait phone: the stand and the cashier beside it, in the lower middle
 * of the screen: the wall's posters and his speech bubble's room over his head, and only a strip
 * of the counter's dark front between the stand's foot and the dock
 */
const PHONE_PADDING_COUNTER: PhonePadding = { paddingTop: 0.27, paddingBottom: 0.13, paddingLeft: 0.04, paddingRight: 0.04 };
/** Over the stereo's short sheet (now playing with the transport in it) */
const PHONE_PADDING_STEREO: PhonePadding = { paddingTop: 0.14, paddingBottom: 0.36, paddingLeft: 0.06, paddingRight: 0.06 };

/** Each zone's phone band where its panel isn't the default's (New releases has its own two shots: zoneShot) */
const PHONE_PADDING: Partial<Record<ZoneId, PhonePadding>> = {
    stereo: PHONE_PADDING_STEREO,
    tv: PHONE_PADDING_TALL_SHEET,
    dvd: PHONE_PADDING_TALL_SHEET,
    table: PHONE_PADDING_SHEET,
    accessories: PHONE_PADDING_BAR,
};

/**
 * What a portrait phone frames at the counter shot: the stand, and a box round the cashier at his
 * stand post from the counter top to over his head (he stands on CASHIER.step there)
 */
export const SHELF_COUNTER_FRAME: PhoneFrame = (() => {
    const stand = orientedCorners(PHONE_FRAMES.shelf as OrientedBox);
    const [x, z] = CASHIER.standPost;
    const post = boxCorners({ min: [x - 0.2, COUNTER_TOP_Y + 0.03, z - 0.2], max: [x + 0.2, CASHIER.step + CASHIER.height, z + 0.2] });
    const corners = [...stand, ...post];
    const mid = (axis: 0 | 1 | 2) => (Math.min(...corners.map((c) => c[axis])) + Math.max(...corners.map((c) => c[axis]))) / 2;
    return { centre: [mid(0), mid(1), mid(2)], corners };
})();

/**
 * Desktop focal offsets for stations whose panel sits bottom-left over the canvas (the video
 * panel at the TV corner and the tower): the camera slides left so what you came to see sits
 * right of centre, clear of it
 */
export const STATION_FOCAL_X: Partial<Record<ZoneId, number>> = { tv: -0.45, dvd: -0.32 };

/** How far from the screen the watching shot sits: the 52 cm picture fills about 55% of a 16:9 frame at 40° */
export const TV_WATCH_DISTANCE = 0.73;
/** Reading distance over the open book or magazine, about 62° down */
const READ_DISTANCE = 0.64;
const READ_ELEVATION = 62 * DEG;

/** The rail's camera centre is kept this far in from its ends */
const RAIL_CAMERA_INSET = 0.55;


export function clamp(value: number, min: number, max: number): number {
    return Math.min(max, Math.max(min, value));
}

/** Where the rack camera centres along the rail for a garment at `z` */
export function railCameraZ(z: number): number {
    return clamp(z, RACK_RAIL.zFrom + RAIL_CAMERA_INSET, RACK_RAIL.zTo - RAIL_CAMERA_INSET);
}

/** Looking down at an open spread from the couch side */
function readingPose(spine: Vec3): StationPose {
    const target: Vec3 = [spine[0], spine[1] + 0.02, spine[2] - 0.01];
    return {
        position: [target[0], target[1] + READ_DISTANCE * Math.sin(READ_ELEVATION), target[2] + READ_DISTANCE * Math.cos(READ_ELEVATION)],
        target,
    };
}

function frameOf(box: OrientedBox): PhoneFrame {
    return { centre: box.centre, corners: orientedCorners(box) };
}

/**
 * The shot for a zone, or for a closer shot inside it. Pure, so CameraRig and the tests
 * read the same poses.
 */
export function zoneShot(request: ShotRequest): ZoneShot {
    const { station } = request;
    const sub = request.sub ?? null;
    if (station === "tv" && sub === "tv-watch") {
        const centre = crtScreenCentre();
        const front = facing(CRT.yaw);
        return {
            pose: { position: add(centre, front, TV_WATCH_DISTANCE), target: centre },
            focalX: 0,
            frame: frameOf({ centre, half: [CRT.size[0] / 2, CRT.size[1] / 2, 0.05], yaw: CRT.yaw }),
        };
    }
    if (station === "table" && (sub === "book" || sub === "mag")) {
        const spine = sub === "book" ? BLACK_BOOK.openSpine : MAGAZINE.openSpine;
        const half: Vec3 = sub === "book" ? [BLACK_BOOK.width + 0.02, 0.03, BLACK_BOOK.depth / 2 + 0.02] : [MAGAZINE.width + 0.02, 0.02, MAGAZINE.depth / 2 + 0.02];
        return {
            pose: readingPose(spine),
            focalX: 0,
            frame: frameOf({ centre: [spine[0], spine[1] + 0.01, spine[2]], half, yaw: 0 }),
            padding: PHONE_PADDING_SHEET,
        };
    }
    if (station === "rack") {
        // The row slides along the cable (garment-rail), so the garment in focus is always at
        // the bay's middle: the camera never trucks, and `railZ` isn't needed
        const z = RACK_RAIL.bayZ;
        const x = RACK_RAIL.x;
        if (sub === "rack-closeup") {
            return {
                pose: { position: [x + RACK_CLOSEUP_DISTANCE, 1.4, z], target: [x, 1.36, z] },
                focalX: -0.27,
                // Hook to hem clear of the phone's top bar, with room under it for the bottom sheet (the lower 45% of the screen)
                frame: frameOf({ centre: [x, 1.31, z], half: [0.06, 0.62, 0.37], yaw: 0 }),
            };
        }
        return {
            pose: DESKTOP_STATIONS.rack,
            focalX: 0,
            // About three garments across, hooks to hems, over the rail bar
            frame: frameOf({ centre: [x, 1.36, z], half: [0.08, 0.5, 0.54], yaw: 0 }),
        };
    }
    if (station === "shelf") {
        // The phone's close-up, exactly the station's shot before the cashier
        if (sub === "shelf-near") return { pose: SHELF_NEAR_POSE, focalX: 0, frame: phoneFrame("shelf"), padding: PHONE_PADDING_DISPLAY };
        return { pose: SHELF_COUNTER_POSE, focalX: 0, frame: SHELF_COUNTER_FRAME, padding: PHONE_PADDING_COUNTER };
    }
    return { pose: DESKTOP_STATIONS[station], focalX: STATION_FOCAL_X[station] ?? 0, frame: phoneFrame(station), padding: PHONE_PADDING[station] };
}

// ── Where a visit starts, and the phone's two New releases shots ───────────────

/**
 * The station a plain visit opens at once the shutter is up. Phones (the HUD's phone layouts:
 * narrower than 640 px, or shorter than 500 px held sideways) open at New releases, where the
 * cashier is: from a portrait phone's overview the counter is off the left edge of the screen.
 * Tablets and desktops open at the overview. A deep link never comes through here.
 */
export function startStation(isPhone: boolean, width: number, height: number): "overview" | "shelf" {
    return isPhone && (width < 640 || height < 500) ? "shelf" : "overview";
}

/**
 * New releases on a portrait phone has two shots: the counter shot (the stand and the cashier,
 * the stand about a third of the screen wide) and the close-up one tap in ("shelf-near", where a
 * release can be tapped). `near` is the store's shelfNear. Everywhere else the station has one shot.
 */
export function shelfSubShot(near: boolean, isPhone: boolean, portrait: boolean): SubShot | null {
    return near && isPhone && portrait ? "shelf-near" : null;
}

/** The counter shot on a portrait phone: a tap on the stand steps in rather than lifting a release */
export function shelfIsWide(station: StationId, near: boolean, isPhone: boolean, portrait: boolean): boolean {
    return station === "shelf" && isPhone && portrait && !near;
}

/** Where the camera may go: inside the room plus the street in front of the shutter */
export const CAMERA_BOUNDARY: Box = { min: [-4.3, 0.3, -3.3], max: [4.3, 3.0, 5.8] };

/** How far a desktop station lets the mouse look around (no free orbit) */
export const STATION_CLAMP_DEG = 12;
/** Mouse parallax at the overview */
export const OVERVIEW_PARALLAX_DEG = 3;
/**
 * CameraControls smoothTime for glides between stations. camera-controls' smoothDamp is a
 * critically damped spring (ω = 2 / smoothTime): at 0.25 a 4 m glide is about 99% there at
 * 0.8 s, and CameraRig snaps the last few millimetres
 */
export const GLIDE_SMOOTH_TIME = 0.25;

/**
 * The phone's entry pose: the room seen through the shutter opening from just outside it,
 * about 13° down. It used to look in from above the opening (3 m up, 35° down, like a map),
 * but from up there the pendant bulb over the table hangs right in front of the wall screen
 * over the stereo, whatever the tilt: below about 2.1 m the bulb clears the screen's top. On a
 * 390 × 844 portrait screen the screen sits whole under the top bar (its top edge about 146 px
 * down), the stereo under it and the coffee table above the couch and the dock
 */
export const PHONE_MAP_POSE: StationPose = { position: [0, 1.95, 4.6], target: [0, 0.9, 0] };

/** Padding for CameraControls.fitToBox on portrait phones, as fractions of the box */
export const PHONE_FIT_PADDING: PhonePadding = { paddingTop: 0.08, paddingBottom: 0.32, paddingLeft: 0.06, paddingRight: 0.06 };

/**
 * The HUD tabs, the phone's dock and its swipe ring: a clockwise walk along the walls, seen from
 * above with the shutter at the bottom. It starts at the new releases on the counter by the
 * shutter (front left, x ≈ −3.5), goes up the left wall to the clothing rail (x −4.07), along
 * the back wall past the accessory wall (back left) to the stereo (back centre) and the TV
 * corner (back right), then down the right wall to the crate (x 3.4). The coffee table in the
 * middle is the hub: the ring closes through it, crate → table → counter, which is also the
 * walk back across the room. The DVD tower is part of the TV corner's stop; its own station is
 * a tap away there, and a swipe from it walks on as from the TV.
 */
export const RING_ORDER: ZoneId[] = ["shelf", "rack", "accessories", "stereo", "tv", "crate", "table"];

/**
 * The stop `delta` steps round the ring from `station`, wrapping. The DVD tower counts as the
 * TV corner. From the shutter or the overview, a step forward starts the walk at the counter
 * and a step back starts it at the hub.
 */
export function ringNeighbour(station: StationId, delta: number): ZoneId {
    const from = station === "dvd" ? "tv" : station;
    const index = RING_ORDER.indexOf(from as ZoneId);
    const count = RING_ORDER.length;
    if (index < 0) return delta >= 0 ? RING_ORDER[0] : RING_ORDER[count - 1];
    const step = Math.trunc(delta) || 0;
    return RING_ORDER[(((index + step) % count) + count) % count];
}

/** Every zone is built */
export const LIVE_ZONES: ReadonlyArray<ZoneId> = ["shelf", "crate", "stereo", "tv", "dvd", "rack", "accessories", "table"];

/** Human names for station tabs, the room map and announcements */
export const STATION_LABELS: Record<StationId, string> = {
    entrance: "Entrance",
    overview: "The room",
    crate: "Crate",
    shelf: "New releases",
    stereo: "Stereo",
    dvd: "DVD tower",
    tv: "TV & DVDs",
    rack: "Clothing rack",
    accessories: "Accessories",
    table: "Table",
};

/** Portrait framing for anything taller than it is wide */
export function isPortrait(aspect: number): boolean {
    return aspect < 1;
}

/** Vertical field of view: 40° on desktop, 55° on portrait phones, 50° on landscape phones and tablets */
export function fovFor(isPhone: boolean, aspect: number): number {
    if (isPortrait(aspect)) return 55;
    return isPhone ? 50 : 40;
}

/** Whether a station uses the phone box framing rather than the desktop pose */
export function usesBoxFraming(isPhone: boolean, aspect: number): boolean {
    return isPhone && isPortrait(aspect);
}

export function boxCentre(box: Box): Vec3 {
    return [(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2, (box.min[2] + box.max[2]) / 2];
}

/**
 * Where an inspected item floats, in camera space (camera looks down −z): 0.7 m in front of
 * the lens, right of centre on desktop so the DOM card sits bottom-left, and in the top part
 * of a portrait screen above the bottom sheet.
 */
export function inspectAnchor(portrait: boolean): Vec3 {
    return portrait ? [0, 0.16, -0.7] : [0.14, 0, -0.7];
}
