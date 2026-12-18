/**
 * What happens once a merch payment is settled (or claimed, for Cash App):
 * save the order, create the Printful draft only when the money is confirmed,
 * and send the emails. Pure orchestration: the database, Printful and the
 * mailer are passed in, so tests run it with stubs and nothing real is sent.
 */
import {
    formatFulfillmentItemVariant,
    type FulfillmentMeta,
    type NormalizedCustomer,
    type ShopQuote,
} from "./shop-checkout.ts";
import type { MerchOrderEmail, MerchPaymentState } from "./shop-email-templates.ts";
import type { PrintfulOrderItem, PrintfulRetailCosts } from "./printful.ts";
import { SALES_TAX_LINE } from "./shop-order-lines.ts";
import { buildPayPalDirectUrl, directPayReturnUrls, PAYPAL_DIRECT_AWAITING_FLAG } from "./shop-paypal.ts";

export interface MerchOrderRow {
    order_number: string;
    customer_name: string;
    customer_email: string;
    customer_phone: string;
    shipping_street: string;
    shipping_city: string;
    shipping_state: string;
    shipping_zip: string;
    shipping_country: string;
    subtotal: number;
    total: number;
    status: "paid" | "pending";
}

export interface MerchOrderItemRow {
    order_id: string;
    product_name: string;
    variant_name: string;
    quantity: number;
    price: number;
}

export interface PrintfulDraftRequest {
    recipient: {
        name: string;
        address1: string;
        city: string;
        state_code?: string;
        zip: string;
        country_code: string;
        email?: string;
        phone?: string;
    };
    items: PrintfulOrderItem[];
    retailCosts?: PrintfulRetailCosts;
    externalId: string;
    shippingMethodId: string;
}

export interface OrderFlowDeps {
    /** must throw when the row can't be saved */
    insertOrder(row: MerchOrderRow): Promise<{ id: string }>;
    insertOrderItems(rows: MerchOrderItemRow[]): Promise<void>;
    /** best effort: drop a not-yet-paid order whose item lines couldn't be saved */
    removeOrder(orderId: string): Promise<void>;
    setPrintfulOrderId(orderId: string, printfulOrderId: number): Promise<void>;
    createPrintfulDraft(request: PrintfulDraftRequest): Promise<{ success: boolean; orderId?: number; error?: string }>;
    sendOwnerEmail(email: MerchOrderEmail): Promise<boolean>;
    sendCustomerEmail(email: MerchOrderEmail): Promise<boolean>;
    newOrderNumber(): string;
    now(): Date;
}

export type SettledPayment =
    | { kind: "paypal_completed"; captureId: string; paypalOrderId: string }
    | { kind: "paypal_pending"; captureId: string; paypalOrderId: string; reason: string }
    | { kind: "paypal_review"; captureId: string; paypalOrderId: string; reason: string }
    | { kind: "cashapp_claimed"; reference: string }
    /**
     * Not paid yet: the buyer is about to be sent to PayPal to pay `payTo` directly, with our
     * order number as the invoice. Saved as pending; Shadow marks it Paid once PayPal shows it.
     */
    | { kind: "paypal_direct"; payTo: string; siteOrigin: string };

export interface RecordMerchOrderParams {
    quote: ShopQuote;
    customer: NormalizedCustomer;
    payment: SettledPayment;
}

export interface RecordMerchOrderResult {
    orderNumber: string;
    paymentState: MerchPaymentState;
    printfulOrderId?: number;
    printfulError?: string;
    emailsSent: { owner: boolean; customer: boolean };
    /** Direct pay only: the PayPal link for exactly this order (invoice = orderNumber) */
    payUrl?: string;
}

function paymentStateFor(payment: SettledPayment): MerchPaymentState {
    switch (payment.kind) {
        case "paypal_completed":
            return "paid";
        case "paypal_pending":
            return "paypal_pending";
        case "paypal_review":
            return "paypal_review";
        case "cashapp_claimed":
            return "cashapp_unverified";
        case "paypal_direct":
            return "paypal_direct_awaiting";
    }
}

