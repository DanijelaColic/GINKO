// Payment service — Saferpay Payment Page + notify + refund.

import {
  getSaferpayConfig,
  saferpayRequest,
  SaferpayApiError,
  type PaymentPageAssertResponse,
  type PaymentPageInitializeResponse,
  type TransactionCaptureResponse,
  type TransactionRefundResponse,
} from './saferpay.client';
import {
  getPaymentIntentByBookingId,
  getPaymentIntentByProviderId,
  getPaymentIntentByOrderId,
  updatePaymentIntentStatus,
  createTransactionRecord,
  updateBookingPaymentState,
  getTransactionsByPaymentIntentId,
  getAmbiguousPaymentIntents,
} from './payment.repository';
import { createServerSupabaseClient } from '@/lib/supabase';
import { eurToCents } from './payment.types';
import type {
  CreatePaymentIntentInput,
  PaymentIntentResult,
  PaymentStatus,
  PaymentIntentStatus,
  PaymentIntent,
} from './payment.types';
import { getSiteUrl } from '@/lib/siteUrl';
import { toSaferpayLanguageCode } from '@/lib/bookingConfirmation';
import { notifyGuestBookingConfirmed } from '@/lib/email';
import { recheckAvailabilityBeforeBookingConfirm } from '@/modules/booking/availability.service';
import { queueMyRentSyncAfterPayment } from '@/modules/myrent/myrent.booking-sync-hook';
import { queueMyRentRefundSyncAfterSaferpay } from '@/modules/myrent/myrent.payment-refund-sync';
import { formatSafeErrorMessage } from './safe-error';
import { createSupabasePaymentLock } from './payment-hold.supabase-lock';
import { startLockedCheckout } from './payment-hold.checkout';
import { classifyAssert, decideMoneyMovement, type AssertSnapshot, type CaptureGate } from './payment-hold.policy';
import {
  captureOutcomeUnknown,
  isTransactionAlreadyCaptured,
  snapshotFromAssertBody,
  snapshotFromSaferpayError,
} from './payment-hold.saferpay';
import {
  annotateSaferpayRefundUncertain,
  claimSaferpayRefundOperation,
  completeSaferpayRefundOperation,
  failSaferpayRefundOperation,
  markSaferpayRefundHttpStarted,
} from './saferpay-refund-claim.store';
import { SaferpayRefundClaimError } from './saferpay-refund-claim.types';

// ── Status mapping ────────────────────────────────────────────────

function mapSaferpayTransactionStatus(
  status: string | undefined | null,
): PaymentIntentStatus {
  switch ((status ?? '').toUpperCase()) {
    case 'CAPTURED':
    case 'AUTHORIZED':
      // AUTHORIZED is treated as success after we Capture (or if already captured).
      return 'succeeded';
    case 'CANCELED':
    case 'CANCELLED':
      return 'cancelled';
    case 'PENDING':
      return 'processing';
    default:
      return 'requires_payment_method';
  }
}

/**
 * Nakon uspješne naplate: svježi re-check dostupnosti (isključujući vlastiti red),
 * zatim potvrda + email gostu i vlasniku + MyRent sync queue.
 * Ako je termin zauzet / MyRent down: označi depozit plaćen, NE potvrđuj automatski,
 * NE šalji mail gostu, NE syncaj u MyRent (admin mora riješiti).
 * Ne mijenja Saferpay Capture — samo lokalnu potvrdu nakon plaćanja.
 */
/**
 * Zabilježi na payment_intent da je naplata OK, ali potvrda bookinga blokirana.
 * Admin vidi: booking.deposit_paid + status=pending + metadata.confirm_blocked.
 */
async function markBookingConfirmBlocked(
  bookingId: string,
  reason: string,
  message: string,
): Promise<void> {
  try {
    const intent = await getPaymentIntentByBookingId(bookingId);
    if (!intent) return;
    await updatePaymentIntentStatus(intent.provider_payment_id, intent.status, {
      confirm_blocked: true,
      confirm_blocked_reason: reason,
      confirm_blocked_message: message.slice(0, 200),
      confirm_blocked_at: new Date().toISOString(),
    });
  } catch (err) {
    console.error(
      '[payments] markBookingConfirmBlocked failed:',
      bookingId,
      formatSafeErrorMessage(err),
    );
  }
}

