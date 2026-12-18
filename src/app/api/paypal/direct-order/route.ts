import { NextRequest, NextResponse } from "next/server";
import { RateLimiter } from "@/lib/rate-limit";
import { getDirectPayPalEmail } from "@/lib/paypal";
import { completeMerchOrder, recordDigitalOrder } from "@/lib/shop-orders";
import {
    cartKey,
    normalizeCustomer,
    quoteFromPayload,
    validateCartItemsInput,
    verifyShopQuoteToken,
    type MerchCartItemInput,
} from "@/lib/shop-checkout";
import { normalizeDigitalBuyer, resolveDigitalProduct } from "@/lib/shop-direct-pay";

const limiter = new RateLimiter(5, 60_000);
// Each order emails the address it was given, so also cap orders per address: a script can't
// use this to mail one person over and over, while a buyer can still cancel and retry a few times.
const emailLimiter = new RateLimiter(5, 30 * 60_000);
const TOO_MANY_FOR_EMAIL = "Too many orders for this email address. Wait a while, or finish the PayPal payment you started.";

const NOT_CHARGED = "You haven't been charged.";

/**
 * Direct-pay PayPal checkout, step one: save the order as awaiting payment (exactly like Cash
 * App), email both sides, and hand back the PayPal Payments Standard link for exactly this
 * order: Shadow's PayPal as the payee, our order number as the invoice, the server's amount
 * (the signed quote's total for merch; the album / release price for digital). The buyer then
 * signs into their own PayPal and pays. Nothing is fulfilled until Shadow marks the order Paid.
 *
 * Body: { product: "merch", quoteToken, items, customer: { name, email, phone } }
 *     | { product: "album", albumName | albumSlug, customer: { email, name? } }
 *     | { product: "release", releaseId, amount, customer: { name, email } }
 */
export async function POST(request: NextRequest) {
    const ip = request.headers.get("x-forwarded-for")?.split(",")[0].trim() || "unknown";
    const limit = limiter.check(`ppdirect_${ip}`);
    if (!limit.success) {
        return NextResponse.json(
            { success: false, error: "Too many orders in a minute. Wait a moment and try again." },
            { status: 429, headers: limit.headers }
        );
    }
    const fail = (error: string, status = 400, extra: Record<string, unknown> = {}) =>
        NextResponse.json({ success: false, error, ...extra }, { status, headers: { "Cache-Control": "no-store" } });

    // Local verification only: run the real flow without saving, emailing or touching Printful.
    const dryRun = process.env.NODE_ENV === "development" && request.headers.get("x-loaf-dry-run") === "1";
    const payTo = getDirectPayPalEmail();
    const origin = request.nextUrl.origin;
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;

    try {
        if (body.product === "merch") {
            let payload;
            try {
                payload = verifyShopQuoteToken(body.quoteToken);
            } catch (error) {
                console.error("Direct PayPal order: quote key unavailable:", error instanceof Error ? error.message : error);
                return fail(`Checkout is unavailable right now. ${NOT_CHARGED}`, 503);
            }
            if (!payload) {
                return fail("Your shipping quote expired. Recalculate shipping to continue.", 400, { code: "QUOTE_EXPIRED" });
            }
            const quote = quoteFromPayload(payload);

            const itemErr = validateCartItemsInput(body.items);
            if (itemErr) return fail(itemErr);
            if (cartKey(body.items as MerchCartItemInput[]) !== cartKey(quote.items)) {
                return fail("Your bag changed after shipping was calculated. Recalculate shipping to see the new total.", 409, {
                    code: "CART_CHANGED",
                });
            }

            const customer = normalizeCustomer(body.customer);
            if (!customer.ok) return fail(customer.error, 400, { field: customer.field });
            if (!emailLimiter.check(`ppdirect_email_${customer.value.email.toLowerCase()}`).success) {
                return fail(TOO_MANY_FOR_EMAIL, 429);
            }

            const result = await completeMerchOrder(
                { quote, customer: customer.value, payment: { kind: "paypal_direct", payTo, siteOrigin: origin } },
                { dryRun }
            );
            if (!result.payUrl) throw new Error("No PayPal link was built for the order");

            return NextResponse.json(
                {
                    success: true,
                    orderNumber: result.orderNumber,
                    amount: quote.total,
                    subtotal: quote.subtotal,
                    shippingCost: quote.shippingCost,
                    salesTax: quote.salesTax ?? 0,
                    currency: "USD",
                    payTo,
                    payUrl: result.payUrl,
                    ...(dryRun ? { dryRun: true } : {}),
                },
                { headers: { "Cache-Control": "no-store" } }
            );
        }

        if (body.product === "album" || body.product === "release") {
            const product = resolveDigitalProduct(body);
            if ("error" in product) return fail(product.error);

            const buyer = normalizeDigitalBuyer((body.customer ?? {}) as { name?: unknown; email?: unknown }, {
                requireName: product.kind === "release",
            });
            if ("error" in buyer) return fail(buyer.error, 400, { field: buyer.field });
            if (!emailLimiter.check(`ppdirect_email_${buyer.email.toLowerCase()}`).success) {
                return fail(TOO_MANY_FOR_EMAIL, 429);
            }

            const result = await recordDigitalOrder(
                { product, buyer, payTo, siteOrigin: origin, adminUrl: `${origin}/admin/orders` },
                { dryRun }
            );
            return NextResponse.json(
                {
                    success: true,
                    orderNumber: result.orderNumber,
                    amount: result.amount,
                    currency: "USD",
                    payTo,
                    payUrl: result.payUrl,
                    ...(dryRun ? { dryRun: true } : {}),
                },
                { headers: { "Cache-Control": "no-store" } }
            );
        }

        return fail("Unknown product");
    } catch (error) {
        console.error("Direct PayPal order error:", error instanceof Error ? error.message : error);
        return fail(`Couldn't save your order, so you weren't sent to PayPal. ${NOT_CHARGED} Try again or use Cash App.`, 500);
    }
}
