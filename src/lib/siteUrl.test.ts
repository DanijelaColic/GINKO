import { afterEach, describe, expect, it } from 'vitest';
import { getSiteUrl, normalizeSiteUrl } from './siteUrl';

describe('getSiteUrl', () => {
  const keys = [
    'SITE_URL',
    'NEXT_PUBLIC_SITE_URL',
    'VERCEL_PROJECT_PRODUCTION_URL',
  ] as const;
  const prev: Record<string, string | undefined> = {};

  afterEach(() => {
    for (const k of keys) {
      if (prev[k] === undefined) delete process.env[k];
      else process.env[k] = prev[k];
    }
  });

  function wipe() {
    for (const k of keys) {
      prev[k] = process.env[k];
      delete process.env[k];
    }
  }

  it('SITE_URL ima prednost (trenutni tau host)', () => {
    wipe();
    process.env.SITE_URL = 'https://ginko-tau.vercel.app';
    process.env.NEXT_PUBLIC_SITE_URL = 'https://www.ginko-sobe.com';
    expect(getSiteUrl()).toBe('https://ginko-tau.vercel.app');
  });

  it('fallback kanonski www', () => {
    wipe();
    expect(getSiteUrl()).toBe('https://www.ginko-sobe.com');
  });

  it('budući prod URL za Saferpay return/notify', () => {
    wipe();
    process.env.SITE_URL = 'https://www.ginko-sobe.com';
    expect(getSiteUrl()).toBe('https://www.ginko-sobe.com');
    expect(
      `${getSiteUrl()}/api/webhooks/saferpay?oid=abc&result=success`,
    ).toBe(
      'https://www.ginko-sobe.com/api/webhooks/saferpay?oid=abc&result=success',
    );
  });

  it('normalizeSiteUrl prihvaća www kanonski host', () => {
    expect(normalizeSiteUrl('https://www.ginko-sobe.com')).toBe(
      'https://www.ginko-sobe.com',
    );
  });
});
