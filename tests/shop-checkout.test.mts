import { describe, test } from "node:test";
import assert from "node:assert/strict";

// Token signing reads its key from the environment at call time; tests use their own.
process.env.SHOP_QUOTE_SECRET = "test-shop-quote-secret-that-is-long-enough-123";

const checkout = await import("../src/lib/shop-checkout.ts");
const flow = await import("../src/lib/shop-order-flow.ts");
const templates = await import("../src/lib/shop-email-templates.ts");

const {
    buildQuote,
    cartKey,
    checkPayPalOrderBeforeCapture,
    cleanPaymentReference,
    cleanRateName,
    escapeHtml,
    evaluatePayPalCapture,
    formatFulfillmentItemVariant,
    getShopTokenKey,
    normalizeCustomer,
    normalizeShippingAddress,
    parsePendingPrintfulItems,
    parsePrintfulOrderIdFromItems,
    quoteFromPayload,
    quotePricesStillCurrent,
    roundCents,
    selectShippingRate,
    signShopPaymentToken,
    signShopQuoteToken,
    validateCartItemsInput,
    verifyShopPaymentToken,
    verifyShopQuoteToken,
} = checkout;

type ResolvedMerchItem = import("../src/lib/shop-checkout.ts").ResolvedMerchItem;
type ShopQuote = import("../src/lib/shop-checkout.ts").ShopQuote;
type OrderFlowDeps = import("../src/lib/shop-order-flow.ts").OrderFlowDeps;
type MerchOrderEmail = import("../src/lib/shop-email-templates.ts").MerchOrderEmail;

const hoodie = (overrides: Partial<ResolvedMerchItem> = {}): ResolvedMerchItem => ({
    productId: 401420024,
    syncVariantId: 5046421132,
    catalogVariantId: 22299,
    name: "Unisex Commision hoodie",
    variantName: "Unisex Commision hoodie / Black / S",
    unitPrice: 70,
    quantity: 1,
    lineTotal: 70,
    currency: "USD",
    ...overrides,
});

const brooklyn = { street: "1 Main St", city: "Brooklyn", state: "NY", zip: "11201", country: "US" as const };
const flatRate = { id: "STANDARD", name: "Flat Rate (Estimated delivery: Dec 11⁠–14)", rate: 8.79, currency: "USD" };

function sampleQuote(overrides: Partial<ShopQuote> = {}): ShopQuote {
    return { ...buildQuote({ id: "Qtest123", items: [hoodie()], rate: flatRate, address: brooklyn }), ...overrides };
}

const customer = { name: "Test Buyer", email: "buyer@example.com", phone: "555-010-0100" };

