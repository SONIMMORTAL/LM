import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    BROWSE_SIDE_ANGLE,
    CABLE_INSET,
    carouselLayout,
    garmentForm,
    garmentThickness,
    hangingLength,
    nearestAngle,
    nearestIndex,
    openness,
    squashFor,
    yawToward,
} from '../src/lib/room/garment-rail.ts';
import { GARMENT_SHAPES, SHAPE_FIELD } from '../src/lib/room/garment-shapes.ts';
import { GARMENT_SHOTS } from '../src/lib/room/garment-shots.ts';
import { RACK_FIXTURE } from '../src/lib/room/fixtures/rack-fixture.ts';
import { COUNTER, DESKTOP_STATIONS, RACK_BAY, RACK_RAIL, ROOM, cableY, zoneShot } from '../src/lib/room/stations.ts';

const PUBLIC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../public');
const close = (a: number, b: number, eps = 1e-9) => Math.abs(a - b) <= eps;

describe('the cable', () => {
    test('sags a few centimetres in the middle and sits on its standoffs at the ends', () => {
        assert.ok(close(cableY(RACK_RAIL.zFrom), RACK_RAIL.y));
        assert.ok(close(cableY(RACK_RAIL.zTo), RACK_RAIL.y));
        const middle = (RACK_RAIL.zFrom + RACK_RAIL.zTo) / 2;
        assert.ok(close(cableY(middle), RACK_RAIL.y - RACK_RAIL.sag));
        assert.ok(RACK_RAIL.sag > 0.01 && RACK_RAIL.sag < 0.05);
        assert.ok(cableY(-1) < RACK_RAIL.y && cableY(-1) > RACK_RAIL.y - RACK_RAIL.sag - 1e-9);
    });

    test('runs inside the room, off the wall by its standoffs, clear of the counter, in front of the bay', () => {
        assert.ok(close(RACK_RAIL.x - ROOM.min[0], RACK_RAIL.standoff, 1e-6));
        assert.ok(RACK_RAIL.zFrom > ROOM.min[2] && RACK_RAIL.zTo < COUNTER.returnZ);
        assert.ok(RACK_BAY.zFrom < RACK_RAIL.zFrom && RACK_BAY.zTo > RACK_RAIL.zTo);
        assert.ok(RACK_BAY.top > RACK_BAY.ledY && RACK_BAY.ledY > RACK_RAIL.y + 0.2);
        // A 72 cm garment side-on clears the wall
        assert.ok(RACK_RAIL.x - 0.36 > ROOM.min[0]);
    });
});

describe('the carousel', () => {
    const count = 21;
    const within = (z: number) => z >= RACK_RAIL.zFrom + CABLE_INSET - 1e-9 && z <= RACK_RAIL.zTo - CABLE_INSET + 1e-9;

    test('the garment in focus hangs at the bay, its neighbours a pitch apart, the rest bunched toward the ends', () => {
        for (const focus of [3, 10, 17]) {
            const slots = carouselLayout(count, focus);
            assert.ok(close(slots[focus].z, RACK_RAIL.bayZ, 1e-6), `focus ${focus}`);
            const near = slots[focus].z - slots[focus + 1].z;
            assert.ok(Math.abs(near - RACK_RAIL.pitch) < 0.01, `pitch ${near}`);
            assert.ok(slots[focus].open > 0.99);
            assert.ok(openness(8) < 0.01);
        }
    });

    test('every garment stays on the cable, in order, never closer than the tightest bunch, at any focus', () => {
        for (let focus = 0; focus <= count - 1; focus += 0.25) {
            const slots = carouselLayout(count, focus);
            for (let i = 0; i < count; i++) {
                assert.ok(within(slots[i].z), `focus ${focus} index ${i} at ${slots[i].z}`);
                if (i > 0) assert.ok(slots[i - 1].z - slots[i].z >= RACK_RAIL.minBunchPitch - 1e-6, `gap at ${i} (focus ${focus})`);
                assert.ok(close(slots[i].y, cableY(slots[i].z)));
            }
        }
    });

    test('a turned garment keeps its neighbours parted, and the rest still fit', () => {
        for (const picked of [0, 1, 10, 19, 20]) {
            const slots = carouselLayout(count, picked, { picked, parting: 1 });
            assert.ok(close(slots[picked].z, RACK_RAIL.bayZ, 1e-6));
            if (picked > 0) assert.ok(slots[picked - 1].z - slots[picked].z >= RACK_RAIL.parting - 0.01);
            if (picked < count - 1) assert.ok(slots[picked].z - slots[picked + 1].z >= RACK_RAIL.parting - 0.01);
            for (const slot of slots) assert.ok(within(slot.z));
        }
    });

    test('browsing near an end, the row stops: the first garment hangs left of the middle and the view stays full', () => {
        const slots = carouselLayout(count, 0, { endStop: 1 });
        assert.ok(slots[0].z > RACK_RAIL.bayZ + RACK_RAIL.pitch * 2, 'the first garment is well left of the middle');
        // Garments spaced right across the middle of the view
        for (let i = 1; i <= 5; i++) assert.ok(Math.abs(slots[i - 1].z - slots[i].z - RACK_RAIL.pitch) < 0.035, `spacing at ${i}`);
        const end = carouselLayout(count, count - 1, { endStop: 1 });
        assert.ok(end[count - 1].z < RACK_RAIL.bayZ - RACK_RAIL.pitch * 2);
        // In the middle of the list it changes nothing
        assert.deepEqual(carouselLayout(count, 10, { endStop: 1 }), carouselLayout(count, 10));
    });

    test('a short rail spreads out without bunching', () => {
        const slots = carouselLayout(3, 1);
        assert.ok(close(slots[0].z - slots[1].z, RACK_RAIL.pitch, 0.01));
        assert.ok(close(slots[1].z - slots[2].z, RACK_RAIL.pitch, 0.01));
        assert.deepEqual(carouselLayout(0, 0), []);
    });

    test('helpers: nearest index, facing, squash and the short way round', () => {
        assert.equal(nearestIndex(2.6, 21), 3);
        assert.equal(nearestIndex(-4, 21), 0);
        assert.equal(nearestIndex(40, 21), 20);
        // From a hook on the cable, the bay's camera is toward +x: facing it is a quarter turn
        const camera = DESKTOP_STATIONS.rack.position;
        assert.ok(close(yawToward([RACK_RAIL.x, 1.7, RACK_RAIL.bayZ], camera), Math.PI / 2, 1e-9));
        assert.ok(BROWSE_SIDE_ANGLE > 1.0 && BROWSE_SIDE_ANGLE < 1.4);
        assert.equal(squashFor(0.34, 0.11), 1);
        assert.ok(squashFor(0.04, 0.11) < 0.35);
        assert.ok(close(nearestAngle(Math.PI * 2 + 0.1, 0), 0.1, 1e-9));
    });
});

