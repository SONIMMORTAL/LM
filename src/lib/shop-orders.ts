import "server-only";

import { supabaseAdmin } from "@/lib/supabase/admin";
import {
    sendAlbumPurchaseConfirmation,
    sendAlbumPurchaseNotification,
    sendDigitalOrderCustomerEmail,
    sendDigitalOrderOwnerEmail,
    sendOrderConfirmation,
    sendOrderNotification,
} from "@/lib/email";
import { announceSale } from "@/lib/release-sales";
import { generateDownloadToken } from "@/lib/token";
import {
    createPrintfulOrder,
    getPrintfulShippingRates,
    PrintfulError,
    resolvePrintfulCartItems,
    validatePrintfulRecipient,
} from "@/lib/printful";
import {
    buildQuote,
    cleanRateName,
    newQuoteId,
    parsePendingPrintfulItems,
    parsePrintfulOrderIdFromItems,
    roundCents,
    signShopQuoteToken,
    type MerchCartItemInput,
    type MerchShippingRate,
    type NormalizedCustomer,
    type NormalizedShippingAddress,
    type ResolvedMerchItem,
    type ShopQuote,
} from "@/lib/shop-checkout";
import {
    buildOrderEmail,
    formatOrderTimestamp,
    generateOrderNumber,
    printfulDraftRequest,
    recordMerchOrder,
    type OrderFlowDeps,
    type RecordMerchOrderParams,
    type RecordMerchOrderResult,
} from "@/lib/shop-order-flow";
import {
    fulfilOrderMarkedPaid,
    recordDigitalDirectOrder,
    type DigitalDirectOrderResult,
    type DigitalOrderDeps,
    type DigitalProduct,
    type FulfilOutcome,
} from "@/lib/shop-direct-pay";
import { generateDigitalOrderNumber, markedPaidVariant } from "@/lib/shop-paypal";

export interface QuotedRate extends MerchShippingRate {
    displayName: string;
    total: number;
    quoteToken: string;
}

export interface MerchQuoteResult {
    items: ResolvedMerchItem[];
    subtotal: number;
    currency: string;
    address: NormalizedShippingAddress;
    rates: QuotedRate[];
}

/**
 * Price a cart for an address entirely from Printful: current (uncached) retail
 * prices, live shipping rates, and Printful's own check that it will accept the
 * address. Every rate comes back with a signed quote token; payment routes
 * charge exactly what's in the token.
 */
export async function quoteMerchOrder(input: {
    address: NormalizedShippingAddress;
    items: MerchCartItemInput[];
    recipientName?: string;
}): Promise<MerchQuoteResult> {
    const items = await resolvePrintfulCartItems(input.items);
    const currency = items[0]?.currency || "USD";
    if (items.some((i) => i.currency !== currency) || currency !== "USD") {
        throw new PrintfulError("These items can't be checked out together. Please contact us.", 400);
    }

    const recipient = {
        address1: input.address.street,
        city: input.address.city,
        ...(input.address.state ? { state_code: input.address.state } : {}),
        zip: input.address.zip,
        country_code: input.address.country,
    };
    const [rates] = await Promise.all([
        getPrintfulShippingRates(
            recipient,
            items.map((i) => ({ variant_id: i.catalogVariantId, quantity: i.quantity }))
        ),
        validatePrintfulRecipient(
            { ...recipient, name: input.recipientName || "Loaf Wear Customer" },
            items.map((i) => ({ sync_variant_id: i.syncVariantId, quantity: i.quantity }))
        ),
    ]);

    const quotedRates = rates.map((rate) => {
        const quote = buildQuote({ id: newQuoteId(), items, rate, address: input.address });
        return {
            ...rate,
            displayName: cleanRateName(rate.name),
            total: quote.total,
            quoteToken: signShopQuoteToken(quote),
        };
    });

    const subtotal = roundCents(items.reduce((sum, i) => sum + i.lineTotal, 0));
    return { items, subtotal, currency, address: input.address, rates: quotedRates };
}

