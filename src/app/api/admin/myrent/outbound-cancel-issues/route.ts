/**
 * GET admin: outbound cancel redovi koji drže dostupnost / nisu potvrđeni.
 * Read-only. Bez MyRent write / refund.
 */

import { NextRequest, NextResponse } from 'next/server';
import { isAdminAuthenticatedFromRequest } from '@/lib/admin-auth';
import { createServerSupabaseClient } from '@/lib/supabase';
import {
  isVercelPreviewEnv,
  previewWriteBlockedResponse,
} from '@/lib/vercel-env';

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
    .in('status', [
      'pending',
      'uncertain',
      'failed',
      'skipped_method_unconfirmed',
      'skipped_protected_rent',
      'skipped_disabled',
    ])
    .eq('hold_availability', true)
    .order('updated_at', { ascending: false })
    .limit(100);

  if (error) {
    // Tablica možda još nije migrirana — fail soft.
    if (/does not exist|schema cache/i.test(error.message)) {
      return NextResponse.json({
        ok: true,
        migrationPending: true,
        items: [],
        message:
          'myrent_outbound_cancel_sync još nije u bazi — migracija 023 nije primijenjena.',
      });
    }
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({
    ok: true,
    migrationPending: false,
    items: data ?? [],
    message:
      (data?.length ?? 0) > 0
        ? 'MyRent otkazivanje nije potvrđeno za navedene rezervacije — termini ostaju zauzeti u Ginku.'
        : null,
  });
}
