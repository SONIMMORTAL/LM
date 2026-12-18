/**
 * HTML for merch order emails. Pure (no network) so tests can check that every
 * customer-supplied value is escaped and that the payment banner is driven only
 * by the server's payment state, never by text the buyer typed.
 */
import { escapeHtml } from "./shop-checkout.ts";

export type MerchPaymentState =
    | "paid"
    | "cashapp_unverified"
    | "paypal_pending"
    | "paypal_review"
    | "paypal_direct_awaiting"
    | "unrecorded";

export interface MerchOrderEmail {
    orderNumber: string;
    customer: { name: string; email: string; phone: string };
    shipping: { street: string; city: string; state: string; zip: string; country: string };
    items: Array<{ name: string; variantName: string; quantity: number; price: number }>;
    subtotal: number;
    shippingCost: number;
    salesTax?: number;
    shippingMethod: string;
    total: number;
    paymentMethod: "PayPal" | "Cash App";
    paymentReference: string;
    paymentState: MerchPaymentState;
    /** server-generated detail, e.g. PayPal's pending reason */
    paymentNote?: string;
    paypalOrderId?: string;
    printfulOrderId?: number;
    printfulError?: string;
    createdAt: string;
    /** Direct pay: the PayPal account the buyer was sent to pay */
    payTo?: string;
    /** Direct pay: the PayPal link for exactly this order */
    payUrl?: string;
}

const money = (n: number) => `$${n.toFixed(2)}`;

function banner(color: "green" | "amber" | "red", title: string, body: string): string {
    const palette = {
        green: "background: #143623; border: 1px solid #22c55e; color: #bbf7d0;",
        amber: "background: #451a03; border: 1px solid #f59e0b; color: #fde68a;",
        red: "background: #450a0a; border: 1px solid #ef4444; color: #fecaca;",
    }[color];
    return `<div style="margin: 20px 30px 0; padding: 14px 18px; border-radius: 8px; ${palette} font-size: 14px; line-height: 1.5;">
                <strong>${title}</strong><br/>${body}
           </div>`;
}

function ownerBanners(order: MerchOrderEmail): string {
    const ref = `<code>${escapeHtml(order.paymentReference || "n/a")}</code>`;
    const total = `<strong>${money(order.total)}</strong>`;
    const note = order.paymentNote ? ` (${escapeHtml(order.paymentNote)})` : "";
    const out: string[] = [];

    switch (order.paymentState) {
        case "paid":
            out.push(banner("green", "PAYMENT CONFIRMED (PayPal)", `${total} captured · PayPal ref ${ref}`));
            if (order.printfulOrderId) {
                out.push(banner("green", `PRINTFUL DRAFT #${order.printfulOrderId}`, "Review it in Printful and confirm it to start production."));
            } else {
                out.push(
                    banner(
                        "red",
                        "PRINTFUL DRAFT FAILED: ORDER NOT SENT TO PRINTFUL",
                        `The buyer has paid. Create this order in Printful by hand.${order.printfulError ? ` Printful said: ${escapeHtml(order.printfulError)}` : ""}`
                    )
                );
            }
            break;
        case "cashapp_unverified":
            out.push(
                banner(
                    "amber",
                    "CASH APP: NOT VERIFIED. CHECK BEFORE FULFILLING",
                    `Check that ${total} arrived in Cash App. The buyer says it came from ${ref}. No Printful order exists yet: once the money is there, set this order to <strong>Paid</strong> in Admin &rarr; Orders and the Printful draft is created.`
                )
            );
            break;
        case "paypal_pending":
            out.push(
                banner(
                    "amber",
                    `PAYPAL PAYMENT PENDING${note}`,
                    `PayPal has not released ${total} yet (ref ${ref}). Don't fulfil. When PayPal shows the payment completed, set this order to <strong>Paid</strong> in Admin &rarr; Orders to create the Printful draft.`
                )
            );
            break;
        case "paypal_direct_awaiting":
            out.push(
                banner(
                    "amber",
                    "AWAITING PAYPAL PAYMENT: NOT PAID YET",
                    `The buyer was sent to PayPal to pay ${total} to <strong>${escapeHtml(order.payTo || "your PayPal")}</strong> with invoice ${ref}. Don't fulfil yet. In PayPal, find a completed payment of ${total} with that invoice; then set this order to <strong>Paid</strong> in Admin &rarr; Orders and the Printful draft is created.`
                )
            );
            break;
        case "paypal_review":
            out.push(
                banner(
                    "red",
                    `PAYPAL PAYMENT NEEDS REVIEW${note}`,
                    `Money was captured (ref ${ref}) but it didn't match the quote. Check PayPal before doing anything. No Printful draft was created.`
                )
            );
            break;
        case "unrecorded":
            out.push(
                banner(
                    "red",
                    "PAID BUT NOT SAVED",
                    `PayPal captured ${total} (ref ${ref}) but the order could not be saved to the database or sent to Printful. Everything needed is in this email: create the Printful order by hand and reply to the buyer.`
                )
            );
            break;
    }
    return out.join("\n");
}

