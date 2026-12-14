import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
    ANCHORS,
    CRATE_YAW,
    DESKTOP_STATIONS,
    ZONE_BOXES,
    boxCentre,
    phoneFrame,
    ACCESSORY_SLOTS,
    ACCESSORY_WALL,
    BLACK_BOOK,
    CAMERA_BOUNDARY,
    COUNTER,
    COUNTER_TOP_Y,
    CRT,
    DVD_TOWER,
    LIVE_ZONES,
    MAGAZINE,
    NEW_RELEASE_DISPLAY,
    REGISTER_SIZE,
    RACK_RAIL,
    RING_ORDER,
    ROOM,
    SPRAY_CAN,
    SPRAY_CAN_SPOTS,
    STATION_LABELS,
    TABLE_TOP_Y,
    crtScreenCentre,
    crtScreenCorners,
    displayFrontZ,
    displayToWorld,
    facing,
    localToWorld,
    railCameraZ,
    CASHIER,
    SHELF_COUNTER_FRAME,
    SHELF_COUNTER_POSE,
    SHELF_COUNTER_SHOT,
    SHELF_NEAR_POSE,
    shelfIsWide,
    shelfSubShot,
    startStation,
    zoneShot,
    type Box,
    type Vec3,
    type ZoneId,
} from '../src/lib/room/stations.ts';
import * as stations from '../src/lib/room/stations.ts';

function span(corners: ReadonlyArray<readonly [number, number, number]>, axis: 0 | 1 | 2): number {
    const values = corners.map((c) => c[axis]);
    return Math.max(...values) - Math.min(...values);
}

describe('phoneFrame', () => {
    test('a zone without its own frame uses its zone box', () => {
        const { centre, corners } = phoneFrame('rack');
        assert.deepEqual(centre, boxCentre(ZONE_BOXES.rack));
        assert.equal(corners.length, 8);
        assert.ok(Math.abs(span(corners, 0) - (ZONE_BOXES.rack.max[0] - ZONE_BOXES.rack.min[0])) < 1e-9);
    });

    test('the stereo frame is the system and the speakers round it, not the whole back wall', () => {
        const { corners } = phoneFrame('stereo');
        assert.ok(span(corners, 0) < ZONE_BOXES.stereo.max[0] - ZONE_BOXES.stereo.min[0]);
        assert.ok(span(corners, 0) > ANCHORS.stereoUnitWidth);
    });

    test('the crate frame is the crate itself, tighter than its zone box', () => {
        const { centre, corners } = phoneFrame('crate');
        assert.equal(corners.length, 8);
        assert.equal(centre[0], ANCHORS.crate[0]);
        assert.equal(centre[2], ANCHORS.crate[2]);
        const zone = ZONE_BOXES.crate;
        assert.ok(span(corners, 0) < zone.max[0] - zone.min[0]);
        assert.ok(span(corners, 2) < zone.max[2] - zone.min[2]);
    });

    test('the crate frame is turned to face the crate camera', () => {
        const { centre, corners } = phoneFrame('crate');
        // The frame's front face (local +z) points at the desktop crate station
        const front = corners.filter((_, i) => i % 2 === 1);
        const frontCentre = [0, 2].map((axis) => front.reduce((sum, c) => sum + c[axis], 0) / front.length);
        const toFront = Math.atan2(frontCentre[0] - centre[0], frontCentre[1] - centre[2]);
        const toCamera = Math.atan2(
            DESKTOP_STATIONS.crate.position[0] - centre[0],
            DESKTOP_STATIONS.crate.position[2] - centre[2]
        );
        assert.ok(Math.abs(toFront - toCamera) < 1e-9);
        assert.ok(Math.abs(toFront - CRATE_YAW) < 1e-9);
    });
});


const close = (a: number, b: number, eps = 1e-9) => Math.abs(a - b) < eps;
const inside = (p: Vec3, box: Box, pad = 0) =>
    p.every((v, i) => v >= box.min[i] - pad && v <= box.max[i] + pad);
const overlaps = (a: Box, b: Box) => a.min.every((_, i) => a.min[i] < b.max[i] && b.min[i] < a.max[i]);
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const length = (a: Vec3) => Math.sqrt(dot(a, a));

