import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ensureMyRentOutboundCancel,
  shouldHoldAvailabilityForOutbound,
  verifyOutboundCancelRentIdentity,
} from './myrent.outbound-cancel';
import {
  MYRENT_OUTBOUND_CANCEL_PROTECTED_RENT_IDS,
  explainMyRentOutboundCancelBlocked,
  isMyRentOutboundCancelLiveAllowedForBooking,
  isProtectedMyRentRentId,
} from './myrent.outbound-cancel-config';
import {
  createMemoryMyRentOutboundCancelStore,
  setMyRentOutboundCancelStoreForTests,
} from './myrent.outbound-cancel-store';
import { MYRENT_OUTBOUND_CANCEL_ADMIN_CONFIRM } from './myrent.outbound-cancel.types';
import * as transport from './myrent.outbound-cancel-transport';
import { executeLiveMyRentOutboundCancel } from './myrent.outbound-cancel-transport';
import * as cancelConfig from './myrent.outbound-cancel-config';
import * as inbound from './myrent.inbound-cancel';
import * as client from './myrent.client';
import * as writeTransport from './myrent.write-transport';
import {
  createMemoryMyRentSyncStore,
  setMyRentSyncStoreForTests,
} from './myrent.sync-store';

vi.mock('@/lib/vercel-env', () => ({
  isVercelPreviewEnv: () => false,
}));

vi.mock('@/lib/supabase', () => {
  const bookings = new Map<
    string,
    { id: string; status: string; deposit_paid: boolean }
  >();
  return {
    createServerSupabaseClient: () => ({
      from: (table: string) => {
        if (table !== 'bookings') {
          throw new Error(`unexpected table ${table}`);
        }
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
      },
      __bookings: bookings,
    }),
  };
});

import { createServerSupabaseClient } from '@/lib/supabase';

function seedBooking(
  id: string,
  status: string = 'confirmed',
  depositPaid = true,
) {
  const sb = createServerSupabaseClient() as unknown as {
    __bookings: Map<string, { id: string; status: string; deposit_paid: boolean }>;
  };
  sb.__bookings.set(id, { id, status, deposit_paid: depositPaid });
}

describe('outbound cancel config / guards', () => {
  const env = { ...process.env };
  afterEach(() => {
    process.env = { ...env };
  });

  it('default live nije dozvoljen; metoda unconfirmed', () => {
    delete process.env.MYRENT_OUTBOUND_CANCEL_ENABLED;
    delete process.env.MYRENT_OUTBOUND_CANCEL_METHOD;
    expect(isMyRentOutboundCancelLiveAllowedForBooking('x')).toBe(false);
    expect(explainMyRentOutboundCancelBlocked('x')).toBe('disabled');
    process.env.MYRENT_OUTBOUND_CANCEL_ENABLED = 'true';
    expect(explainMyRentOutboundCancelBlocked('x')).toBe('method_unconfirmed');
  });

  it('štićeni rent ID-evi', () => {
    expect(isProtectedMyRentRentId('2525194')).toBe(true);
    expect(isProtectedMyRentRentId('2522887')).toBe(true);
    expect(MYRENT_OUTBOUND_CANCEL_PROTECTED_RENT_IDS.has('2525194')).toBe(true);
  });

  it('hold availability dok nije live_ok', () => {
    expect(
      shouldHoldAvailabilityForOutbound({
        status: 'uncertain',
        holdAvailability: true,
        myrentCancelConfirmed: false,
      }),
    ).toBe(true);
    expect(
      shouldHoldAvailabilityForOutbound({
        status: 'live_ok',
        holdAvailability: false,
        myrentCancelConfirmed: true,
      }),
    ).toBe(false);
  });
});

