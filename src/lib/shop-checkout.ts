import { createHash, createHmac, randomBytes, timingSafeEqual } from "crypto";
import { nySalesTax, type NYJurisdiction } from "./ny-sales-tax.ts";
import {
    cleanText,
    FIELD_LIMITS,
    type NormalizedCustomer,
    type NormalizedShippingAddress,
} from "./shop-address.ts";

export {
    cleanText,
    FIELD_LIMITS,
    isValidEmail,
    normalizeCustomer,
    normalizePostalCode,
    normalizeRegion,
    normalizeShippingAddress,
    SHIP_COUNTRIES,
    SHIP_REGIONS,
    type NormalizedCustomer,
    type NormalizedShippingAddress,
} from "./shop-address.ts";

export const MERCH_CASHTAG = process.env.NEXT_PUBLIC_CASHAPP_CASHTAG || "$LoafRecords";

/** How long a shipping quote can be paid against. */
export const QUOTE_TTL_SECONDS = 30 * 60;
/** How long a created PayPal order can be captured (PayPal keeps approved orders ~3h). */
export const PAYMENT_TTL_SECONDS = 3 * 60 * 60;

export interface MerchCartItemInput {
    productId: number;
    variantId: number;
    quantity: number;
}

export interface MerchShippingRate {
    id: string;
    name: string;
    rate: number;
    currency: string;
    minDeliveryDays?: number;
    maxDeliveryDays?: number;
    minDeliveryDate?: string;
    maxDeliveryDate?: string;
}

export interface ResolvedMerchItem {
    productId: number;
    syncVariantId: number;
    catalogVariantId: number;
    name: string;
    variantName: string;
    unitPrice: number;
    quantity: number;
    lineTotal: number;
    currency: string;
}

export interface QuoteItem {
    productId: number;
    syncVariantId: number;
    catalogVariantId: number;
    name: string;
    variantName: string;
    unitPrice: number;
    quantity: number;
}

export interface ShopQuote {
    /** Random ID; also sent to PayPal as custom_id so the PayPal order is tied to this quote */
    id: string;
    items: QuoteItem[];
    shippingMethodId: string;
    shippingMethodName: string;
    shippingCost: number;
    salesTax: number;
    subtotal: number;
    total: number;
    currency: string;
    address: NormalizedShippingAddress;
}

export interface ShopQuotePayload extends ShopQuote {
    kind: "quote";
    exp: number;
}

/** Signed after the server has created the PayPal order: binds order ID, quote, buyer and payee. */
export interface ShopPaymentPayload {
    kind: "paypal";
    quote: ShopQuote;
    paypalOrderId: string;
    payeeMerchantId?: string;
    customer: NormalizedCustomer;
    exp: number;
}

