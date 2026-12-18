/**
 * Shipping-address and customer-detail rules for the merch checkout.
 *
 * Pure and browser-safe (no Node imports): the checkout modal uses the same
 * country / state lists and postcode rules as the server, so what the buyer
 * picks is exactly what Printful and PayPal receive.
 */

// Source: https://api.printful.com/countries. Keep the original six destinations first.
// Excludes restricted countries (Printful Help article 50265153665681), obsolete
// and uninhabited territories, and Brazil, which requires a CPF/CNPJ we don't collect.
// The live shipping quote determines availability for individual products and regions.
export const SHIP_COUNTRIES = [
    { code: "US", name: "United States" },
    { code: "CA", name: "Canada" },
    { code: "GB", name: "United Kingdom" },
    { code: "AU", name: "Australia" },
    { code: "DE", name: "Germany" },
    { code: "FR", name: "France" },
    { code: "AF", name: "Afghanistan" },
    { code: "AL", name: "Albania" },
    { code: "DZ", name: "Algeria" },
    { code: "AS", name: "American Samoa" },
    { code: "AD", name: "Andorra" },
    { code: "AO", name: "Angola" },
    { code: "AI", name: "Anguilla" },
    { code: "AG", name: "Antigua and Barbuda" },
    { code: "AR", name: "Argentina" },
    { code: "AM", name: "Armenia" },
    { code: "AW", name: "Aruba" },
    { code: "AT", name: "Austria" },
    { code: "AZ", name: "Azerbaijan" },
    { code: "BS", name: "Bahamas" },
    { code: "BH", name: "Bahrain" },
    { code: "BD", name: "Bangladesh" },
    { code: "BB", name: "Barbados" },
    { code: "BE", name: "Belgium" },
    { code: "BZ", name: "Belize" },
    { code: "BJ", name: "Benin" },
    { code: "BM", name: "Bermuda" },
    { code: "BT", name: "Bhutan" },
    { code: "BO", name: "Bolivia" },
    { code: "BA", name: "Bosnia and Herzegovina" },
    { code: "BW", name: "Botswana" },
    { code: "VG", name: "British Virgin Islands" },
    { code: "BN", name: "Brunei" },
    { code: "BG", name: "Bulgaria" },
    { code: "BF", name: "Burkina Faso" },
    { code: "BI", name: "Burundi" },
    { code: "CV", name: "Cabo Verde" },
    { code: "KH", name: "Cambodia" },
    { code: "CM", name: "Cameroon" },
    { code: "KY", name: "Cayman Islands" },
    { code: "CF", name: "Central African Republic" },
    { code: "TD", name: "Chad" },
    { code: "CL", name: "Chile" },
    { code: "CN", name: "China" },
    { code: "CX", name: "Christmas Island" },
    { code: "CC", name: "Cocos (Keeling) Islands" },
    { code: "CO", name: "Colombia" },
    { code: "KM", name: "Comoros" },
    { code: "CK", name: "Cook Islands" },
    { code: "CR", name: "Costa Rica" },
    { code: "CI", name: "Côte d’Ivoire" },
    { code: "HR", name: "Croatia" },
    { code: "CW", name: "Curaçao" },
    { code: "CY", name: "Cyprus" },
    { code: "CZ", name: "Czechia" },
    { code: "CD", name: "Democratic Republic of the Congo" },
    { code: "DK", name: "Denmark" },
    { code: "DJ", name: "Djibouti" },
    { code: "DM", name: "Dominica" },
    { code: "DO", name: "Dominican Republic" },
    { code: "EG", name: "Egypt" },
    { code: "SV", name: "El Salvador" },
    { code: "GQ", name: "Equatorial Guinea" },
    { code: "ER", name: "Eritrea" },
    { code: "EE", name: "Estonia" },
    { code: "SZ", name: "Eswatini" },
    { code: "ET", name: "Ethiopia" },
    { code: "FK", name: "Falkland Islands" },
    { code: "FO", name: "Faroe Islands" },
    { code: "FJ", name: "Fiji" },
    { code: "FI", name: "Finland" },
    { code: "GF", name: "French Guiana" },
    { code: "PF", name: "French Polynesia" },
    { code: "GA", name: "Gabon" },
    { code: "GM", name: "Gambia" },
    { code: "GE", name: "Georgia" },
    { code: "GH", name: "Ghana" },
    { code: "GI", name: "Gibraltar" },
    { code: "GR", name: "Greece" },
    { code: "GL", name: "Greenland" },
    { code: "GD", name: "Grenada" },
    { code: "GP", name: "Guadeloupe" },
    { code: "GU", name: "Guam" },
    { code: "GT", name: "Guatemala" },
    { code: "GG", name: "Guernsey" },
    { code: "GN", name: "Guinea" },
    { code: "GW", name: "Guinea-Bissau" },
    { code: "GY", name: "Guyana" },
    { code: "HT", name: "Haiti" },
    { code: "HN", name: "Honduras" },
    { code: "HK", name: "Hong Kong" },
    { code: "HU", name: "Hungary" },
    { code: "IS", name: "Iceland" },
    { code: "IN", name: "India" },
    { code: "ID", name: "Indonesia" },
    { code: "IQ", name: "Iraq" },
    { code: "IE", name: "Ireland" },
    { code: "IM", name: "Isle of Man" },
    { code: "IL", name: "Israel" },
    { code: "IT", name: "Italy" },
    { code: "JM", name: "Jamaica" },
    { code: "JP", name: "Japan" },
    { code: "JE", name: "Jersey" },
    { code: "JO", name: "Jordan" },
    { code: "KZ", name: "Kazakhstan" },
    { code: "KE", name: "Kenya" },
    { code: "KI", name: "Kiribati" },
    { code: "XK", name: "Kosovo" },
    { code: "KW", name: "Kuwait" },
    { code: "KG", name: "Kyrgyzstan" },
    { code: "LA", name: "Laos" },
    { code: "LV", name: "Latvia" },
    { code: "LB", name: "Lebanon" },
    { code: "LS", name: "Lesotho" },
    { code: "LR", name: "Liberia" },
    { code: "LY", name: "Libya" },
    { code: "LI", name: "Liechtenstein" },
    { code: "LT", name: "Lithuania" },
    { code: "LU", name: "Luxembourg" },
    { code: "MO", name: "Macao" },
    { code: "MG", name: "Madagascar" },
    { code: "MW", name: "Malawi" },
    { code: "MY", name: "Malaysia" },
    { code: "MV", name: "Maldives" },
    { code: "ML", name: "Mali" },
    { code: "MT", name: "Malta" },
    { code: "MH", name: "Marshall Islands" },
    { code: "MQ", name: "Martinique" },
    { code: "MR", name: "Mauritania" },
    { code: "MU", name: "Mauritius" },
    { code: "YT", name: "Mayotte" },
    { code: "MX", name: "Mexico" },
    { code: "FM", name: "Micronesia" },
    { code: "MD", name: "Moldova" },
    { code: "MC", name: "Monaco" },
    { code: "MN", name: "Mongolia" },
    { code: "ME", name: "Montenegro" },
    { code: "MS", name: "Montserrat" },
    { code: "MA", name: "Morocco" },
    { code: "MZ", name: "Mozambique" },
    { code: "MM", name: "Myanmar" },
    { code: "NA", name: "Namibia" },
    { code: "NR", name: "Nauru" },
    { code: "NP", name: "Nepal" },
    { code: "NL", name: "Netherlands" },
    { code: "NC", name: "New Caledonia" },
    { code: "NZ", name: "New Zealand" },
    { code: "NI", name: "Nicaragua" },
    { code: "NE", name: "Niger" },
    { code: "NG", name: "Nigeria" },
    { code: "NU", name: "Niue" },
    { code: "NF", name: "Norfolk Island" },
    { code: "MK", name: "North Macedonia" },
    { code: "MP", name: "Northern Mariana Islands" },
    { code: "NO", name: "Norway" },
    { code: "OM", name: "Oman" },
    { code: "PK", name: "Pakistan" },
    { code: "PW", name: "Palau" },
    { code: "PS", name: "Palestine" },
    { code: "PA", name: "Panama" },
    { code: "PG", name: "Papua New Guinea" },
    { code: "PY", name: "Paraguay" },
    { code: "PE", name: "Peru" },
    { code: "PH", name: "Philippines" },
    { code: "PN", name: "Pitcairn" },
    { code: "PL", name: "Poland" },
    { code: "PT", name: "Portugal" },
    { code: "PR", name: "Puerto Rico" },
    { code: "QA", name: "Qatar" },
    { code: "CG", name: "Republic of the Congo" },
    { code: "RE", name: "Réunion" },
    { code: "RO", name: "Romania" },
    { code: "RW", name: "Rwanda" },
    { code: "SH", name: "Saint Helena" },
    { code: "KN", name: "Saint Kitts and Nevis" },
    { code: "LC", name: "Saint Lucia" },
    { code: "MF", name: "Saint Martin" },
    { code: "PM", name: "Saint Pierre and Miquelon" },
    { code: "VC", name: "Saint Vincent and the Grenadines" },
    { code: "WS", name: "Samoa" },
    { code: "SM", name: "San Marino" },
    { code: "ST", name: "São Tomé and Príncipe" },
    { code: "SA", name: "Saudi Arabia" },
    { code: "SN", name: "Senegal" },
    { code: "RS", name: "Serbia" },
    { code: "SC", name: "Seychelles" },
    { code: "SL", name: "Sierra Leone" },
    { code: "SG", name: "Singapore" },
    { code: "SX", name: "Sint Maarten" },
    { code: "SK", name: "Slovakia" },
    { code: "SI", name: "Slovenia" },
    { code: "SB", name: "Solomon Islands" },
    { code: "SO", name: "Somalia" },
    { code: "ZA", name: "South Africa" },
    { code: "KR", name: "South Korea" },
    { code: "ES", name: "Spain" },
    { code: "LK", name: "Sri Lanka" },
    { code: "SD", name: "Sudan" },
    { code: "SR", name: "Suriname" },
    { code: "SJ", name: "Svalbard and Jan Mayen" },
    { code: "SE", name: "Sweden" },
    { code: "CH", name: "Switzerland" },
    { code: "TW", name: "Taiwan" },
    { code: "TJ", name: "Tajikistan" },
    { code: "TZ", name: "Tanzania" },
    { code: "TH", name: "Thailand" },
    { code: "TL", name: "Timor-Leste" },
    { code: "TG", name: "Togo" },
    { code: "TK", name: "Tokelau" },
    { code: "TO", name: "Tonga" },
    { code: "TT", name: "Trinidad and Tobago" },
    { code: "TN", name: "Tunisia" },
    { code: "TR", name: "Türkiye" },
    { code: "TM", name: "Turkmenistan" },
    { code: "TC", name: "Turks and Caicos Islands" },
    { code: "TV", name: "Tuvalu" },
    { code: "VI", name: "U.S. Virgin Islands" },
    { code: "UG", name: "Uganda" },
    { code: "UA", name: "Ukraine" },
    { code: "AE", name: "United Arab Emirates" },
    { code: "UY", name: "Uruguay" },
    { code: "UZ", name: "Uzbekistan" },
    { code: "VU", name: "Vanuatu" },
    { code: "VA", name: "Vatican City" },
    { code: "VN", name: "Vietnam" },
    { code: "WF", name: "Wallis and Futuna" },
    { code: "EH", name: "Western Sahara" },
    { code: "YE", name: "Yemen" },
    { code: "ZM", name: "Zambia" },
    { code: "ZW", name: "Zimbabwe" },
] as const;