const orderDeps: OrderFlowDeps = {
    async insertOrder(row) {
        const { data, error } = await supabaseAdmin.from("orders").insert(row).select("id").single();
        if (error || !data) {
            console.error(`Order ${row.order_number} not saved:`, error?.code, error?.message);
            throw new Error("Database error saving order");
        }
        return { id: data.id as string };
    },
    async insertOrderItems(rows) {
        const { error } = await supabaseAdmin.from("order_items").insert(rows);
        if (error) throw new Error(`${error.code}: ${error.message}`);
    },
    async removeOrder(orderId) {
        // Only ever the not-yet-paid row this request just inserted, when its items couldn't be saved.
        const { error } = await supabaseAdmin.from("orders").delete().eq("id", orderId).eq("status", "pending");
        if (error) console.error(`Orphan order ${orderId} not removed:`, error.code, error.message);
    },
    async setPrintfulOrderId(orderId, printfulOrderId) {
        const { error } = await supabaseAdmin
            .from("orders")
            .update({ printful_order_id: printfulOrderId })
            .eq("id", orderId);
        // 42703 = column missing (migration 002 not applied); the ID also lives in order_items.
        if (error && error.code !== "42703") {
            console.warn("Could not update orders.printful_order_id:", error.message);
        }
    },
    async createPrintfulDraft(request) {
        return createPrintfulOrder(request.recipient, request.items, request.externalId, request.shippingMethodId);
    },
    sendOwnerEmail: sendOrderNotification,
    sendCustomerEmail: sendOrderConfirmation,
    newOrderNumber: () => generateOrderNumber(),
    now: () => new Date(),
};

/**
 * Local checks only (`next dev` + an `x-loaf-dry-run: 1` request header): the order flow runs
 * for real, but nothing is written to the database, sent to Printful or emailed.
 */
const dryRunMerchDeps: OrderFlowDeps = {
    ...orderDeps,
    async insertOrder(row) {
        console.info(`[dry run] would save order ${row.order_number} (${row.status}, $${row.total})`);
        return { id: `dry-run-${row.order_number}` };
    },
    async insertOrderItems() {},
    async removeOrder() {},
    async setPrintfulOrderId() {},
    async createPrintfulDraft() {
        return { success: false, error: "dry run" };
    },
    async sendOwnerEmail(email) {
        console.info(`[dry run] would email the owner about ${email.orderNumber}`);
        return true;
    },
    async sendCustomerEmail(email) {
        console.info(`[dry run] would email the buyer about ${email.orderNumber}`);
        return true;
    },
};

export function completeMerchOrder(
    params: RecordMerchOrderParams,
    options: { dryRun?: boolean } = {}
): Promise<RecordMerchOrderResult> {
    return recordMerchOrder(params, options.dryRun ? dryRunMerchDeps : orderDeps);
}

const digitalDeps: DigitalOrderDeps = {
    insertOrder: orderDeps.insertOrder,
    async insertOrderItems(rows) {
        const { error } = await supabaseAdmin.from("order_items").insert(rows);
        if (error) {
            console.error("Digital order item not saved:", error.code, error.message);
            throw new Error("Database error saving order");
        }
    },
    async removeOrder(orderId) {
        // Only ever the row this request just inserted, when its item line couldn't be saved.
        const { error } = await supabaseAdmin.from("orders").delete().eq("id", orderId).eq("status", "pending");
        if (error) console.error(`Orphan order ${orderId} not removed:`, error.code, error.message);
    },
    sendOwnerEmail: sendDigitalOrderOwnerEmail,
    sendCustomerEmail: sendDigitalOrderCustomerEmail,
    newOrderNumber: () => generateDigitalOrderNumber(),
    now: () => new Date(),
};

const dryRunDigitalDeps: DigitalOrderDeps = {
    ...digitalDeps,
    async insertOrder(row) {
        console.info(`[dry run] would save order ${row.order_number} (${row.status}, $${row.total})`);
        return { id: `dry-run-${row.order_number}` };
    },
    async insertOrderItems() {},
    async removeOrder() {},
    async sendOwnerEmail(email) {
        console.info(`[dry run] would email the owner about ${email.orderNumber}`);
        return true;
    },
    async sendCustomerEmail(email) {
        console.info(`[dry run] would email the buyer about ${email.orderNumber}`);
        return true;
    },
};

/** Save a digital (album / release) order as awaiting a direct PayPal payment. */
export function recordDigitalOrder(
    params: {
        product: DigitalProduct;
        buyer: { name: string; email: string };
        payTo: string;
        siteOrigin: string;
        adminUrl?: string;
    },
    options: { dryRun?: boolean } = {}
): Promise<DigitalDirectOrderResult> {
    return recordDigitalDirectOrder(params, options.dryRun ? dryRunDigitalDeps : digitalDeps);
}