describe("address and customer normalization", () => {
    test("US/CA/AU state names, abbreviations and punctuation become Printful codes", () => {
        for (const state of ["NY", "ny", "N.Y.", "New York", " new york "]) {
            const r = normalizeShippingAddress({ ...brooklyn, state });
            assert.ok(r.ok, state);
            assert.equal(r.value.state, "NY");
        }
        const dc = normalizeShippingAddress({ ...brooklyn, state: "Washington DC", zip: "20001" });
        assert.ok(dc.ok && dc.value.state === "DC");
        const qc = normalizeShippingAddress({ street: "1 Rue", city: "Montréal", state: "Québec", zip: "h2x 1y4", country: "ca" });
        assert.ok(qc.ok);
        assert.deepEqual(qc.value, { street: "1 Rue", city: "Montréal", state: "QC", zip: "H2X 1Y4", country: "CA" });
        const nsw = normalizeShippingAddress({ street: "1 George St", city: "Sydney", state: "new south wales", zip: "2000", country: "AU" });
        assert.ok(nsw.ok && nsw.value.state === "NSW");
    });

    test("unknown states, bad postcodes and unsupported countries are refused before quoting", () => {
        const zz = normalizeShippingAddress({ ...brooklyn, state: "ZZ" });
        assert.ok(!zz.ok && zz.field === "state");
        const blank = normalizeShippingAddress({ ...brooklyn, state: "" });
        assert.ok(!blank.ok && blank.error === "State / province is required");
        for (const zip of ["abc", "1120", "112011", "!!!"]) {
            const r = normalizeShippingAddress({ ...brooklyn, zip });
            assert.ok(!r.ok && r.field === "zip", zip);
        }
        assert.ok(!normalizeShippingAddress({ ...brooklyn, country: "BR" }).ok);
        const gbBad = normalizeShippingAddress({ street: "10 Downing St", city: "London", zip: "!!!", country: "GB" });
        assert.ok(!gbBad.ok && gbBad.field === "zip");
    });

    test("countries without states pass with no state field at all (no crash on undefined)", () => {
        const gb = normalizeShippingAddress({ street: "10 Downing St", city: "London", zip: "sw1a2aa", country: "GB" });
        assert.ok(gb.ok);
        assert.equal(gb.value.zip, "SW1A 2AA");
        assert.equal(gb.value.state, "");
        const de = normalizeShippingAddress({ street: "Unter den Linden 1", city: "Berlin", state: "Berlin", zip: "10117", country: "DE" });
        assert.ok(de.ok && de.value.state === "");
        assert.ok(!normalizeShippingAddress(undefined).ok);
        assert.ok(!normalizeShippingAddress({ street: 5, city: null }).ok);
    });

    test("length limits and contact details", () => {
        assert.ok(!normalizeShippingAddress({ ...brooklyn, street: "x".repeat(201) }).ok);
        assert.equal(normalizeCustomer({ ...customer, name: "" }).ok, false);
        assert.equal(normalizeCustomer({ ...customer, name: "n".repeat(121) }).ok, false);
        assert.equal(normalizeCustomer({ ...customer, email: "bad" }).ok, false);
        assert.equal(normalizeCustomer({ ...customer, email: 'a"<b>@x.com' }).ok, false);
        assert.equal(normalizeCustomer({ ...customer, phone: "12" }).ok, false);
        assert.equal(normalizeCustomer({ ...customer, phone: "<script>5550100</script>" }).ok, false);
        const ok = normalizeCustomer({ ...customer, email: " Buyer@Example.COM " });
        assert.ok(ok.ok && ok.value.email === "buyer@example.com");
    });
});

describe("cart, rates and totals", () => {
    test("cart items need productId, variantId and a sane quantity", () => {
        assert.equal(validateCartItemsInput([]), "Cart is empty");
        assert.equal(validateCartItemsInput([{ variantId: 5046421132, quantity: 1 }]), "Invalid product selected");
        assert.equal(validateCartItemsInput([{ productId: 1, variantId: 0, quantity: 1 }]), "Invalid product variant selected");
        assert.equal(validateCartItemsInput([{ productId: 1, variantId: 2, quantity: 0 }]), "Item quantity must be between 1 and 50");
        assert.equal(validateCartItemsInput("nope"), "Cart is empty");
        assert.equal(validateCartItemsInput([{ productId: 401420024, variantId: 5046421132, quantity: 2 }]), null);
    });

    test("cartKey ignores order and merges duplicate lines; quote items match browser cart", () => {
        const a = cartKey([{ productId: 1, variantId: 2, quantity: 1 }, { productId: 3, variantId: 4, quantity: 2 }]);
        const b = cartKey([{ productId: 3, variantId: 4, quantity: 1 }, { productId: 1, variantId: 2, quantity: 1 }, { productId: 3, variantId: 4, quantity: 1 }]);
        assert.equal(a, b);
        const q = sampleQuote({ items: [{ ...sampleQuote().items[0], quantity: 2 }] });
        assert.equal(cartKey(q.items), cartKey([{ productId: 401420024, variantId: 5046421132, quantity: 2 }]));
        assert.notEqual(cartKey(q.items), cartKey([{ productId: 401420024, variantId: 5046421132, quantity: 1 }]));
    });

    test("shipping rate selection is exact: a vanished rate is never swapped for another", () => {
        const rates = [
            { id: "STANDARD", name: "Flat Rate", rate: 8.79, currency: "USD" },
            { id: "EXPRESS", name: "Express", rate: 21.5, currency: "USD" },
        ];
        assert.equal(selectShippingRate(rates, "EXPRESS")?.id, "EXPRESS");
        assert.equal(selectShippingRate(rates, "UNKNOWN"), null);
        assert.equal(selectShippingRate(rates, undefined), null);
        assert.equal(cleanRateName("Flat Rate (Estimated delivery: Dec 11⁠–14)"), "Flat Rate");
        assert.equal(cleanRateName(""), "Standard Shipping");
    });

    test("quote totals are computed from Printful prices in cents", () => {
        assert.equal(roundCents(53.5 + 8.79), 62.29);
        const one = sampleQuote();
        assert.equal(one.subtotal, 70);
        assert.equal(one.shippingCost, 8.79);
        assert.equal(one.total, 78.79);
        assert.equal(one.shippingMethodName, "Flat Rate");
        const many = buildQuote({
            id: "Q2",
            items: [hoodie({ quantity: 2, lineTotal: 140 }), hoodie({ syncVariantId: 1, unitPrice: 19.99, quantity: 3, lineTotal: 59.97 })],
            rate: { id: "STANDARD", name: "Flat", rate: 4.95, currency: "USD" },
            address: brooklyn,
        });
        assert.equal(many.subtotal, 199.97);
        assert.equal(many.total, 204.92);
    });

    test("a price change in Printful after quoting is detected", () => {
        const q = sampleQuote();
        assert.equal(quotePricesStillCurrent(q, [hoodie()]), true);
        assert.equal(quotePricesStillCurrent(q, [hoodie({ unitPrice: 42.5 })]), false);
        assert.equal(quotePricesStillCurrent(q, [hoodie({ quantity: 2 })]), false);
        assert.equal(quotePricesStillCurrent(q, []), false);
    });
});

