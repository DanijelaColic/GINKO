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
  price: number;
  payment_method_id: number;
  currency_id: number;
  exchange: number;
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

/**
 * MyRent Add Payment docs tipiziraju `price` kao int32.
 * Decimalni format (npr. 21.50) nije nedvosmisleno dokumentiran → blocker.
 */
export const MYRENT_PAYMENT_AMOUNT_DECIMAL_BLOCKER =
  'myrent_payment_amount_decimal_undocumented';

export const MYRENT_PAYMENT_MANUAL_RECONCILE_CONFIRM =
  'I_CONFIRM_MYRENT_PAYMENT_STATE';