async function confirmBookingAfterPayment(
  bookingId: string,
): Promise<'confirmed' | 'blocked' | 'cancelled'> {
  const availability = await recheckAvailabilityBeforeBookingConfirm(bookingId);

  if (!availability.ok) {
    // Otkazana (hold release) rezervacija ne smije dobiti deposit_paid.
    // Zakašnjeli novac ide u Cancel/Refund prije ovog poziva.
    if (availability.reason === 'booking_cancelled') {
      return 'cancelled';
    }
    // Plaćeno, ali nije potvrđeno — jasan admin signal (pending + deposit_paid)
    await updateBookingPaymentState(bookingId, { depositPaid: true });
    await markBookingConfirmBlocked(
      bookingId,
      availability.reason,
      availability.message,
    );
    console.error(
      '[availability] re-check prije potvrde nije prošao — depozit bilježen, bez auto-confirm/email/MyRent:',
      bookingId,
      availability.reason,
      availability.message,
    );
    return 'blocked';
  }

  const { confirmed } = await updateBookingPaymentState(bookingId, {
    confirmIfPending: true,
    depositPaid: true,
  });

  // Uspješna potvrda — očisti eventualni stari confirm_blocked flag
  if (confirmed) {
    try {
      const intent = await getPaymentIntentByBookingId(bookingId);
      if (intent?.metadata?.confirm_blocked) {
        await updatePaymentIntentStatus(intent.provider_payment_id, intent.status, {
          confirm_blocked: false,
          confirm_blocked_cleared_at: new Date().toISOString(),
        });
      }
    } catch (err) {
      console.error(
        '[payments] clear confirm_blocked failed:',
        bookingId,
        formatSafeErrorMessage(err),
      );
    }

    // Samo pobjednik CAS-a (pending→confirmed) šalje. Ponovljeni callback
    // dobije confirmed=false i ne šalje drugi put. Greška maila ne dira naplatu.
    void notifyGuestBookingConfirmed(bookingId).catch((err) =>
      console.error(
        '[email] notifyGuestBookingConfirmed:',
        formatSafeErrorMessage(err),
      ),
    );
  }

  // Await — Vercel inače može zamrznuti funkciju prije MyRent POST/reconcile.
  // Greške se gutaju: naplata / confirmed status već su zapisani.
  await ensureMyRentSyncAfterSuccessfulPayment(bookingId);
  return 'confirmed';
}

/**
 * Pouzdan pokušaj MyRent synca nakon uspješnog plaćanja.
 * Nikad ne baca — ne smije utjecati na Saferpay ishod ni booking confirm.
 * Idempotentno: claim / live_ok / uncertain blokiraju drugi POST.
 */
export async function ensureMyRentSyncAfterSuccessfulPayment(
  bookingId: string,
): Promise<void> {
  try {
    await queueMyRentSyncAfterPayment(bookingId);
  } catch (err) {
    console.error(
      '[myrent-sync] ensureMyRentSyncAfterSuccessfulPayment:',
      bookingId,
      formatSafeErrorMessage(err),
    );
  }
}

function centsToSaferpayValue(cents: number): string {
  return String(Math.round(cents));
}

// ── Create Payment Page session ───────────────────────────────────

export class PaymentCheckoutRejectedError extends Error {
  readonly code: 'session_active' | 'already_paid' | 'cancelled' | 'not_found' | 'unclear';

  constructor(
    code: 'session_active' | 'already_paid' | 'cancelled' | 'not_found' | 'unclear',
  ) {
    super(code);
    this.name = 'PaymentCheckoutRejectedError';
    this.code = code;
  }
}

export class PaymentSettlementInProgressError extends Error {
  constructor() {
    super('payment_settlement_in_progress');
    this.name = 'PaymentSettlementInProgressError';
  }
}

/**
 * Create a Saferpay Payment Page session for a booking deposit.
 * Jedna živa sesija po rezervaciji (Postgres claim). Returns redirect URL.
 */
export async function createCheckoutSession(
  input: CreatePaymentIntentInput & { returnBasePath: string },
): Promise<{ url: string } & PaymentIntentResult> {
  const { customerId, terminalId } = getSaferpayConfig();
  const siteUrl = getSiteUrl();
  const languageCode = toSaferpayLanguageCode(input.languageCode);
  const lock = createSupabasePaymentLock();

  const started = await startLockedCheckout({
    bookingId: input.booking_id,
    amountCents: input.amount_cents,
    currency: (input.currency ?? 'eur').toLowerCase(),
    nowMs: Date.now(),
    lock,
    initialize: async () => {
      const orderId = crypto.randomUUID().replace(/-/g, '').slice(0, 32);
      const returnUrl = `${siteUrl}${input.returnBasePath}&payment=return&oid=${orderId}`;
      const notifyBase = `${siteUrl}/api/webhooks/saferpay?oid=${orderId}`;
      const init = await saferpayRequest<PaymentPageInitializeResponse>(
        '/Payment/v1/PaymentPage/Initialize',
        {
          TerminalId: terminalId,
          Payment: {
            Amount: {
              Value: centsToSaferpayValue(input.amount_cents),
              CurrencyCode: (input.currency ?? 'eur').toUpperCase(),
            },
            OrderId: orderId,
            Description: `Depozit rezervacije ${input.booking_id}`,
          },
          Payer: { LanguageCode: languageCode },
          ReturnUrl: { Url: returnUrl },
          Notification: {
            SuccessNotifyUrl: `${notifyBase}&result=success`,
            FailNotifyUrl: `${notifyBase}&result=fail`,
          },
          PaymentMethods: ['VISA', 'MASTERCARD', 'MAESTRO'],
        },
      );
      if (!init.Token || !init.RedirectUrl) {
        throw new Error('Saferpay nije vratio Token ili RedirectUrl');
      }
      return {
        token: init.Token,
        redirectUrl: init.RedirectUrl,
        expiration: init.Expiration ?? null,
        orderId,
      };
    },
    assertIntent: async (_intentId, orderId) => {
      if (!orderId) return { kind: 'unreachable' };
      const existing = await getPaymentIntentByOrderId(orderId);
      const token =
        (existing?.metadata?.saferpay_token as string | undefined) ??
        existing?.provider_payment_id;
      if (!token || token.startsWith('creating:')) return { kind: 'unreachable' };
      try {
        const body = await saferpayRequest<PaymentPageAssertResponse>(
          '/Payment/v1/PaymentPage/Assert',
          { Token: token },
        );
        return snapshotFromAssertBody(body);
      } catch (err) {
        return snapshotFromSaferpayError(err);
      }
    },
    settlePaid: async (orderId) => {
      await syncSaferpayPayment(orderId);
    },
  });

  if (!started.ok) {
    throw new PaymentCheckoutRejectedError(started.reason);
  }

  try {
    await updatePaymentIntentStatus(started.token, 'requires_payment_method', {
      saferpay_customer_id: customerId,
      payment_type: input.metadata?.payment_type ?? 'deposit',
      ...(input.metadata ?? {}),
    });
  } catch (err) {
    console.error(
      '[payments] checkout metadata:',
      formatSafeErrorMessage(err),
    );
  }

  return {
    url: started.url,
    id: started.intentId,
    provider_payment_id: started.token,
    client_secret: '',
    amount: input.amount_cents,
    currency: (input.currency ?? 'eur').toLowerCase(),
    status: 'requires_payment_method',
  };
}

