import type { NextConfig } from 'next';
import createNextIntlPlugin from 'next-intl/plugin';

const withNextIntl = createNextIntlPlugin('./src/i18n/request.ts');

const nextConfig: NextConfig = {
  images: {
    qualities: [75, 90],
    formats: ['image/avif', 'image/webp'],
    // Lokalni /public asseti; remotePatterns samo ako se ponovno uvedu vanjski URL-ovi
  },
  // MyRent SEO redirecti: src/proxy.ts + legacy-redirects.ts
  // (ne ovdje — next.config redirects čuvaju query string).
};

export default withNextIntl(nextConfig);
