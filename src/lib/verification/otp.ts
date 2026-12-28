import crypto from 'crypto';
import { supabaseAdmin } from '../supabase';
import { hashOtpCode } from '../crypto';

interface OtpRecord {
  codeHash: string;
  expiresAt: number;
  attempts: number;
}

// In-memory fallback store (used in unit tests or when Supabase otp_challenges table is not yet migrated)
const otpStore = new Map<string, OtpRecord>();
const MAX_OTP_ATTEMPTS = 4;
const OTP_TTL_MS = 10 * 60 * 1000;

function pruneExpiredOtps(now = Date.now()) {
  if (otpStore.size > 500) {
    for (const [k, v] of otpStore.entries()) {
      if (now > v.expiresAt) otpStore.delete(k);
    }
  }
}

function timingSafeHexEqual(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
  } catch {
    return false;
  }
}

function createNumericCode(): string {
  const randomBytes = crypto.randomBytes(4);
  const randomNumber = randomBytes.readUInt32BE(0);
  return (100000 + (randomNumber % 900000)).toString();
}

/**
 * Synchronous OTP generation (kept for unit tests and local fallback).
 */
export function generateOtp(phoneNumber: string, pollId: string): { code: string; expiresAt: number } {
  const now = Date.now();
  pruneExpiredOtps(now);

  const key = `${phoneNumber}:${pollId}`;
  const code = createNumericCode();
  const expiresAt = now + OTP_TTL_MS;

  otpStore.set(key, {
    codeHash: hashOtpCode(code, key),
    expiresAt,
    attempts: 0,
  });

  return { code, expiresAt };
}

/**
 * Serverless-safe OTP generation backed by Supabase `otp_challenges` (HMAC-hashed, never plaintext).
 */
export async function generateOtpAsync(
  phoneNumber: string,
  pollId: string
): Promise<{ code: string; expiresAt: number; storage: 'supabase' | 'memory' }> {
  const { code, expiresAt } = generateOtp(phoneNumber, pollId);
  const key = `${phoneNumber}:${pollId}`;
  const codeHash = hashOtpCode(code, key);

  if (process.env.NODE_ENV !== 'test' && supabaseAdmin) {
    try {
      const { error } = await supabaseAdmin.from('otp_challenges').upsert({
        challenge_key: key,
        code_hash: codeHash,
        expires_at: new Date(expiresAt).toISOString(),
        attempts: 0,
        created_at: new Date().toISOString(),
      }, { onConflict: 'challenge_key' });
      if (!error) {
        return { code, expiresAt, storage: 'supabase' };
      }
      console.warn('[otp] Supabase otp_challenges upsert failed, using memory fallback:', error.message);
    } catch (err) {
      console.warn('[otp] Supabase otp_challenges exception:', err);
    }
  }

  return { code, expiresAt, storage: 'memory' };
}

/**
 * Validates the 6-digit OTP synchronously (constant-time hash comparison).
 */
export function verifyOtp(phoneNumber: string, pollId: string, inputCode: string): {
  success: boolean;
  error?: string;
} {
  const now = Date.now();
  pruneExpiredOtps(now);

  const key = `${phoneNumber}:${pollId}`;
  const record = otpStore.get(key);

  if (!record) {
    return {
      success: false,
      error: 'No active verification code found for this phone number. Please request a new code.',
    };
  }

  if (now > record.expiresAt) {
    otpStore.delete(key);
    return {
      success: false,
      error: 'Verification code has expired. Please request a fresh OTP.',
    };
  }

  if (record.attempts >= MAX_OTP_ATTEMPTS) {
    otpStore.delete(key);
    return {
      success: false,
      error: 'Too many incorrect attempts. Please request a new verification code.',
    };
  }

  const inputHash = hashOtpCode(inputCode, key);
  if (!timingSafeHexEqual(record.codeHash, inputHash)) {
    record.attempts += 1;
    if (record.attempts >= MAX_OTP_ATTEMPTS) {
      otpStore.delete(key);
      return {
        success: false,
        error: 'Too many incorrect attempts. Please request a new verification code.',
      };
    }
    return {
      success: false,
      error: `Incorrect verification code. Please check your WhatsApp messages and try again (${MAX_OTP_ATTEMPTS - record.attempts} attempts remaining).`,
    };
  }

  otpStore.delete(key);
  return { success: true };
}

/**
 * Serverless-safe OTP validation backed by Supabase `otp_challenges` with constant-time comparison.
 */
export async function verifyOtpAsync(
  phoneNumber: string,
  pollId: string,
  inputCode: string
): Promise<{ success: boolean; error?: string }> {
  const key = `${phoneNumber}:${pollId}`;

  if (process.env.NODE_ENV !== 'test' && supabaseAdmin) {
    try {
      const { data, error } = await supabaseAdmin
        .from('otp_challenges')
        .select('code_hash, expires_at, attempts')
        .eq('challenge_key', key)
        .maybeSingle();

      if (!error && data) {
        const expiresMs = new Date(data.expires_at).getTime();
        if (Date.now() > expiresMs) {
          await supabaseAdmin.from('otp_challenges').delete().eq('challenge_key', key);
          otpStore.delete(key);
          return {
            success: false,
            error: 'Verification code has expired. Please request a fresh OTP.',
          };
        }

        const attempts = Number(data.attempts) || 0;
        if (attempts >= MAX_OTP_ATTEMPTS) {
          await supabaseAdmin.from('otp_challenges').delete().eq('challenge_key', key);
          otpStore.delete(key);
          return {
            success: false,
            error: 'Too many incorrect attempts. Please request a new verification code.',
          };
        }

        const inputHash = hashOtpCode(inputCode, key);
        if (!timingSafeHexEqual(data.code_hash, inputHash)) {
          const nextAttempts = attempts + 1;
          if (nextAttempts >= MAX_OTP_ATTEMPTS) {
            await supabaseAdmin.from('otp_challenges').delete().eq('challenge_key', key);
            otpStore.delete(key);
            return {
              success: false,
              error: 'Too many incorrect attempts. Please request a new verification code.',
            };
          }
          await supabaseAdmin
            .from('otp_challenges')
            .update({ attempts: nextAttempts })
            .eq('challenge_key', key);
          return {
            success: false,
            error: `Incorrect verification code. Please check your WhatsApp messages and try again (${MAX_OTP_ATTEMPTS - nextAttempts} attempts remaining).`,
          };
        }

        // Consumed successfully — delete immediately to prevent replay
        await supabaseAdmin.from('otp_challenges').delete().eq('challenge_key', key);
        otpStore.delete(key);
        return { success: true };
      }

      if (error) {
        console.warn('[otp] Supabase otp_challenges lookup failed, falling back to memory:', error.message);
      }
    } catch (err) {
      console.warn('[otp] Supabase otp_challenges verify exception:', err);
    }
  }

  return verifyOtp(phoneNumber, pollId, inputCode);
}
