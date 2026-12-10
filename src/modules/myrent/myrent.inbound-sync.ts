/**
 * MyRent → Ginko inbound orkestracija (cancel + stay) s jednim rent snapshotom
 * po kandidatu — bez udvostručenih API poziva.
 *
 * Cron URL ostaje /api/cron/myrent-cancel-sync (Vault kompatibilnost).
 * Ne piše u MyRent. Ne dira Saferpay / payment iznose.
 */

import { createServerSupabaseClient } from '@/lib/supabase';
import {
  MYRENT_INBOUND_CANCEL_REASON,
  cancelBookingFromMyRentInSupabase,
  decideInboundCancel,
  isMyRentActivationSchemaMissing,
  shouldScanBookingForInboundCancel,
  utcTodayIsoDate,
  type InboundCancelAction,
  type InboundCancelCandidate,
  type InboundCancelSyncResult,
} from './myrent.inbound-cancel';
import {
  fetchMyRentRentSnapshot,
  type MyRentRentSnapshot,
} from './myrent.inbound-rent-snapshot';
import {
  applyInboundStayDecision,
  isMyRentStaySchemaMissing,
  type InboundStayAction,
  type InboundStayCandidate,
} from './myrent.inbound-stay';

/** true = 025 audit tablica dostupna; inače stay UPDATE zabranjen (fail-closed). */
async function isInboundStaySchemaReady(): Promise<boolean> {
  const supabase = createServerSupabaseClient();
  const { error } = await supabase
    .from('myrent_inbound_stay_audit')
    .select('id')
    .limit(1);
  if (!error) return true;
  if (isMyRentStaySchemaMissing(error)) return false;
  // Druga greška (npr. RLS) — fail-closed za stay
  console.error(
    '[myrent-inbound-sync] stay schema probe failed:',
    error.message,
  );
  return false;
}

export type InboundSyncCandidate = InboundStayCandidate;

export type InboundSyncResult = InboundCancelSyncResult & {
  stayUpdated: number;
  staySkipped: number;
  stayConflicts: number;
  stayErrors: number;
  stayActions: InboundStayAction[];
  stayMigrationPending?: boolean;
};

export type InboundSyncDeps = {
  listCandidates: () => Promise<InboundSyncCandidate[]>;
  fetchSnapshot: (
    candidate: InboundSyncCandidate,
  ) => Promise<MyRentRentSnapshot>;
  markSeenActive?: (candidate: InboundCancelCandidate) => Promise<void>;
  markNotYetActive?: (candidate: InboundCancelCandidate) => Promise<void>;
  cancelBookingIfConfirmed: (params: {
    bookingId: string;
    myrentRentId: string;
    myrentRentGuid: string | null;
    reason: string;
  }) => Promise<'cancelled' | 'already_cancelled'>;
  applyStay?: (params: {
    candidate: InboundStayCandidate;
    snapshot: MyRentRentSnapshot;
  }) => Promise<InboundStayAction>;
};

export async function listInboundSyncCandidatesFromSupabase(): Promise<
  InboundSyncCandidate[]
> {
  const supabase = createServerSupabaseClient();
  const today = utcTodayIsoDate();

  const { data, error } = await supabase
    .from('myrent_booking_sync')
    .select(
      `
      booking_id,
      status,
      confirmed_live_sync,
      myrent_rent_id,
      myrent_rent_guid,
      seen_active_at,
      bookings!inner (
        id,
        status,
        check_in,
        check_out,
        room_slug,
        nights,
        total_price
      )
    `,
    )
    .eq('status', 'live_ok')
    .eq('confirmed_live_sync', true)
    .not('myrent_rent_id', 'is', null);

  if (error) throw error;

  const out: InboundSyncCandidate[] = [];
  for (const row of data ?? []) {
    const bookingRaw = row.bookings as
      | {
          id?: string;
          status?: string;
          check_in?: string;
          check_out?: string;
          room_slug?: string;
          nights?: number;
          total_price?: number;
        }
      | {
          id?: string;
          status?: string;
          check_in?: string;
          check_out?: string;
          room_slug?: string;
          nights?: number;
          total_price?: number;
        }[]
      | null;

    const booking = Array.isArray(bookingRaw) ? bookingRaw[0] : bookingRaw;
    if (!booking) continue;

    const nightsRaw = Number(booking.nights);
    const totalPriceRaw = Number(booking.total_price);

    const candidate = {
      bookingId: String(booking.id ?? row.booking_id),
      bookingStatus: String(booking.status ?? ''),
      checkIn: String(booking.check_in ?? ''),
      checkOut: String(booking.check_out ?? ''),
      roomSlug: String(booking.room_slug ?? ''),
      nights: Number.isFinite(nightsRaw) ? nightsRaw : 0,
      totalPrice: Number.isFinite(totalPriceRaw) ? totalPriceRaw : 0,
      myrentRentId: String(row.myrent_rent_id ?? '').trim(),
      myrentRentGuid:
        typeof row.myrent_rent_guid === 'string' && row.myrent_rent_guid.trim()
          ? row.myrent_rent_guid.trim()
          : null,
      seenActiveAt:
        typeof row.seen_active_at === 'string' && row.seen_active_at
          ? row.seen_active_at
          : null,
      syncStatus: String(row.status ?? ''),
      confirmedLiveSync: row.confirmed_live_sync === true,
    };

    if (!candidate.roomSlug) continue;

    if (
      !shouldScanBookingForInboundCancel({
        bookingStatus: candidate.bookingStatus,
        checkOut: candidate.checkOut,
        myrentRentId: candidate.myrentRentId,
        syncStatus: candidate.syncStatus,
        confirmedLiveSync: candidate.confirmedLiveSync,
        todayIso: today,
      })
    ) {
      continue;
    }

    out.push({
      bookingId: candidate.bookingId,
      bookingStatus: candidate.bookingStatus,
      checkIn: candidate.checkIn,
      checkOut: candidate.checkOut,
      roomSlug: candidate.roomSlug,
      nights: candidate.nights,
      totalPrice: candidate.totalPrice,
      myrentRentId: candidate.myrentRentId,
      myrentRentGuid: candidate.myrentRentGuid,
      seenActiveAt: candidate.seenActiveAt,
    });
  }

  return out;
}

