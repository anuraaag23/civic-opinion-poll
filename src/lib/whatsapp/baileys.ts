import { db } from '../db';
import { getSiteUrl, isProductionMode, validateGatewayUrl } from '../config/site';

/**
 * WhatsApp OTP Dispatch Service
 * Strictly honors the configured active provider and fallbackToSimulator policy.
 * Never returns fake success when real delivery fails and fallback is disabled.
 */

export interface WhatsAppDispatchResult {
  success: boolean;
  messageId?: string;
  deliveredVia:
    | 'baileys_gateway'
    | 'meta_cloud_api'
    | 'ultramsg_cloud'
    | 'greenapi_cloud'
    | 'dev_simulator';
  error?: string;
  devOtp?: string;
}

export function formatWhatsAppJid(phoneNumber: string): string {
  let clean = phoneNumber.trim().replace(/[^0-9]/g, '');
  if (clean.startsWith('91') && clean.length === 12) {
    clean = clean.slice(2);
  } else if (clean.startsWith('0') && clean.length === 11) {
    clean = clean.slice(1);
  }
  return `91${clean}@s.whatsapp.net`;
}

export function cleanIndianPhone(phoneNumber: string): string {
  let clean = phoneNumber.trim().replace(/[^0-9]/g, '');
  if (clean.startsWith('91') && clean.length === 12) {
    clean = clean.slice(2);
  } else if (clean.startsWith('0') && clean.length === 11) {
    clean = clean.slice(1);
  }
  return clean;
}

