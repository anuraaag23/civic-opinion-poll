import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { verifyAdminRequestAsync } from '@/lib/auth/admin';

const RESERVED_SLUGS = new Set([
  'admin',
  'pm',
  'cm',
  'polls',
  'audit',
  'about',
  'how-it-works',
  'how-to-use',
  'safety',
  'privacy',
  'terms',
  'support',
  'api',
]);

export async function GET(request: Request) {
  try {
    const auth = await verifyAdminRequestAsync(request, ['super_admin']);
    if (!auth.ok) {
      return NextResponse.json(
        { success: false, error: auth.status === 403 ? 'Forbidden: Super Admin access required' : 'Unauthorized: Admin authentication required' },
        { status: auth.status }
      );
    }

    const account = await db.getAdminAccount();
    return NextResponse.json({
      success: true,
      data: {
        loginId: account.loginId,
        adminPathSlug: account.adminPathSlug,
        updatedAt: account.updatedAt,
      },
    });
  } catch (err) {
    console.error('Failed to get admin account info:', err);
    return NextResponse.json(
      { success: false, error: 'Failed to retrieve admin account' },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  try {
    const auth = await verifyAdminRequestAsync(request, ['super_admin']);
    if (!auth.ok) {
      return NextResponse.json(
        { success: false, error: auth.status === 403 ? 'Forbidden: Super Admin access required' : 'Unauthorized: Admin authentication required' },
        { status: auth.status }
      );
    }

    const body = await request.json().catch(() => ({}));
    const { currentPassword, newLoginId, newPassword, newAdminPathSlug } = body;

    if (!currentPassword || typeof currentPassword !== 'string') {
      return NextResponse.json(
        { success: false, error: 'Current password is required to verify your identity' },
        { status: 400 }
      );
    }

    const currentAccount = await db.getAdminAccount();
    const isCurrentValid = await db.verifyAdminLogin(currentAccount.loginId, currentPassword);
    if (!isCurrentValid) {
      return NextResponse.json(
        { success: false, error: 'Current password is incorrect. Verification failed.' },
        { status: 403 }
      );
    }

    if (newPassword && newPassword.length < 8) {
      return NextResponse.json(
        { success: false, error: 'New password must be at least 8 characters long.' },
        { status: 400 }
      );
    }

    let cleanSlug: string | undefined;
    if (typeof newAdminPathSlug === 'string' && newAdminPathSlug.trim()) {
      cleanSlug = newAdminPathSlug.trim().toLowerCase().replace(/^\/+|\/+$/g, '').replace(/^@/, '');
      if (!/^[a-z0-9][a-z0-9-]{2,60}$/.test(cleanSlug)) {
        return NextResponse.json(
          { success: false, error: 'Admin URL slug must be 3–60 lowercase letters, numbers, or hyphens.' },
          { status: 400 }
        );
      }
      if (RESERVED_SLUGS.has(cleanSlug)) {
        return NextResponse.json(
          { success: false, error: `"/${cleanSlug}" is a reserved route and cannot be used as the admin slug.` },
          { status: 400 }
        );
      }
    }

    const updated = await db.updateAdminAccount({
      loginId: newLoginId,
      password: newPassword,
      adminPathSlug: cleanSlug,
    });

    return NextResponse.json({
      success: true,
      message: 'Admin credentials and security path successfully updated. Dynamic slug takes effect within 60 seconds.',
      data: {
        loginId: updated.loginId,
        adminPathSlug: updated.adminPathSlug,
        updatedAt: updated.updatedAt,
      },
    });
  } catch (err) {
    console.error('Failed to update admin account:', err);
    return NextResponse.json(
      { success: false, error: 'Failed to update admin account credentials' },
      { status: 500 }
    );
  }
}
