/**
 * Trajni Saferpay refund claim ledger (DB RPC).
 * Claim mora biti commitan PRIJE vanjskog HTTP poziva — ne advisory lock.
 */

import { createServerSupabaseClient } from '@/lib/supabase';
import {
  SAFERPAY_REFUND_MANUAL_RECONCILE_CONFIRM,
  type SaferpayRefundClaimReason,
  type SaferpayRefundClaimResult,
  type SaferpayRefundOperationRow,
} from './saferpay-refund-claim.types';

type RpcJson = Record<string, unknown>;

function asRow(raw: unknown): SaferpayRefundOperationRow | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.operation_id !== 'string') return null;
  return {
    id: String(r.id),
    operation_id: r.operation_id,
    payment_intent_id: String(r.payment_intent_id),
    booking_id: (r.booking_id as string | null) ?? null,
    amount_cents: Number(r.amount_cents),
    currency: String(r.currency ?? 'eur'),
    status: r.status as SaferpayRefundOperationRow['status'],
    capture_id: String(r.capture_id),
    saferpay_request_id: String(r.saferpay_request_id),
    saferpay_retry_indicator: Number(r.saferpay_retry_indicator ?? 0),
    provider_refund_id: (r.provider_refund_id as string | null) ?? null,
    provider_refund_status: (r.provider_refund_status as string | null) ?? null,
    last_error: (r.last_error as string | null) ?? null,
    reconcile_audit: (r.reconcile_audit as string | null) ?? null,
    metadata: (r.metadata as Record<string, unknown>) ?? {},
    claimed_at: String(r.claimed_at ?? ''),
    http_started_at: (r.http_started_at as string | null) ?? null,
    completed_at: (r.completed_at as string | null) ?? null,
    created_at: String(r.created_at ?? ''),
    updated_at: String(r.updated_at ?? ''),
  };
}

function parseClaim(data: unknown): SaferpayRefundClaimResult {
  const d = (data ?? {}) as RpcJson;
  return {
    claimed: Boolean(d.claimed),
    reason: (d.reason as SaferpayRefundClaimReason) ?? (d.claimed ? null : 'error'),
    row: asRow(d.row),
    reservedCents:
      typeof d.reserved_cents === 'number' ? d.reserved_cents : undefined,
    availableCents:
      typeof d.available_cents === 'number' ? d.available_cents : undefined,
    availableCentsAfter:
      typeof d.available_cents_after === 'number'
        ? d.available_cents_after
        : undefined,
    intentAmountCents:
      typeof d.intent_amount_cents === 'number'
        ? d.intent_amount_cents
        : undefined,
    requestedCents:
      typeof d.requested_cents === 'number' ? d.requested_cents : undefined,
    inflightCount:
      typeof d.inflight_count === 'number' ? d.inflight_count : undefined,
    paymentStatus:
      typeof d.payment_status === 'string' ? d.payment_status : undefined,
  };
}

export async function claimSaferpayRefundOperation(input: {
  paymentIntentId: string;
  amountCents: number;
  currency: string;
  captureId: string;
  operationId: string;
  bookingId?: string | null;
}): Promise<SaferpayRefundClaimResult> {
  const supabase = createServerSupabaseClient();
  const { data, error } = await supabase.rpc('claim_saferpay_refund_operation', {
    p_payment_intent_id: input.paymentIntentId,
    p_amount_cents: input.amountCents,
    p_currency: input.currency,
    p_capture_id: input.captureId,
    p_operation_id: input.operationId,
    p_booking_id: input.bookingId ?? null,
  });
  if (error) throw error;
  return parseClaim(data);
}

export async function markSaferpayRefundHttpStarted(
  operationId: string,
): Promise<{ ok: boolean; reason?: string; row?: SaferpayRefundOperationRow | null }> {
  const supabase = createServerSupabaseClient();
  const { data, error } = await supabase.rpc(
    'mark_saferpay_refund_operation_http_started',
    { p_operation_id: operationId },
  );
  if (error) throw error;
  const d = (data ?? {}) as RpcJson;
  return {
    ok: Boolean(d.ok),
    reason: typeof d.reason === 'string' ? d.reason : undefined,
    row: asRow(d.row),
  };
}

