import {
    roundCents,
    type MerchCartItemInput,
    type MerchShippingRate,
    type ResolvedMerchItem,
} from "./shop-checkout.ts";
import { clothingPriceUSD } from "./shop-pricing.ts";
import { variantInStock } from "./shop-rack-catalog.ts";

export interface PrintfulProduct {
    id: number;
    external_id: string;
    name: string;
    variants: number;
    synced: number;
    thumbnail_url: string;
    is_ignored: boolean;
}


export interface PrintfulProductDetails {
    sync_product: PrintfulProduct;
    sync_variants: {
        id: number;
        external_id: string;
        sync_product_id: number;
        name: string;
        synced: boolean;
        is_ignored?: boolean;
        variant_id: number;
        retail_price: string;
        currency: string;
        product: {
            variant_id: number;
            product_id: number;
            image: string;
            name: string;
        };
        color?: string;
        size?: string;
        availability_status?: string;
        files?: {
            id: number;
            type: string;
            hash: string;
            url: string | null;
            filename: string;
            mime_type: string;
            size: number;
            width: number;
            height: number;
            dpi: number | null;
            status: string;
            created: number;
            thumbnail_url: string;
            preview_url: string;
            visible: boolean;
            is_temporary: boolean;
            message: string;
            stitch_count_tier: number | null;
        }[];
    }[];
}

const PRINTFUL_API_URL = "https://api.printful.com";

/** Apply the same storefront prices to cached product pages and uncached checkout data. */
function withStorePrices(details: PrintfulProductDetails): PrintfulProductDetails {
    const price = clothingPriceUSD(details.sync_product.id);
    if (price === undefined) return details;
    return {
        ...details,
        sync_variants: details.sync_variants.map((variant) =>
            !variant.currency || variant.currency === "USD"
                ? { ...variant, retail_price: price.toFixed(2) }
                : variant
        ),
    };
}

// Printful's sync API can keep reporting "active" sizes of the shell jacket
// after catalog product 790 disappears. Recheck so a relisting recovers automatically.
async function storefrontProduct(details: PrintfulProductDetails): Promise<PrintfulProductDetails> {
    const priced = withStorePrices(details);
    const shell = 790;
    if (!priced.sync_variants.some((v) => v.product?.product_id === shell)) return priced;
    const headers = printfulHeaders();
    if (!headers) return priced;
    const listing = await fetch(`${PRINTFUL_API_URL}/products/${shell}`, {
        headers, next: { revalidate: 3600 },
    }).catch(() => null);
    if (listing?.status !== 404) return priced;
    return {
        ...priced,
        sync_variants: priced.sync_variants.map((v) => v.product?.product_id === shell
            ? { ...v, availability_status: "unavailable" }
            : v),
    };
}

export async function getPrintfulProducts() {
    const token = process.env.PRINTFUL_ACCESS_TOKEN;
    const storeId = process.env.PRINTFUL_STORE_ID;

    if (!token || !storeId) {
        console.warn("PRINTFUL_ACCESS_TOKEN or PRINTFUL_STORE_ID is missing");
        return [];
    }

    try {
        const response = await fetch(`${PRINTFUL_API_URL}/sync/products?limit=100`, {
            headers: {
                "Authorization": `Bearer ${token}`,
                "X-PF-Store-Id": storeId,
                "Content-Type": "application/json",
            },
            next: { revalidate: 3600 }
        });

        if (!response.ok) {
            throw new Error(`Printful API error: ${response.statusText}`);
        }

        const data = await response.json();
        return (data.result as PrintfulProduct[]);
    } catch (error) {
        console.error("Failed to fetch Printful products:", error);
        return [];
    }
}

export async function getPrintfulProduct(id: number) {
    const token = process.env.PRINTFUL_ACCESS_TOKEN;
    const storeId = process.env.PRINTFUL_STORE_ID;

    if (!token || !storeId) {
        return null;
    }

    try {
        const response = await fetch(`${PRINTFUL_API_URL}/sync/products/${id}`, {
            headers: {
                "Authorization": `Bearer ${token}`,
                "X-PF-Store-Id": storeId,
                "Content-Type": "application/json",
            },
            next: { revalidate: 3600 }
        });

        if (!response.ok) {
            throw new Error(`Printful API error: ${response.statusText}`);
        }

        const data = await response.json();
        return data?.result ? await storefrontProduct(data.result) : null;
    } catch (error) {
        console.error(`Failed to fetch Printful product ${id}:`, error);
        return null;
    }
}

