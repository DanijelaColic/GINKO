// Copied from Villa-Jurina/src/app/api/admin/bookings/[id]/route.ts
// Adaptations: apartment_slug → room_slug, email via @/lib/email
import { NextRequest, NextResponse } from 'next/server';
import { createServerSupabaseClient } from '@/lib/supabase';
import { isAdminAuthenticatedFromRequest } from '@/lib/admin-auth';
import { getRoomBySlug } from '@/modules/rooms/room.repository';
import { parseLocalDate, diffDays, calculatePrice } from '@/modules/booking/dates';
import {
  isAdminBookingStayChanged,
  resolveAdminBookingPricePatch,
} from '@/modules/booking/admin-booking-price-recalc';
import {
  sendConfirmationEmail,
  bookingRowToEmailData,
  paidConfirmationAmounts,
} from '@/lib/email';
import { createBookingViewToken, getBookingConfirmationUrl } from '@/lib/bookingConfirmation';
import { checkBookingHardDeleteAllowed } from '@/modules/booking/booking-delete-policy';
import {
  bookingOverlapConflictResponse,
  isBookingOverlapConflict,
} from '@/modules/booking/booking-overlap';
import type { Booking } from '@/modules/booking/booking.types';
import {
  isVercelPreviewEnv,
  previewWriteBlockedResponse,
} from '@/lib/vercel-env';
import {
  ensureMyRentOutboundCancel,
} from '@/modules/myrent/myrent.outbound-cancel';
import { isMyRentOutboundCancelFeatureEnabled } from '@/modules/myrent/myrent.outbound-cancel-config';
import { MYRENT_OUTBOUND_CANCEL_ADMIN_CONFIRM } from '@/modules/myrent/myrent.outbound-cancel.types';
import { getMyRentSyncStore } from '@/modules/myrent/myrent.sync-store';
import { getBookingCaptureSettlement } from '@/modules/payments/payment.repository';

type Params = { params: Promise<{ id: string }> };