describe("signed quote and payment tokens", () => {
    test("quote token round-trips and binds items, totals and the full address", () => {
        const quote = sampleQuote();
        const token = signShopQuoteToken(quote);
        const parsed = verifyShopQuoteToken(token);
        assert.ok(parsed);
        assert.deepEqual(quoteFromPayload(parsed), quote);
        assert.equal(parsed.address.state, "NY");
    });

    test("tampered, expired, wrong-key and wrong-kind tokens are rejected", () => {
        const quote = sampleQuote();
        const token = signShopQuoteToken(quote);
        const [, sig] = token.split(".");
        const forged = Buffer.from(JSON.stringify({ ...verifyShopQuoteToken(token), total: 1, subtotal: 1 })).toString("base64url");
        assert.equal(verifyShopQuoteToken(`${forged}.${sig}`), null);
        assert.equal(verifyShopQuoteToken(signShopQuoteToken(quote, { ttlSeconds: -10 })), null);
        const otherKey = getShopTokenKey({ SHOP_QUOTE_SECRET: "another-secret-that-is-also-long-enough-xyz" });
        assert.equal(verifyShopQuoteToken(signShopQuoteToken(quote, { key: otherKey })), null);
        assert.equal(verifyShopQuoteToken(`${token}.extra`), null);
        assert.equal(verifyShopQuoteToken(42), null);

        // A quote token can't be used where a payment token is required, and vice versa.
        const payment = signShopPaymentToken({ quote, paypalOrderId: "5O190127TN364715T", payeeMerchantId: "MERCHANT1", customer });
        assert.equal(verifyShopPaymentToken(token), null);
        assert.equal(verifyShopQuoteToken(payment), null);
        const parsed = verifyShopPaymentToken(payment);
        assert.ok(parsed);
        assert.equal(parsed.paypalOrderId, "5O190127TN364715T");
        assert.equal(parsed.quote.total, 78.79);
        assert.deepEqual(parsed.customer, customer);
    });

    test("signing key never falls back to a public or hard-coded value", () => {
        assert.throws(() => getShopTokenKey({}), /SHOP_QUOTE_SECRET/);
        assert.throws(() => getShopTokenKey({ NEXT_PUBLIC_SUPABASE_ANON_KEY: "public-anon-key" }), /SHOP_QUOTE_SECRET/);
        assert.throws(() => getShopTokenKey({ SHOP_QUOTE_SECRET: "short" }), /SHOP_QUOTE_SECRET/);
        const derived = getShopTokenKey({ SUPABASE_SERVICE_ROLE_KEY: "service-role-secret" });
        assert.equal(derived.length, 32);
        assert.notDeepEqual(derived, getShopTokenKey({ SUPABASE_SERVICE_ROLE_KEY: "different-service-key" }));
    });
});

