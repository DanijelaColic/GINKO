// Server-side booking confirmation payload — shared by API route and confirmation page.

import { createServerSupabaseClient } from '@/lib/supabase';
import { verifyBookingViewToken } from '@/lib/bookingConfirmation';
import { getRoom, getRoomBySlug } from '@/modules/rooms/room.repository';
import { getValidLocale } from '@/i18n/messages';
import { formatDisplayDate, parseLocalDate } from '@/modules/booking/dates';
import {
  RECIPIENT_IBAN,
  RECIPIENT_NAME,
  RECIPIENT_BIC,
  RECIPIENT_BANK_NAME,
  SITE_NAME,
  bookingReference,
} from '@/modules/booking/booking.config';
import { getBookingCaptureSettlement } from '@/modules/payments/payment.repository';
import type { BookingConfirmationData } from './booking.types';
import {
  buildConfirmationPriceBreakdown,
  hasInboundStayUpdateAudit,
} from './confirmation-price';

export async function getBookingConfirmationData(
  bookingId: string,
  token: string,
  localeRaw?: string,
): Promise<BookingConfirmationData | null> {
  const trimmedToken = token.trim();
  if (!bookingId || !trimmedToken) return null;

  try {
    const supabase = createServerSupabaseClient();
    const { data: booking, error } = await supabase
      .from('bookings')
      .select(
        'id, room_slug, check_in, check_out, nights, guest_name, guest_first_name, guest_email, total_price, deposit, deposit_paid, price_per_night, status, created_at, adults, children, locale, payment_hold_until, needs_crib, needs_extra_bed, breakfast_guests',
      )
      .eq('id', bookingId)
      .single();

    if (error || !booking) return null;

    if (!verifyBookingViewToken(trimmedToken, booking.id, booking.guest_email)) {
      return null;
    }

    // Content always follows booking.locale (set at create time)
    const locale = getValidLocale(
      typeof booking.locale === 'string' ? booking.locale : localeRaw,
    );

    const room =
      (await getRoom(booking.room_slug, locale)) ?? getRoomBySlug(booking.room_slug);
    if (!room) return null;

    const checkInDate = parseLocalDate(booking.check_in);
    const checkOutDate = parseLocalDate(booking.check_out);

    const recordedTotal = Number(booking.total_price);
    let displayDeposit = Number(booking.deposit);

    // Stvarno naplaćeni CAPTURED iznos ima prednost nad planiranim depositom.
    if (booking.deposit_paid === true) {
      try {
        const settlement = await getBookingCaptureSettlement(booking.id);
        if (settlement.captured && settlement.netCents > 0) {
          displayDeposit = settlement.netCents / 100;
        }
      } catch {
        // ostaje booking.deposit
      }
    }

    const stayModifiedAfterQuote = await hasInboundStayUpdateAudit(booking.id);

    const priceBreakdown = buildConfirmationPriceBreakdown({
      checkIn: checkInDate,
      checkOut: checkOutDate,
      room,
      nights: booking.nights,
      totalPrice: recordedTotal,
      deposit: displayDeposit,
      stayModifiedAfterQuote,
      extras: {
        crib: booking.needs_crib === true,
        extraBeds: booking.needs_extra_bed === true ? 1 : 0,
        breakfastGuests: Number(booking.breakfast_guests ?? 0),
      },
    });

    const pricePerNight =
      booking.nights > 0
        ? Math.round((recordedTotal / booking.nights) * 100) / 100
        : recordedTotal;

    return {
      id: booking.id,
      reference: bookingReference(booking.id),
      status: booking.status as BookingConfirmationData['status'],
      locale,
      guestName: booking.guest_name,
      guestFirstName: (booking.guest_first_name as string | null) ?? null,
      guestEmail: booking.guest_email,
      roomName: room.name,
      room,
      checkIn: formatDisplayDate(checkInDate, locale),
      checkOut: formatDisplayDate(checkOutDate, locale),
      checkInIso: booking.check_in,
      checkOutIso: booking.check_out,
      nights: booking.nights,
      adults: booking.adults ?? 1,
      children: booking.children ?? 0,
      pricePerNight,
      totalPrice: recordedTotal,
      deposit: displayDeposit,
      depositPaid: booking.deposit_paid === true,
      priceBreakdown,
      stayModifiedAfterQuote,
      createdAt: booking.created_at,
      paymentHoldUntil:
        typeof booking.payment_hold_until === 'string' ? booking.payment_hold_until : null,
      payment: {
        recipient: RECIPIENT_NAME,
        iban: RECIPIENT_IBAN,
        bic: RECIPIENT_BIC,
        bankName: RECIPIENT_BANK_NAME,
        description: `Rezervacija ${SITE_NAME}`,
      },
    };
  } catch {
    return null;
  }
}