// ── Assert + Capture (return URL + notify + reconcile) ────────────

/**
 * Finalize a Saferpay Payment Page session (Assert → Capture ili Cancel/Refund).
 * Fail notify NIJE dokaz neuspjeha: uvijek ide Assert.
 * Capture ide tek nakon compare-and-set zaključavanja rezervacije.
 */
export async function syncSaferpayPayment(
  orderId: string,
  _opts: { failedNotify?: boolean } = {},
): Promise<PaymentIntentStatus | null> {
  const record = await getPaymentIntentByOrderId(orderId);
  if (!record) {
    console.warn('[saferpay] sync: no matching payment_intent for oid', orderId);
    return null;
  }

  if (record.status === 'succeeded') {
    if (record.booking_id) {
      // Late refund već zatvoren — ne potvrđuj booking i ne šalji novi Refund.
      if (record.metadata?.late_payment_action === 'refund_capture') {
        return 'cancelled';
      }

      // Status je podignut samo da 024 claim primi capture. Nije potvrda bookinga:
      // preskoči confirm (email / MyRent) dok povrat nije zatvoren.
      const lateClaimPending =
        record.metadata?.late_capture_recorded_for_refund_claim === true;
      if (lateClaimPending) {
        const transactionId = record.metadata?.saferpay_transaction_id;
        const captureId = record.metadata?.saferpay_capture_id;
        if (typeof transactionId !== 'string' || transactionId.length === 0) {
          throw new Error(
            'Zakašnjeli capture nema saferpay_transaction_id — refund claim nije pokrenut',
          );
        }
        const reason =
          record.metadata?.late_payment_reason === 'already_paid_other'
            ? 'already_paid_other'
            : 'booking_released';
        await settleLateMoney({
          bookingId: record.booking_id,
          intent: record,
          transactionId,
          captureId: typeof captureId === 'string' ? captureId : transactionId,
          action: 'refund_capture',
          reason,
        });
        return 'cancelled';
      }

      const outcome = await confirmBookingAfterPayment(record.booking_id);
      if (outcome === 'cancelled') {
        const transactionId = record.metadata?.saferpay_transaction_id;
        const captureId = record.metadata?.saferpay_capture_id;
        if (typeof transactionId === 'string') {
          await settleLateMoney({
            bookingId: record.booking_id,
            intent: record,
            transactionId,
            captureId: typeof captureId === 'string' ? captureId : transactionId,
            action: 'refund_capture',
            reason: 'booking_released',
          });
        }
        return 'cancelled';
      }
    }
    return 'succeeded';
  }

  if (!record.booking_id) {
    console.error('[payments] sync without booking_id', record.id);
    return record.status;
  }

  const token =
    (record.metadata?.saferpay_token as string | undefined) ??
    record.provider_payment_id;
  if (!token || token.startsWith('creating:')) return record.status;

  let snapshot: AssertSnapshot;
  try {
    const body = await saferpayRequest<PaymentPageAssertResponse>(
      '/Payment/v1/PaymentPage/Assert',
      { Token: token },
    );
    snapshot = snapshotFromAssertBody(body);
  } catch (err) {
    snapshot = snapshotFromSaferpayError(err);
    if (snapshot.kind !== 'error' && snapshot.kind !== 'unreachable') throw err;
  }

  const intentView = {
    id: record.id,
    status: record.status,
    createdAt: record.created_at,
    redirectExpiresAt:
      typeof record.metadata?.saferpay_redirect_expires_at === 'string'
        ? record.metadata.saferpay_redirect_expires_at
        : null,
    hasToken: true,
    orderId,
    lastAssertAt: null,
  };
  const klass = classifyAssert(snapshot, intentView, Date.now());

  if (klass !== 'paid') {
    if (klass === 'terminal_unpaid') {
      await updatePaymentIntentStatus(record.provider_payment_id, 'cancelled', {
        saferpay_assert_error:
          snapshot.kind === 'error' ? snapshot.errorName : klass,
      });
      return 'cancelled';
    }
    await updatePaymentIntentStatus(record.provider_payment_id, record.status, {
      saferpay_last_assert_at: new Date().toISOString(),
      saferpay_last_assert_class: klass,
      saferpay_assert_error: snapshot.kind === 'error' ? snapshot.errorName : null,
    });
    return record.status;
  }

  const lock = createSupabasePaymentLock();
  const gate: CaptureGate = await lock.beginCapture(
    record.booking_id,
    record.id,
    Date.now(),
  );
  const action = decideMoneyMovement({ gate, snapshot });

  if (action.action === 'in_progress') {
    throw new PaymentSettlementInProgressError();
  }
  if (action.action === 'already_done') {
    await confirmBookingAfterPayment(record.booking_id);
    return 'succeeded';
  }

  const transactionId =
    snapshot.kind === 'authorized' || snapshot.kind === 'captured'
      ? snapshot.transactionId
      : null;
  if (!transactionId) return record.status;

  if (action.action === 'void_authorization' || action.action === 'refund_capture') {
    await settleLateMoney({
      bookingId: record.booking_id,
      intent: record,
      transactionId,
      captureId: snapshot.kind === 'captured' ? snapshot.captureId : null,
      action: action.action,
      reason: action.reason,
    });
    return 'cancelled';
  }

  let captureId = snapshot.kind === 'captured' ? snapshot.captureId : null;
  let finalStatus = snapshot.kind === 'captured' ? 'CAPTURED' : 'AUTHORIZED';
  // Prekid veze nakon Capturea ostavlja zaključavanje. Paralelni poziv
  // dobije in_progress umjesto drugog Capturea.
  let releaseFinalizing = true;

  try {
    if (action.action === 'capture_and_confirm') {
      try {
        const capture = await saferpayRequest<TransactionCaptureResponse>(
          '/Payment/v1/Transaction/Capture',
          { TransactionReference: { TransactionId: transactionId } },
        );
        captureId = capture.CaptureId ?? transactionId;
        finalStatus = (capture.Status ?? 'CAPTURED').toUpperCase();
      } catch (err) {
        if (isTransactionAlreadyCaptured(err)) {
          captureId = captureId ?? transactionId;
          finalStatus = 'CAPTURED';
        } else if (captureOutcomeUnknown(err)) {
          releaseFinalizing = false;
          throw err;
        } else {
          throw err;
        }
      }
    }

    const newStatus = mapSaferpayTransactionStatus(finalStatus);
    await updatePaymentIntentStatus(record.provider_payment_id, newStatus, {
      saferpay_transaction_id: transactionId,
      saferpay_capture_id: captureId,
      saferpay_status: finalStatus,
    });

    if (newStatus === 'succeeded') {
      await createTransactionRecord({
        payment_intent_id: record.id,
        provider_transaction_id: transactionId,
        type: 'charge',
        amount: record.amount,
        currency: record.currency,
        status: 'succeeded',
        metadata: { source: 'saferpay_assert', order_id: orderId, capture_id: captureId },
      }).catch((err: unknown) => {
        const msg = formatSafeErrorMessage(err);
        if (!/unique|duplicate|23505/i.test(msg)) throw err;
      });
      const outcome = await confirmBookingAfterPayment(record.booking_id);
      if (outcome === 'cancelled') {
        await settleLateMoney({
          bookingId: record.booking_id,
          intent: record,
          transactionId,
          captureId: captureId ?? transactionId,
          action: 'refund_capture',
          reason: 'booking_released',
        });
        return 'cancelled';
      }
    }
    return newStatus;
  } finally {
    if (releaseFinalizing) {
      await lock.clearFinalizing(record.booking_id, record.id);
    }
  }
}