describe('layout (M2)', () => {
    test('every zone box sits inside the room, and none overlap', () => {
        const room: Box = { min: ROOM.min, max: ROOM.max };
        const zones = Object.entries(ZONE_BOXES) as Array<[ZoneId, Box]>;
        for (const [id, box] of zones) {
            assert.ok(inside(box.min, room) && inside(box.max, room), id);
        }
        for (let i = 0; i < zones.length; i++) {
            for (let j = i + 1; j < zones.length; j++) {
                const [a, boxA] = zones[i];
                const [b, boxB] = zones[j];
                // The tower is part of the TV corner
                if ((a === 'tv' && b === 'dvd') || (a === 'dvd' && b === 'tv')) continue;
                assert.ok(!overlaps(boxA, boxB), `${a} overlaps ${b}`);
            }
        }
    });

    test('the DVD tower stands right beside the TV, clear of it and of the walls', () => {
        const right = sub(DVD_TOWER.base, CRT.base);
        const along = dot(right, localToWorld([0, 0, 0], CRT.yaw, [1, 0, 0]));
        // To the right of the screen as a viewer sees it, beside it rather than behind or in front
        assert.ok(along > CRT.size[0] / 2 + DVD_TOWER.baseRadius, 'clears the TV');
        assert.ok(along < 0.9, 'right next to it');
        assert.ok(Math.abs(dot(right, facing(CRT.yaw))) < 0.05, 'level with the screen');
        assert.ok(DVD_TOWER.base[0] + DVD_TOWER.baseRadius < ROOM.max[0]);
        assert.ok(DVD_TOWER.base[2] - DVD_TOWER.baseRadius > ROOM.min[2]);
        // The TV's back corners stay off the back wall
        for (const x of [-1, 1]) {
            const corner = localToWorld([CRT.base[0], 0, CRT.base[2]], CRT.yaw, [(x * CRT.size[0]) / 2, 0, -CRT.size[2] / 2]);
            assert.ok(corner[2] > ROOM.min[2] + 0.05, 'TV off the wall');
        }
    });

    test('the CRT screen faces the room, 52 × 39 cm, its corners in order', () => {
        const [tl, tr, br, bl] = crtScreenCorners();
        assert.ok(close(length(sub(tr, tl)), CRT.screen.width));
        assert.ok(close(length(sub(tl, bl)), CRT.screen.height));
        assert.ok(tl[1] > bl[1] && tr[1] > br[1]);
        const centre = crtScreenCentre();
        const mid: Vec3 = [(tl[0] + br[0]) / 2, (tl[1] + br[1]) / 2, (tl[2] + br[2]) / 2];
        assert.ok(length(sub(mid, centre)) < 1e-9);
        // Facing the room's middle more than the walls
        assert.ok(dot(facing(CRT.yaw), sub([0, 0.7, 0], centre)) > 0);
    });

    test('the rail is a cable along the left wall, 1.78 m up, clear of the counter and the wall', () => {
        // The first rail's even spacing (railLayout) still fits 21 garments within its range
        const usable = RACK_RAIL.zTo - RACK_RAIL.zFrom - 2 * RACK_RAIL.endMargin;
        assert.ok(Math.min(RACK_RAIL.pitchMax, usable / 20) >= RACK_RAIL.pitchMin);
        assert.ok(close(RACK_RAIL.y, 1.78));
        assert.ok(RACK_RAIL.x - 0.36 > ROOM.min[0], 'garments clear the wall');
        assert.ok(RACK_RAIL.zTo < COUNTER.returnZ, 'the rail ends before the counter');
    });

    test('accessory slots are on the wall shelves, within the board', () => {
        for (const slots of Object.values(ACCESSORY_SLOTS)) {
            for (const slot of slots) {
                assert.ok(slot.position[0] > ACCESSORY_WALL.xFrom && slot.position[0] < ACCESSORY_WALL.xTo);
                assert.ok(ACCESSORY_WALL.shelves.some((y) => close(y, slot.position[1])));
                assert.ok(slot.position[2] > ACCESSORY_WALL.z && slot.position[2] < ACCESSORY_WALL.z + ACCESSORY_WALL.shelfDepth);
            }
        }
    });

    test('book and magazine lie on the table, and open without overlapping each other', () => {
        for (const prop of [BLACK_BOOK, MAGAZINE]) {
            assert.equal(prop.position[1], TABLE_TOP_Y);
            assert.ok(Math.abs(prop.position[0]) + prop.width / 2 < 0.6);
        }
        const bookOpenRight = BLACK_BOOK.openSpine[0] + BLACK_BOOK.width;
        const magOpenLeft = MAGAZINE.openSpine[0] - MAGAZINE.width;
        assert.ok(bookOpenRight < MAGAZINE.position[0] - MAGAZINE.width / 2, 'open book clears the closed magazine');
        assert.ok(magOpenLeft > BLACK_BOOK.position[0] + BLACK_BOOK.width / 2, 'open magazine clears the closed book');
        assert.ok(BLACK_BOOK.openSpine[0] - BLACK_BOOK.width > -0.6, 'open book stays on the table');
    });

    test('spray cans are real size, on the table or the floor, one tipped over', () => {
        assert.ok(close(SPRAY_CAN.radius * 2, 0.066));
        assert.ok(close(SPRAY_CAN.height, 0.2));
        const tipped = SPRAY_CAN_SPOTS.filter((spot) => spot.tipped);
        assert.ok(tipped.length >= 1);
        for (const spot of SPRAY_CAN_SPOTS) {
            const ground = spot.surface === 'table' ? TABLE_TOP_Y : 0;
            assert.ok(close(spot.position[1], ground + (spot.tipped ? SPRAY_CAN.radius : 0)), JSON.stringify(spot));
            if (spot.surface === 'table') assert.ok(Math.abs(spot.position[0]) < 0.6 - SPRAY_CAN.radius && spot.position[2] > -0.1 && spot.position[2] < 0.5);
        }
        assert.ok(SPRAY_CAN_SPOTS.filter((spot) => spot.surface === 'table').length >= 2);
        assert.ok(SPRAY_CAN_SPOTS.filter((spot) => spot.surface === 'floor').length >= 3);
    });
});

