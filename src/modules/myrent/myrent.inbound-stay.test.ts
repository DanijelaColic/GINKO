import { describe, expect, it, vi } from 'vitest';
import {
  parseMyRentIsoDate,
  parseMyRentObjectId,
  parseMyRentRentSnapshot,
} from './myrent.inbound-rent-snapshot';
import {
  applyInboundStayDecision,
  decideInboundStay,
  isMyRentStayAudit027ColumnMissing,
  isMyRentStaySchemaMissing,
  resolveInboundRoomSlug,
  stayIssueFromOutcome,
  type InboundStayCandidate,
} from './myrent.inbound-stay';
import { runMyRentInboundSync } from './myrent.inbound-sync';
import type { MyRentRentSnapshot } from './myrent.inbound-rent-snapshot';

const baseCandidate: InboundStayCandidate = {
  bookingId: 'b70f45d4-c1b9-4bab-8d9a-bc10be0c02a2',
  bookingStatus: 'confirmed',
  checkIn: '2027-01-15',
  checkOut: '2027-01-18',
  roomSlug: 'ginko-1',
  nights: 3,
  totalPrice: 390,
  myrentRentId: '2521369',
  myrentRentGuid: 'ca26d07c-e50f-11f1-af57-9c6b006df76b',
  seenActiveAt: '2026-11-20T18:16:22.763Z',
};

function snap(
  overrides: Partial<MyRentRentSnapshot> = {},
): MyRentRentSnapshot {
  return {
    active: 'Y',
    checkIn: '2027-01-15',
    checkOut: '2027-01-18',
    objectId: 16575,
    priceSum: null,
    currencyCode: null,
    unclear: false,
    source: 'rent_get',
    ...overrides,
  };
}

describe('parseMyRentRentSnapshot', () => {
  it('parsira date_from/date_until + object_id', () => {
    const parsed = parseMyRentRentSnapshot({
      active: 'Y',
      date_from: '2027-02-01T00:00:00',
      date_until: '2027-02-04',
      object_id: 16575,
    });
    expect(parsed).toMatchObject({
      active: 'Y',
      checkIn: '2027-02-01',
      checkOut: '2027-02-04',
      objectId: 16575,
      priceSum: null,
      currencyCode: null,
      unclear: false,
      source: 'rent_get',
    });
  });

  it('observed price_sum s decimalama — bez overwrite semantike', () => {
    const parsed = parseMyRentRentSnapshot({
      active: 'Y',
      date_from: '2027-02-01',
      date_until: '2027-02-03',
      object_id: 16575,
      price_sum: '90,50',
      currency_code: 'eur',
    });
    expect(parsed.priceSum).toBe(90.5);
    expect(parsed.currencyCode).toBe('EUR');
  });

  it('neispravan price_sum → null (fail-closed za cijenu)', () => {
    expect(
      parseMyRentRentSnapshot({
        active: 'Y',
        date_from: '2027-02-01',
        date_until: '2027-02-03',
        object_id: 16575,
        price_sum: 'abc',
      }).priceSum,
    ).toBeNull();
    expect(
      parseMyRentRentSnapshot({
        active: 'Y',
        date_from: '2027-02-01',
        date_until: '2027-02-03',
        object_id: 16575,
        price_sum: -5,
      }).priceSum,
    ).toBeNull();
  });

  it('prihvaća from_date/until_date alias', () => {
    expect(parseMyRentIsoDate('2027-03-10 12:00:00')).toBe('2027-03-10');
    expect(parseMyRentObjectId('7460')).toBe(7460);
    const parsed = parseMyRentRentSnapshot({
      active: 'Y',
      from_date: '2027-03-10',
      until_date: '2027-03-12',
      object_id: '7460',
    });
    expect(parsed.checkIn).toBe('2027-03-10');
    expect(parsed.checkOut).toBe('2027-03-12');
    expect(parsed.objectId).toBe(7460);
  });

  it('nejasan payload → unclear', () => {
    expect(parseMyRentRentSnapshot(null).unclear).toBe(true);
    expect(parseMyRentRentSnapshot({}).active).toBe('unknown');
  });
});

