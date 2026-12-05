/**
 * Ledger Ginko → MyRent outbound cancel.
 * Claim postavlja uncertain PRIJE HTTP-a; terminalni statusi se ne demotiraju.
 */

import { createServerSupabaseClient } from '@/lib/supabase';
import type {
  MyRentOutboundCancelRecord,
  MyRentOutboundCancelStatus,
} from './myrent.outbound-cancel.types';

export type OutboundCancelStoreRow = MyRentOutboundCancelRecord & {
  syncLockUntil: string | null;
  reconcileAudit: string | null;
};

export type OutboundCancelClaimResult = {
  claimed: boolean;
  reason?:
    | 'already_synced'
    | 'already_claimed'
    | 'invalid_rent_id'
    | 'missing_guid'
    | 'error'
    | null;
  existing?: OutboundCancelStoreRow | null;
};

const TERMINAL = new Set<MyRentOutboundCancelStatus>([
  'live_ok',
  'skipped_no_myrent_rent',
  'skipped_already_inactive',
  'skipped_protected_rent',
]);

function canTransition(
  from: MyRentOutboundCancelStatus | undefined,
  to: MyRentOutboundCancelStatus,
): boolean {
  if (!from) return true;
  if (from === to) return true;
  if (TERMINAL.has(from)) return false;
  if (from === 'uncertain') {
    return (
      to === 'live_ok' ||
      to === 'uncertain' ||
      to === 'failed' ||
      to === 'skipped_method_unconfirmed' ||
      to === 'skipped_already_inactive' ||
      to === 'skipped_protected_rent'
    );
  }
  return true;
}

function mapRow(r: Record<string, unknown>): OutboundCancelStoreRow {
  return {
    bookingId: String(r.booking_id),
    status: r.status as MyRentOutboundCancelStatus,
    myrentRentId:
      typeof r.myrent_rent_id === 'string' ? r.myrent_rent_id : null,
    myrentRentGuid:
      typeof r.myrent_rent_guid === 'string' ? r.myrent_rent_guid : null,
    error: typeof r.last_error === 'string' ? r.last_error : null,
    attemptCount: Number(r.attempt_count ?? 0),
    attemptedAt:
      typeof r.last_attempted_at === 'string' ? r.last_attempted_at : null,
    myrentCancelConfirmed: r.myrent_cancel_confirmed === true,
    holdAvailability: r.hold_availability !== false,
    syncLockUntil:
      typeof r.sync_lock_until === 'string' ? r.sync_lock_until : null,
    reconcileAudit:
      typeof r.reconcile_audit === 'string' ? r.reconcile_audit : null,
  };
}

export type MyRentOutboundCancelStore = {
  get(bookingId: string): Promise<OutboundCancelStoreRow | null>;
  transition(
    record: MyRentOutboundCancelRecord & { reconcileAudit?: string | null },
  ): Promise<OutboundCancelStoreRow>;
  claimAttempt(input: {
    bookingId: string;
    myrentRentId: string;
    myrentRentGuid: string;
  }): Promise<OutboundCancelClaimResult>;
};

