import { describe, expect, it } from 'vitest';
import { findLegacyRedirect } from './legacy-redirects';

/**
 * Regresija: premještaj next.config → proxy ne smije uhvatiti produkcijske rute
 * ni skinuti query s booking/Saferpay/admin/cron putanja (te rute uopće ne matchaju).
 */
describe('legacy redirects vs production routes', () => {
  const productionPaths = [
    '/',
    '/rooms',
    '/rooms/ginko-1',
    '/gallery',
    '/guides',
    '/guides/sto-posjetiti-u-daruvaru',
    '/booking',
    '/booking/confirmation/11111111-1111-4111-8111-111111111111',
    '/en/booking',
    '/cs/booking',
    '/privacy',
    '/en/privacy',
    '/cookies',
    '/opci-poslovni-uvjeti',
    '/sobe-daruvar',
    '/wellness-daruvar',
    '/admin',
    '/admin/login',
    '/admin/bookings',
    '/api/questions',
    '/api/payments/checkout',
    '/api/webhooks/saferpay',
    '/api/webhooks/worldline',
    '/api/cron/payment-hold-release',
    '/api/cron/myrent-cancel-sync',
    '/api/bookings',
    '/robots.txt',
    '/sitemap.xml',
  ];

  it('nijedna produkcijska ruta nije legacy redirect', () => {
    for (const path of productionPaths) {
      expect(findLegacyRedirect(path), path).toBeNull();
    }
  });

  it('booking query pathovi (samo pathname) nisu legacy', () => {
    // proxy gleda samo pathname; query ostaje na requestu ako nema redirecta
    expect(findLegacyRedirect('/booking')).toBeNull();
    expect(findLegacyRedirect('/en/booking')).toBeNull();
    expect(
      findLegacyRedirect(
        '/booking/confirmation/11111111-1111-4111-8111-111111111111',
      ),
    ).toBeNull();
  });

  it('legacy redirect destination je čist path (ugovor za strip query u proxyju)', () => {
    const dest = findLegacyRedirect('/users/privacy_policy');
    expect(dest).toBe('/privacy');
    expect(dest).not.toMatch(/[?#]/);
  });
});
