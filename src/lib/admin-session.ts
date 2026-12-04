import { createHmac, randomBytes, timingSafeEqual } from "crypto";

/**
 * Signed, expiring admin session tokens. The cookie used to be the fixed string
 * "authenticated", which anyone could set by hand. Now it is
 * `v1.<expiresAtMs>.<nonce>.<hmac>`, signed with a key derived from
 * ADMIN_PASSWORD plus a server-only secret, so changing the password logs every
 * session out. No password configured means no sessions at all.
 *
 * Pure (Node crypto only) so src/proxy.ts, the API routes and tests share it.
 */

export const ADMIN_SESSION_COOKIE = "admin_session";
export const ADMIN_SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;

type Env = Record<string, string | undefined>;

function sessionKey(env: Env): Buffer | null {
    const password = env.ADMIN_PASSWORD;
    const secret = env.ADMIN_SESSION_SECRET || env.SUPABASE_SERVICE_ROLE_KEY;
    if (!password || !secret) return null;
    return createHmac("sha256", secret).update(`loaf-admin-session-v1\n${password}`).digest();
}

function sign(key: Buffer, body: string): string {
    return createHmac("sha256", key).update(body).digest("base64url");
}

export function createAdminSessionToken(env: Env = process.env, now: number = Date.now()): string | null {
    const key = sessionKey(env);
    if (!key) return null;
    const body = `v1.${now + ADMIN_SESSION_TTL_SECONDS * 1000}.${randomBytes(16).toString("base64url")}`;
    return `${body}.${sign(key, body)}`;
}

export function verifyAdminSessionToken(token: string | undefined, env: Env = process.env, now: number = Date.now()): boolean {
    if (!token || token.length > 200) return false;
    const key = sessionKey(env);
    if (!key) return false;
    const parts = token.split(".");
    if (parts.length !== 4 || parts[0] !== "v1") return false;
    const expires = Number(parts[1]);
    if (!Number.isFinite(expires) || expires < now) return false;
    const expected = Buffer.from(sign(key, parts.slice(0, 3).join(".")));
    const given = Buffer.from(parts[3]);
    return given.length === expected.length && timingSafeEqual(given, expected);
}

/** Constant-time string comparison for credentials. */
export function safeEqual(a: string, b: string): boolean {
    const ah = createHmac("sha256", "cmp").update(a).digest();
    const bh = createHmac("sha256", "cmp").update(b).digest();
    return timingSafeEqual(ah, bh) && a.length === b.length;
}
