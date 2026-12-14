/**
 * MyRent payment_add direction=-1 nakon potvrđenog Saferpay refunda.
 * Idempotency: provider_refund_id. Ne veže se na običan otkaz rezervacije.
 * Refund dopušten samo uz potvrđenu originalnu uplatu u MyRentu + atomic cap.
 * Ne pokreće Saferpay refund. live_ok = API "ok" (prihvaćen zahtjev), ne
 * neovisna provjera pojedinačnog knjiženja u MyRent UI/ledgeru.
 * Legacy ledger redovi mogu imati direction=0; novi HTTP koristi samo -1.
 */

import {
  explainMyRentPaymentRefundSyncBlocked,
  getMyRentSaferpayPaymentMethodId,
  isMyRentPaymentRefundSyncFeatureEnabled,
  isMyRentPaymentRefundSyncLiveAllowedForBooking,
} from './myrent.payment-sync-config';
import type {
  MyRentPaymentRefundSyncRecord,
  MyRentPaymentRefundSyncResult,
} from './myrent.payment-sync.types';
import { getMyRentPaymentSyncStore } from './myrent.payment-sync-store';
import {
  normalizeMyRentPaymentAmount,
  normalizeMyRentPaymentAmountFromCents,
  transportMyRentPaymentAdd,
} from './myrent.payment-transport';
import { getMyRentSyncStore } from './myrent.sync-store';

