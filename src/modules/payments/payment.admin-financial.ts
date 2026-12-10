/**
 * Admin financijski sažetak rezervacije (read-only).
 * Koristi capture settlement + refund ledger (pending/uncertain/succeeded).
 * Ne pokreće naplatu ni povrat. Gotovina/banka izvan Ginka = nepoznato.
 * total_price se ne prepisuje iz MyRent price_sum.
 */

import { createServerSupabaseClient } from '@/lib/supabase';
import {
  getBookingCaptureSettlement,
  type BookingCaptureSettlement,
} from './payment.repository';

export type BookingAdminFinancialSummary = {
  bookingId: string;
  /** Evidentirana Ginko cijena (bookings.total_price) — ne MyRent sync. */
  totalPriceEur: number | null;
  /** Ugovoreni depozit (bookings.deposit) — ne mijenja se sync-om. */
  depositEur: number | null;
  /** Stvarno uspješno kartično naplaćeno (centi). */
  cardCapturedCents: number;
  /** Uspješno vraćeni kartični iznos (succeeded only). */
  cardRefundedCents: number;
  /** Neto kartično uplaćeno = captured - refunded. */
  cardNetCents: number;
  /**
   * Informativni ostatak: Ginko total − kartični neto.
   * null ako totalPrice nije poznat. Ne uključuje gotovinu/banku.
   */
  remainingToPayCents: number | null;
  /** Informativna preplata kartičnog neta iznad Ginko cijene. */
  overpaymentCents: number | null;
  /**
   * Raspoloživo za kartični povrat: captured - reserved
   * (pending + uncertain + succeeded + legacy).
   */
  refundAvailableCents: number;
  /** true ako postoji CAPTURED Saferpay intent. */
  cardSettlementKnown: boolean;
  /** Observed MyRent price_sum iz zadnjeg stay audita (null = nema). */
  observedMyrentPriceSum: number | null;
  /** true ako observed price_sum ≠ Ginko total_price (centi). */
  priceMismatchPossible: boolean;
  /** Napomena: kartica vs gotovina/banka. */
  untrackedPaymentsNote: string;
  /** Napomena: MyRent cijena nije auto-syncana. */
  ginkoPriceSyncNote: string;
  /** Napomena: remaining/overpayment su informativni. */
  balanceInformationalNote: string;
  /** Upozorenje o mogućoj neusklađenosti (ili null). */
  priceMismatchWarning: string | null;
};

function eurToCents(eur: number): number {
  return Math.round(eur * 100);
}

/** Pure: usporedba Ginko total vs observed MyRent price_sum (bez semantike overwrite). */
export function detectPossiblePriceMismatch(params: {
  totalPriceEur: number | null;
  observedMyrentPriceSum: number | null;
}): boolean {
  if (params.totalPriceEur == null || params.observedMyrentPriceSum == null) {
    return false;
  }
  if (
    !Number.isFinite(params.totalPriceEur) ||
    !Number.isFinite(params.observedMyrentPriceSum)
  ) {
    return false;
  }
  return (
    eurToCents(params.totalPriceEur) !==
    eurToCents(params.observedMyrentPriceSum)
  );
}

