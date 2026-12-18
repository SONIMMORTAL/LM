import type { NormalizedShippingAddress } from "./shop-address.ts";

// Public NYS GeoHub services: https://gis.ny.gov/migration-web-services
const GEOHUB = "https://nysgeohub.ny.gov/arcgis/rest/services";
const GEOCODER = `${GEOHUB}/Geocoder/NYS_Geocoder/GeocodeServer/findAddressCandidates`;
const MUNICIPALITIES = `${GEOHUB}/Boundaries/NYS_Civil_Boundaries/FeatureServer/6/query`;
const NY_COORDINATES = "26918"; // NAD83 / UTM zone 18N, shared by both requests

export class NYJurisdictionError extends Error {
    readonly statusCode: 400 | 503;

    constructor(statusCode: 400 | 503) {
        super(statusCode === 400
            ? "We couldn't verify the New York tax district. Check the street address, city and ZIP code."
            : "New York tax lookup is unavailable. Please try again in a minute.");
        this.name = "NYJurisdictionError";
        this.statusCode = statusCode;
    }
}

async function queryGeoHub<T>(endpoint: string, fields: Record<string, string>): Promise<T> {
    try {
        const response = await fetch(endpoint, {
            method: "POST",
            body: new URLSearchParams({ ...fields, f: "json" }),
            cache: "no-store",
            signal: AbortSignal.timeout(5_000),
        });
        if (response.ok) {
            const data = await response.json();
            if (data && !data.error) return data;
        }
    } catch {
        // Do not log or expose third-party errors that may include the address.
    }
    throw new NYJurisdictionError(503);
}

interface Candidate {
    score: number;
    location: { x: number; y: number };
    attributes: { Status: string; Addr_type: string; Region: string; Postal: string; CountyName: string };
}

interface Municipality {
    attributes: { NAME: string; MUNI_TYPE: string; COUNTY: string };
}

/** The postal city and ZIP alone do not identify a NY sales tax district. */
export async function lookupNYJurisdiction(address: NormalizedShippingAddress): Promise<{ county: string; city: string }> {
    if (address.country !== "US" || address.state !== "NY") throw new NYJurisdictionError(400);
    const zip = address.zip.slice(0, 5);
    const { candidates } = await queryGeoHub<{ candidates: Candidate[] }>(GEOCODER, {
        Address: address.street,
        City: address.city,
        Region: "NY",
        Postal: zip,
        outFields: "Status,Addr_type,Region,Postal,CountyName",
        outSR: NY_COORDINATES,
        maxLocations: "10",
    });
    if (!Array.isArray(candidates)) throw new NYJurisdictionError(503);

    // The composite locator returns duplicates and both building and interpolated
    // street matches. Never fall back to a city or ZIP centroid.
    const matches = candidates.filter((c) => {
        const a = c?.attributes;
        return a?.Status === "M" && a.Region === "NY" && a.Postal === zip
            && ["PointAddress", "Subaddress", "StreetAddress"].includes(a.Addr_type)
            && typeof a.CountyName === "string" && a.CountyName.trim()
            && Number.isFinite(c.score) && c.score >= 95
            && Number.isFinite(c.location?.x) && Number.isFinite(c.location?.y);
    });
    const topScore = Math.max(...matches.map((c) => c.score));
    const best = matches.filter((c) => c.score === topScore);
    const county = best[0]?.attributes.CountyName;
    if (!county || best.some((c) => c.attributes.CountyName !== county)) throw new NYJurisdictionError(400);

    // Only these cities differ from their counties in NY publications 718/718-C.
    // In particular, the town and city of Norwich share a name and a ZIP.
    if (county !== "Chenango" && county !== "Westchester") {
        return { county: county === "St Lawrence" ? "St. Lawrence" : county, city: "" };
    }
    const buildings = best.filter((c) => c.attributes.Addr_type !== "StreetAddress");
    const points = buildings.length ? buildings : best;
    const { x, y } = points[0].location;
    if (points.some((c) => c.location.x !== x || c.location.y !== y)) throw new NYJurisdictionError(400);

    const { features } = await queryGeoHub<{ features: Municipality[] }>(MUNICIPALITIES, {
        geometry: `${x},${y}`,
        geometryType: "esriGeometryPoint",
        inSR: NY_COORDINATES,
        outFields: "NAME,MUNI_TYPE,COUNTY",
        returnGeometry: "false",
    });
    if (!Array.isArray(features)) throw new NYJurisdictionError(503);
    const place = features[0]?.attributes;
    if (features.length !== 1 || place?.COUNTY !== county || !place.NAME || !["city", "town"].includes(place.MUNI_TYPE)) {
        throw new NYJurisdictionError(400);
    }
    const exception = county === "Chenango" ? "Norwich" : "Yonkers";
    return { county, city: place.MUNI_TYPE === "city" && place.NAME === exception ? exception : "" };
}