export async function completeSaferpayRefundOperation(input: {
  operationId: string;
  providerRefundId: string;
  providerRefundStatus?: string | null;
  metadata?: Record<string, unknown>;
}): Promise<{
  ok: boolean;
  reason?: string;
  row?: SaferpayRefundOperationRow | null;
}> {
  const supabase = createServerSupabaseClient();
  const { data, error } = await supabase.rpc('complete_saferpay_refund_operation', {
    p_operation_id: input.operationId,
    p_provider_refund_id: input.providerRefundId,
    p_provider_refund_status: input.providerRefundStatus ?? null,
    p_metadata: input.metadata ?? {},
  });
  if (error) throw error;
  const d = (data ?? {}) as RpcJson;
  return {
    ok: Boolean(d.ok),
    reason: typeof d.reason === 'string' ? d.reason : undefined,
    row: asRow(d.row),
  };
}

export async function failSaferpayRefundOperation(input: {
  operationId: string;
  lastError: string;
  allowFromUncertain?: boolean;
}): Promise<{ ok: boolean; reason?: string; row?: SaferpayRefundOperationRow | null }> {
  const supabase = createServerSupabaseClient();
  const { data, error } = await supabase.rpc('fail_saferpay_refund_operation', {
    p_operation_id: input.operationId,
    p_last_error: input.lastError,
    p_allow_from_uncertain: input.allowFromUncertain ?? false,
  });
  if (error) throw error;
  const d = (data ?? {}) as RpcJson;
  return {
    ok: Boolean(d.ok),
    reason: typeof d.reason === 'string' ? d.reason : undefined,
    row: asRow(d.row),
  };
}

export async function annotateSaferpayRefundUncertain(input: {
  operationId: string;
  lastError: string;
  providerRefundId?: string | null;
  providerRefundStatus?: string | null;
  metadata?: Record<string, unknown>;
}): Promise<{ ok: boolean; reason?: string; row?: SaferpayRefundOperationRow | null }> {
  const supabase = createServerSupabaseClient();
  const { data, error } = await supabase.rpc(
    'annotate_saferpay_refund_operation_uncertain',
    {
      p_operation_id: input.operationId,
      p_last_error: input.lastError,
      p_provider_refund_id: input.providerRefundId ?? null,
      p_provider_refund_status: input.providerRefundStatus ?? null,
      p_metadata: input.metadata ?? {},
    },
  );
  if (error) throw error;
  const d = (data ?? {}) as RpcJson;
  return {
    ok: Boolean(d.ok),
    reason: typeof d.reason === 'string' ? d.reason : undefined,
    row: asRow(d.row),
  };
}

export async function reconcileSaferpayRefundOperationManual(input: {
  operationId: string;
  toStatus: 'succeeded' | 'failed';
  auditNote: string;
  providerRefundId?: string | null;
  providerRefundStatus?: string | null;
  confirmToken?: string;
}): Promise<{ ok: boolean; reason?: string; row?: SaferpayRefundOperationRow | null }> {
  const supabase = createServerSupabaseClient();
  const { data, error } = await supabase.rpc(
    'reconcile_saferpay_refund_operation_manual',
    {
      p_operation_id: input.operationId,
      p_to_status: input.toStatus,
      p_confirm_token:
        input.confirmToken ?? SAFERPAY_REFUND_MANUAL_RECONCILE_CONFIRM,
      p_audit_note: input.auditNote,
      p_provider_refund_id: input.providerRefundId ?? null,
      p_provider_refund_status: input.providerRefundStatus ?? null,
    },
  );
  if (error) throw error;
  const d = (data ?? {}) as RpcJson;
  return {
    ok: Boolean(d.ok),
    reason: typeof d.reason === 'string' ? d.reason : undefined,
    row: asRow(d.row),
  };
}

export async function getSaferpayRefundOperationsByIntent(
  paymentIntentId: string,
): Promise<SaferpayRefundOperationRow[]> {
  const supabase = createServerSupabaseClient();
  const { data, error } = await supabase
    .from('saferpay_refund_operations')
    .select('*')
    .eq('payment_intent_id', paymentIntentId)
    .order('claimed_at', { ascending: true });
  if (error) throw error;
  return (data ?? [])
    .map((row) => asRow(row))
    .filter((row): row is SaferpayRefundOperationRow => row !== null);
}
