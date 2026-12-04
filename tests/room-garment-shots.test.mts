import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
    ACCESSORY_ATLAS_MAX_SIDE,
    ACCESSORY_MAX_SIDE,
    ACCESSORY_SHOTS,
    GARMENT_ATLAS,
    GARMENT_FRAME,
    GARMENT_FRAME_2X,
    GARMENT_SHOTS,
    NO_COLOUR,
    accessoryShot,
    colourPicture,
    garmentShot,
    withGarmentShots,
    type RoomColourShots,
} from "../src/lib/room/garment-shots.ts";
import { RACK_FIXTURE } from "../src/lib/room/fixtures/rack-fixture.ts";

const PUBLIC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../public");

/** Width, height and whether it has an alpha channel, from a WebP file's header */
function webpInfo(file: string): { width: number; height: number; alpha: boolean } {
    const buf = fs.readFileSync(file);
    assert.equal(buf.toString("ascii", 0, 4), "RIFF", `${file} is not a RIFF file`);
    assert.equal(buf.toString("ascii", 8, 12), "WEBP", `${file} is not a WebP`);
    const chunk = buf.toString("ascii", 12, 16);
    if (chunk === "VP8X") {
        return { width: 1 + buf.readUIntLE(24, 3), height: 1 + buf.readUIntLE(27, 3), alpha: (buf[20] & 0x10) !== 0 };
    }
    if (chunk === "VP8L") {
        const bits = buf.readUInt32LE(21);
        return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1, alpha: ((bits >> 28) & 1) === 1 };
    }
    if (chunk === "VP8 ") return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff, alpha: false };
    throw new Error(`${file}: unknown WebP chunk ${chunk}`);
}

const slug = (name: string) => name.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || NO_COLOUR;

test("every garment picture is a transparent WebP of the right size, in its own product's folder", () => {
    let count = 0;
    for (const [id, colours] of Object.entries(GARMENT_SHOTS)) {
        for (const [colour, shot] of Object.entries(colours)) {
            const own = `/room/merch/${id}/${slug(colour)}-`;
            const sizes: Array<[string | null, { width: number; height: number }]> = [
                [shot.front2x, GARMENT_FRAME_2X],
                [shot.back, GARMENT_FRAME],
                [shot.back2x, GARMENT_FRAME_2X],
                [shot.atlas, GARMENT_ATLAS],
            ];
            if (shot.source === "cutout") assert.equal(shot.front, `/shop-rack/${id}.webp`, `${id} ${colour}: a kept cutout is the product's own`);
            else sizes.push([shot.front, GARMENT_FRAME]);
            for (const [url, size] of sizes) {
                if (url === null) continue;
                assert.ok(url.startsWith(own), `${id} ${colour}: ${url} isn't this product and colour's`);
                const info = webpInfo(path.join(PUBLIC, url));
                assert.deepEqual({ width: info.width, height: info.height }, size, url);
                assert.ok(info.alpha, `${url} has no transparency`);
                count++;
            }
            assert.equal(shot.back === null, shot.back2x === null, `${id} ${colour}: back and back2x go together`);
        }
    }
    assert.ok(count > 0);
});

test("garments sit in the frame like the shop-rack cutouts: centred, hanger point at the top", () => {
    for (const [id, colours] of Object.entries(GARMENT_SHOTS)) {
        for (const [colour, shot] of Object.entries(colours)) {
            const [left, top, width, height] = shot.bounds;
            assert.ok(left >= 0 && top >= 0 && left + width <= 1.0001 && top + height <= 1.0001, `${id} ${colour}: inside the frame`);
            assert.ok(Math.abs(left + width / 2 - 0.5) < 0.002, `${id} ${colour}: centred`);
            const topPx = Math.round(top * GARMENT_FRAME.height);
            assert.ok([46, 92, 100].includes(topPx), `${id} ${colour}: top at ${topPx}px`);
            assert.ok(width > 0.4 && height > 0.3, `${id} ${colour}: big enough to read`);
        }
    }
});

