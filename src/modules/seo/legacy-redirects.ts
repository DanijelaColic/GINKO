/**
 * Trajni (308) SEO redirecti sa starog MyRent portala na novi Next.js site.
 *
 * Primjena: `src/proxy.ts` (ne next.config) — bez prosljeđivanja query stringa
 * (stari booking/payment parametri ne smiju ići na javne stranice).
 *
 * Redoslijed u polju = prioritet (specifično ispred catch-all).
 * Locale `de` → EN jer DE nije u routing.locales.
 */

export type LegacyRedirect = {
  source: string;
  destination: string;
  permanent: true;
};

/**
 * MyRent + section prefixi (blogs/home) + privacy ispravke.
 * Catch-all `/objects/:path*` ostaje nakon privacy/price_lists pravila.
 */
export const MYRENT_LEGACY_REDIRECTS: LegacyRedirect[] = [
  // ── Privacy (ispred /users i /objects catch-all) ───────────────
  { source: '/privacy_policy', destination: '/privacy', permanent: true },
  {
    source: '/users/privacy_policy',
    destination: '/privacy',
    permanent: true,
  },
  {
    source: '/objects/users/privacy_policy',
    destination: '/privacy',
    permanent: true,
  },
  {
    source: '/hr/users/privacy_policy',
    destination: '/privacy',
    permanent: true,
  },
  {
    source: '/hr/objects/users/privacy_policy',
    destination: '/privacy',
    permanent: true,
  },
  {
    source: '/:locale(en|cs)/users/privacy_policy',
    destination: '/:locale/privacy',
    permanent: true,
  },
  {
    source: '/:locale(en|cs)/objects/users/privacy_policy',
    destination: '/:locale/privacy',
    permanent: true,
  },
  {
    source: '/de/users/privacy_policy',
    destination: '/en/privacy',
    permanent: true,
  },
  {
    source: '/de/objects/users/privacy_policy',
    destination: '/en/privacy',
    permanent: true,
  },

  // ── Cjenici → /rooms (ispred users/:path* → /) ─────────────────
  { source: '/users/price_lists', destination: '/rooms', permanent: true },
  {
    source: '/hr/users/price_lists',
    destination: '/rooms',
    permanent: true,
  },
  {
    source: '/:locale(en|cs)/users/price_lists',
    destination: '/:locale/rooms',
    permanent: true,
  },
  {
    source: '/de/users/price_lists',
    destination: '/en/rooms',
    permanent: true,
  },
  {
    source: '/blogs/users/price_lists',
    destination: '/rooms',
    permanent: true,
  },
  {
    source: '/home/users/price_lists',
    destination: '/rooms',
    permanent: true,
  },

  // ── /blogs/* MyRent section (samo poznati segmenti) ────────────
  {
    source: '/blogs/pictures/:path*',
    destination: '/gallery',
    permanent: true,
  },
  { source: '/blogs/objects/:path*', destination: '/rooms', permanent: true },
  { source: '/blogs/reviews/:path*', destination: '/', permanent: true },
  { source: '/blogs/users/:path*', destination: '/', permanent: true },
  { source: '/blogs', destination: '/', permanent: true },

  // ── /home/* MyRent section ─────────────────────────────────────
  {
    source: '/home/pictures/:path*',
    destination: '/gallery',
    permanent: true,
  },
  { source: '/home/objects/:path*', destination: '/rooms', permanent: true },
  { source: '/home/reviews/:path*', destination: '/', permanent: true },
  { source: '/home/users/:path*', destination: '/', permanent: true },
  { source: '/home', destination: '/', permanent: true },

  // ── Klasični MyRent (bez locale) ───────────────────────────────
  { source: '/users/:path*', destination: '/', permanent: true },
  { source: '/objects/:path*', destination: '/rooms', permanent: true },
  { source: '/pictures/:path*', destination: '/gallery', permanent: true },
  { source: '/reviews/:path*', destination: '/', permanent: true },

  // ── HR (default locale bez /hr prefixa na novom siteu) ─────────
  { source: '/hr', destination: '/', permanent: true },
  { source: '/hr/', destination: '/', permanent: true },
  { source: '/hr/users/:path*', destination: '/', permanent: true },
  { source: '/hr/objects/:path*', destination: '/rooms', permanent: true },
  { source: '/hr/pictures/:path*', destination: '/gallery', permanent: true },
  { source: '/hr/reviews/:path*', destination: '/', permanent: true },

  // ── EN / CS ────────────────────────────────────────────────────
  {
    source: '/:locale(en|cs)/users/:path*',
    destination: '/:locale',
    permanent: true,
  },
  {
    source: '/:locale(en|cs)/objects/:path*',
    destination: '/:locale/rooms',
    permanent: true,
  },
  {
    source: '/:locale(en|cs)/pictures/:path*',
    destination: '/:locale/gallery',
    permanent: true,
  },
  {
    source: '/:locale(en|cs)/reviews/:path*',
    destination: '/:locale',
    permanent: true,
  },

  // ── DE legacy → EN ─────────────────────────────────────────────
  { source: '/de/users/:path*', destination: '/en', permanent: true },
  { source: '/de/objects/:path*', destination: '/en/rooms', permanent: true },
  {
    source: '/de/pictures/:path*',
    destination: '/en/gallery',
    permanent: true,
  },
  { source: '/de/reviews/:path*', destination: '/en', permanent: true },
  { source: '/de', destination: '/en', permanent: true },
];

