import { describe, expect, it } from 'vitest';
import {
  isAdminBookingStayChanged,
  resolveAdminBookingPricePatch,
} from './admin-booking-price-recalc';

const existing = {
  check_in: '2027-01-22',
  check_out: '2027-01-24',
  room_slug: 'ginko-6',
  nights: 2,
  total_price: 42,
  deposit: 21,
  price_per_night: 21,
};

const recalculatedTwoNights = {
  nights: 2,
  totalPrice: 84,
  deposit: 42,
  pricePerNight: 42,
};

const recalculatedThreeNights = {
  nights: 3,
  totalPrice: 126,
  deposit: 63,
  pricePerNight: 42,
};

describe('isAdminBookingStayChanged', () => {
  it('nepromijenjeni datumi i soba → false', () => {
    expect(
      isAdminBookingStayChanged(existing, {
        check_in: '2027-01-22',
        check_out: '2027-01-24',
        room_slug: 'ginko-6',
      }),
    ).toBe(false);
  });

  it('promjena check_out → true', () => {
    expect(
      isAdminBookingStayChanged(existing, { check_out: '2027-01-25' }),
    ).toBe(true);
  });
});

describe('resolveAdminBookingPricePatch', () => {
  it('PATCH s nepromijenjenim datumima čuva ugovorene iznose (neplaćeno)', () => {
    expect(
      resolveAdminBookingPricePatch({
        existing,
        updates: {
          check_in: '2027-01-22',
          check_out: '2027-01-24',
          room_slug: 'ginko-6',
        },
        hasCapturedPayment: false,
        recalculated: recalculatedTwoNights,
      }),
    ).toEqual({});
  });

  it('PATCH s nepromijenjenim datumima + CAPTURED čuva iznose', () => {
    expect(
      resolveAdminBookingPricePatch({
        existing,
        updates: {
          check_in: existing.check_in,
          check_out: existing.check_out,
          room_slug: existing.room_slug,
        },
        hasCapturedPayment: true,
        recalculated: recalculatedTwoNights,
      }),
    ).toEqual({});
  });

  it('stvarna promjena datuma bez CAPTURED → puni recalculate', () => {
    expect(
      resolveAdminBookingPricePatch({
        existing,
        updates: { check_out: '2027-01-25' },
        hasCapturedPayment: false,
        recalculated: recalculatedThreeNights,
      }),
    ).toEqual({
      nights: 3,
      total_price: 126,
      deposit: 63,
      price_per_night: 42,
    });
  });

  it('CAPTURED potvrđena: promjena datuma ažurira nights, čuva cijene', () => {
    expect(
      resolveAdminBookingPricePatch({
        existing: { ...existing, total_price: 42, deposit: 21 },
        updates: { check_out: '2027-01-25' },
        hasCapturedPayment: true,
        recalculated: recalculatedThreeNights,
      }),
    ).toEqual({ nights: 3 });
  });

  it('CAPTURED otkazana: čuva ugovorene iznose', () => {
    expect(
      resolveAdminBookingPricePatch({
        existing,
        updates: {
          check_in: '2027-01-22',
          check_out: '2027-01-24',
          room_slug: 'ginko-6',
        },
        hasCapturedPayment: true,
        recalculated: recalculatedTwoNights,
      }),
    ).toEqual({});
  });

  it('potpuno refundirana (CAPTURED povijest, net 0): čuva iznose pri edit-u', () => {
    expect(
      resolveAdminBookingPricePatch({
        existing,
        updates: { room_slug: 'ginko-6', check_in: '2027-01-22' },
        hasCapturedPayment: true,
        recalculated: recalculatedTwoNights,
      }),
    ).toEqual({});
  });

  it('regresija REZ-1FCA7893: isti stay ne smije 42/21 → 84/42', () => {
    const patch = resolveAdminBookingPricePatch({
      existing: {
        check_in: '2027-01-22',
        check_out: '2027-01-24',
        room_slug: 'ginko-6',
        nights: 2,
        total_price: 42,
        deposit: 21,
        price_per_night: 21,
      },
      updates: {
        check_in: '2027-01-22',
        check_out: '2027-01-24',
        room_slug: 'ginko-6',
      },
      hasCapturedPayment: true,
      recalculated: {
        nights: 2,
        totalPrice: 84,
        deposit: 42,
        pricePerNight: 42,
      },
    });
    expect(patch).toEqual({});
    expect(patch).not.toMatchObject({ total_price: 84, deposit: 42 });
  });
});
