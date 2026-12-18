import { describe, expect, it } from 'vitest';
import type { MyRentCalendarDay } from './myrent.types';
import {
  LISTING_REFERENCE_ADULTS,
  listingReferenceAdultsForCapacity,
  listingReferenceAdultsForSlug,
  requiredStayNightsFromDay,
  stayNightsFreeInCalendar,
} from './myrent.listing-from-price';
import { rooms } from '@/modules/rooms/rooms.config';

describe('listing from price helpers', () => {
  const day = (d: string, min_stay?: number): MyRentCalendarDay => ({
    day: d,
    free: 'Y',
    is_booked: 'N',
    enable: 'Y',
    min_stay,
  });

  it('requiredStayNights poštuje MyRent min_stay i Ginko MIN_NIGHTS', () => {
    expect(requiredStayNightsFromDay(undefined)).toBe(1);
    expect(requiredStayNightsFromDay(day('2026-08-01', 3))).toBe(3);
    expect(requiredStayNightsFromDay(day('2026-08-01', 1))).toBe(1);
  });

  it('stayNightsFreeInCalendar odbija zauzetu noć', () => {
    const byDay = new Map<string, MyRentCalendarDay>([
      ['2026-08-01', day('2026-08-01')],
      ['2026-08-02', { ...day('2026-08-02'), is_booked: 'Y' }],
    ]);
    expect(stayNightsFreeInCalendar(byDay, '2026-08-01', 1)).toBe(true);
    expect(stayNightsFreeInCalendar(byDay, '2026-08-01', 2)).toBe(false);
  });
});

describe('listingReferenceAdultsForCapacity', () => {
  it('Ginko 6 (capacity 1) → 1 odrasla za napomenu', () => {
    expect(listingReferenceAdultsForCapacity(1)).toBe(1);
  });

  it('kapacitet ≥ 2 → LISTING_REFERENCE_ADULTS (ne max kapacitet)', () => {
    expect(listingReferenceAdultsForCapacity(2)).toBe(LISTING_REFERENCE_ADULTS);
    expect(listingReferenceAdultsForCapacity(3)).toBe(LISTING_REFERENCE_ADULTS);
    expect(listingReferenceAdultsForCapacity(4)).toBe(LISTING_REFERENCE_ADULTS);
  });

  it('nevaljani capacity → barem 1', () => {
    expect(listingReferenceAdultsForCapacity(0)).toBe(1);
    expect(listingReferenceAdultsForCapacity(-2)).toBe(1);
  });

  it('sve smještajne jedinice: napomena adults = min(2, capacity)', () => {
    for (const room of rooms) {
      expect(
        listingReferenceAdultsForCapacity(room.capacity),
        room.slug,
      ).toBe(Math.min(2, Math.max(1, room.capacity)));
    }
  });
});

describe('listingReferenceAdultsForSlug', () => {
  it('Ginko 6 → 1; ostale jedinice → 2 (isti helper kao quote)', () => {
    expect(listingReferenceAdultsForSlug('ginko-6')).toBe(1);
    for (const room of rooms) {
      expect(listingReferenceAdultsForSlug(room.slug), room.slug).toBe(
        listingReferenceAdultsForCapacity(room.capacity),
      );
    }
  });
});
