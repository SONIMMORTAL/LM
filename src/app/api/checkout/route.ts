import { NextRequest, NextResponse } from "next/server";
import { completeMerchOrder } from "@/lib/shop-orders";
import {
    cartKey,
    cleanPaymentReference,
    normalizeCustomer,
    quoteFromPayload,
    validateCartItemsInput,
    verifyShopQuoteToken,
    type MerchCartItemInput,
} from "@/lib/shop-checkout";
import { RateLimiter } from "@/lib/rate-limit";

const limiter = new RateLimiter(5, 60000); // 5 requests per minute

/**
 * Merch Cash App checkout. The buyer was shown a signed quote (items, prices,
 * shipping, tax, address) and told to send exactly its total; this records
 * the order for exactly that quote: no re-pricing, no swapping the shipping
 * rate. The order is saved as `pending` and NO Printful draft is created until
 * Shadow checks Cash App and marks the order Paid in the admin.
 * PayPal merch orders go through /api/shop/paypal/create-order + /capture-order.
 */
export async function POST(request: NextRequest) {
    const ip = request.headers.get("x-forwarded-for")?.split(",")[0].trim() || "unknown";
    const limitResult = limiter.check(`checkout_${ip}`);
    if (!limitResult.success) {
        return NextResponse.json(
            { success: false, error: "Too many checkout attempts. Please try again later." },
            { status: 429, headers: limitResult.headers }
        );
    }
    const fail = (error: string, status = 400, extra: Record<string, unknown> = {}) =>
        NextResponse.json({ success: false, error, ...extra }, { status, headers: limitResult.headers });

    try {
        const body = (await request.json().catch(() => ({}))) as {
            quoteToken?: unknown;
            customer?: unknown;
            items?: unknown;
            paymentMethod?: unknown;
            cashappReference?: unknown;
        };

        if (body.paymentMethod !== "cashapp") {
            return fail("Select PayPal / Card or Cash App before placing your order.");
        }

        const payload = verifyShopQuoteToken(body.quoteToken);
        if (!payload) {
            return fail("Your quote expired. Recalculate shipping and tax. If you already paid, use the same Cash App payment ID and don’t send another payment.", 400, {
                code: "QUOTE_EXPIRED",
            });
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

        const reference = cleanPaymentReference(body.cashappReference);
        if (reference.length < 2) {
            return fail("Enter your $Cashtag or Cash App payment ID so Shadow can verify it.");
        }

        const result = await completeMerchOrder({
            quote,
            customer: customer.value,
            payment: { kind: "cashapp_claimed", reference },
        });

        return NextResponse.json({
            success: true,
            orderNumber: result.orderNumber,
            subtotal: quote.subtotal,
            shippingCost: quote.shippingCost,
            salesTax: quote.salesTax ?? 0,
            total: quote.total,
            message: "Order submitted! Shadow will verify your Cash App payment and ship your order.",
        });
    } catch (error) {
        console.error("Cash App checkout error:", error instanceof Error ? error.message : error);
        return NextResponse.json(
            {
                success: false,
                error: "Your order couldn't be saved. If you already sent the Cash App payment, don't send it again: place the order again with the same $Cashtag or payment ID.",
            },
            { status: 500 }
        );
    }
}