describe('zone shots (M2)', () => {
    const stations: ZoneId[] = ['tv', 'dvd', 'rack', 'accessories', 'table'];

    test('every new station and closer shot stands inside the camera boundary', () => {
        const shots = [
            ...stations.map((station) => zoneShot({ station })),
            zoneShot({ station: 'tv', sub: 'tv-watch' }),
            zoneShot({ station: 'table', sub: 'book' }),
            zoneShot({ station: 'table', sub: 'mag' }),
            zoneShot({ station: 'rack', sub: 'rack-turned', railZ: RACK_RAIL.zFrom }),
            zoneShot({ station: 'rack', sub: 'rack-closeup', railZ: RACK_RAIL.zTo }),
        ];
        for (const shot of shots) assert.ok(inside(shot.pose.position, CAMERA_BOUNDARY), JSON.stringify(shot.pose));
    });

    test('the DVD station keeps the whole TV screen in frame beside the tower (the pulled case\'s menu shows there)', () => {
        const { position, target } = zoneShot({ station: 'dvd' }).pose;
        const forward = sub(target, position);
        const corners = crtScreenCorners();
        for (const thing of [...corners, [DVD_TOWER.base[0], 0.9, DVD_TOWER.base[2]] as Vec3]) {
            const to = sub(thing, position);
            const cos = dot(to, forward) / (length(to) * length(forward));
            assert.ok(cos > Math.cos((30 * Math.PI) / 180), JSON.stringify(thing));
        }
    });

    test('the TV station looks at the TV and the tower together', () => {
        const { position, target } = zoneShot({ station: 'tv' }).pose;
        const forward = sub(target, position);
        for (const thing of [crtScreenCentre(), [DVD_TOWER.base[0], 0.9, DVD_TOWER.base[2]] as Vec3]) {
            const to = sub(thing, position);
            const cos = dot(to, forward) / (length(to) * length(forward));
            // Within the 40° frame's half-width on a 16:9 screen (about 35°)
            assert.ok(cos > Math.cos((33 * Math.PI) / 180), JSON.stringify(thing));
        }
    });

    test('watching, the camera faces the screen head on and the picture fills about 55% of a 16:9 frame', () => {
        const { position, target } = zoneShot({ station: 'tv', sub: 'tv-watch' }).pose;
        const centre = crtScreenCentre();
        assert.ok(length(sub(target, centre)) < 1e-9);
        const view = sub(position, centre);
        assert.ok(close(dot(view, facing(CRT.yaw)) / length(view), 1, 1e-9));
        const visibleWidth = 2 * length(view) * Math.tan((20 * Math.PI) / 180) * (16 / 9);
        const share = CRT.screen.width / visibleWidth;
        assert.ok(share > 0.5 && share < 0.6, String(share));
    });

    test('the rack camera stays square on to the bay (the row slides past it) and keeps clear of the rail\'s ends', () => {
        const a = zoneShot({ station: 'rack', railZ: -2.8 }).pose;
        const b = zoneShot({ station: 'rack', railZ: -1.0 }).pose;
        assert.deepEqual(a, b);
        assert.equal(a.position[2], RACK_RAIL.bayZ);
        assert.ok(railCameraZ(-10) > RACK_RAIL.zFrom && railCameraZ(10) < RACK_RAIL.zTo);
        // Close up, the subject sits right of centre for the card on the left
        assert.ok(zoneShot({ station: 'rack', sub: 'rack-closeup', railZ: -1 }).focalX < 0);
    });

    test('the reading shots look down on the open spreads', () => {
        for (const [sub2, spine] of [
            ['book', BLACK_BOOK.openSpine],
            ['mag', MAGAZINE.openSpine],
        ] as const) {
            const { position, target } = zoneShot({ station: 'table', sub: sub2 }).pose;
            assert.ok(Math.abs(target[0] - spine[0]) < 1e-9);
            assert.ok(position[1] - target[1] > 0.4, 'from above');
            assert.ok(length(sub(position, target)) < 0.8, 'close enough to read');
        }
    });

    test('phone frames: the TV corner turned with the TV, the tower on its own', () => {
        const tv = phoneFrame('tv');
        assert.equal(tv.corners.length, 8);
        const dvd = phoneFrame('dvd');
        assert.ok(close(dvd.centre[0], DVD_TOWER.base[0]) && close(dvd.centre[2], DVD_TOWER.base[2]));
        assert.ok(span(dvd.corners, 1) > DVD_TOWER.height);
    });
});