export function roundCents(value: number): number {
    return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function centsEqual(a: number, b: number): boolean {
    return Math.round(a * 100) === Math.round(b * 100);
}

/** Escape a value for HTML text or a double/single-quoted attribute. */
export function escapeHtml(value: unknown): string {
    return String(value ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

/**
 * Cash App reference as typed by the buyer, made safe to store next to our own
 * metadata: no brackets or separators, so it can't fake a "[Printful #...]" tag.
 */
export function cleanPaymentReference(value: unknown): string {
    return cleanText(value).replace(/[[\]·|<>]/g, "").trim().slice(0, FIELD_LIMITS.reference);
}

export function validateCartItemsInput(items: unknown): string | null {
    if (!Array.isArray(items) || items.length === 0) return "Cart is empty";
    if (items.length > 30) return "Too many line items in one order";
    for (const raw of items) {
        const item = (raw && typeof raw === "object" ? raw : {}) as Partial<MerchCartItemInput>;
        if (typeof item.productId !== "number" || !Number.isInteger(item.productId) || item.productId <= 0) {
            return "Invalid product selected";
        }
        if (typeof item.variantId !== "number" || !Number.isInteger(item.variantId) || item.variantId <= 0) {
            return "Invalid product variant selected";
        }
        if (typeof item.quantity !== "number" || !Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 50) {
            return "Item quantity must be between 1 and 50";
        }
    }
    return null;
}

/** Order-independent fingerprint of a cart, used to spot a bag that changed after quoting. */
export function cartKey(items: Array<{ productId: number; variantId?: number; syncVariantId?: number; quantity: number }>): string {
    const totals = new Map<string, number>();
    for (const item of items) {
        const variant = item.variantId ?? item.syncVariantId;
        const key = `${item.productId}:${variant}`;
        totals.set(key, (totals.get(key) ?? 0) + item.quantity);
    }
    return [...totals.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, qty]) => `${key}x${qty}`)
        .join("|");
}

/** Exact match only: a rate that vanished must never be swapped for another one. */
export function selectShippingRate(rates: MerchShippingRate[], requestedId: string | undefined): MerchShippingRate | null {
    if (!requestedId) return null;
    return rates.find((r) => r.id === requestedId) ?? null;
}

/** "Flat Rate (Estimated delivery: Dec 11–14)" -> "Flat Rate" (dates are shown separately). */
export function cleanRateName(name: string): string {
    const cleaned = cleanText(name).replace(/\s*\(\s*estimated delivery[^)]*\)\s*$/i, "").trim();
    return cleaned || "Standard Shipping";
}

export function buildQuote(params: {
    id: string;
    items: ResolvedMerchItem[];
    rate: MerchShippingRate;
    address: NormalizedShippingAddress;
    nyJurisdiction: NYJurisdiction | null;
}): ShopQuote {
    const currency = params.items[0]?.currency || "USD";
    const subtotal = roundCents(params.items.reduce((sum, i) => sum + roundCents(i.unitPrice * i.quantity), 0));
    const shippingCost = roundCents(params.rate.rate);
    const salesTax = nySalesTax(params.address, params.nyJurisdiction, params.items, shippingCost);
    return {
        id: params.id,
        items: params.items.map((i) => ({
            productId: i.productId,
            syncVariantId: i.syncVariantId,
            catalogVariantId: i.catalogVariantId,
            name: i.name,
            variantName: i.variantName,
            unitPrice: i.unitPrice,
            quantity: i.quantity,
        })),
        shippingMethodId: params.rate.id,
        shippingMethodName: cleanRateName(params.rate.name),
        shippingCost,
        salesTax,
        subtotal,
        total: roundCents(subtotal + shippingCost + salesTax),
        currency,
        address: params.address,
    };
}

/** True when every quoted line still has the same unit price as Printful reports now. */
export function quotePricesStillCurrent(quote: Pick<ShopQuote, "items">, fresh: ResolvedMerchItem[]): boolean {
    if (fresh.length !== quote.items.length) return false;
    return quote.items.every((q) => {
        const now = fresh.find((f) => f.syncVariantId === q.syncVariantId && f.quantity === q.quantity);
        return !!now && centsEqual(now.unitPrice, q.unitPrice);
    });
}

export function newQuoteId(): string {
    return `Q${randomBytes(9).toString("base64url")}`;
}

// ---------------------------------------------------------------------------
// Signed tokens (quote -> PayPal order -> capture / Cash App submit)
// ---------------------------------------------------------------------------

/**
 * Key for signing quote / payment tokens. A dedicated SHOP_QUOTE_SECRET is
 * preferred; otherwise one is derived from the server-only Supabase service
 * key. Never a public value, never a hard-coded string: no key, no checkout.
 */
export function getShopTokenKey(env: Record<string, string | undefined> = process.env): Buffer {
    const dedicated = env.SHOP_QUOTE_SECRET?.trim();
    if (dedicated && dedicated.length >= 32) {
        return createHmac("sha256", dedicated).update("loaf-shop-token-v2").digest();
    }
    const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY?.trim();
    if (serviceKey && serviceKey !== "placeholder") {
        return createHmac("sha256", serviceKey).update("loaf-shop-token-v2").digest();
    }
    throw new Error("SHOP_QUOTE_SECRET (or SUPABASE_SERVICE_ROLE_KEY) must be set to take merch orders");
}

