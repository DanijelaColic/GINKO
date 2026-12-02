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
 * Dokumentacija: DELETE /user/rent_del/{guid} = "delete existing reservation".
 * Nije potvrđeno je li soft-deaktivacija (čuva povijest/uplate) ili trajni delete.
 * rent_save + rent_status_id postoji, ali cancel status ID nije dokumentiran.
 * Dok nije potvrđeno — live HTTP ostaje blokiran.
 */
export type MyRentOutboundCancelMethod =
  | 'unconfirmed'
  | 'rent_del'
  | 'rent_status';

export const MYRENT_OUTBOUND_CANCEL_METHOD_SEMANTICS_BLOCKER =
  'MyRent cancel metoda nije potvrđena (rent_del=delete vs status update). Live HTTP blokiran.';