// Order creation types
export interface PrintfulOrderRecipient {
    name: string;
    address1: string;
    city: string;
    state_code?: string;
    zip: string;
    country_code: string;
    email?: string;
    phone?: string;
}

export interface PrintfulOrderItem {
    sync_variant_id: number;
    quantity: number;
    retail_price?: string;
}

export interface PrintfulRetailCosts {
    currency: "USD";
    shipping: string;
    tax: string;
}

export interface PrintfulOrderResponse {
    id: number;
    external_id: string;
    status: string;
    shipping: string;
    created: number;
    updated: number;
    recipient: PrintfulOrderRecipient;
    items: {
        id: number;
        external_id: string;
        variant_id: number;
        sync_variant_id: number;
        quantity: number;
        price: string;
        retail_price: string;
        name: string;
    }[];
    costs: {
        subtotal: string;
        discount: string;
        shipping: string;
        tax: string;
        total: string;
    };
}

export interface PrintfulShippingRecipient {
    address1: string;
    city: string;
    state_code?: string;
    zip: string;
    country_code: string;
}


export class PrintfulError extends Error {
    statusCode: number;
    constructor(message: string, statusCode = 400) {
        super(message);
        this.statusCode = statusCode;
    }
}

function printfulHeaders(): Record<string, string> | null {
    const token = process.env.PRINTFUL_ACCESS_TOKEN;
    const storeId = process.env.PRINTFUL_STORE_ID;
    if (!token || !storeId) return null;
    return {
        Authorization: `Bearer ${token}`,
        "X-PF-Store-Id": storeId,
        "Content-Type": "application/json",
    };
}

const UNAVAILABLE = "Merch checkout can't reach Printful right now. Please try again in a minute.";

/** Strip Printful's "Recipient: " prefix so its message reads well on the form. */
function printfulMessage(data: unknown, fallback: string): string {
    const d = (data ?? {}) as { error?: { message?: unknown }; result?: unknown };
    const raw = typeof d.error?.message === "string" ? d.error.message : typeof d.result === "string" ? d.result : "";
    return raw.replace(/^Recipient:\s*/i, "").trim() || fallback;
}

/**
 * Checkout fetches current stock and any variant prices not set by the store.
 */
async function getPrintfulProductForCheckout(id: number): Promise<PrintfulProductDetails | null> {
    const headers = printfulHeaders();
    if (!headers) throw new PrintfulError(UNAVAILABLE, 503);
    let response: Response;
    try {
        response = await fetch(`${PRINTFUL_API_URL}/sync/products/${id}`, { headers, cache: "no-store" });
    } catch (error) {
        console.error(`Printful product ${id} lookup failed:`, error instanceof Error ? error.message : error);
        throw new PrintfulError(UNAVAILABLE, 503);
    }
    if (response.status === 404) return null;
    if (!response.ok) {
        console.error(`Printful product ${id} lookup failed: HTTP ${response.status}`);
        throw new PrintfulError(UNAVAILABLE, 503);
    }
    const data = await response.json();
    return data?.result ? withStorePrices(data.result) : null;
}

/**
 * Resolve every cart item directly from Printful (uncached) so unit prices and
 * catalog variant IDs can never come from the browser or from a stale cache.
 * Items must carry their productId; variants that are ignored, unsynced or not
 * in stock are refused before anyone is charged.
 */
