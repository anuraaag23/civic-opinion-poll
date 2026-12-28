import { ImageResponse } from 'next/og';

export const runtime = 'edge';
export const alt = 'Mera Vote — Independent Indian Public Opinion Poll';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

export default async function Image() {
  return new ImageResponse(
    (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          background: 'linear-gradient(135deg, #0B1120 0%, #111D35 55%, #0B1120 100%)',
          padding: '64px 72px',
          color: '#FFFFFF',
          fontFamily: 'sans-serif',
        }}
      >
        <div style={{ display: 'flex', width: '100%', height: '8px', borderRadius: '99px', overflow: 'hidden' }}>
          <div style={{ flex: 1, background: '#FF9933' }} />
          <div style={{ flex: 1, background: '#FFFFFF' }} />
          <div style={{ flex: 1, background: '#138808' }} />
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              fontSize: 24,
              fontWeight: 700,
              color: '#38BDF8',
              letterSpacing: '0.08em',
              textTransform: 'uppercase',
            }}
          >
            Independent Civic Opinion Polling • India
          </div>
          <div style={{ fontSize: 82, fontWeight: 900, lineHeight: 1.05, letterSpacing: '-0.03em' }}>
            Mera Vote • मेरा वोट
          </div>
          <div style={{ fontSize: 30, color: '#CBD5E1', lineHeight: 1.35, maxWidth: '900px' }}>
            Privacy-preserving public opinion polls with decoupled CSPRNG ballot receipts and zero voter ID storage.
          </div>
        </div>

        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            fontSize: 22,
            color: '#94A3B8',
            borderTop: '1px solid rgba(255,255,255,0.12)',
            paddingTop: '24px',
          }}
        >
          <span>1 Citizen = 1 Verified Opinion</span>
          <span style={{ color: '#34D399', fontWeight: 700 }}>Zero-PII Architecture</span>
        </div>
      </div>
    ),
    { ...size }
  );
}
