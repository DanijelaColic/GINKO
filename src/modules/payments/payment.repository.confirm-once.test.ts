import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  row: { id: 'booking-1' } as { id: string } | null,
  eqs: [] as Array<[string, unknown]>,
}));

vi.mock('@/lib/supabase', () => ({
  createServerSupabaseClient: () => ({
    from: () => ({
      update: () => ({
        eq: (column: string, value: unknown) => {
          h.eqs.push([column, value]);
          return {
            eq: (column2: string, value2: unknown) => {
              h.eqs.push([column2, value2]);
              return {
                select: () => ({
                  maybeSingle: async () => ({ data: h.row, error: null }),
                }),
              };
            },
          };
        },
      }),
    }),
  }),
}));

import { updateBookingPaymentState } from './payment.repository';

describe('confirmIfPending šalje mail samo jednom', () => {
  beforeEach(() => {
    h.row = { id: 'booking-1' };
    h.eqs = [];
  });

  it('prvi pending→confirmed prolazi, ponovljeni callback ne', async () => {
    const first = await updateBookingPaymentState('booking-1', {
      confirmIfPending: true,
      depositPaid: true,
    });
    h.row = null;
    const second = await updateBookingPaymentState('booking-1', {
      confirmIfPending: true,
      depositPaid: true,
    });

    expect(first).toEqual({ confirmed: true });
    expect(second).toEqual({ confirmed: false });
    expect(h.eqs).toContainEqual(['status', 'pending']);
  });
});
