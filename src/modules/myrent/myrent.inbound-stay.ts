/**
 * MyRent → Ginko: sync check_in / check_out / room_slug / nights za povezane rezervacije.
 *
 * Samo confirmed + live_ok. Nikad ne dira deposit, payment_intents,
 * payment_transactions ni total_price (price_sum semantika nije potvrđena).
 * Nikad Saferpay refund.
 * SPA object 7460: ne nagađa varijantu ako mapiranje nije jednoznačno.
 * Overlap 021: konflikt → zadrži staro stanje + audit.
 * Optimistic CAS na check_in/out + room_slug + nights.
 */

import { createServerSupabaseClient } from '@/lib/supabase';
import {
  isBookingOverlapConflict,
} from '@/modules/booking/booking-overlap';
import { nightsBetweenIsoDates } from '@/modules/booking/dates';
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
  /** Trenutni bookings.nights (CAS + audit). */
  nights: number;
  /** Trenutni bookings.total_price — audit-only, ne overwrite. */
  totalPrice: number;
};

export type InboundStayDecision =
  | {
      action: 'update';
      checkIn: string;
      checkOut: string;
      roomSlug: string;
      nights: number;
    }
  | {
      action: 'skip';
      outcome: Exclude<MyRentInboundStayOutcome, 'updated' | 'error'>;
      detail?: string;
      roomSlug?: string;
      checkIn?: string | null;
      checkOut?: string | null;
      nights?: number | null;
      objectId?: number | null;
      /** Observed MyRent price_sum — samo za audit, ne za overwrite. */
      observedPriceSum?: number | null;
      observedCurrencyCode?: string | null;
    };

