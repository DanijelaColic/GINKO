/**
 * MyRent → Ginko: sync check_in / check_out / room_slug za povezane rezervacije.
 *
 * Samo confirmed + live_ok. Nikad ne dira deposit, payment_intents,
 * payment_transactions ni iznose. Nikad Saferpay refund.
 * SPA object 7460: ne nagađa varijantu ako mapiranje nije jednoznačno.
 * Overlap 021: konflikt → zadrži staro stanje + audit.
 */

import { createServerSupabaseClient } from '@/lib/supabase';
import {
  isBookingOverlapConflict,
} from '@/modules/booking/booking-overlap';
import { getRoomSlugsForObjectId } from './myrent.config';
import type { InboundCancelCandidate } from './myrent.inbound-cancel';
import type { MyRentRentSnapshot } from './myrent.inbound-rent-snapshot';

export const MYRENT_INBOUND_STAY_OUTCOMES = [
  'updated',
  'skipped_unchanged',
  'skipped_not_active',
  'skipped_unclear_api',
  'skipped_invalid_dates',
  'skipped_unknown_object',
  'skipped_ambiguous_unit',
  'skipped_missing_guid',
  'conflict_overlap',
  'error',
] as const;

export type MyRentInboundStayOutcome =
  (typeof MYRENT_INBOUND_STAY_OUTCOMES)[number];

export type InboundStayCandidate = InboundCancelCandidate & {
  roomSlug: string;
};

export type InboundStayDecision =
  | {
      action: 'update';
      checkIn: string;
      checkOut: string;
      roomSlug: string;
    }
  | {
      action: 'skip';
      outcome: Exclude<MyRentInboundStayOutcome, 'updated' | 'error'>;
      detail?: string;
      roomSlug?: string;
      checkIn?: string | null;
      checkOut?: string | null;
      objectId?: number | null;
    };

export type InboundStayAction = {
  bookingId: string;
  myrentRentId: string;
  outcome: MyRentInboundStayOutcome;
  detail?: string;
  previousCheckIn?: string;
  previousCheckOut?: string;
  previousRoomSlug?: string;
  newCheckIn?: string | null;
  newCheckOut?: string | null;
  newRoomSlug?: string | null;
  myrentObjectId?: number | null;
};

export type ResolveInboundRoomSlugResult =
  | { ok: true; roomSlug: string }
  | {
      ok: false;
      reason: 'missing_object_id' | 'unknown_object' | 'ambiguous_spa_variant';
      slugs: string[];
    };

/**
 * Mapira MyRent object_id → Ginko room_slug.
 * Više slugova (SPA 7460): zadrži trenutni ako je u setu; inače ne nagađaj.
 */
export function resolveInboundRoomSlug(params: {
  objectId: number | null | undefined;
  currentRoomSlug: string;
  slugsForObjectId?: (objectId: number) => string[];
}): ResolveInboundRoomSlugResult {
  const objectId = params.objectId;
  if (objectId == null || !Number.isFinite(objectId) || objectId <= 0) {
    return { ok: false, reason: 'missing_object_id', slugs: [] };
  }

  const resolve = params.slugsForObjectId ?? getRoomSlugsForObjectId;
  const slugs = resolve(objectId);
  if (slugs.length === 0) {
    return { ok: false, reason: 'unknown_object', slugs };
  }
  if (slugs.length === 1) {
    return { ok: true, roomSlug: slugs[0]! };
  }
  if (slugs.includes(params.currentRoomSlug)) {
    return { ok: true, roomSlug: params.currentRoomSlug };
  }
  return { ok: false, reason: 'ambiguous_spa_variant', slugs };
}

export function isValidStayRange(checkIn: string, checkOut: string): boolean {
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(checkIn) &&
    /^\d{4}-\d{2}-\d{2}$/.test(checkOut) &&
    checkOut > checkIn
  );
}

