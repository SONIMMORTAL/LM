/**
 * Direct-pay PayPal orders for digital products (the albums, God Is Good, the Audio Book), and
 * what happens when Shadow marks any order Paid in the admin.
 *
 * A direct-pay order is saved BEFORE the buyer goes to PayPal: status "pending", a metadata line
 * saying it's awaiting a PayPal payment, and the server's own price. Nothing is delivered until
 * Shadow sees the payment in PayPal and marks the order Paid; that one transition then does the
 * same fulfilment the automatic flows do (album: the download-link email; release: the NEW SALE
 * email so Shadow can send the files; merch: the Printful draft), exactly once.
 *
 * Pure orchestration: the database, the mailer and Printful are passed in, so tests stub them.
 */
import { ALBUMS } from "./albums.ts";
import { chargeFor, releaseById, type ReleaseProduct } from "./releases.ts";
import { cleanText, isValidEmail } from "./shop-address.ts";
import type { DigitalDirectOrderEmail } from "./shop-email-templates.ts";
import { formatOrderTimestamp, type MerchOrderItemRow, type MerchOrderRow } from "./shop-order-flow.ts";
import {
    buildPayPalDirectUrl,
    digitalProductTag,
    directPayReturnUrls,
    markedPaidVariant,
    parseDigitalProductTag,
    PAYPAL_DIRECT_AWAITING_FLAG,
    PAYPAL_DIRECT_MARKED_PAID_FLAG,
    type DigitalProductKind,
} from "./shop-paypal.ts";

export interface DigitalProduct {
    kind: DigitalProductKind;
    /** album slug or release id */
    id: string;
    name: string;
    label: string;
    /** what the buyer pays, from the server's price list */
    amount: number;
    /** what happens once Shadow confirms the payment, for the buyer */
    deliverable: string;
    /** kept in the order's address field so the admin list reads right */
    fulfilmentNote: string;
}

function albumBySlugOrName(id: unknown, name: unknown) {
    if (typeof id === "string" && Object.hasOwn(ALBUMS, id)) return ALBUMS[id];
    const wanted = cleanText(name).toLowerCase();
    if (!wanted) return undefined;
    return Object.values(ALBUMS).find((album) => album.name.toLowerCase() === wanted) ?? ALBUMS[wanted.replace(/\s+/g, "-")];
}

/**
 * What's being bought and for how much, decided on the server: albums at their listed price,
 * releases through chargeFor (name-your-price from the floor up, or the fixed price).
 */
export function resolveDigitalProduct(input: {
    product?: unknown;
    albumSlug?: unknown;
    albumName?: unknown;
    releaseId?: unknown;
    amount?: unknown;
}): DigitalProduct | { error: string } {
    if (input.product === "album") {
        const album = albumBySlugOrName(input.albumSlug, input.albumName);
        if (!album) return { error: "Unknown album" };
        return {
            kind: "album",
            id: album.id,
            name: album.name,
            label: "Digital Album",
            amount: album.price,
            deliverable: "you'll get your download link by email",
            fulfilmentNote: "Digital — download link by email",
        };
    }
    if (input.product === "release") {
        const release = releaseById(input.releaseId);
        if (!release) return { error: "Unknown release" };
        const charge = chargeFor(release, input.amount);
        if ("error" in charge) return { error: charge.error };
        return {
            kind: "release",
            id: release.id,
            name: release.name,
            label: release.kind,
            amount: charge.amount,
            deliverable: `Shadow will email you ${release.deliverable}`,
            fulfilmentNote: "Digital — send files by email",
        };
    }
    return { error: "Unknown product" };
}

/** Buyer name and email for a digital order. The album checkout only asks for an email. */
export function normalizeDigitalBuyer(
    input: { name?: unknown; email?: unknown },
    options: { requireName: boolean }
): { name: string; email: string } | { error: string; field: "name" | "email" } {
    const email = cleanText(input.email).toLowerCase();
    if (!email || email.length > 254 || !isValidEmail(email)) {
        return { error: "Enter a valid email so we can reach you", field: "email" };
    }
    const name = cleanText(input.name).slice(0, 120);
    if (name.length < 2) {
        if (options.requireName) return { error: "Enter your name", field: "name" };
        return { name: email, email };
    }
    return { name, email };
}

/** "Loudest Loaf (Digital Album) - order DL-..." as the buyer sees it on PayPal */
export function digitalItemName(product: Pick<DigitalProduct, "name" | "label">, orderNumber: string): string {
    return `${product.name} (${product.label}) - order ${orderNumber}`;
}