async function settleLateMoney(input: {
  bookingId: string;
  intent: PaymentIntent;
  transactionId: string;
  captureId: string | null;
  action: 'void_authorization' | 'refund_capture';
  reason: 'booking_released' | 'already_paid_other';
}): Promise<void> {
  const supabase = createServerSupabaseClient();
  const released = input.reason === 'booking_released';

  // Replay završenog late refunda, uključujući produkcijske povrate prije
  // 024 ledgera (jedini trajni trag je metadata). Bez novog Refund HTTP-a.
  if (
    input.action === 'refund_capture' &&
    input.intent.metadata?.late_payment_action === 'refund_capture'
  ) {
    return;
  }

  try {
    if (input.action === 'void_authorization') {
      // Cancel autorizacije nije Refund — 024 refund claim se ne koristi.
      await saferpayRequest('/Payment/v1/Transaction/Cancel', {
        TransactionReference: { TransactionId: input.transactionId },
      });
    } else {
      await refundLateCaptureThroughClaim(input);
    }

    await updatePaymentIntentStatus(input.intent.provider_payment_id, 'cancelled', {
      late_payment_action: input.action,
      late_payment_reason: input.reason,
    });

    const message =
      input.action === 'void_authorization'
        ? released
          ? 'Zakašnjela autorizacija stigla je nakon oslobođenog termina. Autorizacija je poništena (Transaction Cancel). Novac nije zadržan. Provjerite Saferpay.'
          : 'Druga sesija je autorizirana nakon što je depozit već plaćen. Autorizacija je poništena da ne bi bilo dvostruke naplate. Provjerite Saferpay.'
        : released
          ? 'Zakašnjela naplata stigla je nakon oslobođenog termina. Iznos je vraćen (Refund). Rezervacija nije ponovno potvrđena. Provjerite Saferpay.'
          : 'Druga naplata je vraćena jer je depozit već bio plaćen. Provjerite Saferpay.';

    await supabase.from('payment_admin_alerts').insert({
      booking_id: input.bookingId,
      payment_intent_id: input.intent.id,
      kind:
        input.action === 'void_authorization'
          ? 'late_authorization_voided'
          : 'late_capture_refunded',
      message,
    });
  } catch (err) {
    const detail = formatSafeErrorMessage(err);
    await supabase.from('payment_admin_alerts').insert({
      booking_id: input.bookingId,
      payment_intent_id: input.intent.id,
      kind: 'late_payment_needs_review',
      message:
        `Zakašnjela uplata nije automatski poništena (${detail}). ` +
        'Ručna provjera u Saferpayu. Rezervacija se ne potvrđuje iz ovog koraka.',
    });
    throw err;
  }
}