describe('resolveInboundRoomSlug', () => {
  it('jednoznačan object_id → slug', () => {
    expect(
      resolveInboundRoomSlug({ objectId: 16575, currentRoomSlug: 'ginko-1' }),
    ).toEqual({ ok: true, roomSlug: 'ginko-1' });
  });

  it('SPA 7460 zadržava trenutnu varijantu', () => {
    expect(
      resolveInboundRoomSlug({
        objectId: 7460,
        currentRoomSlug: 'ginko-spa-2',
      }),
    ).toEqual({ ok: true, roomSlug: 'ginko-spa-2' });
    expect(
      resolveInboundRoomSlug({
        objectId: 7460,
        currentRoomSlug: 'ginko-spa-1',
      }),
    ).toEqual({ ok: true, roomSlug: 'ginko-spa-1' });
  });

  it('SPA 7460 ne nagađa kad trenutni slug nije u setu', () => {
    const r = resolveInboundRoomSlug({
      objectId: 7460,
      currentRoomSlug: 'ginko-1',
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe('ambiguous_spa_variant');
  });

  it('nepoznat object_id → unknown_object', () => {
    const r = resolveInboundRoomSlug({
      objectId: 999999,
      currentRoomSlug: 'ginko-1',
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe('unknown_object');
  });
});

describe('decideInboundStay', () => {
  it('promjena datuma → update (isti object)', () => {
    expect(
      decideInboundStay({
        bookingStatus: 'confirmed',
        currentCheckIn: '2027-01-15',
        currentCheckOut: '2027-01-18',
        currentRoomSlug: 'ginko-1',
        snapshot: snap({ checkIn: '2027-01-20', checkOut: '2027-01-22' }),
        hasRentGuid: true,
      }),
    ).toEqual({
      action: 'update',
      checkIn: '2027-01-20',
      checkOut: '2027-01-22',
      roomSlug: 'ginko-1',
      nights: 2,
    });
  });

  it('produženje / skraćivanje → nights iz kalendarskih datuma', () => {
    expect(
      decideInboundStay({
        bookingStatus: 'confirmed',
        currentCheckIn: '2027-01-15',
        currentCheckOut: '2027-01-18',
        currentRoomSlug: 'ginko-1',
        snapshot: snap({ checkIn: '2027-01-15', checkOut: '2027-01-20' }),
        hasRentGuid: true,
      }),
    ).toMatchObject({ action: 'update', nights: 5 });
    expect(
      decideInboundStay({
        bookingStatus: 'confirmed',
        currentCheckIn: '2027-01-15',
        currentCheckOut: '2027-01-18',
        currentRoomSlug: 'ginko-1',
        snapshot: snap({ checkIn: '2027-01-15', checkOut: '2027-01-16' }),
        hasRentGuid: true,
      }),
    ).toMatchObject({ action: 'update', nights: 1 });
  });

  it('pomak termina bez promjene trajanja → update + isti nights', () => {
    expect(
      decideInboundStay({
        bookingStatus: 'confirmed',
        currentCheckIn: '2027-01-15',
        currentCheckOut: '2027-01-18',
        currentRoomSlug: 'ginko-1',
        snapshot: snap({ checkIn: '2027-01-16', checkOut: '2027-01-19' }),
        hasRentGuid: true,
      }),
    ).toEqual({
      action: 'update',
      checkIn: '2027-01-16',
      checkOut: '2027-01-19',
      roomSlug: 'ginko-1',
      nights: 3,
    });
  });

  it('samo price_sum promjena → skipped_unchanged (bez total_price overwrite)', () => {
    const d = decideInboundStay({
      bookingStatus: 'confirmed',
      currentCheckIn: '2027-01-15',
      currentCheckOut: '2027-01-18',
      currentRoomSlug: 'ginko-1',
      snapshot: snap({ priceSum: 90.5, currencyCode: 'EUR' }),
      hasRentGuid: true,
    });
    expect(d).toMatchObject({
      action: 'skip',
      outcome: 'skipped_unchanged',
      observedPriceSum: 90.5,
      observedCurrencyCode: 'EUR',
    });
  });

  it('promjena jedinice (jednoznačna) → update room_slug', () => {
    expect(
      decideInboundStay({
        bookingStatus: 'confirmed',
        currentCheckIn: '2027-01-15',
        currentCheckOut: '2027-01-18',
        currentRoomSlug: 'ginko-1',
        snapshot: snap({ objectId: 16578 }),
        hasRentGuid: true,
      }),
    ).toEqual({
      action: 'update',
      checkIn: '2027-01-15',
      checkOut: '2027-01-18',
      roomSlug: 'ginko-2',
      nights: 3,
    });
  });

  it('bez promjene → skipped_unchanged', () => {
    const d = decideInboundStay({
      bookingStatus: 'confirmed',
      currentCheckIn: '2027-01-15',
      currentCheckOut: '2027-01-18',
      currentRoomSlug: 'ginko-1',
      snapshot: snap(),
      hasRentGuid: true,
    });
    expect(d.action).toBe('skip');
    if (d.action === 'skip') expect(d.outcome).toBe('skipped_unchanged');
  });

  it('active=N → skipped_not_active (cancel put)', () => {
    const d = decideInboundStay({
      bookingStatus: 'confirmed',
      currentCheckIn: '2027-01-15',
      currentCheckOut: '2027-01-18',
      currentRoomSlug: 'ginko-1',
      snapshot: snap({ active: 'N' }),
      hasRentGuid: true,
    });
    expect(d).toMatchObject({
      action: 'skip',
      outcome: 'skipped_not_active',
    });
  });

  it('nejasan API → skipped_unclear_api', () => {
    const d = decideInboundStay({
      bookingStatus: 'confirmed',
      currentCheckIn: '2027-01-15',
      currentCheckOut: '2027-01-18',
      currentRoomSlug: 'ginko-1',
      snapshot: snap({ active: 'unknown', unclear: true }),
      hasRentGuid: true,
    });
    expect(d).toMatchObject({
      action: 'skip',
      outcome: 'skipped_unclear_api',
    });
  });

  it('premještaj na 7460 s ginko-1 → ambiguous, bez nagađanja', () => {
    const d = decideInboundStay({
      bookingStatus: 'confirmed',
      currentCheckIn: '2027-01-15',
      currentCheckOut: '2027-01-18',
      currentRoomSlug: 'ginko-1',
      snapshot: snap({ objectId: 7460 }),
      hasRentGuid: true,
    });
    expect(d).toMatchObject({
      action: 'skip',
      outcome: 'skipped_ambiguous_unit',
    });
  });

  it('SPA datumi na 7460 zadržavaju spa-2', () => {
    const d = decideInboundStay({
      bookingStatus: 'confirmed',
      currentCheckIn: '2027-01-14',
      currentCheckOut: '2027-01-15',
      currentRoomSlug: 'ginko-spa-2',
      snapshot: snap({
        checkIn: '2027-01-16',
        checkOut: '2027-01-18',
        objectId: 7460,
      }),
      hasRentGuid: true,
    });
    expect(d).toEqual({
      action: 'update',
      checkIn: '2027-01-16',
      checkOut: '2027-01-18',
      roomSlug: 'ginko-spa-2',
      nights: 2,
    });
  });

  it('bez GUID / rent_list only → skipped_missing_guid', () => {
    const d = decideInboundStay({
      bookingStatus: 'confirmed',
      currentCheckIn: '2027-01-15',
      currentCheckOut: '2027-01-18',
      currentRoomSlug: 'ginko-1',
      snapshot: snap({ source: 'rent_list_active_only', checkIn: null, checkOut: null, objectId: null }),
      hasRentGuid: false,
    });
    expect(d).toMatchObject({
      action: 'skip',
      outcome: 'skipped_missing_guid',
    });
  });

  it('nevaljani datumi → skipped_invalid_dates', () => {
    const d = decideInboundStay({
      bookingStatus: 'confirmed',
      currentCheckIn: '2027-01-15',
      currentCheckOut: '2027-01-18',
      currentRoomSlug: 'ginko-1',
      snapshot: snap({ checkIn: '2027-01-18', checkOut: '2027-01-15' }),
      hasRentGuid: true,
    });
    expect(d).toMatchObject({
      action: 'skip',
      outcome: 'skipped_invalid_dates',
    });
  });
});

describe('stayIssueFromOutcome', () => {
  it('mapira problem outcomes', () => {
    expect(stayIssueFromOutcome('skipped_ambiguous_unit')).toBe(
      'ambiguous_unit',
    );
    expect(stayIssueFromOutcome('conflict_overlap')).toBe('conflict_overlap');
    expect(stayIssueFromOutcome('updated')).toBeNull();
    expect(stayIssueFromOutcome('skipped_unchanged')).toBeNull();
  });
});

describe('isMyRentStaySchemaMissing (025 + 027)', () => {
  it('prepoznaje 025 shemu', () => {
    expect(
      isMyRentStaySchemaMissing(
        new Error('relation "myrent_inbound_stay_audit" does not exist'),
      ),
    ).toBe(true);
    expect(isMyRentStaySchemaMissing(new Error('stay_sync_issue missing'))).toBe(
      true,
    );
  });

  it('prepoznaje 027 stupce', () => {
    const err = new Error(
      "Could not find the 'previous_nights' column of 'myrent_inbound_stay_audit' in the schema cache",
    );
    expect(isMyRentStaySchemaMissing(err)).toBe(true);
    expect(isMyRentStayAudit027ColumnMissing(err)).toBe(true);
    expect(
      isMyRentStayAudit027ColumnMissing(
        new Error("Could not find the 'myrent_price_sum' column"),
      ),
    ).toBe(true);
  });

  it('ne označava nevezane greške', () => {
    expect(isMyRentStaySchemaMissing(new Error('connection reset'))).toBe(
      false,
    );
    expect(isMyRentStayAudit027ColumnMissing(new Error('overlap'))).toBe(false);
  });
});

describe('applyInboundStayDecision', () => {
  it('poziva apply samo za update i ne dira payment put', async () => {
    const applyStayUpdate = vi.fn(async () => ({ outcome: 'updated' as const }));
    const recordSkip = vi.fn(async () => undefined);
    const clearStayIssue = vi.fn(async () => undefined);

    const action = await applyInboundStayDecision({
      candidate: baseCandidate,
      snapshot: snap({ checkIn: '2027-02-01', checkOut: '2027-02-03' }),
      deps: { applyStayUpdate, recordSkip, clearStayIssue },
    });

    expect(action.outcome).toBe('updated');
    expect(applyStayUpdate).toHaveBeenCalledWith({
      candidate: baseCandidate,
      checkIn: '2027-02-01',
      checkOut: '2027-02-03',
      roomSlug: 'ginko-1',
      nights: 2,
      objectId: 16575,
      observedPriceSum: null,
      observedCurrencyCode: null,
    });
    expect(clearStayIssue).toHaveBeenCalledWith(baseCandidate.bookingId);
    expect(recordSkip).not.toHaveBeenCalled();
  });

  it('overlap konflikt → conflict_overlap bez uspješnog updatea', async () => {
    const applyStayUpdate = vi.fn(async () => ({
      outcome: 'conflict_overlap' as const,
      detail: 'bookings_no_active_overlap',
    }));
    const markStayIssue = vi.fn(async () => undefined);
    const action = await applyInboundStayDecision({
      candidate: baseCandidate,
      snapshot: snap({ checkIn: '2027-02-01', checkOut: '2027-02-03' }),
      deps: {
        applyStayUpdate,
        recordSkip: async () => undefined,
        clearStayIssue: async () => undefined,
        markStayIssue,
      },
    });
    expect(action.outcome).toBe('conflict_overlap');
    expect(markStayIssue).toHaveBeenCalledWith(
      baseCandidate.bookingId,
      'conflict_overlap',
    );
  });

  it('ambiguous → recordSkip, bez apply', async () => {
    const applyStayUpdate = vi.fn(async () => ({ outcome: 'updated' as const }));
    const recordSkip = vi.fn(async () => undefined);
    const action = await applyInboundStayDecision({
      candidate: baseCandidate,
      snapshot: snap({ objectId: 7460 }),
      deps: {
        applyStayUpdate,
        recordSkip,
        clearStayIssue: async () => undefined,
      },
    });
    expect(action.outcome).toBe('skipped_ambiguous_unit');
    expect(applyStayUpdate).not.toHaveBeenCalled();
    expect(recordSkip).toHaveBeenCalled();
  });

  it('zastarjeli kandidat / paralelni update → skipped_unchanged', async () => {
    const applyStayUpdate = vi.fn(async () => ({
      outcome: 'skipped_unchanged' as const,
    }));
    const action = await applyInboundStayDecision({
      candidate: baseCandidate,
      snapshot: snap({ checkIn: '2027-02-01', checkOut: '2027-02-03' }),
      deps: {
        applyStayUpdate,
        recordSkip: async () => undefined,
        clearStayIssue: async () => undefined,
      },
    });
    expect(action.outcome).toBe('skipped_unchanged');
    expect(applyStayUpdate).toHaveBeenCalledTimes(1);
  });

  it('atomski update šalje stay+nights (bez payment/deposit/total_price overwrite)', async () => {
    const applyStayUpdate = vi.fn(async (params) => {
      expect(Object.keys(params).sort()).toEqual([
        'candidate',
        'checkIn',
        'checkOut',
        'nights',
        'objectId',
        'observedCurrencyCode',
        'observedPriceSum',
        'roomSlug',
      ]);
      expect(params).not.toHaveProperty('deposit');
      expect(params).not.toHaveProperty('depositPaid');
      expect(params).not.toHaveProperty('totalPrice');
      expect(params).not.toHaveProperty('paymentIntentId');
      return { outcome: 'updated' as const };
    });
    await applyInboundStayDecision({
      candidate: baseCandidate,
      snapshot: snap({
        checkIn: '2027-02-01',
        checkOut: '2027-02-03',
        objectId: 16578,
      }),
      deps: {
        applyStayUpdate,
        recordSkip: async () => undefined,
        clearStayIssue: async () => undefined,
      },
    });
    expect(applyStayUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        checkIn: '2027-02-01',
        checkOut: '2027-02-03',
        roomSlug: 'ginko-2',
        nights: 2,
      }),
    );
  });

  it('paralelni zahtjevi: jedan updated, drugi skipped_unchanged', async () => {
    let firstDone = false;
    const applyStayUpdate = vi.fn(async () => {
      if (!firstDone) {
        firstDone = true;
        return { outcome: 'updated' as const };
      }
      return { outcome: 'skipped_unchanged' as const };
    });
    const deps = {
      applyStayUpdate,
      recordSkip: async () => undefined,
      clearStayIssue: async () => undefined,
      markStayIssue: async () => undefined,
    };
    const [a, b] = await Promise.all([
      applyInboundStayDecision({
        candidate: baseCandidate,
        snapshot: snap({ checkIn: '2027-03-01', checkOut: '2027-03-03' }),
        deps,
      }),
      applyInboundStayDecision({
        candidate: baseCandidate,
        snapshot: snap({ checkIn: '2027-03-01', checkOut: '2027-03-03' }),
        deps,
      }),
    ]);
    const outcomes = [a.outcome, b.outcome].sort();
    expect(outcomes).toEqual(['skipped_unchanged', 'updated']);
    expect(applyStayUpdate).toHaveBeenCalledTimes(2);
  });
});

describe('runMyRentInboundSync — jedan snapshot', () => {
  it('active=Y: jedan fetch, stay update, bez cancel', async () => {
    const fetchSnapshot = vi.fn(async () =>
      snap({ checkIn: '2027-02-01', checkOut: '2027-02-03' }),
    );
    const cancelBookingIfConfirmed = vi.fn(async () => 'cancelled' as const);
    const applyStay = vi.fn(async () => ({
      bookingId: baseCandidate.bookingId,
      myrentRentId: baseCandidate.myrentRentId,
      outcome: 'updated' as const,
      newCheckIn: '2027-02-01',
      newCheckOut: '2027-02-03',
      newRoomSlug: 'ginko-1',
    }));

    const result = await runMyRentInboundSync({
      listCandidates: async () => [baseCandidate],
      fetchSnapshot,
      cancelBookingIfConfirmed,
      applyStay,
      markSeenActive: async () => undefined,
    });

    expect(fetchSnapshot).toHaveBeenCalledTimes(1);
    expect(cancelBookingIfConfirmed).not.toHaveBeenCalled();
    expect(applyStay).toHaveBeenCalledTimes(1);
    expect(result.cancelled).toBe(0);
    expect(result.stayUpdated).toBe(1);
    expect(result.actions[0]?.outcome).toBe('skipped_still_active');
  });

  it('active=N: cancel, bez stay update', async () => {
    const fetchSnapshot = vi.fn(async () =>
      snap({ active: 'N', unclear: false }),
    );
    const cancelBookingIfConfirmed = vi.fn(async () => 'cancelled' as const);
    const applyStay = vi.fn(async () => ({
      bookingId: baseCandidate.bookingId,
      myrentRentId: baseCandidate.myrentRentId,
      outcome: 'updated' as const,
    }));

    const result = await runMyRentInboundSync({
      listCandidates: async () => [baseCandidate],
      fetchSnapshot,
      cancelBookingIfConfirmed,
      applyStay,
    });

    expect(fetchSnapshot).toHaveBeenCalledTimes(1);
    expect(cancelBookingIfConfirmed).toHaveBeenCalledTimes(1);
    expect(applyStay).not.toHaveBeenCalled();
    expect(result.cancelled).toBe(1);
    expect(result.stayUpdated).toBe(0);
  });

  it('nejasan active: ni cancel ni stay update', async () => {
    const result = await runMyRentInboundSync({
      listCandidates: async () => [baseCandidate],
      fetchSnapshot: async () =>
        snap({ active: 'unknown', unclear: true }),
      cancelBookingIfConfirmed: async () => 'cancelled',
      applyStay: async () => ({
        bookingId: baseCandidate.bookingId,
        myrentRentId: baseCandidate.myrentRentId,
        outcome: 'updated',
      }),
    });
    expect(result.cancelled).toBe(0);
    expect(result.stayUpdated).toBe(0);
    expect(result.actions[0]?.outcome).toBe('skipped_unknown');
  });
});
