import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { verifyAdminRequestAsync } from '@/lib/auth/admin';

export async function GET(request: Request) {
  try {
    const auth = await verifyAdminRequestAsync(request, ['super_admin']);
    if (!auth.ok) {
      return NextResponse.json(
        { success: false, error: auth.status === 403 ? 'Forbidden: Super Admin access required' : 'Unauthorized: Admin authentication required' },
        { status: auth.status }
      );
    }

    const diagnostics = await db.getSystemDiagnostics();
    return NextResponse.json({ success: true, data: diagnostics });
  } catch (err) {
    console.error('Failed to run system diagnostics:', err);
    return NextResponse.json({ success: false, error: 'Diagnostics check failed' }, { status: 500 });
  }
}
