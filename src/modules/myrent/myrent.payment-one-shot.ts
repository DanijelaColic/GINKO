/**
 * Jednokratni CLI za MyRent payment_add (depozit) — default DRY-RUN.
 * Ne izvršava live POST bez eksplicitnog confirm tokena.
 */

import { createServerSupabaseClient } from '@/lib/supabase';
import type { BookingForMyRentSync } from './myrent.booking-payload';
import {
  getMyRentSaferpayPaymentMethodId,
  isMyRentPaymentSyncFeatureEnabled,
  isMyRentPaymentSyncLiveAllowedForBooking,
  MYRENT_PRODUCTION_PAYMENT_SYNC_CONFIRM_TOKEN,
} from './myrent.payment-sync-config';
import { ensureMyRentDepositPaymentSync } from './myrent.payment-sync';
import { getMyRentPaymentSyncStore } from './myrent.payment-sync-store';
import { normalizeMyRentPaymentAmount } from './myrent.payment-transport';
import { fetchMyRentRentPaymentEvidence } from './myrent.rent-deposit-read';
import { getMyRentSyncStore } from './myrent.sync-store';
import { isVercelPreviewEnv } from '@/lib/vercel-env';

export const MYRENT_PAYMENT_ONE_SHOT_CONFIRM =
  'I_UNDERSTAND_LIVE_MYRENT_PAYMENT_ADD';

export type PaymentOneShotResult = {
  ok: boolean;
  dryRun: boolean;
  status: string;
  message: string;
  bookingId: string | null;
  myrentRentId: string | null;
  amount: number | null;
};

function parseArgs(argv: string[]): {
  bookingId: string | null;
  confirm: string | null;
  markAlreadyPaid: boolean;
} {
  let bookingId: string | null = null;
  let confirm: string | null = null;
  let markAlreadyPaid = false;
  for (const arg of argv) {
    if (arg.startsWith('--booking-id=')) {
      bookingId = arg.slice('--booking-id='.length).trim();
    } else if (arg.startsWith('--confirm-live-payment=')) {
      confirm = arg.slice('--confirm-live-payment='.length).trim();
    } else if (arg === '--mark-already-paid-manual') {
      markAlreadyPaid = true;
    }
  }
  return { bookingId, confirm, markAlreadyPaid };
}

async function loadBooking(
  bookingId: string,
): Promise<BookingForMyRentSync | null> {
  const supabase = createServerSupabaseClient();
  const { data, error } = await supabase
    .from('bookings')
    .select(
      'id, room_slug, check_in, check_out, guest_name, guest_email, guest_phone, adults, children, total_price, deposit, deposit_paid, include_wellness, notes, status',
    )
    .eq('id', bookingId)
    .maybeSingle();
  if (error || !data) return null;
  return data as BookingForMyRentSync;
}

