/**
 * Read-only skener: Ginko cancelled ∩ MyRent booking_sync live_ok.
 * Ne šalje cancel. Ne mijenja podatke.
 */

import { createServerSupabaseClient } from '@/lib/supabase';
import { fetchMyRentRentActiveStatus } from './myrent.inbound-cancel';
import { isProtectedMyRentRentId } from './myrent.outbound-cancel-config';
import { getMyRentOutboundCancelStore } from './myrent.outbound-cancel-store';

export type OutboundCancelReconcileItem = {
  bookingId: string;
  myrentRentId: string | null;
  myrentRentGuid: string | null;
  depositPaid: boolean;
  checkIn: string;
  checkOut: string;
  myrentActive: 'Y' | 'N' | 'unknown' | 'skipped_protected';
  outboundStatus: string | null;
  holdAvailability: boolean | null;
  needsOutboundCancel: boolean;
  notes: string[];
};

export async function scanCancelledBookingsNeedingOutboundCancel(opts?: {
  /** Ako true, ne zovi MyRent (samo DB). */
  skipMyRentFetch?: boolean;
}): Promise<OutboundCancelReconcileItem[]> {
  const supabase = createServerSupabaseClient();
  const today = new Date().toISOString().slice(0, 10);
  const store = getMyRentOutboundCancelStore();

  const { data, error } = await supabase
    .from('myrent_booking_sync')
    .select(
      `
      booking_id,
      status,
      myrent_rent_id,
      myrent_rent_guid,
      confirmed_live_sync,
      bookings!inner (
        id,
        status,
        deposit_paid,
        check_in,
        check_out
      )
    `,
    )
    .eq('status', 'live_ok')
    .eq('confirmed_live_sync', true)
    .not('myrent_rent_id', 'is', null);

  if (error) throw error;

  const out: OutboundCancelReconcileItem[] = [];

  for (const row of data ?? []) {
    const bookingRaw = row.bookings as
      | {
          id?: string;
          status?: string;
          deposit_paid?: boolean;
          check_in?: string;
          check_out?: string;
        }
      | Array<{
          id?: string;
          status?: string;
          deposit_paid?: boolean;
          check_in?: string;
          check_out?: string;
        }>
      | null;
    const booking = Array.isArray(bookingRaw) ? bookingRaw[0] : bookingRaw;
    if (!booking || booking.status !== 'cancelled') continue;

    const checkOut = String(booking.check_out ?? '');
    if (checkOut < today) continue;

    const bookingId = String(booking.id ?? row.booking_id);
    const rentId =
      typeof row.myrent_rent_id === 'string' ? row.myrent_rent_id.trim() : null;
    const rentGuid =
      typeof row.myrent_rent_guid === 'string' && row.myrent_rent_guid.trim()
        ? row.myrent_rent_guid.trim()
        : null;

    const outbound = await store.get(bookingId);
    const notes: string[] = [];

    let myrentActive: OutboundCancelReconcileItem['myrentActive'] = 'unknown';
    if (isProtectedMyRentRentId(rentId)) {
      myrentActive = 'skipped_protected';
      notes.push('protected_rent');
    } else if (opts?.skipMyRentFetch) {
      notes.push('myrent_fetch_skipped');
    } else if (!rentId) {
      notes.push('missing_rent_id');
    } else {
      myrentActive = await fetchMyRentRentActiveStatus({
        bookingId,
        bookingStatus: 'cancelled',
        checkIn: String(booking.check_in ?? ''),
        checkOut,
        myrentRentId: rentId,
        myrentRentGuid: rentGuid,
        seenActiveAt: null,
      });
    }

    const needsOutboundCancel =
      myrentActive === 'Y' &&
      outbound?.status !== 'live_ok' &&
      outbound?.status !== 'skipped_already_inactive';

    if (myrentActive === 'Y') {
      notes.push('myrent_still_active_Y');
    } else if (myrentActive === 'N') {
      notes.push('myrent_already_inactive');
    }

    out.push({
      bookingId,
      myrentRentId: rentId,
      myrentRentGuid: rentGuid,
      depositPaid: booking.deposit_paid === true,
      checkIn: String(booking.check_in ?? ''),
      checkOut,
      myrentActive,
      outboundStatus: outbound?.status ?? null,
      holdAvailability: outbound?.holdAvailability ?? null,
      needsOutboundCancel,
      notes,
    });
  }

  return out;
}
