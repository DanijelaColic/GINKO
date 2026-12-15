import { describe, expect, it } from 'vitest';
import {
  isCanonicalPublicHostname,
  isVercelDeploymentHostname,
  shouldForceNoindexForHost,
} from './deployment-host';
import {
  getIndexingRobots,
  isSeoNoindexEnvironment,
  shouldNoindexForRequest,
} from './indexing';

describe('deployment host / SEO', () => {
  it('prepoznaje Vercel deployment hostove', () => {
    expect(isVercelDeploymentHostname('ginko-tau.vercel.app')).toBe(true);
    expect(isVercelDeploymentHostname('ginko-abc-preview.vercel.app')).toBe(true);
    expect(isVercelDeploymentHostname('www.ginko-sobe.com')).toBe(false);
    expect(isVercelDeploymentHostname('ginko-sobe.com')).toBe(false);
  });

  it('kanonski public hostovi', () => {
    expect(isCanonicalPublicHostname('www.ginko-sobe.com')).toBe(true);
    expect(isCanonicalPublicHostname('ginko-sobe.com')).toBe(true);
  });

  it('tau uvijek force noindex', () => {
    expect(shouldForceNoindexForHost('ginko-tau.vercel.app')).toBe(true);
  });

  it('SEO_NOINDEX=1 → noindex na www', () => {
    expect(
      shouldNoindexForRequest('www.ginko-sobe.com', {
        VERCEL_ENV: 'production',
        SEO_NOINDEX: '1',
      }),
    ).toBe(true);
  });

  it('bez SEO_NOINDEX: www indexable, tau noindex', () => {
    const env = { VERCEL_ENV: 'production' };
    expect(isSeoNoindexEnvironment(env)).toBe(false);
    expect(shouldNoindexForRequest('www.ginko-sobe.com', env)).toBe(false);
    expect(shouldNoindexForRequest('ginko-tau.vercel.app', env)).toBe(true);
    expect(getIndexingRobots(env, 'www.ginko-sobe.com')).toMatchObject({
      index: true,
    });
    expect(getIndexingRobots(env, 'ginko-tau.vercel.app')).toEqual({
      index: false,
      follow: false,
    });
  });

  it('preview env → noindex i na www hostnameu', () => {
    expect(
      shouldNoindexForRequest('www.ginko-sobe.com', { VERCEL_ENV: 'preview' }),
    ).toBe(true);
  });
});