function itemRows(order: MerchOrderEmail): string {
    return order.items
        .map(
            (item) => `
            <tr>
                <td style="padding: 12px; border-bottom: 1px solid #333;">
                    <strong>${escapeHtml(item.name)}</strong><br/>
                    <span style="color: #888;">${escapeHtml(item.variantName)}</span>
                </td>
                <td style="padding: 12px; border-bottom: 1px solid #333; text-align: center;">${item.quantity}</td>
                <td style="padding: 12px; border-bottom: 1px solid #333; text-align: right;">${money(item.price * item.quantity)}</td>
            </tr>`
        )
        .join("");
}

function totalsRows(order: MerchOrderEmail, color: string): string {
    return `
                        <tr>
                            <td colspan="2" style="padding: 10px 12px; text-align: right; color: ${color};">Subtotal:</td>
                            <td style="padding: 10px 12px; text-align: right; color: ${color};">${money(order.subtotal)}</td>
                        </tr>
                        <tr>
                            <td colspan="2" style="padding: 10px 12px; text-align: right; color: ${color};">Shipping (${escapeHtml(order.shippingMethod || "Standard")}):</td>
                            <td style="padding: 10px 12px; text-align: right; color: ${color};">${money(order.shippingCost)}</td>
                        </tr>
                        <tr>
                            <td colspan="2" style="padding: 10px 12px; text-align: right; color: ${color};">Sales tax:</td>
                            <td style="padding: 10px 12px; text-align: right; color: ${color};">${money(order.salesTax ?? 0)}</td>
                        </tr>
                        <tr>
                            <td colspan="2" style="padding: 15px 12px; text-align: right; font-weight: bold; font-size: 18px;">TOTAL:</td>
                            <td style="padding: 15px 12px; text-align: right; font-weight: bold; font-size: 18px; color: #86efac;">${money(order.total)}</td>
                        </tr>`;
}

function addressBlock(order: MerchOrderEmail): string {
    const s = order.shipping;
    return `${escapeHtml(s.street)}<br/>
                    ${escapeHtml(s.city)}${s.state ? `, ${escapeHtml(s.state)}` : ""}${s.zip ? ` ${escapeHtml(s.zip)}` : ""}<br/>
                    ${escapeHtml(s.country)}`;
}

/** The "Pay $X on PayPal" button for a direct-pay order (the link is built by the server) */
function payButton(payUrl: string, total: number, payTo?: string): string {
    return `<div style="margin: 24px 0 0;">
                    <a href="${escapeHtml(payUrl)}" style="display: inline-block; background: #ffc439; color: #111; padding: 15px 36px; text-decoration: none; border-radius: 8px; font-weight: bold; letter-spacing: 0.5px;">Pay ${money(total)} on PayPal &rarr;</a>
                    <p style="margin: 10px 0 0; font-size: 12px; color: #888;">Sign in to your own PayPal and pay ${payTo ? escapeHtml(payTo) : "Shadow"} directly. Already paid? You're all set: Shadow will confirm it.</p>
                </div>`;
}