/** @deprecated Use syncSaferpayPayment — kept for transitional imports */
export async function syncHostedCheckoutStatus(
  hostedCheckoutIdOrOrderId: string,
): Promise<PaymentIntentStatus | null> {
  // Prefer order_id lookup; fall back to token (provider_payment_id).
  const byOrder = await getPaymentIntentByOrderId(hostedCheckoutIdOrOrderId);
  if (byOrder) {
    const oid = (byOrder.metadata?.order_id as string) ?? hostedCheckoutIdOrOrderId;
    return syncSaferpayPayment(oid);
  }
  const byToken = await getPaymentIntentByProviderId(hostedCheckoutIdOrOrderId);
  if (byToken?.metadata?.order_id) {
    return syncSaferpayPayment(byToken.metadata.order_id as string);
  }
  return null;
}

// ── Get Payment Status ────────────────────────────────────────────

export async function getPaymentStatus(bookingId: string): Promise<PaymentStatus | null> {
  const record = await getPaymentIntentByBookingId(bookingId);
  if (!record) return null;

  return {
    booking_id: bookingId,
    intent_status: record.status,
    amount: record.amount,
    currency: record.currency,
    last_transaction_status: null,
  };
}

export async function createPaymentIntent(
  input: CreatePaymentIntentInput,
): Promise<PaymentIntentResult> {
  const languageCode = toSaferpayLanguageCode(input.languageCode);
  const result = await createCheckoutSession({
    ...input,
    languageCode,
    returnBasePath: getBookingConfirmationPathPlaceholder(input.booking_id),
  });
  return result;
}

function getBookingConfirmationPathPlaceholder(bookingId: string): string {
  // Token is empty here — callers that need a real return URL must use createCheckoutSession
  return `/booking/confirmation/${bookingId}?token=`;
}

// ── Notify handler (GET from Saferpay servers) ────────────────────

export async function handleSaferpayNotify(opts: {
  orderId: string;
  result?: string | null;
}): Promise<void> {
  const failed = opts.result === 'fail';
  await syncSaferpayPayment(opts.orderId, { failedNotify: failed });
}

/** @deprecated */
export const handleWorldlineWebhookEvent = async (): Promise<void> => {
  console.warn('[payments] handleWorldlineWebhookEvent is deprecated — use Saferpay notify');
};

/** @deprecated */
export function mapWorldlinePaymentStatus(): PaymentIntentStatus {
  return 'requires_payment_method';
}

// ── Issue Refund ─────────────────────────────────────────────────
// Atomski claim u DB PRIJE Saferpay HTTP-a.
// Saferpay RequestId ≠ idempotency key — merchant drži cap i ne auto-retrya
// nakon timeouta / nejasnog odgovora (official error-handling docs).

export type RefundInput = {
  paymentIntentDbId: string;
  amountCents?: number;
  /** Opcionalni klijentski id; default crypto.randomUUID(). */
  operationId?: string;
};

export type RefundResult = {
  providerRefundId: string;
  amountCents: number;
  currency: string;
  alreadyRefunded: boolean;
  operationId?: string;
  status?: 'succeeded' | 'already_refunded';
};

function claimBlockedMessage(
  reason: string | null | undefined,
  availableCents?: number,
): string {
  switch (reason) {
    case 'parallel_in_flight':
      return 'Povrat je već u tijeku za ovu uplatu. Pričekajte ishod — ne ponavljajte klik.';
    case 'already_claimed':
      return 'Isti refund zahtjev je već claiman. Ne ponavljajte zahtjev.';
    case 'already_succeeded':
      return 'Ovaj refund operation je već uspješno završen.';
    case 'already_fully_refunded':
      return 'Uplata je već u potpunosti vraćena.';
    case 'amount_exceeded':
      return `Iznos povrata prelazi raspoloživo (${availableCents ?? 0} ¢ uključujući pending/uncertain).`;
    case 'payment_not_succeeded':
      return 'Refund nije moguć: payment intent nije u statusu succeeded.';
    case 'operation_failed_use_new_id':
      return 'Prethodni refund operation je failed — koristite novi operation id.';
    default:
      return `Refund claim odbijen (${reason ?? 'error'}).`;
  }
}