describe('outbound cancel store claim / parallel', () => {
  beforeEach(() => {
    setMyRentOutboundCancelStoreForTests(createMemoryMyRentOutboundCancelStore());
  });
  afterEach(() => {
    setMyRentOutboundCancelStoreForTests(null);
  });

  it('paralelni claim: samo jedan claimed', async () => {
    const store = createMemoryMyRentOutboundCancelStore();
    setMyRentOutboundCancelStoreForTests(store);
    const input = {
      bookingId: '11111111-1111-1111-1111-111111111111',
      myrentRentId: '9990001',
      myrentRentGuid: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
    };
    const [a, b, c] = await Promise.all([
      store.claimAttempt(input),
      store.claimAttempt(input),
      store.claimAttempt(input),
    ]);
    const claimed = [a, b, c].filter((r) => r.claimed);
    expect(claimed).toHaveLength(1);
    expect([a, b, c].filter((r) => r.reason === 'already_claimed').length).toBe(2);
  });

  it('uncertain se ne demotira na pending', async () => {
    const store = createMemoryMyRentOutboundCancelStore();
    setMyRentOutboundCancelStoreForTests(store);
    const id = '22222222-2222-2222-2222-222222222222';
    await store.claimAttempt({
      bookingId: id,
      myrentRentId: '1',
      myrentRentGuid: 'g',
    });
    await expect(
      store.transition({
        bookingId: id,
        status: 'pending',
        myrentRentId: '1',
        myrentRentGuid: 'g',
        error: null,
        attemptCount: 1,
        attemptedAt: new Date().toISOString(),
        myrentCancelConfirmed: false,
        holdAvailability: true,
      }),
    ).rejects.toThrow(/illegal_outbound_cancel_transition/);
  });
});