/** Čista odluka — bez I/O. */
export function decideInboundStay(params: {
  bookingStatus: string;
  currentCheckIn: string;
  currentCheckOut: string;
  currentRoomSlug: string;
  snapshot: MyRentRentSnapshot;
  hasRentGuid: boolean;
}): InboundStayDecision {
  if (params.bookingStatus === 'cancelled') {
    return { action: 'skip', outcome: 'skipped_not_active', detail: 'booking_cancelled' };
  }

  if (params.snapshot.unclear || params.snapshot.active === 'unknown') {
    return {
      action: 'skip',
      outcome: 'skipped_unclear_api',
      detail: 'myrent_snapshot_unclear',
      objectId: params.snapshot.objectId,
    };
  }

  if (params.snapshot.active !== 'Y') {
    return {
      action: 'skip',
      outcome: 'skipped_not_active',
      detail: `active_${params.snapshot.active}`,
      objectId: params.snapshot.objectId,
    };
  }

  if (!params.hasRentGuid || params.snapshot.source !== 'rent_get') {
    return {
      action: 'skip',
      outcome: 'skipped_missing_guid',
      detail: 'stay_requires_rent_get',
      objectId: params.snapshot.objectId,
    };
  }

  const checkIn = params.snapshot.checkIn;
  const checkOut = params.snapshot.checkOut;
  if (!checkIn || !checkOut || !isValidStayRange(checkIn, checkOut)) {
    return {
      action: 'skip',
      outcome: 'skipped_invalid_dates',
      detail: 'myrent_dates_invalid',
      checkIn,
      checkOut,
      objectId: params.snapshot.objectId,
    };
  }

  const room = resolveInboundRoomSlug({
    objectId: params.snapshot.objectId,
    currentRoomSlug: params.currentRoomSlug,
  });
  if (!room.ok) {
    if (room.reason === 'ambiguous_spa_variant') {
      return {
        action: 'skip',
        outcome: 'skipped_ambiguous_unit',
        detail: `object_${params.snapshot.objectId}_slugs_${room.slugs.join(',')}`,
        checkIn,
        checkOut,
        objectId: params.snapshot.objectId,
      };
    }
    return {
      action: 'skip',
      outcome: 'skipped_unknown_object',
      detail: room.reason,
      checkIn,
      checkOut,
      objectId: params.snapshot.objectId,
    };
  }

  if (
    checkIn === params.currentCheckIn &&
    checkOut === params.currentCheckOut &&
    room.roomSlug === params.currentRoomSlug
  ) {
    return {
      action: 'skip',
      outcome: 'skipped_unchanged',
      checkIn,
      checkOut,
      roomSlug: room.roomSlug,
      objectId: params.snapshot.objectId,
    };
  }

  return {
    action: 'update',
    checkIn,
    checkOut,
    roomSlug: room.roomSlug,
  };
}

export function stayIssueFromOutcome(
  outcome: MyRentInboundStayOutcome,
): string | null {
  switch (outcome) {
    case 'skipped_ambiguous_unit':
      return 'ambiguous_unit';
    case 'skipped_unknown_object':
      return 'unknown_object';
    case 'skipped_unclear_api':
      return 'unclear_api';
    case 'skipped_invalid_dates':
      return 'invalid_dates';
    case 'conflict_overlap':
      return 'conflict_overlap';
    case 'skipped_missing_guid':
      return 'missing_guid';
    case 'error':
      return 'error';
    default:
      return null;
  }
}

export function isMyRentStaySchemaMissing(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '');
  return /myrent_inbound_stay_audit|stay_sync_issue|stay_sync_checked_at/i.test(
    message,
  );
}

export type InboundStayApplyResult =
  | { outcome: 'updated' }
  | { outcome: 'conflict_overlap'; detail: string }
  | { outcome: 'error'; detail: string }
  | { outcome: 'skipped_unchanged' };

