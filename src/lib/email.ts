import "server-only";

// Email utility using Resend for order notifications
// Sign up at resend.com and add RESEND_API_KEY to .env.local
//
// Server-only module (it was "use server", which would have turned every export
// into a Server Action callable from the browser if a client ever imported it).
// Every customer-supplied value is HTML-escaped before it goes into a template.

import { escapeHtml } from "./shop-checkout.ts";
import {
    buildCustomerOrderEmailHtml,
    buildDigitalAwaitingCustomerEmail,
    buildDigitalAwaitingOwnerEmail,
    buildOwnerOrderEmailHtml,
    customerEmailSubject,
    ownerEmailSubject,
    type DigitalDirectOrderEmail,
    type MerchOrderEmail,
} from "./shop-email-templates.ts";

export type { DigitalDirectOrderEmail, MerchOrderEmail } from "./shop-email-templates.ts";

const RESEND_API_KEY = process.env.RESEND_API_KEY;
const ORDER_NOTIFICATION_EMAIL = process.env.ORDER_NOTIFICATION_EMAIL || "loafrecords1@gmail.com";
const FROM_EMAIL = process.env.FROM_EMAIL || "Shadow The Great <noreply@resend.dev>";

async function sendViaResend(message: {
    to: string;
    subject: string;
    html: string;
    label: string;
    text?: string;
    replyTo?: string;
}): Promise<boolean> {
    if (!RESEND_API_KEY) {
        console.warn(`RESEND_API_KEY not configured - skipping ${message.label}`);
        return false;
    }
    try {
        const response = await fetch("https://api.resend.com/emails", {
            method: "POST",
            headers: {
                Authorization: `Bearer ${RESEND_API_KEY}`,
                "Content-Type": "application/json",
            },
            body: JSON.stringify({
                from: FROM_EMAIL,
                to: message.to,
                subject: message.subject,
                html: message.html,
                ...(message.text ? { text: message.text } : {}),
                ...(message.replyTo ? { reply_to: message.replyTo } : {}),
            }),
        });
        if (!response.ok) {
            console.error(`Failed to send ${message.label}: HTTP ${response.status}`);
            return false;
        }
        return true;
    } catch (error) {
        console.error(`Error sending ${message.label}:`, error instanceof Error ? error.message : error);
        return false;
    }
}

/**
 * Send the merch order email to the store owner. The banner at the top comes
 * from the server's payment state (paid / Cash App unverified / PayPal pending /
 * needs review / paid-but-not-saved), never from anything the buyer typed.
 */
export async function sendOrderNotification(order: MerchOrderEmail): Promise<boolean> {
    return sendViaResend({
        to: ORDER_NOTIFICATION_EMAIL,
        subject: ownerEmailSubject(order),
        html: buildOwnerOrderEmailHtml(order),
        label: `owner email for ${order.orderNumber}`,
    });
}

/**
 * Send the order email to the customer ("Order Confirmed" only once paid,
 * otherwise "Order Received").
 */
export async function sendOrderConfirmation(order: MerchOrderEmail): Promise<boolean> {
    return sendViaResend({
        to: order.customer.email,
        subject: customerEmailSubject(order),
        html: buildCustomerOrderEmailHtml(order),
        label: `customer email for ${order.orderNumber}`,
    });
}

/**
 * Direct-pay PayPal digital order (album / release), saved before the buyer pays: tell Shadow
 * it's NOT paid yet and what to look for in PayPal. Replies go to the buyer.
 */
export async function sendDigitalOrderOwnerEmail(order: DigitalDirectOrderEmail): Promise<boolean> {
    const email = buildDigitalAwaitingOwnerEmail(order);
    return sendViaResend({
        to: ORDER_NOTIFICATION_EMAIL,
        ...email,
        replyTo: order.customer.email,
        label: `owner email for ${order.orderNumber}`,
    });
}

/** The buyer's "order received - complete your PayPal payment" email, with the pay link */
export async function sendDigitalOrderCustomerEmail(order: DigitalDirectOrderEmail): Promise<boolean> {
    const email = buildDigitalAwaitingCustomerEmail(order);
    return sendViaResend({ to: order.customer.email, ...email, label: `customer email for ${order.orderNumber}` });
}

/**
 * Album purchase notification interfaces
 */

interface AlbumPurchaseNotification {
    albumName: string;
    customerEmail: string;
    paymentMethod: string;
    transactionId: string;
    amount: number;
    downloadLink?: string;
}