describe('zones and labels', () => {
    test('every zone is live and nothing is a placeholder: the counter is the new releases, the crew is in the magazine', () => {
        for (const zone of ['shelf', 'tv', 'dvd', 'rack', 'accessories', 'table', 'crate', 'stereo'] as const) assert.ok(LIVE_ZONES.includes(zone), zone);
        assert.ok(!('ZONE_PLACEHOLDERS' in stations), 'no placeholder list is left');
        assert.ok(!('counter' in DESKTOP_STATIONS) && !('counter' in ZONE_BOXES) && !('counter' in STATION_LABELS));
        assert.equal(STATION_LABELS.shelf, 'New releases');
    });

    test('every tab has a label, the ring visits each zone once, and the new releases come first', () => {
        assert.equal(new Set(RING_ORDER).size, RING_ORDER.length);
        for (const zone of RING_ORDER) assert.ok(STATION_LABELS[zone]);
        assert.equal(RING_ORDER[0], 'shelf');
        assert.ok(!(RING_ORDER as string[]).includes('counter'));
    });
});

describe('the new-release display on the counter', () => {
    const D = NEW_RELEASE_DISPLAY;
    const footprint = (): Vec3[] =>
        [
            [-1, -1],
            [-1, 1],
            [1, -1],
            [1, 1],
        ].map(([sx, sz]) => displayToWorld([(sx * D.width) / 2, 0, (sz * D.depth) / 2]));
    /** On the butcher-block top: the front run or the return, overhang included */
    const onCounterTop = ([x, , z]: Vec3) => {
        const frontRun = x >= COUNTER.xWall && x <= COUNTER.xEnd + COUNTER.overhang && z >= COUNTER.back - COUNTER.overhang && z <= COUNTER.front + COUNTER.overhang;
        const ret = x >= COUNTER.returnX - COUNTER.overhang && x <= COUNTER.xEnd + COUNTER.overhang && z >= COUNTER.returnZ && z <= COUNTER.back;
        return frontRun || ret;
    };

    test('is a mini point-of-sale stand, about 42 × 62 × 22 cm', () => {
        assert.ok(close(D.width, 0.42) && close(D.height, 0.62) && close(D.depth, 0.22));
        assert.equal(D.shelves.length, 4);
    });

    test('stands on the counter top, wholly on it, beside the till and clear of it', () => {
        assert.equal(D.base[1], COUNTER_TOP_Y);
        assert.equal(ANCHORS.register[1], COUNTER_TOP_Y);
        for (const corner of footprint()) assert.ok(onCounterTop(corner), JSON.stringify(corner));
        const [rx, , rz] = ANCHORS.register;
        const till: Box = {
            min: [rx - REGISTER_SIZE.width / 2, COUNTER_TOP_Y, rz - REGISTER_SIZE.depth / 2],
            max: [rx + REGISTER_SIZE.width / 2, COUNTER_TOP_Y + 0.3, rz + REGISTER_SIZE.depth / 2],
        };
        assert.ok(!overlaps(till, ZONE_BOXES.shelf), 'clear of the till');
        const gap = Math.hypot(D.base[0] - rx, D.base[2] - rz);
        assert.ok(gap < 0.7, `right next to it (${gap.toFixed(2)} m)`);
    });

    test('its side panels are S-curved: deep at the foot, shallow at the top shelf, forward again under the header', () => {
        const [top, tapes, stock, base] = D.shelves;
        assert.ok(close(displayFrontZ(0), D.depth / 2));
        assert.ok(displayFrontZ(base) > displayFrontZ(stock) && displayFrontZ(stock) > displayFrontZ(tapes) && displayFrontZ(tapes) > displayFrontZ(top));
        assert.ok(displayFrontZ(D.height) > displayFrontZ(top) + 0.03, 'comes forward under the header');
        for (const y of D.shelves) assert.ok(displayFrontZ(y) + D.depth / 2 > 0.08, `shelf at ${y} holds a leaning case`);
    });

    test('a jewel case stands on the top shelf under the header, and a tape on each shelf under that', () => {
        const lean = 0.2;
        const standing = (height: number, depth: number) => height * Math.cos(lean) + depth * Math.sin(lean);
        assert.ok(D.headerBottom - D.shelves[0] > standing(0.125, 0.0104));
        for (const [above, below] of [
            [D.shelves[0], D.shelves[1]],
            [D.shelves[1], D.shelves[2]],
        ]) assert.ok(above - D.board - below > standing(0.1095, 0.017));
    });

    test('turned toward the room: it faces the overview camera and its own station', () => {
        const front = facing(D.yaw);
        const centre = displayToWorld([0, D.height / 2, 0]);
        for (const camera of [DESKTOP_STATIONS.overview.position, DESKTOP_STATIONS.shelf.position]) {
            const to = sub(camera, centre);
            const cos = dot(front, [to[0], 0, to[2]]) / Math.hypot(to[0], to[2]);
            assert.ok(cos > Math.cos((30 * Math.PI) / 180), JSON.stringify(camera));
        }
    });

    test('its station (the counter shot) frames the whole stand from 26° round toward the room, inside the room', () => {
        const { position, target } = zoneShot({ station: 'shelf' }).pose;
        assert.equal(zoneShot({ station: 'shelf' }).pose, SHELF_COUNTER_POSE);
        // Swung round from square on, toward the room (+x), so the cashier behind the counter shows beside the stand
        const centre = displayToWorld([0, D.height / 2, 0]);
        const off = Math.atan2(position[0] - D.base[0], position[2] - D.base[2]) - D.yaw;
        assert.ok(close(off, SHELF_COUNTER_SHOT.turn, 1e-9));
        assert.ok(close(SHELF_COUNTER_SHOT.turn, (26 * Math.PI) / 180));
        assert.ok(close(Math.hypot(position[0] - D.base[0], position[2] - D.base[2]), 1.45, 1e-9));
        assert.ok(close(position[1], COUNTER_TOP_Y + 0.58, 1e-9));
        assert.ok(position[0] > centre[0], 'on the room side of the stand');
        assert.ok(inside(position, CAMERA_BOUNDARY));
        const forward = sub(target, position);
        const distance = length(forward);
        assert.ok(distance > 1 && distance < 1.6, String(distance));
        for (const corner of [...footprint(), ...footprint().map((c): Vec3 => [c[0], c[1] + D.height, c[2]])]) {
            const to = sub(corner, position);
            const cos = dot(to, forward) / (length(to) * distance);
            // Inside the 40° desktop frame's vertical half-angle
            assert.ok(cos > Math.cos((20 * Math.PI) / 180), JSON.stringify(corner));
        }
    });

    test("a phone's close-up (shelf-near) is exactly the station's shot before the cashier: square on, the stand alone, its own band", () => {
        const near = zoneShot({ station: 'shelf', sub: 'shelf-near' });
        assert.equal(near.pose, SHELF_NEAR_POSE);
        assert.deepEqual(near.pose.position, displayToWorld([0, 0.56, 1.3]));
        assert.deepEqual(near.pose.target, displayToWorld([0, 0.33, 0.02]));
        assert.deepEqual(near.frame, phoneFrame('shelf'));
        assert.deepEqual(near.padding, { paddingTop: 0.13, paddingBottom: 0.14, paddingLeft: 0.06, paddingRight: 0.06 });
        assert.equal(near.focalX, 0);
        // Square on: the camera is on the stand's own front axis
        const front = facing(D.yaw);
        const to = sub(near.pose.position, displayToWorld([0, 0.56, 0]));
        assert.ok(close(dot(front, to) / length(to), 1, 1e-9));
    });

    test('the counter shot frames the stand and the cashier at his stand post, with room for his bubble and the dock', () => {
        const wide = zoneShot({ station: 'shelf' });
        assert.equal(wide.frame, SHELF_COUNTER_FRAME);
        assert.equal(SHELF_COUNTER_FRAME.corners.length, 16);
        // The stand's eight corners…
        for (const corner of phoneFrame('shelf').corners) assert.ok(SHELF_COUNTER_FRAME.corners.some((c) => close(c[0], corner[0]) && close(c[1], corner[1]) && close(c[2], corner[2])));
        // …and a box round him from the counter top to over his head, standing on his step
        const [x, z] = CASHIER.standPost;
        const post = SHELF_COUNTER_FRAME.corners.slice(8);
        assert.ok(close(Math.min(...post.map((c) => c[0])), x - 0.2) && close(Math.max(...post.map((c) => c[0])), x + 0.2));
        assert.ok(close(Math.min(...post.map((c) => c[2])), z - 0.2) && close(Math.max(...post.map((c) => c[2])), z + 0.2));
        assert.ok(close(Math.min(...post.map((c) => c[1])), COUNTER_TOP_Y + 0.03));
        assert.ok(close(Math.max(...post.map((c) => c[1])), CASHIER.step + CASHIER.height));
        const padding = wide.padding;
        assert.ok(padding && padding.paddingTop >= 0.2 && padding.paddingBottom >= 0.12, 'under the bar and the bubble, over the dock');
        assert.ok(padding && padding.paddingTop + padding.paddingBottom <= 0.42);
    });

    test('a portrait phone frames the stand alone; its zone box holds it and overlaps no other zone', () => {
        const frame = phoneFrame('shelf');
        assert.ok(close(frame.centre[1], COUNTER_TOP_Y + D.height / 2));
        assert.ok(span(frame.corners, 1) >= D.height);
        assert.ok(span(frame.corners, 1) < D.height + 0.05);
        const box = ZONE_BOXES.shelf;
        for (const corner of footprint()) assert.ok(inside(corner, box), JSON.stringify(corner));
        assert.ok(box.max[1] >= COUNTER_TOP_Y + D.height);
    });
});