function isClearSaferpayRefundFailure(err: SaferpayApiError): boolean {
  const behavior = (err.body?.Behavior ?? '').toUpperCase();
  // Jasni NOK bez TransactionId → Saferpay nije izvršio povrat.
  if (err.body?.TransactionId) return false;
  if (behavior === 'DO_NOT_RETRY' || behavior === 'OTHER_MEANS') return true;
  if (err.status >= 400 && err.status < 500 && behavior !== 'RETRY' && behavior !== 'RETRY_LATER') {
    return true;
  }
  return false;
}

/**
 * Jedini Saferpay Refund HTTP. Claim je već pending; ovdje pending→uncertain
 * neposredno prije poziva. Timeout / nejasan odgovor ostaje uncertain — bez
 * auto-retryja. Jasni NOK oslobađa cap (failed).
 */
async function executeClaimedSaferpayRefund(input: {
  operationId: string;
  amountCents: number;
  currency: string;
  captureId: string;
}): Promise<{ providerRefundId: string; refundStatus: string }> {
  const { operationId } = input;

  const started = await markSaferpayRefundHttpStarted(operationId);
  if (!started.ok) {
    await failSaferpayRefundOperation({
      operationId,
      lastError: `http_start_failed:${started.reason ?? 'error'}`,
      allowFromUncertain: false,
    }).catch(() => undefined);
    throw new SaferpayRefundClaimError(
      'error',
      `Refund claim nije mogao prijeći u uncertain (${started.reason ?? 'error'})`,
      { operationId },
    );
  }

  let refundTxId: string | undefined;
  let refundStatus = '';

  try {
    const refund = await saferpayRequest<TransactionRefundResponse>(
      '/Payment/v1/Transaction/Refund',
      {
        Refund: {
          Amount: {
            Value: centsToSaferpayValue(input.amountCents),
            CurrencyCode: input.currency.toUpperCase(),
          },
          // OrderId pomaže Backoffice / reconcile; nije Saferpay idempotency key.
          OrderId: operationId.slice(0, 80),
        },
        CaptureReference: {
          CaptureId: input.captureId,
        },
      },
      { requestId: operationId, retryIndicator: 0 },
    );

    refundTxId = refund.Transaction?.Id ?? undefined;
    refundStatus = (refund.Transaction?.Status ?? '').toUpperCase();

    // Neki refundi vrate AUTHORIZED i trebaju Capture.
    if (refundStatus === 'AUTHORIZED' && refund.Transaction?.Id) {
      try {
        const capture = await saferpayRequest<TransactionCaptureResponse>(
          '/Payment/v1/Transaction/Capture',
          {
            TransactionReference: { TransactionId: refund.Transaction.Id },
          },
          {
            requestId: `${operationId}:capture`,
            retryIndicator: 0,
          },
        );
        refundTxId = capture.CaptureId ?? refundTxId;
        refundStatus = (capture.Status ?? 'CAPTURED').toUpperCase();
      } catch (captureErr) {
        // Refund AUTHORIZED postoji — NE failamo claim; uncertain + bez auto-retryja.
        await annotateSaferpayRefundUncertain({
          operationId,
          lastError: `refund_authorized_capture_uncertain:${formatSafeErrorMessage(captureErr)}`,
          providerRefundId: refund.Transaction.Id,
          providerRefundStatus: 'AUTHORIZED',
          metadata: { phase: 'capture_after_refund' },
        });
        throw new SaferpayRefundClaimError(
          'uncertain_outcome',
          'Saferpay refund je AUTHORIZED, ali Capture nije potvrđen. Ne ponavljajte povrat — ručni reconcile.',
          { operationId },
        );
      }
    }

    if (!refundTxId) {
      await annotateSaferpayRefundUncertain({
        operationId,
        lastError: 'saferpay_refund_missing_transaction_id',
        metadata: { refundStatus },
      });
      throw new SaferpayRefundClaimError(
        'uncertain_outcome',
        'Saferpay odgovor bez Transaction.Id — ishod nejasan. Ne ponavljajte povrat.',
        { operationId },
      );
    }
  } catch (err) {
    if (err instanceof SaferpayRefundClaimError) throw err;

    if (err instanceof SaferpayApiError && isClearSaferpayRefundFailure(err)) {
      await failSaferpayRefundOperation({
        operationId,
        lastError: `saferpay_clear_fail:${err.body?.ErrorName ?? err.message}`,
        allowFromUncertain: true,
      });
      throw new SaferpayRefundClaimError(
        'error',
        `Saferpay je odbio povrat: ${err.message}`,
        { operationId },
      );
    }

    // Timeout / mreža / RETRY* / nejasan odgovor — ostaje uncertain, BEZ auto-retryja.
    await annotateSaferpayRefundUncertain({
      operationId,
      lastError: `saferpay_uncertain:${formatSafeErrorMessage(err)}`,
      providerRefundId: refundTxId ?? null,
      providerRefundStatus: refundStatus || null,
    });
    throw new SaferpayRefundClaimError(
      'uncertain_outcome',
      'Ishod Saferpay povrata je nejasan (timeout/mreža). Ne ponavljajte klik — ručni reconcile u Backofficeu.',
      { operationId },
    );
  }

  // Lokalni DB upis (ledger + payment_transactions) atomski u RPC-u.
  try {
    const completed = await completeSaferpayRefundOperation({
      operationId,
      providerRefundId: refundTxId,
      providerRefundStatus: refundStatus || 'CAPTURED',
      metadata: {
        saferpay_refund_id: refundTxId,
        saferpay_refund_status: refundStatus || 'CAPTURED',
      },
    });
    if (!completed.ok) {
      await annotateSaferpayRefundUncertain({
        operationId,
        lastError: `local_complete_failed:${completed.reason ?? 'error'}`,
        providerRefundId: refundTxId,
        providerRefundStatus: refundStatus || 'CAPTURED',
      });
      throw new SaferpayRefundClaimError(
        'local_persist_failed',
        'Saferpay povrat je vjerojatno uspio, ali lokalni upis nije. Ne ponavljajte povrat — reconcile.',
        { operationId },
      );
    }
  } catch (err) {
    if (err instanceof SaferpayRefundClaimError) throw err;
    await annotateSaferpayRefundUncertain({
      operationId,
      lastError: `local_persist_exception:${formatSafeErrorMessage(err)}`,
      providerRefundId: refundTxId,
      providerRefundStatus: refundStatus || 'CAPTURED',
    }).catch(() => undefined);
    throw new SaferpayRefundClaimError(
      'local_persist_failed',
      'Saferpay povrat je vjerojatno uspio, ali lokalni upis nije. Ne ponavljajte povrat — reconcile.',
      { operationId },
    );
  }

  return {
    providerRefundId: refundTxId,
    refundStatus: refundStatus || 'CAPTURED',
  };
}

