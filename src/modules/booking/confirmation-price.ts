/**
 * Confirmation / email: prikaz ugovorene cijene i uplaćenog depozita.
 * Ne re-kalkulira room.price × nove noći nakon inbound stay synca.
 */

import { createServerSupabaseClient } from '@/lib/supabase';
import type { PriceBreakdown } from './booking.types';
import {
  ACCOMMODATION_LABEL,
  calculatePrice,
  type PriceExtras,
} from './dates';
import type { Room } from '@/modules/rooms/room.types';

/** Round half-up na 2 decimale (EUR). */
function roundEur(amount: number): number {
  return Math.round(Number(amount) * 100) / 100;
}

function linesSubtotal(breakdown: PriceBreakdown): number {
  const lines = breakdown.lines.reduce((sum, line) => sum + Number(line.subtotal), 0);
  return roundEur(lines + Number(breakdown.cleaningFee ?? 0));
}

/**
 * Pregled cijene iz snimljenih booking polja (total_price, deposit, nights).
 * Jedna linija smještaja — bez room.price × nights.
 */
export function buildPersistedConfirmationPriceBreakdown(input: {
  nights: number;
  totalPrice: number;
  deposit: number;
}): PriceBreakdown {
  const nights = Math.max(0, Math.trunc(Number(input.nights) || 0));
  const totalPrice = roundEur(Number(input.totalPrice) || 0);
  const deposit = roundEur(Number(input.deposit) || 0);
  const pricePerNight =
    nights > 0 ? roundEur(totalPrice / nights) : totalPrice;

  return {
    nights,
    totalPrice,
    deposit,
    lines:
      nights > 0
        ? [
            {
              label: ACCOMMODATION_LABEL,
              nights,
              pricePerNight,
              subtotal: totalPrice,
            },
          ]
        : [],
  };
}

/**
 * Pouzdan signal: postoji audit uspješne MyRent→Ginko stay izmjene
 * (`myrent_inbound_stay_audit.outcome = 'updated'`).
 * Ne koristi total/price_per_night matematiku (popusti, dodaci, različite noći).
 */
export async function hasInboundStayUpdateAudit(
  bookingId: string,
): Promise<boolean> {
  const id = bookingId?.trim();
  if (!id) return false;
  try {
    const supabase = createServerSupabaseClient();
    const { data, error } = await supabase
      .from('myrent_inbound_stay_audit')
      .select('id')
      .eq('booking_id', id)
      .eq('outcome', 'updated')
      .limit(1);
    if (error) {
      console.error(
        '[confirmation-price] stay audit read failed:',
        id,
        error.message,
      );
      return false;
    }
    return Array.isArray(data) && data.length > 0;
  } catch (err) {
    console.error('[confirmation-price] stay audit read error:', id, err);
    return false;
  }
}

/**
 * Confirmation pregled:
 * - stay izmijenjen (audit) → samo snimljeni total/deposit (bez room×nights)
 * - inače → linije s dodacima ako se zbroj podudara s ugovorenim totalom;
 *   inače fallback na snimljeni total (bez proturječnih stavki)
 */
export function buildConfirmationPriceBreakdown(input: {
  checkIn: Date;
  checkOut: Date;
  room: Room;
  nights: number;
  totalPrice: number;
  deposit: number;
  stayModifiedAfterQuote: boolean;
  extras?: PriceExtras;
}): PriceBreakdown {
  const persisted = buildPersistedConfirmationPriceBreakdown({
    nights: input.nights,
    totalPrice: input.totalPrice,
    deposit: input.deposit,
  });

  if (input.stayModifiedAfterQuote) {
    return persisted;
  }

  const recalculated = calculatePrice(
    input.checkIn,
    input.checkOut,
    input.room,
    input.extras,
  );
  const recalcTotal = linesSubtotal(recalculated);
  if (recalcTotal !== persisted.totalPrice) {
    // Ne prikazuj stavke koje se ne zbrajaju u ugovoreni total.
    return persisted;
  }

  return {
    ...recalculated,
    nights: persisted.nights,
    totalPrice: persisted.totalPrice,
    deposit: persisted.deposit,
  };
}
