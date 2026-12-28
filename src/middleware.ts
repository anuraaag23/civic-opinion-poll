import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

const SESSION_SECRET =
  process.env.ADMIN_SESSION_SECRET ||
  process.env.VOTING_HMAC_SECRET ||
  'meravote_admin_secure_session_key_2026_salt';

const DEFAULT_ADMIN_SLUG = (process.env.ADMIN_PATH_SLUG || 'admin-ctrl-pnl').replace(/^\/+|\/+$/g, '');

// Edge-local cache for dynamic admin path slug stored in Supabase site_settings.admin_url_slug
let cachedAdminSlug: { value: string; expiresAt: number } | null = null;

async function getActiveAdminSlug(): Promise<string> {
  const now = Date.now();
  if (cachedAdminSlug && now < cachedAdminSlug.expiresAt) {
    return cachedAdminSlug.value;
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRole = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (supabaseUrl && serviceRole && !supabaseUrl.includes('placeholder')) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 1500);
      const res = await fetch(`${supabaseUrl}/rest/v1/site_settings?id=eq.global&select=admin_url_slug&limit=1`, {
        headers: {
          apikey: serviceRole,
          Authorization: `Bearer ${serviceRole}`,
        },
        signal: controller.signal,
      });
      clearTimeout(timeout);
      if (res.ok) {
        const rows = await res.json();
        const dbSlug = rows?.[0]?.admin_url_slug;
        if (typeof dbSlug === 'string' && /^[a-z0-9][a-z0-9-]{2,60}$/i.test(dbSlug.trim())) {
          const clean = dbSlug.trim().toLowerCase();
          cachedAdminSlug = { value: clean, expiresAt: now + 60_000 };
          return clean;
        }
      }
    } catch {
      // Fallback to env slug when column not migrated or network unavailable
    }
  }

  cachedAdminSlug = { value: DEFAULT_ADMIN_SLUG, expiresAt: now + 30_000 };
  return DEFAULT_ADMIN_SLUG;
}

/**
 * Validates admin HMAC-SHA256 session token using the Web Crypto API (Edge-compatible).
 */
async function verifyAdminToken(token: string): Promise<boolean> {
  if (!token || typeof token !== 'string') return false;
  const parts = token.split('.');
  if (parts.length !== 2) return false;

  const [payloadB64, signature] = parts;

  try {
    const encoder = new TextEncoder();
    const key = await crypto.subtle.importKey(
      'raw',
      encoder.encode(SESSION_SECRET),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['verify']
    );

    const base64Sig = signature.replace(/-/g, '+').replace(/_/g, '/');
    const paddedSig = base64Sig.padEnd(base64Sig.length + ((4 - (base64Sig.length % 4)) % 4), '=');
    const sigBytes = Uint8Array.from(atob(paddedSig), (c) => c.charCodeAt(0));
    const dataBytes = encoder.encode(payloadB64);

    const isValid = await crypto.subtle.verify('HMAC', key, sigBytes, dataBytes);
    if (!isValid) return false;

    const base64Payload = payloadB64.replace(/-/g, '+').replace(/_/g, '/');
    const paddedPayload = base64Payload.padEnd(
      base64Payload.length + ((4 - (base64Payload.length % 4)) % 4),
      '='
    );
    const payload = JSON.parse(atob(paddedPayload));

    if (!payload || payload.role !== 'admin') return false;
    if (typeof payload.exp !== 'number' || Date.now() > payload.exp) return false;

    return true;
  } catch {
    return false;
  }
}

function getAllowedSiteHost(): string | null {
  const configured = process.env.NEXT_PUBLIC_SITE_URL || process.env.NEXT_PUBLIC_APP_URL;
  if (!configured) return null;
  try {
    return new URL(configured).host.toLowerCase();
  } catch {
    return null;
  }
}

function applySecurityHeaders(response: NextResponse): NextResponse {
  response.headers.set('X-Content-Type-Options', 'nosniff');
  response.headers.set('X-Frame-Options', 'DENY');
  response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  response.headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), browsing-topics=()');
  response.headers.set('X-XSS-Protection', '1; mode=block');
  return response;
}

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // 1. Block access to hidden files (.env, .git, .DS_Store, etc.)
  if (pathname.includes('/.') || pathname.startsWith('/.')) {
    return new NextResponse('Not Found', { status: 404 });
  }

  // 2. Enforce dynamic Admin URL Slug routing
  if (
    !pathname.startsWith('/api/') &&
    !pathname.startsWith('/_next/') &&
    pathname.split('/').filter(Boolean).length === 1
  ) {
    const segment = pathname.slice(1).toLowerCase();
    const reserved = new Set([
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
      'robots.txt',
      'sitemap.xml',
      'manifest.json',
      'manifest.webmanifest',
      'sw.js',
    ]);

    if (!reserved.has(segment)) {
      const activeSlug = await getActiveAdminSlug();
      if (segment === activeSlug && segment !== 'admin-ctrl-pnl') {
        const rewriteUrl = request.nextUrl.clone();
        rewriteUrl.pathname = '/admin-ctrl-pnl';
        return applySecurityHeaders(NextResponse.rewrite(rewriteUrl));
      }
      if (segment === 'admin-ctrl-pnl' && activeSlug !== 'admin-ctrl-pnl') {
        return new NextResponse('Not Found', { status: 404 });
      }
    }
  }

  // 3. Protect Admin API routes (except the login endpoint /api/admin/auth)
  if (pathname.startsWith('/api/admin') && pathname !== '/api/admin/auth') {
    let token = '';

    const authHeader = request.headers.get('authorization');
    if (authHeader && authHeader.startsWith('Bearer ')) {
      token = authHeader.slice(7).trim();
    }

    if (!token) {
      const cookie = request.cookies.get('meravote_admin_token');
      if (cookie) token = cookie.value;
    }

    const isTokenValid = await verifyAdminToken(token);

    if (!isTokenValid) {
      return NextResponse.json(
        {
          success: false,
          error: 'Unauthorized: Valid administrative session required',
        },
        { status: 401 }
      );
    }
  }

  // 4. Strict CSRF & Origin Validation for state-changing API requests (exact host match only)
  if (request.method !== 'GET' && request.method !== 'HEAD' && pathname.startsWith('/api/')) {
    if (!pathname.includes('webhook') && !pathname.startsWith('/api/cron/')) {
      const origin = request.headers.get('origin');
      const host = request.headers.get('host')?.toLowerCase();

      if (origin && host) {
        try {
          const originHost = new URL(origin).host.toLowerCase();
          const configuredHost = getAllowedSiteHost();
          const isSameHost = originHost === host;
          const isConfiguredSite = configuredHost !== null && originHost === configuredHost;

          if (!isSameHost && !isConfiguredSite) {
            return NextResponse.json(
              { success: false, error: 'Cross-origin request blocked for security' },
              { status: 403 }
            );
          }
        } catch {
          return NextResponse.json(
            { success: false, error: 'Malformed Origin header blocked' },
            { status: 403 }
          );
        }
      }
    }
  }

  return applySecurityHeaders(NextResponse.next());
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|parties|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
  ],
};
