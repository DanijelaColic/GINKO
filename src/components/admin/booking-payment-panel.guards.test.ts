import { describe, expect, it, vi } from 'vitest';
import {
  PAYMENT_ACTION_BUTTON_TYPE,
  formatRefundOutcomeMessage,
  isRefundActionBlocked,
  preventRefundAmountFormSubmit,
  stopPaymentActionEvent,
} from './booking-payment-panel.guards';

describe('booking-payment-panel guards', () => {
  it('akcijski gumbi su type=button (ne submit)', () => {
    expect(PAYMENT_ACTION_BUTTON_TYPE).toBe('button');
  });

  it('Enter u polju iznosa ne smije submitati formu', () => {
    const preventDefault = vi.fn();
    const stopPropagation = vi.fn();
    preventRefundAmountFormSubmit({
      key: 'Enter',
      preventDefault,
      stopPropagation,
    });
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(stopPropagation).toHaveBeenCalledOnce();

    preventDefault.mockClear();
    preventRefundAmountFormSubmit({ key: 'a', preventDefault });
    expect(preventDefault).not.toHaveBeenCalled();
  });

  it('Povrat / Potvrdi / Odustani stopiraju form submit', () => {
    const e = { preventDefault: vi.fn(), stopPropagation: vi.fn() };
    stopPaymentActionEvent(e);
    expect(e.preventDefault).toHaveBeenCalledOnce();
    expect(e.stopPropagation).toHaveBeenCalledOnce();
  });

  it('tijekom obrade blokira višestruki klik', () => {
    expect(isRefundActionBlocked(true, null)).toBe(true);
    expect(isRefundActionBlocked(false, 'op-1')).toBe(true);
    expect(isRefundActionBlocked(false, null)).toBe(false);
  });

  it('formatira uspjeh / neuspjeh / neizvjesnost', () => {
    expect(
      formatRefundOutcomeMessage({
        ok: true,
        amountCents: 2100,
        providerRefundId: 'ref_1',
      }),
    ).toMatchObject({ phase: 'success' });

    expect(
      formatRefundOutcomeMessage({
        ok: false,
        code: 'uncertain_outcome',
        error: 'Nejasno',
      }),
    ).toMatchObject({ phase: 'uncertain', message: 'Nejasno' });

    expect(
      formatRefundOutcomeMessage({ ok: false, error: 'Odbijeno' }),
    ).toMatchObject({ phase: 'failed', message: 'Odbijeno' });
  });

  it('simulacija: Potvrdi poziva refund API jednom, nikad PATCH bookings', async () => {
    const calls: Array<{ url: string; method?: string }> = [];
    let resolveRefund!: () => void;
    const refundGate = new Promise<void>((r) => {
      resolveRefund = r;
    });

    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method });
      if (url.includes('/refund')) await refundGate;
      return {
        ok: true,
        json: async () => ({
          ok: true,
          amountCents: 2100,
          providerRefundId: 'ref_once',
        }),
      };
    });

    let refunding = false;
    let inFlight: string | null = null;

    async function confirmRefundOnce() {
      if (isRefundActionBlocked(refunding, inFlight)) return;
      refunding = true;
      inFlight = 'op-fixed';
      await fetchMock('/api/admin/payments/refund', {
        method: 'POST',
        body: JSON.stringify({ operationId: inFlight }),
      });
      // Uncertain path would keep inFlight; success clears it.
      refunding = false;
      inFlight = null;
    }

    const first = confirmRefundOnce();
    // Drugi klik dok je prvi u tijeku — mora biti no-op
    await confirmRefundOnce();
    resolveRefund();
    await first;

    const refundCalls = calls.filter((c) =>
      c.url.includes('/api/admin/payments/refund'),
    );
    const patchCalls = calls.filter((c) =>
      c.url.includes('/api/admin/bookings/'),
    );
    expect(refundCalls).toHaveLength(1);
    expect(patchCalls).toHaveLength(0);
  });
});

