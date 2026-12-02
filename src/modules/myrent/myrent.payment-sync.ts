/**
 * Orkestracija MyRent payment_add nakon uspješnog rent_add (live_ok).
 * One-shot claim PRIJE HTTP-a. in_advance_paid nije razlog za skip.
 */

import type { BookingForMyRentSync } from './myrent.booking-payload';
import {
  explainMyRentPaymentSyncBlocked,
  getMyRentSaferpayPaymentMethodId,
  isMyRentPaymentSyncFeatureEnabled,
  isMyRentPaymentSyncLiveAllowedForBooking,
} from './myrent.payment-sync-config';
import type {
  MyRentPaymentSyncRecord,
  MyRentPaymentSyncResult,
} from './myrent.payment-sync.types';
import { getMyRentPaymentSyncStore } from './myrent.payment-sync-store';
import {
  normalizeMyRentPaymentAmount,
  transportMyRentPaymentAdd,
} from './myrent.payment-transport';
import { fetchMyRentRentPaymentEvidence } from './myrent.rent-deposit-read';

export type EnsureMyRentPaymentSyncInput = {
  booking: BookingForMyRentSync;
  myrentRentId: string;
  myrentRentGuid?: string | null;
};

function isRentSyncReady(
  myrentRentId: string | null | undefined,
): myrentRentId is string {
  return typeof myrentRentId === 'string' && myrentRentId.trim().length > 0;
}

function toResult(
  record: MyRentPaymentSyncRecord,
  adminAlert: MyRentPaymentSyncResult['adminAlert'],
): MyRentPaymentSyncResult {
  return { record, adminAlert };
}

export function isMyRentPaymentSyncBlocked(
  existing: Pick<MyRentPaymentSyncRecord, 'status'> | null,
): { blocked: boolean; reason: string | null } {
  if (!existing) return { blocked: false, reason: null };
  if (
    existing.status === 'live_ok' ||
    existing.status === 'skipped_already_paid'
  ) {
    return { blocked: true, reason: 'already_synced' };
  }
  if (existing.status === 'uncertain') {
    return {
      blocked: true,
      reason: 'uncertain — bez automatskog ponovnog payment_add.',
    };
  }
  return { blocked: false, reason: null };
}

async function saveLiveOkOrUncertain(params: {
  bookingId: string;
  myrentRentId: string;
  paymentMethodId: number;
  amount: number;
  attemptCount: number;
  now: string;
}): Promise<MyRentPaymentSyncResult> {
  const store = getMyRentPaymentSyncStore();
  const liveOk: MyRentPaymentSyncRecord = {
    bookingId: params.bookingId,
    status: 'live_ok',
    myrentRentId: params.myrentRentId,
    paymentMethodId: params.paymentMethodId,
    amount: params.amount,
    error: null,
    attemptedAt: params.now,
    attemptCount: params.attemptCount,
  };
  try {
    await store.save(liveOk);
    return toResult(liveOk, null);
  } catch (err) {
    const message =
      err instanceof Error
        ? err.message
        : 'save_failed_after_confirmed_payment_add';
    const uncertain: MyRentPaymentSyncRecord = {
      bookingId: params.bookingId,
      status: 'uncertain',
      myrentRentId: params.myrentRentId,
      paymentMethodId: params.paymentMethodId,
      amount: params.amount,
      error: `save_failed_after_live_ok: ${message}`.slice(0, 500),
      attemptedAt: params.now,
      attemptCount: params.attemptCount,
    };
    await store.save(uncertain).catch(() => undefined);
    return toResult(uncertain, {
      type: 'myrent_payment_sync_uncertain',
      bookingId: params.bookingId,
      message: uncertain.error!,
    });
  }
}

/**
 * Nakon confirmed depozita + live MyRent rent id.
 * Nikad ne baca — poziva se iz Saferpay hooka.
 */
