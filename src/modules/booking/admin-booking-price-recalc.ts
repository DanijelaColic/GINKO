/**
 * Admin PATCH price policy for existing bookings.
 *
 * - Unchanged stay (dates + room) → never recalculate contracted amounts.
 * - Stay changed + no CAPTURED Saferpay history → recalculate via calculatePrice.
 * - Stay changed + CAPTURED (incl. cancelled / fully refunded) → update nights only;
 *   preserve total_price, deposit, price_per_night.
 *
 * New bookings (POST) keep their own calculatePrice path.
 */

export type AdminBookingStaySnapshot = {
  check_in: string;
  check_out: string;
  room_slug: string;
};

export type AdminBookingPriceSnapshot = AdminBookingStaySnapshot & {
  nights: number;
  total_price: number;
  deposit: number;
  price_per_night: number | null;
};

export type AdminBookingRecalculatedPrice = {
  nights: number;
  totalPrice: number;
  deposit: number;
  pricePerNight: number;
};

export type AdminBookingPricePatch = Partial<{
  nights: number;
  total_price: number;
  deposit: number;
  price_per_night: number;
}>;

export function isAdminBookingStayChanged(
  existing: AdminBookingStaySnapshot,
  updates: Partial<AdminBookingStaySnapshot>,
): boolean {
  const nextCheckIn = updates.check_in ?? existing.check_in;
  const nextCheckOut = updates.check_out ?? existing.check_out;
  const nextRoom = updates.room_slug ?? existing.room_slug;
  return (
    nextCheckIn !== existing.check_in ||
    nextCheckOut !== existing.check_out ||
    nextRoom !== existing.room_slug
  );
}

/**
 * Decide which price fields an admin PATCH may write.
 * Caller supplies recalculated only when stay actually changed.
 */
export function resolveAdminBookingPricePatch(input: {
  existing: AdminBookingPriceSnapshot;
  updates: Partial<AdminBookingStaySnapshot>;
  /** True if booking ever had a CAPTURED Saferpay intent (net may be 0 after full refund). */
  hasCapturedPayment: boolean;
  recalculated: AdminBookingRecalculatedPrice | null;
}): AdminBookingPricePatch {
  const { existing, updates, hasCapturedPayment, recalculated } = input;

  if (!isAdminBookingStayChanged(existing, updates)) {
    return {};
  }

  if (!recalculated) {
    return {};
  }

  if (hasCapturedPayment) {
    // Preserve contracted financials; keep nights in sync with dates.
    return { nights: recalculated.nights };
  }

  return {
    nights: recalculated.nights,
    total_price: recalculated.totalPrice,
    deposit: recalculated.deposit,
    price_per_night: recalculated.pricePerNight,
  };
}
