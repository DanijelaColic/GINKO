/**
 * Ginko → MyRent outbound cancel ledger tipovi.
 * Odvojeno od inbound cancel i od payment/refund synca.
 */

export type MyRentOutboundCancelStatus =
  | 'pending'
  | 'uncertain'
  | 'live_ok'
  | 'failed'
  | 'skipped_disabled'
  | 'skipped_no_myrent_rent'
  | 'skipped_already_inactive'
  | 'skipped_method_unconfirmed'
  | 'skipped_protected_rent';

export type MyRentOutboundCancelRecord = {
  bookingId: string;
  status: MyRentOutboundCancelStatus;
  myrentRentId: string | null;
  myrentRentGuid: string | null;
  error: string | null;
  attemptCount: number;
  attemptedAt: string | null;
  myrentCancelConfirmed: boolean;
  /** true dok Ginko termin mora ostati zauzet jer MyRent cancel nije potvrđen */
  holdAvailability: boolean;
};

export type MyRentOutboundCancelResult = {
  record: MyRentOutboundCancelRecord;
  dryRun: boolean;
  ginkoCancelled: boolean;
  adminAlert: {
    type: 'myrent_outbound_cancel_unconfirmed';
    bookingId: string;
    message: string;
  } | null;
};

/** Admin mora eksplicitno potvrditi MyRent outbound cancel. */
export const MYRENT_OUTBOUND_CANCEL_ADMIN_CONFIRM =
  'I_CONFIRM_GINKO_AND_MYRENT_CANCEL';

/**
 * Potvrđeno (MyRent support): POST /user/rent_save s active="N".
 * rent_del / rent_status ostaju u tipu samo kao blokirani legacy aliasi.
 * Default unconfirmed → transport ne šalje HTTP.
 */
export type MyRentOutboundCancelMethod =
  | 'unconfirmed'
  | 'rent_save_active_n'
  | 'rent_del'
  | 'rent_status';

export const MYRENT_OUTBOUND_CANCEL_METHOD_SEMANTICS_BLOCKER =
  'MyRent cancel metoda nije rent_save_active_n. Live HTTP blokiran (koristi POST /user/rent_save + active=N).';
