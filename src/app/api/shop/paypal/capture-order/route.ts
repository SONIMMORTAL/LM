import { NextRequest, NextResponse } from "next/server";
import { generateAccessToken, PAYPAL_API_BASE } from "@/lib/paypal";
import { alertUnrecordedPayment, completeMerchOrder, findMerchOrderByPayPalOrderId } from "@/lib/shop-orders";
import {
    checkPayPalOrderBeforeCapture,
    evaluatePayPalCapture,
    verifyShopPaymentToken,
    type PayPalExpectation,
} from "@/lib/shop-checkout";
import type { SettledPayment } from "@/lib/shop-order-flow";
import { RateLimiter } from "@/lib/rate-limit";

const limiter = new RateLimiter(10, 60_000);
/** Same-instance guard against a double-submitted capture for one PayPal order. */
const inFlight = new Set<string>();

const NOT_CHARGED = "You have not been charged.";

/**
 * Captures a PayPal order created by /create-order, and only that order:
 *  1. the signed payment token must name this PayPal order ID;
 *  2. the order is fetched from PayPal first and must be APPROVED, tagged with
 *     our quote ID, payable to our PayPal account, for exactly the quoted total;
 *  3. capture uses PayPal-Request-Id so a retry can't charge twice;
 *  4. only a capture whose own status is COMPLETED counts as paid.
 * Once money is taken the buyer is never told the payment failed: if saving
 * the order breaks, the owner gets an email with everything needed instead.
 */