/**
 * Admin marked an order Paid: run whatever it was waiting for, once. Merch gets its Printful
 * draft; a direct-pay album gets its download-link email; a direct-pay release gets the NEW
 * SALE email (Shadow replies with the files). `origin` is where download links point.
 */
export async function fulfilPaidOrder(orderId: string, origin: string): Promise<FulfilOutcome | null> {
    const [{ data: order, error: orderError }, { data: items, error: itemsError }] = await Promise.all([
        supabaseAdmin
            .from("orders")
            .select("id, order_number, customer_name, customer_email, total")
            .eq("id", orderId)
            .single(),
        supabaseAdmin.from("order_items").select("id, variant_name").eq("order_id", orderId),
    ]);
    if (orderError || itemsError || !order) {
        return { message: "Order marked paid, but it couldn't be loaded to fulfil it.", warning: "Order not found" };
    }

    return fulfilOrderMarkedPaid(order, items ?? [], {
        async swapItemVariant(itemId, from, to) {
            const { data, error } = await supabaseAdmin
                .from("order_items")
                .update({ variant_name: to })
                .eq("id", itemId)
                .eq("variant_name", from)
                .select("id");
            if (error) {
                console.error(`Order ${order.order_number}: payment flag not updated:`, error.code, error.message);
                return false;
            }
            return (data?.length ?? 0) === 1;
        },
        async deliverAlbum({ orderNumber, albumSlug, albumName, email, amount }) {
            const token = generateDownloadToken({ orderId: orderNumber, albumSlug, customerEmail: email });
            const downloadLink = `${origin.replace(/\/$/, "")}/download?token=${token}`;
            const sent = await sendAlbumPurchaseConfirmation({ albumName, customerEmail: email, amount, downloadLink });
            await sendAlbumPurchaseNotification({
                albumName,
                customerEmail: email,
                amount,
                paymentMethod: "PayPal (direct, marked paid in Admin)",
                transactionId: orderNumber,
                downloadLink,
            });
            return { sent, downloadLink };
        },
        async announceRelease({ release, buyerName, buyerEmail, amount, reference }) {
            return announceSale({ release, buyerName, buyerEmail, amount, method: "PayPal", reference, confirmed: true });
        },
        createMerchDraft: createDraftForPaidOrder,
    });
}

/** Idempotency for PayPal: the order already saved for this PayPal order, if any. */
export async function findMerchOrderByPayPalOrderId(
    paypalOrderId: string
): Promise<{ orderNumber: string; status: string } | null> {
    if (!/^[A-Z0-9]{8,40}$/i.test(paypalOrderId)) return null;
    const { data, error } = await supabaseAdmin
        .from("order_items")
        .select("order_id")
        .like("variant_name", `%PayPal order ${paypalOrderId}%`)
        .limit(1);
    if (error) {
        console.error("PayPal duplicate check failed:", error.code, error.message);
        throw new Error("Database error checking order");
    }
    const orderId = data?.[0]?.order_id;
    if (!orderId) return null;
    const { data: order } = await supabaseAdmin.from("orders").select("order_number, status").eq("id", orderId).single();
    return order ? { orderNumber: order.order_number as string, status: order.status as string } : null;
}

/**
 * Last resort after PayPal has taken the money but the order couldn't be saved:
 * email the owner everything needed to fulfil by hand. Never throws.
 */
export async function alertUnrecordedPayment(params: RecordMerchOrderParams): Promise<boolean> {
    try {
        const email = buildOrderEmail({
            orderNumber: `UNSAVED-${
                params.payment.kind === "cashapp_claimed"
                    ? "CASHAPP"
                    : params.payment.kind === "paypal_direct"
                      ? "PAYPAL-DIRECT"
                      : params.payment.paypalOrderId
            }`,
            quote: params.quote,
            customer: params.customer,
            payment: params.payment,
            createdAt: formatOrderTimestamp(new Date()),
            paymentStateOverride: "unrecorded",
        });
        return await sendOrderNotification(email);
    } catch (error) {
        console.error("Unsaved-payment alert failed:", error instanceof Error ? error.message : error);
        return false;
    }
}

/** Set on a merch order's metadata line while its Printful draft is being created. */
const PRINTFUL_DRAFT_IN_PROGRESS_FLAG = "PRINTFUL DRAFT IN PROGRESS";

