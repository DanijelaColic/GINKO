/**
 * Admin PATCH: gate isključen ostavlja postojeći otkaz.
 * Gate uključen + live rent ne oslobađa termin i ne zove refund.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const bookingId = '11111111-1111-4111-8111-111111111111';

const h = vi.hoisted(() => ({
  sync: null as {
    status: string;
    myrentRentId: string | null;
    myrentRentGuid: string | null;
  } | null,
  ensure: vi.fn(),
  updates: [] as Array<Record<string, unknown>>,
  refund: vi.fn(),
  paymentSync: vi.fn(),
  refundSync: vi.fn(),
}));

vi.mock('@/lib/admin-auth', () => ({
  isAdminAuthenticatedFromRequest: vi.fn(async () => true),
}));

vi.mock('@/lib/supabase', () => ({
  createServerSupabaseClient: () => ({
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: { id: bookingId, status: 'confirmed' },
            error: null,
          }),
          single: async () => ({
            data: {
              id: bookingId,
              status: 'confirmed',
              room_slug: 'ginko-1',
              check_in: '2027-04-01',
              check_out: '2027-04-04',
              deposit_paid: true,
            },
            error: null,
          }),
        }),
      }),
      update: (patch: Record<string, unknown>) => {
        h.updates.push(patch);
        return {
          eq: () => ({
            select: () => ({
              single: async () => ({
                data: { id: bookingId, status: 'cancelled' },
                error: null,
              }),
            }),
          }),
        };
      },
    }),
  }),
}));

vi.mock('@/modules/myrent/myrent.sync-store', () => ({
  getMyRentSyncStore: () => ({
    get: async () => h.sync,
  }),
}));

vi.mock('@/modules/myrent/myrent.outbound-cancel', () => ({
  ensureMyRentOutboundCancel: (...args: unknown[]) => h.ensure(...args),
}));

vi.mock('@/modules/payments/payment.service', () => ({
  issueRefund: (...args: unknown[]) => h.refund(...args),
}));

vi.mock('@/modules/myrent/myrent.payment-sync', () => ({
  ensureMyRentDepositPaymentSync: (...args: unknown[]) => h.paymentSync(...args),
}));

vi.mock('@/modules/myrent/myrent.payment-refund-sync', () => ({
  ensureMyRentDepositRefundSync: (...args: unknown[]) => h.refundSync(...args),
  queueMyRentRefundSyncAfterSaferpay: (...args: unknown[]) => h.refundSync(...args),
}));

import { PATCH } from './[id]/route';

function cancelRequest(body: Record<string, unknown>) {
  return new NextRequest(`http://localhost/api/admin/bookings/${bookingId}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('admin outbound cancel gate', () => {
  beforeEach(() => {
    h.sync = {
      status: 'live_ok',
      myrentRentId: '9991111',
      myrentRentGuid: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
    };
    h.ensure.mockReset();
    h.updates.length = 0;
    h.refund.mockReset();
    h.paymentSync.mockReset();
    h.refundSync.mockReset();
    vi.stubEnv('MYRENT_OUTBOUND_CANCEL_ENABLED', '');
    delete process.env.MYRENT_OUTBOUND_CANCEL_ENABLED;
  });

  it('gate isključen: postojeći update, bez 409 i bez outbound ensure', async () => {
    const response = await PATCH(cancelRequest({ status: 'cancelled' }), {
      params: Promise.resolve({ id: bookingId }),
    });
    expect(response.status).toBe(200);
    expect(h.ensure).not.toHaveBeenCalled();
    expect(h.updates).toEqual([{ status: 'cancelled' }]);
    expect(h.refund).not.toHaveBeenCalled();
    expect(h.paymentSync).not.toHaveBeenCalled();
    expect(h.refundSync).not.toHaveBeenCalled();
  });

  it('gate isključen skida confirm polje prije updatea', async () => {
    const response = await PATCH(
      cancelRequest({
        status: 'cancelled',
        confirmOutboundMyRentCancel: 'I_CONFIRM_GINKO_AND_MYRENT_CANCEL',
      }),
      { params: Promise.resolve({ id: bookingId }) },
    );
    expect(response.status).toBe(200);
    expect(h.updates).toEqual([{ status: 'cancelled' }]);
    expect(h.ensure).not.toHaveBeenCalled();
  });

  it('gate uključen + live rent bez potvrde: 409, Ginko update se ne šalje', async () => {
    vi.stubEnv('MYRENT_OUTBOUND_CANCEL_ENABLED', 'true');
    h.ensure.mockResolvedValue({
      ginkoCancelled: false,
      record: {
        status: 'pending',
        holdAvailability: true,
        myrentRentId: '9991111',
        error: 'admin_confirm_required',
      },
      adminAlert: {
        message:
          'Za otkazivanje sinkronizirane rezervacije potrebna je eksplicitna potvrda (Ginko + MyRent). Termin nije oslobođen.',
      },
    });

    const response = await PATCH(cancelRequest({ status: 'cancelled' }), {
      params: Promise.resolve({ id: bookingId }),
    });
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      code: 'myrent_outbound_cancel_unconfirmed',
    });
    expect(h.ensure).toHaveBeenCalledTimes(1);
    expect(h.updates).toHaveLength(0);
    expect(h.refund).not.toHaveBeenCalled();
    expect(h.paymentSync).not.toHaveBeenCalled();
    expect(h.refundSync).not.toHaveBeenCalled();
  });

  it('gate uključen bez live renta ide starim updateom', async () => {
    vi.stubEnv('MYRENT_OUTBOUND_CANCEL_ENABLED', 'true');
    h.sync = { status: 'failed', myrentRentId: null, myrentRentGuid: null };
    const response = await PATCH(cancelRequest({ status: 'cancelled' }), {
      params: Promise.resolve({ id: bookingId }),
    });
    expect(response.status).toBe(200);
    expect(h.ensure).not.toHaveBeenCalled();
    expect(h.updates).toEqual([{ status: 'cancelled' }]);
  });
});

describe('admin UI ne mijenja otkaz dok je gate isključen', () => {
  it('gumb i dalje šalje samo status=cancelled', () => {
    const ui = readFileSync(
      resolve(__dirname, '../../../../components/admin/AdminBookings.tsx'),
      'utf8',
    );
    expect(ui).toContain("updateBooking(booking.id, { status: 'cancelled' })");
    expect(ui).not.toContain('requestCancelBooking');
    expect(ui).toContain('myrent_outbound_cancel_unconfirmed');
  });
});
