/**
 * Orkestracija MyRent payment_add nakon uspješnog rent_add (live_ok).
 * One-shot claim PRIJE HTTP-a. Statusi samo preko kontroliranih tranzicija.
 */

import type { BookingForMyRentSync } from './myrent.booking-payload';
import { getBookingCaptureSettlement } from '@/modules/payments/payment.repository';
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
  normalizeMyRentPaymentAmountFromCents,
  transportMyRentPaymentAdd,
} from './myrent.payment-transport';
import { fetchMyRentRentPaymentEvidence } from './myrent.rent-deposit-read';

/**
 * Knjiži samo ako booking.deposit (centi) === stvarno CAPTURED Saferpay iznos.
 * Nepodudarnost / bez CAPTURED → ne šalji payment_add.
 */
export async function resolveMyRentDepositSyncAmount(booking: {
  id: string;
  deposit: number;
}): Promise<
  | { ok: true; amount: number; amountCents: number }
  | { ok: false; error: string }
> {
  const depositCheck = normalizeMyRentPaymentAmount(Number(booking.deposit));
  if (!depositCheck.ok) {
    return { ok: false, error: depositCheck.error };
  }

  let settlement;
  try {
    settlement = await getBookingCaptureSettlement(booking.id);
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'capture_settlement_read_failed';
    return {
      ok: false,
      error: `capture_settlement_unavailable: ${message}`.slice(0, 500),
    };
  }

  if (!settlement.captured || settlement.capturedCents < 1) {
    return { ok: false, error: 'missing_captured_saferpay_amount' };
  }

  const capturedCheck = normalizeMyRentPaymentAmountFromCents(
    settlement.capturedCents,
  );
  if (!capturedCheck.ok) {
    return { ok: false, error: capturedCheck.error };
  }

  if (capturedCheck.amountCents !== depositCheck.amountCents) {
    return {
      ok: false,
      error: `deposit_captured_mismatch:deposit_cents=${depositCheck.amountCents};captured_cents=${capturedCheck.amountCents}`,
    };
  }

  return {
    ok: true,
    amount: capturedCheck.amount,
    amountCents: capturedCheck.amountCents,
  };
}

export type EnsureMyRentPaymentSyncInput = {
  booking: BookingForMyRentSync;
  myrentRentId: string;
  myrentRentGuid?: string | null;
  /**
   * Ručni one-shot CLI: dopušta reclaim skipped_disabled.
   * Automatski Saferpay hook nikad ne smije reclaimati stare skipped_disabled
   * zapise kad se gate uključi.
   */
  allowReclaimSkippedDisabled?: boolean;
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
  opts?: { allowReclaimSkippedDisabled?: boolean },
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
  // skipped_disabled = gate je bio OFF / nije bilo livea. Uključivanje
  // MYRENT_PAYMENT_SYNC_ENABLED ne smije automatski knjižiti stare uplate.
  if (
    existing.status === 'skipped_disabled' &&
    !opts?.allowReclaimSkippedDisabled
  ) {
    return {
      blocked: true,
      reason: 'historical_skipped_disabled — bez auto reclaima.',
    };
  }
  return { blocked: false, reason: null };
}

