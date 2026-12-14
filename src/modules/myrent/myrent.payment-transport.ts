/**
 * MyRent payment_add transport (live HTTP, hard-gated).
 * Docs: https://myrent.readme.io/reference/add-payment
 *
 * Depozit: direction=1. Refund: direction=-1 (pozitivan price).
 * `confirmedLiveSync` = API odgovor "ok" (prihvaćen zahtjev), ne neovisna
 * provjera pojedinačnog knjiženja (rent_get nema payment retke).
 */

import { isVercelPreviewEnv } from '@/lib/vercel-env';
import { getMyRentConfig } from './myrent.config';
import { MyRentApiError, myrentRequest } from './myrent.client';
import {
  getMyRentSaferpayPaymentMethodId,
  isMyRentPaymentRefundSyncLiveAllowedForBooking,
  isMyRentPaymentSyncLiveAllowedForBooking,
} from './myrent.payment-sync-config';
import {
  MYRENT_PAYMENT_AMOUNT_INVALID,
  MYRENT_PAYMENT_AMOUNT_TOO_MANY_DECIMALS,
  type MyRentPaymentAddPayload,
} from './myrent.payment-sync.types';

export type MyRentPaymentTransportResult = {
  ok: boolean;
  mode: 'mock' | 'live';
  error: string | null;
  /** true samo nakon eksplicitnog API "ok" (prihvaćanje zahtjeva, ne ledger audit) */
  confirmedLiveSync: boolean;
  uncertain: boolean;
  /** true ako HTTP request nije poslan (siguran retry) */
  requestNotSent?: boolean;
};

/** 1 = receive/depozit, -1 = payout/refund. 0 = legacy ledger (bez novog HTTP-a). */
export type MyRentPaymentDirection = -1 | 0 | 1;

function isLivePaymentAddAllowedForDirection(
  bookingId: string,
  direction: MyRentPaymentDirection | undefined,
): boolean {
  // direction=-1 = povrat; odvojeni gate (default OFF).
  if (direction === -1) {
    return isMyRentPaymentRefundSyncLiveAllowedForBooking(bookingId);
  }
  return isMyRentPaymentSyncLiveAllowedForBooking(bookingId);
}

/** numeric(10,2) gornja granica. */
const MYRENT_PAYMENT_AMOUNT_MAX = 99_999_999.99;

/**
 * Floating-point šum oko 2 decimalna mjesta (npr. 12.35 iz cents/100).
 * Veća odstupanja = stvarna prekomjerna preciznost → odbij, ne zaokruži.
 */
const DECIMAL_EPS = 1e-9;

function isTimeoutLikeError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return /timeout|etimedout|econnreset|abort|network/i.test(msg);
}

/**
 * Prihvaća pozitivne iznose s najviše 2 stvarne decimale.
 * Interno usklađuje preko centi; ne tiho zaokružuje nevaljane vrijednosti.
 */
export function normalizeMyRentPaymentAmount(depositAmount: number): {
  ok: true;
  amount: number;
  amountCents: number;
} | {
  ok: false;
  error: string;
} {
  const amount = Number(depositAmount);
  if (!Number.isFinite(amount) || amount <= 0) {
    return { ok: false, error: MYRENT_PAYMENT_AMOUNT_INVALID };
  }
  if (amount > MYRENT_PAYMENT_AMOUNT_MAX) {
    return { ok: false, error: MYRENT_PAYMENT_AMOUNT_INVALID };
  }

  const amountCents = Math.round(amount * 100);
  if (amountCents < 1) {
    return { ok: false, error: MYRENT_PAYMENT_AMOUNT_INVALID };
  }

  const normalized = amountCents / 100;
  if (Math.abs(amount - normalized) > DECIMAL_EPS) {
    return { ok: false, error: MYRENT_PAYMENT_AMOUNT_TOO_MANY_DECIMALS };
  }

  return { ok: true, amount: normalized, amountCents };
}

/** Preferirani ulaz kad je izvor već u centima (Saferpay). */
export function normalizeMyRentPaymentAmountFromCents(amountCents: number): {
  ok: true;
  amount: number;
  amountCents: number;
} | {
  ok: false;
  error: string;
} {
  if (!Number.isFinite(amountCents) || !Number.isInteger(amountCents)) {
    return { ok: false, error: MYRENT_PAYMENT_AMOUNT_INVALID };
  }
  if (amountCents < 1) {
    return { ok: false, error: MYRENT_PAYMENT_AMOUNT_INVALID };
  }
  const amount = amountCents / 100;
  if (amount > MYRENT_PAYMENT_AMOUNT_MAX) {
    return { ok: false, error: MYRENT_PAYMENT_AMOUNT_INVALID };
  }
  return { ok: true, amount, amountCents };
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
  if (direction !== -1 && direction !== 0 && direction !== 1) {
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

  if (
    !isLivePaymentAddAllowedForDirection(
      params.bookingId,
      params.direction,
    )
  ) {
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
  if (
    isLivePaymentAddAllowedForDirection(params.bookingId, params.direction)
  ) {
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
