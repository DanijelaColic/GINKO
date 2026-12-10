/**
 * GET admin: outbound cancel redovi koji drže dostupnost / nisu potvrđeni.
 * Read-only. Bez MyRent write / refund.
 *
 * Razlikuje aktivni problem (Ginko termin još zauzet) od stale/povijesnog
 * upozorenja (booking već cancelled — termin oslobođen, ali outbound ledger
 * još nije potvrđen u MyRentu).
 */

import { NextRequest, NextResponse } from 'next/server';
import { isAdminAuthenticatedFromRequest } from '@/lib/admin-auth';
import { createServerSupabaseClient } from '@/lib/supabase';
import {
  isVercelPreviewEnv,
  previewWriteBlockedResponse,
} from '@/lib/vercel-env';

export type OutboundCancelIssueItem = {
  booking_id: string;
  status: string;
  myrent_rent_id: string | null;
  hold_availability: boolean;
  last_error: string | null;
  booking_status: string | null;
  kind: 'active' | 'stale';
};

const OPEN_STATUSES = [
  'pending',
  'uncertain',
  'failed',
  'skipped_method_unconfirmed',
  'skipped_protected_rent',
  'skipped_disabled',
] as const;

/** Čista klasifikacija — unit-testabilno bez I/O. */
export function classifyOutboundCancelIssue(params: {
  holdAvailability: boolean;
  bookingStatus: string | null | undefined;
}): 'active' | 'stale' | 'ignore' {
  if (!params.holdAvailability) return 'ignore';
  const status = (params.bookingStatus ?? '').toLowerCase();
  // Potvrđeno otkazana u Ginku → termin više ne blokira calendar.
  if (status === 'cancelled') return 'stale';
  return 'active';
}

export async function GET(request: NextRequest) {
  if (isVercelPreviewEnv()) return previewWriteBlockedResponse();
  if (!(await isAdminAuthenticatedFromRequest(request))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const supabase = createServerSupabaseClient();
  const { data, error } = await supabase
    .from('myrent_outbound_cancel_sync')
    .select(
      'booking_id,status,myrent_rent_id,myrent_rent_guid,last_error,hold_availability,myrent_cancel_confirmed,updated_at',
    )
    .in('status', [...OPEN_STATUSES])
    .eq('hold_availability', true)
    .order('updated_at', { ascending: false })
    .limit(100);

  if (error) {
    if (/does not exist|schema cache/i.test(error.message)) {
      return NextResponse.json({
        ok: true,
        migrationPending: true,
        items: [],
        activeItems: [],
        staleItems: [],
        message:
          'myrent_outbound_cancel_sync još nije u bazi — migracija 023 nije primijenjena.',
      });
    }
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  const rows = data ?? [];
  const bookingIds = rows.map((r) => r.booking_id);
  const statusById = new Map<string, string>();
  if (bookingIds.length > 0) {
    const { data: bookings } = await supabase
      .from('bookings')
      .select('id, status')
      .in('id', bookingIds);
    for (const b of bookings ?? []) {
      statusById.set(String(b.id), String(b.status ?? ''));
    }
  }

  const items: OutboundCancelIssueItem[] = [];
  for (const row of rows) {
    const bookingStatus = statusById.get(row.booking_id) ?? null;
    const kind = classifyOutboundCancelIssue({
      holdAvailability: row.hold_availability !== false,
      bookingStatus,
    });
    if (kind === 'ignore') continue;
    items.push({
      booking_id: row.booking_id,
      status: row.status,
      myrent_rent_id: row.myrent_rent_id,
      hold_availability: row.hold_availability !== false,
      last_error: row.last_error,
      booking_status: bookingStatus,
      kind,
    });
  }

  const activeItems = items.filter((i) => i.kind === 'active');
  const staleItems = items.filter((i) => i.kind === 'stale');

  let message: string | null = null;
  if (activeItems.length > 0) {
    message =
      'MyRent otkazivanje nije potvrđeno za navedene rezervacije — termini ostaju zauzeti u Ginku.';
  } else if (staleItems.length > 0) {
    message =
      'Postoje povijesni outbound cancel zapisi za već otkazane rezervacije (Ginko termin je oslobođen). MyRent cancel možda još nije potvrđen — nije lažno upozorenje o zauzetosti.';
  }

  return NextResponse.json({
    ok: true,
    migrationPending: false,
    /** Banner prikazuje aktivne; stale se ne miješa u „zauzeto“. */
    items: activeItems,
    activeItems,
    staleItems,
    message,
  });
}
