import { describe, test } from "node:test";
import assert from "node:assert/strict";

// Token signing reads its key from the environment at call time; tests use their own.
process.env.SHOP_QUOTE_SECRET = "test-shop-quote-secret-that-is-long-enough-123";

const paypal = await import("../src/lib/shop-paypal.ts");
const direct = await import("../src/lib/shop-direct-pay.ts");
const flow = await import("../src/lib/shop-order-flow.ts");
const checkout = await import("../src/lib/shop-checkout.ts");
const templates = await import("../src/lib/shop-email-templates.ts");
const releases = await import("../src/lib/releases.ts");

type OrderFlowDeps = import("../src/lib/shop-order-flow.ts").OrderFlowDeps;
type MerchOrderEmail = import("../src/lib/shop-email-templates.ts").MerchOrderEmail;
type DigitalDirectOrderEmail = import("../src/lib/shop-email-templates.ts").DigitalDirectOrderEmail;
type DigitalOrderDeps = import("../src/lib/shop-direct-pay.ts").DigitalOrderDeps;
type FulfilDeps = import("../src/lib/shop-direct-pay.ts").FulfilDeps;
type DigitalProduct = import("../src/lib/shop-direct-pay.ts").DigitalProduct;

const SECRET = "sk-very-secret-value";
const CLIENT = "client-id-abc";
const SITE = "https://www.loafrecords.shop";

function fakeFetch(respond: (url: string, init?: RequestInit) => { status: number; body?: unknown } | Error) {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchImpl = async (url: string, init?: RequestInit) => {
        calls.push({ url, init });
        const out = respond(url, init);
        if (out instanceof Error) throw out;
        return {
            ok: out.status >= 200 && out.status < 300,
            status: out.status,
            json: async () => out.body ?? {},
        };
    };
    return { fetchImpl, calls };
}

function params(url: string) {
    const parsed = new URL(url);
    return { origin: parsed.origin, path: parsed.pathname, q: Object.fromEntries(parsed.searchParams.entries()) };
}

