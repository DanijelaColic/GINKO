/**
 * Ledger za MyRent payment_add (depozit) + refund.
 */

import { createServerSupabaseClient } from '@/lib/supabase';
import type {
  MyRentPaymentRefundSyncRecord,
  MyRentPaymentRefundSyncStatus,
  MyRentPaymentSyncRecord,
  MyRentPaymentSyncStatus,
} from './myrent.payment-sync.types';

export type PaymentSyncStoreRow = MyRentPaymentSyncRecord & {
  syncLockUntil: string | null;
};

export type PaymentClaimResult = {
  claimed: boolean;
  reason?: 'already_synced' | 'already_claimed' | 'error' | null;
  existing?: PaymentSyncStoreRow | null;
};

export type PaymentRefundStoreRow = MyRentPaymentRefundSyncRecord;

export type PaymentRefundClaimResult = {
  claimed: boolean;
  reason?: 'already_synced' | 'already_claimed' | 'error' | null;
  existing?: PaymentRefundStoreRow | null;
};

export type MyRentPaymentSyncStore = {
  get(bookingId: string): Promise<PaymentSyncStoreRow | null>;
  save(record: MyRentPaymentSyncRecord): Promise<void>;
  /**
   * Atomski one-shot claim: status=uncertain PRIJE HTTP-a.
   * live_ok / uncertain / skipped_already_paid blokiraju novi claim.
   */
  claimOneShotAttempt(input: {
    bookingId: string;
    myrentRentId: string;
    paymentMethodId: number;
    amount: number;
    claimError?: string;
  }): Promise<PaymentClaimResult>;
  /** Ručna potvrda da je uplata već u MyRent UI — bez POST-a. */
  markAlreadyPaidManual(input: {
    bookingId: string;
    myrentRentId: string;
    paymentMethodId: number;
    amount: number;
    note: string;
  }): Promise<MyRentPaymentSyncRecord>;
  getRefund(
    providerRefundId: string,
  ): Promise<PaymentRefundStoreRow | null>;
  saveRefund(record: MyRentPaymentRefundSyncRecord): Promise<void>;
  claimRefundOneShotAttempt(input: {
    bookingId: string;
    providerRefundId: string;
    myrentRentId: string;
    paymentMethodId: number;
    amount: number;
    claimError?: string;
  }): Promise<PaymentRefundClaimResult>;
  resetForTests?(): void;
};

function rowFromDb(r: Record<string, unknown>): PaymentSyncStoreRow {
  return {
    bookingId: String(r.booking_id),
    status: r.status as MyRentPaymentSyncStatus,
    myrentRentId: String(r.myrent_rent_id),
    paymentMethodId: Number(r.payment_method_id),
    amount: Number(r.amount),
    error: (r.last_error as string | null) ?? null,
    attemptedAt: r.last_attempted_at
      ? String(r.last_attempted_at)
      : String(r.updated_at ?? new Date().toISOString()),
    attemptCount: typeof r.attempt_count === 'number' ? r.attempt_count : 0,
    syncLockUntil: r.sync_lock_until ? String(r.sync_lock_until) : null,
  };
}

function refundRowFromDb(r: Record<string, unknown>): PaymentRefundStoreRow {
  return {
    bookingId: String(r.booking_id),
    providerRefundId: String(r.provider_refund_id),
    status: r.status as MyRentPaymentRefundSyncStatus,
    myrentRentId: String(r.myrent_rent_id),
    paymentMethodId: Number(r.payment_method_id),
    amount: Number(r.amount),
    error: (r.last_error as string | null) ?? null,
    attemptedAt: r.last_attempted_at
      ? String(r.last_attempted_at)
      : String(r.updated_at ?? new Date().toISOString()),
    attemptCount: typeof r.attempt_count === 'number' ? r.attempt_count : 0,
  };
}

