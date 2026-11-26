import type { MetadataRoute } from 'next';
import { site } from '@/data/site';

export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: '*',
      allow: '/',
      // API routes are operational endpoints, not indexable public pages.
      disallow: ['/api/', '/api/meta/events/'],
    },
    sitemap: new URL('/sitemap.xml', site.seo.url).href,
  };
}
