import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
    createAdminSessionToken,
    safeEqual,
    verifyAdminSessionToken,
} from "../src/lib/admin-session.ts";

const env = { ADMIN_PASSWORD: "correct horse battery staple", SUPABASE_SERVICE_ROLE_KEY: "server-only-secret" };

describe("admin session cookie", () => {
    test("the old fixed cookie value no longer grants access", () => {
        assert.equal(verifyAdminSessionToken("authenticated", env), false);
        assert.equal(verifyAdminSessionToken(undefined, env), false);
        assert.equal(verifyAdminSessionToken("", env), false);
    });

    test("a signed token verifies until it expires", () => {
        const now = Date.UTC(2026, 11, 4);
        const token = createAdminSessionToken(env, now);
        assert.ok(token);
        assert.equal(verifyAdminSessionToken(token, env, now + 1000), true);
        assert.equal(verifyAdminSessionToken(token, env, now + 8 * 24 * 60 * 60 * 1000), false);
    });

    test("tampering, a changed password or a missing password all reject", () => {
        const token = createAdminSessionToken(env)!;
        const [v, , nonce, sig] = token.split(".");
        const extended = `${v}.${Date.now() + 365 * 24 * 60 * 60 * 1000}.${nonce}.${sig}`;
        assert.equal(verifyAdminSessionToken(extended, env), false);
        assert.equal(verifyAdminSessionToken(token, { ...env, ADMIN_PASSWORD: "new password" }), false);
        assert.equal(verifyAdminSessionToken(token, { SUPABASE_SERVICE_ROLE_KEY: "server-only-secret" }), false);
        assert.equal(createAdminSessionToken({ SUPABASE_SERVICE_ROLE_KEY: "x" }), null);
        assert.equal(createAdminSessionToken({ ADMIN_PASSWORD: "x" }), null);
    });

    test("safeEqual compares exactly", () => {
        assert.equal(safeEqual("abc", "abc"), true);
        assert.equal(safeEqual("abc", "abcd"), false);
        assert.equal(safeEqual("", ""), true);
    });
});
