import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { verifyAdminRequestAsync } from '@/lib/auth/admin';
import { AdminRole } from '@/lib/types';

function parseRole(raw: unknown): AdminRole {
  return raw === 'poll_manager' || raw === 'moderator' ? raw : 'super_admin';
}

export async function GET(request: NextRequest) {
  try {
    const auth = await verifyAdminRequestAsync(request, ['super_admin']);
    if (!auth.ok) {
      return NextResponse.json(
        { success: false, error: auth.status === 403 ? 'Forbidden: Super Admin access required.' : 'Unauthorized: Administrative session required.' },
        { status: auth.status }
      );
    }

    const users = await db.listAdminUsers();
    return NextResponse.json({ success: true, users });
  } catch (err) {
    console.error('Failed to retrieve admin users:', err);
    return NextResponse.json(
      { success: false, error: 'Internal server error retrieving admin users.' },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const auth = await verifyAdminRequestAsync(request, ['super_admin']);
    if (!auth.ok) {
      return NextResponse.json(
        { success: false, error: auth.status === 403 ? 'Forbidden: Super Admin access required.' : 'Unauthorized: Administrative session required.' },
        { status: auth.status }
      );
    }

    const body = await request.json().catch(() => ({}));
    const { loginId, password, displayName, role } = body;

    if (!loginId || typeof loginId !== 'string' || loginId.trim().length < 3) {
      return NextResponse.json(
        { success: false, error: 'Admin Login ID must be at least 3 characters.' },
        { status: 400 }
      );
    }

    if (!password || typeof password !== 'string' || password.trim().length < 8) {
      return NextResponse.json(
        { success: false, error: 'Password must be at least 8 characters.' },
        { status: 400 }
      );
    }

    const newUser = await db.createAdminUser({
      loginId: loginId.trim(),
      password: password.trim(),
      displayName: typeof displayName === 'string' ? displayName.trim() : undefined,
      role: parseRole(role),
    });

    return NextResponse.json({
      success: true,
      message: 'New administrator account created successfully.',
      user: newUser,
    });
  } catch (err) {
    console.error('Failed to create admin user:', err);
    return NextResponse.json(
      { success: false, error: 'Failed to create administrator account.' },
      { status: 500 }
    );
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const auth = await verifyAdminRequestAsync(request, ['super_admin']);
    if (!auth.ok) {
      return NextResponse.json(
        { success: false, error: auth.status === 403 ? 'Forbidden: Super Admin access required.' : 'Unauthorized: Administrative session required.' },
        { status: auth.status }
      );
    }

    const body = await request.json().catch(() => ({}));
    const { id, displayName, role, isActive, password } = body;

    if (!id || typeof id !== 'string') {
      return NextResponse.json({ success: false, error: 'Missing admin user ID.' }, { status: 400 });
    }

    if (password !== undefined && (typeof password !== 'string' || (password.trim().length > 0 && password.trim().length < 8))) {
      return NextResponse.json({ success: false, error: 'Password must be at least 8 characters.' }, { status: 400 });
    }

    const updated = await db.updateAdminUser(id, {
      displayName: typeof displayName === 'string' ? displayName : undefined,
      role: role !== undefined ? parseRole(role) : undefined,
      isActive: typeof isActive === 'boolean' ? isActive : undefined,
      password: typeof password === 'string' && password.trim().length >= 8 ? password : undefined,
    });

    return NextResponse.json({
      success: true,
      message: 'Administrator account updated successfully.',
      user: updated,
    });
  } catch (err) {
    console.error('Failed to update admin user:', err);
    return NextResponse.json(
      { success: false, error: 'Failed to update administrator account.' },
      { status: 500 }
    );
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const auth = await verifyAdminRequestAsync(request, ['super_admin']);
    if (!auth.ok) {
      return NextResponse.json(
        { success: false, error: auth.status === 403 ? 'Forbidden: Super Admin access required.' : 'Unauthorized: Administrative session required.' },
        { status: auth.status }
      );
    }

    const body = await request.json().catch(() => ({}));
    const { id } = body;

    if (!id || typeof id !== 'string') {
      return NextResponse.json(
        { success: false, error: 'Missing admin user ID.' },
        { status: 400 }
      );
    }

    await db.deleteAdminUser(id);

    return NextResponse.json({
      success: true,
      message: 'Administrator account deleted successfully.',
    });
  } catch (err) {
    console.error('Failed to delete admin user:', err);
    return NextResponse.json(
      { success: false, error: 'Failed to delete administrator account.' },
      { status: 500 }
    );
  }
}