export type InboundStayAction = {
  bookingId: string;
  myrentRentId: string;
  outcome: MyRentInboundStayOutcome;
  detail?: string;
  previousCheckIn?: string;
  previousCheckOut?: string;
  previousRoomSlug?: string;
  previousNights?: number;
  previousTotalPrice?: number;
  newCheckIn?: string | null;
  newCheckOut?: string | null;
  newRoomSlug?: string | null;
  newNights?: number | null;
  newTotalPrice?: number | null;
  myrentObjectId?: number | null;
  observedPriceSum?: number | null;
  observedCurrencyCode?: string | null;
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

  const nights = nightsBetweenIsoDates(checkIn, checkOut);
  if (!Number.isFinite(nights) || nights < 1) {
    return {
      action: 'skip',
      outcome: 'skipped_invalid_dates',
      detail: 'myrent_nights_invalid',
      checkIn,
      checkOut,
      nights: null,
      objectId: params.snapshot.objectId,
      observedPriceSum: params.snapshot.priceSum,
      observedCurrencyCode: params.snapshot.currencyCode,
    };
  }

  if (
    checkIn === params.currentCheckIn &&
    checkOut === params.currentCheckOut &&
    room.roomSlug === params.currentRoomSlug
  ) {
    // Price-only promjena u MyRent: ne overwrite total_price (semantika nepotvrđena).
    // Nights već odgovara datumima — idempotentno skipped_unchanged.
    return {
      action: 'skip',
      outcome: 'skipped_unchanged',
      checkIn,
      checkOut,
      roomSlug: room.roomSlug,
      nights,
      objectId: params.snapshot.objectId,
      observedPriceSum: params.snapshot.priceSum,
      observedCurrencyCode: params.snapshot.currencyCode,
    };
  }

  return {
    action: 'update',
    checkIn,
    checkOut,
    roomSlug: room.roomSlug,
    nights,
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

/**
 * Detektira nedostajuću 025 shemu ili aditivne 027 audit stupce.
 * Koristi se za fail-soft / fallback — ne smije blokirati cancel ni oslobađanje termina.
 */
export function isMyRentStaySchemaMissing(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '');
  return /myrent_inbound_stay_audit|stay_sync_issue|stay_sync_checked_at|previous_nights|new_nights|previous_total_price|new_total_price|myrent_price_sum|myrent_currency_code/i.test(
    message,
  );
}

/** true = greška ukazuje na nedostajuće 027 stupce (tablica 025 postoji). */
export function isMyRentStayAudit027ColumnMissing(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '');
  return /previous_nights|new_nights|previous_total_price|new_total_price|myrent_price_sum|myrent_currency_code/i.test(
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
  nights: number;
  objectId: number | null;
  observedPriceSum?: number | null;
  observedCurrencyCode?: string | null;
}): Promise<InboundStayApplyResult> {
  const supabase = createServerSupabaseClient();
  const detectedAt = new Date().toISOString();

  // Stay + nights — deposit / total_price / payment_* ostaju netaknuti.
  const { data: updated, error: updateError } = await supabase
    .from('bookings')
    .update({
      check_in: params.checkIn,
      check_out: params.checkOut,
      room_slug: params.roomSlug,
      nights: params.nights,
    })
    .eq('id', params.candidate.bookingId)
    .eq('status', 'confirmed')
    .eq('check_in', params.candidate.checkIn)
    .eq('check_out', params.candidate.checkOut)
    .eq('room_slug', params.candidate.roomSlug)
    .eq('nights', params.candidate.nights)
    .select(
      'id, check_in, check_out, room_slug, nights, deposit_paid, deposit, total_price',
    )
    .maybeSingle();

  const auditBase = {
    bookingId: params.candidate.bookingId,
    myrentRentId: params.candidate.myrentRentId,
    myrentRentGuid: params.candidate.myrentRentGuid,
    previousCheckIn: params.candidate.checkIn,
    previousCheckOut: params.candidate.checkOut,
    previousRoomSlug: params.candidate.roomSlug,
    previousNights: params.candidate.nights,
    previousTotalPrice: params.candidate.totalPrice,
    newCheckIn: params.checkIn,
    newCheckOut: params.checkOut,
    newRoomSlug: params.roomSlug,
    newNights: params.nights,
    // total_price ne prepisujemo — nova = stara (zadržana pouzdana vrijednost).
    newTotalPrice: params.candidate.totalPrice,
    myrentObjectId: params.objectId,
    myrentPriceSum: params.observedPriceSum ?? null,
    myrentCurrencyCode: params.observedCurrencyCode ?? null,
    detectedAt,
  };

  if (updateError) {
    if (isBookingOverlapConflict(updateError)) {
      await insertStayAuditSafe({
        ...auditBase,
        outcome: 'conflict_overlap',
        detail: updateError.message,
      });
      return { outcome: 'conflict_overlap', detail: updateError.message };
    }
    return {
      outcome: 'error',
      detail: updateError.message || 'stay_update_failed',
    };
  }

  if (!updated) {
    // Concurrent change ili već usklađeno — ne forsiraj (idempotentni cron).
    return { outcome: 'skipped_unchanged' };
  }

  await insertStayAuditSafe({
    ...auditBase,
    newTotalPrice:
      typeof updated.total_price === 'number'
        ? updated.total_price
        : params.candidate.totalPrice,
    outcome: 'updated',
    detail: null,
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
  previousNights?: number | null;
  previousTotalPrice?: number | null;
  newCheckIn: string | null;
  newCheckOut: string | null;
  newRoomSlug: string | null;
  newNights?: number | null;
  newTotalPrice?: number | null;
  myrentObjectId: number | null;
  myrentPriceSum?: number | null;
  myrentCurrencyCode?: string | null;
  outcome: MyRentInboundStayOutcome;
  detail: string | null;
  detectedAt: string;
}): Promise<void> {
  const supabase = createServerSupabaseClient();
  const fullPayload = {
    booking_id: row.bookingId,
    myrent_rent_id: row.myrentRentId,
    myrent_rent_guid: row.myrentRentGuid,
    previous_check_in: row.previousCheckIn,
    previous_check_out: row.previousCheckOut,
    previous_room_slug: row.previousRoomSlug,
    previous_nights: row.previousNights ?? null,
    previous_total_price: row.previousTotalPrice ?? null,
    new_check_in: row.newCheckIn,
    new_check_out: row.newCheckOut,
    new_room_slug: row.newRoomSlug,
    new_nights: row.newNights ?? null,
    new_total_price: row.newTotalPrice ?? null,
    myrent_object_id: row.myrentObjectId,
    myrent_price_sum: row.myrentPriceSum ?? null,
    myrent_currency_code: row.myrentCurrencyCode ?? null,
    outcome: row.outcome,
    detail: row.detail,
    detected_at: row.detectedAt,
  };

  const { error } = await supabase
    .from('myrent_inbound_stay_audit')
    .insert(fullPayload);

  if (!error) return;

  // Prije migracije 027: ne gubi core audit (datumi/soba/outcome).
  // Stay UPDATE i cancel sync ostaju netaknuti — ovo je samo audit zapis.
  if (isMyRentStayAudit027ColumnMissing(error) || isMyRentStaySchemaMissing(error)) {
    const legacyPayload = {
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
      detail: row.detail
        ? `${row.detail} | audit_without_027_columns`
        : 'audit_without_027_columns',
      detected_at: row.detectedAt,
    };
    const { error: legacyError } = await supabase
      .from('myrent_inbound_stay_audit')
      .insert(legacyPayload);
    if (legacyError) {
      console.error(
        '[myrent-inbound-stay] audit insert failed (legacy fallback):',
        row.bookingId,
        legacyError.message,
      );
    } else {
      console.warn(
        '[myrent-inbound-stay] audit zapisan bez 027 stupaca — primijeni migraciju 027:',
        row.bookingId,
      );
    }
    return;
  }

  console.error(
    '[myrent-inbound-stay] audit insert failed:',
    row.bookingId,
    error.message,
  );
}

export async function recordInboundStaySkipInSupabase(params: {
  candidate: InboundStayCandidate;
  outcome: Exclude<MyRentInboundStayOutcome, 'updated'>;
  detail?: string;
  checkIn?: string | null;
  checkOut?: string | null;
  roomSlug?: string | null;
  nights?: number | null;
  objectId?: number | null;
  observedPriceSum?: number | null;
  observedCurrencyCode?: string | null;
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
    previousNights: params.candidate.nights,
    previousTotalPrice: params.candidate.totalPrice,
    newCheckIn: params.checkIn ?? null,
    newCheckOut: params.checkOut ?? null,
    newRoomSlug: params.roomSlug ?? null,
    newNights: params.nights ?? null,
    newTotalPrice: params.candidate.totalPrice,
    myrentObjectId: params.objectId ?? null,
    myrentPriceSum: params.observedPriceSum ?? null,
    myrentCurrencyCode: params.observedCurrencyCode ?? null,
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
    nights: number;
    objectId: number | null;
    observedPriceSum?: number | null;
    observedCurrencyCode?: string | null;
  }) => Promise<InboundStayApplyResult>;
  recordSkip: (params: {
    candidate: InboundStayCandidate;
    outcome: Exclude<MyRentInboundStayOutcome, 'updated'>;
    detail?: string;
    checkIn?: string | null;
    checkOut?: string | null;
    roomSlug?: string | null;
    nights?: number | null;
    objectId?: number | null;
    observedPriceSum?: number | null;
    observedCurrencyCode?: string | null;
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

  const observedPriceSum = params.snapshot.priceSum;
  const observedCurrencyCode = params.snapshot.currencyCode;

  if (decision.action === 'skip') {
    try {
      await recordSkip({
        candidate: params.candidate,
        outcome: decision.outcome,
        detail: decision.detail,
        checkIn: decision.checkIn,
        checkOut: decision.checkOut,
        roomSlug: decision.roomSlug,
        nights: decision.nights,
        objectId: decision.objectId ?? params.snapshot.objectId,
        observedPriceSum:
          decision.observedPriceSum ?? observedPriceSum,
        observedCurrencyCode:
          decision.observedCurrencyCode ?? observedCurrencyCode,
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
      previousNights: params.candidate.nights,
      previousTotalPrice: params.candidate.totalPrice,
      newCheckIn: decision.checkIn ?? null,
      newCheckOut: decision.checkOut ?? null,
      newRoomSlug: decision.roomSlug ?? null,
      newNights: decision.nights ?? null,
      newTotalPrice: params.candidate.totalPrice,
      myrentObjectId: decision.objectId ?? params.snapshot.objectId,
      observedPriceSum,
      observedCurrencyCode,
    };
  }

  try {
    const result = await applyStayUpdate({
      candidate: params.candidate,
      checkIn: decision.checkIn,
      checkOut: decision.checkOut,
      roomSlug: decision.roomSlug,
      nights: decision.nights,
      objectId: params.snapshot.objectId,
      observedPriceSum,
      observedCurrencyCode,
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
      previousNights: params.candidate.nights,
      previousTotalPrice: params.candidate.totalPrice,
      newCheckIn: decision.checkIn,
      newCheckOut: decision.checkOut,
      newRoomSlug: decision.roomSlug,
      newNights: decision.nights,
      newTotalPrice: params.candidate.totalPrice,
      myrentObjectId: params.snapshot.objectId,
      observedPriceSum,
      observedCurrencyCode,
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
        nights: decision.nights,
        objectId: params.snapshot.objectId,
        observedPriceSum,
        observedCurrencyCode,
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
      previousNights: params.candidate.nights,
      previousTotalPrice: params.candidate.totalPrice,
      newCheckIn: decision.checkIn,
      newCheckOut: decision.checkOut,
      newRoomSlug: decision.roomSlug,
      newNights: decision.nights,
      newTotalPrice: params.candidate.totalPrice,
      myrentObjectId: params.snapshot.objectId,
      observedPriceSum,
      observedCurrencyCode,
    };
  }
}