describe("PayPal health check decides the checkout mode", () => {
    const now = () => 1_000_000;

    test("no keys: direct, without calling PayPal", async () => {
        const { fetchImpl, calls } = fakeFetch(() => ({ status: 200, body: { access_token: "x" } }));
        const health = await paypal.probePayPalCredentials({ env: { PAYPAL_MODE: "live" }, fetchImpl, now });
        assert.equal(health.mode, "direct");
        assert.equal(calls.length, 0);
    });

    test("PAYPAL_CHECKOUT_MODE=direct forces direct pay even with working keys", async () => {
        const { fetchImpl, calls } = fakeFetch(() => ({ status: 200, body: { access_token: "x" } }));
        const health = await paypal.probePayPalCredentials({
            env: { PAYPAL_CHECKOUT_MODE: "direct", NEXT_PUBLIC_PAYPAL_CLIENT_ID: CLIENT, PAYPAL_CLIENT_SECRET: SECRET, PAYPAL_MODE: "live" },
            fetchImpl,
            now,
        });
        assert.equal(health.mode, "direct");
        assert.equal(calls.length, 0);
    });

    test("sandbox keys with PAYPAL_MODE=live (PayPal answers 401): direct, and the reason never holds a credential", async () => {
        const { fetchImpl, calls } = fakeFetch(() => ({ status: 401, body: { error: "invalid_client" } }));
        const health = await paypal.probePayPalCredentials({
            env: { NEXT_PUBLIC_PAYPAL_CLIENT_ID: CLIENT, PAYPAL_CLIENT_SECRET: SECRET, PAYPAL_MODE: "live" },
            fetchImpl,
            now,
        });
        assert.equal(health.mode, "direct");
        assert.equal(calls[0].url, "https://api-m.paypal.com/v1/oauth2/token");
        assert.equal(calls[0].init?.method, "POST");
        assert.match(health.reason, /401/);
        assert.match(health.reason, /live/);
        assert.ok(!health.reason.includes(SECRET) && !health.reason.includes(CLIENT));
        const auth = String((calls[0].init?.headers as Record<string, string>).Authorization);
        assert.equal(auth, `Basic ${btoa(`${CLIENT}:${SECRET}`)}`);
    });

    test("keys that authenticate against their own mode: automatic (sandbox URL when PAYPAL_MODE isn't live)", async () => {
        const { fetchImpl, calls } = fakeFetch(() => ({ status: 200, body: { access_token: "A21AA", token_type: "Bearer" } }));
        const health = await paypal.probePayPalCredentials({
            env: { NEXT_PUBLIC_PAYPAL_CLIENT_ID: CLIENT, PAYPAL_CLIENT_SECRET: SECRET, PAYPAL_MODE: "sandbox" },
            fetchImpl,
            now,
        });
        assert.equal(health.mode, "automatic");
        assert.equal(calls[0].url, "https://api-m.sandbox.paypal.com/v1/oauth2/token");
    });

    test("a 200 without a token, or no answer at all, is direct", async () => {
        const env = { NEXT_PUBLIC_PAYPAL_CLIENT_ID: CLIENT, PAYPAL_CLIENT_SECRET: SECRET, PAYPAL_MODE: "live" };
        const empty = await paypal.probePayPalCredentials({ env, fetchImpl: fakeFetch(() => ({ status: 200, body: {} })).fetchImpl, now });
        assert.equal(empty.mode, "direct");
        const down = await paypal.probePayPalCredentials({
            env,
            fetchImpl: fakeFetch(() => Object.assign(new Error("timed out"), { name: "TimeoutError" })).fetchImpl,
            now,
        });
        assert.equal(down.mode, "direct");
        assert.equal(down.transient, true);
        assert.match(down.reason, /TimeoutError/);
    });

    test("the result is cached for a few minutes and concurrent checks share one PayPal call", async () => {
        let clock = 0;
        let status = 401;
        const { fetchImpl, calls } = fakeFetch(() => ({ status, body: { access_token: "tok" } }));
        const changes: string[] = [];
        const resolver = paypal.createPayPalModeResolver({
            env: () => ({ NEXT_PUBLIC_PAYPAL_CLIENT_ID: CLIENT, PAYPAL_CLIENT_SECRET: SECRET, PAYPAL_MODE: "live" }),
            fetchImpl,
            now: () => clock,
            onChange: (health) => changes.push(health.mode),
        });

        const [a, b] = await Promise.all([resolver.resolve(), resolver.resolve()]);
        assert.equal(a.mode, "direct");
        assert.equal(b.mode, "direct");
        assert.equal(calls.length, 1);

        clock = paypal.PAYPAL_HEALTH_TTL_MS - 1;
        await resolver.resolve();
        assert.equal(calls.length, 1, "still cached");

        // The owner fixes the keys: picked up once the cache runs out.
        status = 200;
        clock = paypal.PAYPAL_HEALTH_TTL_MS + 1;
        const fixed = await resolver.resolve();
        assert.equal(fixed.mode, "automatic");
        assert.equal(calls.length, 2);
        assert.deepEqual(changes, ["direct", "automatic"]);
    });

    test("network errors are retried sooner than a definite answer", async () => {
        let clock = 0;
        const { fetchImpl, calls } = fakeFetch(() => new Error("ECONNRESET"));
        const resolver = paypal.createPayPalModeResolver({
            env: () => ({ NEXT_PUBLIC_PAYPAL_CLIENT_ID: CLIENT, PAYPAL_CLIENT_SECRET: SECRET, PAYPAL_MODE: "live" }),
            fetchImpl,
            now: () => clock,
        });
        await resolver.resolve();
        clock = paypal.PAYPAL_HEALTH_ERROR_TTL_MS + 1;
        await resolver.resolve();
        assert.equal(calls.length, 2);
    });
});

