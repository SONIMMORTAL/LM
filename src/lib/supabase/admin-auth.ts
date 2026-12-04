import { cookies } from 'next/headers';
import {
    ADMIN_SESSION_COOKIE,
    ADMIN_SESSION_TTL_SECONDS,
    createAdminSessionToken,
    safeEqual,
    verifyAdminSessionToken,
} from '@/lib/admin-session';

// Password admin login. ADMIN_PASSWORD must be set in the environment: there is
// deliberately no built-in default (the old one is visible in the public repo).
// The session cookie is a signed, expiring token (see lib/admin-session.ts).

const ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'loafrecords1@gmail.com';

export async function verifyAdminCredentials(email: string, password: string): Promise<boolean> {
    const expected = process.env.ADMIN_PASSWORD;
    if (!expected || typeof email !== 'string' || typeof password !== 'string') return false;
    const emailOk = safeEqual(email.trim().toLowerCase(), ADMIN_EMAIL.toLowerCase());
    const passwordOk = safeEqual(password, expected);
    return emailOk && passwordOk;
}

// Keep for backwards compatibility
export async function verifyAdminPassword(password: string): Promise<boolean> {
    const expected = process.env.ADMIN_PASSWORD;
    return !!expected && typeof password === 'string' && safeEqual(password, expected);
}

export async function createAdminSession(): Promise<boolean> {
    const token = createAdminSessionToken();
    if (!token) {
        console.error('Admin login refused: ADMIN_PASSWORD and a server secret must be configured');
        return false;
    }
    const cookieStore = await cookies();
    cookieStore.set(ADMIN_SESSION_COOKIE, token, {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        maxAge: ADMIN_SESSION_TTL_SECONDS,
        path: '/',
    });
    return true;
}

export async function destroyAdminSession(): Promise<void> {
    const cookieStore = await cookies();
    cookieStore.delete(ADMIN_SESSION_COOKIE);
}

export async function isAdminAuthenticated(): Promise<boolean> {
    const cookieStore = await cookies();
    return verifyAdminSessionToken(cookieStore.get(ADMIN_SESSION_COOKIE)?.value);
}