function signToken(payload: object, key: Buffer): string {
    const data = Buffer.from(JSON.stringify(payload)).toString("base64url");
    const sig = createHmac("sha256", key).update(data).digest("base64url");
    return `${data}.${sig}`;
}

function verifyToken(token: unknown, key: Buffer, now: number): Record<string, unknown> | null {
    if (typeof token !== "string" || token.length > 16_000) return null;
    const [data, sig, extra] = token.split(".");
    if (!data || !sig || extra !== undefined) return null;
    const expected = createHmac("sha256", key).update(data).digest("base64url");
    const sigBuf = Buffer.from(sig);
    const expBuf = Buffer.from(expected);
    if (sigBuf.length !== expBuf.length || !timingSafeEqual(sigBuf, expBuf)) return null;
    try {
        const payload = JSON.parse(Buffer.from(data, "base64url").toString()) as Record<string, unknown>;
        if (!payload || typeof payload.exp !== "number" || now > payload.exp) return null;
        return payload;
    } catch {
        return null;
    }
}

/** The quote inside a verified token, without the token-only fields. */
export function quoteFromPayload(p: ShopQuote): ShopQuote {
    return {
        id: p.id,
        items: p.items,
        shippingMethodId: p.shippingMethodId,
        shippingMethodName: p.shippingMethodName,
        shippingCost: p.shippingCost,
        salesTax: p.salesTax ?? 0,
        subtotal: p.subtotal,
        total: p.total,
        currency: p.currency,
        address: p.address,
    };
}

export function signShopQuoteToken(
    quote: ShopQuote,
    options: { ttlSeconds?: number; key?: Buffer; now?: number } = {}
): string {
    const payload: ShopQuotePayload = {
        ...quote,
        kind: "quote",
        exp: (options.now ?? Date.now()) + (options.ttlSeconds ?? QUOTE_TTL_SECONDS) * 1000,
    };
    return signToken(payload, options.key ?? getShopTokenKey());
}

export function verifyShopQuoteToken(
    token: unknown,
    options: { key?: Buffer; now?: number } = {}
): ShopQuotePayload | null {
    const payload = verifyToken(token, options.key ?? getShopTokenKey(), options.now ?? Date.now());
    if (!payload || payload.kind !== "quote") return null;
    // Pre-tax quotes need a new total. Already-created payments use their own verifier.
    if (typeof payload.salesTax !== "number" || !Number.isFinite(payload.salesTax) || payload.salesTax < 0) return null;
    return payload as unknown as ShopQuotePayload;
}

export function signShopPaymentToken(
    payment: Omit<ShopPaymentPayload, "kind" | "exp">,
    options: { ttlSeconds?: number; key?: Buffer; now?: number } = {}
): string {
    const payload: ShopPaymentPayload = {
        ...payment,
        kind: "paypal",
        exp: (options.now ?? Date.now()) + (options.ttlSeconds ?? PAYMENT_TTL_SECONDS) * 1000,
    };
    return signToken(payload, options.key ?? getShopTokenKey());
}

export function verifyShopPaymentToken(
    token: unknown,
    options: { key?: Buffer; now?: number } = {}
): ShopPaymentPayload | null {
    const payload = verifyToken(token, options.key ?? getShopTokenKey(), options.now ?? Date.now());
    if (!payload || payload.kind !== "paypal") return null;
    return payload as unknown as ShopPaymentPayload;
}

export function addressFingerprint(address: NormalizedShippingAddress): string {
    return createHash("sha256")
        .update([address.street, address.city, address.state, address.zip, address.country].join("\n").toUpperCase())
        .digest("base64url")
        .slice(0, 16);
}

// ---------------------------------------------------------------------------
// PayPal verification (pure: takes PayPal's JSON, returns a decision)
// ---------------------------------------------------------------------------