describe('where a visit starts', () => {
    test('phones open at New releases (where the cashier is), tablets and desktops at the overview', () => {
        // [isPhone, width, height]
        assert.equal(startStation(true, 393, 852), 'shelf', 'a phone upright');
        assert.equal(startStation(true, 440, 956), 'shelf');
        assert.equal(startStation(true, 360, 800), 'shelf');
        assert.equal(startStation(true, 852, 393), 'shelf', 'a phone held sideways (the HUD rail layout)');
        assert.equal(startStation(true, 820, 1180), 'overview', 'a tablet has the tabbed HUD and sees the counter from the overview');
        assert.equal(startStation(true, 1180, 820), 'overview');
        assert.equal(startStation(false, 1440, 900), 'overview', 'a desktop');
        assert.equal(startStation(false, 600, 900), 'overview', 'a narrow desktop window is still a desktop');
        assert.equal(startStation(true, 640, 900), 'overview', 'the boundary is the HUD layout\'s: under 640 wide');
        assert.equal(startStation(true, 639, 900), 'shelf');
        assert.equal(startStation(true, 900, 499), 'shelf');
        assert.equal(startStation(true, 900, 500), 'overview');
    });

    test("New releases has a close-up only on a portrait phone, one tap in from the counter shot", () => {
        assert.equal(shelfSubShot(true, true, true), 'shelf-near');
        assert.equal(shelfSubShot(false, true, true), null, 'arriving is the counter shot');
        assert.equal(shelfSubShot(true, true, false), null, 'held sideways there is one shot');
        assert.equal(shelfSubShot(true, false, false), null, 'a desktop has one shot');
        assert.equal(shelfSubShot(true, false, true), null, 'a tall desktop window too');
        // The counter shot on a portrait phone is where a tap on the stand steps in
        assert.ok(shelfIsWide('shelf', false, true, true));
        assert.ok(!shelfIsWide('shelf', true, true, true), 'already in');
        assert.ok(!shelfIsWide('shelf', false, true, false));
        assert.ok(!shelfIsWide('shelf', false, false, false));
        assert.ok(!shelfIsWide('overview', false, true, true));
        assert.ok(!shelfIsWide('crate', false, true, true));
    });
});