async function saveLiveOkOrKeepUncertain(params: {
  bookingId: string;
  myrentRentId: string;
  paymentMethodId: number;
  amount: number;
  attemptCount: number;
  now: string;
}): Promise<MyRentPaymentSyncResult> {
  const store = getMyRentPaymentSyncStore();
  try {
    const row = await store.transitionDeposit({
      bookingId: params.bookingId,
      status: 'live_ok',
      myrentRentId: params.myrentRentId,
      paymentMethodId: params.paymentMethodId,
      amount: params.amount,
      error: null,
      attemptedAt: params.now,
      attemptCount: params.attemptCount,
      myrentPaymentConfirmed: true,
    });
    return toResult(row, null);
  } catch (err) {
    const message =
      err instanceof Error
        ? err.message
        : 'save_failed_after_confirmed_payment_add';
    const uncertain = await store
      .transitionDeposit({
        bookingId: params.bookingId,
        status: 'uncertain',
        myrentRentId: params.myrentRentId,
        paymentMethodId: params.paymentMethodId,
        amount: params.amount,
        error: `save_failed_after_live_ok: ${message}`.slice(0, 500),
        attemptedAt: params.now,
        attemptCount: params.attemptCount,
        myrentPaymentConfirmed: false,
      })
      .catch(() => null);
    const record =
      uncertain ??
      ({
        bookingId: params.bookingId,
        status: 'uncertain' as const,
        myrentRentId: params.myrentRentId,
        paymentMethodId: params.paymentMethodId,
        amount: params.amount,
        error: `save_failed_after_live_ok: ${message}`.slice(0, 500),
        attemptedAt: params.now,
        attemptCount: params.attemptCount,
      } satisfies MyRentPaymentSyncRecord);
    return toResult(record, {
      type: 'myrent_payment_sync_uncertain',
      bookingId: params.bookingId,
      message: record.error!,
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
  const block = isMyRentPaymentSyncBlocked(existing, {
    allowReclaimSkippedDisabled: input.allowReclaimSkippedDisabled === true,
  });
  if (block.blocked && existing) {
    return toResult(
      {
        ...existing,
        status:
          existing.status === 'live_ok' ||
          existing.status === 'skipped_already_paid'
            ? 'skipped_duplicate'
            : existing.status,
        error:
          existing.status === 'skipped_disabled'
            ? block.reason
            : null,
        attemptedAt: now,
      },
      null,
    );
  }

  const softSkip = async (
    status: 'skipped_disabled' | 'failed',
    error: string,
    paymentMethodId: number,
  ) => {
    const record = await store
      .transitionDeposit({
        bookingId: booking.id,
        status,
        myrentRentId,
        paymentMethodId,
        amount: Number(booking.deposit),
        error,
        attemptedAt: now,
        attemptCount: existing?.attemptCount ?? 0,
        myrentPaymentConfirmed: false,
      })
      .catch(() => ({
        bookingId: booking.id,
        status,
        myrentRentId,
        paymentMethodId,
        amount: Number(booking.deposit),
        error,
        attemptedAt: now,
        attemptCount: existing?.attemptCount ?? 0,
      }));
    return toResult(record, null);
  };

  if (!isMyRentPaymentSyncFeatureEnabled()) {
    return softSkip(
      'skipped_disabled',
      explainMyRentPaymentSyncBlocked(booking.id),
      methodId ?? 0,
    );
  }

  if (methodId == null) {
    return softSkip('skipped_disabled', 'missing_method_id', 0);
  }

  if (!isMyRentPaymentSyncLiveAllowedForBooking(booking.id)) {
    return softSkip(
      'skipped_disabled',
      explainMyRentPaymentSyncBlocked(booking.id),
      methodId,
    );
  }

  // Samo CAPTURED Saferpay iznos koji se podudara s booking.deposit.
  const amountCheck = await resolveMyRentDepositSyncAmount(booking);
  if (!amountCheck.ok) {
    return softSkip('failed', amountCheck.error, methodId);
  }

  const evidence = await fetchMyRentRentPaymentEvidence({
    rentGuid: myrentRentGuid,
  });
  if (evidence?.hasConfirmedRecordedPayment === true) {
    if (existing?.status === 'uncertain') {
      const row = await store.reconcileDepositManual({
        bookingId: booking.id,
        toStatus: 'skipped_already_paid',
        confirmToken: 'I_CONFIRM_MYRENT_PAYMENT_STATE',
        auditNote: 'confirmed_recorded_payment_from_rent_get',
        myrentPaymentConfirmed: true,
      });
      return toResult(row, null);
    }
    const row = await store.transitionDeposit({
      bookingId: booking.id,
      status: 'skipped_already_paid',
      myrentRentId,
      paymentMethodId: methodId,
      amount: amountCheck.amount,
      error: null,
      attemptedAt: now,
      attemptCount: existing?.attemptCount ?? 0,
      myrentPaymentConfirmed: true,
      reconcileAudit: `AUTO_EVIDENCE|${now}|confirmed_recorded_payment_from_rent_get`,
    });
    return toResult(row, null);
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
    return saveLiveOkOrKeepUncertain({
      bookingId: booking.id,
      myrentRentId,
      paymentMethodId: methodId,
      amount: amountCheck.amount,
      attemptCount,
      now,
    });
  }

  // Nakon claima ostaje uncertain (uključujući requestNotSent) — bez auto-resenda.
  const uncertain = await store.transitionDeposit({
    bookingId: booking.id,
    status: 'uncertain',
    myrentRentId,
    paymentMethodId: methodId,
    amount: amountCheck.amount,
    error: transport.requestNotSent
      ? `claimed_but_request_not_sent: ${transport.error ?? 'nije poslan'}`.slice(
          0,
          500,
        )
      : (transport.error ?? 'payment_add nejasan / nepoznat ishod'),
    attemptedAt: now,
    attemptCount,
    myrentPaymentConfirmed: false,
  });

  return toResult(uncertain, {
    type: 'myrent_payment_sync_uncertain',
    bookingId: booking.id,
    message: uncertain.error!,
  });
}
