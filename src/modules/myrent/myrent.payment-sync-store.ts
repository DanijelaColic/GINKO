/**
 * Ledger za MyRent payment_add (depozit) + refund.
 * Statusne tranzicije idu isključivo preko kontroliranih putanja.
 */

import { createServerSupabaseClient } from '@/lib/supabase';
import {
  MYRENT_PAYMENT_MANUAL_RECONCILE_CONFIRM,
  type MyRentPaymentRefundSyncRecord,
  type MyRentPaymentRefundSyncStatus,
  type MyRentPaymentSyncRecord,
  type MyRentPaymentSyncStatus,
} from './myrent.payment-sync.types';

export type PaymentSyncStoreRow = MyRentPaymentSyncRecord & {
  syncLockUntil: string | null;
  myrentPaymentConfirmed: boolean;
  reconcileAudit: string | null;
};

export type PaymentClaimResult = {
  claimed: boolean;
  reason?:
    | 'already_synced'
    | 'already_claimed'
    | 'invalid_amount'
    | 'invalid_method_id'
    | 'invalid_rent_id'
    | 'error'
    | null;
  existing?: PaymentSyncStoreRow | null;
};

export type PaymentRefundStoreRow = MyRentPaymentRefundSyncRecord & {
  currencyId: number;
  saferpayOk: boolean;
  reconcileAudit: string | null;
};

export type PaymentRefundClaimResult = {
  claimed: boolean;
  reason?:
    | 'already_synced'
    | 'already_claimed'
    | 'deposit_not_recorded'
    | 'deposit_not_confirmed_in_myrent'
    | 'rent_id_mismatch'
    | 'currency_mismatch'
    | 'refund_exceeds_deposit'
    | 'invalid_amount'
    | 'invalid_provider_refund_id'
    | 'invalid_rent_id'
    | 'invalid_method_id'
    | 'error'
    | null;
  existing?: PaymentRefundStoreRow | null;
};

const TERMINAL_DEPOSIT = new Set<MyRentPaymentSyncStatus>([
  'live_ok',
  'skipped_already_paid',
]);

function canTransitionDeposit(
  from: MyRentPaymentSyncStatus | undefined,
  to: MyRentPaymentSyncStatus,
  opts?: { reconcileAudit?: string | null },
): boolean {
  if (!from) {
    return [
      'pending',
      'skipped_disabled',
      'failed',
      'skipped_duplicate',
      'uncertain',
      'live_ok',
      'skipped_already_paid',
    ].includes(to);
  }
  if (from === to) return true;
  if (TERMINAL_DEPOSIT.has(from)) return false;
  if (from === 'uncertain') {
    if (to === 'live_ok') return true;
    if (to === 'uncertain') return true;
    if (to === 'skipped_already_paid' && opts?.reconcileAudit) return true;
    return false;
  }
  return true;
}