describe("direct pay link (PayPal Payments Standard)", () => {
    test("pays Shadow's PayPal exactly the order's amount, with our order number as the invoice", () => {
        const url = paypal.buildPayPalDirectUrl({
            business: "Shadow@LoafMuzik.com",
            itemName: "Loudest Loaf (Digital Album) - order DL-ABC-1234",
            amount: 9.99,
            invoice: "DL-ABC-1234",
            ...paypal.directPayReturnUrls(`${SITE}/`, "DL-ABC-1234"),
        });
        const { origin, path, q } = params(url);
        assert.equal(origin, "https://www.paypal.com");
        assert.equal(path, "/cgi-bin/webscr");
        assert.equal(q.cmd, "_xclick");
        assert.equal(q.business, "shadow@loafmuzik.com");
        assert.equal(q.amount, "9.99");
        assert.equal(q.currency_code, "USD");
        assert.equal(q.invoice, "DL-ABC-1234");
        assert.equal(q.no_shipping, "1");
        assert.equal(q.item_name, "Loudest Loaf (Digital Album) - order DL-ABC-1234");
        assert.equal(q.return, `${SITE}/order/paypal?order=DL-ABC-1234&status=returned`);
        assert.equal(q.cancel_return, `${SITE}/order/paypal?order=DL-ABC-1234&status=cancelled`);
    });

    test("amounts are whole cents with two decimals; anything else is refused", () => {
        assert.equal(paypal.formatDirectAmount(10), "10.00");
        assert.equal(paypal.formatDirectAmount(12.5), "12.50");
        assert.equal(paypal.formatDirectAmount(78.79), "78.79");
        for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, 0.001, 100_000.01]) {
            assert.throws(() => paypal.formatDirectAmount(bad), String(bad));
        }
        const base = { business: "shadow@loafmuzik.com", itemName: "x", amount: 10, invoice: "DL-1-AAAA", returnUrl: SITE, cancelUrl: SITE };
        assert.throws(() => paypal.buildPayPalDirectUrl({ ...base, business: "not an email" }));
        assert.throws(() => paypal.buildPayPalDirectUrl({ ...base, invoice: "<script>" }));
        assert.throws(() => paypal.buildPayPalDirectUrl({ ...base, returnUrl: "javascript:alert(1)" }));
    });

    test("the payee is shadow@loafmuzik.com unless NEXT_PUBLIC_PAYPAL_DIRECT_EMAIL sets a valid one", () => {
        assert.equal(paypal.directPayPalEmail({}), "shadow@loafmuzik.com");
        assert.equal(paypal.directPayPalEmail({ NEXT_PUBLIC_PAYPAL_DIRECT_EMAIL: " Pay@Example.com " }), "pay@example.com");
        assert.equal(paypal.directPayPalEmail({ NEXT_PUBLIC_PAYPAL_DIRECT_EMAIL: "oops" }), "shadow@loafmuzik.com");
    });
});

// ---------------------------------------------------------------------------
// Merch: the Cash App flow, with PayPal direct as the payment
// ---------------------------------------------------------------------------

const hoodie = {
    productId: 401420024,
    syncVariantId: 5046421132,
    catalogVariantId: 22299,
    name: "Unisex Commision hoodie",
    variantName: "Unisex Commision hoodie / Black / S",
    unitPrice: 70,
    quantity: 1,
    lineTotal: 70,
    currency: "USD",
};
const brooklyn = { street: "1 Main St", city: "Brooklyn", state: "NY", zip: "11201", country: "US" as const };
const flatRate = { id: "STANDARD", name: "Flat Rate", rate: 8.79, currency: "USD" };
const customer = { name: "Test Buyer", email: "buyer@example.com", phone: "555-010-0100" };

function merchStubs(options: { insertFails?: boolean; itemsFail?: boolean } = {}) {
    const calls = {
        orders: [] as Array<{ status: string; total: number; order_number: string }>,
        items: [] as Array<{ variant_name: string; product_name: string; price: number }>,
        removed: [] as string[],
        drafts: 0,
        owner: [] as MerchOrderEmail[],
        customer: [] as MerchOrderEmail[],
    };
    const deps: OrderFlowDeps = {
        async insertOrder(row) {
            if (options.insertFails) throw new Error("Database error saving order");
            calls.orders.push(row);
            return { id: "order-uuid" };
        },
        async insertOrderItems(rows) {
            if (options.itemsFail) throw new Error("23514: items rejected");
            calls.items.push(...rows);
        },
        async removeOrder(id) {
            calls.removed.push(id);
        },
        async setPrintfulOrderId() {},
        async createPrintfulDraft() {
            calls.drafts += 1;
            return { success: true, orderId: 1 };
        },
        async sendOwnerEmail(email) {
            calls.owner.push(email);
            return true;
        },
        async sendCustomerEmail(email) {
            calls.customer.push(email);
            return true;
        },
        newOrderNumber: () => "STG-TEST-0001",
        now: () => new Date("2026-12-04T15:00:00Z"),
    };
    return { deps, calls };
}