/** The PayPal Payments Standard link for a direct-pay merch order */
export function merchDirectPayUrl(
    quote: Pick<ShopQuote, "total">,
    orderNumber: string,
    payment: { payTo: string; siteOrigin: string }
): string {
    return buildPayPalDirectUrl({
        business: payment.payTo,
        itemName: `Loaf Wear merch order ${orderNumber}`,
        amount: quote.total,
        includesCharges: true,
        invoice: orderNumber,
        ...directPayReturnUrls(payment.siteOrigin, orderNumber),
    });
}

function paymentMethodLabel(payment: SettledPayment): FulfillmentMeta["method"] {
    if (payment.kind === "cashapp_claimed") return "Cash App";
    if (payment.kind === "paypal_direct") return "PayPal direct";
    return "PayPal";
}

interface DraftDetails {
    items: Array<{ syncVariantId: number; quantity: number; unitPrice?: number }>;
    shippingCost?: number;
    salesTax?: number;
}

// Keep prices in the same order as the pending PF variant IDs. Database rows
// have no guaranteed order, and the store's prices may change before payment.
function retailFlag(quote: ShopQuote): string {
    const cents = (value: number) => Math.round(value * 100);
    const prices = quote.items.map((item) => cents(item.unitPrice)).join(",");
    return `Retail USD ${cents(quote.shippingCost)} ${cents(quote.salesTax ?? 0)} ${prices}`;
}

export function deferredDraftDetails(
    items: NonNullable<FulfillmentMeta["printfulItems"]>,
    metadata: string,
    total: number
): DraftDetails {
    const match = metadata.match(/\[Retail USD (\d+) (\d+) (\d+(?:,\d+)*)\]/);
    if (!match) return { items }; // Legacy orders have no reliable variant-to-price mapping.
    const shipping = Number(match[1]);
    const tax = Number(match[2]);
    const prices = match[3].split(",").map(Number);
    if (prices.length !== items.length || prices.some((price) => !Number.isSafeInteger(price) || price <= 0)) return { items };
    const subtotal = items.reduce((sum, item, index) => sum + item.quantity * prices[index], 0);
    if (subtotal + shipping + tax !== Math.round(total * 100)) return { items };
    return {
        items: items.map((item, index) => ({ ...item, unitPrice: prices[index] / 100 })),
        shippingCost: shipping / 100,
        salesTax: tax / 100,
    };
}

export function printfulDraftRequest(
    quote: Pick<ShopQuote, "address" | "shippingMethodId"> & DraftDetails,
    customer: NormalizedCustomer,
    orderNumber: string
): PrintfulDraftRequest {
    return {
        recipient: {
            name: customer.name,
            address1: quote.address.street,
            city: quote.address.city,
            ...(quote.address.state ? { state_code: quote.address.state } : {}),
            zip: quote.address.zip,
            country_code: quote.address.country,
            email: customer.email,
            phone: customer.phone,
        },
        items: quote.items.map((i) => ({
            sync_variant_id: i.syncVariantId,
            quantity: i.quantity,
            ...(i.unitPrice !== undefined && { retail_price: i.unitPrice.toFixed(2) }),
        })),
        ...(quote.shippingCost !== undefined && {
            retailCosts: {
                currency: "USD",
                shipping: quote.shippingCost.toFixed(2),
                tax: (quote.salesTax ?? 0).toFixed(2),
            },
        }),
        externalId: orderNumber,
        shippingMethodId: quote.shippingMethodId,
    };
}

