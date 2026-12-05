/**
 * MyRent → Ginko inbound sync (cancel + stay) via cron HTTP trigger.
 * Scheduler: Supabase pg_cron + pg_net (ne Vercel Cron / Hobby).
 *
 * Auth obavezan: Authorization Bearer CRON_SECRET
 * Ne pokreće Saferpay refund. Ne piše u MyRent.
 * Jedan rent_get po kandidatu — stay i cancel dijele isti snapshot.
 */

import { NextRequest, NextResponse } from 'next/server';
import { isAuthorizedCronRequest } from '@/lib/cron-auth';
import { runMyRentInboundSync } from '@/modules/myrent/myrent.inbound-sync';
import {
  isVercelPreviewEnv,
  previewWriteBlockedResponse,
} from '@/lib/vercel-env';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(request: NextRequest) {
  // Produkcijski pg_cron zove produkcijski URL. Preview ne mijenja rezervacije.
  if (isVercelPreviewEnv()) return previewWriteBlockedResponse();

  if (!isAuthorizedCronRequest(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const result = await runMyRentInboundSync();
    console.info(
      '[cron/myrent-cancel-sync]',
      JSON.stringify({
        scanned: result.scanned,
        cancelled: result.cancelled,
        skipped: result.skipped,
        errors: result.errors,
        stayUpdated: result.stayUpdated,
        staySkipped: result.staySkipped,
        stayConflicts: result.stayConflicts,
        stayErrors: result.stayErrors,
        stayMigrationPending: result.stayMigrationPending ?? false,
      }),
    );
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error('[cron/myrent-cancel-sync] failed:', message);
    return NextResponse.json(
      { ok: false, error: 'cron_failed' },
      { status: 500 },
    );
  }
}

/** POST: Supabase pg_net / ručni trigger (isti Bearer CRON_SECRET). */
export async function POST(request: NextRequest) {
  return GET(request);
}
