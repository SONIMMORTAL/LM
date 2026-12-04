import { NextRequest, NextResponse } from "next/server";
import { generateAccessToken, PAYPAL_API_BASE } from "@/lib/paypal";
import { PrintfulError, resolvePrintfulCartItems } from "@/lib/printful";
import {
    centsEqual,
    normalizeCustomer,
    quoteFromPayload,
    quotePricesStillCurrent,
    signShopPaymentToken,
    verifyShopQuoteToken,
} from "@/lib/shop-checkout";
import { RateLimiter } from "@/lib/rate-limit";

const limiter = new RateLimiter(10, 60_000);

/**
 * Creates the PayPal order for exactly the quoted total. The browser sends only
 * the signed quote token and the buyer's contact details: items, prices,
 * shipping and address all come from the token, and item prices are re-checked
 * against Printful right now. The PayPal order is tagged with the quote ID and
 * the reply carries a payment token binding PayPal order ID + quote + buyer +
 * the payee PayPal reported, which the capture route requires.
 */
export async function POST(request: NextRequest) {
    const ip = request.headers.get("x-forwarded-for")?.split(",")[0].trim() || "unknown";
    const limit = limiter.check(`ppcreate_${ip}`);
    if (!limit.success) {
        return NextResponse.json({ error: "Too many attempts. Wait a minute and try again." }, { status: 429, headers: limit.headers });
    }

    try {
        const body = (await request.json().catch(() => ({}))) as { quoteToken?: unknown; customer?: unknown };

        const payload = verifyShopQuoteToken(body.quoteToken);
        if (!payload) {
            return NextResponse.json(
                { error: "Your shipping quote expired. Recalculate shipping to continue.", code: "QUOTE_EXPIRED" },
                { status: 400 }
            );
        }
        const quote = quoteFromPayload(payload);

        const customer = normalizeCustomer(body.customer);
        if (!customer.ok) {
            return NextResponse.json({ error: customer.error, field: customer.field }, { status: 400 });
        }

        const fresh = await resolvePrintfulCartItems(
            quote.items.map((i) => ({ productId: i.productId, variantId: i.syncVariantId, quantity: i.quantity }))
        );
        if (!quotePricesStillCurrent(quote, fresh)) {
            return NextResponse.json(
                { error: "Prices changed since your quote. Recalculate shipping to see the new total.", code: "PRICES_CHANGED" },
                { status: 409 }
            );
        }

        const accessToken = await generateAccessToken();
        if (!accessToken) {
            return NextResponse.json({ error: "PayPal is unavailable right now. Try Cash App or try again shortly." }, { status: 502 });
        }

        const money = (value: number) => ({ currency_code: quote.currency, value: value.toFixed(2) });
        const a = quote.address;

        const response = await fetch(`${PAYPAL_API_BASE}/v2/checkout/orders`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${accessToken}`,
                Prefer: "return=representation",
            },
            body: JSON.stringify({
                intent: "CAPTURE",
                purchase_units: [
                    {
                        custom_id: quote.id,
                        description: "Loaf Wear merch",
                        amount: {
                            ...money(quote.total),
                            breakdown: {
                                item_total: money(quote.subtotal),
                                shipping: money(quote.shippingCost),
                            },
                        },
                        items: quote.items.map((i) => ({
                            name: i.variantName.slice(0, 127),
                            sku: String(i.syncVariantId),
                            quantity: String(i.quantity),
                            unit_amount: money(i.unitPrice),
                            category: "PHYSICAL_GOODS",
                        })),
                        shipping: {
                            name: { full_name: customer.value.name },
                            address: {
                                address_line_1: a.street,
                                admin_area_2: a.city,
                                ...(a.state ? { admin_area_1: a.state } : {}),
                                postal_code: a.zip,
                                country_code: a.country,
                            },
                        },
                    },
                ],
                application_context: {
                    brand_name: "Loaf Records",
                    shipping_preference: "SET_PROVIDED_ADDRESS",
                    user_action: "PAY_NOW",
                },
            }),
        });

        const order = await response.json().catch(() => null);
        if (!response.ok || !order?.id) {
            console.error(
                `Shop PayPal create-order failed: HTTP ${response.status} ${order?.name ?? ""} ${order?.details?.[0]?.issue ?? ""}`
            );
            const addressProblem = JSON.stringify(order?.details ?? []).includes("shipping/address");
            return NextResponse.json(
                {
                    error: addressProblem
                        ? "PayPal didn't accept the shipping address. Check it and recalculate shipping."
                        : "Couldn't start the PayPal checkout. Try again or use Cash App.",
                },
                { status: 502 }
            );
        }

        const unit = order.purchase_units?.[0];
        const payee = unit?.payee as { merchant_id?: string; email_address?: string } | undefined;
        const expectedMerchant = process.env.PAYPAL_MERCHANT_ID?.trim();
        const expectedEmail = process.env.PAYPAL_PAYEE_EMAIL?.trim().toLowerCase();
        const payeeOk =
            !!payee?.merchant_id &&
            (!expectedMerchant || payee.merchant_id === expectedMerchant) &&
            (!expectedEmail || payee.email_address?.toLowerCase() === expectedEmail);
        const amountOk =
            unit?.amount?.currency_code === quote.currency &&
            centsEqual(Number.parseFloat(unit?.amount?.value ?? "NaN"), quote.total);
        if (!payeeOk || !amountOk || unit?.custom_id !== quote.id) {
            console.error(
                `Shop PayPal order ${order.id} failed checks: payee ${payeeOk ? "ok" : "MISMATCH"}, amount ${amountOk ? "ok" : "MISMATCH"}`
            );
            return NextResponse.json(
                { error: "PayPal checkout isn't set up correctly right now. Please use Cash App or contact us." },
                { status: 502 }
            );
        }

        const paymentToken = signShopPaymentToken({
            quote,
            paypalOrderId: order.id,
            payeeMerchantId: payee?.merchant_id,
            customer: customer.value,
        });

        return NextResponse.json({
            id: order.id,
            paymentToken,
            subtotal: quote.subtotal,
            shippingCost: quote.shippingCost,
            total: quote.total,
            currency: quote.currency,
        });
    } catch (error) {
        if (error instanceof PrintfulError) {
            return NextResponse.json({ error: error.message }, { status: error.statusCode });
        }
        console.error("Shop PayPal create-order error:", error instanceof Error ? error.message : error);
        return NextResponse.json({ error: "Couldn't start the PayPal checkout" }, { status: 500 });
    }
}