describe("PayPal verification before and after capture", () => {
    const exp = {
        paypalOrderId: "5O190127TN364715T",
        quoteId: "Qtest123",
        total: 78.79,
        currency: "USD",
        payeeMerchantId: "STOREMERCHANT",
        expectedPayeeEmail: "shadow@loafmuzik.com",
    };
    const approved = (unit: Record<string, unknown> = {}, status = "APPROVED") => ({
        id: "5O190127TN364715T",
        status,
        purchase_units: [
            {
                custom_id: "Qtest123",
                amount: { currency_code: "USD", value: "78.79" },
                payee: { merchant_id: "STOREMERCHANT", email_address: "Shadow@LoafMuzik.com" },
                ...unit,
            },
        ],
    });

    test("an approved order for our quote, payee and exact total may be captured", () => {
        assert.deepEqual(checkPayPalOrderBeforeCapture(approved(), exp), { ok: true, alreadyCaptured: false });
        assert.deepEqual(checkPayPalOrderBeforeCapture(approved({}, "COMPLETED"), exp), { ok: true, alreadyCaptured: true });
    });

    test("orders for another payee, quote, amount or currency are refused (attacker-made orders)", () => {
        const attackerPayee = approved({ payee: { merchant_id: "ATTACKER", email_address: "thief@example.com" } });
        assert.equal(checkPayPalOrderBeforeCapture(attackerPayee, exp).ok, false);
        assert.equal(checkPayPalOrderBeforeCapture(approved({ custom_id: "Qother" }), exp).ok, false);
        assert.equal(checkPayPalOrderBeforeCapture(approved({ amount: { currency_code: "USD", value: "78.78" } }), exp).ok, false);
        assert.equal(checkPayPalOrderBeforeCapture(approved({ amount: { currency_code: "CAD", value: "78.79" } }), exp).ok, false);
        assert.equal(checkPayPalOrderBeforeCapture({ ...approved(), id: "OTHERORDER123" }, exp).ok, false);
        assert.equal(checkPayPalOrderBeforeCapture(approved({}, "CREATED"), exp).ok, false);
        assert.equal(checkPayPalOrderBeforeCapture(null, exp).ok, false);
        // payee email set in env must match even if merchant id matches
        assert.equal(
            checkPayPalOrderBeforeCapture(approved({ payee: { merchant_id: "STOREMERCHANT", email_address: "other@x.com" } }), exp).ok,
            false
        );
        // nothing to check the payee against -> refuse rather than trust
        assert.equal(
            checkPayPalOrderBeforeCapture(approved(), { ...exp, payeeMerchantId: undefined, expectedPayeeEmail: undefined }).ok,
            false
        );
    });

    const captured = (capture: Record<string, unknown>, status = "COMPLETED") =>
        approved({ payments: { captures: [{ id: "CAPTURE1", amount: { currency_code: "USD", value: "78.79" }, ...capture }] } }, status);

    test("only a capture whose own status is COMPLETED counts as paid", () => {
        assert.deepEqual(evaluatePayPalCapture(captured({ status: "COMPLETED" }), exp), { outcome: "completed", captureId: "CAPTURE1" });
        const pending = evaluatePayPalCapture(captured({ status: "PENDING", status_details: { reason: "PENDING_REVIEW" } }), exp);
        assert.deepEqual(pending, { outcome: "pending", captureId: "CAPTURE1", reason: "PENDING_REVIEW" });
        assert.equal(evaluatePayPalCapture(captured({ status: "DECLINED" }), exp).outcome, "failed");
        assert.equal(evaluatePayPalCapture(approved({}, "COMPLETED"), exp).outcome, "failed");
        const short = evaluatePayPalCapture(captured({ status: "COMPLETED", amount: { currency_code: "USD", value: "1.00" } }), exp);
        assert.equal(short.outcome, "review");
    });
});