export async function resolvePrintfulCartItems(items: MerchCartItemInput[]): Promise<ResolvedMerchItem[]> {
    const productIds = Array.from(new Set(items.map((i) => i.productId)));
    const productMap = new Map<number, PrintfulProductDetails>();
    const fetched = await Promise.all(
        productIds.map(async (id) => [id, await getPrintfulProductForCheckout(id)] as const)
    );
    for (const [id, details] of fetched) {
        if (details) productMap.set(id, details);
    }

    const resolved: ResolvedMerchItem[] = [];
    for (const item of items) {
        const details = productMap.get(item.productId);
        const variant = details?.sync_variants.find((v) => v.id === item.variantId);
        if (!details || !variant || details.sync_product.is_ignored) {
            throw new PrintfulError("One or more items in your bag are no longer available. Remove them and try again.", 400);
        }
        if (!variantInStock(variant)) {
            throw new PrintfulError(`${variant.name} is out of stock right now. Remove it from your bag to continue.`, 400);
        }

        const unitPrice = roundCents(Number.parseFloat(variant.retail_price));
        if (!Number.isFinite(unitPrice) || unitPrice <= 0) {
            throw new PrintfulError(`${details.sync_product.name} has no price set yet.`, 400);
        }

        resolved.push({
            productId: details.sync_product.id,
            syncVariantId: variant.id,
            catalogVariantId: variant.variant_id,
            name: details.sync_product.name,
            variantName: variant.name,
            unitPrice,
            quantity: item.quantity,
            lineTotal: roundCents(unitPrice * item.quantity),
            currency: variant.currency || "USD",
        });
    }

    return resolved;
}

/**
 * Live shipping rates from Printful for the address and cart. There is no
 * guessed fallback: if Printful can't quote, checkout stops and asks the buyer
 * to retry, so nobody is charged a made-up shipping price.
 */
async function getPrintfulShippingRates(
    recipient: PrintfulShippingRecipient,
    items: Array<{ variant_id: number; quantity: number }>
): Promise<MerchShippingRate[]> {
    const headers = printfulHeaders();
    if (!headers) throw new PrintfulError(UNAVAILABLE, 503);

    let response: Response;
    try {
        response = await fetch(`${PRINTFUL_API_URL}/shipping/rates`, {
            method: "POST",
            headers,
            body: JSON.stringify({
                recipient: {
                    address1: recipient.address1,
                    city: recipient.city,
                    country_code: recipient.country_code,
                    ...(recipient.state_code ? { state_code: recipient.state_code } : {}),
                    zip: recipient.zip,
                },
                items,
                currency: "USD",
            }),
            cache: "no-store",
        });
    } catch (error) {
        console.error("Printful shipping rates failed:", error instanceof Error ? error.message : error);
        throw new PrintfulError(UNAVAILABLE, 503);
    }

    const data = await response.json().catch(() => null);
    if (!response.ok) {
        if (response.status === 429 || response.status >= 500) {
            console.error(`Printful shipping rates failed: HTTP ${response.status}`);
            throw new PrintfulError(UNAVAILABLE, 503);
        }
        throw new PrintfulError(printfulMessage(data, "Please check your shipping address and ZIP code."), 400);
    }

    const rawRates: Array<Record<string, unknown>> = Array.isArray(data?.result) ? data.result : [];
    const rates: MerchShippingRate[] = rawRates
        .map((r) => ({
            id: String(r.id || "").trim(),
            name: String(r.name || "Standard Shipping").trim(),
            rate: shippingUSD(r.rate, r.currency),
            currency: String(r.currency || ""),
            minDeliveryDays: typeof r.minDeliveryDays === "number" ? r.minDeliveryDays : undefined,
            maxDeliveryDays: typeof r.maxDeliveryDays === "number" ? r.maxDeliveryDays : undefined,
            minDeliveryDate: typeof r.minDeliveryDate === "string" ? r.minDeliveryDate : undefined,
            maxDeliveryDate: typeof r.maxDeliveryDate === "string" ? r.maxDeliveryDate : undefined,
        }))
        .filter((r) => /^[A-Z0-9_-]+$/i.test(r.id));

    if (rates.length === 0) {
        throw new PrintfulError("Printful doesn't offer shipping to that address. Check it and try again.", 400);
    }
    return rates;
}

function shippingUSD(value: unknown, currency: unknown): number {
    const amount = typeof value === "string" && /^\d+(\.\d+)?$/.test(value) ? Number(value) : value;
    if (currency !== "USD" || typeof amount !== "number" || !Number.isFinite(amount) || roundCents(amount) <= 0) {
        throw new PrintfulError("Couldn't confirm the shipping cost. Please try again in a minute.", 503);
    }
    return roundCents(amount);
}