export async function applyInboundStayUpdateInSupabase(params: {
  candidate: InboundStayCandidate;
  checkIn: string;
  checkOut: string;
  roomSlug: string;
  objectId: number | null;
}): Promise<InboundStayApplyResult> {
  const supabase = createServerSupabaseClient();
  const detectedAt = new Date().toISOString();

  // Samo stay polja — deposit / total_price / payment_* ostaju netaknuti.
  const { data: updated, error: updateError } = await supabase
    .from('bookings')
    .update({
      check_in: params.checkIn,
      check_out: params.checkOut,
      room_slug: params.roomSlug,
    })
    .eq('id', params.candidate.bookingId)
    .eq('status', 'confirmed')
    .eq('check_in', params.candidate.checkIn)
    .eq('check_out', params.candidate.checkOut)
    .eq('room_slug', params.candidate.roomSlug)
    .select('id, check_in, check_out, room_slug, deposit_paid, deposit, total_price')
    .maybeSingle();

  if (updateError) {
    if (isBookingOverlapConflict(updateError)) {
      await insertStayAuditSafe({
        bookingId: params.candidate.bookingId,
        myrentRentId: params.candidate.myrentRentId,
        myrentRentGuid: params.candidate.myrentRentGuid,
        previousCheckIn: params.candidate.checkIn,
        previousCheckOut: params.candidate.checkOut,
        previousRoomSlug: params.candidate.roomSlug,
        newCheckIn: params.checkIn,
        newCheckOut: params.checkOut,
        newRoomSlug: params.roomSlug,
        myrentObjectId: params.objectId,
        outcome: 'conflict_overlap',
        detail: updateError.message,
        detectedAt,
      });
      return { outcome: 'conflict_overlap', detail: updateError.message };
    }
    return {
      outcome: 'error',
      detail: updateError.message || 'stay_update_failed',
    };
  }

  if (!updated) {
    // Concurrent change ili već usklađeno — ne forsiraj.
    return { outcome: 'skipped_unchanged' };
  }

  await insertStayAuditSafe({
    bookingId: params.candidate.bookingId,
    myrentRentId: params.candidate.myrentRentId,
    myrentRentGuid: params.candidate.myrentRentGuid,
    previousCheckIn: params.candidate.checkIn,
    previousCheckOut: params.candidate.checkOut,
    previousRoomSlug: params.candidate.roomSlug,
    newCheckIn: params.checkIn,
    newCheckOut: params.checkOut,
    newRoomSlug: params.roomSlug,
    myrentObjectId: params.objectId,
    outcome: 'updated',
    detail: null,
    detectedAt,
  });

  return { outcome: 'updated' };
}

async function insertStayAuditSafe(row: {
  bookingId: string;
  myrentRentId: string;
  myrentRentGuid: string | null;
  previousCheckIn: string;
  previousCheckOut: string;
  previousRoomSlug: string;
  newCheckIn: string | null;
  newCheckOut: string | null;
  newRoomSlug: string | null;
  myrentObjectId: number | null;
  outcome: MyRentInboundStayOutcome;
  detail: string | null;
  detectedAt: string;
}): Promise<void> {
  const supabase = createServerSupabaseClient();
  const { error } = await supabase.from('myrent_inbound_stay_audit').insert({
    booking_id: row.bookingId,
    myrent_rent_id: row.myrentRentId,
    myrent_rent_guid: row.myrentRentGuid,
    previous_check_in: row.previousCheckIn,
    previous_check_out: row.previousCheckOut,
    previous_room_slug: row.previousRoomSlug,
    new_check_in: row.newCheckIn,
    new_check_out: row.newCheckOut,
    new_room_slug: row.newRoomSlug,
    myrent_object_id: row.myrentObjectId,
    outcome: row.outcome,
    detail: row.detail,
    detected_at: row.detectedAt,
  });
  if (error) {
    console.error(
      '[myrent-inbound-stay] audit insert failed:',
      row.bookingId,
      error.message,
    );
  }
}

