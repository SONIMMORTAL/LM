/**
 * Shipping-address and customer-detail rules for the merch checkout.
 *
 * Pure and browser-safe (no Node imports): the checkout modal uses the same
 * country / state lists and postcode rules as the server, so what the buyer
 * picks is exactly what Printful and PayPal receive.
 */

export const SHIP_COUNTRIES = [
    { code: "US", name: "United States" },
    { code: "CA", name: "Canada" },
    { code: "GB", name: "United Kingdom" },
    { code: "AU", name: "Australia" },
    { code: "DE", name: "Germany" },
    { code: "FR", name: "France" },
] as const;

export type ShipCountryCode = (typeof SHIP_COUNTRIES)[number]["code"];

/** Printful's own state lists (GET /countries) for the countries that need one. */
export const SHIP_REGIONS: Record<"US" | "CA" | "AU", ReadonlyArray<readonly [code: string, name: string]>> = {
    US: [
        ["AL", "Alabama"], ["AK", "Alaska"], ["AZ", "Arizona"], ["AR", "Arkansas"], ["CA", "California"],
        ["CO", "Colorado"], ["CT", "Connecticut"], ["DE", "Delaware"], ["DC", "District of Columbia"],
        ["FL", "Florida"], ["GA", "Georgia"], ["HI", "Hawaii"], ["ID", "Idaho"], ["IL", "Illinois"],
        ["IN", "Indiana"], ["IA", "Iowa"], ["KS", "Kansas"], ["KY", "Kentucky"], ["LA", "Louisiana"],
        ["ME", "Maine"], ["MD", "Maryland"], ["MA", "Massachusetts"], ["MI", "Michigan"], ["MN", "Minnesota"],
        ["MS", "Mississippi"], ["MO", "Missouri"], ["MT", "Montana"], ["NE", "Nebraska"], ["NV", "Nevada"],
        ["NH", "New Hampshire"], ["NJ", "New Jersey"], ["NM", "New Mexico"], ["NY", "New York"],
        ["NC", "North Carolina"], ["ND", "North Dakota"], ["OH", "Ohio"], ["OK", "Oklahoma"], ["OR", "Oregon"],
        ["PA", "Pennsylvania"], ["RI", "Rhode Island"], ["SC", "South Carolina"], ["SD", "South Dakota"],
        ["TN", "Tennessee"], ["TX", "Texas"], ["UT", "Utah"], ["VT", "Vermont"], ["VA", "Virginia"],
        ["WA", "Washington"], ["WV", "West Virginia"], ["WI", "Wisconsin"], ["WY", "Wyoming"],
        ["PR", "Puerto Rico"], ["VI", "Virgin Islands"], ["GU", "Guam"], ["AS", "American Samoa"],
        ["MP", "Northern Mariana Islands"], ["FM", "Federated States of Micronesia"], ["MH", "Marshall Islands"],
        ["PW", "Palau"], ["AA", "Armed Forces Americas"], ["AE", "Armed Forces Europe"], ["AP", "Armed Forces Pacific"],
    ],
    CA: [
        ["AB", "Alberta"], ["BC", "British Columbia"], ["MB", "Manitoba"], ["NB", "New Brunswick"],
        ["NL", "Newfoundland and Labrador"], ["NS", "Nova Scotia"], ["NT", "Northwest Territories"],
        ["NU", "Nunavut"], ["ON", "Ontario"], ["PE", "Prince Edward Island"], ["QC", "Quebec"],
        ["SK", "Saskatchewan"], ["YT", "Yukon"],
    ],
    AU: [
        ["ACT", "Australian Capital Territory"], ["NSW", "New South Wales"], ["NT", "Northern Territory"],
        ["QLD", "Queensland"], ["SA", "South Australia"], ["TAS", "Tasmania"], ["VIC", "Victoria"],
        ["WA", "Western Australia"],
    ],
};

const REGION_ALIASES: Partial<Record<"US" | "CA" | "AU", Record<string, string>>> = {
    US: { WASHINGTONDC: "DC", DISTRICTOFCOLUMBIA: "DC" },
    CA: { NEWFOUNDLAND: "NL", PEI: "PE", PQ: "QC", NF: "NL" },
};

export const FIELD_LIMITS = {
    name: 120,
    email: 254,
    phone: 40,
    street: 200,
    city: 100,
    state: 60,
    zip: 20,
    reference: 80,
} as const;

export interface NormalizedShippingAddress {
    street: string;
    city: string;
    /** ISO subdivision code for US/CA/AU, empty elsewhere */
    state: string;
    zip: string;
    country: ShipCountryCode;
}

export interface NormalizedCustomer {
    name: string;
    email: string;
    phone: string;
}

export type FieldResult<T> =
    | { ok: true; value: T }
    | { ok: false; error: string; field: string };

export function countryNeedsRegion(country: string): country is "US" | "CA" | "AU" {
    return country === "US" || country === "CA" || country === "AU";
}

/** Coerce anything to a single-line trimmed string (never throws on undefined / numbers). */
export function cleanText(value: unknown): string {
    if (value === null || value === undefined) return "";
    return String(value)
        .replace(/[\u0000-\u001F\u007F]+/g, " ")
        .replace(/\s+/g, " ")
        .trim();
}

function regionKey(value: string): string {
    return value
        .normalize("NFD")
        .replace(/[̀-ͯ]/g, "")
        .toUpperCase()
        .replace(/[^A-Z]/g, "");
}

