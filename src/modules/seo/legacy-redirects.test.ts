import { describe, expect, it } from 'vitest';
import {
  ALL_LEGACY_REDIRECTS,
  LEGACY_GUIDE_REDIRECTS,
  MYRENT_LEGACY_REDIRECTS,
  findLegacyRedirect,
  matchLegacySource,
  resolveLegacyDestination,
} from './legacy-redirects';
import { CANONICAL_SITE_ORIGIN } from './deployment-host';

describe('MYRENT_LEGACY_REDIRECTS', () => {
  it('sve su permanent: true (308 u proxyju)', () => {
    for (const rule of ALL_LEGACY_REDIRECTS) {
      expect(rule.permanent).toBe(true);
    }
  });

  it('nema konflikta source patterna (jedinstveni source stringovi)', () => {
    const sources = ALL_LEGACY_REDIRECTS.map((r) => r.source);
    expect(new Set(sources).size).toBe(sources.length);
  });

  it('privacy_policy ide na /privacy (ne na /rooms ni /)', () => {
    const cases: Array<{ path: string; dest: string }> = [
      { path: '/privacy_policy', dest: '/privacy' },
      { path: '/users/privacy_policy', dest: '/privacy' },
      { path: '/objects/users/privacy_policy', dest: '/privacy' },
      { path: '/hr/users/privacy_policy', dest: '/privacy' },
      { path: '/hr/objects/users/privacy_policy', dest: '/privacy' },
      { path: '/en/users/privacy_policy', dest: '/en/privacy' },
      { path: '/cs/objects/users/privacy_policy', dest: '/cs/privacy' },
      { path: '/de/users/privacy_policy', dest: '/en/privacy' },
      { path: '/de/objects/users/privacy_policy', dest: '/en/privacy' },
    ];
    for (const { path, dest } of cases) {
      expect(findLegacyRedirect(path), path).toBe(dest);
    }
  });

  it('GSC MyRent URL-ovi iz audita', () => {
    expect(findLegacyRedirect('/blogs/users/about')).toBe('/');
    expect(findLegacyRedirect('/blogs/pictures/gallery')).toBe('/gallery');
    expect(findLegacyRedirect('/objects/objects/list')).toBe('/rooms');
    expect(findLegacyRedirect('/objects/users/privacy_policy')).toBe('/privacy');
    expect(findLegacyRedirect('/home/pictures/gallery')).toBe('/gallery');
    expect(findLegacyRedirect('/cs/objects/list')).toBe('/cs/rooms');
    expect(findLegacyRedirect('/cs/objects/list/')).toBe('/cs/rooms');
    expect(findLegacyRedirect('/blogs/users/price_lists')).toBe('/rooms');
  });

  it('galerije → /gallery; popisi/cjenici → /rooms; about/reviews → home', () => {
    expect(findLegacyRedirect('/pictures/gallery')).toBe('/gallery');
    expect(findLegacyRedirect('/en/pictures/gallery')).toBe('/en/gallery');
    expect(findLegacyRedirect('/home/pictures/gallery')).toBe('/gallery');
    expect(findLegacyRedirect('/objects/list')).toBe('/rooms');
    expect(findLegacyRedirect('/blogs/objects/list')).toBe('/rooms');
    expect(findLegacyRedirect('/users/price_lists')).toBe('/rooms');
    expect(findLegacyRedirect('/en/users/price_lists')).toBe('/en/rooms');
    expect(findLegacyRedirect('/users/about')).toBe('/');
    expect(findLegacyRedirect('/reviews/list')).toBe('/');
    expect(findLegacyRedirect('/blogs/reviews/list')).toBe('/');
    expect(findLegacyRedirect('/home/users/about')).toBe('/');
  });

  it('zadržava postojeća locale mapiranja', () => {
    expect(findLegacyRedirect('/en/objects/list')).toBe('/en/rooms');
    expect(findLegacyRedirect('/en/users/about')).toBe('/en');
    expect(findLegacyRedirect('/hr/objects/list')).toBe('/rooms');
    expect(findLegacyRedirect('/cs/objects/list')).toBe('/cs/rooms');
    expect(findLegacyRedirect('/de/objects/list')).toBe('/en/rooms');
    expect(findLegacyRedirect('/de/pictures/gallery')).toBe('/en/gallery');
  });

  it('specifična privacy pravila pobjeđuju objects catch-all', () => {
    const privacyIdx = MYRENT_LEGACY_REDIRECTS.findIndex(
      (r) => r.source === '/objects/users/privacy_policy',
    );
    const objectsCatchIdx = MYRENT_LEGACY_REDIRECTS.findIndex(
      (r) => r.source === '/objects/:path*',
    );
    expect(privacyIdx).toBeGreaterThanOrEqual(0);
    expect(objectsCatchIdx).toBeGreaterThan(privacyIdx);
  });

  it('ne hvata nepoznate /api /payment /admin puteve', () => {
    expect(findLegacyRedirect('/api/questions')).toBeNull();
    expect(findLegacyRedirect('/api/payments/checkout')).toBeNull();
    expect(findLegacyRedirect('/admin/login')).toBeNull();
    expect(findLegacyRedirect('/booking')).toBeNull();
    expect(findLegacyRedirect('/payment')).toBeNull();
    expect(findLegacyRedirect('/payments')).toBeNull();
  });

  it('nema self-redirect petlje (destination ≠ matched path)', () => {
    const samples = [
      '/users/about',
      '/objects/list',
      '/blogs/users/about',
      '/privacy_policy',
      '/en/rooms',
      '/gallery',
      '/',
    ];
    for (const path of samples) {
      const dest = findLegacyRedirect(path);
      if (dest !== null) {
        expect(dest).not.toBe(path);
      }
    }
  });
});