describe('rack shots', () => {
    test('the camera looks square at the bay whatever is in focus, and closes in for the card', () => {
        const browse = zoneShot({ station: 'rack', railZ: -2.8 });
        const other = zoneShot({ station: 'rack', railZ: -0.4 });
        assert.deepEqual(browse.pose, other.pose);
        assert.equal(browse.pose.position[2], RACK_RAIL.bayZ);
        assert.equal(browse.pose.target[0], RACK_RAIL.x);
        const closeup = zoneShot({ station: 'rack', sub: 'rack-closeup' });
        assert.ok(closeup.pose.position[0] < browse.pose.position[0], 'closer');
        assert.ok(closeup.focalX < 0, 'the garment sits right of the card');
        // A turned garment is framed like browsing (it turns in place)
        assert.deepEqual(zoneShot({ station: 'rack', sub: 'rack-turned' }).pose, browse.pose);
    });
});

describe('shape fields', () => {
    test('every garment has a shape picture of the field size, and sane measurements', () => {
        for (const item of RACK_FIXTURE.garments) {
            const shape = GARMENT_SHAPES[item.id];
            assert.ok(shape, `${item.id} has a shape`);
            assert.ok(GARMENT_SHOTS[item.id], `${item.id} has renders`);
            const file = path.join(PUBLIC, shape.shape);
            const buf = fs.readFileSync(file);
            assert.equal(buf.toString('ascii', 1, 4), 'PNG');
            assert.equal(buf.readUInt32BE(16), SHAPE_FIELD.width);
            assert.equal(buf.readUInt32BE(20), SHAPE_FIELD.height);
            assert.ok(shape.top <= shape.shoulder && shape.shoulder < shape.bottom, `${item.id} shoulders`);
            assert.ok(shape.left < 0.5 && shape.right > 0.5);
            assert.ok(shape.maxDist > 0.05 && shape.maxDist < 0.5);
            assert.ok(shape.neckHalf > 0 && shape.neckHalf < 0.3);
            if (item.hanger === 'hoodie' && item.category === 'Hoodies') assert.ok(shape.top < 0.12, `${item.id} hood near the hook`);
        }
    });
});

describe('garment forms', () => {
    test('every garment hangs at about its real length, no wider than 82 cm, its shoulders on the hanger', () => {
        for (const item of RACK_FIXTURE.garments) {
            const form = garmentForm(item, GARMENT_SHAPES[item.id]);
            const length = form.shoulderY - form.bottom;
            // Its real length, or a little less where the render's spread sleeves hit the width limit
            const most = item.audience === 'kids' ? 0.52 : 0.82;
            assert.ok(length <= hangingLength(item) + 1e-6 && length >= hangingLength(item) * 0.65, `${item.name} ${length}`);
            if (length < hangingLength(item) - 1e-6) assert.ok(Math.abs(form.halfWidth * 2 - most) < 1e-6, `${item.name} is only shortened by the width limit`);
            assert.ok(form.halfWidth * 2 <= most + 1e-6, `${item.name} width`);
            assert.ok(Math.abs(form.shoulderY + RACK_RAIL.hookDrop) < 0.04 && form.top > form.shoulderY - 1e-9, item.name);
            assert.ok(form.thickness > 0.015 && form.thickness < 0.07);
            assert.ok(form.span >= 0.22 && form.span <= 0.4);
            // Side-on with the browse turn, it clears the wall
            assert.ok(RACK_RAIL.x - form.halfWidth * Math.cos(Math.PI / 2 - BROWSE_SIDE_ANGLE) > ROOM.min[0] + 0.02, `${item.name} clears the wall`);
            // The hem stays off the floor
            assert.ok(RACK_RAIL.y - RACK_RAIL.sag + form.bottom > 0.6);
        }
        const hoodie = RACK_FIXTURE.garments.find((item) => item.category === 'Hoodies' && !/crop/i.test(item.name))!;
        const tee = RACK_FIXTURE.garments.find((item) => item.category === 'Tees' && item.audience === 'adult' && !/crop/i.test(item.name))!;
        assert.ok(garmentThickness(hoodie) > garmentThickness(tee) * 1.5, 'fleece is deeper than a tee');
    });
});