/**
 * Admin marked a merch order Paid: if it has no Printful draft yet (Cash App,
 * direct-pay PayPal, or a PayPal capture that was pending), create one from the
 * saved order.
 */
export async function createDraftForPaidOrder(
    orderId: string
): Promise<{ created: boolean; printfulOrderId?: number; error?: string }> {
    const [{ data: order, error: orderError }, { data: items, error: itemsError }] = await Promise.all([
        supabaseAdmin.from("orders").select("*").eq("id", orderId).single(),
        supabaseAdmin.from("order_items").select("id, variant_name").eq("order_id", orderId),
    ]);
    if (orderError || itemsError || !order) return { created: false, error: "Order not found" };

    const existing = order.printful_order_id ?? parsePrintfulOrderIdFromItems(items ?? undefined);
    if (existing) return { created: false, printfulOrderId: existing };

    if (!items?.length) {
        // The order row was saved but its item lines weren't: nothing to send to Printful.
        return {
            created: false,
            error: "no items were saved with this order, so there's nothing to send to Printful (use the order email)",
        };
    }
    const metaRow = items.find((i) => /\[PF [\dx,]+ ship /i.test(i.variant_name || ""));
    const claimedBefore = metaRow && (metaRow.variant_name || "").includes(`[${PRINTFUL_DRAFT_IN_PROGRESS_FLAG}]`);
    if (claimedBefore) {
        return {
            created: false,
            error: `a Printful draft for ${order.order_number} is already being made (or the last try stopped halfway). Check Printful before making one by hand`,
        };
    }

    const pending = parsePendingPrintfulItems(items);
    if (!pending || !metaRow) return { created: false };

    // Claim the order first (compare-and-swap on its metadata line), so two Paid updates at the
    // same time (two admin tabs, a double click) can't both create a Printful draft.
    const unclaimed = metaRow.variant_name || "";
    const claimed = `${unclaimed} · [${PRINTFUL_DRAFT_IN_PROGRESS_FLAG}]`;
    const { data: claimedRows, error: claimError } = await supabaseAdmin
        .from("order_items")
        .update({ variant_name: claimed })
        .eq("id", metaRow.id)
        .eq("variant_name", unclaimed)
        .select("id");
    if (claimError) {
        console.error(`Order ${order.order_number}: Printful claim not saved:`, claimError.code, claimError.message);
        return { created: false, error: "couldn't reserve the order for its Printful draft, try again" };
    }
    if ((claimedRows?.length ?? 0) !== 1) {
        return {
            created: false,
            error: `another Paid update is already making the Printful draft for ${order.order_number}. Check Printful before trying again`,
        };
    }
    const release = () =>
        supabaseAdmin
            .from("order_items")
            .update({ variant_name: unclaimed })
            .eq("id", metaRow.id)
            .eq("variant_name", claimed)
            .then(({ error }) => {
                if (error) console.error(`Order ${order.order_number}: Printful claim not released:`, error.code, error.message);
            });

    const customer: NormalizedCustomer = {
        name: order.customer_name,
        email: order.customer_email,
        phone: order.customer_phone,
    };
    const quoteLike: Pick<ShopQuote, "items" | "address" | "shippingMethodId"> = {
        items: pending.printfulItems.map((i) => ({
            productId: 0,
            syncVariantId: i.syncVariantId,
            catalogVariantId: 0,
            name: "",
            variantName: "",
            unitPrice: 0,
            quantity: i.quantity,
        })),
        address: {
            street: order.shipping_street,
            city: order.shipping_city,
            state: order.shipping_state || "",
            zip: order.shipping_zip,
            country: order.shipping_country,
        },
        shippingMethodId: pending.shippingMethodId,
    };
    const request = printfulDraftRequest(quoteLike, customer, order.order_number);
    const draft = await createPrintfulOrder(request.recipient, request.items, request.externalId, request.shippingMethodId);
    if (!draft.success || !draft.orderId) {
        await release();
        return { created: false, error: `Printful said "${draft.error || "draft failed"}". Create it in Printful by hand` };
    }

    await orderDeps.setPrintfulOrderId(orderId, draft.orderId);
    const updated = `${markedPaidVariant(unclaimed.replace(/\s*·\s*\[PF [^\]]*\]/i, ""))} · [Printful #${draft.orderId}]`;
    await supabaseAdmin.from("order_items").update({ variant_name: updated }).eq("id", metaRow.id);
    return { created: true, printfulOrderId: draft.orderId };
}