export async function ensureMyRentDepositPaymentSync(
  input: EnsureMyRentPaymentSyncInput,
): Promise<MyRentPaymentSyncResult | null> {
  const { booking, myrentRentId, myrentRentGuid } = input;
  const now = new Date().toISOString();

  if (booking.deposit_paid !== true || booking.status !== 'confirmed') {
    return null;
  }
  if (!isRentSyncReady(myrentRentId)) {
    return null;
  }

  const methodId = getMyRentSaferpayPaymentMethodId();
  const store = getMyRentPaymentSyncStore();

  const existing = await store.get(booking.id);
  const block = isMyRentPaymentSyncBlocked(existing);
  if (block.blocked && existing) {
    return toResult(
      {
        ...existing,
        status:
          existing.status === 'live_ok' ||
          existing.status === 'skipped_already_paid'
            ? 'skipped_duplicate'
            : existing.status,
        error: null,
        attemptedAt: now,
      },
      null,
    );
  }

  if (!isMyRentPaymentSyncFeatureEnabled()) {
    const record: MyRentPaymentSyncRecord = {
      bookingId: booking.id,
      status: 'skipped_disabled',
      myrentRentId,
      paymentMethodId: methodId ?? 0,
      amount: Number(booking.deposit),
      error: explainMyRentPaymentSyncBlocked(booking.id),
      attemptedAt: now,
      attemptCount: existing?.attemptCount ?? 0,
    };
    await store.save(record).catch(() => undefined);
    return toResult(record, null);
  }

  if (methodId == null) {
    const record: MyRentPaymentSyncRecord = {
      bookingId: booking.id,
      status: 'skipped_disabled',
      myrentRentId,
      paymentMethodId: 0,
      amount: Number(booking.deposit),
      error: 'missing_method_id',
      attemptedAt: now,
      attemptCount: existing?.attemptCount ?? 0,
    };
    await store.save(record).catch(() => undefined);
    return toResult(record, null);
  }

  if (!isMyRentPaymentSyncLiveAllowedForBooking(booking.id)) {
    const record: MyRentPaymentSyncRecord = {
      bookingId: booking.id,
      status: 'skipped_disabled',
      myrentRentId,
      paymentMethodId: methodId,
      amount: Number(booking.deposit),
      error: explainMyRentPaymentSyncBlocked(booking.id),
      attemptedAt: now,
      attemptCount: existing?.attemptCount ?? 0,
    };
    await store.save(record).catch(() => undefined);
    return toResult(record, null);
  }

  const amountCheck = normalizeMyRentPaymentAmount(Number(booking.deposit));
  if (!amountCheck.ok) {
    const record: MyRentPaymentSyncRecord = {
      bookingId: booking.id,
      status: 'failed',
      myrentRentId,
      paymentMethodId: methodId,
      amount: Number(booking.deposit),
      error: amountCheck.error,
      attemptedAt: now,
      attemptCount: existing?.attemptCount ?? 0,
    };
    await store.save(record).catch(() => undefined);
    return toResult(record, null);
  }

  // Read-only signal — nikad samostalan razlog za skip.
  // Ako kasnije rent_get dobije payments[], hasConfirmedRecordedPayment će biti true.
  const evidence = await fetchMyRentRentPaymentEvidence({
    rentGuid: myrentRentGuid,
  });
  if (evidence?.hasConfirmedRecordedPayment === true) {
    const record = await store.markAlreadyPaidManual({
      bookingId: booking.id,
      myrentRentId,
      paymentMethodId: methodId,
      amount: amountCheck.amount,
      note: 'confirmed_recorded_payment_from_rent_get',
    });
    return toResult(record, null);
  }

  const claim = await store.claimOneShotAttempt({
    bookingId: booking.id,
    myrentRentId,
    paymentMethodId: methodId,
    amount: amountCheck.amount,
    claimError: `MYRENT_PAYMENT_ONE_SHOT_CLAIM|${now}|${booking.id}`,
  });

  if (!claim.claimed) {
    if (claim.reason === 'already_synced' && claim.existing) {
      return toResult(
        {
          ...claim.existing,
          status: 'skipped_duplicate',
          error: null,
          attemptedAt: now,
        },
        null,
      );
    }
    if (claim.reason === 'already_claimed' && claim.existing) {
      return toResult(claim.existing, null);
    }
    return null;
  }

  const attemptCount = claim.existing?.attemptCount ?? 1;

  const transport = await transportMyRentPaymentAdd({
    bookingId: booking.id,
    myrentRentId,
    depositAmount: amountCheck.amount,
    direction: 1,
  });

  if (transport.ok && transport.confirmedLiveSync) {
    return saveLiveOkOrUncertain({
      bookingId: booking.id,
      myrentRentId,
      paymentMethodId: methodId,
      amount: amountCheck.amount,
      attemptCount,
      now,
    });
  }

  // Nakon claima: ostani uncertain osim ako request nije poslan (tada failed).
  if (transport.requestNotSent) {
    const record: MyRentPaymentSyncRecord = {
      bookingId: booking.id,
      status: 'failed',
      myrentRentId,
      paymentMethodId: methodId,
      amount: amountCheck.amount,
      error: transport.error ?? 'payment_add nije poslan',
      attemptedAt: now,
      attemptCount,
    };
    // Claim je već uncertain — ostavi uncertain da spriječi auto-resend nakon claima.
    // Izuzetak: requestNotSent prije HTTP-a, ali claim je potrošen → uncertain (kao rent sync).
    const uncertain: MyRentPaymentSyncRecord = {
      ...record,
      status: 'uncertain',
      error: `claimed_but_request_not_sent: ${record.error}`.slice(0, 500),
    };
    await store.save(uncertain);
    return toResult(uncertain, {
      type: 'myrent_payment_sync_uncertain',
      bookingId: booking.id,
      message: uncertain.error!,
    });
  }

  const record: MyRentPaymentSyncRecord = {
    bookingId: booking.id,
    status: 'uncertain',
    myrentRentId,
    paymentMethodId: methodId,
    amount: amountCheck.amount,
    error: transport.error ?? 'payment_add nejasan / nepoznat ishod',
    attemptedAt: now,
    attemptCount,
  };
  await store.save(record);
  return toResult(record, {
    type: 'myrent_payment_sync_uncertain',
    bookingId: booking.id,
    message: record.error!,
  });
}
