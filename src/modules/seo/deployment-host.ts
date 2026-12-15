/**
 * Host classification for SEO / indexing.
 * Canonical public host: www.ginko-sobe.com
 * Vercel deployment hosts must never be indexed after SEO_NOINDEX is removed.
 */

export const CANONICAL_SITE_ORIGIN = 'https://www.ginko-sobe.com';

export function normalizeHostname(host: string | null | undefined): string | null {
  if (!host) return null;
  const raw = host.trim().toLowerCase();
  if (!raw) return null;
  // strip port
  return raw.split(':')[0] || null;
}

/** *.vercel.app including ginko-tau.vercel.app and preview URLs */
export function isVercelDeploymentHostname(host: string | null | undefined): boolean {
  const h = normalizeHostname(host);
  if (!h) return false;
  return h === 'vercel.app' || h.endsWith('.vercel.app');
}

export function isCanonicalPublicHostname(host: string | null | undefined): boolean {
  const h = normalizeHostname(host);
  return h === 'www.ginko-sobe.com' || h === 'ginko-sobe.com';
}

/**
 * Force noindex for this request host regardless of SEO_NOINDEX.
 * Apex/www are indexable only when env allows; Vercel hosts never are.
 */
export function shouldForceNoindexForHost(host: string | null | undefined): boolean {
  return isVercelDeploymentHostname(host);
}

export const X_ROBOTS_NOINDEX = 'noindex, nofollow';
