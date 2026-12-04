import { NextResponse } from 'next/server';
import { verifyAdminCredentials, createAdminSession } from '@/lib/supabase/admin-auth';
import { RateLimiter } from '@/lib/rate-limit';

// Marking an order Paid sends downloads and Printful drafts, so slow down password guessing.
const limiter = new RateLimiter(10, 15 * 60 * 1000);

export async function POST(request: Request) {
    const ip = request.headers.get('x-forwarded-for')?.split(',')[0].trim() || 'unknown';
    const limit = limiter.check(`admin_login_${ip}`);
    if (!limit.success) {
        return NextResponse.json({ error: 'Too many login attempts' }, { status: 429, headers: limit.headers });
    }

    try {
        const { email, password } = await request.json();

        if (!process.env.ADMIN_PASSWORD) {
            return NextResponse.json(
                { error: 'Admin login is not set up on the server: ADMIN_PASSWORD is missing.' },
                { status: 500 }
            );
        }

        if (await verifyAdminCredentials(email, password)) {
            if (!(await createAdminSession())) {
                return NextResponse.json(
                    { error: 'Admin login is not set up on the server: ADMIN_SESSION_SECRET (or SUPABASE_SERVICE_ROLE_KEY) is missing.' },
                    { status: 500 }
                );
            }
            return NextResponse.json({ success: true });
        }

        return NextResponse.json({ error: 'Invalid credentials' }, { status: 401 });
    } catch {
        return NextResponse.json({ error: 'Server error' }, { status: 500 });
    }
}
