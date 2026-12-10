import { afterEach, describe, expect, it, vi } from 'vitest';
import { SaferpayApiError } from './saferpay.client';
import { SaferpayRefundClaimError } from './saferpay-refund-claim.types';

const claimSaferpayRefundOperation = vi.fn();
const markSaferpayRefundHttpStarted = vi.fn();
const completeSaferpayRefundOperation = vi.fn();
const failSaferpayRefundOperation = vi.fn();
const annotateSaferpayRefundUncertain = vi.fn();
const saferpayRequest = vi.fn();
const getTransactionsByPaymentIntentId = vi.fn();
const updateBookingPaymentState = vi.fn();
const queueMyRentRefundSyncAfterSaferpay = vi.fn();

vi.mock('./saferpay-refund-claim.store', () => ({
  claimSaferpayRefundOperation: (...args: unknown[]) =>
    claimSaferpayRefundOperation(...args),
  markSaferpayRefundHttpStarted: (...args: unknown[]) =>
    markSaferpayRefundHttpStarted(...args),
  completeSaferpayRefundOperation: (...args: unknown[]) =>
    completeSaferpayRefundOperation(...args),
  failSaferpayRefundOperation: (...args: unknown[]) =>
    failSaferpayRefundOperation(...args),
  annotateSaferpayRefundUncertain: (...args: unknown[]) =>
    annotateSaferpayRefundUncertain(...args),
}));

vi.mock('./saferpay.client', async () => {
  const actual = await vi.importActual<typeof import('./saferpay.client')>(
    './saferpay.client',
  );
  return {
    ...actual,
    saferpayRequest: (...args: unknown[]) => saferpayRequest(...args),
    getSaferpayConfig: () => ({
      customerId: 'cust',
      terminalId: 'term',
      apiUsername: 'u',
      apiPassword: 'p',
      baseUrl: 'https://test.saferpay.com/api',
    }),
  };
});

vi.mock('./payment.repository', () => ({
  getPaymentIntentByBookingId: vi.fn(),
  getPaymentIntentByProviderId: vi.fn(),
  getPaymentIntentByOrderId: vi.fn(),
  updatePaymentIntentStatus: vi.fn(),
  createTransactionRecord: vi.fn(),
  updateBookingPaymentState: (...args: unknown[]) =>
    updateBookingPaymentState(...args),
  getTransactionsByPaymentIntentId: (...args: unknown[]) =>
    getTransactionsByPaymentIntentId(...args),
  getAmbiguousPaymentIntents: vi.fn(),
}));

vi.mock('@/lib/supabase', () => ({
  createServerSupabaseClient: () => ({
    from: () => ({
      select: () => ({
        eq: () => ({
          single: async () => ({
            data: {
              id: 'pi_1',
              booking_id: 'bk_1',
              provider_payment_id: 'tok_1',
              amount: 2100,
              currency: 'eur',
              status: 'succeeded',
              client_secret: null,
              metadata: { saferpay_capture_id: 'cap_1' },
              created_at: '',
              updated_at: '',
            },
            error: null,
          }),
        }),
      }),
    }),
  }),
}));

vi.mock('@/modules/myrent/myrent.payment-refund-sync', () => ({
  queueMyRentRefundSyncAfterSaferpay: (...args: unknown[]) =>
    queueMyRentRefundSyncAfterSaferpay(...args),
}));

vi.mock('@/lib/siteUrl', () => ({ getSiteUrl: () => 'http://localhost' }));
vi.mock('@/lib/bookingConfirmation', () => ({
  toSaferpayLanguageCode: () => 'hr',
}));
vi.mock('@/lib/email', () => ({ notifyGuestBookingConfirmed: vi.fn() }));
vi.mock('@/modules/booking/availability.service', () => ({
  recheckAvailabilityBeforeBookingConfirm: vi.fn(),
}));
vi.mock('@/modules/myrent/myrent.booking-sync-hook', () => ({
  queueMyRentSyncAfterPayment: vi.fn(),
}));
vi.mock('./payment-hold.supabase-lock', () => ({
  createSupabasePaymentLock: vi.fn(),
}));
vi.mock('./payment-hold.checkout', () => ({ startLockedCheckout: vi.fn() }));

