/** Statusi trajnog Saferpay refund claim ledgera. */
export type SaferpayRefundOperationStatus =
  | 'pending'
  | 'uncertain'
  | 'succeeded'
  | 'failed';

export type SaferpayRefundOperationRow = {
  id: string;
  operation_id: string;
  payment_intent_id: string;
  booking_id: string | null;
  amount_cents: number;
  currency: string;
  status: SaferpayRefundOperationStatus;
  capture_id: string;
  saferpay_request_id: string;
  saferpay_retry_indicator: number;
  provider_refund_id: string | null;
  provider_refund_status: string | null;
  last_error: string | null;
  reconcile_audit: string | null;
  metadata: Record<string, unknown>;
  claimed_at: string;
  http_started_at: string | null;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
};

export type SaferpayRefundClaimReason =
  | 'already_claimed'
  | 'already_succeeded'
  | 'already_fully_refunded'
  | 'amount_exceeded'
  | 'parallel_in_flight'
  | 'payment_intent_not_found'
  | 'payment_not_succeeded'
  | 'invalid_payment_intent'
  | 'invalid_amount'
  | 'invalid_operation_id'
  | 'invalid_capture_id'
  | 'operation_id_conflict'
  | 'operation_failed_use_new_id'
  | 'error'
  | null;

export type SaferpayRefundClaimResult = {
  claimed: boolean;
  reason: SaferpayRefundClaimReason;
  row?: SaferpayRefundOperationRow | null;
  reservedCents?: number;
  availableCents?: number;
  availableCentsAfter?: number;
  intentAmountCents?: number;
  requestedCents?: number;
  inflightCount?: number;
  paymentStatus?: string;
};

export const SAFERPAY_REFUND_MANUAL_RECONCILE_CONFIRM =
  'I_CONFIRM_SAFERPAY_REFUND_STATE' as const;

/** Greške koje admin UI / API smiju prikazati bez retry CTA. */
export class SaferpayRefundClaimError extends Error {
  code: Exclude<SaferpayRefundClaimReason, null> | 'uncertain_outcome' | 'local_persist_failed';
  operationId?: string;
  availableCents?: number;

  constructor(
    code: SaferpayRefundClaimError['code'],
    message: string,
    opts?: { operationId?: string; availableCents?: number },
  ) {
    super(message);
    this.name = 'SaferpayRefundClaimError';
    this.code = code;
    this.operationId = opts?.operationId;
    this.availableCents = opts?.availableCents;
  }
}