test("every accessory picture is a transparent WebP within its sizes", () => {
    for (const [id, colours] of Object.entries(ACCESSORY_SHOTS)) {
        for (const [colour, shot] of Object.entries(colours)) {
            const front = webpInfo(path.join(PUBLIC, shot.front));
            assert.deepEqual({ width: front.width, height: front.height }, { width: shot.width, height: shot.height });
            assert.ok(Math.max(front.width, front.height) <= ACCESSORY_MAX_SIDE);
            assert.ok(front.alpha, `${shot.front} has no transparency`);
            const atlas = webpInfo(path.join(PUBLIC, shot.atlas));
            assert.equal(Math.max(atlas.width, atlas.height), ACCESSORY_ATLAS_MAX_SIDE);
            assert.ok(shot.front.startsWith(`/room/merch/${id}/${slug(colour)}-`));
        }
    }
});

test("every product in the store has pictures for every colour it sells", () => {
    for (const garment of RACK_FIXTURE.garments) {
        for (const colour of garment.colours) assert.ok(garmentShot(garment.id, colour.name), `${garment.id} ${garment.shortName} ${colour.name}`);
        if (garment.colours.length === 0) assert.ok(garmentShot(garment.id, null), `${garment.id}`);
    }
    for (const accessory of RACK_FIXTURE.accessories) {
        if (accessory.colours.length === 0) assert.ok(accessoryShot(accessory.id, null), `${accessory.id} ${accessory.shortName}`);
        for (const colour of accessory.colours) assert.ok(accessoryShot(accessory.id, colour.name), `${accessory.id} ${colour.name}`);
    }
});

test("withGarmentShots swaps pictures only, each colour for its own, and leaves its input alone", () => {
    const before = JSON.parse(JSON.stringify(RACK_FIXTURE));
    const after = withGarmentShots(RACK_FIXTURE);
    assert.deepEqual(RACK_FIXTURE, before, "the input is unchanged");
    assert.equal(after.garments.length, RACK_FIXTURE.garments.length);
    assert.equal(after.accessories.length, RACK_FIXTURE.accessories.length);

    for (const [i, garment] of after.garments.entries()) {
        const original = RACK_FIXTURE.garments[i];
        // Money and stock pass through untouched
        assert.deepEqual(garment.variants, original.variants);
        assert.deepEqual(
            { id: garment.id, name: garment.name, priceRange: garment.priceRange, minPrice: garment.minPrice, maxPrice: garment.maxPrice, sizes: garment.sizes },
            { id: original.id, name: original.name, priceRange: original.priceRange, minPrice: original.minPrice, maxPrice: original.maxPrice, sizes: original.sizes },
        );
        assert.deepEqual(garment.colours.map((c) => [c.name, c.hex]), original.colours.map((c) => [c.name, c.hex]));
        for (const colour of garment.colours as RoomColourShots[]) {
            const shot = garmentShot(garment.id, colour.name)!;
            assert.equal(colour.front, shot.front);
            assert.equal(colour.back, shot.back);
            assert.equal(colour.front2x, shot.front2x);
            assert.ok(colour.front2x!.includes(`/${garment.id}/${slug(colour.name)}-`), `${garment.id} ${colour.name}: its own picture`);
        }
        const rail = garment.colours.filter((c) => c.cutout);
        assert.equal(rail.length, 1, `${garment.id}: one colour on the rail`);
        assert.equal(garment.cutout, rail[0].front);
        assert.equal(garment.image, garment.cutout);
        // The rail keeps the colour the hand-made cutout showed
        const keptColour = original.colours.find((c) => c.cutout);
        if (keptColour) assert.equal(rail[0].name, keptColour.name);
    }
    for (const accessory of after.accessories) {
        assert.ok(accessory.image?.startsWith(`/room/merch/${accessory.id}/`), `${accessory.id}: ${accessory.image}`);
    }
});

test("withGarmentShots leaves a colour the manifest doesn't know with Printful's picture", () => {
    const garment = RACK_FIXTURE.garments[0];
    const strange = { ...garment, colours: [...garment.colours, { name: "Not A Real Colour", hex: "#123456", front: "https://files.cdn.printful.com/x.png", back: null, cutout: false }] };
    const after = withGarmentShots({ ...RACK_FIXTURE, garments: [strange] });
    const added = after.garments[0].colours.find((c) => c.name === "Not A Real Colour");
    assert.equal(added?.front, "https://files.cdn.printful.com/x.png");
});

test("colourPicture picks the close-up size when there is one", () => {
    const garment = withGarmentShots(RACK_FIXTURE).garments[0];
    const colour = garment.colours[0] as RoomColourShots;
    assert.equal(colourPicture(colour, "front", 1), colour.front);
    assert.equal(colourPicture(colour, "front", 2), colour.front2x);
    assert.equal(colourPicture(colour, "back", 2), colour.back2x ?? colour.back);
    assert.equal(colourPicture(undefined, "front"), null);
    assert.equal(colourPicture({ name: "x", hex: "#000", front: "/a.webp", back: null, cutout: false }, "front", 2), "/a.webp");
});

