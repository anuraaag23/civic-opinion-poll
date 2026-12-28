import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { verifyAdminRequestAsync } from '@/lib/auth/admin';
import { sendWhatsAppOtp, pingBaileysGateway } from '@/lib/whatsapp/baileys';
import { WhatsAppGatewayConfig } from '@/lib/types';
import { isMaskedSecret, maskSecret, validateGatewayUrl } from '@/lib/config/site';

function maskGatewayResponse(gw: WhatsAppGatewayConfig) {
  return {
    provider: gw.provider || 'baileys_gateway',
    baileysGatewayUrl: gw.baileysGatewayUrl || '',
    baileysApiKey: maskSecret(gw.baileysApiKey),
    hasBaileysApiKey: Boolean(gw.baileysApiKey),
    metaCloudToken: maskSecret(gw.metaCloudToken),
    hasMetaCloudToken: Boolean(gw.metaCloudToken),
    metaPhoneNumberId: gw.metaPhoneNumberId || '',
    ultraMsgInstanceId: gw.ultraMsgInstanceId || '',
    ultraMsgToken: maskSecret(gw.ultraMsgToken),
    hasUltraMsgToken: Boolean(gw.ultraMsgToken),
    greenApiInstanceId: gw.greenApiInstanceId || '',
    greenApiToken: maskSecret(gw.greenApiToken),
    hasGreenApiToken: Boolean(gw.greenApiToken),
    senderPhone: gw.senderPhone || '',
    fallbackToSimulator: gw.fallbackToSimulator !== false,
    status: gw.status || 'STANDBY',
    lastPing: gw.lastPing,
  };
}