export async function POST(request: NextRequest) {
    const ip = request.headers.get("x-forwarded-for")?.split(",")[0].trim() || "unknown";
    const limit = limiter.check(`ppcapture_${ip}`);
    if (!limit.success) {
        return NextResponse.json({ error: "Too many attempts. Wait a minute and try again." }, { status: 429, headers: limit.headers });
    }

    const body = (await request.json().catch(() => ({}))) as { orderID?: unknown; paymentToken?: unknown };
    const orderID = typeof body.orderID === "string" ? body.orderID : "";
    if (!/^[A-Z0-9]{8,40}$/i.test(orderID)) {
        return NextResponse.json({ error: "Missing PayPal order ID" }, { status: 400 });
    }

    let payment;
    try {
        payment = verifyShopPaymentToken(body.paymentToken);
    } catch (error) {
        console.error("Shop PayPal capture: token key unavailable:", error instanceof Error ? error.message : error);
        return NextResponse.json({ error: `Checkout is unavailable right now. ${NOT_CHARGED}` }, { status: 503 });
    }
    if (!payment) {
        return NextResponse.json({ error: `This checkout expired. Start again. ${NOT_CHARGED}` }, { status: 400 });
    }
    if (payment.paypalOrderId !== orderID) {
        console.error(`Shop PayPal capture: order ${orderID} does not match its payment token`);
        return NextResponse.json({ error: `This PayPal payment doesn't match your checkout. ${NOT_CHARGED}` }, { status: 400 });
    }

    if (inFlight.has(orderID)) {
        return NextResponse.json({ error: "This payment is already being processed." }, { status: 409 });
    }
    inFlight.add(orderID);

    const { quote, customer } = payment;
    const expectation: PayPalExpectation = {
        paypalOrderId: orderID,
        quoteId: quote.id,
        total: quote.total,
        currency: quote.currency,
        payeeMerchantId: payment.payeeMerchantId,
        expectedMerchantId: process.env.PAYPAL_MERCHANT_ID?.trim() || undefined,
        expectedPayeeEmail: process.env.PAYPAL_PAYEE_EMAIL?.trim() || undefined,
    };
    const summary = {
        subtotal: quote.subtotal,
        shippingCost: quote.shippingCost,
        salesTax: quote.salesTax ?? 0,
        total: quote.total,
    };

    try {
        const existing = await findMerchOrderByPayPalOrderId(orderID);
        if (existing) {
            return NextResponse.json({
                success: true,
                status: existing.status === "paid" ? "COMPLETED" : "PENDING",
                orderNumber: existing.orderNumber,
                ...summary,
            });
        }

        const accessToken = await generateAccessToken();
        if (!accessToken) {
            return NextResponse.json({ error: `PayPal is unavailable right now. ${NOT_CHARGED}` }, { status: 502 });
        }
        const paypal = (path: string, init?: RequestInit) =>
            fetch(`${PAYPAL_API_BASE}/v2/checkout/orders/${orderID}${path}`, {
                ...init,
                headers: {
                    "Content-Type": "application/json",
                    Authorization: `Bearer ${accessToken}`,
                    ...(init?.headers ?? {}),
                },
                cache: "no-store",
            });

        const orderRes = await paypal("");
        const order = await orderRes.json().catch(() => null);
        if (!orderRes.ok) {
            console.error(`Shop PayPal capture: GET order ${orderID} failed: HTTP ${orderRes.status}`);
            return NextResponse.json({ error: `Couldn't reach PayPal to confirm the payment. ${NOT_CHARGED}` }, { status: 502 });
        }

        const check = checkPayPalOrderBeforeCapture(order, expectation);
        if (!check.ok) {
            console.error(`Shop PayPal capture: order ${orderID} refused before capture: ${check.reason}`);
            return NextResponse.json(
                { error: `We couldn't verify this PayPal payment, so it was not taken. Start checkout again. ${NOT_CHARGED}` },
                { status: 400 }
            );
        }

        let captured: unknown = order;
        if (!check.alreadyCaptured) {
            const captureRes = await paypal("/capture", {
                method: "POST",
                headers: { Prefer: "return=representation", "PayPal-Request-Id": `loaf-capture-${orderID}` },
            });
            const data = await captureRes.json().catch(() => null);
            const issue: string | undefined = data?.details?.[0]?.issue;
            if (captureRes.ok) {
                captured = data;
            } else if (issue === "ORDER_ALREADY_CAPTURED") {
                const again = await paypal("");
                captured = await again.json().catch(() => null);
            } else if (issue === "INSTRUMENT_DECLINED") {
                return NextResponse.json(
                    { error: "Your payment method was declined. Pick another one in PayPal.", code: "INSTRUMENT_DECLINED" },
                    { status: 402 }
                );
            } else {
                console.error(`Shop PayPal capture of ${orderID} failed: HTTP ${captureRes.status} ${issue ?? data?.name ?? ""}`);
                return NextResponse.json({ error: `PayPal didn't complete the payment. ${NOT_CHARGED}` }, { status: 402 });
            }
        }

        const outcome = evaluatePayPalCapture(captured, expectation);
        if (outcome.outcome === "failed") {
            console.error(`Shop PayPal capture of ${orderID} not completed: ${outcome.reason}`);
            return NextResponse.json({ error: `PayPal declined the payment. ${NOT_CHARGED}` }, { status: 402 });
        }

        const settled: SettledPayment =
            outcome.outcome === "completed"
                ? { kind: "paypal_completed", captureId: outcome.captureId, paypalOrderId: orderID }
                : outcome.outcome === "pending"
                  ? { kind: "paypal_pending", captureId: outcome.captureId, paypalOrderId: orderID, reason: outcome.reason }
                  : { kind: "paypal_review", captureId: outcome.captureId, paypalOrderId: orderID, reason: outcome.reason };
        const status = outcome.outcome === "completed" ? "COMPLETED" : "PENDING";
        if (outcome.outcome !== "completed") {
            console.warn(`Shop PayPal capture of ${orderID} is ${outcome.outcome}: ${outcome.reason}`);
        }

        try {
            const result = await completeMerchOrder({ quote, customer, payment: settled });
            return NextResponse.json({
                success: true,
                status,
                orderNumber: result.orderNumber,
                paypalReference: outcome.captureId,
                ...summary,
            });
        } catch (error) {
            // Money is taken; never tell the buyer it failed. Make sure the owner knows.
            console.error(
                `PAID BUT NOT SAVED: PayPal order ${orderID}, capture ${outcome.captureId}:`,
                error instanceof Error ? error.message : error
            );
            await alertUnrecordedPayment({ quote, customer, payment: settled });
            return NextResponse.json({
                success: true,
                status,
                recorded: false,
                orderNumber: null,
                paypalReference: outcome.captureId,
                ...summary,
            });
        }
    } catch (error) {
        console.error(`Shop PayPal capture error for ${orderID}:`, error instanceof Error ? error.message : error);
        return NextResponse.json(
            { error: "Something went wrong confirming the payment. Check your PayPal account before trying again." },
            { status: 500 }
        );
    } finally {
        inFlight.delete(orderID);
    }
}