export function createMemoryMyRentOutboundCancelStore(): MyRentOutboundCancelStore {
  const rows = new Map<string, OutboundCancelStoreRow>();
  const locks = new Map<string, Promise<void>>();

  async function withLock<T>(bookingId: string, fn: () => Promise<T>): Promise<T> {
    const prev = locks.get(bookingId) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    locks.set(
      bookingId,
      prev.then(() => gate),
    );
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  return {
    async get(bookingId) {
      return rows.get(bookingId) ?? null;
    },
    async transition(record) {
      return withLock(record.bookingId, async () => {
        const existing = rows.get(record.bookingId);
        if (!canTransition(existing?.status, record.status)) {
          throw new Error(
            `illegal_outbound_cancel_transition:${existing?.status}->${record.status}`,
          );
        }
        const next: OutboundCancelStoreRow = {
          ...record,
          syncLockUntil: existing?.syncLockUntil ?? null,
          reconcileAudit: record.reconcileAudit ?? existing?.reconcileAudit ?? null,
        };
        rows.set(record.bookingId, next);
        return next;
      });
    },
    async claimAttempt(input) {
      return withLock(input.bookingId, async () => {
        const rentId = input.myrentRentId.trim();
        const guid = input.myrentRentGuid.trim();
        if (!rentId) {
          return { claimed: false, reason: 'invalid_rent_id' };
        }
        if (!guid) {
          return { claimed: false, reason: 'missing_guid' };
        }
        const existing = rows.get(input.bookingId) ?? null;
        if (existing?.status === 'live_ok') {
          return { claimed: false, reason: 'already_synced', existing };
        }
        if (existing?.status === 'uncertain') {
          return { claimed: false, reason: 'already_claimed', existing };
        }
        const now = new Date().toISOString();
        const next: OutboundCancelStoreRow = {
          bookingId: input.bookingId,
          status: 'uncertain',
          myrentRentId: rentId,
          myrentRentGuid: guid,
          error: null,
          attemptCount: (existing?.attemptCount ?? 0) + 1,
          attemptedAt: now,
          myrentCancelConfirmed: false,
          holdAvailability: true,
          syncLockUntil: null,
          reconcileAudit: null,
        };
        rows.set(input.bookingId, next);
        return { claimed: true, existing: next };
      });
    },
  };
}

function createSupabaseMyRentOutboundCancelStore(): MyRentOutboundCancelStore {
  return {
    async get(bookingId) {
      const supabase = createServerSupabaseClient();
      const { data, error } = await supabase
        .from('myrent_outbound_cancel_sync')
        .select('*')
        .eq('booking_id', bookingId)
        .maybeSingle();
      if (error) throw error;
      return data ? mapRow(data as Record<string, unknown>) : null;
    },
    async transition(record) {
      const supabase = createServerSupabaseClient();
      const { data, error } = await supabase.rpc(
        'transition_myrent_outbound_cancel_sync',
        {
          p_booking_id: record.bookingId,
          p_to_status: record.status,
          p_myrent_rent_id: record.myrentRentId,
          p_myrent_rent_guid: record.myrentRentGuid,
          p_last_error: record.error,
          p_attempt_count: record.attemptCount,
          p_myrent_cancel_confirmed: record.myrentCancelConfirmed,
          p_hold_availability: record.holdAvailability,
          p_reconcile_audit: record.reconcileAudit ?? null,
        },
      );
      if (error) throw error;
      const row = Array.isArray(data) ? data[0] : data;
      if (!row || typeof row !== 'object') {
        throw new Error('transition_myrent_outbound_cancel_sync empty');
      }
      return mapRow(row as Record<string, unknown>);
    },
    async claimAttempt(input) {
      const supabase = createServerSupabaseClient();
      const { data, error } = await supabase.rpc(
        'claim_myrent_outbound_cancel_sync_attempt',
        {
          p_booking_id: input.bookingId,
          p_myrent_rent_id: input.myrentRentId,
          p_myrent_rent_guid: input.myrentRentGuid,
        },
      );
      if (error) {
        // 023 vraća claimed:false samo za booking unique. Ostale SQL greške
        // ostaju greške — ne pretvaraju se u tihi claim miss.
        throw error;
      }
      const payload = Array.isArray(data) ? data[0] : data;
      if (!payload || typeof payload !== 'object') {
        return { claimed: false, reason: 'error' };
      }
      const o = payload as Record<string, unknown>;
      const claimed = o.claimed === true;
      const reason =
        typeof o.reason === 'string'
          ? (o.reason as OutboundCancelClaimResult['reason'])
          : null;
      const existingRaw = o.existing;
      const existing =
        existingRaw && typeof existingRaw === 'object'
          ? mapRow(existingRaw as Record<string, unknown>)
          : null;
      return { claimed, reason, existing };
    },
  };
}

let store: MyRentOutboundCancelStore | null = null;

export function getMyRentOutboundCancelStore(): MyRentOutboundCancelStore {
  if (!store) store = createSupabaseMyRentOutboundCancelStore();
  return store;
}

export function setMyRentOutboundCancelStoreForTests(
  next: MyRentOutboundCancelStore | null,
): void {
  store = next;
}
