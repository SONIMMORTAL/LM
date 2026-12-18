import assert from "node:assert/strict";
import { describe, test, type TestContext } from "node:test";
import { nySalesTax } from "../src/lib/ny-sales-tax.ts";
import { quotePrintfulShipping } from "../src/lib/printful.ts";
import { buildQuote, type ResolvedMerchItem } from "../src/lib/shop-checkout.ts";

const address = { street: "209 Joralemon St", city: "Brooklyn", country: "US" as const, state: "NY", zip: "11201" };
const recipient = { name: "Test Buyer", address1: address.street, city: address.city, country_code: "US", state_code: "NY", zip: address.zip };
const tee: ResolvedMerchItem = {
    productId: 401419855, syncVariantId: 5046419915, catalogVariantId: 123,
    name: "Commission", variantName: "Commission S", unitPrice: 40, quantity: 1, lineTotal: 40, currency: "USD",
};
const backpack = { productId: 391613769, unitPrice: 55, quantity: 1 };
const brooklyn = { county: "Kings", city: "" };

describe("New York retail sales tax", () => {
    test("clothing and footwear under $110 qualify per unit before shipping and independent of subtotal", () => {
        const shoes = { productId: 391527160, unitPrice: 109.99, quantity: 2 };
        assert.equal(nySalesTax(address, brooklyn, [tee, shoes], 10), 0);
        assert.equal(nySalesTax(address, brooklyn, [{ ...shoes, unitPrice: 110 }], 10), 20.41);
        assert.equal(nySalesTax(address, brooklyn, [tee, backpack], 5), 5.33);
        assert.equal(nySalesTax(address, { county: "Erie", city: "" }, [tee, backpack], 5), 7.15);
    });

    test("clothing rates use the delivery jurisdiction, including city exceptions", () => {
        const tax = (county: string, city = "") => nySalesTax(address, { county, city }, [tee], 5.35);
        assert.equal(tax("Queens"), 0);
        assert.equal(tax("Albany"), 1.81);
        assert.equal(tax("Nassau"), 2.10);
        assert.equal(tax("Westchester"), 1.98);
        assert.equal(tax("Westchester", "Yonkers"), 2.21);
        assert.equal(tax("Chenango"), 0);
        assert.equal(tax("Chenango", "Norwich"), 0.68);
        assert.equal(tax("St. Lawrence"), 1.81);
    });

    test("out-of-state and international orders carry no NY tax, unknown NY districts cannot be priced", () => {
        assert.equal(nySalesTax({ ...address, state: "NJ" }, null, [backpack], 12), 0);
        assert.equal(nySalesTax({ ...address, country: "GB" }, null, [backpack], 12), 0);
        assert.throws(() => nySalesTax(address, null, [tee], 5), { statusCode: 400 });
        assert.throws(() => nySalesTax(address, { county: "Unknown", city: "" }, [tee], 5), { statusCode: 400 });
    });
});

const standard = { id: "STANDARD", name: "Flat Rate", rate: "4.95", currency: "USD" };
function mockPrintful(t: TestContext, ...replies: Response[]) {
    process.env.PRINTFUL_ACCESS_TOKEN = "test";
    process.env.PRINTFUL_STORE_ID = "test";
    const requests: { url: string; body: Record<string, unknown> }[] = [];
    t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
        requests.push({ url, body: JSON.parse(String(init.body)) });
        if (!replies.length) throw new Error("unexpected request");
        return replies.shift();
    });
    return requests;
}
function estimate(shipping: unknown, currency = "USD") {
    return Response.json({ result: { costs: { shipping, currency, tax: 0.48, vat: 2 } } });
}

describe("Printful shipping", () => {
    test("selects the highest quoted service and confirms the same service, quantity and synced item", async (t) => {
        const express = { ...standard, id: "EXPRESS", name: "Express", rate: "15.50" };
        const calls = mockPrintful(t, Response.json({ result: [standard, express, { ...standard, rate: "9.50" }] }), estimate("13.25"));
        const rate = await quotePrintfulShipping(recipient, [{ ...tee, quantity: 2 }]);
        assert.equal(rate.id, "EXPRESS");
        assert.equal(rate.rate, 15.50);
        assert.equal(calls.length, 2);
        assert.ok(calls[0].url.endsWith("/shipping/rates"));
        assert.deepEqual(calls[0].body.items, [{ variant_id: tee.catalogVariantId, quantity: 2 }]);
        assert.ok(calls[1].url.endsWith("/orders/estimate-costs"));
        assert.deepEqual(calls[1].body, {
            recipient, shipping: "EXPRESS",
            items: [{ sync_variant_id: tee.syncVariantId, quantity: 2, retail_price: "40.00" }],
        });
    });

    test("higher fulfillment shipping is covered without passing along wholesale tax or VAT", async (t) => {
        mockPrintful(t, Response.json({ result: [standard] }), estimate(5.3500000000000005));
        const rate = await quotePrintfulShipping(recipient, [tee]);
        const quote = buildQuote({ id: "Q", items: [tee], rate, address, nyJurisdiction: brooklyn });
        assert.equal(quote.shippingMethodId, "STANDARD");
        assert.equal(quote.shippingCost, 5.35);
        assert.equal(quote.salesTax, 0);
        assert.equal(quote.total, 45.35);
    });

    test("missing, invalid, zero, non-USD or unavailable shipping cannot create a payable quote", async (t) => {
        const failures = [estimate(undefined), estimate("4.95oops"), estimate(0), estimate("5", "CAD"), new Response("", { status: 503 })];
        mockPrintful(t, ...failures.flatMap((failure) => [Response.json({ result: [standard] }), failure]),
            Response.json({ result: [{ ...standard, rate: "" }] }), Response.json({ result: [] }));
        for (let i = 0; i <= failures.length; i++) {
            await assert.rejects(quotePrintfulShipping(recipient, [tee]), { statusCode: 503 });
        }
        await assert.rejects(quotePrintfulShipping(recipient, [tee]), { statusCode: 400 });
    });

    test("fulfillment availability overrides an apparently valid shipping rate", async (t) => {
        mockPrintful(t, Response.json({ result: [standard] }), Response.json({
            error: { message: "Item 0: Unavailable variant id used" },
        }, { status: 400 }));
        await assert.rejects(quotePrintfulShipping(recipient, [tee]), /Commission S is unavailable/);
    });
});
