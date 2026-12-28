import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { sanitizeText } from '@/lib/utils/sanitize';
import { checkRateLimitAsync } from '@/lib/security/rate-limit';
import { FeedbackCategory } from '@/lib/types';

const ALLOWED_CATEGORIES: FeedbackCategory[] = ['general', 'bug', 'privacy', 'grievance', 'suggestion'];

export async function POST(request: NextRequest) {
  try {
    const ip =
      request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
      request.headers.get('x-real-ip') ||
      '127.0.0.1';

    const rate = await checkRateLimitAsync(`feedback:${ip}`, 5, 600);
    if (!rate.allowed) {
      return NextResponse.json(
        { success: false, error: 'Too many feedback submissions. Please wait 10 minutes.' },
        { status: 429 }
      );
    }

    const body = await request.json().catch(() => ({}));
    const rawMessage = typeof body.message === 'string' ? body.message.trim() : '';
    if (rawMessage.length < 10) {
      return NextResponse.json(
        { success: false, error: 'Please enter at least 10 characters describing your message or issue.' },
        { status: 400 }
      );
    }

    const category: FeedbackCategory = ALLOWED_CATEGORIES.includes(body.category)
      ? body.category
      : 'general';
    const name = sanitizeText(body.name || 'Anonymous Citizen', 80) || 'Anonymous Citizen';
    const emailRaw = typeof body.email === 'string' ? body.email.trim() : '';
    const email = emailRaw && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailRaw) ? emailRaw.slice(0, 160) : null;
    const message = sanitizeText(rawMessage, 1500);

    const record = await db.createFeedbackMessage({ category, name, email, message });

    return NextResponse.json({
      success: true,
      message: 'Your message has been submitted to the Mera Vote team.',
      referenceId: record.id.slice(0, 8).toUpperCase(),
    });
  } catch (err) {
    console.error('Feedback POST error:', err);
    return NextResponse.json(
      { success: false, error: 'Failed to submit feedback. Please try again.' },
      { status: 500 }
    );
  }
}