export function buildOrderEmail(params: {
    orderNumber: string;
    quote: ShopQuote;
    customer: NormalizedCustomer;
    payment: SettledPayment;
    printfulOrderId?: number;
    printfulError?: string;
    createdAt: string;
    paymentStateOverride?: MerchPaymentState;
    /** Direct pay: the PayPal link the buyer pays with */
    payUrl?: string;
}): MerchOrderEmail {
    const { quote, payment } = params;
    return {
        orderNumber: params.orderNumber,
        customer: params.customer,
        shipping: quote.address,
        items: quote.items.map((i) => ({
            name: i.name,
            variantName: i.variantName,
            quantity: i.quantity,
            price: i.unitPrice,
        })),
        subtotal: quote.subtotal,
        shippingCost: quote.shippingCost,
        salesTax: quote.salesTax ?? 0,
        shippingMethod: quote.shippingMethodName,
        total: quote.total,
        paymentMethod: payment.kind === "cashapp_claimed" ? "Cash App" : "PayPal",
        paymentReference:
            payment.kind === "cashapp_claimed"
                ? payment.reference
                : payment.kind === "paypal_direct"
                  ? params.orderNumber
                  : payment.captureId,
        paymentState: params.paymentStateOverride ?? paymentStateFor(payment),
        paymentNote: payment.kind === "paypal_pending" || payment.kind === "paypal_review" ? payment.reason : undefined,
        paypalOrderId: payment.kind === "cashapp_claimed" || payment.kind === "paypal_direct" ? undefined : payment.paypalOrderId,
        payTo: payment.kind === "paypal_direct" ? payment.payTo : undefined,
        payUrl: payment.kind === "paypal_direct" ? params.payUrl : undefined,
        printfulOrderId: params.printfulOrderId,
        printfulError: params.printfulError,
        createdAt: params.createdAt,
    };
}

export function formatOrderTimestamp(date: Date): string {
    return date.toLocaleString("en-US", {
        weekday: "long",
        year: "numeric",
        month: "long",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
        timeZoneName: "short",
        timeZone: "America/New_York",
    });
}

/**
 * Save a merch order. Only a COMPLETED PayPal capture is "paid" and gets a
 * Printful draft; Cash App claims, direct-pay PayPal orders (not paid yet) and
 * pending/odd PayPal captures are saved as "pending" with everything needed to
 * create the draft once Shadow marks the order Paid in the admin. If the Printful draft fails the order stays paid
 * and both the order record and the owner email say so loudly.
 *
 * Throws if the order row can't be saved; the caller decides what to tell the
 * buyer (for PayPal: money taken, so never "payment failed"). For an order that
 * isn't paid yet (direct-pay PayPal, Cash App claim) it also throws, after
 * removing the row, when the item lines can't be saved: without them the admin
 * has nothing to fulfil, so the buyer must not be sent to pay (or told it worked).
 */