test("the room's merch pictures stay under 15 MB", () => {
    let bytes = 0;
    const walk = (dir: string) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) walk(full);
            else bytes += fs.statSync(full).size;
        }
    };
    walk(path.join(PUBLIC, "room/merch"));
    assert.ok(bytes < 15 * 1024 * 1024, `${(bytes / 1024 / 1024).toFixed(1)} MB`);
});

// ── The render script's pure helpers (importing it loads no secrets and calls no API) ──

const script = await import("../scripts/room/printful-shots.mts");

test("a print file the size of its whole print area fills the area; an artwork goes where it was saved", () => {
    const area = { width: 2100, height: 2100, dpi: 150 };
    // The design maker's laid-out file: its saved layer box is the original artwork's, not this file's
    const laidOut = script.printPosition({ width: 2100, height: 2100 }, area, { width: 7.5417, height: 11.3078, top: 0.7411, left: 3.2295 });
    assert.deepEqual(laidOut.position, { area_width: 2100, area_height: 2100, width: 2100, height: 2100, top: 0, left: 0, limit_to_print_area: true });
    // An uploaded artwork at its saved place, inches at the area's dpi
    const artwork = script.printPosition({ width: 2048, height: 2048 }, area, { width: 9.49, height: 9.49, top: 2.255, left: 2.255 });
    assert.deepEqual(artwork.position, { area_width: 2100, area_height: 2100, width: 1424, height: 1424, top: 338, left: 338, limit_to_print_area: true });
    assert.equal(artwork.fitted, false);
    // Nothing saved: fitted and centred, and said so
    const fitted = script.printPosition({ width: 1000, height: 500 }, { width: 1800, height: 2400, dpi: 150 }, null);
    assert.deepEqual(fitted.position, { area_width: 1800, area_height: 2400, width: 1800, height: 900, top: 750, left: 0, limit_to_print_area: true });
    assert.equal(fitted.fitted, true);
});

test("mockup views are read from Printful's file names", () => {
    assert.equal(script.mockupView("https://x/tmp/a/unisex-heavyweight-t-shirt-black-back-6b1223db41fcf.png"), "back");
    assert.equal(script.mockupView("https://x/tmp/a/mens-slip-on-canvas-shoes-black-left-front-6b1223db41fcf.png"), "left-front");
    assert.equal(script.mockupView("https://x/tmp/a/oversized-hoodie-black-front-2-6b1223db41fcf.png"), "front-2");
    assert.equal(script.mockupView("https://x/tmp/a/iphone-15-case-on-phone-6b1223db41fcf.png?x=1"), "case-on-phone");
    assert.equal(script.mockupView("https://x/tmp/a/pillow-6b1223db41fcf.png"), "unknown");
});

test("v1 file types map to the mockup generator's placements", () => {
    const v2 = ["front", "back", "label_inside"];
    assert.equal(script.placementForFile("default", 0, v2, ["default", "back", "label_inside"]), "front");
    assert.equal(script.placementForFile("back", 1, v2, ["default", "back", "label_inside"]), "back");
    assert.equal(script.placementForFile("front_left_leg", 0, ["leg_front_left"], ["front_left_leg"]), "leg_front_left");
    assert.equal(script.placementForFile("mystery", 0, ["front", "back"], ["mystery"]), null);
});

test("garments are framed centred with their top on the hanger line", () => {
    const tee = script.frameGarment({ width: 1800, height: 1640 }, { top: 92, maxWidth: 670, bottom: 756 });
    assert.equal(tee.top, 92);
    assert.equal(tee.width, 670);
    assert.ok(Math.abs(tee.left + tee.width / 2 - 360) <= 0.5);
    assert.ok(tee.top + tee.height <= 756);
    const hoodie = script.frameGarment({ width: 1400, height: 1900 }, { top: 46, maxWidth: 708, bottom: 756 });
    assert.equal(hoodie.top + hoodie.height, 756, "a tall hoodie fills the frame's height");
    assert.ok(hoodie.width < 708);
    assert.equal(script.colourSlug("Heather Columbia Blue"), "heather-columbia-blue");
    assert.equal(script.colourSlug(null), "default");
});