export async function getSaferpayRefundReservedCents(
  paymentIntentId: string,
): Promise<number> {
  const supabase = createServerSupabaseClient();
  const { data, error } = await supabase.rpc('saferpay_refund_reserved_cents', {
    p_payment_intent_id: paymentIntentId,
  });
  if (error) throw error;
  const n = Number(data);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

/**
 * Pure izračun — pogodan za unit testove bez DB-a.
 */
export function buildBookingAdminFinancialSummary(params: {
  bookingId: string;
  totalPriceEur: number | null;
  depositEur: number | null;
  settlement: BookingCaptureSettlement;
  reservedCents: number;
  observedMyrentPriceSum?: number | null;
}): BookingAdminFinancialSummary {
  const { settlement } = params;
  const observedMyrentPriceSum = params.observedMyrentPriceSum ?? null;
  const totalCents =
    params.totalPriceEur != null && Number.isFinite(params.totalPriceEur)
      ? eurToCents(params.totalPriceEur)
      : null;

  const remainingToPayCents =
    totalCents == null
      ? null
      : Math.max(0, totalCents - settlement.netCents);

  const overpaymentCents =
    totalCents == null
      ? null
      : Math.max(0, settlement.netCents - totalCents);

  const refundAvailableCents = settlement.captured
    ? Math.max(0, settlement.capturedCents - Math.max(0, params.reservedCents))
    : 0;

  const priceMismatchPossible = detectPossiblePriceMismatch({
    totalPriceEur: params.totalPriceEur,
    observedMyrentPriceSum,
  });

  return {
    bookingId: params.bookingId,
    totalPriceEur: params.totalPriceEur,
    depositEur: params.depositEur,
    cardCapturedCents: settlement.capturedCents,
    cardRefundedCents: settlement.refundedCents,
    cardNetCents: settlement.netCents,
    remainingToPayCents,
    overpaymentCents,
    refundAvailableCents,
    cardSettlementKnown: settlement.captured,
    observedMyrentPriceSum,
    priceMismatchPossible,
    untrackedPaymentsNote:
      'Kartični iznosi dolaze iz Saferpay ledgera. Gotovinske, bankovne ili druge uplate Ginko ne evidentira.',
    ginkoPriceSyncNote:
      'Evidentirana cijena u Ginku. Naknadne promjene ukupne cijene u MyRentu nisu automatski sinkronizirane.',
    balanceInformationalNote:
      'Preostalo/preplata su informativni izračun (Ginko cijena − neto kartično). Konačni saldo provjerite u MyRentu.',
    priceMismatchWarning: priceMismatchPossible
      ? `Moguća neusklađenost: Ginko ${params.totalPriceEur} € vs MyRent observed price_sum ${observedMyrentPriceSum} € (price_sum nije potvrđen kao konačna ugovorena cijena).`
      : null,
  };
}

async function fetchLatestObservedPriceSum(
  bookingId: string,
): Promise<number | null> {
  const supabase = createServerSupabaseClient();
  try {
    const { data, error } = await supabase
      .from('myrent_inbound_stay_audit')
      .select('myrent_price_sum')
      .eq('booking_id', bookingId)
      .not('myrent_price_sum', 'is', null)
      .order('detected_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) {
      // 027 još nije primijenjena ili tablica nedostaje — fail soft.
      return null;
    }
    const n = Number(data?.myrent_price_sum);
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}

export async function getBookingAdminFinancialSummary(
  bookingId: string,
): Promise<BookingAdminFinancialSummary> {
  const supabase = createServerSupabaseClient();
  const { data: booking, error: bookingError } = await supabase
    .from('bookings')
    .select('id, total_price, deposit')
    .eq('id', bookingId)
    .maybeSingle();
  if (bookingError) throw bookingError;

  const totalPriceEur =
    booking && Number.isFinite(Number(booking.total_price))
      ? Number(booking.total_price)
      : null;
  const depositEur =
    booking && Number.isFinite(Number(booking.deposit))
      ? Number(booking.deposit)
      : null;

  const settlement = await getBookingCaptureSettlement(bookingId);

  let reservedCents = settlement.refundedCents;
  if (settlement.captured) {
    const { data: intents } = await supabase
      .from('payment_intents')
      .select('id, metadata, created_at')
      .eq('booking_id', bookingId)
      .order('created_at', { ascending: false });
    const capturedIntent = (intents ?? []).find((row) => {
      const meta = (row.metadata ?? {}) as Record<string, unknown>;
      return String(meta.saferpay_status ?? '').toUpperCase() === 'CAPTURED';
    });
    if (capturedIntent) {
      try {
        reservedCents = await getSaferpayRefundReservedCents(capturedIntent.id);
      } catch {
        // Fail-closed: ako RPC nije dostupan, tretiraj succeeded refunded kao donju granicu rezervacije.
        reservedCents = settlement.refundedCents;
      }
    }
  }

  const observedMyrentPriceSum = await fetchLatestObservedPriceSum(bookingId);

  return buildBookingAdminFinancialSummary({
    bookingId,
    totalPriceEur,
    depositEur,
    settlement,
    reservedCents,
    observedMyrentPriceSum,
  });
}