export async function recordInboundStaySkipInSupabase(params: {
  candidate: InboundStayCandidate;
  outcome: Exclude<MyRentInboundStayOutcome, 'updated'>;
  detail?: string;
  checkIn?: string | null;
  checkOut?: string | null;
  roomSlug?: string | null;
  objectId?: number | null;
}): Promise<void> {
  // Ne spamaj audit za unchanged — samo issue signal + checked_at.
  if (params.outcome === 'skipped_unchanged') {
    await markStaySyncStateInSupabase({
      bookingId: params.candidate.bookingId,
      issue: null,
    });
    return;
  }

  if (
    params.outcome === 'skipped_not_active' &&
    params.detail !== 'booking_cancelled'
  ) {
    // active=N ide cancel putu — ne dupliraj stay audit.
    return;
  }

  const issue = stayIssueFromOutcome(params.outcome);
  await markStaySyncStateInSupabase({
    bookingId: params.candidate.bookingId,
    issue,
  });

  if (
    issue == null &&
    params.outcome !== 'conflict_overlap' &&
    params.outcome !== 'error'
  ) {
    return;
  }

  await insertStayAuditSafe({
    bookingId: params.candidate.bookingId,
    myrentRentId: params.candidate.myrentRentId,
    myrentRentGuid: params.candidate.myrentRentGuid,
    previousCheckIn: params.candidate.checkIn,
    previousCheckOut: params.candidate.checkOut,
    previousRoomSlug: params.candidate.roomSlug,
    newCheckIn: params.checkIn ?? null,
    newCheckOut: params.checkOut ?? null,
    newRoomSlug: params.roomSlug ?? null,
    myrentObjectId: params.objectId ?? null,
    outcome: params.outcome,
    detail: params.detail ?? null,
    detectedAt: new Date().toISOString(),
  });
}

async function markStaySyncStateInSupabase(params: {
  bookingId: string;
  issue: string | null;
}): Promise<void> {
  const supabase = createServerSupabaseClient();
  const now = new Date().toISOString();
  const { error } = await supabase
    .from('myrent_booking_sync')
    .update({
      stay_sync_issue: params.issue,
      stay_sync_checked_at: now,
      updated_at: now,
    })
    .eq('booking_id', params.bookingId);
  if (error) {
    if (!isMyRentStaySchemaMissing(error)) {
      console.error(
        '[myrent-inbound-stay] stay_sync_issue nije zapisano:',
        params.bookingId,
        error.message,
      );
    }
  }
}

export type InboundStayDeps = {
  applyStayUpdate: (params: {
    candidate: InboundStayCandidate;
    checkIn: string;
    checkOut: string;
    roomSlug: string;
    objectId: number | null;
  }) => Promise<InboundStayApplyResult>;
  recordSkip: (params: {
    candidate: InboundStayCandidate;
    outcome: Exclude<MyRentInboundStayOutcome, 'updated'>;
    detail?: string;
    checkIn?: string | null;
    checkOut?: string | null;
    roomSlug?: string | null;
    objectId?: number | null;
  }) => Promise<void>;
  clearStayIssue?: (bookingId: string) => Promise<void>;
  markStayIssue?: (bookingId: string, issue: string | null) => Promise<void>;
};

