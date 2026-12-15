import type { MetadataRoute } from 'next';
import { headers } from 'next/headers';
import { shouldNoindexForRequest } from '@/modules/seo/indexing';

const SITE_URL =
  process.env.NEXT_PUBLIC_SITE_URL ?? 'https://www.ginko-sobe.com';

export default async function robots(): Promise<MetadataRoute.Robots> {
  const h = await headers();
  const host = h.get('x-forwarded-host') ?? h.get('host');

  // SEO_NOINDEX, preview/dev, ili *.vercel.app → Disallow: /
  if (shouldNoindexForRequest(host)) {
    return {
      rules: [
        {
          userAgent: '*',
          disallow: '/',
        },
      ],
    };
  }

  return {
    rules: [
      {
        userAgent: '*',
        allow: '/',
        disallow: ['/admin', '/api/', '/booking/confirmation'],
      },
    ],
    sitemap: `${SITE_URL}/sitemap.xml`,
  };
}