interface AlbumPurchaseConfirmation {
    albumName: string;
    customerEmail: string;
    amount: number;
    downloadLink?: string;
}

/**
 * Send album purchase notification to admin (loafrecords1@gmail.com)
 */
export async function sendAlbumPurchaseNotification(purchase: AlbumPurchaseNotification): Promise<boolean> {
    if (!RESEND_API_KEY) {
        console.warn("RESEND_API_KEY not configured - skipping album purchase notification");
        console.log("Album purchase received:", JSON.stringify(purchase, null, 2));
        return false;
    }

    const downloadSection = purchase.downloadLink
        ? `<p style="margin: 0 0 10px;"><strong>Download Link Generated:</strong> <a href="${escapeHtml(purchase.downloadLink)}" style="color: #00FFCC;">View Download Page</a></p>`
        : `<p style="margin: 0 0 10px; color: #ffeb3b;">⚠️ No automatic link generated (Manual fulfillment required)</p>`;

    const actionButton = purchase.downloadLink
        ? `<a href="${escapeHtml(purchase.downloadLink)}" style="display: inline-block; background: #00FFCC; color: #000; padding: 15px 40px; text-decoration: none; border-radius: 8px; font-weight: bold; text-transform: uppercase; letter-spacing: 1px;">Test Download Link →</a>`
        : `<a href="mailto:${escapeHtml(purchase.customerEmail)}?subject=Your%20${encodeURIComponent(purchase.albumName)}%20Download&body=Hi!%0A%0AThank%20you%20for%20purchasing%20${encodeURIComponent(purchase.albumName)}!%0A%0AHere%20is%20your%20download%20link%3A%0A[INSERT%20DOWNLOAD%20LINK]%0A%0AEnjoy%20the%20music!%0A%0A-%20Shadow%20The%20Great" 
           style="display: inline-block; background: #00FFCC; color: #000; padding: 15px 40px; text-decoration: none; border-radius: 8px; font-weight: bold; text-transform: uppercase; letter-spacing: 1px;">📧 Send Download Link →</a>`;

    const htmlContent = `
    <!DOCTYPE html>
    <html>
    <head>
        <meta charset="utf-8">
        <title>New Album Purchase - ${escapeHtml(purchase.albumName)}</title>
    </head>
    <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #111; color: #fff; padding: 40px; margin: 0;">
        <div style="max-width: 600px; margin: 0 auto; background: #1a1a1a; border-radius: 12px; overflow: hidden;">
            <!-- Header -->
            <div style="background: linear-gradient(135deg, #00FFCC 0%, #00B894 100%); padding: 30px; text-align: center;">
                <h1 style="margin: 0; font-size: 24px; letter-spacing: 2px; color: #000;">🎵 ALBUM SOLD!</h1>
                <p style="margin: 10px 0 0; font-size: 18px; color: #000; font-weight: bold;">${escapeHtml(purchase.albumName)}</p>
            </div>
            
            <!-- Purchase Details -->
            <div style="padding: 30px;">
                <h2 style="margin: 0 0 20px; font-size: 16px; color: #00FFCC; text-transform: uppercase; letter-spacing: 1px;">Customer Details</h2>
                
                <div style="background: #222; border-radius: 8px; padding: 20px; margin-bottom: 20px;">
                    <p style="margin: 0 0 10px;"><strong>Email:</strong> 
                        <a href="mailto:${escapeHtml(purchase.customerEmail)}" style="color: #00FFCC; font-size: 18px;">${escapeHtml(purchase.customerEmail)}</a>
                    </p>
                    <p style="margin: 0 0 10px;"><strong>Payment Method:</strong> ${escapeHtml(purchase.paymentMethod)}</p>
                    <p style="margin: 0 0 10px;"><strong>Transaction ID:</strong> <code style="background: #333; padding: 4px 8px; border-radius: 4px;">${escapeHtml(purchase.transactionId)}</code></p>
                    <p style="margin: 0 0 10px;"><strong>Amount:</strong> <span style="color: #00FFCC; font-size: 20px; font-weight: bold;">$${purchase.amount.toFixed(2)}</span></p>
                    ${downloadSection}
                </div>

                <!-- Action Button -->
                <div style="text-align: center; margin-top: 30px;">
                    ${actionButton}
                </div>
            </div>
            
            <!-- Footer -->
            <div style="background: #111; padding: 20px; text-align: center; color: #666; font-size: 12px;">
                Payment received via ${escapeHtml(purchase.paymentMethod)}
            </div>
        </div>
    </body>
    </html>
    `;

    try {
        const response = await fetch("https://api.resend.com/emails", {
            method: "POST",
            headers: {
                Authorization: `Bearer ${RESEND_API_KEY}`,
                "Content-Type": "application/json",
            },
            body: JSON.stringify({
                from: FROM_EMAIL,
                to: ORDER_NOTIFICATION_EMAIL,
                subject: `🎵 Album Sold: ${purchase.albumName} - ${purchase.customerEmail}`,
                html: htmlContent,
            }),
        });

        if (!response.ok) {
            const error = await response.text();
            console.error("Failed to send album purchase notification:", error);
            return false;
        }

        console.log("Album purchase notification sent for:", purchase.albumName);
        return true;
    } catch (error) {
        console.error("Error sending album purchase notification:", error);
        return false;
    }
}

