/**
 * Otkazivanje rezervacije ne zove refund/payment sync.
 * Inbound i outbound se ne zovu međusobno.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { decideInboundCancel } from './myrent.inbound-cancel';

const root = resolve(__dirname, '../../..');

const calls = vi.hoisted(() => ({
  refund: vi.fn(),
  paymentSync: vi.fn(),
  refundSync: vi.fn(),
  inboundRun: vi.fn(),
  active: 'N' as 'Y' | 'N',
}));

vi.mock('@/lib/vercel-env', () => ({
  isVercelPreviewEnv: () => false,
}));

vi.mock('./myrent.client', () => ({
  myrentRequest: vi.fn(async () => ({
    id: '9991111',
    note: 'Ginko booking: 33333333-3333-3333-3333-333333333333',
    active: 'Y',
  })),
}));

vi.mock('@/modules/payments/payment.service', () => ({
  issueRefund: (...args: unknown[]) => calls.refund(...args),
}));

vi.mock('./myrent.payment-sync', () => ({
  ensureMyRentDepositPaymentSync: (...args: unknown[]) =>
    calls.paymentSync(...args),
}));

vi.mock('./myrent.payment-refund-sync', () => ({
  ensureMyRentDepositRefundSync: (...args: unknown[]) =>
    calls.refundSync(...args),
  queueMyRentRefundSyncAfterSaferpay: (...args: unknown[]) =>
    calls.refundSync(...args),
}));

vi.mock('./myrent.inbound-cancel', async () => {
  const actual = await vi.importActual<typeof import('./myrent.inbound-cancel')>(
    './myrent.inbound-cancel',
  );
  return {
    ...actual,
    runMyRentInboundCancelSync: (...args: unknown[]) => calls.inboundRun(...args),
    fetchMyRentRentActiveStatus: async () => calls.active,
  };
});

vi.mock('@/lib/supabase', () => {
  const bookings = new Map<
    string,
    { id: string; status: string; deposit_paid: boolean }
  >();
  return {
    createServerSupabaseClient: () => ({
      from: (table: string) => {
        if (table === 'bookings') {
          return {
            select: () => ({
              eq: (_c: string, id: string) => ({
                maybeSingle: async () => ({
                  data: bookings.get(id) ?? null,
                  error: null,
                }),
              }),
            }),
            update: (patch: { status: string }) => ({
              eq: (_c: string, id: string) => ({
                in: () => ({
                  select: () => ({
                    maybeSingle: async () => {
                      const row = bookings.get(id);
                      if (!row || !['pending', 'confirmed'].includes(row.status)) {
                        return { data: null, error: null };
                      }
                      row.status = patch.status;
                      return { data: { id }, error: null };
                    },
                  }),
                }),
              }),
            }),
          };
        }
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                not: async () => ({
                  data: [
                    {
                      booking_id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
                      status: 'live_ok',
                      myrent_rent_id: '42',
                      myrent_rent_guid: 'guid-42',
                      confirmed_live_sync: true,
                      bookings: {
                        id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
                        status: 'cancelled',
                        deposit_paid: true,
                        check_in: '2027-06-01',
                        check_out: '2027-06-04',
                      },
                    },
                  ],
                  error: null,
                }),
              }),
            }),
          }),
        };
      },
      __bookings: bookings,
    }),
  };
});

import { createServerSupabaseClient } from '@/lib/supabase';
import { ensureMyRentOutboundCancel } from './myrent.outbound-cancel';
import { MYRENT_OUTBOUND_CANCEL_ADMIN_CONFIRM } from './myrent.outbound-cancel.types';
import {
  createMemoryMyRentOutboundCancelStore,
  setMyRentOutboundCancelStoreForTests,
} from './myrent.outbound-cancel-store';
import {
  createMemoryMyRentSyncStore,
  setMyRentSyncStoreForTests,
} from './myrent.sync-store';
import { scanCancelledBookingsNeedingOutboundCancel } from './myrent.outbound-cancel-reconcile';
import * as transport from './myrent.outbound-cancel-transport';

describe('outbound cancel odvojen od novca i inbound synca', () => {
  const bookingId = '33333333-3333-3333-3333-333333333333';

  beforeEach(async () => {
    calls.refund.mockReset();
    calls.paymentSync.mockReset();
    calls.refundSync.mockReset();
    calls.inboundRun.mockReset();
    calls.active = 'Y';
    process.env.MYRENT_OUTBOUND_CANCEL_ENABLED = 'true';
    delete process.env.MYRENT_OUTBOUND_CANCEL_METHOD;
    setMyRentOutboundCancelStoreForTests(createMemoryMyRentOutboundCancelStore());
    const sync = createMemoryMyRentSyncStore();
    setMyRentSyncStoreForTests(sync);
    const sb = createServerSupabaseClient() as unknown as {
      __bookings: Map<string, { id: string; status: string; deposit_paid: boolean }>;
    };
    sb.__bookings.set(bookingId, {
      id: bookingId,
      status: 'confirmed',
      deposit_paid: true,
    });
    await sync.save({
      bookingId,
      status: 'live_ok',
      myrentRentId: '9991111',
      myrentRentGuid: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
      error: null,
      payloadErpId: `ginko:${bookingId}`,
      objectId: 1,
      attemptedAt: new Date().toISOString(),
      confirmedLiveSync: true,
    });
  });

  it('ensure ne zove refund, payment sync ni inbound cancel', async () => {
    const http = vi.spyOn(transport, 'transportMyRentOutboundCancel');
    const result = await ensureMyRentOutboundCancel({
      bookingId,
      adminConfirm: MYRENT_OUTBOUND_CANCEL_ADMIN_CONFIRM,
    });
    expect(result.ginkoCancelled).toBe(false);
    expect(calls.refund).not.toHaveBeenCalled();
    expect(calls.paymentSync).not.toHaveBeenCalled();
    expect(calls.refundSync).not.toHaveBeenCalled();
    expect(calls.inboundRun).not.toHaveBeenCalled();
    expect(http).toHaveBeenCalled();
    http.mockRestore();
  });

  it('izvornici se ne uvoze unakrsno i ne spominju payment_add / issueRefund', () => {
    const outbound = readFileSync(
      resolve(root, 'src/modules/myrent/myrent.outbound-cancel.ts'),
      'utf8',
    );
    const inbound = readFileSync(
      resolve(root, 'src/modules/myrent/myrent.inbound-cancel.ts'),
      'utf8',
    );
    const transportSrc = readFileSync(
      resolve(root, 'src/modules/myrent/myrent.outbound-cancel-transport.ts'),
      'utf8',
    );
    const route = readFileSync(
      resolve(root, 'src/app/api/admin/bookings/[id]/route.ts'),
      'utf8',
    );
    expect(outbound).not.toMatch(/runMyRentInboundCancelSync/);
    expect(outbound).not.toMatch(/issueRefund|ensureMyRentDepositPaymentSync|payment_add/);
    expect(inbound).not.toMatch(/ensureMyRentOutboundCancel|outbound-cancel/);
    expect(transportSrc).toMatch(/\/user\/rent_save/);
    expect(transportSrc).toMatch(/active:\s*'N'/);
    expect(transportSrc).not.toMatch(/issueRefund|payment_add|Saferpay/);
    expect(route).not.toMatch(/issueRefund|ensureMyRentDeposit/);
  });

  it('inbound već otkazan booking ne pokreće novi cancel', () => {
    expect(
      decideInboundCancel({
        bookingStatus: 'cancelled',
        active: 'N',
        seenActiveAt: '2026-12-01T00:00:00.000Z',
      }),
    ).toBe('skip_already_cancelled');
  });

  it('skener ne traži outbound kad je MyRent već inactive', async () => {
    calls.active = 'N';
    const items = await scanCancelledBookingsNeedingOutboundCancel();
    expect(items).toHaveLength(1);
    expect(items[0]?.needsOutboundCancel).toBe(false);
    expect(items[0]?.notes).toContain('myrent_already_inactive');
    expect(calls.inboundRun).not.toHaveBeenCalled();
    expect(calls.refund).not.toHaveBeenCalled();
  });
});