describe("order metadata and emails", () => {
    test("Printful IDs round-trip and a buyer's reference can't fake one", () => {
        const variant = formatFulfillmentItemVariant({ method: "PayPal", reference: "8XY1234567890", paypalOrderId: "5O19", printfulOrderId: 189258891 });
        assert.equal(variant, "PayPal: 8XY1234567890 · PayPal order 5O19 · [Printful #189258891]");
        assert.equal(parsePrintfulOrderIdFromItems([{ variant_name: variant }]), 189258891);
        assert.equal(parsePrintfulOrderIdFromItems([{ variant_name: "Black / L" }]), undefined);

        const spoof = formatFulfillmentItemVariant({
            method: "Cash App",
            reference: "$me [Printful #999] [PF 1x1 ship X]",
            printfulItems: [{ syncVariantId: 5046421132, quantity: 2 }],
            shippingMethodId: "STANDARD",
        });
        assert.equal(parsePrintfulOrderIdFromItems([{ variant_name: spoof }]), undefined);
        assert.deepEqual(parsePendingPrintfulItems([{ variant_name: spoof }]), {
            printfulItems: [{ syncVariantId: 5046421132, quantity: 2 }],
            shippingMethodId: "STANDARD",
        });
        assert.equal(cleanPaymentReference("  $Cash<b>Tag</b> [x] "), "$CashbTag/b x");
    });

    test("escapeHtml covers text and attribute contexts", () => {
        assert.equal(escapeHtml(`<a href="x" onclick='y'>&</a>`), "&lt;a href=&quot;x&quot; onclick=&#39;y&#39;&gt;&amp;&lt;/a&gt;");
    });

    const attack = '</code></strong></div><div style="x">PAYMENT CONFIRMED</div>';
    const emailFor = (overrides: Partial<MerchOrderEmail>): MerchOrderEmail => ({
        orderNumber: "STG-1",
        customer: { name: `<img src=x onerror=alert(1)> Eve`, email: "eve@example.com", phone: "555 0100" },
        shipping: { street: '<a href="https://evil.example">Click</a>', city: "Brooklyn", state: "NY", zip: "11201", country: "US" },
        items: [{ name: "Hoodie", variantName: "Black / S", quantity: 1, price: 70 }],
        subtotal: 70,
        shippingCost: 8.79,
        shippingMethod: "Flat Rate",
        total: 78.79,
        paymentMethod: "Cash App",
        paymentReference: attack,
        paymentState: "cashapp_unverified",
        createdAt: "now",
        ...overrides,
    });

    test("owner email for an unpaid Cash App order can't be made to look paid", () => {
        const html = templates.buildOwnerOrderEmailHtml(emailFor({}));
        assert.ok(!html.includes("PAYMENT CONFIRMED</div>"));
        assert.ok(!html.includes("<img src=x"));
        assert.ok(!html.includes('<a href="https://evil.example">'));
        assert.ok(html.includes("CASH APP: NOT VERIFIED"));
        assert.ok(html.includes("&lt;/code&gt;&lt;/strong&gt;"));
        assert.equal(templates.customerEmailSubject(emailFor({})), "Order Received: STG-1 - Shadow The Great");
        const customerHtml = templates.buildCustomerOrderEmailHtml(emailFor({}));
        assert.ok(!customerHtml.includes('<a href="https://evil.example">'));
        assert.ok(!customerHtml.includes("<img src=x"));
    });

    test("paid order emails flag a failed Printful draft loudly", () => {
        const failed = templates.buildOwnerOrderEmailHtml(
            emailFor({ paymentMethod: "PayPal", paymentReference: "CAP1", paymentState: "paid", printfulError: "Invalid state code" })
        );
        assert.ok(failed.includes("PRINTFUL DRAFT FAILED"));
        assert.ok(failed.includes("Invalid state code"));
        const subject = templates.ownerEmailSubject(emailFor({ paymentState: "paid" }));
        assert.ok(subject.startsWith("PAID - PRINTFUL FAILED"));
        assert.equal(templates.customerEmailSubject(emailFor({ paymentState: "paid", printfulOrderId: 1 })), "Order Confirmed: STG-1 - Shadow The Great");
    });
});