/** The order's one item line, carrying everything the admin needs to fulfil it later */
export function digitalOrderVariant(product: Pick<DigitalProduct, "kind" | "id" | "label">, orderNumber: string): string {
    return [
        product.label,
        `PayPal direct: ${orderNumber}`,
        digitalProductTag(product.kind, product.id),
        `[${PAYPAL_DIRECT_AWAITING_FLAG}]`,
    ].join(" · ");
}

export interface DigitalOrderDeps {
    /** must throw when the row can't be saved */
    insertOrder(row: MerchOrderRow): Promise<{ id: string }>;
    /** must throw when the rows can't be saved */
    insertOrderItems(rows: MerchOrderItemRow[]): Promise<void>;
    /** best effort: drop an order whose item line couldn't be saved */
    removeOrder(orderId: string): Promise<void>;
    sendOwnerEmail(email: DigitalDirectOrderEmail): Promise<boolean>;
    sendCustomerEmail(email: DigitalDirectOrderEmail): Promise<boolean>;
    newOrderNumber(): string;
    now(): Date;
}

export interface DigitalDirectOrderResult {
    orderNumber: string;
    amount: number;
    payUrl: string;
    itemName: string;
    emailsSent: { owner: boolean; customer: boolean };
}

/**
 * Save a digital order as awaiting a direct PayPal payment and email both sides. Throws if the
 * order can't be saved, so the buyer is never sent to pay for an order that doesn't exist.
 */
export async function recordDigitalDirectOrder(
    params: {
        product: DigitalProduct;
        buyer: { name: string; email: string };
        payTo: string;
        siteOrigin: string;
        adminUrl?: string;
    },
    deps: DigitalOrderDeps
): Promise<DigitalDirectOrderResult> {
    const { product, buyer } = params;
    const orderNumber = deps.newOrderNumber();
    const itemName = digitalItemName(product, orderNumber);
    // Built first: a bad payee or amount stops here, before anything is saved.
    const payUrl = buildPayPalDirectUrl({
        business: params.payTo,
        itemName,
        amount: product.amount,
        invoice: orderNumber,
        ...directPayReturnUrls(params.siteOrigin, orderNumber),
    });

    const order = await deps.insertOrder({
        order_number: orderNumber,
        customer_name: buyer.name,
        customer_email: buyer.email,
        customer_phone: "",
        shipping_street: product.fulfilmentNote,
        shipping_city: "",
        shipping_state: "",
        shipping_zip: "",
        shipping_country: "",
        subtotal: product.amount,
        total: product.amount,
        status: "pending",
    });

    try {
        await deps.insertOrderItems([
            {
                order_id: order.id,
                product_name: product.name,
                variant_name: digitalOrderVariant(product, orderNumber),
                quantity: 1,
                price: product.amount,
            },
        ]);
    } catch (error) {
        await deps.removeOrder(order.id).catch(() => undefined);
        throw error;
    }

    const email: DigitalDirectOrderEmail = {
        orderNumber,
        customer: buyer,
        productName: product.name,
        productLabel: product.label,
        kind: product.kind,
        amount: product.amount,
        payTo: params.payTo,
        payUrl,
        deliverable: product.deliverable,
        createdAt: formatOrderTimestamp(deps.now()),
        adminUrl: params.adminUrl,
    };
    const [owner, customer] = await Promise.all([
        deps.sendOwnerEmail(email).catch(() => false),
        deps.sendCustomerEmail(email).catch(() => false),
    ]);

    return { orderNumber, amount: product.amount, payUrl, itemName, emailsSent: { owner, customer } };
}

// ---------------------------------------------------------------------------
// Admin: the order was marked Paid
// ---------------------------------------------------------------------------

export interface PaidOrder {
    id: string;
    order_number: string;
    customer_name: string;
    customer_email: string;
    total: number | string;
}

export interface PaidOrderItem {
    id: string;
    variant_name: string | null;
}

