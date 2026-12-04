import "server-only";

import { createPayPalModeResolver, directPayPalEmail, paypalApiBase, type PayPalHealth } from "./shop-paypal.ts";

const { NEXT_PUBLIC_PAYPAL_CLIENT_ID, PAYPAL_CLIENT_SECRET, PAYPAL_MODE } = process.env;

// PayPal API URLs - controlled by PAYPAL_MODE environment variable
// Set PAYPAL_MODE=live for production, or leave unset/sandbox for testing
const base = paypalApiBase(PAYPAL_MODE);

/**
 * Generate an OAuth 2.0 access token for the PayPal API.
 * @see https://developer.paypal.com/api/rest/authentication/
 */
export async function generateAccessToken() {
    try {
        if (!NEXT_PUBLIC_PAYPAL_CLIENT_ID || !PAYPAL_CLIENT_SECRET) {
            throw new Error("MISSING_API_CREDENTIALS");
        }

        const auth = Buffer.from(
            NEXT_PUBLIC_PAYPAL_CLIENT_ID + ":" + PAYPAL_CLIENT_SECRET
        ).toString("base64");

        const response = await fetch(`${base}/v1/oauth2/token`, {
            method: "POST",
            body: "grant_type=client_credentials",
            headers: {
                Authorization: `Basic ${auth}`,
            },
        });

        const data = await response.json();
        return data.access_token;
    } catch (error) {
        console.error("Failed to generate Access Token:", error);
    }
}

export const PAYPAL_API_BASE = base;

/**
 * Which PayPal checkout buyers get: "automatic" (Smart Buttons, server create + capture) only
 * while the configured keys authenticate against the configured mode, otherwise "direct"
 * (order saved as awaiting payment, buyer pays Shadow's PayPal on paypal.com). Cached for a
 * few minutes per server instance. Set PAYPAL_CHECKOUT_MODE=direct to always use direct pay.
 */
const resolver = createPayPalModeResolver({
    env: () => process.env,
    fetchImpl: (input, init) => fetch(input, init),
    onChange: (health) => {
        const line = `PayPal checkout mode: ${health.mode} (${health.reason})`;
        // console.error survives the production console stripping (next.config.ts): broken
        // keys are worth seeing in the logs even though buyers still get direct pay.
        if (health.mode === "direct" && health.reason !== "PAYPAL_CHECKOUT_MODE=direct") console.error(line);
        else console.info(line);
    },
});

export function getPayPalCheckoutMode(): Promise<PayPalHealth> {
    return resolver.resolve();
}

/** The PayPal account direct payments go to (NEXT_PUBLIC_PAYPAL_DIRECT_EMAIL, else shadow@loafmuzik.com) */
export function getDirectPayPalEmail(): string {
    return directPayPalEmail(process.env);
}