export async function recordMerchOrder(
    params: RecordMerchOrderParams,
    deps: OrderFlowDeps
): Promise<RecordMerchOrderResult> {
    const { quote, customer, payment } = params;
    const orderNumber = deps.newOrderNumber();
    const paymentState = paymentStateFor(payment);
    const paid = paymentState === "paid";
    // Built before anything is saved, so a bad payee or amount stops the order cleanly.
    const payUrl = payment.kind === "paypal_direct" ? merchDirectPayUrl(quote, orderNumber, payment) : undefined;

    const order = await deps.insertOrder({
        order_number: orderNumber,
        customer_name: customer.name,
        customer_email: customer.email,
        customer_phone: customer.phone,
        shipping_street: quote.address.street,
        shipping_city: quote.address.city,
        shipping_state: quote.address.state,
        shipping_zip: quote.address.zip,
        shipping_country: quote.address.country,
        subtotal: quote.subtotal,
        total: quote.total,
        status: paid ? "paid" : "pending",
    });

    let printfulOrderId: number | undefined;
    let printfulError: string | undefined;
    if (paid) {
        const draft = await deps.createPrintfulDraft(printfulDraftRequest(quote, customer, orderNumber));
        if (draft.success && draft.orderId) {
            printfulOrderId = draft.orderId;
            await deps.setPrintfulOrderId(order.id, draft.orderId).catch(() => undefined);
        } else {
            printfulError = draft.error || "Printful draft failed";
        }
    }

    const flags: string[] = [];
    if (paymentState === "cashapp_unverified") flags.push("CASH APP UNVERIFIED");
    if (paymentState === "paypal_direct_awaiting") flags.push(PAYPAL_DIRECT_AWAITING_FLAG);
    if (payment.kind === "paypal_pending") flags.push(`PAYPAL PENDING ${payment.reason}`);
    if (payment.kind === "paypal_review") flags.push(`PAYPAL REVIEW ${payment.reason}`);
    if (paid && !printfulOrderId) flags.push("PRINTFUL DRAFT FAILED - CREATE BY HAND");
    if (!printfulOrderId) flags.push(retailFlag(quote));

    const meta: FulfillmentMeta = {
        method: paymentMethodLabel(payment),
        reference:
            payment.kind === "cashapp_claimed"
                ? payment.reference
                : payment.kind === "paypal_direct"
                  ? orderNumber
                  : payment.captureId,
        paypalOrderId: payment.kind === "cashapp_claimed" || payment.kind === "paypal_direct" ? undefined : payment.paypalOrderId,
        printfulOrderId,
        // Kept for every order without a draft so the admin "Paid" action can create it.
        printfulItems: printfulOrderId
            ? undefined
            : quote.items.map((i) => ({ syncVariantId: i.syncVariantId, quantity: i.quantity })),
        shippingMethodId: quote.shippingMethodId,
        flags,
    };

    try {
        const rows: MerchOrderItemRow[] = [
            ...quote.items.map((item) => ({
                order_id: order.id,
                product_name: item.name,
                variant_name: item.variantName,
                quantity: item.quantity,
                price: item.unitPrice,
            })),
            {
                order_id: order.id,
                product_name: `Shipping (${quote.shippingMethodName})`,
                variant_name: formatFulfillmentItemVariant(meta),
                quantity: 1,
                price: quote.shippingCost,
            },
        ];
        const salesTax = quote.salesTax ?? 0;
        if (salesTax > 0) {
            rows.push({
                order_id: order.id,
                product_name: SALES_TAX_LINE,
                variant_name: quote.address.state,
                quantity: 1,
                price: salesTax,
            });
        }
        await deps.insertOrderItems(rows);
    } catch (error) {
        console.error(`Order items for ${orderNumber} not saved:`, error instanceof Error ? error.message : error);
        // Nobody has been charged through us yet: drop the half-saved order and fail, so the
        // buyer isn't sent to PayPal (or told a Cash App order went through) for an order the
        // admin couldn't fulfil. A captured PayPal payment keeps its row: the emails below
        // still carry every item, and money already taken must never read as "failed".
        if (payment.kind === "paypal_direct" || payment.kind === "cashapp_claimed") {
            await deps.removeOrder(order.id).catch(() => undefined);
            throw error;
        }
    }

    const email = buildOrderEmail({
        orderNumber,
        quote,
        customer,
        payment,
        printfulOrderId,
        printfulError,
        createdAt: formatOrderTimestamp(deps.now()),
        payUrl,
    });
    const [owner, customerSent] = await Promise.all([
        deps.sendOwnerEmail(email).catch(() => false),
        deps.sendCustomerEmail(email).catch(() => false),
    ]);

    return { orderNumber, paymentState, printfulOrderId, printfulError, emailsSent: { owner, customer: customerSent }, payUrl };
}

export function generateOrderNumber(now: number = Date.now(), random: () => number = Math.random): string {
    const timestamp = now.toString(36).toUpperCase();
    const suffix = random().toString(36).substring(2, 6).toUpperCase().padEnd(4, "0");
    return `STG-${timestamp}-${suffix}`;
}