export type ShipCountryCode = (typeof SHIP_COUNTRIES)[number]["code"];

/** Printful's own state lists (GET /countries) for the countries that need one. */
export const SHIP_REGIONS = {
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
    JP: [
        ["01", "Hokkaido"], ["02", "Aomori"], ["03", "Iwate"], ["04", "Miyagi"],
        ["05", "Akita"], ["06", "Yamagata"], ["07", "Fukushima"], ["08", "Ibaraki"],
        ["09", "Tochigi"], ["10", "Gunma"], ["11", "Saitama"], ["12", "Chiba"],
        ["13", "Tokyo"], ["14", "Kanagawa"], ["15", "Niigata"], ["16", "Toyama"],
        ["17", "Ishikawa"], ["18", "Fukui"], ["19", "Yamanashi"], ["20", "Nagano"],
        ["21", "Gifu"], ["22", "Shizuoka"], ["23", "Aichi"], ["24", "Mie"],
        ["25", "Shiga"], ["26", "Kyoto"], ["27", "Osaka"], ["28", "Hyogo"],
        ["29", "Nara"], ["30", "Wakayama"], ["31", "Tottori"], ["32", "Shimane"],
        ["33", "Okayama"], ["34", "Hiroshima"], ["35", "Yamaguchi"], ["36", "Tokushima"],
        ["37", "Kagawa"], ["38", "Ehime"], ["39", "Kochi"], ["40", "Fukuoka"],
        ["41", "Saga"], ["42", "Nagasaki"], ["43", "Kumamoto"], ["44", "Oita"],
        ["45", "Miyazaki"], ["46", "Kagoshima"], ["47", "Okinawa"],
    ],
} as const;

