import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { verifyAdminRequestAsync } from '@/lib/auth/admin';

export async function POST(request: Request) {
  try {
    const auth = await verifyAdminRequestAsync(request, ['super_admin']);
    if (!auth.ok) {
      return NextResponse.json(
        { success: false, error: auth.status === 403 ? 'Forbidden: Super Admin access required' : 'Unauthorized: Admin authentication required' },
        { status: auth.status }
      );
    }

    const summary = await db.purgeExpiredData();
    return NextResponse.json({
      success: true,
      message: 'Cryptographic retention purge completed.',
      summary,
    });
  } catch (err) {
    console.error('Manual retention purge failed:', err);
    return NextResponse.json({ success: false, error: 'Retention purge failed' }, { status: 500 });
  }
}
