import { supabaseAdmin } from '../supabase';

interface MemoryBucket {
  count: number;
  resetAt: number;
  lockedUntil?: number;
}

const memoryBuckets = new Map<string, MemoryBucket>();

function pruneBuckets(now: number) {
  if (memoryBuckets.size > 2500) {
    for (const [k, v] of memoryBuckets.entries()) {
      const expired = now > v.resetAt && (!v.lockedUntil || now > v.lockedUntil);
      if (expired) memoryBuckets.delete(k);
    }
  }
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
  backend: 'supabase' | 'memory';
}

export function checkRateLimitMemory(
  bucketKey: string,
  maxAttempts: number,
  windowSeconds: number,
  lockoutSeconds = 0
): RateLimitResult {
  const now = Date.now();
  pruneBuckets(now);

  const entry = memoryBuckets.get(bucketKey);
  if (entry?.lockedUntil && entry.lockedUntil > now) {
    return {
      allowed: false,
      remaining: 0,
      retryAfterSeconds: Math.max(1, Math.ceil((entry.lockedUntil - now) / 1000)),
      backend: 'memory',
    };
  }

  if (!entry || now > entry.resetAt) {
    memoryBuckets.set(bucketKey, {
      count: 1,
      resetAt: now + windowSeconds * 1000,
    });
    return {
      allowed: true,
      remaining: Math.max(0, maxAttempts - 1),
      retryAfterSeconds: 0,
      backend: 'memory',
    };
  }

  if (entry.count >= maxAttempts) {
    if (lockoutSeconds > 0) {
      entry.lockedUntil = now + lockoutSeconds * 1000;
    }
    return {
      allowed: false,
      remaining: 0,
      retryAfterSeconds:
        lockoutSeconds > 0
          ? lockoutSeconds
          : Math.max(1, Math.ceil((entry.resetAt - now) / 1000)),
      backend: 'memory',
    };
  }

  entry.count += 1;
  return {
    allowed: true,
    remaining: Math.max(0, maxAttempts - entry.count),
    retryAfterSeconds: 0,
    backend: 'memory',
  };
}

/**
 * Serverless-safe rate limit check via Supabase `check_rate_limit` RPC,
 * automatically falling back to memory if the RPC/table is unavailable or in tests.
 */
export async function checkRateLimitAsync(
  bucketKey: string,
  maxAttempts: number,
  windowSeconds: number,
  lockoutSeconds = 0
): Promise<RateLimitResult> {
  if (process.env.NODE_ENV !== 'test' && supabaseAdmin) {
    try {
      const { data, error } = await supabaseAdmin.rpc('check_rate_limit', {
        p_bucket_key: bucketKey.slice(0, 200),
        p_max_attempts: maxAttempts,
        p_window_seconds: windowSeconds,
        p_lockout_seconds: lockoutSeconds,
      });

      if (!error && data && typeof data.allowed === 'boolean') {
        return {
          allowed: data.allowed,
          remaining: Number(data.remaining) || 0,
          retryAfterSeconds: Number(data.retryAfterSeconds) || 0,
          backend: 'supabase',
        };
      }
    } catch {
      // Fall back cleanly to memory limiter
    }
  }

  return checkRateLimitMemory(bucketKey, maxAttempts, windowSeconds, lockoutSeconds);
}
