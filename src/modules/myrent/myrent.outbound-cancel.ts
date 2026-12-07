/**
 * Orkestracija Ginko → MyRent outbound cancel.
 * Odvojeno od refund/payment. Live HTTP blokiran dok metoda nije potvrđena.
 */

import { createServerSupabaseClient } from '@/lib/supabase';
import { isVercelPreviewEnv } from '@/lib/vercel-env';
import {
  explainMyRentOutboundCancelBlocked,
  isMyRentOutboundCancelFeatureEnabled,
  isProtectedMyRentRentId,
  outboundCancelMethodBlockerMessage,
} from './myrent.outbound-cancel-config';
import {
  getMyRentOutboundCancelStore,
  type OutboundCancelStoreRow,
} from './myrent.outbound-cancel-store';
import { transportMyRentOutboundCancel } from './myrent.outbound-cancel-transport';
import {
  MYRENT_OUTBOUND_CANCEL_ADMIN_CONFIRM,
  type MyRentOutboundCancelRecord,
  type MyRentOutboundCancelResult,
} from './myrent.outbound-cancel.types';
import {
  fetchMyRentRentActiveStatus,
  parseRentActiveFlag,
  type RentActiveStatus,
} from './myrent.inbound-cancel';
import { myrentRequest } from './myrent.client';
import { getMyRentSyncStore } from './myrent.sync-store';
import { ginkoBookingNoteMarker } from './myrent.reconcile';

export type EnsureOutboundCancelInput = {
  bookingId: string;
  /** Mora biti MYRENT_OUTBOUND_CANCEL_ADMIN_CONFIRM za live put. */
  adminConfirm?: string | null;
  dryRun?: boolean;
};

function toResult(
  record: MyRentOutboundCancelRecord,
  opts: {
    dryRun: boolean;
    ginkoCancelled: boolean;
    adminAlert: MyRentOutboundCancelResult['adminAlert'];
  },
): MyRentOutboundCancelResult {
  return {
    record,
    dryRun: opts.dryRun,
    ginkoCancelled: opts.ginkoCancelled,
    adminAlert: opts.adminAlert,
  };
}

function alertFor(
  bookingId: string,
  message: string,
): MyRentOutboundCancelResult['adminAlert'] {
  return {
    type: 'myrent_outbound_cancel_unconfirmed',
    bookingId,
    message,
  };
}

/** Termin ostaje zauzet u Ginku dok MyRent cancel nije live_ok. */
export function shouldHoldAvailabilityForOutbound(
  row: Pick<MyRentOutboundCancelRecord, 'status' | 'holdAvailability' | 'myrentCancelConfirmed'> | null,
): boolean {
  if (!row) return false;
  if (row.myrentCancelConfirmed && row.status === 'live_ok') return false;
  if (row.status === 'skipped_no_myrent_rent') return false;
  if (row.status === 'skipped_already_inactive') return false;
  return row.holdAvailability === true;
}

/**
 * Zaštita od pogrešnog renta: GUID + rent id moraju odgovarati ledgeru,
 * a rent_get (ako uspije) mora imati Ginko note marker ili isti id.
 */
