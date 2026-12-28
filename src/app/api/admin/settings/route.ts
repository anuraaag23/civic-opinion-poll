import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { verifyAdminRequestAsync } from '@/lib/auth/admin';
import { sanitizeText } from '@/lib/utils/sanitize';
import { SiteSettings } from '@/lib/types';

export async function GET() {
  try {
    const settings = await db.getSiteSettings();
    // Never expose whatsappGateway credentials on public GET
    const { whatsappGateway: _omit, ...publicSettings } = settings;
    void _omit;
    return NextResponse.json({
      success: true,
      data: publicSettings,
    });
  } catch (err) {
    console.error('Failed to get site settings:', err);
    return NextResponse.json(
      { success: false, error: 'Failed to retrieve site settings' },
      { status: 500 }
    );
  }
}

export async function PATCH(request: Request) {
  try {
    const auth = await verifyAdminRequestAsync(request, ['super_admin']);
    if (!auth.ok) {
      return NextResponse.json(
        { success: false, error: auth.status === 403 ? 'Forbidden: Super Admin access required' : 'Unauthorized: Admin authentication required' },
        { status: auth.status }
      );
    }

    const body = await request.json().catch(() => ({}));
    // Explicit field allowlist — prevents mass assignment & accidental secret overwrite
    const allowlisted: Partial<SiteSettings> = {};

    if (typeof body.maintenanceMode === 'boolean') allowlisted.maintenanceMode = body.maintenanceMode;
    if (typeof body.maintenanceTitleEn === 'string') allowlisted.maintenanceTitleEn = sanitizeText(body.maintenanceTitleEn, 160);
    if (typeof body.maintenanceTitleHi === 'string') allowlisted.maintenanceTitleHi = sanitizeText(body.maintenanceTitleHi, 160);
    if (typeof body.maintenanceMessageEn === 'string') allowlisted.maintenanceMessageEn = sanitizeText(body.maintenanceMessageEn, 600);
    if (typeof body.maintenanceMessageHi === 'string') allowlisted.maintenanceMessageHi = sanitizeText(body.maintenanceMessageHi, 600);
    if (typeof body.emergencyBannerEnabled === 'boolean') allowlisted.emergencyBannerEnabled = body.emergencyBannerEnabled;
    if (typeof body.emergencyBannerTextEn === 'string') allowlisted.emergencyBannerTextEn = sanitizeText(body.emergencyBannerTextEn, 300);
    if (typeof body.emergencyBannerTextHi === 'string') allowlisted.emergencyBannerTextHi = sanitizeText(body.emergencyBannerTextHi, 300);
    if (body.emergencyBannerType === 'info' || body.emergencyBannerType === 'warning' || body.emergencyBannerType === 'alert') {
      allowlisted.emergencyBannerType = body.emergencyBannerType;
    }
    if (typeof body.allowVoting === 'boolean') allowlisted.allowVoting = body.allowVoting;
    if (body.rateLimitPerHour !== undefined) {
      const rate = Number(body.rateLimitPerHour);
      if (Number.isFinite(rate)) {
        allowlisted.rateLimitPerHour = Math.min(10000, Math.max(1, Math.round(rate)));
      }
    }

    const updated = await db.updateSiteSettings(allowlisted);
    const { whatsappGateway: _omit, ...safeSettings } = updated;
    void _omit;

    return NextResponse.json({
      success: true,
      data: safeSettings,
    });
  } catch (err) {
    console.error('Failed to update site settings:', err);
    return NextResponse.json(
      { success: false, error: 'Failed to update site settings' },
      { status: 500 }
    );
  }
}
