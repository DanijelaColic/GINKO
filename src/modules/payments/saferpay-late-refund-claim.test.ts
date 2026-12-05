import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PaymentIntent } from './payment.types';

const h = vi.hoisted(() => ({
  alerts: [] as unknown[],
  intent: null as PaymentIntent | null,
  getPaymentIntentByOrderId: vi.fn(),
  updatePaymentIntentStatus: vi.fn(),
  getTransactionsByPaymentIntentId: vi.fn(),
  updateBookingPaymentState: vi.fn(),
  claimSaferpayRefundOperation: vi.fn(),
  markSaferpayRefundHttpStarted: vi.fn(),
  completeSaferpayRefundOperation: vi.fn(),
  failSaferpayRefundOperation: vi.fn(),
  annotateSaferpayRefundUncertain: vi.fn(),
  saferpayRequest: vi.fn(),
  recheckAvailabilityBeforeBookingConfirm: vi.fn(),
  queueMyRentRefundSyncAfterSaferpay: vi.fn(),
  queueMyRentSyncAfterPayment: vi.fn(),
  beginCapture: vi.fn(),
  clearFinalizing: vi.fn(),
}));

vi.mock('./saferpay-refund-claim.store', () => ({
  claimSaferpayRefundOperation: (...args: unknown[]) =>
    h.claimSaferpayRefundOperation(...args),
  markSaferpayRefundHttpStarted: (...args: unknown[]) =>
    h.markSaferpayRefundHttpStarted(...args),
  completeSaferpayRefundOperation: (...args: unknown[]) =>
    h.completeSaferpayRefundOperation(...args),
  failSaferpayRefundOperation: (...args: unknown[]) =>
    h.failSaferpayRefundOperation(...args),
  annotateSaferpayRefundUncertain: (...args: unknown[]) =>
    h.annotateSaferpayRefundUncertain(...args),
}));

vi.mock('./saferpay.client', async () => {
  const actual = await vi.importActual<typeof import('./saferpay.client')>(
    './saferpay.client',
  );
  return {
    ...actual,
    saferpayRequest: (...args: unknown[]) => h.saferpayRequest(...args),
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
  getPaymentIntentByOrderId: (...args: unknown[]) =>
    h.getPaymentIntentByOrderId(...args),
  updatePaymentIntentStatus: (...args: unknown[]) =>
    h.updatePaymentIntentStatus(...args),
  createTransactionRecord: vi.fn(),
  updateBookingPaymentState: (...args: unknown[]) =>
    h.updateBookingPaymentState(...args),
  getTransactionsByPaymentIntentId: (...args: unknown[]) =>
    h.getTransactionsByPaymentIntentId(...args),
  getAmbiguousPaymentIntents: vi.fn(),
}));

vi.mock('@/lib/supabase', () => ({
  createServerSupabaseClient: () => ({
    from: (table: string) => {
      if (table === 'payment_intents') {
        return {
          select: () => ({
            eq: () => ({
              single: async () => ({ data: h.intent, error: null }),
            }),
          }),
        };
      }
      return {
        insert: async (row: unknown) => {
          h.alerts.push(row);
          return { error: null };
        },
      };
    },
  }),
}));

vi.mock('@/modules/myrent/myrent.payment-refund-sync', () => ({
  queueMyRentRefundSyncAfterSaferpay: (...args: unknown[]) =>
    h.queueMyRentRefundSyncAfterSaferpay(...args),
}));
vi.mock('@/modules/myrent/myrent.booking-sync-hook', () => ({
  queueMyRentSyncAfterPayment: (...args: unknown[]) =>
    h.queueMyRentSyncAfterPayment(...args),
}));
vi.mock('@/modules/booking/availability.service', () => ({
  recheckAvailabilityBeforeBookingConfirm: (...args: unknown[]) =>
    h.recheckAvailabilityBeforeBookingConfirm(...args),
}));
vi.mock('@/lib/siteUrl', () => ({ getSiteUrl: () => 'http://localhost' }));
vi.mock('@/lib/bookingConfirmation', () => ({
  toSaferpayLanguageCode: () => 'hr',
}));
vi.mock('@/lib/email', () => ({ notifyGuestBookingConfirmed: vi.fn() }));
vi.mock('./payment-hold.checkout', () => ({ startLockedCheckout: vi.fn() }));
vi.mock('./payment-hold.supabase-lock', () => ({
  createSupabasePaymentLock: () => ({
    beginCapture: (...args: unknown[]) => h.beginCapture(...args),
    clearFinalizing: (...args: unknown[]) => h.clearFinalizing(...args),
  }),
}));

