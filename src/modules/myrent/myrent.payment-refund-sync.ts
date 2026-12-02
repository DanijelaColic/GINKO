/**
 * MyRent payment_add direction=0 nakon potvrđenog Saferpay refunda.
 * Idempotency: provider_refund_id. Ne veže se na običan otkaz rezervacije.
 */

import {
  explainMyRentPaymentSyncBlocked,
  getMyRentSaferpayPaymentMethodId,
  isMyRentPaymentSyncFeatureEnabled,
  isMyRentPaymentSyncLiveAllowedForBooking,
} from './myrent.payment-sync-config';
import type {
  MyRentPaymentRefundSyncRecord,
  MyRentPaymentRefundSyncResult,
} from './myrent.payment-sync.types';
import { getMyRentPaymentSyncStore } from './myrent.payment-sync-store';
import {
  normalizeMyRentPaymentAmount,
  transportMyRentPaymentAdd,
} from './myrent.payment-transport';
import { getMyRentSyncStore } from './myrent.sync-store';

export type EnsureMyRentPaymentRefundSyncInput = {
  bookingId: string;
  providerRefundId: string;
  /** EUR amount already confirmed by Saferpay refund */
  amountEur: number;
  myrentRentId?: string | null;
};

function toResult(
  record: MyRentPaymentRefundSyncRecord,
  adminAlert: MyRentPaymentRefundSyncResult['adminAlert'],
): MyRentPaymentRefundSyncResult {
  return { record, adminAlert };
}

export function isMyRentPaymentRefundSyncBlocked(
  existing: Pick<MyRentPaymentRefundSyncRecord, 'status'> | null,
): { blocked: boolean; reason: string | null } {
  if (!existing) return { blocked: false, reason: null };
  if (existing.status === 'live_ok') {
    return { blocked: true, reason: 'already_synced' };
  }
  if (existing.status === 'uncertain') {
    return {
      blocked: true,
      reason: 'uncertain — bez automatskog ponovnog refund payment_add.',
    };
  }
  return { blocked: false, reason: null };
}

async function saveRefundLiveOkOrUncertain(params: {
  bookingId: string;
  providerRefundId: string;
  myrentRentId: string;
  paymentMethodId: number;
  amount: number;
  attemptCount: number;
  now: string;
}): Promise<MyRentPaymentRefundSyncResult> {
  const store = getMyRentPaymentSyncStore();
  const liveOk: MyRentPaymentRefundSyncRecord = {
    bookingId: params.bookingId,
    providerRefundId: params.providerRefundId,
    status: 'live_ok',
    myrentRentId: params.myrentRentId,
    paymentMethodId: params.paymentMethodId,
    amount: params.amount,
    error: null,
    attemptedAt: params.now,
    attemptCount: params.attemptCount,
  };
  try {
    await store.saveRefund(liveOk);
    return toResult(liveOk, null);
  } catch (err) {
    const message =
      err instanceof Error
        ? err.message
        : 'save_failed_after_confirmed_refund_payment_add';
    const uncertain: MyRentPaymentRefundSyncRecord = {
      ...liveOk,
      status: 'uncertain',
      error: `save_failed_after_live_ok: ${message}`.slice(0, 500),
    };
    await store.saveRefund(uncertain).catch(() => undefined);
    return toResult(uncertain, {
      type: 'myrent_payment_refund_sync_uncertain',
      bookingId: params.bookingId,
      providerRefundId: params.providerRefundId,
      message: uncertain.error!,
    });
  }
}

/**
 * Pozivati SAMO nakon što je Saferpay refund potvrđen i lokalno zabilježen.
 * Nikad ne baca.
 */
