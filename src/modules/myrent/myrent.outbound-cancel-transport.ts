/**
 * MyRent outbound cancel transport.
 * Live HTTP je BLOKIRAN dok MYRENT_OUTBOUND_CANCEL_METHOD nije potvrđen.
 * rent_del dokumentiran kao "delete" — ne smije se zvati dok nije jasno
 * da čuva povijest / uplate (ili dok nije odobren alternativni rent_status).
 */

import { isVercelPreviewEnv } from '@/lib/vercel-env';
import {
  getMyRentOutboundCancelMethod,
  isMyRentOutboundCancelLiveAllowedForBooking,
  isProtectedMyRentRentId,
  outboundCancelMethodBlockerMessage,
} from './myrent.outbound-cancel-config';

export type OutboundCancelTransportResult = {
  ok: boolean;
  mode: 'mock' | 'live' | 'blocked';
  error: string | null;
  confirmedLiveCancel: boolean;
  uncertain: boolean;
  requestNotSent?: boolean;
};

function isTimeoutLikeError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return /timeout|etimedout|econnreset|abort|network/i.test(msg);
}

/**
 * Budući live put (trenutno nedostižan zbog method gatea).
 * Namjerno ne šalje HTTP dok je metoda unconfirmed.
 */
export async function executeLiveMyRentOutboundCancel(params: {
  bookingId: string;
  myrentRentId: string;
  myrentRentGuid: string;
}): Promise<OutboundCancelTransportResult> {
  if (isVercelPreviewEnv()) {
    return {
      ok: false,
      mode: 'blocked',
      error: 'preview_blocked',
      confirmedLiveCancel: false,
      uncertain: false,
      requestNotSent: true,
    };
  }

  if (isProtectedMyRentRentId(params.myrentRentId)) {
    return {
      ok: false,
      mode: 'blocked',
      error: 'protected_rent',
      confirmedLiveCancel: false,
      uncertain: false,
      requestNotSent: true,
    };
  }

  const method = getMyRentOutboundCancelMethod();
  if (method === 'unconfirmed') {
    return {
      ok: false,
      mode: 'blocked',
      error: outboundCancelMethodBlockerMessage(),
      confirmedLiveCancel: false,
      uncertain: false,
      requestNotSent: true,
    };
  }

  if (!isMyRentOutboundCancelLiveAllowedForBooking(params.bookingId)) {
    return {
      ok: false,
      mode: 'blocked',
      error: 'MyRent outbound cancel nije dozvoljen (gate).',
      confirmedLiveCancel: false,
      uncertain: false,
      requestNotSent: true,
    };
  }

  // Semantika metode mora biti potvrđena od MyRent supporta prije implementacije
  // stvarnog HTTP poziva. Ovdje namjerno ne zovemo rent_del / rent_save.
  return {
    ok: false,
    mode: 'blocked',
    error:
      'Outbound cancel metoda označena, ali live HTTP još nije uključen u kodu do potvrde semantike.',
    confirmedLiveCancel: false,
    uncertain: false,
    requestNotSent: true,
  };
}

export async function transportMyRentOutboundCancel(params: {
  bookingId: string;
  myrentRentId: string;
  myrentRentGuid: string;
}): Promise<OutboundCancelTransportResult> {
  try {
    return await executeLiveMyRentOutboundCancel(params);
  } catch (err) {
    if (isTimeoutLikeError(err)) {
      return {
        ok: false,
        mode: 'live',
        error: err instanceof Error ? err.message : 'timeout',
        confirmedLiveCancel: false,
        uncertain: true,
        requestNotSent: false,
      };
    }
    return {
      ok: false,
      mode: 'live',
      error: err instanceof Error ? err.message : 'outbound_cancel_error',
      confirmedLiveCancel: false,
      uncertain: true,
      requestNotSent: false,
    };
  }
}
