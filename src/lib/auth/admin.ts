import crypto from 'crypto';
import { NextRequest } from 'next/server';
import { db } from '../db';
import { AdminRole } from '../types';
import { isProductionMode } from '../config/site';

const SESSION_SECRET =
  process.env.ADMIN_SESSION_SECRET ||
  process.env.VOTING_HMAC_SECRET ||
  'meravote_admin_secure_session_key_2026_salt';

if (isProductionMode() && !process.env.ADMIN_SESSION_SECRET) {
  console.warn(
    '[security] ADMIN_SESSION_SECRET is not explicitly configured; set a dedicated secret to isolate admin sessions from voting HMACs.'
  );
}

// In-memory rate limiting bucket for admin authentication attempts (paired with Supabase check in routes)
interface RateLimitRecord {
  attempts: number;
  firstAttempt: number;
  lockedUntil?: number;
}

const loginAttempts = new Map<string, RateLimitRecord>();
const MAX_ATTEMPTS = 5;
const WINDOW_MS = 15 * 60 * 1000;
const LOCKOUT_MS = 15 * 60 * 1000;

export function checkAdminRateLimit(ip: string): { allowed: boolean; remainingAttempts: number; retryAfterSeconds?: number } {
  const now = Date.now();
  const record = loginAttempts.get(ip);

  if (!record) {
    return { allowed: true, remainingAttempts: MAX_ATTEMPTS };
  }

  if (record.lockedUntil && record.lockedUntil > now) {
    const retryAfterSeconds = Math.ceil((record.lockedUntil - now) / 1000);
    return { allowed: false, remainingAttempts: 0, retryAfterSeconds };
  }

  if (now - record.firstAttempt > WINDOW_MS) {
    loginAttempts.delete(ip);
    return { allowed: true, remainingAttempts: MAX_ATTEMPTS };
  }

  if (record.attempts >= MAX_ATTEMPTS) {
    record.lockedUntil = now + LOCKOUT_MS;
    return { allowed: false, remainingAttempts: 0, retryAfterSeconds: Math.ceil(LOCKOUT_MS / 1000) };
  }

  return { allowed: true, remainingAttempts: MAX_ATTEMPTS - record.attempts };
}

export function recordAdminAuthFailure(ip: string) {
  const now = Date.now();
  const record = loginAttempts.get(ip);

  if (!record || now - record.firstAttempt > WINDOW_MS) {
    loginAttempts.set(ip, { attempts: 1, firstAttempt: now });
  } else {
    record.attempts += 1;
    if (record.attempts >= MAX_ATTEMPTS) {
      record.lockedUntil = now + LOCKOUT_MS;
    }
  }
}

export function clearAdminRateLimit(ip: string) {
  loginAttempts.delete(ip);
}

export async function verifyAdminCredentials(loginId: string, password: string): Promise<boolean> {
  if (!loginId || !password || typeof loginId !== 'string' || typeof password !== 'string') {
    return false;
  }
  return db.verifyAdminLogin(loginId, password);
}

export function verifyAdminPasscode(provided: string): boolean {
  if (!provided || typeof provided !== 'string') return false;

  const providedHash = crypto.createHash('sha256').update(provided.trim()).digest();

  if (process.env.ADMIN_PASSCODE_HASH) {
    try {
      const configuredBuffer = Buffer.from(process.env.ADMIN_PASSCODE_HASH.trim(), 'hex');
      if (configuredBuffer.length === providedHash.length) {
        return crypto.timingSafeEqual(providedHash, configuredBuffer);
      }
    } catch {}
  }

  const account = (
    db as unknown as {
      civicStore?: { adminAccount?: { passwordSalt: string; passwordHash: string } };
    }
  ).civicStore?.adminAccount;
  if (account) {
    const computed = crypto.scryptSync(provided.trim(), account.passwordSalt, 64).toString('hex');
    const a = Buffer.from(computed, 'hex');
    const b = Buffer.from(account.passwordHash, 'hex');
    if (a.length === b.length) {
      return crypto.timingSafeEqual(a, b);
    }
  }

  if (process.env.ADMIN_PASSWORD) {
    const expectedHash = crypto.createHash('sha256').update(process.env.ADMIN_PASSWORD.trim()).digest();
    return crypto.timingSafeEqual(providedHash, expectedHash);
  }

  return false;
}

export interface AdminSessionClaims {
  valid: boolean;
  loginId?: string;
  adminRole?: AdminRole;
  nonce?: string;
  exp?: number;
}