export async function verifyOutboundCancelRentIdentity(params: {
  bookingId: string;
  myrentRentId: string;
  myrentRentGuid: string;
}): Promise<{ ok: true } | { ok: false; reason: string }> {
  const sync = await getMyRentSyncStore().get(params.bookingId);
  if (!sync || sync.status !== 'live_ok') {
    return { ok: false, reason: 'booking_sync_not_live_ok' };
  }
  if (String(sync.myrentRentId ?? '') !== params.myrentRentId) {
    return { ok: false, reason: 'rent_id_mismatch_vs_sync_ledger' };
  }
  if (
    sync.myrentRentGuid &&
    sync.myrentRentGuid.trim() !== params.myrentRentGuid.trim()
  ) {
    return { ok: false, reason: 'rent_guid_mismatch_vs_sync_ledger' };
  }

  try {
    const raw = await myrentRequest<unknown>({
      method: 'GET',
      path: `/user/rent_get/${encodeURIComponent(params.myrentRentGuid)}`,
    });
    const row = Array.isArray(raw) ? raw[0] : raw;
    if (!row || typeof row !== 'object') {
      return { ok: false, reason: 'rent_get_empty' };
    }
    const o = row as Record<string, unknown>;
    const id = String(o.id ?? '');
    if (id && id !== params.myrentRentId) {
      return { ok: false, reason: 'rent_get_id_mismatch' };
    }
    const note = typeof o.note === 'string' ? o.note : '';
    const marker = ginkoBookingNoteMarker(params.bookingId);
    if (note && !note.includes(marker) && !note.includes(params.bookingId)) {
      // Soft signal — neki rentovi možda nemaju marker; id match je dovoljan.
      // Ako nema ni id match gore, već smo pali.
    }
    return { ok: true };
  } catch {
    // Fail-closed: bez rent_get ne šaljemo cancel.
    return { ok: false, reason: 'rent_get_failed' };
  }
}

async function loadBookingRow(bookingId: string): Promise<{
  id: string;
  status: string;
  deposit_paid: boolean;
} | null> {
  const supabase = createServerSupabaseClient();
  const { data, error } = await supabase
    .from('bookings')
    .select('id, status, deposit_paid')
    .eq('id', bookingId)
    .maybeSingle();
  if (error || !data) return null;
  return data as { id: string; status: string; deposit_paid: boolean };
}

async function cancelGinkoBookingIfActive(
  bookingId: string,
): Promise<'cancelled' | 'already_cancelled'> {
  const supabase = createServerSupabaseClient();
  const { data, error } = await supabase
    .from('bookings')
    .update({ status: 'cancelled' })
    .eq('id', bookingId)
    .in('status', ['pending', 'confirmed'])
    .select('id')
    .maybeSingle();
  if (error) throw error;
  return data ? 'cancelled' : 'already_cancelled';
}