export async function sendWhatsAppOtp(
  phoneNumber: string,
  otpCode: string,
  pollTitleEn = 'Civic Election'
): Promise<WhatsAppDispatchResult> {
  const cleanPhone = cleanIndianPhone(phoneNumber);
  if (!/^[6-9][0-9]{9}$/.test(cleanPhone)) {
    return {
      success: false,
      deliveredVia: 'dev_simulator',
      error: 'Invalid Indian mobile number. Must be 10 digits starting with 6, 7, 8, or 9.',
    };
  }

  const jid = formatWhatsAppJid(cleanPhone);
  const siteUrl = getSiteUrl();
  const messageBody = `🇮🇳 *Mera-Vote | मेरा-वोट*
*आधिकारिक मतदाता सत्यापन कोड (Official Voting OTP)*

आपकी गोपनीय मतदान सुरक्षा OTP है:
👉 *${otpCode}*

Your 6-digit confidential voting OTP is: *${otpCode}*

⏱️ यह कोड 10 मिनट के लिए मान्य है। (Valid for 10 minutes)
🔒 सुरक्षा हेतु यह कोड किसी के साथ साझा न करें। (Do not share this code)
🗳️ 1 व्हाट्सएप नंबर = 1 मत | निष्पक्ष, अनाम एवं सुरक्षित मतदान।

Poll: ${pollTitleEn}
${siteUrl}/`;

  let dynamicGw: import('../types').WhatsAppGatewayConfig | undefined;
  try {
    const siteSettings = await db.getSiteSettings();
    dynamicGw = siteSettings?.whatsappGateway;
  } catch {}

  const activeProvider = dynamicGw?.provider;
  const fallbackAllowed =
    dynamicGw?.fallbackToSimulator !== false && !isProductionMode();
  const isDevOrTest = process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'test';

  let lastError = '';

  // Helper to execute strict provider selection:
  // When an explicit provider is selected in Admin Panel, only that provider is tried.
  const shouldTry = (provider: import('../types').WhatsAppGatewayConfig['provider']) =>
    !activeProvider || activeProvider === provider;

  // Explicit simulator mode
  if (activeProvider === 'dev_simulator') {
    if (isProductionMode() && dynamicGw?.fallbackToSimulator === false) {
      return {
        success: false,
        deliveredVia: 'dev_simulator',
        error: 'Simulator mode is disabled in strict production configuration.',
      };
    }
    if (isDevOrTest) {
      console.log(`[WhatsApp Dev Simulator] OTP for +91 ${cleanPhone}: ${otpCode}`);
    }
    return {
      success: true,
      messageId: `server-sim-${Date.now()}`,
      deliveredVia: 'dev_simulator',
      devOtp: isDevOrTest ? otpCode : undefined,
    };
  }

  // 1. Meta WhatsApp Business Cloud API
  const metaToken =
    dynamicGw?.metaCloudToken ||
    process.env.WHATSAPP_CLOUD_API_TOKEN ||
    process.env.WHATSAPP_API_TOKEN;
  const metaPhoneId =
    dynamicGw?.metaPhoneNumberId ||
    process.env.WHATSAPP_PHONE_NUMBER_ID ||
    process.env.WHATSAPP_NUMBER_ID;

  if (shouldTry('meta_cloud_api') && metaToken && metaPhoneId) {
    try {
      const metaRes = await fetch(`https://graph.facebook.com/v20.0/${encodeURIComponent(metaPhoneId)}/messages`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${metaToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to: `91${cleanPhone}`,
          type: 'text',
          text: {
            preview_url: false,
            body: messageBody,
          },
        }),
      });

      if (metaRes.ok) {
        const metaData = await metaRes.json().catch(() => ({}));
        return {
          success: true,
          messageId: metaData.messages?.[0]?.id || `meta-${Date.now()}`,
          deliveredVia: 'meta_cloud_api',
        };
      }
      const errJson = await metaRes.json().catch(() => ({}));
      lastError = errJson?.error?.message || `Meta Cloud API HTTP ${metaRes.status}`;
      console.warn('[whatsapp] Meta Cloud API error:', lastError);
    } catch (metaErr) {
      lastError = metaErr instanceof Error ? metaErr.message : 'Meta Cloud API connection failed';
      console.error('[whatsapp] Meta Cloud API exception:', lastError);
    }
  } else if (activeProvider === 'meta_cloud_api') {
    lastError = 'Meta Cloud API token or Phone Number ID is not configured.';
  }

  // 2. Cloud-hosted Baileys Gateway (Render, Railway, VPS, Docker)
  const gatewayUrl =
    dynamicGw?.baileysGatewayUrl ||
    process.env.WHATSAPP_BAILEYS_GATEWAY_URL ||
    process.env.WHATSAPP_BAILEYS_API_URL ||
    process.env.BAILEYS_API_ENDPOINT;

  const apiKey =
    dynamicGw?.baileysApiKey ||
    process.env.WHATSAPP_BAILEYS_API_KEY ||
    process.env.BAILEYS_API_KEY ||
    '';

  if (shouldTry('baileys_gateway') && gatewayUrl) {
    const check = validateGatewayUrl(gatewayUrl);
    if (!check.valid || !check.normalized) {
      lastError = check.error || 'Invalid Baileys Gateway URL';
    } else {
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 15000);
        const response = await fetch(`${check.normalized}/send-message`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(apiKey ? { Authorization: `Bearer ${apiKey}`, 'x-api-key': apiKey } : {}),
          },
          body: JSON.stringify({
            jid,
            phoneNumber: `91${cleanPhone}`,
            message: messageBody,
            text: messageBody,
          }),
          signal: controller.signal,
        });
        clearTimeout(timeout);

        if (response.ok) {
          const data = await response.json().catch(() => ({}));
          return {
            success: true,
            messageId: data.messageId || data.id || `baileys-${Date.now()}`,
            deliveredVia: 'baileys_gateway',
          };
        }
        const errBody = await response.json().catch(() => ({}));
        lastError = errBody?.error || `Baileys gateway returned HTTP ${response.status}`;
        console.warn('[whatsapp] Baileys gateway error:', lastError);
      } catch (gatewayErr) {
        lastError =
          gatewayErr instanceof Error && gatewayErr.message.includes('aborted')
            ? 'Baileys gateway timed out after 15s (server may be sleeping)'
            : gatewayErr instanceof Error
            ? gatewayErr.message
            : 'Failed to communicate with Baileys gateway';
        console.error('[whatsapp] Baileys gateway exception:', lastError);
      }
    }
  } else if (activeProvider === 'baileys_gateway') {
    lastError = 'Baileys Gateway URL is not configured.';
  }

  // 3. UltraMsg Hosted Cloud API (reads admin config first, then env)
  const ultraInstance = dynamicGw?.ultraMsgInstanceId || process.env.WHATSAPP_ULTRAMSG_INSTANCE_ID;
  const ultraToken = dynamicGw?.ultraMsgToken || process.env.WHATSAPP_ULTRAMSG_TOKEN;

  if (shouldTry('ultramsg_cloud') && ultraInstance && ultraToken) {
    try {
      const ultraRes = await fetch(
        `https://api.ultramsg.com/${encodeURIComponent(ultraInstance)}/messages/chat`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            token: ultraToken,
            to: `91${cleanPhone}`,
            body: messageBody,
          }),
        }
      );
      if (ultraRes.ok) {
        const d = await ultraRes.json().catch(() => ({}));
        return {
          success: true,
          messageId: d.id || `ultra-${Date.now()}`,
          deliveredVia: 'ultramsg_cloud',
        };
      }
      lastError = `UltraMsg returned HTTP ${ultraRes.status}`;
    } catch (ultraErr) {
      lastError = ultraErr instanceof Error ? ultraErr.message : 'UltraMsg dispatch failed';
    }
  } else if (activeProvider === 'ultramsg_cloud') {
    lastError = 'UltraMsg Instance ID or Token is not configured.';
  }

  // 4. Green-API Hosted Cloud Instance (reads admin config first, then env)
  const greenId = dynamicGw?.greenApiInstanceId || process.env.WHATSAPP_GREENAPI_ID_INSTANCE;
  const greenToken = dynamicGw?.greenApiToken || process.env.WHATSAPP_GREENAPI_API_TOKEN;

  if (shouldTry('greenapi_cloud') && greenId && greenToken) {
    try {
      const greenRes = await fetch(
        `https://api.green-api.com/waInstance${encodeURIComponent(greenId)}/sendMessage/${encodeURIComponent(greenToken)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            chatId: formatWhatsAppJid(cleanPhone),
            message: messageBody,
          }),
        }
      );
      if (greenRes.ok) {
        const d = await greenRes.json().catch(() => ({}));
        return {
          success: true,
          messageId: d.idMessage || `green-${Date.now()}`,
          deliveredVia: 'greenapi_cloud',
        };
      }
      lastError = `Green-API returned HTTP ${greenRes.status}`;
    } catch (greenErr) {
      lastError = greenErr instanceof Error ? greenErr.message : 'Green-API dispatch failed';
    }
  } else if (activeProvider === 'greenapi_cloud') {
    lastError = 'Green-API Instance ID or Token is not configured.';
  }

  // 5. Controlled Fallback — ONLY in dev/test or when simulator fallback is explicitly allowed outside production
  if (fallbackAllowed) {
    if (isDevOrTest) {
      console.log(`[WhatsApp Simulator Fallback] OTP for +91 ${cleanPhone}: ${otpCode} (reason: ${lastError || 'no provider configured'})`);
    }
    return {
      success: true,
      messageId: `server-sim-${Date.now()}`,
      deliveredVia: 'dev_simulator',
      devOtp: isDevOrTest ? otpCode : undefined,
      error: lastError || undefined,
    };
  }

  // In production or strict mode: report REAL failure honestly!
  return {
    success: false,
    deliveredVia: activeProvider || 'baileys_gateway',
    error:
      lastError ||
      'WhatsApp OTP delivery gateway is currently disconnected or unconfigured. Please try again later or contact the administrator.',
  };
}

/**
 * Pings an external Baileys gateway with SSRF URL validation and a Render-friendly timeout.
 */
export async function pingBaileysGateway(
  gatewayUrl: string,
  apiKey?: string
): Promise<{
  online: boolean;
  status: 'CONNECTED' | 'PAIRING_QR_READY' | 'DISCONNECTED' | 'ERROR';
  latencyMs: number;
  qrCode?: string;
  error?: string;
}> {
  const validation = validateGatewayUrl(gatewayUrl);
  if (!validation.valid || !validation.normalized) {
    return {
      online: false,
      status: 'ERROR',
      latencyMs: 0,
      error: validation.error || 'Invalid gateway URL',
    };
  }

  const startTime = Date.now();
  const cleanUrl = validation.normalized;
  const headers: Record<string, string> = apiKey
    ? { Authorization: `Bearer ${apiKey}`, 'x-api-key': apiKey }
    : {};

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);

    let res = await fetch(`${cleanUrl}/status`, {
      method: 'GET',
      headers,
      signal: controller.signal,
    }).catch(() => null);

    if (!res || res.status === 401 || res.status === 404) {
      res = await fetch(`${cleanUrl}/health`, {
        method: 'GET',
        headers,
        signal: controller.signal,
      });
    }

    clearTimeout(timeout);
    const latencyMs = Date.now() - startTime;

    if (res.ok) {
      const data = await res.json().catch(() => ({}));
      const connected = data.connected === true || data.status === 'connected' || data.status === 'CONNECTED';
      const waitingQr =
        data.status === 'waiting_for_qr_scan' || data.hasQr === true || Boolean(data.qr);
      return {
        online: true,
        status: connected ? 'CONNECTED' : waitingQr ? 'PAIRING_QR_READY' : 'DISCONNECTED',
        latencyMs,
        qrCode: data.qr || undefined,
      };
    }

    return {
      online: false,
      status: 'ERROR',
      latencyMs,
      error: `Gateway returned HTTP ${res.status}`,
    };
  } catch (err: unknown) {
    const latencyMs = Date.now() - startTime;
    const msg = err instanceof Error ? err.message : 'Connection failed';
    return {
      online: false,
      status: 'DISCONNECTED',
      latencyMs,
      error: msg.includes('aborted') ? 'Request timed out after 15000ms' : msg,
    };
  }
}
