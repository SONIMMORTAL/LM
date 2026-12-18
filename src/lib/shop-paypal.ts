/**
 * Which PayPal checkout the site can run right now, and the "direct pay" fallback.
 *
 * "automatic": PayPal Smart Buttons with server-side create + capture. Only used when the
 * configured REST keys actually authenticate against the configured PayPal mode (sandbox keys
 * with PAYPAL_MODE=live get a 401 from PayPal, so every buyer would hit an error).
 *
 * "direct": the buyer's order is saved as awaiting payment first (like Cash App), then they're
 * sent to PayPal Payments Standard to pay Shadow's PayPal directly, signed into their own
 * PayPal. Shadow sees the payment (with our order number as the invoice) and marks the order
 * Paid in Admin, which is what triggers fulfilment. This always works: no API keys involved.
 *
 * Pure: no database, no mailer. The network probe takes its fetch as a parameter so tests stub it.
 */
import type { ShopQuote } from "./shop-checkout.ts";

export type PayPalCheckoutMode = "automatic" | "direct";

export interface PayPalHealth {
    mode: PayPalCheckoutMode;
    /** Why, for the server log. Never contains a credential. */
    reason: string;
    checkedAt: number;
}

/** Shadow's PayPal, which direct payments go to unless NEXT_PUBLIC_PAYPAL_DIRECT_EMAIL says otherwise */
export const DEFAULT_DIRECT_PAYPAL_EMAIL = "shadow@loafmuzik.com";

/** PayPal Payments Standard: the buyer signs into their own PayPal here and pays the business email */
export const PAYPAL_WEBSCR_URL = "https://www.paypal.com/cgi-bin/webscr";

export const PAYPAL_LIVE_API = "https://api-m.paypal.com";
export const PAYPAL_SANDBOX_API = "https://api-m.sandbox.paypal.com";

/** How long a health check result is reused (a few minutes; network errors are retried sooner) */
export const PAYPAL_HEALTH_TTL_MS = 5 * 60 * 1000;
export const PAYPAL_HEALTH_ERROR_TTL_MS = 60 * 1000;

/** The most one direct-pay order can be for: a sanity cap, not a price */
export const MAX_DIRECT_AMOUNT = 100_000;

/** Flags kept on an order's metadata line (order_items.variant_name) */
export const PAYPAL_DIRECT_AWAITING_FLAG = "PAYPAL DIRECT AWAITING PAYMENT";
export const PAYPAL_DIRECT_MARKED_PAID_FLAG = "PAYPAL DIRECT MARKED PAID";
export const CASHAPP_UNVERIFIED_FLAG = "CASH APP UNVERIFIED";
export const CASHAPP_MARKED_PAID_FLAG = "CASH APP MARKED PAID";

type Env = Record<string, string | undefined>;
type FetchLike = (input: string, init?: RequestInit) => Promise<Pick<Response, "ok" | "status" | "json">>;

const EMAIL_RE = /^[^\s@<>"'&]+@[^\s@<>"'&]+\.[^\s@<>"'&]+$/;

/** The PayPal account direct payments go to. A malformed override falls back to Shadow's. */
export function directPayPalEmail(env: Env = process.env): string {
    const configured = env.NEXT_PUBLIC_PAYPAL_DIRECT_EMAIL?.trim().toLowerCase();
    return configured && EMAIL_RE.test(configured) && configured.length <= 127 ? configured : DEFAULT_DIRECT_PAYPAL_EMAIL;
}

export function paypalApiBase(mode: string | undefined): string {
    return mode?.trim().toLowerCase() === "live" ? PAYPAL_LIVE_API : PAYPAL_SANDBOX_API;
}

// ---------------------------------------------------------------------------
// Health check: do the configured keys authenticate against the configured mode?
// ---------------------------------------------------------------------------

/**
 * One OAuth client-credentials call against the configured PayPal environment. A 200 with an
 * access token means Smart Buttons will work; anything else (401 for sandbox keys on live,
 * missing keys, timeouts) means direct pay.
 */