function intent(overrides?: Partial<PaymentIntent>): PaymentIntent {
  return {
    id: 'pi_1',
    booking_id: 'bk_1',
    provider_payment_id: 'tok_1',
    amount: 2100,
    currency: 'eur',
    status: 'succeeded',
    client_secret: null,
    metadata: {
      order_id: 'ord_1',
      saferpay_transaction_id: 'tx_1',
      saferpay_capture_id: 'cap_1',
    },
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function refundPaths(): string[] {
  return h.saferpayRequest.mock.calls
    .map((call) => String(call[0]))
    .filter((path) => path.includes('/Transaction/Refund'));
}

describe('settleLateMoney refund ide kroz 024 claim', () => {
  beforeEach(() => {
    h.alerts.length = 0;
    vi.clearAllMocks();
    h.getTransactionsByPaymentIntentId.mockResolvedValue([]);
    h.updatePaymentIntentStatus.mockResolvedValue(undefined);
    h.updateBookingPaymentState.mockResolvedValue({ confirmed: false });
    h.markSaferpayRefundHttpStarted.mockResolvedValue({ ok: true });
    h.completeSaferpayRefundOperation.mockResolvedValue({ ok: true });
    h.annotateSaferpayRefundUncertain.mockResolvedValue({ ok: true });
    h.failSaferpayRefundOperation.mockResolvedValue({ ok: true });
    h.recheckAvailabilityBeforeBookingConfirm.mockResolvedValue({
      ok: false,
      reason: 'booking_cancelled',
      message: 'otkazano',
    });
    h.beginCapture.mockResolvedValue('void_released');
    h.clearFinalizing.mockResolvedValue(undefined);
    h.queueMyRentRefundSyncAfterSaferpay.mockResolvedValue(undefined);
    h.queueMyRentSyncAfterPayment.mockResolvedValue(undefined);
    h.claimSaferpayRefundOperation.mockImplementation(
      async (input: { operationId: string; amountCents: number }) => ({
        claimed: true,
        reason: null,
        availableCentsAfter: 0,
        row: {
          operation_id: input.operationId,
          amount_cents: input.amountCents,
          currency: 'eur',
          status: 'pending',
        },
      }),
    );
    h.saferpayRequest.mockImplementation(async (path: string) => {
      if (path.includes('Assert')) {
        return {
          Transaction: { Id: 'tx_1', Status: 'CAPTURED', CaptureId: 'cap_1' },
        };
      }
      if (path.includes('Refund')) {
        return { Transaction: { Id: 'ref_1', Status: 'CAPTURED' } };
      }
      if (path.includes('Cancel')) return { TransactionId: 'tx_1' };
      throw new Error(`unexpected saferpay path ${path}`);
    });
  });

  it('succeeded + oslobođen termin: claim prije Refund HTTP-a, pa cancelled', async () => {
    const row = intent();
    h.getPaymentIntentByOrderId.mockResolvedValue(row);

    const { syncSaferpayPayment } = await import('./payment.service');
    await expect(syncSaferpayPayment('ord_1')).resolves.toBe('cancelled');

    expect(h.claimSaferpayRefundOperation).toHaveBeenCalledWith(
      expect.objectContaining({
        paymentIntentId: 'pi_1',
        amountCents: 2100,
        captureId: 'cap_1',
        bookingId: 'bk_1',
      }),
    );
    const operationId =
      h.claimSaferpayRefundOperation.mock.calls[0][0].operationId;
    expect(h.claimSaferpayRefundOperation.mock.invocationCallOrder[0]).toBeLessThan(
      h.markSaferpayRefundHttpStarted.mock.invocationCallOrder[0],
    );
    expect(h.markSaferpayRefundHttpStarted.mock.invocationCallOrder[0]).toBeLessThan(
      h.saferpayRequest.mock.invocationCallOrder[0],
    );
    expect(h.saferpayRequest).toHaveBeenCalledWith(
      '/Payment/v1/Transaction/Refund',
      expect.objectContaining({
        Refund: expect.objectContaining({ OrderId: operationId }),
        CaptureReference: { CaptureId: 'cap_1' },
      }),
      { requestId: operationId, retryIndicator: 0 },
    );
    expect(h.completeSaferpayRefundOperation).toHaveBeenCalledWith(
      expect.objectContaining({
        operationId,
        providerRefundId: 'ref_1',
      }),
    );
    expect(h.updatePaymentIntentStatus).toHaveBeenCalledWith(
      'tok_1',
      'cancelled',
      expect.objectContaining({
        late_payment_action: 'refund_capture',
        late_payment_reason: 'booking_released',
      }),
    );
    expect(h.queueMyRentRefundSyncAfterSaferpay).not.toHaveBeenCalled();
    expect(h.updateBookingPaymentState).not.toHaveBeenCalled();
    expect(refundPaths()).toHaveLength(1);
  });

  it('već označeni late refund ne šalje drugi Refund ni novi claim', async () => {
    h.getPaymentIntentByOrderId.mockResolvedValue(
      intent({
        status: 'cancelled',
        metadata: {
          order_id: 'ord_1',
          saferpay_token: 'tok_1',
          saferpay_transaction_id: 'tx_1',
          saferpay_capture_id: 'cap_1',
          late_payment_action: 'refund_capture',
        },
      }),
    );

    const { syncSaferpayPayment } = await import('./payment.service');
    await expect(syncSaferpayPayment('ord_1')).resolves.toBe('cancelled');

    expect(h.claimSaferpayRefundOperation).not.toHaveBeenCalled();
    expect(refundPaths()).toHaveLength(0);
    expect(h.saferpayRequest).toHaveBeenCalledWith(
      '/Payment/v1/PaymentPage/Assert',
      expect.anything(),
    );
  });

  it('claim odbijen (parallel) — nema Refund HTTP-a i status ne ide u cancelled', async () => {
    h.getPaymentIntentByOrderId.mockResolvedValue(intent());
    h.claimSaferpayRefundOperation.mockResolvedValue({
      claimed: false,
      reason: 'parallel_in_flight',
      inflightCount: 1,
    });

    const { syncSaferpayPayment } = await import('./payment.service');
    await expect(syncSaferpayPayment('ord_1')).rejects.toMatchObject({
      code: 'parallel_in_flight',
    });

    expect(refundPaths()).toHaveLength(0);
    expect(h.updatePaymentIntentStatus).not.toHaveBeenCalledWith(
      'tok_1',
      'cancelled',
      expect.anything(),
    );
    expect(h.alerts).toEqual([
      expect.objectContaining({ kind: 'late_payment_needs_review' }),
    ]);
  });

  it('ledger već pokriva iznos — cancelled bez novog Refund HTTP-a', async () => {
    h.getPaymentIntentByOrderId.mockResolvedValue(intent());
    h.claimSaferpayRefundOperation.mockResolvedValue({
      claimed: false,
      reason: 'already_fully_refunded',
      availableCents: 0,
    });

    const { syncSaferpayPayment } = await import('./payment.service');
    await expect(syncSaferpayPayment('ord_1')).resolves.toBe('cancelled');

    expect(refundPaths()).toHaveLength(0);
    expect(h.markSaferpayRefundHttpStarted).not.toHaveBeenCalled();
    expect(h.updatePaymentIntentStatus).toHaveBeenCalledWith(
      'tok_1',
      'cancelled',
      expect.objectContaining({ late_payment_action: 'refund_capture' }),
    );
  });

  it('timeout ostavlja uncertain i ne označava povrat gotovim', async () => {
    h.getPaymentIntentByOrderId.mockResolvedValue(intent());
    h.saferpayRequest.mockRejectedValue(new Error('fetch failed: timeout'));

    const { syncSaferpayPayment } = await import('./payment.service');
    await expect(syncSaferpayPayment('ord_1')).rejects.toMatchObject({
      code: 'uncertain_outcome',
    });

    expect(h.saferpayRequest).toHaveBeenCalledTimes(1);
    expect(h.annotateSaferpayRefundUncertain).toHaveBeenCalledWith(
      expect.objectContaining({
        lastError: expect.stringContaining('saferpay_uncertain'),
      }),
    );
    expect(h.failSaferpayRefundOperation).not.toHaveBeenCalled();
    expect(h.completeSaferpayRefundOperation).not.toHaveBeenCalled();
    expect(h.updatePaymentIntentStatus).not.toHaveBeenCalled();
  });

  it('capture koji lokalno još nije succeeded: succeeded zapis prije claima, pa Refund', async () => {
    h.getPaymentIntentByOrderId.mockResolvedValue(
      intent({
        status: 'processing',
        metadata: { order_id: 'ord_1', saferpay_token: 'tok_1' },
      }),
    );

    const { syncSaferpayPayment } = await import('./payment.service');
    await expect(syncSaferpayPayment('ord_1')).resolves.toBe('cancelled');

    expect(h.updatePaymentIntentStatus.mock.invocationCallOrder[0]).toBeLessThan(
      h.claimSaferpayRefundOperation.mock.invocationCallOrder[0],
    );
    expect(h.claimSaferpayRefundOperation.mock.invocationCallOrder[0]).toBeLessThan(
      h.saferpayRequest.mock.invocationCallOrder[1],
    );
    expect(h.updatePaymentIntentStatus).toHaveBeenNthCalledWith(
      1,
      'tok_1',
      'succeeded',
      expect.objectContaining({
        late_capture_recorded_for_refund_claim: true,
        late_payment_reason: 'booking_released',
        saferpay_capture_id: 'cap_1',
        saferpay_transaction_id: 'tx_1',
      }),
    );
    expect(h.recheckAvailabilityBeforeBookingConfirm).not.toHaveBeenCalled();
    expect(h.queueMyRentSyncAfterPayment).not.toHaveBeenCalled();
    expect(refundPaths()).toHaveLength(1);
  });

  it('nedovršeni late claim ne potvrđuje booking niti zove MyRent', async () => {
    h.getPaymentIntentByOrderId.mockResolvedValue(
      intent({
        metadata: {
          order_id: 'ord_1',
          saferpay_transaction_id: 'tx_1',
          saferpay_capture_id: 'cap_1',
          late_capture_recorded_for_refund_claim: true,
          late_payment_reason: 'already_paid_other',
        },
      }),
    );

    const { syncSaferpayPayment } = await import('./payment.service');
    await expect(syncSaferpayPayment('ord_1')).resolves.toBe('cancelled');

    expect(h.recheckAvailabilityBeforeBookingConfirm).not.toHaveBeenCalled();
    expect(h.queueMyRentSyncAfterPayment).not.toHaveBeenCalled();
    expect(h.claimSaferpayRefundOperation).toHaveBeenCalledWith(
      expect.objectContaining({ amountCents: 2100, captureId: 'cap_1' }),
    );
    expect(h.updatePaymentIntentStatus).toHaveBeenCalledWith(
      'tok_1',
      'cancelled',
      expect.objectContaining({
        late_payment_action: 'refund_capture',
        late_payment_reason: 'already_paid_other',
      }),
    );
  });

  it('void autorizacije ide na Cancel, bez refund claima', async () => {
    h.getPaymentIntentByOrderId.mockResolvedValue(
      intent({
        status: 'processing',
        metadata: { order_id: 'ord_1', saferpay_token: 'tok_1' },
      }),
    );
    h.saferpayRequest.mockImplementation(async (path: string) => {
      if (path.includes('Assert')) {
        return { Transaction: { Id: 'tx_1', Status: 'AUTHORIZED' } };
      }
      if (path.includes('Cancel')) return { TransactionId: 'tx_1' };
      throw new Error(`unexpected saferpay path ${path}`);
    });

    const { syncSaferpayPayment } = await import('./payment.service');
    await expect(syncSaferpayPayment('ord_1')).resolves.toBe('cancelled');

    expect(h.claimSaferpayRefundOperation).not.toHaveBeenCalled();
    expect(refundPaths()).toHaveLength(0);
    expect(h.saferpayRequest).toHaveBeenCalledWith(
      '/Payment/v1/Transaction/Cancel',
      { TransactionReference: { TransactionId: 'tx_1' } },
    );
  });
});

describe('issueRefund ne ponavlja zatvoreni late refund', () => {
  beforeEach(() => {
    h.alerts.length = 0;
    vi.clearAllMocks();
    h.getTransactionsByPaymentIntentId.mockResolvedValue([]);
  });

  it('late_payment_action=refund_capture → bez claima i bez HTTP-a', async () => {
    h.intent = intent({
      metadata: {
        saferpay_capture_id: 'cap_1',
        late_payment_action: 'refund_capture',
      },
    });

    const { issueRefund } = await import('./payment.service');
    await expect(
      issueRefund({ paymentIntentDbId: 'pi_1', amountCents: 2100 }),
    ).resolves.toMatchObject({
      alreadyRefunded: true,
      providerRefundId: 'late_capture_already_refunded',
      status: 'already_refunded',
    });
    expect(h.claimSaferpayRefundOperation).not.toHaveBeenCalled();
    expect(h.saferpayRequest).not.toHaveBeenCalled();
    expect(h.queueMyRentRefundSyncAfterSaferpay).not.toHaveBeenCalled();
  });
});