function oneLine(value: string): string {
    return value.replace(/[\r\n]+/g, " ").trim().slice(0, 120);
}

export function ownerEmailSubject(order: MerchOrderEmail): string {
    const prefix = {
        paid: order.printfulOrderId ? "New Order" : "PAID - PRINTFUL FAILED",
        cashapp_unverified: "Cash App order (unverified)",
        paypal_pending: "PayPal payment PENDING",
        paypal_review: "PayPal payment NEEDS REVIEW",
        paypal_direct_awaiting: "New order awaiting PayPal payment",
        unrecorded: "PAID BUT NOT SAVED",
    }[order.paymentState];
    return oneLine(`${prefix}: ${order.orderNumber} - ${order.customer.name}`);
}

export function buildOwnerOrderEmailHtml(order: MerchOrderEmail): string {
    const email = escapeHtml(order.customer.email);
    return `
    <!DOCTYPE html>
    <html>
    <head>
        <meta charset="utf-8">
        <title>New Order - ${escapeHtml(order.orderNumber)}</title>
    </head>
    <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #111; color: #fff; padding: 40px; margin: 0;">
        <div style="max-width: 600px; margin: 0 auto; background: #1a1a1a; border-radius: 12px; overflow: hidden;">
            <div style="background: linear-gradient(135deg, #365332 0%, #141714 100%); padding: 30px; text-align: center;">
                <h1 style="margin: 0; font-size: 24px; letter-spacing: 2px;">NEW MERCH ORDER</h1>
                <p style="margin: 10px 0 0; font-size: 18px; opacity: 0.9;">${escapeHtml(order.orderNumber)}</p>
            </div>
            ${ownerBanners(order)}

            <div style="padding: 30px;">
                <h2 style="margin: 0 0 15px; font-size: 16px; color: #86efac; text-transform: uppercase; letter-spacing: 1px;">Customer Details</h2>
                <p style="margin: 0 0 8px;"><strong>Name:</strong> ${escapeHtml(order.customer.name)}</p>
                <p style="margin: 0 0 8px;"><strong>Email:</strong> <a href="mailto:${email}" style="color: #86efac;">${email}</a></p>
                <p style="margin: 0 0 8px;"><strong>Phone:</strong> ${escapeHtml(order.customer.phone)}</p>
                <p style="margin: 0;"><strong>Payment:</strong> ${escapeHtml(order.paymentMethod)} &middot; <code>${escapeHtml(order.paymentReference || "n/a")}</code>${order.paypalOrderId ? ` &middot; PayPal order <code>${escapeHtml(order.paypalOrderId)}</code>` : ""}</p>
            </div>

            <div style="padding: 0 30px 30px;">
                <h2 style="margin: 0 0 15px; font-size: 16px; color: #86efac; text-transform: uppercase; letter-spacing: 1px;">Shipping Address</h2>
                <p style="margin: 0; line-height: 1.6;">
                    ${addressBlock(order)}
                </p>
            </div>

            <div style="padding: 0 30px 30px;">
                <h2 style="margin: 0 0 15px; font-size: 16px; color: #86efac; text-transform: uppercase; letter-spacing: 1px;">Order Items</h2>
                <table style="width: 100%; border-collapse: collapse;">
                    <thead>
                        <tr style="border-bottom: 2px solid #365332;">
                            <th style="padding: 12px; text-align: left;">Item</th>
                            <th style="padding: 12px; text-align: center;">Qty</th>
                            <th style="padding: 12px; text-align: right;">Price</th>
                        </tr>
                    </thead>
                    <tbody>${itemRows(order)}
                    </tbody>
                    <tfoot>${totalsRows(order, "#bbb")}
                    </tfoot>
                </table>
            </div>

            <div style="padding: 0 30px 30px; text-align: center;">
                <a href="${order.printfulOrderId ? `https://www.printful.com/dashboard?order_id=${order.printfulOrderId}` : "https://www.printful.com/dashboard/orders"}"
                   style="display: inline-block; background: #365332; color: white; padding: 15px 40px; text-decoration: none; border-radius: 8px; font-weight: bold; text-transform: uppercase; letter-spacing: 1px;">
                    Open Printful &rarr;
                </a>
            </div>

            <div style="background: #111; padding: 20px; text-align: center; color: #666; font-size: 12px;">
                Order placed: ${escapeHtml(order.createdAt)}
            </div>
        </div>
    </body>
    </html>
    `;
}

export function customerEmailSubject(order: MerchOrderEmail): string {
    if (order.paymentState === "paypal_direct_awaiting") {
        return oneLine(`Order received - complete your PayPal payment: ${order.orderNumber}`);
    }
    return oneLine(
        order.paymentState === "paid"
            ? `Order Confirmed: ${order.orderNumber} - Shadow The Great`
            : `Order Received: ${order.orderNumber} - Shadow The Great`
    );
}

function customerMessage(order: MerchOrderEmail): string {
    switch (order.paymentState) {
        case "paid":
            return "Your payment is confirmed and your order is being prepared.";
        case "cashapp_unverified":
            return "We received your Cash App order and will start on it as soon as the payment is verified.";
        case "paypal_pending":
            return "PayPal is still processing your payment. We'll start on your order as soon as PayPal releases it.";
        case "paypal_direct_awaiting":
            return `Your order is saved. To complete it, pay ${money(order.total)} on PayPal with the button below (use order ${escapeHtml(order.orderNumber)} as the reference). Shadow confirms PayPal payments by hand; once he sees yours, your order goes into production.`;
        default:
            return "We received your payment and will email you shortly to confirm your order.";
    }
}

export function buildCustomerOrderEmailHtml(order: MerchOrderEmail): string {
    const firstName = order.customer.name.split(" ")[0] || order.customer.name;
    return `
    <!DOCTYPE html>
    <html>
    <head>
        <meta charset="utf-8">
        <title>Order ${escapeHtml(order.orderNumber)}</title>
    </head>
    <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #111; color: #fff; padding: 40px; margin: 0;">
        <div style="max-width: 600px; margin: 0 auto; background: #1a1a1a; border-radius: 12px; overflow: hidden;">
            <div style="background: linear-gradient(135deg, #365332 0%, #141714 100%); padding: 30px; text-align: center;">
                <h1 style="margin: 0; font-size: 28px; letter-spacing: 2px;">LOAF WEAR</h1>
                <p style="margin: 10px 0 0; font-size: 14px; opacity: 0.9; letter-spacing: 3px;">OFFICIAL MERCH</p>
            </div>

            <div style="padding: 30px; text-align: center;">
                <h2 style="margin: 0 0 10px; font-size: 24px;">Thank You, ${escapeHtml(firstName)}!</h2>
                <p style="margin: 0; color: #aaa;">${customerMessage(order)}</p>
                <p style="margin: 20px 0 0; padding: 15px 25px; background: #222; display: inline-block; border-radius: 8px;">
                    Order #: <strong style="color: #86efac;">${escapeHtml(order.orderNumber)}</strong>
                </p>${order.paymentState === "paypal_direct_awaiting" && order.payUrl ? `
                ${payButton(order.payUrl, order.total, order.payTo)}` : ""}
            </div>

            <div style="padding: 0 30px 30px;">
                <h3 style="margin: 0 0 15px; font-size: 14px; color: #86efac; text-transform: uppercase; letter-spacing: 1px;">Your Items</h3>
                <table style="width: 100%; border-collapse: collapse;">
                    <tbody>${itemRows(order)}
                    </tbody>
                    <tfoot>${totalsRows(order, "#aaa")}
                    </tfoot>
                </table>
            </div>

            <div style="padding: 0 30px 30px;">
                <h3 style="margin: 0 0 15px; font-size: 14px; color: #dc2626; text-transform: uppercase; letter-spacing: 1px;">Shipping To</h3>
                <p style="margin: 0; line-height: 1.6; color: #ccc;">
                    ${addressBlock(order)}
                </p>
            </div>

            <div style="background: #111; padding: 20px; text-align: center; color: #666; font-size: 12px;">
                <p style="margin: 0 0 10px;">Questions? Reply to this email.</p>
                <p style="margin: 0;">&copy; Shadow The Great. All rights reserved.</p>
            </div>
        </div>
    </body>
    </html>
    `;
}

// ---------------------------------------------------------------------------
// Digital (album / release) orders awaiting a direct PayPal payment
// ---------------------------------------------------------------------------

export interface DigitalDirectOrderEmail {
    orderNumber: string;
    customer: { name: string; email: string };
    productName: string;
    /** "Digital Album" / "Audio Book" */
    productLabel: string;
    kind: "album" | "release";
    amount: number;
    payTo: string;
    payUrl: string;
    /** what the buyer gets once Shadow confirms the payment */
    deliverable: string;
    createdAt: string;
    /** Admin → Orders, for the owner email */
    adminUrl?: string;
}

function digitalShell(title: string, body: string): string {
    return `
    <!DOCTYPE html>
    <html>
    <head>
        <meta charset="utf-8">
        <title>${title}</title>
    </head>
    <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #111; color: #fff; padding: 40px; margin: 0;">
        <div style="max-width: 600px; margin: 0 auto; background: #1a1a1a; border-radius: 12px; overflow: hidden;">
            ${body}
            <div style="background: #111; padding: 20px; text-align: center; color: #666; font-size: 12px;">
                <p style="margin: 0;">&copy; Loaf Records. Questions? Reply to this email.</p>
            </div>
        </div>
    </body>
    </html>
    `;
}

/** Owner: "New order awaiting PayPal payment" (nothing to send until the money shows in PayPal) */
export function buildDigitalAwaitingOwnerEmail(order: DigitalDirectOrderEmail): { subject: string; html: string; text: string } {
    const total = money(order.amount);
    const onPaid =
        order.kind === "album"
            ? "the buyer is emailed their download link automatically"
            : "you get the NEW SALE email with a one-tap reply to send the files";
    const subject = oneLine(`New order awaiting PayPal payment: ${order.orderNumber} - ${order.productName} ${total}`);
    const text = [
        "NEW ORDER - AWAITING PAYPAL PAYMENT (NOT PAID YET)",
        "",
        `${order.productName} (${order.productLabel}) - ${total}`,
        `Order / PayPal invoice: ${order.orderNumber}`,
        `Buyer: ${order.customer.name} <${order.customer.email}>`,
        "",
        `The buyer was sent to PayPal to pay ${total} to ${order.payTo} with invoice ${order.orderNumber}.`,
        `Don't send anything yet. When PayPal shows a completed payment of ${total} with that invoice, set the order to Paid in Admin -> Orders: ${onPaid}.`,
        ...(order.adminUrl ? [`Admin: ${order.adminUrl}`] : []),
    ].join("\n");

    const html = digitalShell(
        `Awaiting PayPal payment - ${escapeHtml(order.orderNumber)}`,
        `<div style="background: linear-gradient(135deg, #365332 0%, #141714 100%); padding: 30px; text-align: center;">
                <h1 style="margin: 0; font-size: 22px; letter-spacing: 2px;">NEW ORDER: AWAITING PAYPAL PAYMENT</h1>
                <p style="margin: 10px 0 0; font-size: 18px; opacity: 0.9;">${escapeHtml(order.orderNumber)}</p>
            </div>
            ${banner(
                "amber",
                "NOT PAID YET",
                `The buyer was sent to PayPal to pay <strong>${total}</strong> to <strong>${escapeHtml(order.payTo)}</strong> with invoice <code>${escapeHtml(order.orderNumber)}</code>. Don't send anything yet. When PayPal shows a completed payment of ${total} with that invoice, set this order to <strong>Paid</strong> in Admin &rarr; Orders: ${onPaid}.`
            )}
            <div style="padding: 30px;">
                <p style="margin: 0 0 8px;"><strong>${escapeHtml(order.productName)}</strong> &middot; ${escapeHtml(order.productLabel)} &middot; ${total}</p>
                <p style="margin: 0 0 8px;"><strong>Buyer:</strong> ${escapeHtml(order.customer.name)}</p>
                <p style="margin: 0 0 8px;"><strong>Email:</strong> <a href="mailto:${escapeHtml(order.customer.email)}" style="color: #86efac;">${escapeHtml(order.customer.email)}</a></p>
                <p style="margin: 0;"><strong>Placed:</strong> ${escapeHtml(order.createdAt)}</p>
            </div>${order.adminUrl ? `
            <div style="padding: 0 30px 30px; text-align: center;">
                <a href="${escapeHtml(order.adminUrl)}" style="display: inline-block; background: #365332; color: white; padding: 15px 40px; text-decoration: none; border-radius: 8px; font-weight: bold; text-transform: uppercase; letter-spacing: 1px;">Open Admin &rarr; Orders</a>
            </div>` : ""}`
    );
    return { subject, html, text };
}

/** Buyer: "Order received - complete your PayPal payment" with the pay link */
export function buildDigitalAwaitingCustomerEmail(order: DigitalDirectOrderEmail): { subject: string; html: string; text: string } {
    const total = money(order.amount);
    const firstName = order.customer.name.split(" ")[0] || order.customer.name;
    const subject = oneLine(`Order received - complete your PayPal payment: ${order.orderNumber}`);
    const text = [
        `Hey ${firstName},`,
        "",
        `Your order for ${order.productName} (${total}) is saved as ${order.orderNumber}.`,
        `To complete it, pay ${total} on PayPal: ${order.payUrl}`,
        "",
        `Shadow confirms PayPal payments by hand. Once he sees yours, ${order.deliverable}.`,
        "",
        "Loaf Records",
    ].join("\n");

    const html = digitalShell(
        `Complete your PayPal payment - ${escapeHtml(order.orderNumber)}`,
        `<div style="background: linear-gradient(135deg, #365332 0%, #141714 100%); padding: 30px; text-align: center;">
                <h1 style="margin: 0; font-size: 26px; letter-spacing: 2px;">LOAF RECORDS</h1>
                <p style="margin: 10px 0 0; font-size: 14px; opacity: 0.9; letter-spacing: 3px;">ORDER RECEIVED</p>
            </div>
            <div style="padding: 30px; text-align: center;">
                <h2 style="margin: 0 0 10px; font-size: 22px;">Thanks, ${escapeHtml(firstName)}!</h2>
                <p style="margin: 0; color: #aaa;">Your order for <strong style="color: #fff;">${escapeHtml(order.productName)}</strong> (${escapeHtml(order.productLabel)}, ${total}) is saved. To complete it, pay on PayPal.</p>
                <p style="margin: 20px 0 0; padding: 15px 25px; background: #222; display: inline-block; border-radius: 8px;">
                    Order #: <strong style="color: #86efac;">${escapeHtml(order.orderNumber)}</strong>
                </p>
                ${payButton(order.payUrl, order.amount, order.payTo)}
                <p style="margin: 24px 0 0; color: #aaa; line-height: 1.6;">Shadow confirms PayPal payments by hand. Once he sees yours, ${escapeHtml(order.deliverable)}.</p>
            </div>`
    );
    return { subject, html, text };
}