export async function probePayPalCredentials(options: {
    env: Env;
    fetchImpl: FetchLike;
    now: () => number;
    timeoutMs?: number;
}): Promise<PayPalHealth & { transient?: boolean }> {
    const { env, fetchImpl, now } = options;
    const checkedAt = now();
    const label = env.PAYPAL_MODE?.trim().toLowerCase() === "live" ? "live" : "sandbox";

    const override = env.PAYPAL_CHECKOUT_MODE?.trim().toLowerCase();
    if (override === "direct") {
        return { mode: "direct", reason: "PAYPAL_CHECKOUT_MODE=direct", checkedAt };
    }

    const clientId = env.NEXT_PUBLIC_PAYPAL_CLIENT_ID?.trim();
    const secret = env.PAYPAL_CLIENT_SECRET?.trim();
    if (!clientId || !secret) {
        return { mode: "direct", reason: "PayPal API keys are not configured", checkedAt };
    }

    try {
        const auth = btoa(`${clientId}:${secret}`);
        const response = await fetchImpl(`${paypalApiBase(env.PAYPAL_MODE)}/v1/oauth2/token`, {
            method: "POST",
            body: "grant_type=client_credentials",
            headers: {
                Authorization: `Basic ${auth}`,
                "Content-Type": "application/x-www-form-urlencoded",
            },
            cache: "no-store",
            signal: AbortSignal.timeout(options.timeoutMs ?? 6000),
        });
        if (!response.ok) {
            return {
                mode: "direct",
                reason: `PayPal rejected the configured keys for ${label} mode (HTTP ${response.status})`,
                checkedAt,
            };
        }
        const data = (await response.json().catch(() => null)) as { access_token?: unknown } | null;
        if (typeof data?.access_token !== "string" || data.access_token.length === 0) {
            return { mode: "direct", reason: `PayPal ${label} returned no access token`, checkedAt };
        }
        return { mode: "automatic", reason: `PayPal ${label} keys authenticate`, checkedAt };
    } catch (error) {
        const name = error instanceof Error ? error.name : "Error";
        return { mode: "direct", reason: `Couldn't reach PayPal ${label} (${name})`, checkedAt, transient: true };
    }
}

/**
 * A cached health check: reused for a few minutes, and concurrent callers share one probe.
 */
export function createPayPalModeResolver(options: {
    env: () => Env;
    fetchImpl: FetchLike;
    now?: () => number;
    ttlMs?: number;
    errorTtlMs?: number;
    onChange?: (health: PayPalHealth, previous: PayPalHealth | null) => void;
}): { resolve: () => Promise<PayPalHealth>; reset: () => void } {
    const now = options.now ?? Date.now;
    let cached: { health: PayPalHealth; expires: number } | null = null;
    let inFlight: Promise<PayPalHealth> | null = null;

    const resolve = async (): Promise<PayPalHealth> => {
        if (cached && now() < cached.expires) return cached.health;
        if (inFlight) return inFlight;
        inFlight = (async () => {
            try {
                const { transient, ...health } = await probePayPalCredentials({
                    env: options.env(),
                    fetchImpl: options.fetchImpl,
                    now,
                });
                const previous = cached?.health ?? null;
                const ttl = transient ? (options.errorTtlMs ?? PAYPAL_HEALTH_ERROR_TTL_MS) : (options.ttlMs ?? PAYPAL_HEALTH_TTL_MS);
                cached = { health, expires: health.checkedAt + ttl };
                if (!previous || previous.mode !== health.mode || previous.reason !== health.reason) {
                    options.onChange?.(health, previous);
                }
                return health;
            } finally {
                inFlight = null;
            }
        })();
        return inFlight;
    };

    return {
        resolve,
        reset: () => {
            cached = null;
        },
    };
}