export async function ensureMyRentDepositRefundSync(
  input: EnsureMyRentPaymentRefundSyncInput,
): Promise<MyRentPaymentRefundSyncResult | null> {
  const now = new Date().toISOString();
  const providerRefundId = input.providerRefundId?.trim();
  if (!providerRefundId || providerRefundId === 'already_fully_refunded') {
    return null;
  }

  const store = getMyRentPaymentSyncStore();
  const existing = await store.getRefund(providerRefundId);
  const block = isMyRentPaymentRefundSyncBlocked(existing);
  if (block.blocked && existing) {
    return toResult(
      {
        ...existing,
        status:
          existing.status === 'live_ok' ? 'skipped_duplicate' : existing.status,
        attemptedAt: now,
      },
      null,
    );
  }

  const methodId = getMyRentSaferpayPaymentMethodId();
  let myrentRentId = input.myrentRentId?.trim() || null;
  if (!myrentRentId) {
    myrentRentId =
      (await getMyRentSyncStore().get(input.bookingId))?.myrentRentId ?? null;
  }
  if (!myrentRentId) {
    return null;
  }

  if (!isMyRentPaymentSyncFeatureEnabled() || methodId == null) {
    const record: MyRentPaymentRefundSyncRecord = {
      bookingId: input.bookingId,
      providerRefundId,
      status: 'skipped_disabled',
      myrentRentId,
      paymentMethodId: methodId ?? 0,
      amount: Number(input.amountEur),
      error: explainMyRentPaymentSyncBlocked(input.bookingId),
      attemptedAt: now,
      attemptCount: existing?.attemptCount ?? 0,
    };
    await store.saveRefund(record).catch(() => undefined);
    return toResult(record, null);
  }

  if (!isMyRentPaymentSyncLiveAllowedForBooking(input.bookingId)) {
    const record: MyRentPaymentRefundSyncRecord = {
      bookingId: input.bookingId,
      providerRefundId,
      status: 'skipped_disabled',
      myrentRentId,
      paymentMethodId: methodId,
      amount: Number(input.amountEur),
      error: explainMyRentPaymentSyncBlocked(input.bookingId),
      attemptedAt: now,
      attemptCount: existing?.attemptCount ?? 0,
    };
    await store.saveRefund(record).catch(() => undefined);
    return toResult(record, null);
  }

  const amountCheck = normalizeMyRentPaymentAmount(Number(input.amountEur));
  if (!amountCheck.ok) {
    const record: MyRentPaymentRefundSyncRecord = {
      bookingId: input.bookingId,
      providerRefundId,
      status: 'failed',
      myrentRentId,
      paymentMethodId: methodId,
      amount: Number(input.amountEur),
      error: amountCheck.error,
      attemptedAt: now,
      attemptCount: existing?.attemptCount ?? 0,
    };
    await store.saveRefund(record).catch(() => undefined);
    return toResult(record, null);
  }

  const claim = await store.claimRefundOneShotAttempt({
    bookingId: input.bookingId,
    providerRefundId,
    myrentRentId,
    paymentMethodId: methodId,
    amount: amountCheck.amount,
    claimError: `MYRENT_PAYMENT_REFUND_ONE_SHOT_CLAIM|${now}|${providerRefundId}`,
  });

  if (!claim.claimed) {
    if (claim.reason === 'already_synced' && claim.existing) {
      return toResult(
        {
          ...claim.existing,
          status: 'skipped_duplicate',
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
    bookingId: input.bookingId,
    myrentRentId,
    depositAmount: amountCheck.amount,
    direction: 0,
  });

  if (transport.ok && transport.confirmedLiveSync) {
    return saveRefundLiveOkOrUncertain({
      bookingId: input.bookingId,
      providerRefundId,
      myrentRentId,
      paymentMethodId: methodId,
      amount: amountCheck.amount,
      attemptCount,
      now,
    });
  }

  const record: MyRentPaymentRefundSyncRecord = {
    bookingId: input.bookingId,
    providerRefundId,
    status: 'uncertain',
    myrentRentId,
    paymentMethodId: methodId,
    amount: amountCheck.amount,
    error: transport.error ?? 'refund payment_add nejasan / nepoznat ishod',
    attemptedAt: now,
    attemptCount,
  };
  await store.saveRefund(record);
  return toResult(record, {
    type: 'myrent_payment_refund_sync_uncertain',
    bookingId: input.bookingId,
    providerRefundId,
    message: record.error!,
  });
}

/** Fire-and-forget nakon Saferpay refund success. */
export async function queueMyRentRefundSyncAfterSaferpay(input: {
  bookingId: string | null | undefined;
  providerRefundId: string;
  amountCents: number;
}): Promise<void> {
  try {
    if (!input.bookingId) return;
    if (!input.providerRefundId || input.amountCents <= 0) return;
    // Samo cijeli euro — inače blocker u ensure (bez izmišljene konverzije).
    const amountEur = input.amountCents / 100;
    const result = await ensureMyRentDepositRefundSync({
      bookingId: input.bookingId,
      providerRefundId: input.providerRefundId,
      amountEur,
    });
    if (result?.adminAlert) {
      console.error(
        '[myrent-payment-refund-sync] UNCERTAIN — bez auto-resenda:',
        input.bookingId,
        input.providerRefundId,
        result.adminAlert.message,
      );
    } else if (result?.record.status === 'live_ok') {
      console.info(
        '[myrent-payment-refund-sync] live_ok:',
        input.bookingId,
        input.providerRefundId,
        result.record.amount,
      );
    }
  } catch (err) {
    console.error(
      '[myrent-payment-refund-sync] queue error:',
      input.bookingId,
      input.providerRefundId,
      err instanceof Error ? err.message : err,
    );
  }
}
