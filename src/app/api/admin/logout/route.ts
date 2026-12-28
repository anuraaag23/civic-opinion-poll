import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { extractAdminTokenFromRequest, verifyAdminSessionDetails } from '@/lib/auth/admin';

export async function POST(request: Request) {
  try {
    const token = extractAdminTokenFromRequest(request);
    const claims = verifyAdminSessionDetails(token);
    if (claims.valid && claims.nonce && claims.exp) {
      await db.revokeAdminToken(claims.nonce, claims.exp);
      await db.recordAuditEvent('admin_logout', undefined, {
        loginId: claims.loginId || 'admin',
      });
    }

    const response = NextResponse.json({
      success: true,
      message: 'Signed out and session token revoked.',
    });
    response.cookies.set('meravote_admin_token', '', {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/',
      maxAge: 0,
    });
    return response;
  } catch {
    return NextResponse.json({ success: false, error: 'Failed to revoke session' }, { status: 500 });
  }
}