/** Keep shipping and sales tax separate, charging the signed total exactly once. */
export function merchPayPalPurchaseUnit(quote: ShopQuote, customerName: string) {
    const money = (value: number) => ({ currency_code: quote.currency, value: value.toFixed(2) });
    const salesTax = quote.salesTax ?? 0;
    const a = quote.address;
    return {
        custom_id: quote.id,
        description: "Loaf Wear merch",
        amount: {
            ...money(quote.total),
            breakdown: {
                item_total: money(quote.subtotal),
                shipping: money(quote.shippingCost),
                ...(salesTax > 0 && { tax_total: money(salesTax) }),
            },
        },
        // PayPal validates per-unit tax × quantity against tax_total if itemized.
        // Tax on delivery and rounding across units can only be represented at order level.
        items: salesTax > 0 ? undefined : quote.items.map((i) => ({
            name: i.variantName.slice(0, 127),
            sku: String(i.syncVariantId),
            quantity: String(i.quantity),
            unit_amount: money(i.unitPrice),
            category: "PHYSICAL_GOODS",
        })),
        shipping: {
            name: { full_name: customerName },
            address: {
                address_line_1: a.street,
                admin_area_2: a.city,
                ...(a.state ? { admin_area_1: a.state } : {}),
                ...(a.zip ? { postal_code: a.zip } : {}),
                country_code: a.country,
            },
        },
    };
}

// ---------------------------------------------------------------------------
// Direct pay: the PayPal Payments Standard link
// ---------------------------------------------------------------------------

export interface DirectPayLinkInput {
    /** PayPal account that receives the money */
    business: string;
    /** What the buyer sees on PayPal */
    itemName: string;
    /** Exact amount in USD */
    amount: number;
    /** Merch orders already include the quoted shipping and tax in the invoice amount. */
    includesCharges?: boolean;
    /** Our order number; Shadow matches the PayPal payment to the order by it */
    invoice: string;
    returnUrl: string;
    cancelUrl: string;
}

function isHttpUrl(value: string): boolean {
    try {
        const url = new URL(value);
        return url.protocol === "https:" || url.protocol === "http:";
    } catch {
        return false;
    }
}

/** "12.5" -> "12.50"; throws for anything that isn't a positive amount of whole cents. */
export function formatDirectAmount(amount: number): string {
    if (typeof amount !== "number" || !Number.isFinite(amount)) throw new Error("Direct pay amount must be a number");
    const cents = Math.round(amount * 100);
    if (Math.abs(cents - amount * 100) > 1e-6) throw new Error("Direct pay amount must be whole cents");
    if (cents <= 0) throw new Error("Direct pay amount must be more than zero");
    if (cents > MAX_DIRECT_AMOUNT * 100) throw new Error("Direct pay amount is too large");
    return (cents / 100).toFixed(2);
}

/**
 * https://www.paypal.com/cgi-bin/webscr?cmd=_xclick&business=...&amount=...&invoice=...
 * Built only on the server, from the saved order, so the amount is never the browser's.
 */
export function buildPayPalDirectUrl(input: DirectPayLinkInput): string {
    const business = input.business.trim().toLowerCase();
    if (!EMAIL_RE.test(business)) throw new Error("Direct pay needs a valid PayPal email");
    const invoice = input.invoice.trim();
    if (!/^[A-Z0-9-]{4,64}$/i.test(invoice)) throw new Error("Direct pay needs an order number");
    if (!isHttpUrl(input.returnUrl) || !isHttpUrl(input.cancelUrl)) throw new Error("Direct pay needs return URLs");
    const itemName = input.itemName.replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 127);

    const params = new URLSearchParams({
        cmd: "_xclick",
        business,
        item_name: itemName || `Loaf Records order ${invoice}`,
        amount: formatDirectAmount(input.amount),
        ...(input.includesCharges && { tax: "0.00", shipping: "0.00" }),
        currency_code: "USD",
        invoice,
        no_shipping: "1",
        no_note: "1",
        charset: "utf-8",
        // Return with a plain GET and no payment variables: the page only says thanks.
        rm: "1",
        cbt: "Return to Loaf Records",
        return: input.returnUrl,
        cancel_return: input.cancelUrl,
    });
    return `${PAYPAL_WEBSCR_URL}?${params.toString()}`;
}