export type EnsureMyRentPaymentRefundSyncInput = {
  bookingId: string;
  providerRefundId: string;
  /** EUR amount already confirmed by Saferpay refund */
  amountEur: number;
  myrentRentId?: string | null;
  currencyId?: number;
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

async function persistNeedsManual(params: {
  bookingId: string;
  providerRefundId: string;
  myrentRentId: string;
  paymentMethodId: number;
  amount: number;
  currencyId: number;
  attemptCount: number;
  now: string;
  error: string;
}): Promise<MyRentPaymentRefundSyncResult> {
  const store = getMyRentPaymentSyncStore();
  const audit = `SAFERPAY_OK_MYRENT_PENDING|${params.now}|${params.error}`;
  const row = await store
    .transitionRefund({
      bookingId: params.bookingId,
      providerRefundId: params.providerRefundId,
      status: 'failed',
      myrentRentId: params.myrentRentId,
      paymentMethodId: params.paymentMethodId,
      amount: params.amount,
      currencyId: params.currencyId,
      error: params.error.slice(0, 500),
      attemptedAt: params.now,
      attemptCount: params.attemptCount,
      saferpayOk: true,
      reconcileAudit: audit,
    })
    .catch(() => ({
      bookingId: params.bookingId,
      providerRefundId: params.providerRefundId,
      status: 'failed' as const,
      myrentRentId: params.myrentRentId,
      paymentMethodId: params.paymentMethodId,
      amount: params.amount,
      currencyId: params.currencyId,
      error: params.error.slice(0, 500),
      attemptedAt: params.now,
      attemptCount: params.attemptCount,
      saferpayOk: true,
      reconcileAudit: audit,
    }));
  return toResult(row, {
    type: 'myrent_payment_refund_needs_manual',
    bookingId: params.bookingId,
    providerRefundId: params.providerRefundId,
    message: row.error ?? params.error,
  });
}

async function saveRefundLiveOkOrUncertain(params: {
  bookingId: string;
  providerRefundId: string;
  myrentRentId: string;
  paymentMethodId: number;
  amount: number;
  currencyId: number;
  attemptCount: number;
  now: string;
}): Promise<MyRentPaymentRefundSyncResult> {
  const store = getMyRentPaymentSyncStore();
  try {
    const row = await store.transitionRefund({
      bookingId: params.bookingId,
      providerRefundId: params.providerRefundId,
      status: 'live_ok',
      myrentRentId: params.myrentRentId,
      paymentMethodId: params.paymentMethodId,
      amount: params.amount,
      currencyId: params.currencyId,
      error: null,
      attemptedAt: params.now,
      attemptCount: params.attemptCount,
      saferpayOk: true,
    });
    return toResult(row, null);
  } catch (err) {
    const message =
      err instanceof Error
        ? err.message
        : 'save_failed_after_confirmed_refund_payment_add';
    const uncertain = await store
      .transitionRefund({
        bookingId: params.bookingId,
        providerRefundId: params.providerRefundId,
        status: 'uncertain',
        myrentRentId: params.myrentRentId,
        paymentMethodId: params.paymentMethodId,
        amount: params.amount,
        currencyId: params.currencyId,
        error: `save_failed_after_live_ok: ${message}`.slice(0, 500),
        attemptedAt: params.now,
        attemptCount: params.attemptCount,
        saferpayOk: true,
        reconcileAudit: `SAFERPAY_OK_MYRENT_SAVE_FAILED|${params.now}`,
      })
      .catch(() => null);
    const record =
      uncertain ??
      ({
        bookingId: params.bookingId,
        providerRefundId: params.providerRefundId,
        status: 'uncertain' as const,
        myrentRentId: params.myrentRentId,
        paymentMethodId: params.paymentMethodId,
        amount: params.amount,
        currencyId: params.currencyId,
        error: `save_failed_after_live_ok: ${message}`.slice(0, 500),
        attemptedAt: params.now,
        attemptCount: params.attemptCount,
        saferpayOk: true,
      } satisfies MyRentPaymentRefundSyncRecord);
    return toResult(record, {
      type: 'myrent_payment_refund_needs_manual',
      bookingId: params.bookingId,
      providerRefundId: params.providerRefundId,
      message: record.error!,
    });
  }
}

/**
 * Pozivati SAMO nakon što je Saferpay refund potvrđen i lokalno zabilježen.
 * Nikad ne baca. Ne ponavlja Saferpay refund.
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
  const currencyId = input.currencyId ?? 2;
  let myrentRentId = input.myrentRentId?.trim() || null;
  if (!myrentRentId) {
    myrentRentId =
      (await getMyRentSyncStore().get(input.bookingId))?.myrentRentId ?? null;
  }
  if (!myrentRentId) {
    // Saferpay je uspio — trajni zapis za usklađivanje bez MyRent rent id-a nije moguć
    // bez validnog rent_id constraint-a; alert u queue handleru.
    return null;
  }

  const amountCheck = normalizeMyRentPaymentAmount(Number(input.amountEur));
  const amount = amountCheck.ok
    ? amountCheck.amount
    : Number(input.amountEur);
  const methodForPersist = methodId ?? 0;

  const softGateRecord = async (
    status: 'skipped_disabled' | 'failed',
    error: string,
    paymentMethodId: number,
    amt: number,
  ): Promise<MyRentPaymentRefundSyncResult> => {
    const row = await store
      .transitionRefund({
        bookingId: input.bookingId,
        providerRefundId,
        status,
        myrentRentId,
        paymentMethodId,
        amount: amt,
        currencyId,
        error,
        attemptedAt: now,
        attemptCount: existing?.attemptCount ?? 0,
        saferpayOk: true,
        reconcileAudit: `SAFERPAY_OK_GATE|${now}|${status}`,
      })
      .catch(() => ({
        bookingId: input.bookingId,
        providerRefundId,
        status,
        myrentRentId,
        paymentMethodId,
        amount: amt,
        currencyId,
        error,
        attemptedAt: now,
        attemptCount: existing?.attemptCount ?? 0,
        saferpayOk: true,
      }));
    return toResult(row, {
      type: 'myrent_payment_refund_needs_manual',
      bookingId: input.bookingId,
      providerRefundId,
      message: error,
    });
  };

  if (!isMyRentPaymentRefundSyncFeatureEnabled() || methodId == null) {
    return softGateRecord(
      'skipped_disabled',
      explainMyRentPaymentRefundSyncBlocked(input.bookingId),
      methodForPersist > 0 ? methodForPersist : 1,
      amount > 0 ? amount : 0.01,
    );
  }

  if (!isMyRentPaymentRefundSyncLiveAllowedForBooking(input.bookingId)) {
    return softGateRecord(
      'skipped_disabled',
      explainMyRentPaymentRefundSyncBlocked(input.bookingId),
      methodId,
      amount > 0 ? amount : 0.01,
    );
  }

  if (!amountCheck.ok) {
    return softGateRecord(
      'failed',
      amountCheck.error,
      methodId,
      Number(input.amountEur) > 0 ? Number(input.amountEur) : 0.01,
    );
  }

  const claim = await store.claimRefundOneShotAttempt({
    bookingId: input.bookingId,
    providerRefundId,
    myrentRentId,
    paymentMethodId: methodId,
    amount: amountCheck.amount,
    currencyId,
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
      return toResult(claim.existing, {
        type: 'myrent_payment_refund_sync_uncertain',
        bookingId: input.bookingId,
        providerRefundId,
        message: claim.existing.error ?? 'already_claimed',
      });
    }

    // Saferpay ok, MyRent claim odbijen — trajni zapis, bez Saferpay retryja.
    return persistNeedsManual({
      bookingId: input.bookingId,
      providerRefundId,
      myrentRentId,
      paymentMethodId: methodId,
      amount: amountCheck.amount,
      currencyId,
      attemptCount: existing?.attemptCount ?? 0,
      now,
      error: `refund_claim_blocked:${claim.reason ?? 'error'}`,
    });
  }

  const attemptCount = claim.existing?.attemptCount ?? 1;
  const transport = await transportMyRentPaymentAdd({
    bookingId: input.bookingId,
    myrentRentId,
    depositAmount: amountCheck.amount,
    direction: -1,
  });

  if (transport.ok && transport.confirmedLiveSync) {
    return saveRefundLiveOkOrUncertain({
      bookingId: input.bookingId,
      providerRefundId,
      myrentRentId,
      paymentMethodId: methodId,
      amount: amountCheck.amount,
      currencyId,
      attemptCount,
      now,
    });
  }

  // MyRent nije pouzdano knjižen — ostaje uncertain (ulazi u cap), Saferpay se ne ponavlja.
  const row = await store.transitionRefund({
    bookingId: input.bookingId,
    providerRefundId,
    status: 'uncertain',
    myrentRentId,
    paymentMethodId: methodId,
    amount: amountCheck.amount,
    currencyId,
    error: transport.error ?? 'refund payment_add nejasan / nepoznat ishod',
    attemptedAt: now,
    attemptCount,
    saferpayOk: true,
    reconcileAudit: `SAFERPAY_OK_MYRENT_UNCERTAIN|${now}`,
  });
  return toResult(row, {
    type: 'myrent_payment_refund_needs_manual',
    bookingId: input.bookingId,
    providerRefundId,
    message: row.error!,
  });
}

/** Fire-and-forget nakon Saferpay refund success. Ne ponavlja Saferpay. */
export async function queueMyRentRefundSyncAfterSaferpay(input: {
  bookingId: string | null | undefined;
  providerRefundId: string;
  amountCents: number;
}): Promise<void> {
  try {
    if (!input.bookingId) return;
    if (!input.providerRefundId || input.amountCents <= 0) return;
    const fromCents = normalizeMyRentPaymentAmountFromCents(input.amountCents);
    if (!fromCents.ok) return;
    const amountEur = fromCents.amount;
    const result = await ensureMyRentDepositRefundSync({
      bookingId: input.bookingId,
      providerRefundId: input.providerRefundId,
      amountEur,
    });
    if (result?.adminAlert) {
      console.error(
        '[myrent-payment-refund-sync] NEEDS_MANUAL / UNCERTAIN — bez Saferpay retryja:',
        input.bookingId,
        input.providerRefundId,
        result.adminAlert.type,
        result.adminAlert.message,
      );
    } else if (result?.record.status === 'live_ok') {
      console.info(
        '[myrent-payment-refund-sync] live_ok:',
        input.bookingId,
        input.providerRefundId,
        result.record.amount,
      );
    } else if (!result) {
      console.error(
        '[myrent-payment-refund-sync] NEEDS_MANUAL — missing rent id after Saferpay refund:',
        input.bookingId,
        input.providerRefundId,
        amountEur,
      );
    }
  } catch (err) {
    console.error(
      '[myrent-payment-refund-sync] queue error (Saferpay not retried):',
      input.bookingId,
      input.providerRefundId,
      err instanceof Error ? err.message : err,
    );
  }
}
