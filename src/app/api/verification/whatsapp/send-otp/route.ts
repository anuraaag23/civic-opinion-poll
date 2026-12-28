import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { normalizePhone, generateParticipationFingerprint } from '@/lib/crypto';
import { generateOtpAsync } from '@/lib/verification/otp';
import { sendWhatsAppOtp } from '@/lib/whatsapp/baileys';
import { checkRateLimitAsync } from '@/lib/security/rate-limit';
import { isProductionMode } from '@/lib/config/site';

export async function POST(request: NextRequest) {
  try {
    const ip =
      request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
      request.headers.get('x-real-ip') ||
      '127.0.0.1';

    const ipRate = await checkRateLimitAsync(`otp_ip:${ip}`, 10, 600);
    if (!ipRate.allowed) {
      return NextResponse.json(
        { success: false, error: 'Too many OTP requests from your network. Please wait 10 minutes before trying again.' },
        { status: 429, headers: { 'Retry-After': String(ipRate.retryAfterSeconds || 600) } }
      );
    }

    const siteSettings = await db.getSiteSettings();
    if (siteSettings.maintenanceMode || siteSettings.allowVoting === false) {
      return NextResponse.json(
        {
          success: false,
          error: siteSettings.maintenanceMode
            ? 'Platform is under scheduled maintenance. Verification is temporarily paused.'
            : 'Voting is temporarily paused by the administrator.',
        },
        { status: 503 }
      );
    }

    const body = await request.json();
    const { pollId, phoneNumber, mathChallenge } = body;

    if (!pollId || typeof pollId !== 'string') {
      return NextResponse.json(
        { success: false, error: 'Missing or invalid poll identifier' },
        { status: 400 }
      );
    }

    const cleanPollId = pollId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
    const poll = await db.getPollById(cleanPollId);

    if (!poll || poll.status !== 'LIVE') {
      return NextResponse.json(
        { success: false, error: 'This poll is not currently active.' },
        { status: 400 }
      );
    }

    // Optional Anti-Bot Arithmetic Challenge Verification
    if (mathChallenge) {
      const { num1, num2, answer } = mathChallenge;
      if (typeof num1 === 'number' && typeof num2 === 'number' && typeof answer === 'number') {
        if (num1 + num2 !== answer) {
          return NextResponse.json(
            { success: false, error: 'Security arithmetic verification failed. Please enter the correct sum.' },
            { status: 400 }
          );
        }
      }
    }

    // Normalize Indian phone number
    const { isValid, normalized, error: phoneError } = normalizePhone(phoneNumber || '');
    if (!isValid || !normalized) {
      return NextResponse.json(
        { success: false, error: phoneError || 'Please enter a valid 10-digit Indian mobile number.' },
        { status: 400 }
      );
    }

    // Shared DB-backed rate limiting check per phone
    const phoneRate = await checkRateLimitAsync(`otp_phone:${normalized}`, 3, 300);
    if (!phoneRate.allowed) {
      return NextResponse.json(
        { success: false, error: 'Too many OTP requests for this phone number. Please wait 5 minutes before trying again.' },
        { status: 429, headers: { 'Retry-After': String(phoneRate.retryAfterSeconds || 300) } }
      );
    }

    // Pre-check deduplication: Check if this phone number has already voted in this poll
    const voterFingerprint = generateParticipationFingerprint(`WHATSAPP:${normalized}`, cleanPollId);
    const alreadyVoted = await db.hasParticipated(cleanPollId, voterFingerprint);

    if (alreadyVoted) {
      await db.recordAuditEvent('duplicate_vote_blocked', cleanPollId, { method: 'WHATSAPP_PHONE_PRECHECK' });
      return NextResponse.json(
        {
          success: false,
          reason: 'ALREADY_VOTED',
          error: 'This WhatsApp mobile number has already cast a vote in this election. To ensure 1 Citizen = 1 Vote, duplicate voting is strictly prohibited.',
        },
        { status: 409 }
      );
    }

    // Generate serverless-safe hashed 6-digit OTP
    const { code, expiresAt } = await generateOtpAsync(normalized, cleanPollId);

    // Dispatch OTP via configured WhatsApp provider
    const dispatchResult = await sendWhatsAppOtp(normalized, code, poll.title_en);

    if (!dispatchResult.success) {
      return NextResponse.json(
        { success: false, error: dispatchResult.error || 'Failed to dispatch WhatsApp OTP. Please try again.' },
        { status: 503 }
      );
    }

    await db.recordAuditEvent('verification_otp_dispatched', cleanPollId, {
      method: 'WHATSAPP_OTP',
      deliveredVia: dispatchResult.deliveredVia,
    });

    return NextResponse.json({
      success: true,
      message: 'Verification OTP sent to your WhatsApp number.',
      expiresAt: new Date(expiresAt).toISOString(),
      deliveredVia: dispatchResult.deliveredVia,
      devOtp: isProductionMode() ? undefined : dispatchResult.devOtp,
    });
  } catch (err) {
    console.error('WhatsApp send-otp error:', err);
    return NextResponse.json(
      { success: false, error: 'Internal failure while dispatching WhatsApp verification code.' },
      { status: 500 }
    );
  }
}