// PATCH /api/admin/bookings/[id]
export async function PATCH(request: NextRequest, { params }: Params) {
  // Preview: izmjena i otkazivanje rezervacije ostaju na produkciji.
  if (isVercelPreviewEnv()) return previewWriteBlockedResponse();

  if (!(await isAdminAuthenticatedFromRequest(request))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { id } = await params;
  const updates: Partial<Booking> & Record<string, unknown> = await request.json();

  const supabase = createServerSupabaseClient();

  // Outbound cancel gate (MYRENT_OUTBOUND_CANCEL_ENABLED, default false).
  // Isključen: ovaj blok se ne izvršava. PATCH status=cancelled ide postojećim
  // putem ispod — Ginko se otkazuje lokalno, bez MyRent HTTP-a i bez 409.
  // Uključen i postoji live MyRent rent: Ginko ostaje dok ensure ne potvrdi
  // otkaz. Transport i dalje ne šalje rent_del / rent_status.
  if (
    updates.status === 'cancelled' &&
    isMyRentOutboundCancelFeatureEnabled()
  ) {
    const sync = await getMyRentSyncStore().get(id);
    const hasLiveRent =
      sync?.status === 'live_ok' && Boolean(sync.myrentRentId?.trim());

    if (hasLiveRent) {
      const confirm =
        typeof updates.confirmOutboundMyRentCancel === 'string'
          ? updates.confirmOutboundMyRentCancel
          : null;
      const result = await ensureMyRentOutboundCancel({
        bookingId: id,
        adminConfirm: confirm,
        dryRun: false,
      });

      const { data: booking } = await supabase
        .from('bookings')
        .select('*')
        .eq('id', id)
        .maybeSingle();

      if (!result.ginkoCancelled) {
        return NextResponse.json(
          {
            error:
              result.adminAlert?.message ??
              'MyRent otkazivanje nije potvrđeno — Ginko termin nije oslobođen.',
            code: 'myrent_outbound_cancel_unconfirmed',
            outboundCancel: {
              status: result.record.status,
              holdAvailability: result.record.holdAvailability,
              myrentRentId: result.record.myrentRentId,
              error: result.record.error,
              adminConfirmRequired:
                MYRENT_OUTBOUND_CANCEL_ADMIN_CONFIRM,
            },
            booking,
          },
          { status: 409 },
        );
      }

      return NextResponse.json({
        ...booking,
        outboundCancel: {
          status: result.record.status,
          myrentCancelConfirmed: result.record.myrentCancelConfirmed,
        },
      });
    }
  }

  if (updates._resend_email === true) {
    const { data: booking } = await supabase.from('bookings').select('*').eq('id', id).single();
    if (!booking) return NextResponse.json({ error: 'Nije pronađeno' }, { status: 404 });

    if (booking.status !== 'confirmed') {
      return NextResponse.json(
        {
          error:
            'Email potvrde šalje se samo za potvrđene rezervacije (status confirmed).',
        },
        { status: 409 },
      );
    }

    if (booking.guest_email) {
      const paid = await paidConfirmationAmounts(id);
      if (!paid) {
        return NextResponse.json(
          {
            error:
              'Potvrda se šalje samo nakon CAPTURED naplate koja nije vraćena.',
          },
          { status: 409 },
        );
      }

      const token = createBookingViewToken(booking.id, booking.guest_email);
      // Pouzdani SITE_URL — ne request Origin (www vs tau vs apex).
      const confirmationUrl = getBookingConfirmationUrl(
        booking.id,
        token,
        undefined,
        typeof booking.locale === 'string' ? booking.locale : 'hr',
      );
      const emailData = bookingRowToEmailData(booking as Record<string, unknown>, {
        confirmationUrl,
      });
      emailData.deposit = paid.euros;
      emailData.depositPaid = true;

      try {
        await sendConfirmationEmail(emailData);
      } catch (err) {
        console.error('[email] resend failed:', err);
        return NextResponse.json({ error: 'Email nije poslan.' }, { status: 502 });
      }
    }
    return NextResponse.json({ success: true });
  }

  // Učitaj existing kad PATCH šalje stay polja — usporedi stvarnu promjenu.
  // Nepromijenjeni datumi/soba ne smiju pokrenuti calculatePrice (regresija REZ-1FCA7893).
  const stayFieldsPresent =
    updates.check_in != null ||
    updates.check_out != null ||
    updates.room_slug != null;

  let existing: Booking | null = null;
  if (stayFieldsPresent) {
    const { data } = await supabase.from('bookings').select('*').eq('id', id).single();
    existing = data;
  }

  if (existing && stayFieldsPresent) {
    const stayUpdates = {
      check_in: updates.check_in as string | undefined,
      check_out: updates.check_out as string | undefined,
      room_slug: updates.room_slug as string | undefined,
    };

    if (isAdminBookingStayChanged(existing, stayUpdates)) {
      const slug = stayUpdates.room_slug ?? existing.room_slug;
      const checkIn = parseLocalDate(stayUpdates.check_in ?? existing.check_in);
      const checkOut = parseLocalDate(stayUpdates.check_out ?? existing.check_out);
      const room = getRoomBySlug(slug);

      let recalculated = null as null | {
        nights: number;
        totalPrice: number;
        deposit: number;
        pricePerNight: number;
      };
      if (room && checkOut > checkIn) {
        const nights = diffDays(checkOut, checkIn);
        const priceData = calculatePrice(checkIn, checkOut, room);
        recalculated = {
          nights,
          totalPrice: priceData.totalPrice,
          deposit: priceData.deposit,
          pricePerNight: Math.round(priceData.totalPrice / nights),
        };
      }

      const settlement = await getBookingCaptureSettlement(id);
      const pricePatch = resolveAdminBookingPricePatch({
        existing: {
          check_in: existing.check_in,
          check_out: existing.check_out,
          room_slug: existing.room_slug,
          nights: existing.nights,
          total_price: existing.total_price,
          deposit: existing.deposit,
          price_per_night: existing.price_per_night,
        },
        updates: stayUpdates,
        hasCapturedPayment: settlement.captured,
        recalculated,
      });
      Object.assign(updates, pricePatch);
    }
    // stay unchanged → leave total_price / deposit / nights untouched
  }

  // Nije stupac u bookings. Gate-off put ne smije poslati ovo u PostgREST.
  delete updates.confirmOutboundMyRentCancel;

  const { data, error } = await supabase
    .from('bookings')
    .update(updates)
    .eq('id', id)
    .select()
    .single();

  if (error) {
    // Promjena datuma ili statusa u pending/confirmed može sudariti tuđu aktivnu rezervaciju.
    if (isBookingOverlapConflict(error)) return bookingOverlapConflictResponse();
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json(data);
}

// DELETE /api/admin/bookings/[id]
// Plaćene rezervacije: nemoj hard-delete — otkaži da ostane povijest plaćanja.
export async function DELETE(request: NextRequest, { params }: Params) {
  if (isVercelPreviewEnv()) return previewWriteBlockedResponse();

  if (!(await isAdminAuthenticatedFromRequest(request))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { id } = await params;
  const supabase = createServerSupabaseClient();

  const check = await checkBookingHardDeleteAllowed(supabase, id);
  if (!check.allowed) {
    return NextResponse.json(
      {
        error: check.message,
        code: check.reason,
        hint: 'cancel_instead',
      },
      { status: check.reason === 'not_found' ? 404 : 409 },
    );
  }

  const { error } = await supabase.from('bookings').delete().eq('id', id);

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ success: true });
}