export interface PayPalExpectation {
    paypalOrderId: string;
    quoteId: string;
    total: number;
    currency: string;
    /** merchant_id PayPal reported as payee when our server created the order */
    payeeMerchantId?: string;
    /** optional PAYPAL_MERCHANT_ID / PAYPAL_PAYEE_EMAIL from the environment */
    expectedMerchantId?: string;
    expectedPayeeEmail?: string;
}

interface PayPalAmount {
    value?: string;
    currency_code?: string;
}

interface PayPalCaptureJson {
    id?: string;
    status?: string;
    amount?: PayPalAmount;
    status_details?: { reason?: string };
}

interface PayPalPurchaseUnitJson {
    custom_id?: string;
    amount?: PayPalAmount;
    payee?: { merchant_id?: string; email_address?: string };
    payments?: { captures?: PayPalCaptureJson[] };
}

interface PayPalOrderJson {
    id?: string;
    status?: string;
    purchase_units?: PayPalPurchaseUnitJson[];
}

function amountMatches(amount: PayPalAmount | undefined, exp: PayPalExpectation): boolean {
    if (!amount || amount.currency_code !== exp.currency) return false;
    const value = Number.parseFloat(String(amount.value ?? ""));
    return Number.isFinite(value) && centsEqual(value, exp.total);
}

function payeeProblem(unit: PayPalPurchaseUnitJson, exp: PayPalExpectation): string | null {
    const merchantId = unit.payee?.merchant_id;
    const email = unit.payee?.email_address?.toLowerCase();
    if (exp.payeeMerchantId && merchantId !== exp.payeeMerchantId) return "payee changed since the order was created";
    if (exp.expectedMerchantId && merchantId !== exp.expectedMerchantId) return "payee is not the store's PayPal account";
    if (exp.expectedPayeeEmail && email !== exp.expectedPayeeEmail.toLowerCase()) {
        return "payee email is not the store's PayPal account";
    }
    if (!exp.payeeMerchantId && !exp.expectedMerchantId && !exp.expectedPayeeEmail) return "no payee to check against";
    return null;
}

export type PreCaptureCheck =
    | { ok: true; alreadyCaptured: boolean }
    | { ok: false; reason: string };

/**
 * Checks an order fetched from PayPal (GET /v2/checkout/orders/:id) BEFORE we
 * capture it: right order, our quote, our payee, the exact quoted amount.
 */
export function checkPayPalOrderBeforeCapture(order: unknown, exp: PayPalExpectation): PreCaptureCheck {
    const o = (order ?? {}) as PayPalOrderJson;
    if (o.id !== exp.paypalOrderId) return { ok: false, reason: "order ID mismatch" };
    const units = o.purchase_units ?? [];
    if (units.length !== 1) return { ok: false, reason: "unexpected purchase units" };
    const unit = units[0];
    if (unit.custom_id !== exp.quoteId) return { ok: false, reason: "order was not created for this quote" };
    if (!amountMatches(unit.amount, exp)) return { ok: false, reason: "amount or currency differs from the quote" };
    const payee = payeeProblem(unit, exp);
    if (payee) return { ok: false, reason: payee };
    if (o.status === "APPROVED") return { ok: true, alreadyCaptured: false };
    if (o.status === "COMPLETED") return { ok: true, alreadyCaptured: true };
    return { ok: false, reason: `order status ${o.status ?? "unknown"}` };
}

export type CaptureOutcome =
    | { outcome: "completed"; captureId: string }
    | { outcome: "pending"; captureId: string; reason: string }
    | { outcome: "review"; captureId: string; reason: string }
    | { outcome: "failed"; reason: string };

/**
 * Reads PayPal's capture response (or a GET of a COMPLETED order). Only a capture
 * whose own status is COMPLETED, for the quoted amount, counts as paid.
 */
