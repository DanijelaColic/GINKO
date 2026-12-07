import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({
  intents: [] as Array<Record<string, unknown>>,
  txs: [] as Array<Record<string, unknown>>,
  refunds: [] as Array<Record<string, unknown>>,
}));

function query(rows: Array<Record<string, unknown>>) {
  const filters: Array<[string, unknown]> = [];
  const builder = {
    eq(column: string, value: unknown) {
      filters.push([column, value]);
      return builder;
    },
    order() {
      return builder;
    },
    then(
      resolve: (value: { data: Array<Record<string, unknown>>; error: null }) => void,
      reject?: (reason: unknown) => void,
    ) {
      const data = rows.filter((row) =>
        filters.every(([column, value]) => row[column] === value || column === 'booking_id'),
      );
      return Promise.resolve({ data, error: null as null }).then(resolve, reject);
    },
  };
  return builder;
}

vi.mock('@/lib/supabase', () => ({
  createServerSupabaseClient: () => ({
    from: (table: string) => ({
      select: () =>
        query(
          table === 'payment_intents'
            ? db.intents
            : table === 'payment_transactions'
              ? db.txs
              : db.refunds,
        ),
    }),
  }),
}));

import { getBookingCaptureSettlement } from './payment.repository';

describe('getBookingCaptureSettlement', () => {
  beforeEach(() => {
    db.intents = [
      {
        id: 'intent-1',
        amount: 5000,
        created_at: '2026-12-01T00:00:00Z',
        metadata: { saferpay_status: 'CAPTURED' },
      },
    ];
    db.txs = [
      {
        payment_intent_id: 'intent-1',
        type: 'charge',
        amount: 6050,
        status: 'succeeded',
        provider_transaction_id: 'cap_1',
      },
    ];
    db.refunds = [];
  });

  it('koristi charge, ne planirani iznos intenta', async () => {
    await expect(getBookingCaptureSettlement('booking-1')).resolves.toEqual({
      captured: true,
      capturedCents: 6050,
      refundedCents: 0,
      netCents: 6050,
    });
  });

  it('puni povrat daje nulu i ne ostavlja planirani depozit', async () => {
    db.refunds = [
      {
        payment_intent_id: 'intent-1',
        amount_cents: 6050,
        provider_refund_id: 'ref_1',
        status: 'succeeded',
      },
    ];
    await expect(getBookingCaptureSettlement('booking-1')).resolves.toMatchObject({
      captured: true,
      netCents: 0,
    });
  });

  it('AUTHORIZED nije CAPTURED', async () => {
    db.intents[0].metadata = { saferpay_status: 'AUTHORIZED' };
    await expect(getBookingCaptureSettlement('booking-1')).resolves.toEqual({
      captured: false,
      capturedCents: 0,
      refundedCents: 0,
      netCents: 0,
    });
  });
});
