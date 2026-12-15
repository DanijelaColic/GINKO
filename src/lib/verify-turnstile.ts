/**
 * Cloudflare Turnstile server-side verify.
 * Lokalni/dev: bez secret-a → skip.
 * VERCEL_ENV=production: secret obavezan (nema bypassa).
 */

type TurnstileVerifyResponse = {
  success: boolean;
  hostname?: string;
  'error-codes'?: string[];
};

/** Hostnames allowed for this widget (apex covers www per Cloudflare docs + explicit www). */
const ALLOWED_HOSTNAMES = new Set([
  'localhost',
  '127.0.0.1',
  'ginko-tau.vercel.app',
  'ginko-sobe.com',
  'www.ginko-sobe.com',
]);

export function isTurnstileConfigured(): boolean {
  return Boolean(process.env.TURNSTILE_SECRET_KEY?.trim());
}

type EnvLike = Record<string, string | undefined>;

export function isProductionRuntime(env: EnvLike = process.env): boolean {
  return (env.VERCEL_ENV ?? '').trim().toLowerCase() === 'production';
}

export function isTurnstileHostnameAllowed(
  hostname: string | undefined | null,
): boolean {
  if (!hostname) return false;
  const h = hostname.trim().toLowerCase();
  if (ALLOWED_HOSTNAMES.has(h)) return true;
  // Preview deployments: *.vercel.app (not production tau alone — still allowed for preview widgets)
  if (h.endsWith('.vercel.app')) return true;
  return false;
}

export async function verifyTurnstileToken(
  token: unknown,
  remoteip?: string,
  env: EnvLike = process.env,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const secret = env.TURNSTILE_SECRET_KEY?.trim();

  if (!secret) {
    if (isProductionRuntime(env)) {
      console.error('[turnstile] TURNSTILE_SECRET_KEY missing in production');
      return {
        ok: false,
        error:
          'Prijava nije dostupna: CAPTCHA nije konfigurirana na produkciji.',
      };
    }
    // Lokalni/dev / preview bez keyeva: ne blokiraj.
    return { ok: true };
  }

  if (typeof token !== 'string' || !token.trim()) {
    return { ok: false, error: 'Potrebna je CAPTCHA provjera. Osvježite stranicu.' };
  }

  try {
    const body = new URLSearchParams();
    body.set('secret', secret);
    body.set('response', token.trim());
    if (remoteip && remoteip !== 'unknown') {
      body.set('remoteip', remoteip);
    }

    const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    });

    if (!res.ok) {
      console.error('[turnstile] siteverify HTTP', res.status);
      return {
        ok: false,
        error: 'CAPTCHA provjera trenutno nije dostupna. Pokušajte ponovno.',
      };
    }

    const data = (await res.json()) as TurnstileVerifyResponse;
    if (!data.success) {
      console.warn('[turnstile] failed', data['error-codes']);
      return { ok: false, error: 'CAPTCHA nije uspjela. Pokušajte ponovno.' };
    }

    if (!isTurnstileHostnameAllowed(data.hostname)) {
      console.warn('[turnstile] hostname rejected', data.hostname);
      return { ok: false, error: 'CAPTCHA hostname nije dopušten.' };
    }

    return { ok: true };
  } catch (err) {
    console.error('[turnstile] verify error', err);
    return {
      ok: false,
      error: 'CAPTCHA provjera trenutno nije dostupna. Pokušajte ponovno.',
    };
  }
}
