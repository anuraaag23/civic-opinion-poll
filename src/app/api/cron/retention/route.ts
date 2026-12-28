import crypto from 'crypto';
import { NextResponse } from 'next/server';
import { db } from '@/lib/db';

function isCronAuthorized(request: Request): boolean {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) return false;
  const header = request.headers.get('authorization') || '';
  const expected = `Bearer ${cronSecret}`;
  const hashA = crypto.createHash('sha256').update(header).digest();
  const hashB = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

export async function GET(request: Request) {
  if (!process.env.CRON_SECRET) {
    return NextResponse.json({ success: false, error: 'CRON_SECRET is not configured' }, { status: 503 });
  }
  if (!isCronAuthorized(request)) {
    return NextResponse.json({ success: false, error: 'Unauthorized cron request' }, { status: 401 });
  }

  try {
    const summary = await db.purgeExpiredData();
    return NextResponse.json({ success: true, summary });
  } catch (err) {
    console.error('Cron retention purge failed:', err);
    return NextResponse.json({ success: false, error: 'Retention cron failed' }, { status: 500 });
  }
}