type RegionCountry = keyof typeof SHIP_REGIONS;

const REGION_ALIASES: Partial<Record<RegionCountry, Record<string, string>>> = {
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
    /** Printful region code for US/CA/AU/JP, empty elsewhere */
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

export function countryNeedsRegion(country: string): country is RegionCountry {
    return Object.prototype.hasOwnProperty.call(SHIP_REGIONS, country);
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
        .replace(/[^A-Z0-9]/g, "");
}

/** "New York", "ny", "N.Y." -> "NY"; anything unknown -> null. */
export function normalizeRegion(country: string, raw: unknown): string | null {
    const code = cleanText(country).toUpperCase();
    if (!countryNeedsRegion(code)) return null;
    const input = cleanText(raw);
    const key = code === "JP" && /^(?:JP-)?\d{1,2}$/i.test(input)
        ? input.replace(/^JP-/i, "").padStart(2, "0")
        : regionKey(input);
    if (!key) return null;
    for (const [regionCode, name] of SHIP_REGIONS[code]) {
        if (key === regionCode || key === regionKey(name)) return regionCode;
    }
    return REGION_ALIASES[code]?.[key] ?? null;
}

// Universal Postal Union, General Addressing Issues, "Countries which do not
// require a postcode", plus Hong Kong and Macao for international deliveries.
const OPTIONAL_POSTAL_CODES = new Set<ShipCountryCode>([
    "AE", "AG", "AO", "AW", "BF", "BI", "BJ", "BO", "BS", "BW", "BZ", "CF",
    "CG", "CI", "CK", "CM", "CW", "DM", "ER", "FJ", "GA", "GD", "GM", "GQ",
    "HK", "JM", "KM", "LY", "ML", "MO", "MR", "QA", "RW", "SB", "SC", "SL",
    "SO", "SR", "ST", "SX", "TD", "TG", "TK", "TO", "TV", "VU", "YE", "ZW",
]);

export function countryNeedsPostalCode(country: string): boolean {
    return !OPTIONAL_POSTAL_CODES.has(country.toUpperCase() as ShipCountryCode);
}

const POSTAL_RULES: Partial<Record<ShipCountryCode, { pattern: RegExp; example: string; format: (v: string) => string }>> = {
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
    JP: {
        pattern: /^\d{3}-?\d{4}$/,
        example: "100-0001",
        format: (v) => v.replace(/^(\d{3})(\d{4})$/, "$1-$2"),
    },
};

export function postalExample(country: string): string {
    return POSTAL_RULES[country as ShipCountryCode]?.example ?? "";
}

/** Uppercases and validates a postcode for the country; null when it can't be right. */
export function normalizePostalCode(country: string, raw: unknown): string | null {
    const code = cleanText(country).toUpperCase();
    if (!isSupportedShipCountry(code)) return null;
    const value = cleanText(raw).toUpperCase();
    if (!value) return countryNeedsPostalCode(code) ? null : "";
    if (value.length > FIELD_LIMITS.zip) return null;
    const rule = POSTAL_RULES[code];
    if (rule) return rule.pattern.test(value) ? rule.format(value) : null;
    // Preserve leading zeros and separators in other international postcodes.
    return /^(?=.*\d)[A-Z0-9]+(?:[ -][A-Z0-9]+)*$/.test(value) ? value : null;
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
            const label = country === "JP" ? "Prefecture" : "State / province";
            return {
                ok: false,
                field: "state",
                error: cleanText(raw.state)
                    ? `Pick your ${label.toLowerCase()} from the list`
                    : `${label} is required`,
            };
        }
        state = region;
    }

    if (countryNeedsPostalCode(country) && !cleanText(raw.zip)) {
        return { ok: false, field: "zip", error: "ZIP / postal code is required" };
    }
    const zip = normalizePostalCode(country, raw.zip);
    if (zip === null) {
        const example = postalExample(country);
        return {
            ok: false,
            field: "zip",
            error: example
                ? `That ZIP / postal code doesn't look right (e.g. ${example})`
                : "Check the postal code for this address",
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
