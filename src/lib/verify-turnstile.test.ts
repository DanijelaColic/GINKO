import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  isProductionRuntime,
  isTurnstileHostnameAllowed,
  verifyTurnstileToken,
} from './verify-turnstile';

describe('Turnstile hostname allowlist', () => {
  it('dopušta apex, www, tau, localhost', () => {
    expect(isTurnstileHostnameAllowed('ginko-sobe.com')).toBe(true);
    expect(isTurnstileHostnameAllowed('www.ginko-sobe.com')).toBe(true);
    expect(isTurnstileHostnameAllowed('ginko-tau.vercel.app')).toBe(true);
    expect(isTurnstileHostnameAllowed('localhost')).toBe(true);
  });

  it('odbija nepoznati host', () => {
    expect(isTurnstileHostnameAllowed('evil.example.com')).toBe(false);
  });
});

describe('verifyTurnstileToken production gate', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('production bez secreta → odbij (nema bypassa)', async () => {
    const result = await verifyTurnstileToken('token', '1.1.1.1', {
      VERCEL_ENV: 'production',
      TURNSTILE_SECRET_KEY: '',
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/CAPTCHA/i);
  });

  it('development bez secreta → skip ok', async () => {
    const result = await verifyTurnstileToken('token', undefined, {
      VERCEL_ENV: 'development',
    });
    expect(result).toEqual({ ok: true });
  });

  it('production + uspješan verify s www hostname', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ success: true, hostname: 'www.ginko-sobe.com' }),
      })),
    );
    const result = await verifyTurnstileToken('tok', '1.1.1.1', {
      VERCEL_ENV: 'production',
      TURNSTILE_SECRET_KEY: 'secret',
    });
    expect(result).toEqual({ ok: true });
  });

  it('production + uspjeh ali zao hostname → odbij', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ success: true, hostname: 'phish.example' }),
      })),
    );
    const result = await verifyTurnstileToken('tok', undefined, {
      VERCEL_ENV: 'production',
      TURNSTILE_SECRET_KEY: 'secret',
    });
    expect(result.ok).toBe(false);
  });

  it('isProductionRuntime', () => {
    expect(isProductionRuntime({ VERCEL_ENV: 'production' })).toBe(true);
    expect(isProductionRuntime({ VERCEL_ENV: 'preview' })).toBe(false);
  });
});