export function createMemoryMyRentPaymentSyncStore(): MyRentPaymentSyncStore {
  const byBooking = new Map<string, PaymentSyncStoreRow>();
  const byRefund = new Map<string, PaymentRefundStoreRow>();

  return {
    async get(bookingId) {
      return byBooking.get(bookingId) ?? null;
    },
    async save(record) {
      const prev = byBooking.get(record.bookingId);
      byBooking.set(record.bookingId, {
        ...record,
        syncLockUntil: null,
        attemptCount: record.attemptCount ?? (prev?.attemptCount ?? 0),
      });
    },
    async claimOneShotAttempt(input) {
      const existing = byBooking.get(input.bookingId);
      if (
        existing?.status === 'live_ok' ||
        existing?.status === 'skipped_already_paid'
      ) {
        return { claimed: false, reason: 'already_synced', existing };
      }
      if (existing?.status === 'uncertain') {
        return { claimed: false, reason: 'already_claimed', existing };
      }
      const row: PaymentSyncStoreRow = {
        bookingId: input.bookingId,
        status: 'uncertain',
        myrentRentId: input.myrentRentId,
        paymentMethodId: input.paymentMethodId,
        amount: input.amount,
        error:
          input.claimError ??
          `MYRENT_PAYMENT_ONE_SHOT_CLAIM|${new Date().toISOString()}|${input.bookingId}`,
        attemptedAt: new Date().toISOString(),
        attemptCount: (existing?.attemptCount ?? 0) + 1,
        syncLockUntil: null,
      };
      byBooking.set(input.bookingId, row);
      return { claimed: true, existing: row };
    },
    async markAlreadyPaidManual(input) {
      const record: MyRentPaymentSyncRecord = {
        bookingId: input.bookingId,
        status: 'skipped_already_paid',
        myrentRentId: input.myrentRentId,
        paymentMethodId: input.paymentMethodId,
        amount: input.amount,
        error: input.note,
        attemptedAt: new Date().toISOString(),
        attemptCount: (byBooking.get(input.bookingId)?.attemptCount ?? 0) + 1,
      };
      await this.save(record);
      return record;
    },
    async getRefund(providerRefundId) {
      return byRefund.get(providerRefundId) ?? null;
    },
    async saveRefund(record) {
      byRefund.set(record.providerRefundId, record);
    },
    async claimRefundOneShotAttempt(input) {
      const existing = byRefund.get(input.providerRefundId);
      if (existing?.status === 'live_ok') {
        return { claimed: false, reason: 'already_synced', existing };
      }
      if (existing?.status === 'uncertain') {
        return { claimed: false, reason: 'already_claimed', existing };
      }
      const row: PaymentRefundStoreRow = {
        bookingId: input.bookingId,
        providerRefundId: input.providerRefundId,
        status: 'uncertain',
        myrentRentId: input.myrentRentId,
        paymentMethodId: input.paymentMethodId,
        amount: input.amount,
        error:
          input.claimError ??
          `MYRENT_PAYMENT_REFUND_ONE_SHOT_CLAIM|${new Date().toISOString()}|${input.providerRefundId}`,
        attemptedAt: new Date().toISOString(),
        attemptCount: (existing?.attemptCount ?? 0) + 1,
      };
      byRefund.set(input.providerRefundId, row);
      return { claimed: true, existing: row };
    },
    resetForTests() {
      byBooking.clear();
      byRefund.clear();
    },
  };
}

