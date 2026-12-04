import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { RACK_FIXTURE } from '../src/lib/room/fixtures/rack-fixture.ts';
import {
    FACING_CAMERA,
    RAIL_FAN,
    accessorySlots,
    buildRackResponse,
    classifyProduct,
    colourImage,
    defaultSelection,
    filterGarments,
    filtersWithItems,
    merchById,
    pickVariant,
    railGarments,
    railIndexAt,
    railLayout,
    railParting,
    railPitch,
    railSlotZ,
    shortProductName,
    sizesForColor,
    sortGarments,
    toRoomMerch,
    variantImage,
    type PrintfulProductLike,
    type RoomMerch,
} from '../src/lib/room/rack.ts';
import { RACK_RAIL } from '../src/lib/room/stations.ts';

const all: RoomMerch[] = [...RACK_FIXTURE.garments, ...RACK_FIXTURE.accessories];

function product(id: number, name: string, variants: PrintfulProductLike['sync_variants']): PrintfulProductLike {
    return { sync_product: { id, name, thumbnail_url: 'https://example.test/t.png', is_ignored: false }, sync_variants: variants };
}

function variant(id: number, color: string | null, size: string | null, price: string, extra: Record<string, unknown> = {}) {
    return { id, name: `x / ${color} / ${size}`, retail_price: price, currency: 'USD', color, size, availability_status: 'active', ...extra };
}

describe('the fixture (the contract the route answers)', () => {
    test('21 garments on the rail and 6 accessories on the wall', () => {
        assert.equal(RACK_FIXTURE.garments.length, 21);
        assert.equal(RACK_FIXTURE.accessories.length, 6);
        const kinds = RACK_FIXTURE.accessories.map((item) => item.accessory).sort();
        assert.deepEqual(kinds, ['backpack', 'phone-case', 'phone-case', 'pillow', 'shoes', 'shoes']);
        assert.ok(RACK_FIXTURE.garments.every((item) => item.kind === 'garment' && item.hanger));
    });

    test('prices are the variants\' own retail prices, never worked out', () => {
        for (const item of all) {
            const prices = item.variants.map((v) => v.price);
            assert.ok(prices.every((price) => Number.isFinite(price) && price > 0), item.name);
            assert.equal(item.minPrice, Math.min(...prices));
            assert.equal(item.maxPrice, Math.max(...prices));
            assert.ok(item.priceRange.includes(`$${item.minPrice.toFixed(2)}`), item.priceRange);
        }
    });

    test('every product links to its page, and ids are unique', () => {
        const ids = new Set<number>();
        const variantIds = new Set<number>();
        for (const item of all) {
            assert.equal(item.productUrl, `/shop/product/${item.id}`);
            assert.ok(!ids.has(item.id));
            ids.add(item.id);
            for (const v of item.variants) {
                assert.ok(!variantIds.has(v.id));
                variantIds.add(v.id);
            }
        }
    });

    test('pictures are only real ones: cutouts, Printful mockups, our Commission renders', () => {
        const allowed = /^(\/shop-rack\/\d+\.webp|\/shop-mockups\/[\w/-]+\.webp|https:\/\/files\.cdn\.printful\.com\/)/;
        for (const item of all) {
            for (const src of [item.image, item.cutout, ...item.colours.flatMap((c) => [c.front, c.back]), ...item.variants.map((v) => v.image)]) {
                if (src) assert.match(src, allowed, `${item.name}: ${src}`);
            }
        }
        const commission = merchById(RACK_FIXTURE, 401419855);
        assert.equal(commission?.colours.find((c) => c.name === 'Black')?.front, '/shop-mockups/commission-box-tee/black-front.webp');
    });

    test('kids pieces are marked, and the 2D rack\'s categories hold', () => {
        const kids = filterGarments(RACK_FIXTURE.garments, 'Kids').map((item) => item.id).sort();
        assert.deepEqual(kids, [391520658, 391522739, 391530590]);
        assert.equal(merchById(RACK_FIXTURE, 391563208)?.category, 'Outerwear');
        assert.equal(merchById(RACK_FIXTURE, 391645085)?.category, 'Dresses');
        assert.ok(filtersWithItems(RACK_FIXTURE.garments).includes('Dresses'));
    });
});

