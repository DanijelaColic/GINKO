/**
 * Read-only: financijski signal s rent_get.
 * Discovery (rent 2525194): nema payments[] niza ni payment ID-eva.
 * in_advance_paid NIJE dokaz stvarne uplate u Payments listi.
 */

import { myrentRequest } from './myrent.client';

function unwrapRentRow(raw: unknown): Record<string, unknown> | null {
  if (Array.isArray(raw)) {
    const first = raw[0];
    return first && typeof first === 'object'
      ? (first as Record<string, unknown>)
      : null;
  }
  if (raw && typeof raw === 'object') {
    return raw as Record<string, unknown>;
  }
  return null;
}

export type MyRentRentPaymentEvidence = {
  /** rent_get nema dokumentiran/otkriven payments list endpoint payload */
  hasPaymentList: false;
  inAdvancePaid: 'Y' | 'N' | 'unknown';
  paid: 'Y' | 'N' | 'unknown';
  priceInAdvance: number | null;
  priceSum: number | null;
  priceLeftToPay: number | null;
  /**
   * true samo kad postoji strogi dokaz iz payment liste.
   * Discovery rent 2525194: rent_get ne vraća payments[] → uvijek false.
   */
  hasConfirmedRecordedPayment: boolean;
};

export async function fetchMyRentRentPaymentEvidence(params: {
  rentGuid: string | null | undefined;
}): Promise<MyRentRentPaymentEvidence | null> {
  const guid = params.rentGuid?.trim();
  if (!guid) return null;
  try {
    const raw = await myrentRequest<unknown>({
      method: 'GET',
      path: `/user/rent_get/${encodeURIComponent(guid)}`,
    });
    const row = unwrapRentRow(raw);
    if (!row) return null;

    const flag = row.in_advance_paid;
    const paid = row.paid;
    return {
      hasPaymentList: false,
      inAdvancePaid: flag === 'Y' || flag === 'N' ? flag : 'unknown',
      paid: paid === 'Y' || paid === 'N' ? paid : 'unknown',
      priceInAdvance:
        typeof row.price_in_advance === 'number' ? row.price_in_advance : null,
      priceSum: typeof row.price_sum === 'number' ? row.price_sum : null,
      priceLeftToPay:
        typeof row.price_left_to_pay === 'number' ? row.price_left_to_pay : null,
      hasConfirmedRecordedPayment: false,
    };
  } catch {
    return null;
  }
}

/** @deprecated Koristi fetchMyRentRentPaymentEvidence — flag nije dokaz Payments reda. */
export async function fetchMyRentAdvancePaidFlag(params: {
  rentGuid: string | null | undefined;
}): Promise<'Y' | 'N' | 'unknown'> {
  const evidence = await fetchMyRentRentPaymentEvidence(params);
  return evidence?.inAdvancePaid ?? 'unknown';
}
