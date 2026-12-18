import { NextRequest, NextResponse } from "next/server";
import { PrintfulError } from "@/lib/printful";
import { NYJurisdictionError } from "@/lib/ny-jurisdiction";
import { quoteMerchOrder } from "@/lib/shop-orders";
import { cleanText, normalizeShippingAddress, validateCartItemsInput, type MerchCartItemInput } from "@/lib/shop-checkout";
import { RateLimiter } from "@/lib/rate-limit";

// Each quote costs 2+ Printful calls (Printful allows ~120/min for the whole store).
const limiter = new RateLimiter(12, 60_000);

export async function POST(request: NextRequest) {
    const ip = request.headers.get("x-forwarded-for")?.split(",")[0].trim() || "unknown";
    const limit = limiter.check(`ship_${ip}`);
    if (!limit.success) {
        return NextResponse.json(
            { error: "Too many shipping lookups. Wait a minute and try again." },
            { status: 429, headers: limit.headers }
        );
    }

    try {
        const body = (await request.json().catch(() => ({}))) as {
            shipping?: unknown;
            items?: unknown;
            name?: unknown;
        };

        const address = normalizeShippingAddress(body.shipping);
        if (!address.ok) {
            return NextResponse.json({ error: address.error, field: address.field }, { status: 400 });
        }

        const itemErr = validateCartItemsInput(body.items);
        if (itemErr) {
            return NextResponse.json({ error: itemErr }, { status: 400 });
        }

        const quote = await quoteMerchOrder({
            address: address.value,
            items: body.items as MerchCartItemInput[],
            recipientName: cleanText(body.name).slice(0, 120) || undefined,
        });

        return NextResponse.json(quote, { headers: { "Cache-Control": "no-store" } });
    } catch (error) {
        if (error instanceof PrintfulError || error instanceof NYJurisdictionError) {
            return NextResponse.json({ error: error.message }, { status: error.statusCode });
        }
        console.error("Shipping rate calculation error:", error instanceof Error ? error.message : error);
        return NextResponse.json(
            { error: "Couldn't calculate shipping right now. Check your address and try again." },
            { status: 500 }
        );
    }
}
