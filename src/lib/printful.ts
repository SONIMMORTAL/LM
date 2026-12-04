import {
    roundCents,
    type MerchCartItemInput,
    type MerchShippingRate,
    type ResolvedMerchItem,
} from "./shop-checkout";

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
        const details = data.result as PrintfulProductDetails;
        
        return details;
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
 * Checkout-only product lookup: never cached, so the price charged is Printful's
 * current retail_price (product pages keep using the cached getPrintfulProduct).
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
    return (data?.result as PrintfulProductDetails) ?? null;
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
        if (variant.synced === false || (variant.availability_status && variant.availability_status !== "active")) {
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
export async function getPrintfulShippingRates(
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
            rate: roundCents(Number.parseFloat(String(r.rate ?? ""))),
            currency: String(r.currency || ""),
            minDeliveryDays: typeof r.minDeliveryDays === "number" ? r.minDeliveryDays : undefined,
            maxDeliveryDays: typeof r.maxDeliveryDays === "number" ? r.maxDeliveryDays : undefined,
            minDeliveryDate: typeof r.minDeliveryDate === "string" ? r.minDeliveryDate : undefined,
            maxDeliveryDate: typeof r.maxDeliveryDate === "string" ? r.maxDeliveryDate : undefined,
        }))
        .filter((r) => r.id && r.currency === "USD" && Number.isFinite(r.rate) && r.rate >= 0);

    if (rates.length === 0) {
        throw new PrintfulError("Printful doesn't offer shipping to that address. Check it and try again.", 400);
    }
    return rates;
}

/**
 * Ask Printful whether it will accept this recipient (state/ZIP match etc.)
 * using its cost estimate endpoint, which creates no order. Address problems
 * come back as a 400 for the form; if Printful itself is down we don't block,
 * because the rates call just succeeded and the order flow flags failures.
 */
export async function validatePrintfulRecipient(
    recipient: PrintfulShippingRecipient & { name: string },
    items: Array<{ sync_variant_id: number; quantity: number }>
): Promise<void> {
    const headers = printfulHeaders();
    if (!headers) throw new PrintfulError(UNAVAILABLE, 503);
    try {
        const response = await fetch(`${PRINTFUL_API_URL}/orders/estimate-costs`, {
            method: "POST",
            headers,
            body: JSON.stringify({
                recipient: {
                    name: recipient.name,
                    address1: recipient.address1,
                    city: recipient.city,
                    country_code: recipient.country_code,
                    ...(recipient.state_code ? { state_code: recipient.state_code } : {}),
                    zip: recipient.zip,
                },
                items,
            }),
            cache: "no-store",
        });
        if (response.ok) return;
        const data = await response.json().catch(() => null);
        if (response.status >= 400 && response.status < 500 && response.status !== 429) {
            throw new PrintfulError(printfulMessage(data, "Printful can't ship to that address. Check the state and ZIP code."), 400);
        }
        console.error(`Printful address check skipped: HTTP ${response.status}`);
    } catch (error) {
        if (error instanceof PrintfulError) throw error;
        console.error("Printful address check skipped:", error instanceof Error ? error.message : error);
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
    shippingMethod?: string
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
                items: items.map((item) => ({ sync_variant_id: item.sync_variant_id, quantity: item.quantity })),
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
