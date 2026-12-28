import crypto from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { hashToken, isValidTokenFormat } from '@/lib/crypto';
import { checkRateLimitAsync } from '@/lib/security/rate-limit';

export async function POST(request: NextRequest) {
  try {
    const ip =
      request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
      request.headers.get('x-real-ip') ||
      '127.0.0.1';

    const rate = await checkRateLimitAsync(`vote:${ip}`, 30, 60);
    if (!rate.allowed) {
      return NextResponse.json(
        { success: false, error: 'Rate limit exceeded. Please wait a moment.' },
        { status: 429, headers: { 'Retry-After': String(rate.retryAfterSeconds || 60) } }
      );
    }

    // Enforce global maintenance / voting-pause controls server-side
    const siteSettings = await db.getSiteSettings();
    if (siteSettings.maintenanceMode || siteSettings.allowVoting === false) {
      return NextResponse.json(
        {
          success: false,
          error: siteSettings.maintenanceMode
            ? 'Platform is currently under scheduled maintenance. Voting will resume shortly.'
            : 'Voting is temporarily paused by the administrator.',
        },
        { status: 503 }
      );
    }

    const body = await request.json();
    const { pollId, optionId, anonymousToken, idempotencyKey, stateCode } = body;

    if (!pollId || typeof pollId !== 'string' || pollId.length > 80) {
      return NextResponse.json(
        { success: false, error: 'Invalid or missing poll identifier' },
        { status: 400 }
      );
    }

    if (!optionId || typeof optionId !== 'string' || optionId.length > 80) {
      return NextResponse.json(
        { success: false, error: 'Invalid or missing option identifier' },
        { status: 400 }
      );
    }

    const cleanState =
      typeof stateCode === 'string' && stateCode.trim()
        ? stateCode.trim().toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 64)
        : undefined;

    const poll = await db.getPollById(pollId);
    if (!poll) {
      return NextResponse.json({ success: false, error: 'Poll not found' }, { status: 404 });
    }

    if (poll.status !== 'LIVE') {
      return NextResponse.json({ success: false, error: 'This opinion poll is no longer active' }, { status: 400 });
    }

    // Open polling (no phone verification required): use persistent HttpOnly voter cookie token
    // so shared NAT/CGNAT mobile carriers aren't falsely blocked, while preventing casual repeat votes.
    if (poll.requires_verification === false || poll.verification_mode === 'NONE') {
      const cookieName = `mv_open_${pollId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40)}`;
      const existingCookie = request.cookies.get(cookieName)?.value;
      const openDeviceId = existingCookie || crypto.randomBytes(16).toString('hex');
      const voterFingerprint = hashToken(`OPEN_POLL:${openDeviceId}:${pollId}`);

      const result = await db.incrementVoteOpen(pollId, optionId, voterFingerprint, cleanState);
      if (!result.success) {
        return NextResponse.json(
          {
            success: false,
            error:
              result.error === 'ALREADY_VOTED'
                ? 'You have already voted in this opinion poll.'
                : result.error || 'Vote submission failed',
          },
          { status: result.error === 'ALREADY_VOTED' ? 409 : 400 }
        );
      }

      const response = NextResponse.json({
        success: true,
        message: 'Vote recorded anonymously without verification',
        receiptId: result.receiptId,
        proofHash: result.proofHash,
        idempotencyKey: typeof idempotencyKey === 'string' ? idempotencyKey.slice(0, 64) : undefined,
      });

      response.cookies.set(cookieName, openDeviceId, {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        path: '/',
        maxAge: 365 * 24 * 60 * 60,
      });

      return response;
    }

    // Verified polls: check cryptographic CSPRNG anonymous token
    if (!anonymousToken || !isValidTokenFormat(anonymousToken)) {
      return NextResponse.json(
        { success: false, error: 'Verification required. Please verify via WhatsApp OTP before submitting.' },
        { status: 400 }
      );
    }

    const tokenHash = hashToken(anonymousToken);
    const result = await db.consumeTokenAndIncrementVote(pollId, optionId, tokenHash, cleanState);

    if (!result.success) {
      const statusCode =
        result.error === 'CREDENTIAL_ALREADY_USED'
          ? 409
          : result.error === 'CREDENTIAL_EXPIRED'
          ? 410
          : 400;

      return NextResponse.json(
        { success: false, error: result.error || 'Vote submission failed' },
        { status: statusCode }
      );
    }

    return NextResponse.json({
      success: true,
      message: 'Vote recorded anonymously',
      receiptId: result.receiptId,
      proofHash: result.proofHash,
      idempotencyKey: typeof idempotencyKey === 'string' ? idempotencyKey.slice(0, 64) : undefined,
    });
  } catch {
    return NextResponse.json(
      { success: false, error: 'Internal vote processing failure' },
      { status: 500 }
    );
  }
}
