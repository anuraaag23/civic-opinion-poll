import { MetadataRoute } from 'next';
import { getSiteUrl } from '@/lib/config/site';

export default function robots(): MetadataRoute.Robots {
  const baseUrl = getSiteUrl();

  return {
    rules: [
      {
        userAgent: '*',
        allow: '/',
        disallow: [
          '/admin',
          '/admin-ctrl-pnl',
          '/@admin-ctrl-pnl',
          '/%40admin-ctrl-pnl',
          '/api/admin',
          '/api/admin/',
        ],
      },
    ],
    sitemap: `${baseUrl}/sitemap.xml`,
  };
}