/**
 * Puni Refund zakašnjele naplate. HTTP samo ako 024 claim vrati claimed=true.
 * Ne miče deposit_paid i ne zove MyRent — to ostaje na admin issueRefund.
 */
async function refundLateCaptureThroughClaim(input: {
  bookingId: string;
  intent: PaymentIntent;
  transactionId: string;
  captureId: string | null;
  reason: 'booking_released' | 'already_paid_other';
}): Promise<void> {
  const captureId = input.captureId ?? input.transactionId;

  // claim_saferpay_refund_operation prima samo status=succeeded.
  // Capture na Saferpayu je već gotov; lokalni red se uskladi prije claima.
  if (input.intent.status !== 'succeeded') {
    await updatePaymentIntentStatus(input.intent.provider_payment_id, 'succeeded', {
      saferpay_transaction_id: input.transactionId,
      saferpay_capture_id: captureId,
      late_capture_recorded_for_refund_claim: true,
      late_payment_reason: input.reason,
    });
  }

  const operationId = crypto.randomUUID();
  const claim = await claimSaferpayRefundOperation({
    paymentIntentId: input.intent.id,
    amountCents: input.intent.amount,
    currency: input.intent.currency,
    captureId,
    operationId,
    bookingId: input.bookingId,
  });

  if (!claim.claimed) {
    if (
      claim.reason === 'already_succeeded' ||
      claim.reason === 'already_fully_refunded'
    ) {
      return;
    }
    throw new SaferpayRefundClaimError(
      claim.reason ?? 'error',
      claimBlockedMessage(claim.reason, claim.availableCents),
      { operationId, availableCents: claim.availableCents },
    );
  }

  await executeClaimedSaferpayRefund({
    operationId,
    amountCents: claim.row?.amount_cents ?? input.intent.amount,
    currency: input.intent.currency,
    captureId,
  });
}

