export type MyRentPaymentSyncStatus =
  | 'pending'
  | 'live_ok'
  | 'skipped_disabled'
  | 'skipped_duplicate'
  | 'skipped_already_paid'
  | 'uncertain'
  | 'failed';

export type MyRentPaymentSyncRecord = {
  bookingId: string;
  status: MyRentPaymentSyncStatus;
  myrentRentId: string;
  paymentMethodId: number;
  amount: number;
  error: string | null;
  attemptedAt: string;
  attemptCount: number;
  myrentPaymentConfirmed?: boolean;
  reconcileAudit?: string | null;
};

export type MyRentPaymentSyncResult = {
  record: MyRentPaymentSyncRecord;
  adminAlert: {
    type: 'myrent_payment_sync_uncertain';
    bookingId: string;
    message: string;
  } | null;
};

export type MyRentPaymentAddPayload = {
  rent_id: number;
  /** Pozitivan EUR iznos (do 2 decimale). JSON number, ne string. */
  price: number;
  payment_method_id: number;
  currency_id: number;
  exchange: number;
  /** 1=depozit, -1=refund. 0 samo legacy ledger. */
  direction: number;
  paid: 'Y' | 'N';
  price_with_tax?: 'Y' | 'N';
};

export type MyRentPaymentRefundSyncStatus =
  | 'pending'
  | 'live_ok'
  | 'skipped_disabled'
  | 'skipped_duplicate'
  | 'uncertain'
  | 'failed';

export type MyRentPaymentRefundSyncRecord = {
  bookingId: string;
  providerRefundId: string;
  status: MyRentPaymentRefundSyncStatus;
  myrentRentId: string;
  paymentMethodId: number;
  amount: number;
  currencyId?: number;
  error: string | null;
  attemptedAt: string;
  attemptCount: number;
  saferpayOk?: boolean;
  reconcileAudit?: string | null;
};

export type MyRentPaymentRefundSyncResult = {
  record: MyRentPaymentRefundSyncRecord;
  adminAlert: {
    type:
      | 'myrent_payment_refund_sync_uncertain'
      | 'myrent_payment_refund_needs_manual';
    bookingId: string;
    providerRefundId: string;
    message: string;
  } | null;
};

/** Negativan, nula, ne-finite ili izvan numeric(10,2) raspona. */
export const MYRENT_PAYMENT_AMOUNT_INVALID = 'myrent_payment_amount_invalid';

/**
 * Više od 2 stvarne decimale (npr. 21.501).
 * Ne koristi se za floating-point šum oko valjanih 2-decimalnih iznosa.
 */
export const MYRENT_PAYMENT_AMOUNT_TOO_MANY_DECIMALS =
  'myrent_payment_amount_too_many_decimals';

/** @deprecated Koristi MYRENT_PAYMENT_AMOUNT_TOO_MANY_DECIMALS / INVALID. */
export const MYRENT_PAYMENT_AMOUNT_DECIMAL_BLOCKER =
  MYRENT_PAYMENT_AMOUNT_TOO_MANY_DECIMALS;

export const MYRENT_PAYMENT_MANUAL_RECONCILE_CONFIRM =
  'I_CONFIRM_MYRENT_PAYMENT_STATE';
