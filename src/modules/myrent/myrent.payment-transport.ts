/**
 * MyRent payment_add transport (live HTTP, hard-gated).
 * Docs: https://myrent.readme.io/reference/add-payment
 * `price` je dokumentiran kao int32 — decimalni format nije nedvosmislen.
 */

import { isVercelPreviewEnv } from '@/lib/vercel-env';
import { getMyRentConfig } from './myrent.config';
import { MyRentApiError, myrentRequest } from './myrent.client';
import {
  getMyRentSaferpayPaymentMethodId,
  isMyRentPaymentSyncLiveAllowedForBooking,
} from './myrent.payment-sync-config';
import {
  MYRENT_PAYMENT_AMOUNT_DECIMAL_BLOCKER,
  type MyRentPaymentAddPayload,
} from './myrent.payment-sync.types';

export type MyRentPaymentTransportResult = {
  ok: boolean;
  mode: 'mock' | 'live';
  error: string | null;
  /** true samo nakon eksplicitnog "ok" odgovora */
  confirmedLiveSync: boolean;
  uncertain: boolean;
  /** true ako HTTP request nije poslan (siguran retry) */
  requestNotSent?: boolean;
};

export type MyRentPaymentDirection = 0 | 1;

function isTimeoutLikeError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return /timeout|etimedout|econnreset|abort|network/i.test(msg);
}

/**
 * Prihvaća samo cijeli euro iznos.
 * Ne zaokružuje i ne pretvara u cente — decimalni format nije dokumentiran.
 */
export function normalizeMyRentPaymentAmount(depositAmount: number): {
  ok: true;
  amount: number;
} | {
  ok: false;
  error: string;
} {
  const amount = Number(depositAmount);
  if (!Number.isFinite(amount) || amount <= 0) {
    return { ok: false, error: 'Nevažeći iznos depozita za payment_add.' };
  }
  if (!Number.isInteger(amount)) {
    return {
      ok: false,
      error: MYRENT_PAYMENT_AMOUNT_DECIMAL_BLOCKER,
    };
  }
  return { ok: true, amount };
}

export function buildMyRentPaymentAddRequestBody(input: {
  myrentRentId: string;
  depositAmount: number;
  paymentMethodId: number;
  direction?: MyRentPaymentDirection;
}): MyRentPaymentAddPayload {
  const rentId = Number(input.myrentRentId);
  if (!Number.isFinite(rentId) || rentId <= 0) {
    throw new Error('Nevažeći MyRent rent_id za payment_add.');
  }
  const normalized = normalizeMyRentPaymentAmount(input.depositAmount);
  if (!normalized.ok) {
    throw new Error(normalized.error);
  }
  const direction = input.direction ?? 1;
  if (direction !== 0 && direction !== 1) {
    throw new Error('Nevažeći MyRent payment direction.');
  }
  return {
    rent_id: rentId,
    price: normalized.amount,
    payment_method_id: input.paymentMethodId,
    currency_id: 2,
    exchange: 1,
    direction,
    paid: 'Y',
    price_with_tax: 'Y',
  };
}

export function parseMyRentPaymentAddResponse(raw: unknown): {
  ok: boolean;
  unambiguous: boolean;
} {
  if (raw === 'ok' || raw === 'OK') {
    return { ok: true, unambiguous: true };
  }
  if (typeof raw === 'string' && raw.trim().toLowerCase() === 'ok') {
    return { ok: true, unambiguous: true };
  }
  if (typeof raw === 'object' && raw !== null) {
    const o = raw as Record<string, unknown>;
    const status = o.status ?? o.Status;
    if (status === 'ok' || status === 'OK') {
      return { ok: true, unambiguous: true };
    }
    if (Object.keys(o).length === 0) {
      return { ok: false, unambiguous: false };
    }
  }
  return { ok: false, unambiguous: false };
}