describe('LEGACY_GUIDE_REDIRECTS', () => {
  it('mapira stare Zadar guide slugove', () => {
    expect(findLegacyRedirect('/guides/sto-posjetiti-u-zadru')).toBe(
      '/guides/sto-posjetiti-u-daruvaru',
    );
    expect(findLegacyRedirect('/en/guides/kako-planirati-odmor-u-zadru')).toBe(
      '/en/guides/kako-planirati-odmor-u-daruvaru',
    );
    expect(LEGACY_GUIDE_REDIRECTS.length).toBe(6);
  });
});

describe('matchLegacySource / resolveLegacyDestination', () => {
  it('locale + path* matching', () => {
    expect(matchLegacySource('/:locale(en|cs)/objects/:path*', '/en/objects/list')).toBe(
      true,
    );
    expect(matchLegacySource('/objects/:path*', '/objects/objects/list')).toBe(true);
    expect(matchLegacySource('/blogs/users/:path*', '/blogs/users/about')).toBe(true);
    expect(matchLegacySource('/blogs/users/:path*', '/blogs/pictures/gallery')).toBe(
      false,
    );
  });

  it('resolveLegacyDestination zamjenjuje :locale', () => {
    expect(resolveLegacyDestination('/:locale/rooms', '/en/objects/list')).toBe(
      '/en/rooms',
    );
    expect(resolveLegacyDestination('/privacy', '/en/users/privacy_policy')).toBe(
      '/privacy',
    );
  });
});

describe('canonical odredišta (produkcijski origin)', () => {
  it('javna odredišta su relativni pathovi koji se slažu s www kanonikom', () => {
    const dests = [
      findLegacyRedirect('/blogs/users/about'),
      findLegacyRedirect('/blogs/pictures/gallery'),
      findLegacyRedirect('/objects/users/privacy_policy'),
      findLegacyRedirect('/users/price_lists'),
      findLegacyRedirect('/en/users/privacy_policy'),
    ];
    for (const d of dests) {
      expect(d).toBeTruthy();
      expect(d!.startsWith('/')).toBe(true);
      expect(d).not.toMatch(/ginko-tau|vercel\.app|https?:/i);
      // Apsolutni kanonik bi bio origin + path
      expect(`${CANONICAL_SITE_ORIGIN}${d === '/' ? '' : d}`).toMatch(
        /^https:\/\/www\.ginko-sobe\.com/,
      );
    }
  });
});

describe('query stripping ugovor (proxy koristi destination path only)', () => {
  it('findLegacyRedirect ignorira da path nema query — destination je čist path', () => {
    const dest = findLegacyRedirect('/users/privacy_policy');
    expect(dest).toBe('/privacy');
    expect(dest).not.toContain('?');
    expect(dest).not.toContain('token');
    expect(dest).not.toContain('oid');
  });
});