export type MyRentPaymentSyncStore = {
  get(bookingId: string): Promise<PaymentSyncStoreRow | null>;
  /** Kontrolirani upsert — odbija ilegalne democije. */
  transitionDeposit(record: MyRentPaymentSyncRecord & {
    myrentPaymentConfirmed?: boolean;
    reconcileAudit?: string | null;
  }): Promise<PaymentSyncStoreRow>;
  claimOneShotAttempt(input: {
    bookingId: string;
    myrentRentId: string;
    paymentMethodId: number;
    amount: number;
    claimError?: string;
  }): Promise<PaymentClaimResult>;
  reconcileDepositManual(input: {
    bookingId: string;
    toStatus: 'live_ok' | 'skipped_already_paid';
    confirmToken: string;
    auditNote: string;
    myrentPaymentConfirmed?: boolean;
  }): Promise<PaymentSyncStoreRow>;
  getRefund(providerRefundId: string): Promise<PaymentRefundStoreRow | null>;
  listRefundsForBooking(bookingId: string): Promise<PaymentRefundStoreRow[]>;
  transitionRefund(record: MyRentPaymentRefundSyncRecord & {
    currencyId?: number;
    saferpayOk?: boolean;
    reconcileAudit?: string | null;
  }): Promise<PaymentRefundStoreRow>;
  claimRefundOneShotAttempt(input: {
    bookingId: string;
    providerRefundId: string;
    myrentRentId: string;
    paymentMethodId: number;
    amount: number;
    currencyId?: number;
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
    myrentPaymentConfirmed: r.myrent_payment_confirmed === true,
    reconcileAudit: (r.reconcile_audit as string | null) ?? null,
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
    currencyId: typeof r.currency_id === 'number' ? r.currency_id : 2,
    error: (r.last_error as string | null) ?? null,
    attemptedAt: r.last_attempted_at
      ? String(r.last_attempted_at)
      : String(r.updated_at ?? new Date().toISOString()),
    attemptCount: typeof r.attempt_count === 'number' ? r.attempt_count : 0,
    saferpayOk: r.saferpay_ok !== false,
    reconcileAudit: (r.reconcile_audit as string | null) ?? null,
  };
}

export function createMemoryMyRentPaymentSyncStore(): MyRentPaymentSyncStore {
  const byBooking = new Map<string, PaymentSyncStoreRow>();
  const byRefund = new Map<string, PaymentRefundStoreRow>();

  return {
    async get(bookingId) {
      return byBooking.get(bookingId) ?? null;
    },
    async transitionDeposit(record) {
      const prev = byBooking.get(record.bookingId);
      if (
        !canTransitionDeposit(prev?.status, record.status, {
          reconcileAudit: record.reconcileAudit,
        })
      ) {
        throw new Error(
          `illegal_deposit_transition:${prev?.status ?? 'null'}→${record.status}`,
        );
      }
      const confirmed =
        record.status === 'live_ok'
          ? true
          : (record.myrentPaymentConfirmed ??
            prev?.myrentPaymentConfirmed ??
            false);
      const row: PaymentSyncStoreRow = {
        ...record,
        syncLockUntil: null,
        attemptCount: record.attemptCount ?? (prev?.attemptCount ?? 0),
        myrentPaymentConfirmed: confirmed,
        reconcileAudit:
          record.reconcileAudit ?? prev?.reconcileAudit ?? null,
      };
      byBooking.set(record.bookingId, row);
      return row;
    },
    async claimOneShotAttempt(input) {
      if (!(input.amount > 0)) {
        return { claimed: false, reason: 'invalid_amount' };
      }
      if (!(input.paymentMethodId > 0)) {
        return { claimed: false, reason: 'invalid_method_id' };
      }
      if (!input.myrentRentId.trim()) {
        return { claimed: false, reason: 'invalid_rent_id' };
      }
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
        myrentPaymentConfirmed: false,
        reconcileAudit: existing?.reconcileAudit ?? null,
      };
      byBooking.set(input.bookingId, row);
      return { claimed: true, existing: row };
    },
    async reconcileDepositManual(input) {
      if (input.confirmToken !== MYRENT_PAYMENT_MANUAL_RECONCILE_CONFIRM) {
        throw new Error('missing_confirm_token');
      }
      const existing = byBooking.get(input.bookingId);
      if (!existing) throw new Error('missing_row');
      if (
        existing.status !== 'uncertain' &&
        existing.status !== 'failed' &&
        existing.status !== 'pending'
      ) {
        throw new Error('reconcile_not_allowed_from_status');
      }
      const audit = `MANUAL_RECONCILE|${new Date().toISOString()}|${input.auditNote}`;
      const row: PaymentSyncStoreRow = {
        ...existing,
        status: input.toStatus,
        myrentPaymentConfirmed: input.myrentPaymentConfirmed !== false,
        reconcileAudit: audit,
        error: audit,
        attemptedAt: new Date().toISOString(),
        syncLockUntil: null,
      };
      byBooking.set(input.bookingId, row);
      return row;
    },
    async getRefund(providerRefundId) {
      return byRefund.get(providerRefundId) ?? null;
    },
    async listRefundsForBooking(bookingId) {
      return [...byRefund.values()].filter((r) => r.bookingId === bookingId);
    },
    async transitionRefund(record) {
      const prev = byRefund.get(record.providerRefundId);
      if (prev?.status === 'live_ok' && record.status !== 'live_ok') {
        throw new Error('illegal_refund_transition:live_ok');
      }
      if (
        prev?.status === 'uncertain' &&
        record.status !== 'uncertain' &&
        record.status !== 'live_ok'
      ) {
        throw new Error(`illegal_refund_transition:uncertain→${record.status}`);
      }
      const row: PaymentRefundStoreRow = {
        ...record,
        currencyId: record.currencyId ?? prev?.currencyId ?? 2,
        saferpayOk: record.saferpayOk ?? prev?.saferpayOk ?? true,
        reconcileAudit:
          record.reconcileAudit ?? prev?.reconcileAudit ?? null,
        attemptCount: record.attemptCount ?? (prev?.attemptCount ?? 0),
      };
      byRefund.set(record.providerRefundId, row);
      return row;
    },
    async claimRefundOneShotAttempt(input) {
      if (!(input.amount > 0)) {
        return { claimed: false, reason: 'invalid_amount' };
      }
      if (!input.providerRefundId.trim()) {
        return { claimed: false, reason: 'invalid_provider_refund_id' };
      }
      if (!input.myrentRentId.trim()) {
        return { claimed: false, reason: 'invalid_rent_id' };
      }
      if (!(input.paymentMethodId > 0)) {
        return { claimed: false, reason: 'invalid_method_id' };
      }

      const deposit = byBooking.get(input.bookingId);
      if (!deposit) {
        return { claimed: false, reason: 'deposit_not_recorded' };
      }
      if (
        deposit.myrentPaymentConfirmed !== true ||
        (deposit.status !== 'live_ok' &&
          deposit.status !== 'skipped_already_paid')
      ) {
        return { claimed: false, reason: 'deposit_not_confirmed_in_myrent' };
      }
      if (deposit.myrentRentId.trim() !== input.myrentRentId.trim()) {
        return { claimed: false, reason: 'rent_id_mismatch' };
      }
      const currencyId = input.currencyId ?? 2;
      // deposit currency fixed at 2 in schema; mismatch if caller differs
      if (currencyId !== 2) {
        return { claimed: false, reason: 'currency_mismatch' };
      }

      const reserved = [...byRefund.values()]
        .filter(
          (r) =>
            r.bookingId === input.bookingId &&
            r.providerRefundId !== input.providerRefundId &&
            (r.status === 'live_ok' ||
              r.status === 'uncertain' ||
              r.status === 'pending'),
        )
        .reduce((sum, r) => sum + r.amount, 0);
      if (reserved + input.amount > deposit.amount) {
        return { claimed: false, reason: 'refund_exceeds_deposit' };
      }

      const existing = byRefund.get(input.providerRefundId);
      if (existing?.status === 'live_ok') {
        return { claimed: false, reason: 'already_synced', existing };
      }
      if (existing?.status === 'uncertain') {
        return { claimed: false, reason: 'already_claimed', existing };
      }
      // Reclaim samo statusi bez poslanog HTTP-a (usklađeno s 026).
      if (
        existing &&
        existing.status !== 'skipped_disabled' &&
        existing.status !== 'failed' &&
        existing.status !== 'pending'
      ) {
        return { claimed: false, reason: 'error', existing };
      }

      const row: PaymentRefundStoreRow = {
        bookingId: input.bookingId,
        providerRefundId: input.providerRefundId,
        status: 'uncertain',
        myrentRentId: input.myrentRentId,
        paymentMethodId: input.paymentMethodId,
        amount: input.amount,
        currencyId,
        error:
          input.claimError ??
          `MYRENT_PAYMENT_REFUND_ONE_SHOT_CLAIM|${new Date().toISOString()}|${input.providerRefundId}`,
        attemptedAt: new Date().toISOString(),
        attemptCount: (existing?.attemptCount ?? 0) + 1,
        saferpayOk: true,
        reconcileAudit: null,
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
    async transitionDeposit(record) {
      const supabase = createServerSupabaseClient();
      const { data, error } = await supabase.rpc(
        'transition_myrent_payment_sync_status',
        {
          p_booking_id: record.bookingId,
          p_to_status: record.status,
          p_myrent_rent_id: record.myrentRentId,
          p_payment_method_id: record.paymentMethodId,
          p_amount: record.amount,
          p_last_error: record.error,
          p_myrent_payment_confirmed: record.myrentPaymentConfirmed ?? null,
          p_reconcile_audit: record.reconcileAudit ?? null,
        },
      );
      if (error) throw error;
      const payload = data as {
        ok?: boolean;
        reason?: string | null;
        row?: Record<string, unknown> | null;
      } | null;
      if (!payload?.ok || !payload.row) {
        throw new Error(
          `deposit_transition_failed:${payload?.reason ?? 'unknown'}`,
        );
      }
      return rowFromDb(payload.row);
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
        reason?: PaymentClaimResult['reason'];
        row?: Record<string, unknown> | null;
      } | null;
      const existing = payload?.row ? rowFromDb(payload.row) : null;
      if (payload?.claimed) return { claimed: true, existing };
      return {
        claimed: false,
        reason: payload?.reason ?? 'error',
        existing,
      };
    },
    async reconcileDepositManual(input) {
      const supabase = createServerSupabaseClient();
      const { data, error } = await supabase.rpc(
        'reconcile_myrent_payment_sync_manual',
        {
          p_booking_id: input.bookingId,
          p_to_status: input.toStatus,
          p_confirm_token: input.confirmToken,
          p_audit_note: input.auditNote,
          p_myrent_payment_confirmed: input.myrentPaymentConfirmed !== false,
        },
      );
      if (error) throw error;
      const payload = data as {
        ok?: boolean;
        reason?: string | null;
        row?: Record<string, unknown> | null;
      } | null;
      if (!payload?.ok || !payload.row) {
        throw new Error(`reconcile_failed:${payload?.reason ?? 'unknown'}`);
      }
      return rowFromDb(payload.row);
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
    async listRefundsForBooking(bookingId) {
      const supabase = createServerSupabaseClient();
      const { data, error } = await supabase
        .from('myrent_payment_refund_sync')
        .select('*')
        .eq('booking_id', bookingId);
      if (error) throw error;
      return (data ?? []).map((r) =>
        refundRowFromDb(r as Record<string, unknown>),
      );
    },
    async transitionRefund(record) {
      const supabase = createServerSupabaseClient();
      const { data, error } = await supabase.rpc(
        'transition_myrent_payment_refund_sync_status',
        {
          p_provider_refund_id: record.providerRefundId,
          p_to_status: record.status,
          p_booking_id: record.bookingId,
          p_myrent_rent_id: record.myrentRentId,
          p_payment_method_id: record.paymentMethodId,
          p_amount: record.amount,
          p_last_error: record.error,
          p_saferpay_ok: record.saferpayOk ?? true,
          p_reconcile_audit: record.reconcileAudit ?? null,
          p_currency_id: record.currencyId ?? 2,
        },
      );
      if (error) throw error;
      const payload = data as {
        ok?: boolean;
        reason?: string | null;
        row?: Record<string, unknown> | null;
      } | null;
      if (!payload?.ok || !payload.row) {
        throw new Error(
          `refund_transition_failed:${payload?.reason ?? 'unknown'}`,
        );
      }
      return refundRowFromDb(payload.row);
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
          p_currency_id: input.currencyId ?? 2,
        },
      );
      if (error) throw error;
      const payload = data as {
        claimed?: boolean;
        reason?: PaymentRefundClaimResult['reason'];
        row?: Record<string, unknown> | null;
      } | null;
      const existing = payload?.row ? refundRowFromDb(payload.row) : null;
      if (payload?.claimed) return { claimed: true, existing };
      return {
        claimed: false,
        reason: payload?.reason ?? 'error',
        existing,
      };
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
