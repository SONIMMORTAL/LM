import assert from "node:assert/strict";
import { test } from "node:test";
import { getPrintfulProduct, resolvePrintfulCartItems } from "../src/lib/printful.ts";
import { RACK_FIXTURE } from "../src/lib/room/fixtures/rack-fixture.ts";
import { buildRackResponse, priceRackFixture } from "../src/lib/room/rack.ts";
import { isClothingOrFootwear } from "../src/lib/shop-pricing.ts";
import { extractRackOptions } from "../src/lib/shop-rack-catalog.ts";

const catalog = [...RACK_FIXTURE.garments, ...RACK_FIXTURE.accessories];

test("tax classification includes every garment and both shoes, excluding other accessories", () => {
    for (const item of catalog) {
        assert.equal(isClothingOrFootwear(item.id), item.kind === "garment" || item.accessory === "shoes", item.name);
    }
    assert.equal(isClothingOrFootwear(999), false);
});

test("shop, room and server checkout agree for every size and colour, preserving all other prices", async (t) => {
    const offline = priceRackFixture(RACK_FIXTURE);
    process.env.PRINTFUL_ACCESS_TOKEN = "test";
    process.env.PRINTFUL_STORE_ID = "test";
    t.mock.method(globalThis, "fetch", async (url: string) => {
        const item = catalog.find((item) => url.endsWith("/sync/products/" + item.id));
        assert.ok(item);
        return Response.json({
            result: {
                sync_product: { id: item.id, name: item.name },
                sync_variants: item.variants.map((v) => ({
                    id: v.id,
                    name: [item.name, v.color, v.size].join(" / "),
                    retail_price: v.price.toFixed(2),
                    currency: v.currency,
                })),
            },
        });
    });
    for (const item of catalog) {
        const price = /toddler/i.test(item.name) ? 25
            : /\b(?:tee|t-shirt|long sleeve shirt)\b/i.test(item.name) ? 40
            : /\b(?:jacket|hoodie)\b/i.test(item.name) ? 70 : undefined;
        const expected = item.variants.map((v) => price ?? v.price);
        const details = await getPrintfulProduct(item.id);
        assert.ok(details);
        assert.deepEqual(details.sync_variants.map((v) => Number(v.retail_price)), expected, item.name);
        const rack = buildRackResponse([details]);
        const [tag] = [...rack.garments, ...rack.accessories];
        assert.deepEqual(tag.variants.map((v) => v.price), expected, item.name);
        assert.equal(extractRackOptions(details).priceRangeLabel, tag.priceRange);
        const fallback = [...offline.garments, ...offline.accessories].find(({ id }) => id === item.id);
        assert.equal(fallback?.priceRange, tag.priceRange);
        assert.deepEqual(fallback?.variants.map((v) => v.price), expected, item.name);

        const items = item.variants.map((v) => ({ productId: item.id, variantId: v.id, quantity: 2, price: 0.01 }));
        const checkout = await resolvePrintfulCartItems(items);
        assert.deepEqual(checkout.map((i) => i.lineTotal), expected.map((p) => 2 * p), item.name);
    }
});

test("a missing shell jacket catalog listing overrides stale active sizes, then recovers on relisting", async (t) => {
    process.env.PRINTFUL_ACCESS_TOKEN = "test";
    process.env.PRINTFUL_STORE_ID = "test";
    let listed = false;
    t.mock.method(globalThis, "fetch", async (url: string) => {
        if (url.endsWith("/products/790")) return new Response(null, { status: listed ? 200 : 404 });
        assert.ok(url.endsWith("/sync/products/391575964"));
        return Response.json({ result: {
            sync_product: { id: 391575964, name: "Loaf Films Shell Jacket" },
            sync_variants: [{
                id: 4953989678, product: { product_id: 790 }, synced: true, availability_status: "active",
                name: "Black / S", color: "Black", size: "S", currency: "USD", retail_price: "122.50",
            }],
        } });
    });
    for (listed of [false, true]) {
        const product = await getPrintfulProduct(391575964);
        assert.ok(product);
        const variant = buildRackResponse([product]).garments[0].variants[0];
        assert.equal(variant.price, 70);
        assert.equal(variant.available, listed);
    }
});