export async function GET(request: NextRequest) {
  try {
    const auth = await verifyAdminRequestAsync(request, ['super_admin']);
    if (!auth.ok) {
      return NextResponse.json(
        { success: false, error: auth.status === 403 ? 'Forbidden: Super Admin access required' : 'Unauthorized: Admin authentication required' },
        { status: auth.status }
      );
    }

    const { searchParams } = new URL(request.url);
    const action = searchParams.get('action');

    const siteSettings = await db.getSiteSettings();
    const gw: WhatsAppGatewayConfig = siteSettings.whatsappGateway || {
      provider: 'baileys_gateway',
      baileysGatewayUrl: process.env.WHATSAPP_BAILEYS_GATEWAY_URL || '',
      baileysApiKey: process.env.WHATSAPP_BAILEYS_API_KEY || '',
      fallbackToSimulator: true,
      status: 'STANDBY',
    };

    if (action === 'ping') {
      const targetProvider = (searchParams.get('provider') || gw.provider || 'baileys_gateway') as WhatsAppGatewayConfig['provider'];

      if (targetProvider === 'dev_simulator') {
        return NextResponse.json({
          success: true,
          ping: {
            online: true,
            status: 'SIMULATOR_ACTIVE',
            latencyMs: 1,
            details: { mode: 'Local Simulator (Zero Network)' },
          },
        });
      }

      if (targetProvider === 'meta_cloud_api') {
        const metaPhoneId = searchParams.get('metaPhoneNumberId') || gw.metaPhoneNumberId || process.env.WHATSAPP_PHONE_NUMBER_ID;
        const paramToken = searchParams.get('metaCloudToken');
        const metaToken =
          paramToken && !isMaskedSecret(paramToken)
            ? paramToken
            : gw.metaCloudToken || process.env.WHATSAPP_CLOUD_API_TOKEN;

        if (!metaPhoneId || !metaToken) {
          return NextResponse.json({
            success: true,
            ping: {
              online: false,
              status: 'UNCONFIGURED',
              error: 'Missing Meta Phone Number ID or Permanent Access Token',
            },
          });
        }

        const startTime = Date.now();
        try {
          // Use Authorization Bearer header instead of query string to avoid leaking tokens in logs
          const res = await fetch(`https://graph.facebook.com/v20.0/${encodeURIComponent(metaPhoneId)}`, {
            headers: { Authorization: `Bearer ${metaToken}` },
          });
          const latencyMs = Date.now() - startTime;
          if (res.ok) {
            const data = await res.json();
            return NextResponse.json({
              success: true,
              ping: {
                online: true,
                status: 'CONNECTED',
                latencyMs,
                details: {
                  verifiedName: data.verified_name || 'Meta WhatsApp Business',
                  displayPhone: data.display_phone_number || data.id,
                  qualityRating: data.quality_rating || 'GREEN',
                },
              },
            });
          }
          const err = await res.json().catch(() => ({}));
          return NextResponse.json({
            success: true,
            ping: {
              online: false,
              status: 'META_API_ERROR',
              latencyMs,
              error: err.error?.message || `Meta API HTTP ${res.status}`,
            },
          });
        } catch (err: unknown) {
          return NextResponse.json({
            success: true,
            ping: {
              online: false,
              status: 'NETWORK_ERROR',
              latencyMs: Date.now() - startTime,
              error: (err as Error)?.message || 'Meta connectivity failure',
            },
          });
        }
      }

      const targetUrl = searchParams.get('url') || gw.baileysGatewayUrl || process.env.WHATSAPP_BAILEYS_GATEWAY_URL;
      const paramKey = searchParams.get('key');
      const targetKey =
        paramKey && !isMaskedSecret(paramKey)
          ? paramKey
          : gw.baileysApiKey || process.env.WHATSAPP_BAILEYS_API_KEY;

      if (!targetUrl) {
        return NextResponse.json({
          success: true,
          ping: { online: false, status: 'UNCONFIGURED', error: 'No Baileys Gateway URL configured' },
        });
      }

      const validation = validateGatewayUrl(targetUrl);
      if (!validation.valid) {
        return NextResponse.json({
          success: true,
          ping: { online: false, status: 'ERROR', error: validation.error || 'Blocked gateway URL' },
        });
      }

      const pingResult = await pingBaileysGateway(validation.normalized!, targetKey);
      return NextResponse.json({
        success: true,
        ping: pingResult,
      });
    }

    return NextResponse.json({
      success: true,
      data: {
        ...maskGatewayResponse(gw),
        envFallbacks: {
          hasBaileysEnvUrl: Boolean(process.env.WHATSAPP_BAILEYS_GATEWAY_URL || process.env.WHATSAPP_BAILEYS_API_URL),
          hasBaileysEnvKey: Boolean(process.env.WHATSAPP_BAILEYS_API_KEY || process.env.BAILEYS_API_KEY),
          hasMetaEnvToken: Boolean(process.env.WHATSAPP_CLOUD_API_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID),
          hasUltraMsgEnv: Boolean(process.env.WHATSAPP_ULTRAMSG_INSTANCE_ID && process.env.WHATSAPP_ULTRAMSG_TOKEN),
          hasGreenApiEnv: Boolean(process.env.WHATSAPP_GREENAPI_ID_INSTANCE && process.env.WHATSAPP_GREENAPI_API_TOKEN),
        },
      },
    });
  } catch (err) {
    console.error('Failed to get WhatsApp gateway settings:', err);
    return NextResponse.json({ success: false, error: 'Internal failure retrieving settings' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const auth = await verifyAdminRequestAsync(request, ['super_admin']);
    if (!auth.ok) {
      return NextResponse.json(
        { success: false, error: auth.status === 403 ? 'Forbidden: Super Admin access required' : 'Unauthorized: Admin authentication required' },
        { status: auth.status }
      );
    }

    const body = await request.json();
    const {
      provider,
      baileysGatewayUrl,
      baileysApiKey,
      metaCloudToken,
      metaPhoneNumberId,
      ultraMsgInstanceId,
      ultraMsgToken,
      greenApiInstanceId,
      greenApiToken,
      senderPhone,
      fallbackToSimulator,
    } = body;

    if (typeof baileysGatewayUrl === 'string' && baileysGatewayUrl.trim()) {
      const urlCheck = validateGatewayUrl(baileysGatewayUrl.trim());
      if (!urlCheck.valid) {
        return NextResponse.json({ success: false, error: urlCheck.error || 'Invalid Baileys Gateway URL' }, { status: 400 });
      }
    }

    const currentSettings = await db.getSiteSettings();
    const prevGw = currentSettings.whatsappGateway;

    // Preserve existing stored secrets when client sends back masked placeholder
    const resolveSecret = (incoming: unknown, previous?: string): string | undefined => {
      if (typeof incoming !== 'string') return previous;
      const trimmed = incoming.trim();
      if (isMaskedSecret(trimmed)) return previous;
      return trimmed || undefined;
    };

    const allowedProviders: Array<WhatsAppGatewayConfig['provider']> = [
      'baileys_gateway',
      'meta_cloud_api',
      'ultramsg_cloud',
      'greenapi_cloud',
      'dev_simulator',
    ];
    const safeProvider = allowedProviders.includes(provider) ? provider : 'baileys_gateway';

    const updatedGateway: WhatsAppGatewayConfig = {
      provider: safeProvider,
      baileysGatewayUrl: typeof baileysGatewayUrl === 'string' ? baileysGatewayUrl.trim() : prevGw?.baileysGatewayUrl,
      baileysApiKey: resolveSecret(baileysApiKey, prevGw?.baileysApiKey),
      metaCloudToken: resolveSecret(metaCloudToken, prevGw?.metaCloudToken),
      metaPhoneNumberId: typeof metaPhoneNumberId === 'string' ? metaPhoneNumberId.trim() : prevGw?.metaPhoneNumberId,
      ultraMsgInstanceId: typeof ultraMsgInstanceId === 'string' ? ultraMsgInstanceId.trim() : prevGw?.ultraMsgInstanceId,
      ultraMsgToken: resolveSecret(ultraMsgToken, prevGw?.ultraMsgToken),
      greenApiInstanceId: typeof greenApiInstanceId === 'string' ? greenApiInstanceId.trim() : prevGw?.greenApiInstanceId,
      greenApiToken: resolveSecret(greenApiToken, prevGw?.greenApiToken),
      senderPhone: typeof senderPhone === 'string' ? senderPhone.trim() : prevGw?.senderPhone,
      fallbackToSimulator: fallbackToSimulator !== false,
      lastPing: new Date().toISOString(),
    };

    await db.updateSiteSettings({
      whatsappGateway: updatedGateway,
    });

    await db.recordAuditEvent('whatsapp_gateway_updated', undefined, {
      provider: updatedGateway.provider,
      hasBaileysUrl: Boolean(updatedGateway.baileysGatewayUrl),
      fallbackToSimulator: updatedGateway.fallbackToSimulator,
      updatedAt: new Date().toISOString(),
    });

    return NextResponse.json({
      success: true,
      message: 'WhatsApp Gateway settings saved and applied dynamically.',
      data: maskGatewayResponse(updatedGateway),
    });
  } catch (err) {
    console.error('Failed to update WhatsApp gateway settings:', err);
    return NextResponse.json({ success: false, error: 'Failed to update gateway settings' }, { status: 500 });
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const auth = await verifyAdminRequestAsync(request, ['super_admin']);
    if (!auth.ok) {
      return NextResponse.json(
        { success: false, error: auth.status === 403 ? 'Forbidden: Super Admin access required' : 'Unauthorized: Admin authentication required' },
        { status: auth.status }
      );
    }

    const body = await request.json();
    const { action, phoneNumber } = body;

    if (action === 'test_dispatch') {
      if (!phoneNumber || typeof phoneNumber !== 'string') {
        return NextResponse.json({ success: false, error: 'Target phone number is required' }, { status: 400 });
      }

      const testCode = String(Math.floor(100000 + Math.random() * 900000));
      const startTime = Date.now();

      const result = await sendWhatsAppOtp(phoneNumber, testCode, 'Admin Gateway Connectivity Test');
      const latencyMs = Date.now() - startTime;

      return NextResponse.json({
        success: result.success,
        deliveredVia: result.deliveredVia,
        messageId: result.messageId,
        latencyMs,
        error: result.error,
      });
    }

    return NextResponse.json({ success: false, error: 'Invalid action' }, { status: 400 });
  } catch (err) {
    console.error('Failed to test WhatsApp dispatch:', err);
    return NextResponse.json({ success: false, error: 'Dispatch test failed' }, { status: 500 });
  }
}
