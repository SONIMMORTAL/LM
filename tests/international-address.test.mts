import assert from "node:assert/strict";
import { test } from "node:test";

import {
    countryNeedsPostalCode,
    countryNeedsRegion,
    isSupportedShipCountry,
    normalizePostalCode,
    normalizeRegion,
    normalizeShippingAddress,
    postalExample,
    SHIP_COUNTRIES,
    SHIP_REGIONS,
} from "../src/lib/shop-address.ts";

test("the original destinations stay first and the international list has unique codes", () => {
    const codes = SHIP_COUNTRIES.map(({ code }) => code);
    assert.deepEqual(codes.slice(0, 6), ["US", "CA", "GB", "AU", "DE", "FR"]);
    assert.equal(new Set(codes).size, codes.length);
    for (const country of ["MX", "IN", "ZA", "IE", "JP", "AE", "HK", "SG", "NZ", "XK", "UY", "NG"]) {
        assert.ok(isSupportedShipCountry(country), country);
    }
    assert.deepEqual(codes.filter(countryNeedsRegion), ["US", "CA", "AU", "JP"]);
});

test("reject restricted, obsolete, uninhabited and unsupported destinations before quoting", () => {
    for (const country of ["BY", "CU", "EC", "IR", "KP", "RU", "SY", "VE", "BR", "AN", "AQ", "HM", "UM", "ZZ"]) {
        assert.equal(isSupportedShipCountry(country), false, country);
        const result = normalizeShippingAddress({ country, street: "1 Main Street", city: "Test", zip: "12345" });
        assert.ok(!result.ok && result.field === "country", country);
        assert.equal(normalizePostalCode(country, "12345"), null);
    }
});

test("Japanese addresses require Printful prefecture codes 01–47 and seven postal digits", () => {
    assert.equal(SHIP_REGIONS.JP.length, 47);
    SHIP_REGIONS.JP.forEach(([code, name], index) => {
        assert.equal(code, String(index + 1).padStart(2, "0"));
        assert.equal(normalizeRegion("JP", name), code);
        assert.equal(normalizeRegion("JP", code), code);
    });
    assert.equal(normalizeRegion("JP", "JP-01"), "01");
    assert.equal(normalizeRegion("JP", 1), "01");
    const address = { country: "jp", street: "1-1 Chiyoda", city: "Chiyoda", zip: "1000001" };
    for (const state of ["Tōkyō", "13"]) {
        const result = normalizeShippingAddress({ ...address, state });
        assert.ok(result.ok);
        assert.deepEqual(result.value, { ...address, country: "JP", state: "13", zip: "100-0001" });
    }
    for (const state of ["", "00", "48", "NY"]) {
        const result = normalizeShippingAddress({ ...address, state });
        assert.ok(!result.ok && result.field === "state" && /prefecture/i.test(result.error));
    }
    assert.equal(normalizePostalCode("JP", "100-0001"), "100-0001");
    assert.equal(normalizePostalCode("JP", "100-001"), null);
});

test("countries without postcodes accept blank or omitted codes without inventing a value", () => {
    for (const country of ["AE", "HK", "MO", "QA"]) {
        assert.equal(countryNeedsPostalCode(country), false);
        for (const zip of [undefined, "  ", "12345"]) {
            const result = normalizeShippingAddress({ country, street: "1 Main Street", city: "Central", zip });
            assert.ok(result.ok && result.value.zip === (zip?.trim() ?? ""), country);
        }
        assert.equal(normalizePostalCode(country, "!!!"), null);
    }
});

test("international codes preserve leading zeros, spaces and hyphens and reject malformed input", () => {
    for (const [country, zip] of [["PL", "00-001"], ["NL", "1012 LG"], ["IE", "D02 X285"], ["IT", "00100"]]) {
        assert.equal(countryNeedsPostalCode(country), true);
        assert.equal(postalExample(country), "");
        const address = { country, street: "1 Main Street", city: "Central", state: "NY" };
        const result = normalizeShippingAddress({ ...address, zip: zip.toLowerCase() });
        assert.ok(result.ok && result.value.zip === zip && result.value.state === "", country);
        for (const invalid of ["", "bad", "12@34", "1".repeat(21)]) {
            const bad = normalizeShippingAddress({ ...address, zip: invalid });
            assert.ok(!bad.ok && bad.field === "zip" && !bad.error.includes("e.g."), country);
        }
    }
});

test("strict formats still apply to the original six countries", () => {
    for (const country of ["US", "CA", "GB", "AU", "DE", "FR"]) {
        const example = postalExample(country);
        assert.ok(example);
        assert.equal(normalizePostalCode(country, example), example);
        assert.equal(normalizePostalCode(country, "00-001"), null);
        assert.equal(normalizePostalCode(country, ""), null);
    }
});