async function markSeenActiveInSupabase(
  candidate: InboundCancelCandidate,
): Promise<void> {
  const supabase = createServerSupabaseClient();
  const now = new Date().toISOString();
  const { error } = await supabase
    .from('myrent_booking_sync')
    .update({
      seen_active_at: now,
      updated_at: now,
    })
    .eq('booking_id', candidate.bookingId)
    .is('seen_active_at', null);
  if (error) throw error;
}

async function markNotYetActiveInSupabase(
  candidate: InboundCancelCandidate,
): Promise<void> {
  const supabase = createServerSupabaseClient();
  const now = new Date().toISOString();
  const { error } = await supabase
    .from('myrent_booking_sync')
    .update({
      activation_issue: 'not_yet_active',
      activation_checked_at: now,
      calendar_blocked: false,
      updated_at: now,
    })
    .eq('booking_id', candidate.bookingId);
  if (error) throw error;
}

/**
 * Jedan prolaz: snapshot → cancel (active=N) ili stay (active=Y).
 * Stay sync fail-closed ako migracija 025 nije primijenjena.
 */
export async function runMyRentInboundSync(
  deps?: Partial<InboundSyncDeps>,
): Promise<InboundSyncResult> {
  const listCandidates =
    deps?.listCandidates ?? listInboundSyncCandidatesFromSupabase;
  const fetchSnapshot = deps?.fetchSnapshot ?? fetchMyRentRentSnapshot;
  const markSeenActive = deps?.markSeenActive ?? markSeenActiveInSupabase;
  const markNotYetActive = deps?.markNotYetActive ?? markNotYetActiveInSupabase;
  const cancelBookingIfConfirmed =
    deps?.cancelBookingIfConfirmed ?? cancelBookingFromMyRentInSupabase;
  const applyStay =
    deps?.applyStay ??
    (async (params: {
      candidate: InboundStayCandidate;
      snapshot: MyRentRentSnapshot;
    }) => applyInboundStayDecision(params));

  let candidates: InboundSyncCandidate[];
  try {
    candidates = await listCandidates();
  } catch (err) {
    if (isMyRentActivationSchemaMissing(err)) {
      console.error(
        '[myrent-inbound-sync] migracija 019 (seen_active_at) nije primijenjena — nema cancel/stay.',
      );
      return {
        scanned: 0,
        cancelled: 0,
        skipped: 0,
        errors: 0,
        actions: [],
        migrationPending: true,
        stayUpdated: 0,
        staySkipped: 0,
        stayConflicts: 0,
        stayErrors: 0,
        stayActions: [],
      };
    }
    throw err;
  }

  const actions: InboundCancelAction[] = [];
  const stayActions: InboundStayAction[] = [];
  let cancelled = 0;
  let skipped = 0;
  let errors = 0;
  let stayUpdated = 0;
  let staySkipped = 0;
  let stayConflicts = 0;
  let stayErrors = 0;
  let stayMigrationPending = false;

  // Stay sync tek uz 025; cancel radi i bez nje.
  let staySchemaReady = true;
  if (!deps?.applyStay) {
    try {
      staySchemaReady = await isInboundStaySchemaReady();
    } catch {
      staySchemaReady = false;
    }
    if (!staySchemaReady) {
      stayMigrationPending = true;
      console.error(
        '[myrent-inbound-sync] migracija 025 (inbound stay) nije primijenjena — stay UPDATE preskočen.',
      );
    }
  }

  for (const candidate of candidates) {
    if (!candidate.myrentRentId.trim()) {
      skipped += 1;
      actions.push({
        bookingId: candidate.bookingId,
        myrentRentId: candidate.myrentRentId,
        outcome: 'skipped_unknown',
        detail: 'missing_myrent_rent_id',
      });
      continue;
    }

    if (candidate.bookingStatus === 'cancelled') {
      skipped += 1;
      actions.push({
        bookingId: candidate.bookingId,
        myrentRentId: candidate.myrentRentId,
        outcome: 'skipped_already_cancelled',
      });
      continue;
    }

    let snapshot: MyRentRentSnapshot;
    try {
      snapshot = await fetchSnapshot(candidate);
    } catch (err) {
      errors += 1;
      actions.push({
        bookingId: candidate.bookingId,
        myrentRentId: candidate.myrentRentId,
        outcome: 'error',
        detail: err instanceof Error ? err.message : 'fetch_snapshot_failed',
      });
      continue;
    }

    const cancelDecision = decideInboundCancel({
      bookingStatus: candidate.bookingStatus,
      active: snapshot.active,
      seenActiveAt: candidate.seenActiveAt,
    });

    if (cancelDecision === 'skip_still_active') {
      if (!candidate.seenActiveAt) {
        try {
          await markSeenActive(candidate);
        } catch (err) {
          if (!isMyRentActivationSchemaMissing(err)) {
            console.error(
              '[myrent-inbound-sync] seen_active_at nije zapisano:',
              candidate.bookingId,
              err instanceof Error ? err.message : err,
            );
          }
        }
      }

      // Stay sync na istom snapshotu (bez drugog API poziva)
      if (!staySchemaReady) {
        staySkipped += 1;
        stayActions.push({
          bookingId: candidate.bookingId,
          myrentRentId: candidate.myrentRentId,
          outcome: 'skipped_unclear_api',
          detail: 'migration_025_pending',
        });
      } else {
        try {
          const stayAction = await applyStay({ candidate, snapshot });
          stayActions.push(stayAction);
          if (stayAction.outcome === 'updated') stayUpdated += 1;
          else if (stayAction.outcome === 'conflict_overlap')
            stayConflicts += 1;
          else if (stayAction.outcome === 'error') stayErrors += 1;
          else staySkipped += 1;
        } catch (err) {
          if (isMyRentStaySchemaMissing(err)) {
            stayMigrationPending = true;
            staySchemaReady = false;
            staySkipped += 1;
            stayActions.push({
              bookingId: candidate.bookingId,
              myrentRentId: candidate.myrentRentId,
              outcome: 'skipped_unclear_api',
              detail: 'migration_025_pending',
            });
          } else {
            stayErrors += 1;
            stayActions.push({
              bookingId: candidate.bookingId,
              myrentRentId: candidate.myrentRentId,
              outcome: 'error',
              detail: err instanceof Error ? err.message : 'stay_failed',
            });
          }
        }
      }

      skipped += 1;
      actions.push({
        bookingId: candidate.bookingId,
        myrentRentId: candidate.myrentRentId,
        outcome: 'skipped_still_active',
      });
      continue;
    }

    if (cancelDecision === 'skip_unknown') {
      skipped += 1;
      actions.push({
        bookingId: candidate.bookingId,
        myrentRentId: candidate.myrentRentId,
        outcome: 'skipped_unknown',
        detail: 'myrent_active_unclear',
      });
      continue;
    }

    if (cancelDecision === 'skip_not_yet_active') {
      try {
        await markNotYetActive(candidate);
      } catch (err) {
        if (!isMyRentActivationSchemaMissing(err)) {
          console.error(
            '[myrent-inbound-sync] activation_issue nije zapisano:',
            candidate.bookingId,
            err instanceof Error ? err.message : err,
          );
        }
      }
      skipped += 1;
      actions.push({
        bookingId: candidate.bookingId,
        myrentRentId: candidate.myrentRentId,
        outcome: 'skipped_not_yet_active',
        detail: 'never_seen_active_Y',
      });
      continue;
    }

    if (cancelDecision === 'skip_already_cancelled') {
      skipped += 1;
      actions.push({
        bookingId: candidate.bookingId,
        myrentRentId: candidate.myrentRentId,
        outcome: 'skipped_already_cancelled',
      });
      continue;
    }

    // cancel
    try {
      const result = await cancelBookingIfConfirmed({
        bookingId: candidate.bookingId,
        myrentRentId: candidate.myrentRentId,
        myrentRentGuid: candidate.myrentRentGuid,
        reason: MYRENT_INBOUND_CANCEL_REASON,
      });
      if (result === 'already_cancelled') {
        skipped += 1;
        actions.push({
          bookingId: candidate.bookingId,
          myrentRentId: candidate.myrentRentId,
          outcome: 'skipped_already_cancelled',
        });
      } else {
        cancelled += 1;
        actions.push({
          bookingId: candidate.bookingId,
          myrentRentId: candidate.myrentRentId,
          outcome: 'cancelled',
          previousStatus: 'confirmed',
        });
      }
    } catch (err) {
      errors += 1;
      actions.push({
        bookingId: candidate.bookingId,
        myrentRentId: candidate.myrentRentId,
        outcome: 'error',
        detail: err instanceof Error ? err.message : 'cancel_failed',
      });
    }
  }

  return {
    scanned: candidates.length,
    cancelled,
    skipped,
    errors,
    actions,
    stayUpdated,
    staySkipped,
    stayConflicts,
    stayErrors,
    stayActions,
    ...(stayMigrationPending ? { stayMigrationPending: true } : {}),
  };
}