describe('ensureMyRentOutboundCancel orchestration', () => {
  const bookingId = '33333333-3333-3333-3333-333333333333';
  const rentId = '9991111';
  const rentGuid = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';

  beforeEach(async () => {
    process.env.MYRENT_OUTBOUND_CANCEL_ENABLED = 'true';
    delete process.env.MYRENT_OUTBOUND_CANCEL_METHOD;
    setMyRentOutboundCancelStoreForTests(createMemoryMyRentOutboundCancelStore());
    const sync = createMemoryMyRentSyncStore();
    setMyRentSyncStoreForTests(sync);
    seedBooking(bookingId, 'confirmed', true);
    await sync.save({
      bookingId,
      status: 'live_ok',
      myrentRentId: rentId,
      myrentRentGuid: rentGuid,
      error: null,
      payloadErpId: `ginko:${bookingId}`,
      objectId: 1,
      attemptedAt: new Date().toISOString(),
      confirmedLiveSync: true,
    });
    vi.spyOn(inbound, 'fetchMyRentRentActiveStatus').mockResolvedValue('Y');
    vi.spyOn(client, 'myrentRequest').mockResolvedValue({
      id: rentId,
      note: `Ginko booking: ${bookingId}`,
      active: 'Y',
    });
  });

  afterEach(() => {
    setMyRentOutboundCancelStoreForTests(null);
    setMyRentSyncStoreForTests(null);
    vi.restoreAllMocks();
    delete process.env.MYRENT_OUTBOUND_CANCEL_ENABLED;
    delete process.env.MYRENT_OUTBOUND_CANCEL_METHOD;
  });

  it('feature isključen: ensure ne otkazuje Ginko i ne zove transport', async () => {
    process.env.MYRENT_OUTBOUND_CANCEL_ENABLED = 'false';
    const spy = vi.spyOn(transport, 'transportMyRentOutboundCancel');
    const result = await ensureMyRentOutboundCancel({
      bookingId,
      adminConfirm: MYRENT_OUTBOUND_CANCEL_ADMIN_CONFIRM,
    });
    expect(result.ginkoCancelled).toBe(false);
    expect(result.record.status).toBe('skipped_disabled');
    expect(result.record.holdAvailability).toBe(true);
    expect(spy).not.toHaveBeenCalled();
  });

  it('rent_del u envu i dalje ne šalje HTTP', async () => {
    process.env.MYRENT_OUTBOUND_CANCEL_METHOD = 'rent_del';
    process.env.MYRENT_OUTBOUND_CANCEL_ENABLED = 'true';
    const http = vi.spyOn(client, 'myrentRequest');
    const live = await executeLiveMyRentOutboundCancel({
      bookingId,
      myrentRentId: rentId,
      myrentRentGuid: rentGuid,
      objectId: 22437,
    });
    expect(live.requestNotSent).toBe(true);
    expect(live.confirmedLiveCancel).toBe(false);
    expect(http).not.toHaveBeenCalled();
  });

  it('DRY-RUN: method_unconfirmed, bez HTTP-a, Ginko nije cancelled', async () => {
    const spy = vi.spyOn(transport, 'transportMyRentOutboundCancel');
    const result = await ensureMyRentOutboundCancel({
      bookingId,
      dryRun: true,
    });
    expect(result.dryRun).toBe(true);
    expect(result.ginkoCancelled).toBe(false);
    expect(result.record.status).toBe('skipped_method_unconfirmed');
    expect(spy).not.toHaveBeenCalled();
  });

  it('bez admin confirma ne otkazuje Ginko', async () => {
    const result = await ensureMyRentOutboundCancel({ bookingId });
    expect(result.ginkoCancelled).toBe(false);
    expect(result.record.status).toBe('pending');
    expect(result.adminAlert?.type).toBe('myrent_outbound_cancel_unconfirmed');
  });

  it('uspješan put: claim + confirmed transport → live_ok + Ginko cancelled', async () => {
    vi.spyOn(transport, 'transportMyRentOutboundCancel').mockResolvedValue({
      ok: true,
      mode: 'live',
      error: null,
      confirmedLiveCancel: true,
      uncertain: false,
    });
    process.env.MYRENT_OUTBOUND_CANCEL_METHOD = 'rent_save_active_n';

    const result = await ensureMyRentOutboundCancel({
      bookingId,
      adminConfirm: MYRENT_OUTBOUND_CANCEL_ADMIN_CONFIRM,
    });
    expect(result.record.status).toBe('live_ok');
    expect(result.record.myrentCancelConfirmed).toBe(true);
    expect(result.ginkoCancelled).toBe(true);
    expect(result.adminAlert).toBeNull();
    const sb = createServerSupabaseClient() as unknown as {
      __bookings: Map<string, { id: string; status: string; deposit_paid: boolean }>;
    };
    expect(sb.__bookings.get(bookingId)?.deposit_paid).toBe(true);
  });

  it('već active=N → skipped_already_inactive, Ginko cancelled, bez transporta', async () => {
    process.env.MYRENT_OUTBOUND_CANCEL_METHOD = 'rent_save_active_n';
    vi.spyOn(inbound, 'fetchMyRentRentActiveStatus').mockResolvedValue('N');
    const spy = vi.spyOn(transport, 'transportMyRentOutboundCancel');
    const result = await ensureMyRentOutboundCancel({
      bookingId,
      adminConfirm: MYRENT_OUTBOUND_CANCEL_ADMIN_CONFIRM,
    });
    expect(result.record.status).toBe('skipped_already_inactive');
    expect(result.ginkoCancelled).toBe(true);
    expect(result.record.holdAvailability).toBe(false);
    expect(spy).not.toHaveBeenCalled();
  });

  it('timeout / nejasan odgovor → uncertain, bez ponovnog cancel Ginko', async () => {
    process.env.MYRENT_OUTBOUND_CANCEL_METHOD = 'rent_save_active_n';
    vi.spyOn(transport, 'transportMyRentOutboundCancel').mockResolvedValue({
      ok: false,
      mode: 'live',
      error: 'timeout',
      confirmedLiveCancel: false,
      uncertain: true,
      requestNotSent: false,
    });
    const result = await ensureMyRentOutboundCancel({
      bookingId,
      adminConfirm: MYRENT_OUTBOUND_CANCEL_ADMIN_CONFIRM,
    });
    expect(result.record.status).toBe('uncertain');
    expect(result.ginkoCancelled).toBe(false);
    expect(result.record.holdAvailability).toBe(true);

    const again = await ensureMyRentOutboundCancel({
      bookingId,
      adminConfirm: MYRENT_OUTBOUND_CANCEL_ADMIN_CONFIRM,
    });
    expect(again.record.status).toBe('uncertain');
    expect(again.adminAlert?.message).toMatch(/uncertain/i);
  });

  it('method unconfirmed + confirm → skipped_method_unconfirmed, hold', async () => {
    const result = await ensureMyRentOutboundCancel({
      bookingId,
      adminConfirm: MYRENT_OUTBOUND_CANCEL_ADMIN_CONFIRM,
    });
    expect(result.record.status).toBe('skipped_method_unconfirmed');
    expect(result.ginkoCancelled).toBe(false);
    expect(result.record.holdAvailability).toBe(true);
  });

  it('zaštićeni rent → skipped_protected_rent', async () => {
    const sync = createMemoryMyRentSyncStore();
    setMyRentSyncStoreForTests(sync);
    const protectedBooking = '44444444-4444-4444-4444-444444444444';
    seedBooking(protectedBooking);
    await sync.save({
      bookingId: protectedBooking,
      status: 'live_ok',
      myrentRentId: '2525194',
      myrentRentGuid: 'cccccccc-cccc-cccc-cccc-cccccccccccc',
      error: null,
      payloadErpId: `ginko:${protectedBooking}`,
      objectId: 1,
      attemptedAt: new Date().toISOString(),
      confirmedLiveSync: true,
    });
    const result = await ensureMyRentOutboundCancel({
      bookingId: protectedBooking,
      adminConfirm: MYRENT_OUTBOUND_CANCEL_ADMIN_CONFIRM,
    });
    expect(result.record.status).toBe('skipped_protected_rent');
    expect(result.ginkoCancelled).toBe(false);
  });

  it('identity mismatch → failed, bez transporta', async () => {
    vi.spyOn(client, 'myrentRequest').mockResolvedValue({
      id: 'WRONG',
      note: 'other',
      active: 'Y',
    });
    process.env.MYRENT_OUTBOUND_CANCEL_METHOD = 'rent_save_active_n';
    const spy = vi.spyOn(transport, 'transportMyRentOutboundCancel');
    const result = await ensureMyRentOutboundCancel({
      bookingId,
      adminConfirm: MYRENT_OUTBOUND_CANCEL_ADMIN_CONFIRM,
    });
    expect(result.record.status).toBe('failed');
    expect(result.record.error).toMatch(/mismatch|rent_get/i);
    expect(spy).not.toHaveBeenCalled();
  });

  it('API fail nakon claima → uncertain, bez drugog transporta i bez refund', async () => {
    process.env.MYRENT_OUTBOUND_CANCEL_METHOD = 'rent_save_active_n';
    const spy = vi
      .spyOn(transport, 'transportMyRentOutboundCancel')
      .mockResolvedValue({
        ok: false,
        mode: 'live',
        error: 'MyRent rent_save HTTP 500',
        confirmedLiveCancel: false,
        uncertain: true,
        requestNotSent: false,
      });
    const first = await ensureMyRentOutboundCancel({
      bookingId,
      adminConfirm: MYRENT_OUTBOUND_CANCEL_ADMIN_CONFIRM,
    });
    expect(first.record.status).toBe('uncertain');
    expect(first.ginkoCancelled).toBe(false);
    expect(spy).toHaveBeenCalledTimes(1);

    const second = await ensureMyRentOutboundCancel({
      bookingId,
      adminConfirm: MYRENT_OUTBOUND_CANCEL_ADMIN_CONFIRM,
    });
    expect(second.record.status).toBe('uncertain');
    expect(spy).toHaveBeenCalledTimes(1);
  });
});

