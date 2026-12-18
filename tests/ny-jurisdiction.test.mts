import { describe, test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { lookupNYJurisdiction, NYJurisdictionError } from "../src/lib/ny-jurisdiction.ts";

const address = { street: "1 Main St", city: "Brooklyn", zip: "11201-1234", state: "NY", country: "US" as const };

function match(county: string, zip: string, type = "PointAddress") {
    return {
        attributes: { Addr_type: type, Status: "M", Region: "NY", Postal: zip, CountyName: county },
        location: { x: 457165.13, y: 4708976.4 },
        score: 100,
    };
}

function stubLookup(t: TestContext, ...replies: unknown[]) {
    return t.mock.method(globalThis, "fetch", async () => {
        const reply = replies.shift();
        if (reply instanceof Error) throw reply;
        return Response.json(reply);
    });
}

describe("NY delivery tax jurisdiction", () => {
    test("uses the ZIP5 and street address, ignores duplicate matches and keeps personal data out of URLs", async (t) => {
        const point = match("Kings", "11201");
        const fetch = stubLookup(t, { candidates: [point, point, match("Kings", "11201", "StreetAddress")] });
        assert.deepEqual(await lookupNYJurisdiction(address), { county: "Kings", city: "" });
        assert.equal(fetch.mock.callCount(), 1);
        const [url, options] = fetch.mock.calls[0].arguments;
        assert.ok(String(url).endsWith("/findAddressCandidates"));
        assert.equal(options?.method, "POST");
        assert.equal(options?.cache, "no-store");
        assert.ok(options?.body instanceof URLSearchParams);
        assert.equal(options.body.get("Postal"), "11201");
        assert.equal(options.body.get("Address"), address.street);
    });

    test("rejects centroids, conflicting counties, poor matches and high scores with incorrect ZIPs", async (t) => {
        const point = match("Kings", "11201");
        const cases = [[], [match("Kings", "11201", "Postal")], [point, match("Queens", "11201")],
            [{ ...point, score: 72 }], [match("Kings", "11202")]];
        stubLookup(t, ...cases.map((candidates) => ({ candidates })));
        for (let i = 0; i < cases.length; i++) {
            await assert.rejects(lookupNYJurisdiction(address), { name: "NYJurisdictionError", statusCode: 400 });
        }
    });

    test("normalizes the spelling of St. Lawrence to match the NY rate tables", async (t) => {
        stubLookup(t, { candidates: [match("St Lawrence", "13617")] });
        const canton = { ...address, city: "Canton", zip: "13617" };
        assert.deepEqual(await lookupNYJurisdiction(canton), { county: "St. Lawrence", city: "" });
    });

    for (const [county, city, zip] of [["Chenango", "Norwich", "13815"], ["Westchester", "Yonkers", "10701"]]) {
        test(`checks the city boundary for ${city}, even when the same postal city appears outside it`, async (t) => {
            const target = { ...address, city, zip };
            const point = match(county, zip);
            const candidates = [point, point, { ...match(county, zip, "StreetAddress"), location: { x: 1, y: 2 } }];
            const area = (kind: string) => ({ attributes: { COUNTY: county, NAME: city, MUNI_TYPE: kind } });
            const fetch = stubLookup(t,
                { candidates }, { features: [area("city")] },
                { candidates }, { features: [area("town")] },
                { candidates }, { features: [area("city"), area("town")] },
            );
            assert.deepEqual(await lookupNYJurisdiction(target), { county, city });
            const options = fetch.mock.calls[1].arguments[1];
            assert.ok(options?.body instanceof URLSearchParams);
            assert.equal(options.body.get("geometry"), "457165.13,4708976.4");
            assert.deepEqual(await lookupNYJurisdiction(target), { county, city: "" });
            await assert.rejects(lookupNYJurisdiction(target), { statusCode: 400 });
        });
    }

    test("lookup outages never become a tax exemption or expose the shipping address", async (t) => {
        stubLookup(t, new Error(address.street), { error: { message: address.street } }, {});
        for (let i = 0; i < 3; i++) {
            await assert.rejects(lookupNYJurisdiction(address), (error) =>
                error instanceof NYJurisdictionError && error.statusCode === 503 && !error.message.includes(address.street)
            );
        }
    });
});
