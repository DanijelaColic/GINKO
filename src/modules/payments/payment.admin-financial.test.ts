import { describe, expect, it } from 'vitest';
import {
  buildBookingAdminFinancialSummary,
  detectPossiblePriceMismatch,
} from './payment.admin-financial';

describe('buildBookingAdminFinancialSummary', () => {
  it('preplata kad neto kartično > ugovorena cijena', () => {
    const s = buildBookingAdminFinancialSummary({
      bookingId: 'b1',
      totalPriceEur: 100,
      depositEur: 50,
      settlement: {
        captured: true,
        capturedCents: 15000,
        refundedCents: 0,
        netCents: 15000,
      },
      reservedCents: 0,
    });
    expect(s.remainingToPayCents).toBe(0);
    expect(s.overpaymentCents).toBe(5000);
    expect(s.refundAvailableCents).toBe(15000);
  });

  it('preostalo za plaćanje kad neto < ugovorena cijena', () => {
    const s = buildBookingAdminFinancialSummary({
      bookingId: 'b1',
      totalPriceEur: 200,
      depositEur: 50,
      settlement: {
        captured: true,
        capturedCents: 5000,
        refundedCents: 0,
        netCents: 5000,
      },
      reservedCents: 0,
    });
    expect(s.remainingToPayCents).toBe(15000);
    expect(s.overpaymentCents).toBe(0);
  });

  it('djelomični povrat smanjuje neto i refund avail', () => {
    const s = buildBookingAdminFinancialSummary({
      bookingId: 'b1',
      totalPriceEur: 100,
      depositEur: 50,
      settlement: {
        captured: true,
        capturedCents: 10000,
        refundedCents: 3000,
        netCents: 7000,
      },
      reservedCents: 3000,
    });
    expect(s.cardNetCents).toBe(7000);
    expect(s.refundAvailableCents).toBe(7000);
  });

  it('pending/uncertain reserved smanjuje refund avail ispod neta', () => {
    const s = buildBookingAdminFinancialSummary({
      bookingId: 'b1',
      totalPriceEur: 100,
      depositEur: 50,
      settlement: {
        captured: true,
        capturedCents: 10000,
        refundedCents: 0,
        netCents: 10000,
      },
      reservedCents: 4000, // pending/uncertain
    });
    expect(s.cardNetCents).toBe(10000);
    expect(s.refundAvailableCents).toBe(6000);
  });

  it('potpuni povrat → refund avail 0', () => {
    const s = buildBookingAdminFinancialSummary({
      bookingId: 'b1',
      totalPriceEur: 80,
      depositEur: 40,
      settlement: {
        captured: true,
        capturedCents: 8000,
        refundedCents: 8000,
        netCents: 0,
      },
      reservedCents: 8000,
    });
    expect(s.refundAvailableCents).toBe(0);
    expect(s.cardNetCents).toBe(0);
  });

  it('bez capture → nepoznati kartični podaci, refund 0', () => {
    const s = buildBookingAdminFinancialSummary({
      bookingId: 'b1',
      totalPriceEur: 120,
      depositEur: 60,
      settlement: {
        captured: false,
        capturedCents: 0,
        refundedCents: 0,
        netCents: 0,
      },
      reservedCents: 0,
    });
    expect(s.cardSettlementKnown).toBe(false);
    expect(s.refundAvailableCents).toBe(0);
    expect(s.untrackedPaymentsNote.length).toBeGreaterThan(10);
  });

  it('decimalna cijena (90.50) → centi točno', () => {
    const s = buildBookingAdminFinancialSummary({
      bookingId: 'b1',
      totalPriceEur: 90.5,
      depositEur: 45.25,
      settlement: {
        captured: true,
        capturedCents: 4525,
        refundedCents: 0,
        netCents: 4525,
      },
      reservedCents: 0,
    });
    expect(s.remainingToPayCents).toBe(4525);
  });

  it('observed price_sum ≠ Ginko → mismatch warning bez overwrite tvrdnje', () => {
    expect(
      detectPossiblePriceMismatch({
        totalPriceEur: 195,
        observedMyrentPriceSum: 90,
      }),
    ).toBe(true);
    const s = buildBookingAdminFinancialSummary({
      bookingId: 'b1',
      totalPriceEur: 195,
      depositEur: 50,
      settlement: {
        captured: true,
        capturedCents: 5000,
        refundedCents: 0,
        netCents: 5000,
      },
      reservedCents: 0,
      observedMyrentPriceSum: 90,
    });
    expect(s.priceMismatchPossible).toBe(true);
    expect(s.priceMismatchWarning).toMatch(/price_sum nije potvrđen/);
    expect(s.ginkoPriceSyncNote).toMatch(/nisu automatski sinkronizirane/);
    expect(s.balanceInformationalNote).toMatch(/MyRentu/);
  });

  it('isti iznos → bez mismatch upozorenja', () => {
    const s = buildBookingAdminFinancialSummary({
      bookingId: 'b1',
      totalPriceEur: 90.5,
      depositEur: 45,
      settlement: {
        captured: false,
        capturedCents: 0,
        refundedCents: 0,
        netCents: 0,
      },
      reservedCents: 0,
      observedMyrentPriceSum: 90.5,
    });
    expect(s.priceMismatchPossible).toBe(false);
    expect(s.priceMismatchWarning).toBeNull();
  });
});