/** Confirm the selected service against the cost of fulfilling these exact synced items.
 * Printful's wholesale tax and VAT are separate from the buyer's retail sales tax. */
export async function quotePrintfulShipping(
    recipient: PrintfulShippingRecipient & { name: string },
    items: ResolvedMerchItem[],
): Promise<MerchShippingRate> {
    const rates = await getPrintfulShippingRates(
        recipient,
        items.map((i) => ({ variant_id: i.catalogVariantId, quantity: i.quantity })),
    );
    const selected = rates.reduce((highest, rate) => rate.rate > highest.rate ? rate : highest);
    const headers = printfulHeaders();
    if (!headers) throw new PrintfulError(UNAVAILABLE, 503);
    try {
        const response = await fetch(`${PRINTFUL_API_URL}/orders/estimate-costs`, {
            method: "POST",
            headers,
            body: JSON.stringify({
                recipient,
                shipping: selected.id,
                items: items.map((item) => ({
                    sync_variant_id: item.syncVariantId,
                    quantity: item.quantity,
                    retail_price: item.unitPrice.toFixed(2),
                })),
            }),
            cache: "no-store",
        });
        const data = await response.json().catch(() => null);
        if (response.ok) {
            const costs = data?.result?.costs;
            const shipping = shippingUSD(costs?.shipping, costs?.currency);
            return { ...selected, rate: Math.max(selected.rate, shipping) };
        }
        if (response.status === 400 || response.status === 422) {
            const message = printfulMessage(data, "Printful can't ship to that address. Check the address and postal code.");
            const unavailable = message.match(/Item (\d+): Unavailable variant/i);
            if (unavailable) {
                const name = items[Number(unavailable[1])]?.variantName || "An item in your bag";
                throw new PrintfulError(`${name} is unavailable. Remove it from your bag or choose another variant.`, 400);
            }
            throw new PrintfulError(message, 400);
        }
        throw new PrintfulError(UNAVAILABLE, 503);
    } catch (error) {
        if (error instanceof PrintfulError) throw error;
        throw new PrintfulError(UNAVAILABLE, 503);
    }
}

/**
 * Create a draft order in Printful.
 * Draft orders are NOT charged or fulfilled until confirmed in the Printful dashboard.
 */
export async function createPrintfulOrder(
    recipient: PrintfulOrderRecipient,
    items: PrintfulOrderItem[],
    externalId?: string,
    shippingMethod?: string,
    retailCosts?: PrintfulRetailCosts
): Promise<{ success: boolean; orderId?: number; error?: string }> {
    const headers = printfulHeaders();
    if (!headers) {
        console.warn("PRINTFUL_ACCESS_TOKEN or PRINTFUL_STORE_ID is missing");
        return { success: false, error: "Printful not configured" };
    }

    try {
        const response = await fetch(`${PRINTFUL_API_URL}/orders`, {
            method: "POST",
            headers,
            body: JSON.stringify({
                recipient,
                items: items.map(({ sync_variant_id, quantity, retail_price }) => ({ sync_variant_id, quantity, retail_price })),
                ...(retailCosts && { retail_costs: retailCosts }),
                ...(shippingMethod && { shipping: shippingMethod }),
                ...(externalId && { external_id: externalId }),
            }),
            cache: "no-store",
        });

        const data = await response.json().catch(() => null);
        if (!response.ok) {
            const error = printfulMessage(data, `HTTP ${response.status}`);
            // Log the reason only — the payload holds the customer's address.
            console.error(`Printful draft for ${externalId ?? "order"} failed: HTTP ${response.status} ${error}`);
            return { success: false, error };
        }

        const order = data.result as PrintfulOrderResponse;
        console.log(`Printful draft created for ${externalId ?? "order"}: #${order.id} (${order.status})`);
        return { success: true, orderId: order.id };
    } catch (error) {
        console.error(`Printful draft for ${externalId ?? "order"} failed:`, error instanceof Error ? error.message : error);
        return { success: false, error: error instanceof Error ? error.message : "Unknown error" };
    }
}
