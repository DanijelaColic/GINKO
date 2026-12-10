/**
 * GET /api/admin/bookings/:id/financial-summary
 * Read-only sažetak: ugovorena cijena/depozit + kartični settlement + refund avail.
 * Ne pokreće naplatu ni povrat.
 */

import { NextRequest, NextResponse } from 'next/server';
import { isAdminAuthenticatedFromRequest } from '@/lib/admin-auth';
import { getBookingAdminFinancialSummary } from '@/modules/payments/payment.admin-financial';

type Params = { params: Promise<{ id: string }> };

export async function GET(request: NextRequest, { params }: Params) {
  if (!(await isAdminAuthenticatedFromRequest(request))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { id } = await params;
  if (!id) {
    return NextResponse.json({ error: 'Missing booking id' }, { status: 400 });
  }

  try {
    const summary = await getBookingAdminFinancialSummary(id);
    return NextResponse.json({ ok: true, summary });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'financial_summary_failed';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