/**
 * Generates a cryptographically signed session token carrying RBAC role and revocable nonce.
 */
export function createAdminSessionToken(options?: {
  loginId?: string;
  adminRole?: AdminRole;
}): string {
  const payload = {
    role: 'admin',
    loginId: options?.loginId || 'admin',
    adminRole: options?.adminRole || 'super_admin',
    iat: Date.now(),
    exp: Date.now() + 4 * 60 * 60 * 1000,
    nonce: crypto.randomBytes(16).toString('hex'),
  };

  const payloadB64 = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(payloadB64)
    .digest('base64url');

  return `${payloadB64}.${signature}`;
}

export function extractAdminTokenFromRequest(request: Request | NextRequest): string {
  const authHeader = request.headers.get('authorization');
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const bearerToken = authHeader.slice(7).trim();
    if (bearerToken) return bearerToken;
  }

  const cookieHeader = request.headers.get('cookie') || '';
  const match = cookieHeader.match(/meravote_admin_token=([^;]+)/);
  if (match && match[1]) {
    try {
      return decodeURIComponent(match[1]);
    } catch {
      return '';
    }
  }
  return '';
}

/**
 * Verifies signature & expiration and returns decoded session claims (RBAC role + nonce).
 * Also checks the local revoked-token cache.
 */
export function verifyAdminSessionDetails(token: string): AdminSessionClaims {
  if (!token || typeof token !== 'string') return { valid: false };

  const parts = token.split('.');
  if (parts.length !== 2) return { valid: false };

  const [payloadB64, signature] = parts;

  const expectedSignature = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(payloadB64)
    .digest('base64url');

  const sigBuffer = Buffer.from(signature);
  const expectedBuffer = Buffer.from(expectedSignature);

  if (sigBuffer.length !== expectedBuffer.length) return { valid: false };
  if (!crypto.timingSafeEqual(sigBuffer, expectedBuffer)) return { valid: false };

  try {
    const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    if (!payload || payload.role !== 'admin') return { valid: false };
    if (typeof payload.exp !== 'number' || Date.now() > payload.exp) return { valid: false };
    if (payload.nonce && db.isAdminTokenRevokedLocal(String(payload.nonce))) {
      return { valid: false };
    }
    const adminRole: AdminRole =
      payload.adminRole === 'poll_manager' || payload.adminRole === 'moderator'
        ? payload.adminRole
        : 'super_admin';
    return {
      valid: true,
      loginId: typeof payload.loginId === 'string' ? payload.loginId : 'admin',
      adminRole,
      nonce: typeof payload.nonce === 'string' ? payload.nonce : undefined,
      exp: payload.exp,
    };
  } catch {
    return { valid: false };
  }
}

export function verifyAdminSessionToken(token: string): boolean {
  return verifyAdminSessionDetails(token).valid;
}

export function hasRequiredRole(
  role: AdminRole | undefined,
  allowed: AdminRole[]
): boolean {
  if (!role) return false;
  return allowed.includes(role);
}

/**
 * Synchronous request authentication check (checks signature, expiration, local revocation).
 */
export function verifyAdminRequest(
  request: Request | NextRequest,
  allowedRoles?: AdminRole[]
): boolean {
  const token = extractAdminTokenFromRequest(request);
  const claims = verifyAdminSessionDetails(token);
  if (!claims.valid) return false;
  if (allowedRoles && !hasRequiredRole(claims.adminRole, allowedRoles)) {
    return false;
  }
  return true;
}

/**
 * Async request authentication check that also verifies DB-backed token revocation
 * and optional RBAC roles.
 */
export async function verifyAdminRequestAsync(
  request: Request | NextRequest,
  allowedRoles?: AdminRole[]
): Promise<{ ok: boolean; status: 200 | 401 | 403; claims?: AdminSessionClaims }> {
  const token = extractAdminTokenFromRequest(request);
  const claims = verifyAdminSessionDetails(token);
  if (!claims.valid) {
    return { ok: false, status: 401 };
  }

  if (claims.nonce) {
    const revoked = await db.isAdminTokenRevoked(claims.nonce);
    if (revoked) {
      return { ok: false, status: 401 };
    }
  }

  if (allowedRoles && !hasRequiredRole(claims.adminRole, allowedRoles)) {
    return { ok: false, status: 403, claims };
  }

  return { ok: true, status: 200, claims };
}