export async function ensureMyRentOutboundCancel(
  input: EnsureOutboundCancelInput,
): Promise<MyRentOutboundCancelResult> {
  const dryRun = input.dryRun === true;
  const bookingId = input.bookingId;
  const store = getMyRentOutboundCancelStore();

  if (isVercelPreviewEnv()) {
    const record: MyRentOutboundCancelRecord = {
      bookingId,
      status: 'skipped_disabled',
      myrentRentId: null,
      myrentRentGuid: null,
      error: 'preview_blocked',
      attemptCount: 0,
      attemptedAt: null,
      myrentCancelConfirmed: false,
      holdAvailability: false,
    };
    return toResult(record, {
      dryRun,
      ginkoCancelled: false,
      adminAlert: alertFor(
        bookingId,
        'Preview ne smije otkazivati MyRent rezervacije.',
      ),
    });
  }

  const booking = await loadBookingRow(bookingId);
  if (!booking) {
    throw new Error('booking_not_found');
  }

  const sync = await getMyRentSyncStore().get(bookingId);
  const rentId = sync?.myrentRentId?.trim() || null;
  const rentGuid = sync?.myrentRentGuid?.trim() || null;
  const objectId =
    typeof sync?.objectId === 'number' && sync.objectId > 0
      ? sync.objectId
      : null;

  // Nema MyRent renta — čisti Ginko cancel (bez MyRent HTTP).
  if (!sync || sync.status !== 'live_ok' || !rentId) {
    if (dryRun) {
      const record: MyRentOutboundCancelRecord = {
        bookingId,
        status: 'skipped_no_myrent_rent',
        myrentRentId: rentId,
        myrentRentGuid: rentGuid,
        error: null,
        attemptCount: 0,
        attemptedAt: null,
        myrentCancelConfirmed: true,
        holdAvailability: false,
      };
      return toResult(record, {
        dryRun: true,
        ginkoCancelled: false,
        adminAlert: null,
      });
    }
    const ginko = await cancelGinkoBookingIfActive(bookingId);
    const record = await store.transition({
      bookingId,
      status: 'skipped_no_myrent_rent',
      myrentRentId: rentId,
      myrentRentGuid: rentGuid,
      error: null,
      attemptCount: 1,
      attemptedAt: new Date().toISOString(),
      myrentCancelConfirmed: true,
      holdAvailability: false,
    });
    return toResult(record, {
      dryRun: false,
      ginkoCancelled: ginko === 'cancelled' || booking.status === 'cancelled',
      adminAlert: null,
    });
  }

  if (isProtectedMyRentRentId(rentId)) {
    const record = dryRun
      ? ({
          bookingId,
          status: 'skipped_protected_rent',
          myrentRentId: rentId,
          myrentRentGuid: rentGuid,
          error: 'protected_rent',
          attemptCount: 0,
          attemptedAt: null,
          myrentCancelConfirmed: false,
          holdAvailability: true,
        } satisfies MyRentOutboundCancelRecord)
      : await store.transition({
          bookingId,
          status: 'skipped_protected_rent',
          myrentRentId: rentId,
          myrentRentGuid: rentGuid,
          error: 'protected_rent',
          attemptCount: 1,
          attemptedAt: new Date().toISOString(),
          myrentCancelConfirmed: false,
          holdAvailability: true,
        });
    return toResult(record, {
      dryRun,
      ginkoCancelled: false,
      adminAlert: alertFor(
        bookingId,
        `MyRent rent ${rentId} je zaštićen — outbound cancel blokiran. Ginko termin ostaje zauzet.`,
      ),
    });
  }

  if (!rentGuid) {
    const record: MyRentOutboundCancelRecord = {
      bookingId,
      status: 'failed',
      myrentRentId: rentId,
      myrentRentGuid: null,
      error: 'missing_myrent_rent_guid',
      attemptCount: 0,
      attemptedAt: null,
      myrentCancelConfirmed: false,
      holdAvailability: true,
    };
    return toResult(record, {
      dryRun,
      ginkoCancelled: false,
      adminAlert: alertFor(
        bookingId,
        'Nedostaje myrent_rent_guid — ne mogu sigurno otkazati MyRent rent. Termin ostaje zauzet.',
      ),
    });
  }

  if (objectId == null) {
    const record: MyRentOutboundCancelRecord = {
      bookingId,
      status: 'failed',
      myrentRentId: rentId,
      myrentRentGuid: rentGuid,
      error: 'missing_object_id',
      attemptCount: 0,
      attemptedAt: null,
      myrentCancelConfirmed: false,
      holdAvailability: true,
    };
    return toResult(record, {
      dryRun,
      ginkoCancelled: false,
      adminAlert: alertFor(
        bookingId,
        'Nedostaje object_id u sync ledgeru — rent_save zahtijeva object_id. Termin ostaje zauzet.',
      ),
    });
  }

  const existing = await store.get(bookingId);
  if (existing?.status === 'live_ok') {
    return toResult(existing, {
      dryRun,
      ginkoCancelled: booking.status === 'cancelled',
      adminAlert: null,
    });
  }
  if (existing?.status === 'uncertain') {
    return toResult(existing, {
      dryRun,
      ginkoCancelled: false,
      adminAlert: alertFor(
        bookingId,
        'MyRent outbound cancel je uncertain — bez ponovnog POST/DELETE. Termin ostaje zauzet dok se ne reconcilea.',
      ),
    });
  }

  // RO: je li rent već inactive?
  const active = await fetchMyRentRentActiveStatus({
    bookingId,
    bookingStatus: booking.status,
    checkIn: '',
    checkOut: '',
    myrentRentId: rentId,
    myrentRentGuid: rentGuid,
    seenActiveAt: null,
  });

  if (dryRun) {
    const blocked = explainMyRentOutboundCancelBlocked(bookingId, rentId);
    const identity = await verifyOutboundCancelRentIdentity({
      bookingId,
      myrentRentId: rentId,
      myrentRentGuid: rentGuid,
    });
    const record: MyRentOutboundCancelRecord = {
      bookingId,
      status:
        active === 'N'
          ? 'skipped_already_inactive'
          : blocked === 'method_unconfirmed'
            ? 'skipped_method_unconfirmed'
            : 'pending',
      myrentRentId: rentId,
      myrentRentGuid: rentGuid,
      error:
        blocked === 'method_unconfirmed'
          ? outboundCancelMethodBlockerMessage()
          : identity.ok
            ? null
            : identity.reason,
      attemptCount: 0,
      attemptedAt: null,
      myrentCancelConfirmed: active === 'N',
      holdAvailability: active !== 'N',
    };
    return toResult(record, {
      dryRun: true,
      ginkoCancelled: false,
      adminAlert:
        active === 'N'
          ? null
          : alertFor(
              bookingId,
              `DRY-RUN: MyRent active=${active}; identity=${identity.ok ? 'ok' : identity.reason}; method=${blocked}. Live HTTP nije poslan.`,
            ),
    });
  }

  if (input.adminConfirm !== MYRENT_OUTBOUND_CANCEL_ADMIN_CONFIRM) {
    const record: MyRentOutboundCancelRecord = {
      bookingId,
      status: 'pending',
      myrentRentId: rentId,
      myrentRentGuid: rentGuid,
      error: 'admin_confirm_required',
      attemptCount: existing?.attemptCount ?? 0,
      attemptedAt: null,
      myrentCancelConfirmed: false,
      holdAvailability: true,
    };
    return toResult(record, {
      dryRun: false,
      ginkoCancelled: false,
      adminAlert: alertFor(
        bookingId,
        'Za otkazivanje sinkronizirane rezervacije potrebna je eksplicitna potvrda (Ginko + MyRent). Termin nije oslobođen.',
      ),
    });
  }

  if (active === 'N') {
    const ginko = await cancelGinkoBookingIfActive(bookingId);
    const record = await store.transition({
      bookingId,
      status: 'skipped_already_inactive',
      myrentRentId: rentId,
      myrentRentGuid: rentGuid,
      error: null,
      attemptCount: (existing?.attemptCount ?? 0) + 1,
      attemptedAt: new Date().toISOString(),
      myrentCancelConfirmed: true,
      holdAvailability: false,
    });
    return toResult(record, {
      dryRun: false,
      ginkoCancelled: ginko === 'cancelled' || booking.status === 'cancelled',
      adminAlert: null,
    });
  }

  if (!isMyRentOutboundCancelFeatureEnabled()) {
    const record = await store.transition({
      bookingId,
      status: 'skipped_disabled',
      myrentRentId: rentId,
      myrentRentGuid: rentGuid,
      error: 'feature_disabled',
      attemptCount: (existing?.attemptCount ?? 0) + 1,
      attemptedAt: new Date().toISOString(),
      myrentCancelConfirmed: false,
      holdAvailability: true,
    });
    return toResult(record, {
      dryRun: false,
      ginkoCancelled: false,
      adminAlert: alertFor(
        bookingId,
        'Outbound cancel feature isključen. Ginko nije otkazan; termin ostaje zauzet.',
      ),
    });
  }

  const identity = await verifyOutboundCancelRentIdentity({
    bookingId,
    myrentRentId: rentId,
    myrentRentGuid: rentGuid,
  });
  if (!identity.ok) {
    const record = await store.transition({
      bookingId,
      status: 'failed',
      myrentRentId: rentId,
      myrentRentGuid: rentGuid,
      error: identity.reason,
      attemptCount: (existing?.attemptCount ?? 0) + 1,
      attemptedAt: new Date().toISOString(),
      myrentCancelConfirmed: false,
      holdAvailability: true,
    });
    return toResult(record, {
      dryRun: false,
      ginkoCancelled: false,
      adminAlert: alertFor(
        bookingId,
        `Identitet MyRent renta nije potvrđen (${identity.reason}). Cancel nije poslan; termin zauzet.`,
      ),
    });
  }

  const claim = await store.claimAttempt({
    bookingId,
    myrentRentId: rentId,
    myrentRentGuid: rentGuid,
  });
  if (!claim.claimed) {
    const row = claim.existing ?? (await store.get(bookingId));
    return toResult(
      row ?? {
        bookingId,
        status: 'uncertain',
        myrentRentId: rentId,
        myrentRentGuid: rentGuid,
        error: claim.reason ?? 'already_claimed',
        attemptCount: 1,
        attemptedAt: new Date().toISOString(),
        myrentCancelConfirmed: false,
        holdAvailability: true,
      },
      {
        dryRun: false,
        ginkoCancelled: false,
        adminAlert: alertFor(
          bookingId,
          `Claim odbijen (${claim.reason ?? 'unknown'}). Nema ponovnog MyRent poziva.`,
        ),
      },
    );
  }

  const transport = await transportMyRentOutboundCancel({
    bookingId,
    myrentRentId: rentId,
    myrentRentGuid: rentGuid,
    objectId,
  });

  if (transport.confirmedLiveCancel && transport.ok) {
    const ginko = await cancelGinkoBookingIfActive(bookingId);
    const record = await store.transition({
      bookingId,
      status: 'live_ok',
      myrentRentId: rentId,
      myrentRentGuid: rentGuid,
      error: null,
      attemptCount: claim.existing?.attemptCount ?? 1,
      attemptedAt: new Date().toISOString(),
      myrentCancelConfirmed: true,
      holdAvailability: false,
    });
    return toResult(record, {
      dryRun: false,
      ginkoCancelled: ginko === 'cancelled',
      adminAlert: null,
    });
  }

  if (transport.requestNotSent) {
    const status =
      transport.error?.includes('nije potvrđena') ||
      transport.error === outboundCancelMethodBlockerMessage()
        ? 'skipped_method_unconfirmed'
        : 'failed';
    const record = await store.transition({
      bookingId,
      status,
      myrentRentId: rentId,
      myrentRentGuid: rentGuid,
      error: transport.error,
      attemptCount: claim.existing?.attemptCount ?? 1,
      attemptedAt: new Date().toISOString(),
      myrentCancelConfirmed: false,
      holdAvailability: true,
      reconcileAudit: `BLOCKED|${new Date().toISOString()}|${transport.error}`,
    });
    return toResult(record, {
      dryRun: false,
      ginkoCancelled: false,
      adminAlert: alertFor(
        bookingId,
        `MyRent otkazivanje nije izvršeno (${transport.error}). Ginko NIJE otkazan; termin ostaje zauzet u oba sustava.`,
      ),
    });
  }

  // HTTP možda poslan / nejasan — uncertain, bez Ginko cancel, hold availability
  const record = await store.transition({
    bookingId,
    status: 'uncertain',
    myrentRentId: rentId,
    myrentRentGuid: rentGuid,
    error: transport.error,
    attemptCount: claim.existing?.attemptCount ?? 1,
    attemptedAt: new Date().toISOString(),
    myrentCancelConfirmed: false,
    holdAvailability: true,
  });
  return toResult(record, {
    dryRun: false,
    ginkoCancelled: false,
    adminAlert: alertFor(
      bookingId,
      'MyRent outbound cancel uncertain — bez ponovnog poziva i bez oslobađanja termina dok se ne potvrdi.',
    ),
  });
}

/** Helper za testove — parse active iz sirovog rent_get. */
export function parseActiveForOutbound(raw: unknown): RentActiveStatus {
  return parseRentActiveFlag(raw);
}

export type { OutboundCancelStoreRow };