describe("recording orders (database, Printful and mailer stubbed)", () => {
    function stubDeps(options: { printful?: { success: boolean; orderId?: number; error?: string }; insertFails?: boolean } = {}) {
        const calls = {
            orders: [] as unknown[],
            items: [] as Array<{ variant_name: string; price: number; product_name: string }>,
            drafts: [] as Array<{ recipient: Record<string, unknown>; shippingMethodId: string; externalId: string }>,
            owner: [] as MerchOrderEmail[],
            customer: [] as MerchOrderEmail[],
            printfulIds: [] as number[],
        };
        const deps: OrderFlowDeps = {
            async insertOrder(row) {
                if (options.insertFails) throw new Error("Database error saving order");
                calls.orders.push(row);
                return { id: "order-uuid" };
            },
            async insertOrderItems(rows) {
                calls.items.push(...rows);
            },
            async removeOrder() {},
            async setPrintfulOrderId(_id, pf) {
                calls.printfulIds.push(pf);
            },
            async createPrintfulDraft(request) {
                calls.drafts.push(request);
                return options.printful ?? { success: true, orderId: 555 };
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

    test("Cash App: saved as pending for exactly the quoted total, no Printful draft, emails say unverified", async () => {
        const { deps, calls } = stubDeps();
        const quote = sampleQuote();
        const result = await flow.recordMerchOrder(
            { quote, customer, payment: { kind: "cashapp_claimed", reference: "$buyer" } },
            deps
        );
        assert.equal(result.paymentState, "cashapp_unverified");
        assert.equal(calls.drafts.length, 0);
        assert.equal((calls.orders[0] as { status: string; total: number }).status, "pending");
        assert.equal((calls.orders[0] as { total: number }).total, 78.79);
        const meta = calls.items.find((i) => i.product_name.startsWith("Shipping"))!;
        assert.equal(meta.price, 8.79);
        assert.match(meta.variant_name, /Cash App: \$buyer/);
        assert.match(meta.variant_name, /\[PF 5046421132x1 ship STANDARD\]/);
        assert.match(meta.variant_name, /\[CASH APP UNVERIFIED\]/);
        assert.equal(calls.owner[0].paymentState, "cashapp_unverified");
        assert.equal(calls.customer[0].paymentState, "cashapp_unverified");
    });

    test("PayPal completed: paid, Printful draft to the normalized address and chosen rate", async () => {
        const { deps, calls } = stubDeps();
        const result = await flow.recordMerchOrder(
            { quote: sampleQuote(), customer, payment: { kind: "paypal_completed", captureId: "CAP1", paypalOrderId: "5O19" } },
            deps
        );
        assert.equal(result.paymentState, "paid");
        assert.equal(result.printfulOrderId, 555);
        assert.equal((calls.orders[0] as { status: string }).status, "paid");
        assert.equal(calls.drafts.length, 1);
        assert.equal(calls.drafts[0].recipient.state_code, "NY");
        assert.equal(calls.drafts[0].shippingMethodId, "STANDARD");
        assert.equal(calls.drafts[0].externalId, "STG-TEST-0001");
        assert.deepEqual(calls.printfulIds, [555]);
        const meta = calls.items.find((i) => i.product_name.startsWith("Shipping"))!;
        assert.equal(meta.variant_name, "PayPal: CAP1 · PayPal order 5O19 · [Printful #555]");
    });

    test("PayPal pending capture: pending, no draft; Printful failure on a paid order is flagged", async () => {
        const pending = stubDeps();
        await flow.recordMerchOrder(
            { quote: sampleQuote(), customer, payment: { kind: "paypal_pending", captureId: "CAP2", paypalOrderId: "5O20", reason: "PENDING_REVIEW" } },
            pending.deps
        );
        assert.equal(pending.calls.drafts.length, 0);
        assert.equal((pending.calls.orders[0] as { status: string }).status, "pending");
        assert.equal(pending.calls.owner[0].paymentState, "paypal_pending");

        const failing = stubDeps({ printful: { success: false, error: "Invalid state code" } });
        const result = await flow.recordMerchOrder(
            { quote: sampleQuote(), customer, payment: { kind: "paypal_completed", captureId: "CAP3", paypalOrderId: "5O21" } },
            failing.deps
        );
        assert.equal(result.printfulError, "Invalid state code");
        assert.equal((failing.calls.orders[0] as { status: string }).status, "paid");
        const meta = failing.calls.items.find((i) => i.product_name.startsWith("Shipping"))!;
        assert.match(meta.variant_name, /\[PRINTFUL DRAFT FAILED - CREATE BY HAND\]/);
        assert.match(meta.variant_name, /\[PF 5046421132x1 ship STANDARD\]/);
        assert.equal(failing.calls.owner[0].printfulError, "Invalid state code");
    });

    test("a database failure is thrown to the caller (which alerts the owner) and nothing else runs", async () => {
        const { deps, calls } = stubDeps({ insertFails: true });
        await assert.rejects(
            flow.recordMerchOrder(
                { quote: sampleQuote(), customer, payment: { kind: "paypal_completed", captureId: "CAP4", paypalOrderId: "5O22" } },
                deps
            ),
            /Database error/
        );
        assert.equal(calls.drafts.length, 0);
        assert.equal(calls.owner.length, 0);
    });

    test("printfulDraftRequest omits state for countries without one", () => {
        const gb = sampleQuote({ address: { street: "10 Downing St", city: "London", state: "", zip: "SW1A 2AA", country: "GB" } });
        const request = flow.printfulDraftRequest(gb, customer, "STG-1");
        assert.equal("state_code" in request.recipient, false);
        assert.equal(request.recipient.country_code, "GB");
    });
});
