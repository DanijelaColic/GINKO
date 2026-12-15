import type { MetadataRoute } from 'next';
import { isVercelDeploymentHostname } from '@/modules/seo/deployment-host';
import { isSeoNoindexEnvironment } from '@/modules/seo/indexing';

const SITE_URL =
  process.env.NEXT_PUBLIC_SITE_URL ?? 'https://www.ginko-sobe.com';

function configuredSiteHostname(): string | null {
  try {
    return new URL(SITE_URL).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Host-aware noindex for *.vercel.app is enforced at the edge via
 * X-Robots-Tag in proxy.ts (works even when this file is static).
 * robots.ts must stay sync — `headers()` here caused production 404.
 */
export default function robots(): MetadataRoute.Robots {
  const configuredHost = configuredSiteHostname();
  const block =
    isSeoNoindexEnvironment() || isVercelDeploymentHostname(configuredHost);

  if (block) {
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