/** Where PayPal sends the buyer back to: a page on our site that explains what happens next */
export function directPayReturnUrls(origin: string, invoice: string): { returnUrl: string; cancelUrl: string } {
    const base = origin.replace(/\/$/, "");
    const order = encodeURIComponent(invoice);
    return {
        returnUrl: `${base}/order/paypal?order=${order}&status=returned`,
        cancelUrl: `${base}/order/paypal?order=${order}&status=cancelled`,
    };
}

// ---------------------------------------------------------------------------
// Order metadata (what the admin reads to know how an order is paid)
// ---------------------------------------------------------------------------

export type DigitalProductKind = "album" | "release";

/** "[DIGITAL album:loudest-loaf]": which digital product a direct-pay order is for */
export function digitalProductTag(kind: DigitalProductKind, id: string): string {
    return `[DIGITAL ${kind}:${id.replace(/[^a-z0-9-]/gi, "")}]`;
}

export function parseDigitalProductTag(variant: string | null | undefined): { kind: DigitalProductKind; id: string } | null {
    const match = (variant || "").match(/\[DIGITAL (album|release):([a-z0-9-]+)\]/i);
    return match ? { kind: match[1].toLowerCase() as DigitalProductKind, id: match[2].toLowerCase() } : null;
}

export interface OrderPaymentSummary {
    /** How the order was (or is to be) paid, as far as the saved order says */
    method: "PayPal direct" | "PayPal" | "Cash App" | "unknown";
    /**
     * Money not confirmed yet: Shadow has to check before marking the order Paid. "paypal_pending"
     * is a Smart Buttons capture PayPal left PENDING or under review (not completed yet).
     */
    awaiting: "paypal_direct" | "cashapp" | "paypal_pending" | null;
    /** The order number the buyer was told to use as the PayPal invoice */
    invoice?: string;
    digital?: { kind: DigitalProductKind; id: string };
}

/** Read an order's items (metadata line included) the way the admin needs them */
export function describeOrderPayment(
    orderNumber: string,
    items: Array<{ variant_name?: string | null }> | undefined
): OrderPaymentSummary {
    const variants = (items ?? []).map((i) => i.variant_name || "");
    const all = variants.join(" \n ");
    const digitalLine = variants.find((v) => parseDigitalProductTag(v));
    const digital = digitalLine ? parseDigitalProductTag(digitalLine) ?? undefined : undefined;

    if (all.includes(`[${PAYPAL_DIRECT_AWAITING_FLAG}]`) || all.includes(`[${PAYPAL_DIRECT_MARKED_PAID_FLAG}]`) || /PayPal direct:/.test(all)) {
        return {
            method: "PayPal direct",
            awaiting: all.includes(`[${PAYPAL_DIRECT_AWAITING_FLAG}]`) ? "paypal_direct" : null,
            invoice: orderNumber,
            digital,
        };
    }
    if (all.includes(`[${CASHAPP_UNVERIFIED_FLAG}]`)) return { method: "Cash App", awaiting: "cashapp", digital };
    if (/Cash App/.test(all)) return { method: "Cash App", awaiting: null, digital };
    if (/\[PAYPAL (PENDING|REVIEW)\b/.test(all)) return { method: "PayPal", awaiting: "paypal_pending", digital };
    if (/PayPal/.test(all)) return { method: "PayPal", awaiting: null, digital };
    return { method: "unknown", awaiting: null, digital };
}

/** The metadata line once Shadow has marked the order Paid: "awaiting" flags become "marked paid". */
export function markedPaidVariant(variant: string): string {
    return variant
        .replace(`[${CASHAPP_UNVERIFIED_FLAG}]`, `[${CASHAPP_MARKED_PAID_FLAG}]`)
        .replace(`[${PAYPAL_DIRECT_AWAITING_FLAG}]`, `[${PAYPAL_DIRECT_MARKED_PAID_FLAG}]`);
}

/** Order numbers for direct-pay digital orders: DL-<time>-<random>, unique and safe as a PayPal invoice */
export function generateDigitalOrderNumber(now: number = Date.now(), random: () => number = Math.random): string {
    const timestamp = now.toString(36).toUpperCase();
    const suffix = random().toString(36).substring(2, 6).toUpperCase().padEnd(4, "0");
    return `DL-${timestamp}-${suffix}`;
}