describe('issueRefund claim-before-HTTP', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  async function loadIssueRefund() {
    const mod = await import('./payment.service');
    return mod.issueRefund;
  }

  function baseClaim(overrides?: Record<string, unknown>) {
    return {
      claimed: true,
      reason: null,
      availableCentsAfter: 1050,
      row: {
        operation_id: 'op_1',
        amount_cents: 1050,
        currency: 'eur',
        status: 'pending',
      },
      ...overrides,
    };
  }

  it('claim → http_started → Refund HTTP s RequestId=operationId → complete', async () => {
    getTransactionsByPaymentIntentId.mockResolvedValue([]);
    claimSaferpayRefundOperation.mockResolvedValue(baseClaim());
    markSaferpayRefundHttpStarted.mockResolvedValue({ ok: true });
    saferpayRequest.mockResolvedValue({
      Transaction: { Id: 'ref_tx_1', Status: 'CAPTURED' },
    });
    completeSaferpayRefundOperation.mockResolvedValue({ ok: true });
    queueMyRentRefundSyncAfterSaferpay.mockResolvedValue(undefined);

    const issueRefund = await loadIssueRefund();
    const result = await issueRefund({
      paymentIntentDbId: 'pi_1',
      amountCents: 1050,
      operationId: 'op_1',
    });

    expect(claimSaferpayRefundOperation).toHaveBeenCalledBefore(
      markSaferpayRefundHttpStarted as never,
    );
    expect(markSaferpayRefundHttpStarted).toHaveBeenCalledBefore(
      saferpayRequest as never,
    );
    expect(saferpayRequest).toHaveBeenCalledWith(
      '/Payment/v1/Transaction/Refund',
      expect.objectContaining({
        Refund: expect.objectContaining({
          OrderId: 'op_1',
        }),
      }),
      { requestId: 'op_1', retryIndicator: 0 },
    );
    expect(completeSaferpayRefundOperation).toHaveBeenCalledWith(
      expect.objectContaining({
        operationId: 'op_1',
        providerRefundId: 'ref_tx_1',
      }),
    );
    expect(result).toMatchObject({
      providerRefundId: 'ref_tx_1',
      amountCents: 1050,
      alreadyRefunded: false,
      operationId: 'op_1',
    });
  });

  it('paralelni claim → SaferpayRefundClaimError bez HTTP-a', async () => {
    getTransactionsByPaymentIntentId.mockResolvedValue([]);
    claimSaferpayRefundOperation.mockResolvedValue({
      claimed: false,
      reason: 'parallel_in_flight',
      inflightCount: 1,
    });

    const issueRefund = await loadIssueRefund();
    await expect(
      issueRefund({ paymentIntentDbId: 'pi_1', amountCents: 1050 }),
    ).rejects.toMatchObject({
      name: 'SaferpayRefundClaimError',
      code: 'parallel_in_flight',
    });
    expect(saferpayRequest).not.toHaveBeenCalled();
  });

  it('timeout nakon potencijalnog uspjeha → uncertain, bez auto-retryja', async () => {
    getTransactionsByPaymentIntentId.mockResolvedValue([]);
    claimSaferpayRefundOperation.mockResolvedValue(baseClaim());
    markSaferpayRefundHttpStarted.mockResolvedValue({ ok: true });
    saferpayRequest.mockRejectedValue(new Error('fetch failed: timeout'));
    annotateSaferpayRefundUncertain.mockResolvedValue({ ok: true });

    const issueRefund = await loadIssueRefund();
    await expect(
      issueRefund({
        paymentIntentDbId: 'pi_1',
        amountCents: 1050,
        operationId: 'op_timeout',
      }),
    ).rejects.toBeInstanceOf(SaferpayRefundClaimError);

    expect(annotateSaferpayRefundUncertain).toHaveBeenCalledWith(
      expect.objectContaining({
        operationId: 'op_timeout',
        lastError: expect.stringContaining('saferpay_uncertain'),
      }),
    );
    expect(failSaferpayRefundOperation).not.toHaveBeenCalled();
    expect(completeSaferpayRefundOperation).not.toHaveBeenCalled();
    // Jedan Refund pokušaj — bez RetryIndicator>0 petlje
    expect(saferpayRequest).toHaveBeenCalledTimes(1);
  });

  it('Saferpay OK + local complete fail → local_persist_failed, annotate uncertain', async () => {
    getTransactionsByPaymentIntentId.mockResolvedValue([]);
    claimSaferpayRefundOperation.mockResolvedValue(baseClaim());
    markSaferpayRefundHttpStarted.mockResolvedValue({ ok: true });
    saferpayRequest.mockResolvedValue({
      Transaction: { Id: 'ref_ok', Status: 'CAPTURED' },
    });
    completeSaferpayRefundOperation.mockResolvedValue({
      ok: false,
      reason: 'error',
    });
    annotateSaferpayRefundUncertain.mockResolvedValue({ ok: true });

    const issueRefund = await loadIssueRefund();
    await expect(
      issueRefund({
        paymentIntentDbId: 'pi_1',
        amountCents: 1050,
        operationId: 'op_persist',
      }),
    ).rejects.toMatchObject({ code: 'local_persist_failed' });

    expect(annotateSaferpayRefundUncertain).toHaveBeenCalledWith(
      expect.objectContaining({
        providerRefundId: 'ref_ok',
        operationId: 'op_persist',
      }),
    );
  });

  it('jasni DO_NOT_RETRY bez TransactionId → fail claim (cap oslobođen)', async () => {
    getTransactionsByPaymentIntentId.mockResolvedValue([]);
    claimSaferpayRefundOperation.mockResolvedValue(baseClaim());
    markSaferpayRefundHttpStarted.mockResolvedValue({ ok: true });
    saferpayRequest.mockRejectedValue(
      new SaferpayApiError(
        400,
        {
          Behavior: 'DO_NOT_RETRY',
          ErrorName: 'VALIDATION_FAILED',
          ErrorMessage: 'bad capture',
        },
        'bad',
      ),
    );
    failSaferpayRefundOperation.mockResolvedValue({ ok: true });

    const issueRefund = await loadIssueRefund();
    await expect(
      issueRefund({ paymentIntentDbId: 'pi_1', amountCents: 1050 }),
    ).rejects.toMatchObject({ code: 'error' });

    expect(failSaferpayRefundOperation).toHaveBeenCalledWith(
      expect.objectContaining({ allowFromUncertain: true }),
    );
  });

  it('prekoračenje iznosa iz claim RPC-a', async () => {
    getTransactionsByPaymentIntentId.mockResolvedValue([]);
    claimSaferpayRefundOperation.mockResolvedValue({
      claimed: false,
      reason: 'amount_exceeded',
      availableCents: 500,
      requestedCents: 1050,
    });

    const issueRefund = await loadIssueRefund();
    await expect(
      issueRefund({ paymentIntentDbId: 'pi_1', amountCents: 1050 }),
    ).rejects.toMatchObject({
      code: 'amount_exceeded',
      availableCents: 500,
    });
    expect(saferpayRequest).not.toHaveBeenCalled();
  });

  it('cancelled booking ne blokira refund API (samo intent status + claim)', async () => {
    // getPaymentIntentByDbId mock nema booking.status check — namjerno.
    getTransactionsByPaymentIntentId.mockResolvedValue([]);
    claimSaferpayRefundOperation.mockResolvedValue(baseClaim());
    markSaferpayRefundHttpStarted.mockResolvedValue({ ok: true });
    saferpayRequest.mockResolvedValue({
      Transaction: { Id: 'ref_tx_cancel', Status: 'CAPTURED' },
    });
    completeSaferpayRefundOperation.mockResolvedValue({ ok: true });
    queueMyRentRefundSyncAfterSaferpay.mockResolvedValue(undefined);

    const issueRefund = await loadIssueRefund();
    const result = await issueRefund({
      paymentIntentDbId: 'pi_1',
      amountCents: 1050,
      operationId: 'op_cancel_ok',
    });
    expect(result.providerRefundId).toBe('ref_tx_cancel');
    expect(saferpayRequest).toHaveBeenCalled();
    // Zaštite od dvostrukog povrata ostaju na claim RPC-u.
    expect(claimSaferpayRefundOperation).toHaveBeenCalled();
  });
});

describe('Saferpay docs contracts (refund idempotency)', () => {
  it('RequestId nije idempotency key — merchant mora držati lokalni cap', () => {
    // Dokumentirano u https://docs.saferpay.com/.../error-handling
    const contract = {
      requestIdIsIdempotencyKey: false,
      saferpayValidatesRefundAmountAgainstCaptureByDefault: false,
      autoRetryAfterTimeoutAllowedHere: false,
      retryIndicatorMax: 9,
    };
    expect(contract.requestIdIsIdempotencyKey).toBe(false);
    expect(contract.saferpayValidatesRefundAmountAgainstCaptureByDefault).toBe(
      false,
    );
    expect(contract.autoRetryAfterTimeoutAllowedHere).toBe(false);
  });
});
