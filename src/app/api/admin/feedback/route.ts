import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { verifyAdminRequestAsync } from '@/lib/auth/admin';
import { sanitizeText } from '@/lib/utils/sanitize';
import { FeedbackStatus } from '@/lib/types';

export async function GET(request: NextRequest) {
  const auth = await verifyAdminRequestAsync(request, ['super_admin', 'moderator', 'poll_manager']);
  if (!auth.ok) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: auth.status });
  }

  const { searchParams } = new URL(request.url);
  const statusParam = searchParams.get('status');
  const status: FeedbackStatus | undefined =
    statusParam === 'OPEN' || statusParam === 'RESOLVED' || statusParam === 'ARCHIVED'
      ? statusParam
      : undefined;

  const messages = await db.listFeedbackMessages(status);
  return NextResponse.json({ success: true, data: messages });
}

export async function PATCH(request: NextRequest) {
  const auth = await verifyAdminRequestAsync(request, ['super_admin', 'moderator']);
  if (!auth.ok) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: auth.status });
  }

  const body = await request.json().catch(() => ({}));
  const { id, status, adminNote } = body;
  if (!id || typeof id !== 'string') {
    return NextResponse.json({ success: false, error: 'Feedback ID is required' }, { status: 400 });
  }

  const validStatus: FeedbackStatus | undefined =
    status === 'OPEN' || status === 'RESOLVED' || status === 'ARCHIVED' ? status : undefined;

  const updated = await db.updateFeedbackMessage(id, {
    status: validStatus,
    adminNote: typeof adminNote === 'string' ? sanitizeText(adminNote, 500) : undefined,
  });
  return NextResponse.json({ success: true, data: updated });
}

export async function DELETE(request: NextRequest) {
  const auth = await verifyAdminRequestAsync(request, ['super_admin', 'moderator']);
  if (!auth.ok) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: auth.status });
  }

  const { searchParams } = new URL(request.url);
  const id = searchParams.get('id');
  if (!id) {
    return NextResponse.json({ success: false, error: 'Feedback ID is required' }, { status: 400 });
  }

  await db.deleteFeedbackMessage(id);
  return NextResponse.json({ success: true });
}