/** Stari guide slugovi (Zadar copy-paste) → Daruvar vodiči. */
export const LEGACY_GUIDE_REDIRECTS: LegacyRedirect[] = [
  {
    source: '/guides/sto-posjetiti-u-zadru',
    destination: '/guides/sto-posjetiti-u-daruvaru',
    permanent: true,
  },
  {
    source: '/guides/kako-planirati-odmor-u-zadru',
    destination: '/guides/kako-planirati-odmor-u-daruvaru',
    permanent: true,
  },
  {
    source: '/:locale(en|cs)/guides/sto-posjetiti-u-zadru',
    destination: '/:locale/guides/sto-posjetiti-u-daruvaru',
    permanent: true,
  },
  {
    source: '/:locale(en|cs)/guides/kako-planirati-odmor-u-zadru',
    destination: '/:locale/guides/kako-planirati-odmor-u-daruvaru',
    permanent: true,
  },
  {
    source: '/de/guides/sto-posjetiti-u-zadru',
    destination: '/en/guides/sto-posjetiti-u-daruvaru',
    permanent: true,
  },
  {
    source: '/de/guides/kako-planirati-odmor-u-zadru',
    destination: '/en/guides/kako-planirati-odmor-u-daruvaru',
    permanent: true,
  },
];

export const ALL_LEGACY_REDIRECTS: LegacyRedirect[] = [
  ...MYRENT_LEGACY_REDIRECTS,
  ...LEGACY_GUIDE_REDIRECTS,
];

/** Next.js-style source pattern → path match (za middleware + testove). */
export function matchLegacySource(sourcePattern: string, path: string): boolean {
  let i = 0;
  let out = '^';
  const s = sourcePattern;

  while (i < s.length) {
    if (s.startsWith(':locale(', i)) {
      const end = s.indexOf(')', i);
      const alts = s.slice(i + ':locale('.length, end);
      out += `(?:${alts})`;
      i = end + 1;
      continue;
    }
    if (s.startsWith(':path*', i)) {
      out += '.*';
      i += ':path*'.length;
      continue;
    }
    if (s[i] === ':' && /[A-Za-z_]/.test(s[i + 1] ?? '')) {
      let j = i + 1;
      while (j < s.length && /[A-Za-z0-9_]/.test(s[j]!)) j += 1;
      out += '[^/]+';
      i = j;
      continue;
    }
    const ch = s[i]!;
    out += /[.*+?^${}()|[\]\\]/.test(ch) ? `\\${ch}` : ch;
    i += 1;
  }

  out += '$';
  return new RegExp(out).test(path);
}

/** Zamijeni `:locale` u destination prema pathu (en|cs|de). */
export function resolveLegacyDestination(
  destination: string,
  path: string,
): string {
  const localeMatch = path.match(/^\/(en|cs|de)(?:\/|$)/);
  const locale = localeMatch?.[1];
  if (!locale || !destination.includes(':locale')) return destination;
  return destination.replaceAll(':locale', locale);
}

/**
 * Prvo poklapanje u ALL_LEGACY_REDIRECTS.
 * Vraća destination path bez query stringa.
 */
export function findLegacyRedirect(pathname: string): string | null {
  const path =
    pathname.length > 1 && pathname.endsWith('/')
      ? pathname.slice(0, -1)
      : pathname;

  for (const rule of ALL_LEGACY_REDIRECTS) {
    if (
      matchLegacySource(rule.source, path) ||
      matchLegacySource(rule.source, pathname)
    ) {
      return resolveLegacyDestination(rule.destination, path);
    }
  }
  return null;
}
