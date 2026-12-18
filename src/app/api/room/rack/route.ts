import { NextResponse } from "next/server";
import { unstable_cache } from "next/cache";
import { getPrintfulProduct, getPrintfulProducts } from "@/lib/printful";
import { CLOTHING_PRICE_CACHE_KEY } from "@/lib/shop-pricing";
import { withGarmentShots } from "@/lib/room/garment-shots";
import { buildRackResponse, type RoomRackResponse } from "@/lib/room/rack";

/**
 * Every Printful product for the 3D room's clothing rack and accessory wall (only asked for
 * once a visitor is in the room; the home page never calls it): the store's products with
 * storefront prices and Printful stock, sorted by lib/room/rack buildRackResponse
 * onto the rail or the wall, with the room's own renders of each colour from
 * lib/room/garment-shots in place of the store previews.
 *
 * Printful's side is built at most once an hour (unstable_cache): a failed or partial build
 * isn't cached, so the next visit tries again, and nothing is fetched at build time. The
 * pictures are laid over on every request, outside that cache, so a deploy with new renders
 * never serves picture paths from an older one. Only the response's public fields go out:
 * names, prices, sizes, colours, picture URLs, sync ids.
 */
export const dynamic = "force-dynamic";

const CACHE_SECONDS = 3600;

class IncompleteRack extends Error {
    readonly rack: RoomRackResponse | null;
    constructor(rack: RoomRackResponse | null, message: string) {
        super(message);
        this.rack = rack;
    }
}

async function buildRack(): Promise<RoomRackResponse> {
    const products = (await getPrintfulProducts()).filter((product) => !product.is_ignored);
    if (products.length === 0) throw new IncompleteRack(null, "no products from Printful");
    const details = await Promise.all(products.map((product) => getPrintfulProduct(product.id)));
    const found = details.filter((detail) => detail !== null);
    if (found.length === 0) throw new IncompleteRack(null, "no product details from Printful");
    const rack = buildRackResponse(found);
    // Serve a partial rack, but don't keep it: the next request asks Printful again
    if (found.length < products.length) throw new IncompleteRack(rack, `${products.length - found.length} product(s) missing`);
    return rack;
}

// The cached rack already contains prices, so invalidate it on any price change.
const cachedRack = unstable_cache(buildRack, ["room-rack-v3", CLOTHING_PRICE_CACHE_KEY], { revalidate: CACHE_SECONDS });

export async function GET() {
    try {
        const rack = withGarmentShots(await cachedRack());
        return NextResponse.json(rack, {
            headers: { "Cache-Control": `public, s-maxage=300, stale-while-revalidate=${CACHE_SECONDS}` },
        });
    } catch (error) {
        if (error instanceof IncompleteRack && error.rack && error.rack.garments.length + error.rack.accessories.length > 0) {
            return NextResponse.json(withGarmentShots(error.rack), { headers: { "Cache-Control": "no-store" } });
        }
        console.error("room rack:", error instanceof Error ? error.message : "failed");
        return NextResponse.json({ error: "The rack is unavailable right now." }, { status: 503, headers: { "Cache-Control": "no-store" } });
    }
}