export function evaluatePayPalCapture(data: unknown, exp: PayPalExpectation): CaptureOutcome {
    const o = (data ?? {}) as PayPalOrderJson;
    if (o.id !== exp.paypalOrderId) return { outcome: "failed", reason: "order ID mismatch" };
    const unit = o.purchase_units?.[0];
    const capture = unit?.payments?.captures?.[0];
    if (!unit || !capture?.id) return { outcome: "failed", reason: `no capture (order status ${o.status ?? "unknown"})` };

    switch (capture.status) {
        case "COMPLETED":
            break;
        case "PENDING":
            return {
                outcome: "pending",
                captureId: capture.id,
                reason: capture.status_details?.reason || "PENDING",
            };
        default:
            return { outcome: "failed", reason: `capture status ${capture.status ?? "unknown"}` };
    }

    if (!amountMatches(capture.amount, exp)) {
        return { outcome: "review", captureId: capture.id, reason: "captured amount differs from the quote" };
    }
    if (unit.payee && payeeProblem(unit, exp)) {
        return { outcome: "review", captureId: capture.id, reason: "payee differs from the store account" };
    }
    return { outcome: "completed", captureId: capture.id };
}

// ---------------------------------------------------------------------------
// Fulfilment metadata kept on the order's "Shipping (...)" line in order_items
// ---------------------------------------------------------------------------

export interface FulfillmentMeta {
    method: "PayPal" | "PayPal direct" | "Cash App";
    reference: string;
    paypalOrderId?: string;
    printfulOrderId?: number;
    /** sync variant IDs + quantities, so a Printful draft can be created later */
    printfulItems?: Array<{ syncVariantId: number; quantity: number }>;
    shippingMethodId?: string;
    flags?: string[];
}

export function formatFulfillmentItemVariant(meta: FulfillmentMeta): string {
    const parts = [`${meta.method}: ${cleanPaymentReference(meta.reference) || "-"}`];
    if (meta.paypalOrderId) parts.push(`PayPal order ${meta.paypalOrderId}`);
    if (meta.printfulOrderId) parts.push(`[Printful #${meta.printfulOrderId}]`);
    if (!meta.printfulOrderId && meta.printfulItems?.length) {
        const items = meta.printfulItems.map((i) => `${i.syncVariantId}x${i.quantity}`).join(",");
        parts.push(`[PF ${items} ship ${meta.shippingMethodId || "STANDARD"}]`);
    }
    for (const flag of meta.flags ?? []) parts.push(`[${flag.replace(/[[\]]/g, "")}]`);
    return parts.join(" · ");
}

export function parsePrintfulOrderIdFromItems(
    items: Array<{ variant_name?: string | null }> | undefined
): number | undefined {
    if (!Array.isArray(items)) return undefined;
    for (const item of items) {
        const text = item.variant_name || "";
        const match = text.match(/\[Printful #(\d+)\]/i);
        if (match) {
            const parsed = Number.parseInt(match[1], 10);
            if (Number.isFinite(parsed) && parsed > 0) return parsed;
        }
    }
    return undefined;
}

/** Recover what's needed to create a Printful draft later (Cash App / pending PayPal orders). */
export function parsePendingPrintfulItems(
    items: Array<{ variant_name?: string | null }> | undefined
): { printfulItems: Array<{ syncVariantId: number; quantity: number }>; shippingMethodId: string } | null {
    if (!Array.isArray(items)) return null;
    for (const item of items) {
        const match = (item.variant_name || "").match(/\[PF ([\dx,]+) ship ([A-Z0-9_-]+)\]/i);
        if (!match) continue;
        const printfulItems = match[1]
            .split(",")
            .map((part) => part.split("x").map((n) => Number.parseInt(n, 10)))
            .filter(([id, qty]) => Number.isInteger(id) && id > 0 && Number.isInteger(qty) && qty > 0)
            .map(([syncVariantId, quantity]) => ({ syncVariantId, quantity }));
        if (printfulItems.length) return { printfulItems, shippingMethodId: match[2] };
    }
    return null;
}