describe("merch order paid by direct PayPal", () => {
    const quote = checkout.buildQuote({ id: "Qtest123", items: [hoodie], rate: flatRate, address: brooklyn, nyJurisdiction: { county: "Kings", city: "" } });
    const payment = { kind: "paypal_direct" as const, payTo: "shadow@loafmuzik.com", siteOrigin: SITE };

    test("saved as pending awaiting PayPal for exactly the signed quote's total; no Printful draft", async () => {
        const { deps, calls } = merchStubs();
        const result = await flow.recordMerchOrder({ quote, customer, payment }, deps);

        assert.equal(result.paymentState, "paypal_direct_awaiting");
        assert.equal(calls.drafts, 0);
        assert.equal(calls.orders[0].status, "pending");
        assert.equal(calls.orders[0].total, 78.79);

        const meta = calls.items.find((i) => i.product_name.startsWith("Shipping"))!;
        assert.match(meta.variant_name, /^PayPal direct: STG-TEST-0001/);
        assert.match(meta.variant_name, /\[PF 5046421132x1 ship STANDARD\]/);
        assert.match(meta.variant_name, /\[PAYPAL DIRECT AWAITING PAYMENT\]/);

        const { q } = params(result.payUrl!);
        assert.equal(q.amount, "78.79");
        assert.equal(q.invoice, "STG-TEST-0001");
        assert.equal(q.business, "shadow@loafmuzik.com");
        assert.equal(q.item_name, "Loaf Wear merch order STG-TEST-0001");

        const summary = paypal.describeOrderPayment("STG-TEST-0001", calls.items);
        assert.deepEqual(summary, { method: "PayPal direct", awaiting: "paypal_direct", invoice: "STG-TEST-0001", digital: undefined });
    });

    test("owner is told it's NOT paid; buyer gets 'complete your PayPal payment' with the pay link", async () => {
        const { deps, calls } = merchStubs();
        const result = await flow.recordMerchOrder({ quote, customer, payment }, deps);
        const owner = calls.owner[0];
        const buyer = calls.customer[0];

        assert.equal(owner.paymentState, "paypal_direct_awaiting");
        assert.equal(templates.ownerEmailSubject(owner), "New order awaiting PayPal payment: STG-TEST-0001 - Test Buyer");
        const ownerHtml = templates.buildOwnerOrderEmailHtml(owner);
        assert.match(ownerHtml, /AWAITING PAYPAL PAYMENT: NOT PAID YET/);
        assert.match(ownerHtml, /shadow@loafmuzik\.com/);
        assert.ok(!ownerHtml.includes("PAYMENT CONFIRMED"));

        assert.equal(templates.customerEmailSubject(buyer), "Order received - complete your PayPal payment: STG-TEST-0001");
        const buyerHtml = templates.buildCustomerOrderEmailHtml(buyer);
        assert.ok(buyerHtml.includes(checkout.escapeHtml(result.payUrl!)), "pay link, HTML-escaped");
        assert.match(buyerHtml, /Pay \$78\.79 on PayPal/);
    });

    test("a bad payee stops the order before anything is saved or emailed", async () => {
        const { deps, calls } = merchStubs();
        await assert.rejects(
            flow.recordMerchOrder({ quote, customer, payment: { ...payment, payTo: "nobody" } }, deps),
            /valid PayPal email/
        );
        assert.equal(calls.orders.length, 0);
        assert.equal(calls.owner.length + calls.customer.length, 0);
    });

    test("items that can't be saved: the order is removed and the buyer is never sent to pay", async () => {
        const { deps, calls } = merchStubs({ itemsFail: true });
        await assert.rejects(flow.recordMerchOrder({ quote, customer, payment }, deps), /items rejected/);
        assert.deepEqual(calls.removed, ["order-uuid"]);
        assert.equal(calls.drafts, 0);
        assert.equal(calls.owner.length + calls.customer.length, 0);

        // Cash App claims go the same way (the buyer sees an error and can place it again)...
        const cash = merchStubs({ itemsFail: true });
        await assert.rejects(
            flow.recordMerchOrder({ quote, customer, payment: { kind: "cashapp_claimed", reference: "$buyer" } }, cash.deps),
            /items rejected/
        );
        assert.deepEqual(cash.calls.removed, ["order-uuid"]);

        // ...but a captured PayPal payment keeps its order and still emails both sides.
        const captured = merchStubs({ itemsFail: true });
        const result = await flow.recordMerchOrder(
            { quote, customer, payment: { kind: "paypal_completed", captureId: "CAP9", paypalOrderId: "5O99" } },
            captured.deps
        );
        assert.equal(result.paymentState, "paid");
        assert.equal(captured.calls.removed.length, 0);
        assert.equal(captured.calls.owner.length, 1);
        assert.equal(captured.calls.customer.length, 1);
    });

    test("once marked paid, the metadata says so (Cash App too)", () => {
        assert.equal(
            paypal.markedPaidVariant("PayPal direct: STG-1 · [PF 1x1 ship STANDARD] · [PAYPAL DIRECT AWAITING PAYMENT]"),
            "PayPal direct: STG-1 · [PF 1x1 ship STANDARD] · [PAYPAL DIRECT MARKED PAID]"
        );
        assert.equal(paypal.markedPaidVariant("Cash App: $x · [CASH APP UNVERIFIED]"), "Cash App: $x · [CASH APP MARKED PAID]");
        const paid = paypal.describeOrderPayment("STG-1", [{ variant_name: "PayPal direct: STG-1 · [PAYPAL DIRECT MARKED PAID]" }]);
        assert.equal(paid.awaiting, null);
        assert.equal(paypal.describeOrderPayment("STG-2", [{ variant_name: "Cash App: $x · [CASH APP UNVERIFIED]" }]).awaiting, "cashapp");
        assert.equal(paypal.describeOrderPayment("STG-3", [{ variant_name: "PayPal: CAP1 · PayPal order 5O19 · [Printful #555]" }]).awaiting, null);
        // A Smart Buttons capture PayPal left pending or under review must be checked before Paid.
        for (const flag of ["PAYPAL PENDING PENDING_REVIEW", "PAYPAL REVIEW UNKNOWN"]) {
            const held = paypal.describeOrderPayment("STG-4", [
                { variant_name: `PayPal: CAP2 · PayPal order 5O20 · [PF 1x1 ship STANDARD] · [${flag}]` },
            ]);
            assert.deepEqual(held, { method: "PayPal", awaiting: "paypal_pending", digital: undefined });
        }
    });
});

