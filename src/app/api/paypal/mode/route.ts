import { NextResponse } from "next/server";
import { getDirectPayPalEmail, getPayPalCheckoutMode } from "@/lib/paypal";

export const dynamic = "force-dynamic";

/**
 * Which PayPal checkout the purchase modals should show: "automatic" (Smart Buttons) only while
 * the server's PayPal keys authenticate against the configured PayPal mode, otherwise "direct"
 * (save the order, then pay Shadow's PayPal on paypal.com). The check itself is cached on the
 * server for a few minutes; the reason stays in the server log.
 */
export async function GET() {
    const health = await getPayPalCheckoutMode();
    return NextResponse.json(
        { mode: health.mode, payTo: getDirectPayPalEmail() },
        { headers: { "Cache-Control": "no-store" } }
    );
}