describe('toRoomMerch', () => {
    test('drops ignored and unsynced variants, reads stock, sorts mockups into front and back', () => {
        const item = toRoomMerch(
            product(1, 'Unisex Test hoodie', [
                variant(11, 'Black', 'S', '40.00', { files: [{ type: 'preview', filename: 'hoodie-black-front-1.jpg', preview_url: 'https://files.cdn.printful.com/a.png' }] }),
                variant(12, 'Black', 'M', '40.00', { availability_status: 'temporary_out_of_stock' }),
                variant(13, 'White', 'S', '44.50', { files: [{ type: 'preview', filename: 'hoodie-white-back-1.jpg', preview_url: 'https://files.cdn.printful.com/b.png' }] }),
                variant(14, null, null, '40.00', { is_ignored: true, availability_status: 'discontinued' }),
                variant(15, 'White', 'M', '44.50', { synced: false }),
            ])
        );
        assert.ok(item && item.kind === 'garment');
        assert.equal(item.category, 'Hoodies');
        assert.equal(item.hanger, 'hoodie');
        assert.deepEqual(item.variants.map((v) => v.id), [11, 12, 13]);
        assert.equal(item.variants.find((v) => v.id === 12)?.available, false);
        assert.deepEqual(
            item.colours.map((c) => [c.name, c.front, c.back]),
            [
                ['Black', 'https://files.cdn.printful.com/a.png', null],
                ['White', null, 'https://files.cdn.printful.com/b.png'],
            ]
        );
        assert.equal(item.priceRange, '$40.00 – $44.50');
        assert.equal(item.shortName, 'Test hoodie');
        // The colour's own pictures cover the variants, so theirs aren't repeated
        assert.ok(item.variants.every((v) => v.image === null));
    });

    test('nothing to sell, nothing on the rack', () => {
        assert.equal(toRoomMerch(product(2, 'Tee', [variant(21, 'Black', 'S', '0')])), null);
        assert.equal(toRoomMerch({ ...product(3, 'Tee', [variant(31, 'Black', 'S', '10.00')]), sync_product: { id: 3, name: 'Tee', is_ignored: true } }), null);
    });

    test('a product without colours keeps each size\'s own mockup (pillow sizes, phone models)', () => {
        const item = toRoomMerch(
            product(4, 'More Life Pillow', [
                variant(41, null, '18″×18″', '20.00', { files: [{ type: 'preview', filename: 'pillow-18x18-front.jpg', preview_url: 'https://files.cdn.printful.com/p18.png' }] }),
                variant(42, null, '22″×22″', '24.00', { files: [{ type: 'preview', filename: 'pillow-22x22-front.jpg', preview_url: 'https://files.cdn.printful.com/p22.png' }] }),
            ])
        );
        assert.ok(item && item.kind === 'accessory');
        assert.equal(item.accessory, 'pillow');
        assert.equal(item.colours.length, 0);
        assert.deepEqual(item.variants.map((v) => v.image), ['https://files.cdn.printful.com/p18.png', 'https://files.cdn.printful.com/p22.png']);
        assert.equal(variantImage(item, item.variants[1])?.src, 'https://files.cdn.printful.com/p22.png');
    });

    test('buildRackResponse keeps the curated order first', () => {
        const response = buildRackResponse([
            product(498446279, 'God is Good Unisex Hoodie', [variant(1, 'Black', 'S', '36.50')]),
            product(401420024, 'Unisex Commision hoodie', [variant(2, 'Black', 'S', '42.50')]),
        ], '2026-01-01T00:00:00.000Z');
        assert.deepEqual(response.garments.map((item) => item.id), [401420024, 498446279]);
        assert.equal(response.generatedAt, '2026-01-01T00:00:00.000Z');
    });
});