// ---------------------------------------------------------------------------
// Digital: albums, God Is Good, the Audio Book
// ---------------------------------------------------------------------------

describe("digital products are priced by the server", () => {
    test("albums at their listed price, found by name or slug", () => {
        const byName = direct.resolveDigitalProduct({ product: "album", albumName: "Loudest Loaf", amount: 0.01 });
        assert.ok(!("error" in byName));
        assert.equal(byName.id, "loudest-loaf");
        assert.equal(byName.amount, 9.99);
        assert.equal(byName.label, "Digital Album");
        const bySlug = direct.resolveDigitalProduct({ product: "album", albumSlug: "the-commission" });
        assert.ok(!("error" in bySlug) && bySlug.name === "The Commission");
        assert.ok("error" in direct.resolveDigitalProduct({ product: "album", albumName: "Not An Album" }));
    });

    test("God Is Good is name-your-price from $10; the Audio Book is $25 whatever is asked", () => {
        const gig = direct.resolveDigitalProduct({ product: "release", releaseId: "god-is-good", amount: 12.5 });
        assert.ok(!("error" in gig) && gig.amount === 12.5 && gig.label === "Digital Album");
        assert.ok("error" in direct.resolveDigitalProduct({ product: "release", releaseId: "god-is-good", amount: 9.99 }));
        const book = direct.resolveDigitalProduct({ product: "release", releaseId: "god-is-good-audiobook", amount: 1 });
        assert.ok(!("error" in book) && book.amount === 25 && book.label === "Audio Book");
        assert.ok("error" in direct.resolveDigitalProduct({ product: "release", releaseId: "free-stuff", amount: 10 }));
        assert.ok("error" in direct.resolveDigitalProduct({ product: "tickets" }));
    });

    test("buyers: albums need only an email, releases a name too", () => {
        assert.deepEqual(direct.normalizeDigitalBuyer({ email: " Fan@Example.com " }, { requireName: false }), {
            name: "fan@example.com",
            email: "fan@example.com",
        });
        assert.deepEqual(direct.normalizeDigitalBuyer({ email: "fan@example.com" }, { requireName: true }), {
            error: "Enter your name",
            field: "name",
        });
        assert.equal((direct.normalizeDigitalBuyer({ name: "Fan", email: "nope" }, { requireName: true }) as { field: string }).field, "email");
    });
});

