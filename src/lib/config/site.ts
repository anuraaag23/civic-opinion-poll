/**
 * Central site and environment configuration.
 * Avoids scattered fallback URLs (meravote.in / meravote.org / mera-vote.vercel.app)
 * and unifies NODE_ENV with the legacy PRODUCTION flag.
 */

export function getSiteUrl(): string {
  const raw =
    process.env.NEXT_PUBLIC_SITE_URL ||
    process.env.NEXT_PUBLIC_APP_URL ||
    'https://meravote.in';
  return raw.replace(/\/+$/, '');
}

export function isProductionMode(): boolean {
  return process.env.NODE_ENV === 'production' || process.env.PRODUCTION === 'true';
}

export function isTestMode(): boolean {
  return process.env.NODE_ENV === 'test';
}

export function isLegacyVerificationEnabled(): boolean {
  return process.env.ENABLE_LEGACY_VERIFICATION === 'true';
}

/**
 * Masks a stored secret so API responses never expose plaintext keys or tokens.
 */
export function maskSecret(value?: string | null): string {
  if (!value || !value.trim()) return '';
  const trimmed = value.trim();
  if (trimmed.length <= 6) return '••••••';
  return `${'•'.repeat(Math.min(10, trimmed.length - 4))}${trimmed.slice(-4)}`;
}

/**
 * Detects whether a submitted string is a masked placeholder returned by maskSecret().
 */
export function isMaskedSecret(value?: string | null): boolean {
  if (!value) return false;
  return value.startsWith('••••');
}

/**
 * Validates an outbound gateway URL to reduce SSRF risk.
 * Blocks cloud metadata endpoints, non-http(s) schemes, and private RFC1918 ranges
 * (localhost / 127.0.0.1 are permitted only outside production).
 */
export function validateGatewayUrl(rawUrl: string): { valid: boolean; error?: string; normalized?: string } {
  if (!rawUrl || typeof rawUrl !== 'string') {
    return { valid: false, error: 'Gateway URL is required' };
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { valid: false, error: 'Invalid gateway URL format' };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { valid: false, error: 'Only http:// and https:// gateway URLs are permitted' };
  }

  if (parsed.username || parsed.password) {
    return { valid: false, error: 'Embedded credentials in gateway URL are not permitted' };
  }

  const host = parsed.hostname.toLowerCase();

  // Always block cloud metadata & link-local addresses
  if (
    host === '169.254.169.254' ||
    host === 'metadata.google.internal' ||
    host.startsWith('169.254.') ||
    host === '0.0.0.0' ||
    host === '::' ||
    host === '[::]'
  ) {
    return { valid: false, error: 'Blocked internal metadata or wildcard address' };
  }

  const isLocalHost =
    host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1';

  const isPrivateIpv4 =
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2[0-9]|3[0-1])\./.test(host);

  if (isProductionMode() && (isLocalHost || isPrivateIpv4)) {
    return { valid: false, error: 'Private or loopback gateway URLs are blocked in production' };
  }

  if (!isProductionMode() && isPrivateIpv4) {
    return { valid: false, error: 'Private network gateway URLs are blocked' };
  }

  return { valid: true, normalized: parsed.origin + parsed.pathname.replace(/\/+$/, '') };
}

/**
 * Generates a list of safe status indicators for environment variable configuration
 * without exposing secret values.
 */
export function getEnvDiagnostics() {
  return {
    nodeEnv: process.env.NODE_ENV || 'unknown',
    productionFlag: isProductionMode(),
    hasSiteUrl: Boolean(process.env.NEXT_PUBLIC_SITE_URL),
    hasAppUrl: Boolean(process.env.NEXT_PUBLIC_APP_URL),
    siteUrlResolved: getSiteUrl(),
    hasSupabaseUrl: Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL),
    hasSupabaseAnonKey: Boolean(process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY),
    hasSupabaseServiceRole: Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY),
    hasVotingHmacSecret: Boolean(process.env.VOTING_HMAC_SECRET),
    hasAdminSessionSecret: Boolean(process.env.ADMIN_SESSION_SECRET),
    hasClientSalt: Boolean(process.env.CLIENT_SALT),
    hasCronSecret: Boolean(process.env.CRON_SECRET),
    hasKofiToken: Boolean(process.env.KOFI_VERIFICATION_TOKEN),
    hasBuyMeAChaiToken: Boolean(process.env.BUYMEACHAI_VERIFICATION_TOKEN),
    hasBaileysUrl: Boolean(process.env.WHATSAPP_BAILEYS_GATEWAY_URL || process.env.WHATSAPP_BAILEYS_API_URL),
    hasBaileysApiKey: Boolean(process.env.WHATSAPP_BAILEYS_API_KEY || process.env.BAILEYS_API_KEY),
    hasMetaCloudApi: Boolean(process.env.WHATSAPP_CLOUD_API_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID),
    legacyVerificationEnabled: isLegacyVerificationEnabled(),
  };
}