/** "New York", "ny", "N.Y." -> "NY"; anything unknown -> null. */
export function normalizeRegion(country: string, raw: unknown): string | null {
    const code = cleanText(country).toUpperCase();
    if (!countryNeedsRegion(code)) return null;
    const key = regionKey(cleanText(raw));
    if (!key) return null;
    for (const [regionCode, name] of SHIP_REGIONS[code]) {
        if (key === regionCode || key === regionKey(name)) return regionCode;
    }
    return REGION_ALIASES[code]?.[key] ?? null;
}

const POSTAL_RULES: Record<ShipCountryCode, { pattern: RegExp; example: string; format: (v: string) => string }> = {
    US: {
        pattern: /^\d{5}(?:-?\d{4})?$/,
        example: "11201",
        format: (v) => (v.replace("-", "").length === 9 ? `${v.replace("-", "").slice(0, 5)}-${v.replace("-", "").slice(5)}` : v),
    },
    CA: {
        pattern: /^[ABCEGHJ-NPRSTVXY]\d[ABCEGHJ-NPRSTV-Z] ?\d[ABCEGHJ-NPRSTV-Z]\d$/,
        example: "M5V 2T6",
        format: (v) => {
            const compact = v.replace(/\s/g, "");
            return `${compact.slice(0, 3)} ${compact.slice(3)}`;
        },
    },
    GB: {
        pattern: /^[A-Z]{1,2}\d[A-Z\d]? ?\d[A-Z]{2}$/,
        example: "SW1A 1AA",
        format: (v) => {
            const compact = v.replace(/\s/g, "");
            return `${compact.slice(0, -3)} ${compact.slice(-3)}`;
        },
    },
    AU: { pattern: /^\d{4}$/, example: "2000", format: (v) => v },
    DE: { pattern: /^\d{5}$/, example: "10115", format: (v) => v },
    FR: { pattern: /^\d{5}$/, example: "75001", format: (v) => v },
};

export function postalExample(country: string): string {
    return POSTAL_RULES[country as ShipCountryCode]?.example ?? "";
}

/** Uppercases and validates a postcode for the country; null when it can't be right. */
export function normalizePostalCode(country: string, raw: unknown): string | null {
    const rule = POSTAL_RULES[cleanText(country).toUpperCase() as ShipCountryCode];
    if (!rule) return null;
    const value = cleanText(raw).toUpperCase();
    if (!value || value.length > FIELD_LIMITS.zip || !rule.pattern.test(value)) return null;
    return rule.format(value);
}

export function isSupportedShipCountry(code: string): code is ShipCountryCode {
    return SHIP_COUNTRIES.some((c) => c.code === code);
}

export function isValidEmail(email: string): boolean {
    return /^[^\s@<>"'()]+@[^\s@<>"'()]+\.[^\s@<>"'()]+$/.test(email);
}

export function normalizeShippingAddress(input: unknown): FieldResult<NormalizedShippingAddress> {
    const raw = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
    const street = cleanText(raw.street);
    const city = cleanText(raw.city);
    const country = cleanText(raw.country).toUpperCase();

    if (!street) return { ok: false, field: "street", error: "Street address is required" };
    if (street.length > FIELD_LIMITS.street) return { ok: false, field: "street", error: "Street address is too long" };
    if (!city) return { ok: false, field: "city", error: "City is required" };
    if (city.length > FIELD_LIMITS.city) return { ok: false, field: "city", error: "City is too long" };
    if (!country) return { ok: false, field: "country", error: "Country is required" };
    if (!isSupportedShipCountry(country)) {
        return { ok: false, field: "country", error: "We can't ship merch to that country yet" };
    }

    let state = "";
    if (countryNeedsRegion(country)) {
        const region = normalizeRegion(country, raw.state);
        if (!region) {
            return {
                ok: false,
                field: "state",
                error: cleanText(raw.state)
                    ? "Pick your state / province from the list"
                    : "State / province is required",
            };
        }
        state = region;
    }

    if (!cleanText(raw.zip)) return { ok: false, field: "zip", error: "ZIP / postal code is required" };
    const zip = normalizePostalCode(country, raw.zip);
    if (!zip) {
        return {
            ok: false,
            field: "zip",
            error: `That ZIP / postal code doesn't look right (e.g. ${postalExample(country)})`,
        };
    }

    return { ok: true, value: { street, city, state, zip, country } };
}

export function normalizeCustomer(input: unknown): FieldResult<NormalizedCustomer> {
    const raw = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
    const name = cleanText(raw.name);
    const email = cleanText(raw.email).toLowerCase();
    const phone = cleanText(raw.phone);

    if (!name) return { ok: false, field: "name", error: "Full name is required" };
    if (name.length > FIELD_LIMITS.name) return { ok: false, field: "name", error: "Name is too long" };
    if (!email || email.length > FIELD_LIMITS.email || !isValidEmail(email)) {
        return { ok: false, field: "email", error: "Valid email address is required" };
    }
    if (!phone) return { ok: false, field: "phone", error: "Phone number is required" };
    const digits = phone.replace(/\D/g, "").length;
    if (phone.length > FIELD_LIMITS.phone || digits < 7 || digits > 15 || !/^[\d\s()+.\-x#*]+$/i.test(phone)) {
        return { ok: false, field: "phone", error: "Enter a valid phone number" };
    }
    return { ok: true, value: { name, email, phone } };
}