function digitalStubs(options: { itemsFail?: boolean } = {}) {
    const calls = {
        orders: [] as Array<{ status: string; total: number; order_number: string; shipping_street: string; customer_email: string }>,
        items: [] as Array<{ variant_name: string; product_name: string; price: number }>,
        removed: [] as string[],
        owner: [] as DigitalDirectOrderEmail[],
        customer: [] as DigitalDirectOrderEmail[],
    };
    const deps: DigitalOrderDeps = {
        async insertOrder(row) {
            calls.orders.push(row);
            return { id: "order-uuid" };
        },
        async insertOrderItems(rows) {
            if (options.itemsFail) throw new Error("Database error saving order");
            calls.items.push(...rows);
        },
        async removeOrder(id) {
            calls.removed.push(id);
        },
        async sendOwnerEmail(email) {
            calls.owner.push(email);
            return true;
        },
        async sendCustomerEmail(email) {
            calls.customer.push(email);
            return true;
        },
        newOrderNumber: () => "DL-TEST-0001",
        now: () => new Date("2026-12-04T15:00:00Z"),
    };
    return { deps, calls };
}

function product(input: Parameters<typeof direct.resolveDigitalProduct>[0]): DigitalProduct {
    const resolved = direct.resolveDigitalProduct(input);
    if ("error" in resolved) throw new Error(resolved.error);
    return resolved;
}

describe("digital order paid by direct PayPal", () => {
    test("album: saved as pending at the album's price, nothing delivered, both sides emailed", async () => {
        const { deps, calls } = digitalStubs();
        const result = await direct.recordDigitalDirectOrder(
            {
                product: product({ product: "album", albumName: "Loudest Loaf" }),
                buyer: { name: "fan@example.com", email: "fan@example.com" },
                payTo: "shadow@loafmuzik.com",
                siteOrigin: SITE,
                adminUrl: `${SITE}/admin/orders`,
            },
            deps
        );

        assert.equal(calls.orders[0].status, "pending");
        assert.equal(calls.orders[0].total, 9.99);
        assert.equal(calls.orders[0].shipping_street, "Digital — download link by email");
        assert.equal(calls.items.length, 1);
        assert.equal(
            calls.items[0].variant_name,
            "Digital Album · PayPal direct: DL-TEST-0001 · [DIGITAL album:loudest-loaf] · [PAYPAL DIRECT AWAITING PAYMENT]"
        );
        assert.deepEqual(paypal.describeOrderPayment("DL-TEST-0001", calls.items), {
            method: "PayPal direct",
            awaiting: "paypal_direct",
            invoice: "DL-TEST-0001",
            digital: { kind: "album", id: "loudest-loaf" },
        });

        const { q } = params(result.payUrl);
        assert.equal(q.amount, "9.99");
        assert.equal(q.invoice, "DL-TEST-0001");
        assert.equal(q.item_name, "Loudest Loaf (Digital Album) - order DL-TEST-0001");

        const owner = templates.buildDigitalAwaitingOwnerEmail(calls.owner[0]);
        assert.equal(owner.subject, "New order awaiting PayPal payment: DL-TEST-0001 - Loudest Loaf $9.99");
        assert.match(owner.text, /NOT PAID YET/);
        assert.match(owner.text, /download link automatically/);
        const buyer = templates.buildDigitalAwaitingCustomerEmail(calls.customer[0]);
        assert.equal(buyer.subject, "Order received - complete your PayPal payment: DL-TEST-0001");
        assert.ok(buyer.text.includes(result.payUrl));
        assert.ok(buyer.html.includes(checkout.escapeHtml(result.payUrl)));
        assert.ok(!buyer.html.includes("/download?token") && !owner.html.includes("/download?token"), "no download link before payment");
    });

    test("release: the buyer's name-your-price amount, escaped in every email", async () => {
        const { deps, calls } = digitalStubs();
        const result = await direct.recordDigitalDirectOrder(
            {
                product: product({ product: "release", releaseId: "god-is-good", amount: "20" }),
                buyer: { name: "Jay <b>Smith</b>", email: "jay@example.com" },
                payTo: "shadow@loafmuzik.com",
                siteOrigin: SITE,
            },
            deps
        );
        assert.equal(result.amount, 20);
        assert.equal(params(result.payUrl).q.amount, "20.00");
        assert.match(calls.items[0].variant_name, /\[DIGITAL release:god-is-good\]/);
        const owner = templates.buildDigitalAwaitingOwnerEmail(calls.owner[0]);
        assert.ok(!owner.html.includes("<b>Smith</b>"));
        assert.match(owner.text, /NEW SALE email/);
    });

    test("if the item line can't be saved the order is dropped and the buyer is not sent to PayPal", async () => {
        const { deps, calls } = digitalStubs({ itemsFail: true });
        await assert.rejects(
            direct.recordDigitalDirectOrder(
                {
                    product: product({ product: "album", albumName: "More Life" }),
                    buyer: { name: "Fan", email: "fan@example.com" },
                    payTo: "shadow@loafmuzik.com",
                    siteOrigin: SITE,
                },
                deps
            ),
            /Database error/
        );
        assert.deepEqual(calls.removed, ["order-uuid"]);
        assert.equal(calls.owner.length + calls.customer.length, 0);
    });
});