export async function issueRefund(input: RefundInput): Promise<RefundResult> {
  const record = await getPaymentIntentByDbId(input.paymentIntentDbId);
  if (!record) throw new Error('Payment intent nije pronađen');
  if (record.status !== 'succeeded') {
    throw new Error(
      `Refund nije moguć: status je "${record.status}" (mora biti "succeeded")`,
    );
  }

  // Late refund već označen (status je i dalje succeeded samo ako metadata
  // update nije stigao do cancelled). Bez drugog Refund HTTP-a.
  if (record.metadata?.late_payment_action === 'refund_capture') {
    return {
      providerRefundId: 'late_capture_already_refunded',
      amountCents: 0,
      currency: record.currency,
      alreadyRefunded: true,
      status: 'already_refunded',
    };
  }

  const captureId =
    (record.metadata?.saferpay_capture_id as string | undefined) ??
    (record.metadata?.saferpay_transaction_id as string | undefined);

  if (!captureId) {
    throw new Error(
      'Nedostaje saferpay_capture_id u metadata — pokreni usklađivanje prije povrata',
    );
  }

  if (input.amountCents !== undefined && input.amountCents <= 0) {
    throw new Error('Iznos povrata mora biti veći od nule');
  }

  // Trajni operation id PRIJE HTTP-a (RequestId + OrderId korelacija / reconcile).
  const operationId = input.operationId?.trim() || crypto.randomUUID();
  const requestedAmount = input.amountCents; // može biti undefined = "puni preostali"

  // Preliminarni remaining samo za default iznosa; autoritativni cap je u claim RPC-u.
  const transactions = await getTransactionsByPaymentIntentId(record.id);
  const legacyRefunded = transactions
    .filter((t) => t.type === 'refund' && t.status === 'succeeded')
    .reduce((sum, t) => sum + t.amount, 0);
  const preliminaryRemaining = record.amount - legacyRefunded;
  const refundAmount = requestedAmount ?? preliminaryRemaining;

  if (refundAmount <= 0) {
    return {
      providerRefundId: 'already_fully_refunded',
      amountCents: 0,
      currency: record.currency,
      alreadyRefunded: true,
      status: 'already_refunded',
    };
  }

  const claim = await claimSaferpayRefundOperation({
    paymentIntentId: record.id,
    amountCents: refundAmount,
    currency: record.currency,
    captureId,
    operationId,
    bookingId: record.booking_id,
  });

  if (!claim.claimed) {
    if (claim.reason === 'already_fully_refunded') {
      return {
        providerRefundId: 'already_fully_refunded',
        amountCents: 0,
        currency: record.currency,
        alreadyRefunded: true,
        operationId,
        status: 'already_refunded',
      };
    }
    if (claim.reason === 'already_succeeded' && claim.row?.provider_refund_id) {
      return {
        providerRefundId: claim.row.provider_refund_id,
        amountCents: claim.row.amount_cents,
        currency: claim.row.currency,
        alreadyRefunded: false,
        operationId,
        status: 'succeeded',
      };
    }
    throw new SaferpayRefundClaimError(
      claim.reason ?? 'error',
      claimBlockedMessage(claim.reason, claim.availableCents),
      { operationId, availableCents: claim.availableCents },
    );
  }

  const claimedAmount = claim.row?.amount_cents ?? refundAmount;

  const executed = await executeClaimedSaferpayRefund({
    operationId,
    amountCents: claimedAmount,
    currency: record.currency,
    captureId,
  });
  const refundTxId = executed.providerRefundId;

  const availableAfter = claim.availableCentsAfter ?? 0;
  const isFullRefund = availableAfter <= 0;
  if (record.booking_id && isFullRefund) {
    await updateBookingPaymentState(record.booking_id, { depositPaid: false });
  }

  // MyRent gate ostaje zatvoren u configu — queue je no-op dok nije eksplicitno otvoren.
  await queueMyRentRefundSyncAfterSaferpay({
    bookingId: record.booking_id,
    providerRefundId: refundTxId,
    amountCents: claimedAmount,
  });

  return {
    providerRefundId: refundTxId,
    amountCents: claimedAmount,
    currency: record.currency,
    alreadyRefunded: false,
    operationId,
    status: 'succeeded',
  };
}

// ── Reconcile Payments ───────────────────────────────────────────

export type ReconcileResult = {
  checked: number;
  repaired: number;
  skipped: number;
  details: Array<{
    paymentIntentId: string;
    localStatus: string;
    providerStatus: string;
    action: string;
  }>;
};

export async function reconcilePayments(
  olderThanMinutes = 15,
): Promise<ReconcileResult> {
  const ambiguous = await getAmbiguousPaymentIntents(olderThanMinutes);

  const result: ReconcileResult = {
    checked: ambiguous.length,
    repaired: 0,
    skipped: 0,
    details: [],
  };

  for (const record of ambiguous) {
    try {
      const before = record.status;
      const orderId = record.metadata?.order_id as string | undefined;
      if (!orderId) {
        result.skipped++;
        result.details.push({
          paymentIntentId: record.id,
          localStatus: before,
          providerStatus: 'missing order_id',
          action: 'skipped',
        });
        continue;
      }

      const after = await syncSaferpayPayment(orderId);

      if (!after || after === before) {
        result.skipped++;
        result.details.push({
          paymentIntentId: record.id,
          localStatus: before,
          providerStatus: after ?? 'unknown',
          action: after === before ? 'in_sync' : 'skipped',
        });
        continue;
      }

      result.repaired++;
      result.details.push({
        paymentIntentId: record.id,
        localStatus: before,
        providerStatus: after,
        action: 'repaired',
      });
    } catch (err) {
      const msg = formatSafeErrorMessage(err);
      result.skipped++;
      result.details.push({
        paymentIntentId: record.id,
        localStatus: record.status,
        providerStatus: `error: ${msg}`,
        action: 'skipped (fetch error)',
      });
    }
  }

  return result;
}

// ── Internal helper ───────────────────────────────────────────────

async function getPaymentIntentByDbId(dbId: string) {
  const supabase = createServerSupabaseClient();
  const { data, error } = await supabase
    .from('payment_intents')
    .select('*')
    .eq('id', dbId)
    .single();
  if (error?.code === 'PGRST116') return null;
  if (error) throw error;
  return data as PaymentIntent;
}

export { eurToCents };