export async function runMyRentPaymentOneShotCli(
  argv: string[],
): Promise<number> {
  const { bookingId, confirm, markAlreadyPaid } = parseArgs(argv);
  const dryRun = confirm !== MYRENT_PAYMENT_ONE_SHOT_CONFIRM;

  if (!bookingId) {
    console.error(
      'Usage: npx tsx --env-file=.env.local scripts/myrent-payment-one-shot.ts --booking-id=<UUID> [--confirm-live-payment=TOKEN] [--mark-already-paid-manual]',
    );
    return 2;
  }

  if (isVercelPreviewEnv()) {
    console.error('Blocked: Vercel preview must not run live payment_add.');
    return 1;
  }

  const booking = await loadBooking(bookingId);
  if (!booking) {
    console.error('Booking not found:', bookingId);
    return 1;
  }

  // Bez PII — samo financijski / sync pregled
  console.log(
    JSON.stringify(
      {
        bookingId: booking.id,
        status: booking.status,
        deposit: booking.deposit,
        deposit_paid: booking.deposit_paid,
        total_price: booking.total_price,
        dryRun,
      },
      null,
      2,
    ),
  );

  if (booking.status !== 'confirmed' || booking.deposit_paid !== true) {
    console.error('Precheck failed: booking must be confirmed + deposit_paid.');
    return 1;
  }

  const amountCheck = normalizeMyRentPaymentAmount(Number(booking.deposit));
  if (!amountCheck.ok) {
    console.error('Amount blocker:', amountCheck.error);
    return 1;
  }

  const rentSync = await getMyRentSyncStore().get(bookingId);
  if (!rentSync?.myrentRentId || rentSync.status !== 'live_ok') {
    console.error('Precheck failed: myrent_booking_sync must be live_ok with rent id.');
    return 1;
  }

  const paymentStore = getMyRentPaymentSyncStore();
  const existingPay = await paymentStore.get(bookingId);
  const methodId = getMyRentSaferpayPaymentMethodId();
  console.log(
    JSON.stringify(
      {
        myrentRentId: rentSync.myrentRentId,
        hasRentGuid: Boolean(rentSync.myrentRentGuid),
        paymentMethodIdSet: methodId != null,
        featureEnabled: isMyRentPaymentSyncFeatureEnabled(),
        liveAllowed: isMyRentPaymentSyncLiveAllowedForBooking(bookingId),
        existingPaymentStatus: existingPay?.status ?? null,
        productionConfirmTokenExpected:
          MYRENT_PRODUCTION_PAYMENT_SYNC_CONFIRM_TOKEN,
      },
      null,
      2,
    ),
  );

  const evidence = await fetchMyRentRentPaymentEvidence({
    rentGuid: rentSync.myrentRentGuid,
  });
  console.log(
    JSON.stringify(
      {
        rentEvidence: evidence
          ? {
              hasPaymentList: evidence.hasPaymentList,
              hasConfirmedRecordedPayment:
                evidence.hasConfirmedRecordedPayment,
              inAdvancePaid: evidence.inAdvancePaid,
              paid: evidence.paid,
              priceInAdvance: evidence.priceInAdvance,
              priceSum: evidence.priceSum,
              priceLeftToPay: evidence.priceLeftToPay,
            }
          : null,
        note: 'in_advance_paid alone is NOT proof of Payments row',
      },
      null,
      2,
    ),
  );

  // Ručni reconcile dozvoljen i iz uncertain (bez novog POST-a).
  if (markAlreadyPaid) {
    if (
      existingPay?.status === 'live_ok' ||
      existingPay?.status === 'skipped_already_paid'
    ) {
      console.error(
        'Precheck failed: payment sync already reconciled:',
        existingPay.status,
      );
      return 1;
    }
    if (dryRun) {
      console.log(
        'DRY-RUN: would mark skipped_already_paid after manual MyRent UI confirmation + audit.',
      );
      return 0;
    }
    if (methodId == null) {
      console.error('Missing MYRENT_PAYMENT_METHOD_SAFERPAY_ID');
      return 1;
    }
    if (
      existingPay?.status === 'uncertain' ||
      existingPay?.status === 'failed' ||
      existingPay?.status === 'pending'
    ) {
      const record = await paymentStore.reconcileDepositManual({
        bookingId,
        toStatus: 'skipped_already_paid',
        confirmToken: 'I_CONFIRM_MYRENT_PAYMENT_STATE',
        auditNote: 'manual_ui_confirmation_already_paid',
        myrentPaymentConfirmed: true,
      });
      console.log('Reconciled', record.status, record.reconcileAudit);
      return 0;
    }
    const record = await paymentStore.transitionDeposit({
      bookingId,
      status: 'skipped_already_paid',
      myrentRentId: rentSync.myrentRentId,
      paymentMethodId: methodId,
      amount: amountCheck.amount,
      error: null,
      attemptedAt: new Date().toISOString(),
      attemptCount: existingPay?.attemptCount ?? 0,
      myrentPaymentConfirmed: true,
      reconcileAudit: `MANUAL_RECONCILE|${new Date().toISOString()}|manual_ui_confirmation_already_paid`,
    });
    console.log('Marked', record.status, record.reconcileAudit);
    return 0;
  }

  if (
    existingPay?.status === 'live_ok' ||
    existingPay?.status === 'uncertain' ||
    existingPay?.status === 'skipped_already_paid'
  ) {
    console.error(
      'Precheck failed: payment sync already terminal:',
      existingPay.status,
    );
    return 1;
  }

  if (dryRun) {
    console.log(
      'DRY-RUN OK. To execute ONE payment_add, pass --confirm-live-payment=' +
        MYRENT_PAYMENT_ONE_SHOT_CONFIRM,
    );
    console.log(
      'Also require env gates: MYRENT_PAYMENT_SYNC_ENABLED, method ID, write live, production confirm.',
    );
    return 0;
  }

  if (methodId == null) {
    console.error(
      'Missing env MYRENT_PAYMENT_METHOD_SAFERPAY_ID (potvrđeni ID: 122675).',
    );
    return 1;
  }
  if (!isMyRentPaymentSyncLiveAllowedForBooking(bookingId)) {
    console.error('Live payment gate closed for booking.');
    return 1;
  }

  // Ručni one-shot smije reclaimati skipped_disabled; Saferpay hook ne.
  const result = await ensureMyRentDepositPaymentSync({
    booking,
    myrentRentId: rentSync.myrentRentId,
    myrentRentGuid: rentSync.myrentRentGuid,
    allowReclaimSkippedDisabled: true,
  });

  const out: PaymentOneShotResult = {
    ok: result?.record.status === 'live_ok',
    dryRun: false,
    status: result?.record.status ?? 'null',
    message: result?.record.error ?? 'ok',
    bookingId,
    myrentRentId: rentSync.myrentRentId,
    amount: result?.record.amount ?? amountCheck.amount,
  };
  console.log(JSON.stringify(out, null, 2));
  return out.ok ? 0 : 1;
}