/** Primijeni stay odluku za jednog kandidata (nakon već dohvaćenog snapshota). */
export async function applyInboundStayDecision(params: {
  candidate: InboundStayCandidate;
  snapshot: MyRentRentSnapshot;
  deps?: Partial<InboundStayDeps>;
}): Promise<InboundStayAction> {
  const applyStayUpdate =
    params.deps?.applyStayUpdate ?? applyInboundStayUpdateInSupabase;
  const recordSkip =
    params.deps?.recordSkip ?? recordInboundStaySkipInSupabase;
  const clearStayIssue =
    params.deps?.clearStayIssue ??
    (async (bookingId: string) => {
      await markStaySyncStateInSupabase({ bookingId, issue: null });
    });
  const markStayIssue =
    params.deps?.markStayIssue ??
    (async (bookingId: string, issue: string | null) => {
      await markStaySyncStateInSupabase({ bookingId, issue });
    });

  const decision = decideInboundStay({
    bookingStatus: params.candidate.bookingStatus,
    currentCheckIn: params.candidate.checkIn,
    currentCheckOut: params.candidate.checkOut,
    currentRoomSlug: params.candidate.roomSlug,
    snapshot: params.snapshot,
    hasRentGuid: Boolean(params.candidate.myrentRentGuid?.trim()),
  });

  if (decision.action === 'skip') {
    try {
      await recordSkip({
        candidate: params.candidate,
        outcome: decision.outcome,
        detail: decision.detail,
        checkIn: decision.checkIn,
        checkOut: decision.checkOut,
        roomSlug: decision.roomSlug,
        objectId: decision.objectId ?? params.snapshot.objectId,
      });
    } catch (err) {
      if (!isMyRentStaySchemaMissing(err)) {
        console.error(
          '[myrent-inbound-stay] recordSkip failed:',
          params.candidate.bookingId,
          err instanceof Error ? err.message : err,
        );
      }
    }
    return {
      bookingId: params.candidate.bookingId,
      myrentRentId: params.candidate.myrentRentId,
      outcome: decision.outcome,
      detail: decision.detail,
      previousCheckIn: params.candidate.checkIn,
      previousCheckOut: params.candidate.checkOut,
      previousRoomSlug: params.candidate.roomSlug,
      newCheckIn: decision.checkIn ?? null,
      newCheckOut: decision.checkOut ?? null,
      newRoomSlug: decision.roomSlug ?? null,
      myrentObjectId: decision.objectId ?? params.snapshot.objectId,
    };
  }

  try {
    const result = await applyStayUpdate({
      candidate: params.candidate,
      checkIn: decision.checkIn,
      checkOut: decision.checkOut,
      roomSlug: decision.roomSlug,
      objectId: params.snapshot.objectId,
    });

    if (result.outcome === 'updated') {
      try {
        await clearStayIssue(params.candidate.bookingId);
      } catch (err) {
        if (!isMyRentStaySchemaMissing(err)) {
          console.error(
            '[myrent-inbound-stay] clearStayIssue failed:',
            params.candidate.bookingId,
            err instanceof Error ? err.message : err,
          );
        }
      }
    } else if (result.outcome === 'conflict_overlap') {
      // Audit već upisan u applyInboundStayUpdateInSupabase — samo issue flag.
      try {
        await markStayIssue(params.candidate.bookingId, 'conflict_overlap');
      } catch {
        // ignore secondary
      }
    }

    return {
      bookingId: params.candidate.bookingId,
      myrentRentId: params.candidate.myrentRentId,
      outcome: result.outcome,
      detail: 'detail' in result ? result.detail : undefined,
      previousCheckIn: params.candidate.checkIn,
      previousCheckOut: params.candidate.checkOut,
      previousRoomSlug: params.candidate.roomSlug,
      newCheckIn: decision.checkIn,
      newCheckOut: decision.checkOut,
      newRoomSlug: decision.roomSlug,
      myrentObjectId: params.snapshot.objectId,
    };
  } catch (err) {
    const detail = err instanceof Error ? err.message : 'stay_apply_failed';
    try {
      await recordSkip({
        candidate: params.candidate,
        outcome: 'error',
        detail,
        checkIn: decision.checkIn,
        checkOut: decision.checkOut,
        roomSlug: decision.roomSlug,
        objectId: params.snapshot.objectId,
      });
    } catch {
      // ignore secondary
    }
    return {
      bookingId: params.candidate.bookingId,
      myrentRentId: params.candidate.myrentRentId,
      outcome: 'error',
      detail,
      previousCheckIn: params.candidate.checkIn,
      previousCheckOut: params.candidate.checkOut,
      previousRoomSlug: params.candidate.roomSlug,
      newCheckIn: decision.checkIn,
      newCheckOut: decision.checkOut,
      newRoomSlug: decision.roomSlug,
      myrentObjectId: params.snapshot.objectId,
    };
  }
}