export async function executeLiveMyRentPaymentAdd(params: {
  bookingId: string;
  myrentRentId: string;
  depositAmount: number;
  direction?: MyRentPaymentDirection;
}): Promise<MyRentPaymentTransportResult> {
  if (isVercelPreviewEnv()) {
    return {
      ok: false,
      mode: 'live',
      error: 'preview_blocked',
      confirmedLiveSync: false,
      uncertain: false,
      requestNotSent: true,
    };
  }

  if (!isMyRentPaymentSyncLiveAllowedForBooking(params.bookingId)) {
    return {
      ok: false,
      mode: 'live',
      error: 'MyRent payment_add nije dozvoljen (gate).',
      confirmedLiveSync: false,
      uncertain: false,
      requestNotSent: true,
    };
  }

  const paymentMethodId = getMyRentSaferpayPaymentMethodId();
  if (paymentMethodId == null) {
    return {
      ok: false,
      mode: 'live',
      error: 'MYRENT_PAYMENT_METHOD_SAFERPAY_ID nije postavljen.',
      confirmedLiveSync: false,
      uncertain: false,
      requestNotSent: true,
    };
  }

  const cfg = getMyRentConfig();
  const userId = Number(cfg.userId);
  if (!Number.isFinite(userId)) {
    return {
      ok: false,
      mode: 'live',
      error: 'MYRENT_USER_ID nije valjan broj.',
      confirmedLiveSync: false,
      uncertain: false,
      requestNotSent: true,
    };
  }

  let body: MyRentPaymentAddPayload;
  try {
    body = buildMyRentPaymentAddRequestBody({
      myrentRentId: params.myrentRentId,
      depositAmount: params.depositAmount,
      paymentMethodId,
      direction: params.direction,
    });
  } catch (err) {
    return {
      ok: false,
      mode: 'live',
      error: err instanceof Error ? err.message : 'payment_add payload greška',
      confirmedLiveSync: false,
      uncertain: false,
      requestNotSent: true,
    };
  }

  try {
    const raw = await myrentRequest<unknown>({
      method: 'POST',
      path: `/rents/payment_add/${userId}`,
      body: body as unknown as Record<string, unknown>,
      allowAuthRetry: false,
    });
    const parsed = parseMyRentPaymentAddResponse(raw);
    if (parsed.ok && parsed.unambiguous) {
      return {
        ok: true,
        mode: 'live',
        error: null,
        confirmedLiveSync: true,
        uncertain: false,
      };
    }
    return {
      ok: false,
      mode: 'live',
      error: 'MyRent payment_add odgovor nije nedvosmislen ok.',
      confirmedLiveSync: false,
      uncertain: true,
    };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'MyRent payment_add greška';
    // Nakon što je HTTP krenuo, ishod nije pouzdano "nije knjiženo".
    if (isTimeoutLikeError(err) || (err instanceof MyRentApiError && err.status === 0)) {
      return {
        ok: false,
        mode: 'live',
        error: `MyRent payment timeout/network — moguće da je uplata knjižena: ${message}`,
        confirmedLiveSync: false,
        uncertain: true,
      };
    }
    if (err instanceof MyRentApiError) {
      return {
        ok: false,
        mode: 'live',
        error: `MyRent payment HTTP ${err.status} — ishod nepoznat: ${message}`,
        confirmedLiveSync: false,
        uncertain: true,
      };
    }
    return {
      ok: false,
      mode: 'live',
      error: message,
      confirmedLiveSync: false,
      uncertain: true,
    };
  }
}

/** Mock — bez HTTP-a (testovi / gate zatvoren). */
export async function transportMyRentPaymentAdd(params: {
  bookingId: string;
  myrentRentId: string;
  depositAmount: number;
  direction?: MyRentPaymentDirection;
}): Promise<MyRentPaymentTransportResult> {
  if (isVercelPreviewEnv()) {
    return {
      ok: false,
      mode: 'mock',
      error: 'preview_blocked',
      confirmedLiveSync: false,
      uncertain: false,
      requestNotSent: true,
    };
  }
  if (isMyRentPaymentSyncLiveAllowedForBooking(params.bookingId)) {
    return executeLiveMyRentPaymentAdd(params);
  }
  return {
    ok: false,
    mode: 'mock',
    error: 'MyRent payment_add mock/disabled — nema HTTP poziva.',
    confirmedLiveSync: false,
    uncertain: false,
    requestNotSent: true,
  };
}
