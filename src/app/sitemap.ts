import { MetadataRoute } from 'next';
import { getSiteUrl } from '@/lib/config/site';

export default function sitemap(): MetadataRoute.Sitemap {
  const baseUrl = getSiteUrl();
  const currentDate = new Date().toISOString();

  const routes = [
    '',
    '/pm',
    '/cm',
    '/polls',
    '/polls/pm-election-poll-2029/results',
    '/polls/cm-state-assembly-poll/results',
    '/audit',
    '/about',
    '/how-it-works',
    '/how-to-use',
    '/safety',
    '/support',
    '/terms',
    '/privacy',
  ];

  return routes.map((route) => ({
    url: `${baseUrl}${route}`,
    lastModified: currentDate,
    changeFrequency: route.includes('results') || route === '' ? 'hourly' : 'daily',
    priority: route === '' ? 1.0 : route === '/pm' || route === '/cm' ? 0.9 : 0.7,
  }));
}