// ---------------------------------------------------------------------------
// Admin: marking an order Paid runs its fulfilment, once
// ---------------------------------------------------------------------------

function fulfilStubs(options: { swap?: boolean; albumSent?: boolean; notified?: boolean; draft?: { created: boolean; printfulOrderId?: number; error?: string } } = {}) {
    const calls = {
        swaps: [] as Array<{ id: string; from: string; to: string }>,
        albums: [] as Array<{ orderNumber: string; albumSlug: string; email: string; amount: number }>,
        releases: [] as Array<{ id: string; amount: number; reference: string; buyerEmail: string }>,
        drafts: [] as string[],
    };
    const deps: FulfilDeps = {
        async swapItemVariant(id, from, to) {
            calls.swaps.push({ id, from, to });
            return options.swap ?? true;
        },
        async deliverAlbum(input) {
            calls.albums.push(input);
            return { sent: options.albumSent ?? true, downloadLink: `${SITE}/download?token=abc` };
        },
        async announceRelease(input) {
            calls.releases.push({ id: input.release.id, amount: input.amount, reference: input.reference, buyerEmail: input.buyerEmail });
            return { notified: options.notified ?? true };
        },
        async createMerchDraft(orderId) {
            calls.drafts.push(orderId);
            return options.draft ?? { created: false };
        },
    };
    return { deps, calls };
}

const albumOrder = { id: "o1", order_number: "DL-TEST-0001", customer_name: "fan@example.com", customer_email: "fan@example.com", total: "9.99" };
const awaitingAlbum = "Digital Album · PayPal direct: DL-TEST-0001 · [DIGITAL album:loudest-loaf] · [PAYPAL DIRECT AWAITING PAYMENT]";