export interface FulfilDeps {
    /**
     * Compare-and-swap on one item line: set variant_name from `from` to `to` only if it still
     * reads `from`. True only for the call that changed it, so delivery runs once.
     */
    swapItemVariant(itemId: string, from: string, to: string): Promise<boolean>;
    deliverAlbum(input: {
        orderNumber: string;
        albumSlug: string;
        albumName: string;
        email: string;
        amount: number;
    }): Promise<{ sent: boolean; downloadLink: string }>;
    announceRelease(input: {
        release: ReleaseProduct;
        buyerName: string;
        buyerEmail: string;
        amount: number;
        reference: string;
    }): Promise<{ notified: boolean }>;
    /** Merch: create the Printful draft from the saved order if it has none yet */
    createMerchDraft(orderId: string): Promise<{ created: boolean; printfulOrderId?: number; error?: string }>;
}

export interface FulfilOutcome {
    message: string;
    warning?: string;
    printfulOrderId?: number;
}

/**
 * Run the fulfilment an order is waiting for, now that Shadow has marked it Paid. Returns null
 * when there's nothing to do (the caller then just confirms the status change).
 */
export async function fulfilOrderMarkedPaid(
    order: PaidOrder,
    items: PaidOrderItem[],
    deps: FulfilDeps
): Promise<FulfilOutcome | null> {
    const line = items.find((item) => parseDigitalProductTag(item.variant_name));
    if (!line) {
        const draft = await deps.createMerchDraft(order.id);
        if (draft.created) {
            return {
                message: `Order marked paid. Printful draft #${draft.printfulOrderId} created: confirm it in Printful.`,
                printfulOrderId: draft.printfulOrderId,
            };
        }
        if (draft.error) {
            return {
                message: `Order marked paid, but no Printful draft was made: ${draft.error}.`,
                warning: draft.error,
            };
        }
        return null;
    }

    const variant = line.variant_name || "";
    const product = parseDigitalProductTag(variant)!;
    if (!variant.includes(`[${PAYPAL_DIRECT_AWAITING_FLAG}]`)) {
        return variant.includes(`[${PAYPAL_DIRECT_MARKED_PAID_FLAG}]`)
            ? { message: "Order marked paid. Its delivery already went out the first time it was marked paid." }
            : null;
    }

    const paidVariant = markedPaidVariant(variant);
    if (!(await deps.swapItemVariant(line.id, variant, paidVariant))) {
        return { message: "Order marked paid. Its delivery is already being sent." };
    }
    // Put the "awaiting" flag back so marking the order Paid again retries the delivery.
    const unclaim = () => deps.swapItemVariant(line.id, paidVariant, variant).catch(() => false);
    const amount = Number(order.total);
    const retry = "Set the order back to Pending and then Paid to try again.";

    if (product.kind === "album") {
        const album = ALBUMS[product.id];
        if (!album) {
            await unclaim();
            return { message: `Order marked paid, but album "${product.id}" isn't in the store anymore. Send the files by hand.`, warning: "unknown album" };
        }
        try {
            const { sent, downloadLink } = await deps.deliverAlbum({
                orderNumber: order.order_number,
                albumSlug: album.id,
                albumName: album.name,
                email: order.customer_email,
                amount,
            });
            if (!sent) {
                await unclaim();
                return {
                    message: `Order marked paid, but the download email to ${order.customer_email} didn't send. ${retry} Or send this link by hand: ${downloadLink}`,
                    warning: "download email failed",
                };
            }
            return { message: `Order marked paid. Download link emailed to ${order.customer_email}.` };
        } catch (error) {
            await unclaim();
            return {
                message: `Order marked paid, but the download email failed (${error instanceof Error ? error.message : "error"}). ${retry}`,
                warning: "download email failed",
            };
        }
    }

    const sold = releaseById(product.id);
    if (!sold) {
        await unclaim();
        return { message: `Order marked paid, but release "${product.id}" is unknown. Send the files by hand.`, warning: "unknown release" };
    }
    try {
        const { notified } = await deps.announceRelease({
            release: sold,
            buyerName: order.customer_name,
            buyerEmail: order.customer_email,
            amount,
            reference: `${order.order_number} (direct PayPal, marked paid in Admin)`,
        });
        if (!notified) {
            await unclaim();
            return {
                message: `Order marked paid, but the NEW SALE email didn't send. ${retry} Or email ${sold.deliverable} to ${order.customer_email} by hand.`,
                warning: "sale email failed",
            };
        }
        return { message: `Order marked paid. NEW SALE email sent: reply to ${order.customer_email} with ${sold.deliverable}.` };
    } catch (error) {
        await unclaim();
        return {
            message: `Order marked paid, but the NEW SALE email failed (${error instanceof Error ? error.message : "error"}). ${retry}`,
            warning: "sale email failed",
        };
    }
}