describe('executeLiveMyRentOutboundCancel rent_save active=N', () => {
  const bookingId = '66666666-6666-6666-6666-666666666666';
  const rentId = '9992222';
  const rentGuid = 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee';

  beforeEach(() => {
    process.env.MYRENT_OUTBOUND_CANCEL_ENABLED = 'true';
    process.env.MYRENT_OUTBOUND_CANCEL_METHOD = 'rent_save_active_n';
    vi.spyOn(
      cancelConfig,
      'isMyRentOutboundCancelLiveAllowedForBooking',
    ).mockReturnValue(true);
    vi.spyOn(writeTransport, 'prepareMyRentAuthForLiveWrite').mockResolvedValue();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete process.env.MYRENT_OUTBOUND_CANCEL_ENABLED;
    delete process.env.MYRENT_OUTBOUND_CANCEL_METHOD;
  });

  it('uspješan rent_save + rent_get active=N', async () => {
    const http = vi.spyOn(client, 'myrentRequest').mockImplementation(async (opts) => {
      if (opts.method === 'POST' && opts.path === '/user/rent_save') {
        expect(opts.body).toEqual({
          rent_guid: rentGuid,
          object_id: '22437',
          active: 'N',
        });
        expect(opts.allowAuthRetry).toBe(false);
        return { status: 'ok', action: 'rent_saved' };
      }
      if (opts.path === `/user/rent_get/${encodeURIComponent(rentGuid)}`) {
        return { id: rentId, active: 'N', guid: rentGuid };
      }
      throw new Error(`unexpected ${opts.method} ${opts.path}`);
    });

    const result = await executeLiveMyRentOutboundCancel({
      bookingId,
      myrentRentId: rentId,
      myrentRentGuid: rentGuid,
      objectId: 22437,
    });
    expect(result.ok).toBe(true);
    expect(result.confirmedLiveCancel).toBe(true);
    expect(result.uncertain).toBe(false);
    expect(http).toHaveBeenCalled();
    expect(
      transport.buildMyRentOutboundCancelSaveBody({
        myrentRentGuid: rentGuid,
        objectId: 22437,
      }),
    ).toEqual({
      rent_guid: rentGuid,
      object_id: '22437',
      active: 'N',
    });
  });

  it('rent_save ok ali rent_get još Y → uncertain', async () => {
    vi.spyOn(client, 'myrentRequest').mockImplementation(async (opts) => {
      if (opts.path === '/user/rent_save') return { status: 'ok' };
      return { id: rentId, active: 'Y' };
    });
    const result = await executeLiveMyRentOutboundCancel({
      bookingId,
      myrentRentId: rentId,
      myrentRentGuid: rentGuid,
      objectId: 22437,
    });
    expect(result.confirmedLiveCancel).toBe(false);
    expect(result.uncertain).toBe(true);
    expect(result.requestNotSent).toBe(false);
  });

  it('HTTP 500 na rent_save → uncertain', async () => {
    const { MyRentApiError } = await import('./myrent.client');
    vi.spyOn(client, 'myrentRequest').mockRejectedValue(
      new MyRentApiError(500, 'server_error'),
    );
    const result = await executeLiveMyRentOutboundCancel({
      bookingId,
      myrentRentId: rentId,
      myrentRentGuid: rentGuid,
      objectId: 22437,
    });
    expect(result.uncertain).toBe(true);
    expect(result.confirmedLiveCancel).toBe(false);
    expect(result.requestNotSent).toBe(false);
    expect(result.error).toMatch(/500/);
  });

  it('timeout na rent_save → uncertain, requestNotSent false', async () => {
    vi.spyOn(client, 'myrentRequest').mockRejectedValue(
      new Error('ETIMEDOUT rent_save'),
    );
    const result = await executeLiveMyRentOutboundCancel({
      bookingId,
      myrentRentId: rentId,
      myrentRentGuid: rentGuid,
      objectId: 22437,
    });
    expect(result.uncertain).toBe(true);
    expect(result.confirmedLiveCancel).toBe(false);
    expect(result.requestNotSent).toBe(false);
  });

  it('missing objectId → requestNotSent, bez HTTP', async () => {
    const http = vi.spyOn(client, 'myrentRequest');
    const result = await executeLiveMyRentOutboundCancel({
      bookingId,
      myrentRentId: rentId,
      myrentRentGuid: rentGuid,
      objectId: 0,
    });
    expect(result.requestNotSent).toBe(true);
    expect(result.error).toBe('missing_object_id');
    expect(http).not.toHaveBeenCalled();
  });
});

describe('verifyOutboundCancelRentIdentity', () => {
  const bookingId = '55555555-5555-5555-5555-555555555555';
  beforeEach(async () => {
    const sync = createMemoryMyRentSyncStore();
    setMyRentSyncStoreForTests(sync);
    await sync.save({
      bookingId,
      status: 'live_ok',
      myrentRentId: '42',
      myrentRentGuid: 'dddddddd-dddd-dddd-dddd-dddddddddddd',
      error: null,
      payloadErpId: `ginko:${bookingId}`,
      objectId: 1,
      attemptedAt: new Date().toISOString(),
      confirmedLiveSync: true,
    });
  });
  afterEach(() => {
    setMyRentSyncStoreForTests(null);
    vi.restoreAllMocks();
  });

  it('ok kad rent_get id odgovara', async () => {
    vi.spyOn(client, 'myrentRequest').mockResolvedValue({
      id: '42',
      note: `Ginko booking: ${bookingId}`,
    });
    const r = await verifyOutboundCancelRentIdentity({
      bookingId,
      myrentRentId: '42',
      myrentRentGuid: 'dddddddd-dddd-dddd-dddd-dddddddddddd',
    });
    expect(r.ok).toBe(true);
  });
});
