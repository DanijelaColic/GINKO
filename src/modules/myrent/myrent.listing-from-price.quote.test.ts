/**
 * Listing quote mora slati isti broj odraslih kao napomena uz „Od X €”.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { rooms } from '@/modules/rooms/rooms.config';
import { MYRENT_OBJECT_IDS } from './myrent.config';
import { addIsoDays } from './myrent.ranges';
import type { MyRentCalendarDay } from './myrent.types';
import type { MyRentPricePeriodResult } from './myrent.price-period';

vi.mock('./myrent.calendar', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./myrent.calendar')>();
  return {
    ...actual,
    fetchMyRentCalendar: vi.fn(),
  };
});

vi.mock('./myrent.price-period', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./myrent.price-period')>();
  return {
    ...actual,
    fetchMyRentPricePeriodDetails: vi.fn(),
  };
});

vi.mock('./myrent.config', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./myrent.config')>();
  return {
    ...actual,
    isMyRentConfigured: vi.fn(() => true),
  };
});

import { fetchMyRentCalendar } from './myrent.calendar';
import { fetchMyRentPricePeriodDetails } from './myrent.price-period';
import {
  computeListingFromPriceMap,
  listingReferenceAdultsForSlug,
} from './myrent.listing-from-price';

const calendarMock = vi.mocked(fetchMyRentCalendar);
const periodMock = vi.mocked(fetchMyRentPricePeriodDetails);

function freeDays(dateFrom: string, dateUntil: string): MyRentCalendarDay[] {
  const days: MyRentCalendarDay[] = [];
  for (let d = dateFrom; d <= dateUntil; d = addIsoDays(d, 1)) {
    days.push({
      day: d,
      price: 50,
      free: 'Y',
      enable: 'Y',
      is_booked: 'N',
      stock_available: 1,
      stock_free: 1,
    });
  }
  return days;
}

function periodResult(
  objectId: number,
  adults: number,
  total: number,
): MyRentPricePeriodResult {
  return {
    objectId,
    objectFree: true,
    accommodationTotal: total,
    currencyCode: 'EUR',
    advancePercent: 50,
    adults,
    children: 0,
    totalGuests: adults,
    nights: [{ day: '2026-12-25', price: total }],
  };
}

describe('computeListingFromPriceMap referentni adults', () => {
  const prev = {
    enabled: process.env.MYRENT_PRICING_ENABLED,
    mock: process.env.MYRENT_PRICING_MOCK,
    vercel: process.env.VERCEL_ENV,
  };

  beforeEach(() => {
    calendarMock.mockReset();
    periodMock.mockReset();
    process.env.MYRENT_PRICING_ENABLED = 'true';
    process.env.MYRENT_PRICING_MOCK = 'false';
    delete process.env.VERCEL_ENV;

    calendarMock.mockImplementation(async ({ dateFrom, dateUntil, objectId }) => {
      const days = freeDays(dateFrom, dateUntil);
      return {
        objectId: objectId ?? 0,
        roomSlug: null,
        dateFrom,
        dateUntil,
        days,
        occupied: [],
        summary: {
          totalDays: days.length,
          occupiedDays: 0,
          availableDays: days.length,
        },
      };
    });

    periodMock.mockImplementation(async ({ objectId, adults }) =>
      periodResult(objectId, adults, adults === 1 ? 42 : 60),
    );
  });

  afterEach(() => {
    if (prev.enabled === undefined) delete process.env.MYRENT_PRICING_ENABLED;
    else process.env.MYRENT_PRICING_ENABLED = prev.enabled;
    if (prev.mock === undefined) delete process.env.MYRENT_PRICING_MOCK;
    else process.env.MYRENT_PRICING_MOCK = prev.mock;
    if (prev.vercel === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = prev.vercel;
  });

  it('Ginko 6 quote šalje adults=1; ostali MyRent slugovi adults=2', async () => {
    const map = await computeListingFromPriceMap();

    expect(map['ginko-6']?.mode).toBe('from');
    if (map['ginko-6']?.mode === 'from') {
      expect(map['ginko-6'].perNight).toBe(42);
    }

    const calls = periodMock.mock.calls.map(([params]) => ({
      objectId: params.objectId,
      adults: params.adults,
    }));

    const ginko6Id = MYRENT_OBJECT_IDS['ginko-6'];
    const ginko6Calls = calls.filter((c) => c.objectId === ginko6Id);
    expect(ginko6Calls.length).toBeGreaterThan(0);
    expect(ginko6Calls.every((c) => c.adults === 1)).toBe(true);

    for (const room of rooms) {
      if (room.slug === 'ginko-spa-1') continue;
      const expected = listingReferenceAdultsForSlug(room.slug);
      const objectId = MYRENT_OBJECT_IDS[room.slug];
      const slugCalls = calls.filter((c) => c.objectId === objectId);
      expect(slugCalls.length, room.slug).toBeGreaterThan(0);
      expect(
        slugCalls.every((c) => c.adults === expected),
        room.slug,
      ).toBe(true);
    }
  });
});