/**
 * Send album purchase confirmation to customer
 */
export async function sendAlbumPurchaseConfirmation(purchase: AlbumPurchaseConfirmation): Promise<boolean> {
    if (!RESEND_API_KEY) {
        console.warn("RESEND_API_KEY not configured - skipping album confirmation email");
        return false;
    }

    const nextStepsContent = purchase.downloadLink
        ? `
            <div style="background: #222; border-radius: 8px; padding: 20px; text-align: center;">
                <h3 style="margin: 0 0 15px; font-size: 14px; color: #00FFCC; text-transform: uppercase; letter-spacing: 1px;">Download Your Music</h3>
                <p style="margin: 0 0 20px; color: #ccc; line-height: 1.6;">
                    Your album is ready for download! Click the button below to access your high-quality files.
                </p>
                <a href="${escapeHtml(purchase.downloadLink)}" 
                   style="display: inline-block; background: #00FFCC; color: #000; padding: 15px 40px; text-decoration: none; border-radius: 8px; font-weight: bold; text-transform: uppercase; letter-spacing: 1px;">
                    Download Now →
                </a>
                <p style="margin: 15px 0 0; font-size: 12px; color: #666;">
                    Link valid for 7 days. Save your files after downloading.
                </p>
            </div>
        `
        : `
            <div style="background: #222; border-radius: 8px; padding: 20px; text-align: center;">
                <h3 style="margin: 0 0 10px; font-size: 14px; color: #00FFCC; text-transform: uppercase; letter-spacing: 1px;">What's Next?</h3>
                <p style="margin: 0; color: #ccc; line-height: 1.6;">
                    Your high-quality WAV files will be sent to this email address shortly. 
                    Please allow up to 24 hours for delivery.
                </p>
            </div>
        `;

    const htmlContent = `
    <!DOCTYPE html>
    <html>
    <head>
        <meta charset="utf-8">
        <title>Purchase Confirmed - ${escapeHtml(purchase.albumName)}</title>
    </head>
    <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #111; color: #fff; padding: 40px; margin: 0;">
        <div style="max-width: 600px; margin: 0 auto; background: #1a1a1a; border-radius: 12px; overflow: hidden;">
            <!-- Header -->
            <div style="background: linear-gradient(135deg, #00FFCC 0%, #00B894 100%); padding: 30px; text-align: center;">
                <h1 style="margin: 0; font-size: 28px; letter-spacing: 2px; color: #000;">SHADOW THE GREAT</h1>
                <p style="margin: 10px 0 0; font-size: 14px; color: #000; letter-spacing: 3px; font-weight: 500;">OFFICIAL MUSIC</p>
            </div>
            
            <!-- Thank You -->
            <div style="padding: 30px; text-align: center;">
                <h2 style="margin: 0 0 10px; font-size: 24px;">Thank You! 🎵</h2>
                <p style="margin: 0; color: #888;">Your purchase of <strong style="color: #00FFCC;">${escapeHtml(purchase.albumName)}</strong> is confirmed.</p>
                <p style="margin: 20px 0 0; padding: 15px 25px; background: #222; display: inline-block; border-radius: 8px;">
                    Total: <strong style="color: #00FFCC; font-size: 20px;">$${purchase.amount.toFixed(2)}</strong>
                </p>
            </div>
            
            <!-- Next Steps -->
            <div style="padding: 0 30px 30px;">
                ${nextStepsContent}
            </div>
            
            <!-- Footer -->
            <div style="background: #111; padding: 20px; text-align: center; color: #666; font-size: 12px;">
                <p style="margin: 0 0 10px;">Questions? Reply to this email.</p>
                <p style="margin: 0;">© Shadow The Great. All rights reserved.</p>
            </div>
        </div>
    </body>
    </html>
    `;

    try {
        const response = await fetch("https://api.resend.com/emails", {
            method: "POST",
            headers: {
                Authorization: `Bearer ${RESEND_API_KEY}`,
                "Content-Type": "application/json",
            },
            body: JSON.stringify({
                from: FROM_EMAIL,
                to: purchase.customerEmail,
                subject: `Your ${purchase.albumName} Purchase is Confirmed! 🎵`,
                html: htmlContent,
            }),
        });

        if (!response.ok) {
            const error = await response.text();
            console.error("Failed to send album confirmation email:", error);
            return false;
        }

        console.log("Album confirmation email sent to:", purchase.customerEmail);
        return true;
    } catch (error) {
        console.error("Error sending album confirmation email:", error);
        return false;
    }
}