describe('classifying by name', () => {
    test('garments by category, accessories by kind', () => {
        const cases: Array<[string, unknown]> = [
            ['More Life Pillow', { kind: 'accessory', accessory: 'pillow' }],
            ['More Life Case for iPhone®', { kind: 'accessory', accessory: 'phone-case' }],
            ['More Life Premium case for iPhone®', { kind: 'accessory', accessory: 'phone-case' }],
            ['Men’s Knowledge Born Slip-on Canvas Shoes', { kind: 'accessory', accessory: 'shoes' }],
            ['Lost City Backpack', { kind: 'accessory', accessory: 'backpack' }],
            ['Loaf Films Shell Jacket', { kind: 'garment', category: 'Outerwear' }],
            ['Black Panther Crop Hoodie', { kind: 'garment', category: 'Hoodies' }],
            ['Loaf Bear Men\'s Fleece Shorts', { kind: 'garment', category: 'Shorts' }],
            ['Lost City Skater Dress', { kind: 'garment', category: 'Dresses' }],
            ['Jeeps Men’s Long Sleeve Shirt', { kind: 'garment', category: 'Tees' }],
            ['God is Good Oversized t-shirt', { kind: 'garment', category: 'Tees' }],
        ];
        for (const [name, expected] of cases) assert.deepEqual(classifyProduct(name), expected, name);
        assert.equal(shortProductName('Men’s Commission box tee'), 'Commission box tee');
        assert.equal(shortProductName('More Life Case for iPhone®'), 'More Life Case for iPhone');
    });
});

describe('choosing a variant', () => {
    const tee = merchById(RACK_FIXTURE, 401419855);
    assert.ok(tee);

    test('an exact colour and size wins, even sold out; otherwise the first in stock', () => {
        const exact = pickVariant(tee.variants, 'Navy Blazer', 'XL');
        assert.equal(exact?.color, 'Navy Blazer');
        assert.equal(exact?.size, 'XL');
        const fallback = pickVariant(tee.variants, 'White', 'nope');
        assert.equal(fallback?.color, 'White');
        assert.ok(fallback?.available);
        assert.equal(pickVariant([], 'White', 'S'), null);
        const soldOut = tee.variants.find((v) => !v.available);
        if (soldOut) assert.equal(pickVariant(tee.variants, soldOut.color, soldOut.size)?.id, soldOut.id);
    });

    test('sizes for a colour, in order, with their own prices', () => {
        const sizes = sizesForColor(tee.variants, 'Black');
        assert.deepEqual(sizes.map((s) => s.size), ['S', 'M', 'L', 'XL', '2XL', '3XL', '4XL']);
        assert.ok(sizes.every((s) => tee.variants.some((v) => v.id === s.variantId && v.price === s.price)));
    });

    test('the card starts on the cutout\'s colour and its first size in stock', () => {
        const toddler = merchById(RACK_FIXTURE, 391530590);
        assert.ok(toddler);
        assert.equal(defaultSelection(toddler).color, 'Heather Columbia Blue');
        const sweatshirt = merchById(RACK_FIXTURE, 391563208);
        assert.ok(sweatshirt);
        assert.equal(defaultSelection(sweatshirt).color, 'Dust');
        const selection = defaultSelection(tee);
        assert.equal(selection.color, 'Black');
        assert.ok(tee.variants.some((v) => v.color === 'Black' && v.size === selection.size && v.available));
    });

    test('a colour without its own picture shows none, never another colour\'s', () => {
        const box = merchById(RACK_FIXTURE, 391353874);
        assert.ok(box);
        // Printful's only mockup of the Knowledge Born box tee is the back print
        assert.equal(colourImage(box, 'Navy Blazer', 'front'), null);
        assert.ok(colourImage(box, 'Navy Blazer', 'back'));
        assert.equal(variantImage(box, pickVariant(box.variants, 'Navy Blazer', 'M'))?.side, 'back');
        // The Black one has the hanger cutout
        assert.equal(colourImage(box, 'Black', 'front'), '/shop-rack/391353874.webp');
    });
});

describe('filters and sorts', () => {
    test('the rail for a filter and sort', () => {
        const hoodies = railGarments(RACK_FIXTURE.garments, 'Hoodies', 'collection');
        assert.ok(hoodies.length > 0 && hoodies.every((item) => item.category === 'Hoodies'));
        const up = sortGarments(RACK_FIXTURE.garments, 'price-asc');
        for (let i = 1; i < up.length; i++) assert.ok(up[i - 1].minPrice <= up[i].minPrice);
        const down = sortGarments(RACK_FIXTURE.garments, 'price-desc');
        for (let i = 1; i < down.length; i++) assert.ok(down[i - 1].maxPrice >= down[i].maxPrice);
        const newest = sortGarments(RACK_FIXTURE.garments, 'newest');
        assert.equal(newest[0].id, Math.max(...RACK_FIXTURE.garments.map((item) => item.id)));
        assert.equal(railGarments(RACK_FIXTURE.garments, 'All', 'collection').length, 21);
    });
});