export function createSupabaseMyRentPaymentSyncStore(): MyRentPaymentSyncStore {
  return {
    async get(bookingId) {
      const supabase = createServerSupabaseClient();
      const { data, error } = await supabase
        .from('myrent_payment_sync')
        .select('*')
        .eq('booking_id', bookingId)
        .maybeSingle();
      if (error) throw error;
      return data ? rowFromDb(data as Record<string, unknown>) : null;
    },
    async save(record) {
      const supabase = createServerSupabaseClient();
      const existing = await this.get(record.bookingId);
      const attemptCount =
        record.attemptCount ?? (existing?.attemptCount ?? 0) + 1;
      const { error } = await supabase.from('myrent_payment_sync').upsert(
        {
          booking_id: record.bookingId,
          status: record.status,
          myrent_rent_id: record.myrentRentId,
          payment_method_id: record.paymentMethodId,
          amount: record.amount,
          last_error: record.error,
          attempt_count: attemptCount,
          last_attempted_at: record.attemptedAt,
          sync_lock_until: null,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'booking_id' },
      );
      if (error) throw error;
    },
    async claimOneShotAttempt(input) {
      const supabase = createServerSupabaseClient();
      const { data, error } = await supabase.rpc(
        'claim_myrent_payment_sync_attempt',
        {
          p_booking_id: input.bookingId,
          p_myrent_rent_id: input.myrentRentId,
          p_payment_method_id: input.paymentMethodId,
          p_amount: input.amount,
          p_claim_error: input.claimError ?? null,
        },
      );
      if (error) throw error;
      const payload = data as {
        claimed?: boolean;
        reason?: 'already_synced' | 'already_claimed' | 'error' | null;
        row?: Record<string, unknown> | null;
      } | null;
      const existing = payload?.row ? rowFromDb(payload.row) : null;
      if (payload?.claimed) {
        return { claimed: true, existing };
      }
      const reasonRaw = payload?.reason;
      const reason =
        reasonRaw === 'already_synced' ||
        reasonRaw === 'already_claimed' ||
        reasonRaw === 'error'
          ? reasonRaw
          : 'error';
      return { claimed: false, reason, existing };
    },
    async markAlreadyPaidManual(input) {
      const record: MyRentPaymentSyncRecord = {
        bookingId: input.bookingId,
        status: 'skipped_already_paid',
        myrentRentId: input.myrentRentId,
        paymentMethodId: input.paymentMethodId,
        amount: input.amount,
        error: input.note,
        attemptedAt: new Date().toISOString(),
        attemptCount: 0,
      };
      await this.save(record);
      return record;
    },
    async getRefund(providerRefundId) {
      const supabase = createServerSupabaseClient();
      const { data, error } = await supabase
        .from('myrent_payment_refund_sync')
        .select('*')
        .eq('provider_refund_id', providerRefundId)
        .maybeSingle();
      if (error) throw error;
      return data ? refundRowFromDb(data as Record<string, unknown>) : null;
    },
    async saveRefund(record) {
      const supabase = createServerSupabaseClient();
      const existing = await this.getRefund(record.providerRefundId);
      const attemptCount =
        record.attemptCount ?? (existing?.attemptCount ?? 0) + 1;
      const { error } = await supabase.from('myrent_payment_refund_sync').upsert(
        {
          booking_id: record.bookingId,
          provider_refund_id: record.providerRefundId,
          status: record.status,
          myrent_rent_id: record.myrentRentId,
          payment_method_id: record.paymentMethodId,
          amount: record.amount,
          direction: 0,
          last_error: record.error,
          attempt_count: attemptCount,
          last_attempted_at: record.attemptedAt,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'provider_refund_id' },
      );
      if (error) throw error;
    },
    async claimRefundOneShotAttempt(input) {
      const supabase = createServerSupabaseClient();
      const { data, error } = await supabase.rpc(
        'claim_myrent_payment_refund_sync_attempt',
        {
          p_booking_id: input.bookingId,
          p_provider_refund_id: input.providerRefundId,
          p_myrent_rent_id: input.myrentRentId,
          p_payment_method_id: input.paymentMethodId,
          p_amount: input.amount,
          p_claim_error: input.claimError ?? null,
        },
      );
      if (error) throw error;
      const payload = data as {
        claimed?: boolean;
        reason?: 'already_synced' | 'already_claimed' | 'error' | null;
        row?: Record<string, unknown> | null;
      } | null;
      const existing = payload?.row ? refundRowFromDb(payload.row) : null;
      if (payload?.claimed) {
        return { claimed: true, existing };
      }
      const reasonRaw = payload?.reason;
      const reason =
        reasonRaw === 'already_synced' ||
        reasonRaw === 'already_claimed' ||
        reasonRaw === 'error'
          ? reasonRaw
          : 'error';
      return { claimed: false, reason, existing };
    },
  };
}

let defaultStore: MyRentPaymentSyncStore | null = null;

export function getMyRentPaymentSyncStore(): MyRentPaymentSyncStore {
  if (!defaultStore) {
    defaultStore = createSupabaseMyRentPaymentSyncStore();
  }
  return defaultStore;
}

export function setMyRentPaymentSyncStoreForTests(
  store: MyRentPaymentSyncStore | null,
): void {
  defaultStore = store;
}