describe("admin marks a direct-pay order Paid", () => {
    test("album: claims the order, then emails the download link exactly once", async () => {
        const { deps, calls } = fulfilStubs();
        const outcome = await direct.fulfilOrderMarkedPaid(albumOrder, [{ id: "i1", variant_name: awaitingAlbum }], deps);
        assert.deepEqual(calls.swaps, [
            { id: "i1", from: awaitingAlbum, to: awaitingAlbum.replace("AWAITING PAYMENT", "MARKED PAID") },
        ]);
        assert.deepEqual(calls.albums, [
            { orderNumber: "DL-TEST-0001", albumSlug: "loudest-loaf", albumName: "Loudest Loaf", email: "fan@example.com", amount: 9.99 },
        ]);
        assert.equal(outcome?.warning, undefined);
        assert.match(outcome!.message, /Download link emailed to fan@example\.com/);
        assert.equal(calls.drafts.length, 0);

        // Marked Paid again later: nothing is sent twice.
        const again = fulfilStubs();
        const second = await direct.fulfilOrderMarkedPaid(albumOrder, [{ id: "i1", variant_name: calls.swaps[0].to }], again.deps);
        assert.equal(again.calls.albums.length, 0);
        assert.equal(again.calls.swaps.length, 0);
        assert.match(second!.message, /already went out/);
    });

    test("two admins clicking Paid at once: only the one that claims the order delivers", async () => {
        const { deps, calls } = fulfilStubs({ swap: false });
        const outcome = await direct.fulfilOrderMarkedPaid(albumOrder, [{ id: "i1", variant_name: awaitingAlbum }], deps);
        assert.equal(calls.albums.length, 0);
        assert.match(outcome!.message, /already being sent/);
    });

    test("a failed download email puts the order back to awaiting so Paid can be retried", async () => {
        const { deps, calls } = fulfilStubs({ albumSent: false });
        const outcome = await direct.fulfilOrderMarkedPaid(albumOrder, [{ id: "i1", variant_name: awaitingAlbum }], deps);
        assert.equal(calls.swaps.length, 2);
        assert.deepEqual(calls.swaps[1], { id: "i1", from: calls.swaps[0].to, to: awaitingAlbum });
        assert.ok(outcome?.warning);
        assert.match(outcome!.message, /download\?token=abc/);
    });

    test("release: the NEW SALE email goes to Shadow with the order's amount", async () => {
        const { deps, calls } = fulfilStubs();
        const order = { id: "o2", order_number: "DL-TEST-0002", customer_name: "Jay", customer_email: "jay@example.com", total: 20 };
        const variant = "Digital Album · PayPal direct: DL-TEST-0002 · [DIGITAL release:god-is-good] · [PAYPAL DIRECT AWAITING PAYMENT]";
        const outcome = await direct.fulfilOrderMarkedPaid(order, [{ id: "i2", variant_name: variant }], deps);
        assert.equal(calls.releases.length, 1);
        assert.equal(calls.releases[0].id, "god-is-good");
        assert.equal(calls.releases[0].amount, 20);
        assert.equal(calls.releases[0].buyerEmail, "jay@example.com");
        assert.match(calls.releases[0].reference, /DL-TEST-0002/);
        assert.match(outcome!.message, /NEW SALE email sent/);
    });

    test("merch (direct pay or Cash App): the Printful draft is created from the saved order", async () => {
        const created = fulfilStubs({ draft: { created: true, printfulOrderId: 777 } });
        const meta = "PayPal direct: STG-1 · [PF 5046421132x1 ship STANDARD] · [PAYPAL DIRECT AWAITING PAYMENT]";
        const outcome = await direct.fulfilOrderMarkedPaid({ ...albumOrder, id: "o3" }, [{ id: "i3", variant_name: meta }], created.deps);
        assert.deepEqual(created.calls.drafts, ["o3"]);
        assert.equal(outcome?.printfulOrderId, 777);
        assert.equal(created.calls.albums.length + created.calls.releases.length, 0);

        const failed = fulfilStubs({ draft: { created: false, error: "Invalid state code" } });
        const bad = await direct.fulfilOrderMarkedPaid({ ...albumOrder, id: "o4" }, [{ id: "i4", variant_name: meta }], failed.deps);
        assert.equal(bad?.warning, "Invalid state code");
    });

    test("orders that aren't waiting on anything (a Cash App release sale, a captured PayPal sale) do nothing extra", async () => {
        const { deps, calls } = fulfilStubs();
        const outcome = await direct.fulfilOrderMarkedPaid(
            { ...albumOrder, id: "o5" },
            [{ id: "i5", variant_name: "Digital Album · Cash App $jay" }],
            deps
        );
        assert.equal(outcome, null);
        assert.equal(calls.albums.length + calls.releases.length + calls.swaps.length, 0);
    });
});

describe("NEW SALE email wording", () => {
    test("a PayPal payment that needs review says to check PayPal, not Cash App", () => {
        const sale = {
            release: releases.RELEASES["god-is-good"],
            buyerName: "Jay",
            buyerEmail: "jay@example.com",
            amount: 0.01,
            method: "PayPal" as const,
            reference: "CAP1 (AMOUNT OR STATUS DIDN'T MATCH: CHECK PAYPAL)",
            confirmed: false,
        };
        const email = releases.newSaleEmail(sale);
        assert.match(email.text, /Check this payment in PayPal/);
        assert.ok(!email.text.includes("Cash App"));
        assert.match(releases.newSaleEmail({ ...sale, amount: 20, reference: "CAP2", confirmed: true }).text, /The PayPal payment is confirmed\./);
    });
});
