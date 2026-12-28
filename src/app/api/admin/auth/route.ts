import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import {
  createAdminSessionToken,
  checkAdminRateLimit,
  recordAdminAuthFailure,
  clearAdminRateLimit,
} from '@/lib/auth/admin';
import { checkRateLimitAsync } from '@/lib/security/rate-limit';

export async function POST(request: NextRequest) {
  try {
    const ip =
      request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
      request.headers.get('x-real-ip') ||
      '127.0.0.1';

    // Shared DB-backed + local rate limit check
    const sharedLimit = await checkRateLimitAsync(`admin_auth:${ip}`, 5, 900, 900);
    const localLimit = checkAdminRateLimit(ip);
    if (!sharedLimit.allowed || !localLimit.allowed) {
      const retry = Math.max(sharedLimit.retryAfterSeconds || 0, localLimit.retryAfterSeconds || 900);
      return NextResponse.json(
        {
          success: false,
          error: `Too many failed attempts. Administrative access locked. Please retry in ${retry} seconds.`,
        },
        {
          status: 429,
          headers: {
            'Retry-After': String(retry),
          },
        }
      );
    }

    const body = await request.json().catch(() => ({}));
    const { loginId, password, passcode } = body;

    let authResult: { valid: boolean; loginId: string; role: 'super_admin' | 'poll_manager' | 'moderator' } = {
      valid: false,
      loginId: '',
      role: 'super_admin',
    };

    if (loginId && password && typeof loginId === 'string' && typeof password === 'string') {
      authResult = await db.authenticateAdmin(loginId.trim(), password);
    } else if (passcode && typeof passcode === 'string') {
      const account = await db.getAdminAccount();
      authResult = await db.authenticateAdmin(account.loginId, passcode);
    } else {
      return NextResponse.json(
        { success: false, error: 'Login ID and password are required' },
        { status: 400 }
      );
    }

    if (authResult.valid) {
      clearAdminRateLimit(ip);

      await db.recordAuditEvent('admin_login', undefined, {
        timestamp: new Date().toISOString(),
        loginId: authResult.loginId || 'admin',
        role: authResult.role,
        success: true,
      });

      const sessionToken = createAdminSessionToken({
        loginId: authResult.loginId,
        adminRole: authResult.role,
      });

      const response = NextResponse.json({
        success: true,
        message: 'Authenticated successfully',
        token: sessionToken,
        user: {
          loginId: authResult.loginId,
          role: authResult.role,
        },
      });

      response.cookies.set('meravote_admin_token', sessionToken, {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        path: '/',
        maxAge: 4 * 60 * 60,
      });

      return response;
    }

    recordAdminAuthFailure(ip);

    await db.recordAuditEvent('admin_login', undefined, {
      timestamp: new Date().toISOString(),
      loginId: typeof loginId === 'string' ? loginId.slice(0, 60) : 'unknown',
      success: false,
    });

    return NextResponse.json(
      {
        success: false,
        error: 'Invalid administrative credentials. Access denied.',
      },
      { status: 401 }
    );
  } catch (err) {
    console.error('Admin auth error:', err);
    return NextResponse.json(
      { success: false, error: 'Authentication service error' },
      { status: 500 }
    );
  }
}