/**
 * Contact Form Inquiry Interface
 */
interface ContactInquiry {
    name: string;
    email: string;
    inquiryType: string;
    message: string;
}

/**
 * Send contact inquiry to admin
 */
export async function sendContactInquiry(data: ContactInquiry): Promise<boolean> {
    if (!RESEND_API_KEY) {
        console.warn("RESEND_API_KEY not configured - skipping contact inquiry email");
        console.log("Contact inquiry received:", JSON.stringify(data, null, 2));
        return false;
    }

    const htmlContent = `
    <!DOCTYPE html>
    <html>
    <head>
        <meta charset="utf-8">
        <title>New Contact Inquiry - ${escapeHtml(data.inquiryType)}</title>
    </head>
    <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #111; color: #fff; padding: 40px; margin: 0;">
        <div style="max-width: 600px; margin: 0 auto; background: #1a1a1a; border-radius: 12px; overflow: hidden;">
            <!-- Header -->
            <div style="background: linear-gradient(135deg, #3b82f6 0%, #2563eb 100%); padding: 30px; text-align: center;">
                <h1 style="margin: 0; font-size: 24px; letter-spacing: 2px; color: #fff;">📬 NEW INQUIRY</h1>
                <p style="margin: 10px 0 0; font-size: 16px; color: #fff; font-weight: bold; opacity: 0.9;">${escapeHtml(data.inquiryType)}</p>
            </div>
            
            <!-- Message Details -->
            <div style="padding: 30px;">
                <div style="background: #222; border-radius: 8px; padding: 20px; margin-bottom: 20px;">
                    <p style="margin: 0 0 10px;"><strong>From:</strong> ${escapeHtml(data.name)}</p>
                    <p style="margin: 0 0 10px;"><strong>Email:</strong> <a href="mailto:${escapeHtml(data.email)}" style="color: #60a5fa;">${escapeHtml(data.email)}</a></p>
                    <hr style="border: 0; border-top: 1px solid #333; margin: 15px 0;" />
                    <p style="margin: 0; white-space: pre-wrap; line-height: 1.6;">${escapeHtml(data.message)}</p>
                </div>

                <!-- Action Button -->
                <div style="text-align: center; margin-top: 30px;">
                    <a href="mailto:${escapeHtml(data.email)}?subject=Re: ${encodeURIComponent(data.inquiryType)}" 
                       style="display: inline-block; background: #3b82f6; color: white; padding: 15px 40px; text-decoration: none; border-radius: 8px; font-weight: bold; text-transform: uppercase; letter-spacing: 1px;">
                        Reply to ${escapeHtml(data.name.split(' ')[0])} →
                    </a>
                </div>
            </div>
            
            <!-- Footer -->
            <div style="background: #111; padding: 20px; text-align: center; color: #666; font-size: 12px;">
                Sent from Loaf Records Contact Form
            </div>
        </div>
    </body>
    </html>
    `;

    try {
        const response = await fetch("https://api.resend.com/emails", {
            method: "POST",
            headers: {
                Authorization: `Bearer ${RESEND_API_KEY}`,
                "Content-Type": "application/json",
            },
            body: JSON.stringify({
                from: FROM_EMAIL,
                to: ORDER_NOTIFICATION_EMAIL,
                subject: `📬 Inquiry: ${data.inquiryType} from ${data.name}`,
                reply_to: data.email,
                html: htmlContent,
            }),
        });

        if (!response.ok) {
            const error = await response.text();
            console.error("Failed to send contact inquiry:", error);
            return false;
        }

        console.log("Contact inquiry sent from:", data.email);
        return true;
    } catch (error) {
        console.error("Error sending contact inquiry:", error);
        return false;
    }
}
