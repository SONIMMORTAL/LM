import { NYJurisdictionError } from "./ny-jurisdiction.ts";
import { isClothingOrFootwear } from "./shop-pricing.ts";
import type { NormalizedShippingAddress, ResolvedMerchItem } from "./shop-checkout.ts";

export type NYJurisdiction = { county: string; city: string };

// Combined and eligible clothing rates in thousandths of a percent.
// NY publications 718 and 718-C, effective March 1, 2025. Update together.
// https://www.tax.ny.gov/pdf/publications/sales/pub718.pdf
// https://www.tax.ny.gov/pdf/publications/sales/pub718c.pdf
const countyRates: Array<[general: number, clothing: number, counties: string[]]> = [
    [8875, 0, ["Bronx", "Kings", "New York", "Queens", "Richmond"]],
    [8000, 0, ["Chautauqua", "Chenango", "Columbia", "Delaware", "Greene", "Hamilton", "Monroe", "Tioga"]],
    [8125, 0, ["Dutchess"]],
    [8375, 0, ["Putnam"]],
    [7000, 3000, ["Saratoga", "Warren", "Washington"]],
    [7500, 3500, ["Ontario"]],
    [8000, 4000, [
        "Albany", "Broome", "Cattaraugus", "Cayuga", "Chemung", "Clinton", "Cortland", "Essex",
        "Franklin", "Fulton", "Genesee", "Jefferson", "Lewis", "Livingston", "Madison", "Montgomery",
        "Niagara", "Onondaga", "Orleans", "Oswego", "Otsego", "Rensselaer", "St. Lawrence",
        "Schenectady", "Schoharie", "Schuyler", "Seneca", "Steuben", "Sullivan", "Tompkins",
        "Ulster", "Wayne", "Wyoming", "Yates",
    ]],
    [8125, 4125, ["Orange"]],
    [8250, 4250, ["Herkimer"]],
    [8375, 4375, ["Rockland", "Westchester"]],
    [8500, 4500, ["Allegany"]],
    [8625, 4625, ["Nassau"]],
    [8750, 4750, ["Erie", "Oneida", "Suffolk"]],
];

function ratesFor({ county, city }: NYJurisdiction): [number, number] {
    if (county === "Chenango" && city === "Norwich") return [8000, 1500];
    if (county === "Westchester" && city === "Yonkers") return [8875, 4875];
    const row = countyRates.find(([, , counties]) => counties.includes(county));
    if (!row) throw new NYJurisdictionError(400);
    return [row[0], row[1]];
}

export function nySalesTax(
    address: NormalizedShippingAddress,
    district: NYJurisdiction | null,
    items: Pick<ResolvedMerchItem, "productId" | "unitPrice" | "quantity">[],
    shipping: number,
): number {
    if (address.country !== "US" || address.state !== "NY") return 0;
    if (!district) throw new NYJurisdictionError(400);
    const [general, clothing] = ratesFor(district);
    let tax = 0;
    let shippingRate = 0;
    for (const item of items) {
        // The $110 cutoff applies per item or pair before separately stated shipping.
        const cents = Math.round(item.unitPrice * 100);
        const rate = cents < 11_000 && isClothingOrFootwear(item.productId) ? clothing : general;
        tax += cents * item.quantity * rate;
        // A single delivery charge for taxable and exempt items is taxable in full.
        // https://www.tax.ny.gov/pubs_and_bulls/tg_bulletins/st/shipping_and_delivery_charges.htm
        shippingRate = Math.max(shippingRate, rate);
    }
    tax += Math.round(shipping * 100) * shippingRate;
    return Math.round(tax / 100_000) / 100;
}