describe('the rail', () => {
    const count = 21;

    test('hangers spread evenly 11–14 cm apart along the rail, left to right as the camera sees it', () => {
        const pitch = railPitch(count);
        assert.ok(pitch >= RACK_RAIL.pitchMin && pitch <= RACK_RAIL.pitchMax);
        for (let i = 1; i < count; i++) assert.ok(Math.abs(railSlotZ(i - 1, count) - railSlotZ(i, count) - pitch) < 1e-9);
        assert.ok(railSlotZ(0, count) <= RACK_RAIL.zTo - RACK_RAIL.endMargin + 1e-9);
        assert.ok(railSlotZ(count - 1, count) >= RACK_RAIL.zFrom + RACK_RAIL.endMargin - 1e-9);
        for (let i = 0; i < count; i++) assert.equal(railIndexAt(railSlotZ(i, count), count), i);
        assert.equal(railIndexAt(100, count), 0);
        assert.equal(railIndexAt(-100, count), count - 1);
    });

    test('browsing: every hanger on the rail, side-on and fanned the same way', () => {
        const poses = railLayout(count);
        for (const pose of poses) {
            assert.equal(pose.x, RACK_RAIL.x);
            assert.equal(pose.y, RACK_RAIL.y);
            assert.ok(Math.abs(pose.yaw - (Math.PI - RAIL_FAN)) < 1e-9);
        }
        // A pick is ignored while browsing
        assert.deepEqual(railLayout(count, { picked: 5, phase: 'browse' }), poses);
    });

    test('turned: it faces the camera and slides out, its neighbours pushed apart but kept in order', () => {
        for (const picked of [0, 1, 10, 19, 20]) {
            const poses = railLayout(count, { picked, phase: 'turned' });
            const turned = poses[picked];
            assert.ok(Math.abs(turned.yaw - FACING_CAMERA) < 1e-9);
            assert.ok(Math.abs(turned.x - (RACK_RAIL.x + RACK_RAIL.slideTurned)) < 1e-9);
            const pitch = railPitch(count);
            const push = railParting(pitch);
            if (picked + 1 < count) assert.ok(turned.z - poses[picked + 1].z >= pitch + push.minus - 1e-9 || poses[picked + 1].z <= RACK_RAIL.zFrom + 0.04 + 1e-9);
            if (picked > 0) assert.ok(poses[picked - 1].z - turned.z >= pitch + push.plus - 1e-9 || poses[picked - 1].z >= RACK_RAIL.zTo - 0.04 - 1e-9);
            for (let i = 1; i < count; i++) {
                if (i === picked || i - 1 === picked) continue;
                assert.ok(poses[i - 1].z > poses[i].z - 1e-9, `order at ${i} (picked ${picked})`);
                const atEnd = poses[i].z <= RACK_RAIL.zFrom + 0.04 + 1e-9 || poses[i - 1].z >= RACK_RAIL.zTo - 0.04 - 1e-9;
                if (!atEnd) assert.ok(poses[i - 1].z - poses[i].z >= 0.05 - 1e-9, `gap at ${i} (picked ${picked})`);
            }
            for (const pose of poses) assert.ok(pose.z >= RACK_RAIL.zFrom && pose.z <= RACK_RAIL.zTo);
        }
    });

    test('close up it comes off the rail further, a little higher', () => {
        const poses = railLayout(count, { picked: 8, phase: 'closeup' });
        assert.ok(Math.abs(poses[8].x - (RACK_RAIL.x + RACK_RAIL.slideCloseup)) < 1e-9);
        assert.ok(poses[8].y > RACK_RAIL.y);
        assert.ok(Math.abs(poses[8].yaw - FACING_CAMERA) < 1e-9);
    });
});

describe('the accessory wall', () => {
    test('each accessory gets a slot of its kind, and the rest go to spare slots', () => {
        const slots = accessorySlots(RACK_FIXTURE.accessories);
        assert.equal(slots.length, 6);
        assert.ok(slots.every((entry) => entry.slot !== null));
        const positions = slots.map((entry) => JSON.stringify(entry.slot?.position));
        assert.equal(new Set(positions).size, positions.length);
        const extra = [...RACK_FIXTURE.accessories, ...RACK_FIXTURE.accessories.filter((item) => item.accessory === 'pillow')];
        const more = accessorySlots(extra);
        assert.ok(more[more.length - 1].slot !== null, 'a second pillow goes to a spare slot');
    });
});
