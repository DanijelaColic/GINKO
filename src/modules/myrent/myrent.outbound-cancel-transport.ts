/**
 * MyRent outbound cancel transport.
 * Potvrđena metoda: POST /user/rent_save s active="N" (MyRent support).
 * rent_del / rent_status ostaju blokirani — nisu potvrđeni za ovaj put.
 */

import { isVercelPreviewEnv } from '@/lib/vercel-env';
import { MyRentApiError, myrentRequest } from './myrent.client';
import { parseRentActiveFlag } from './myrent.inbound-cancel';
import { prepareMyRentAuthForLiveWrite } from './myrent.write-transport';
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

/** Minimalni body za update → inactive. Ne dira cijene ni uplate. */
export function buildMyRentOutboundCancelSaveBody(params: {
  myrentRentGuid: string;
  objectId: number;
}): Record<string, unknown> {
  return {
    rent_guid: params.myrentRentGuid,
    object_id: String(params.objectId),
    active: 'N',
  };
}

export function parseMyRentOutboundCancelSaveResponse(raw: unknown): {
  ok: boolean;
  unambiguous: boolean;
} {
  if (raw === 'ok' || raw === 'OK') {
    return { ok: true, unambiguous: true };
  }
  if (typeof raw === 'string' && raw.trim().toLowerCase() === 'ok') {
    return { ok: true, unambiguous: true };
  }
  if (raw && typeof raw === 'object') {
    const o = raw as Record<string, unknown>;
    const status = o.status ?? o.Status;
    if (status === 'ok' || status === 'OK') {
      return { ok: true, unambiguous: true };
    }
    if (Object.keys(o).length === 0) {
      return { ok: false, unambiguous: false };
    }
  }
  return { ok: false, unambiguous: false };
}

async function confirmRentInactiveViaRentGet(
  myrentRentGuid: string,
): Promise<'N' | 'Y' | 'unknown'> {
  try {
    const raw = await myrentRequest<unknown>({
      method: 'GET',
      path: `/user/rent_get/${encodeURIComponent(myrentRentGuid)}`,
      allowAuthRetry: true,
    });
    return parseRentActiveFlag(raw);
  } catch {
    return 'unknown';
  }
}

/**
 * Live put: rent_save + active=N, zatim rent_get potvrda.
 * Bez rent_get active=N nema confirmedLiveCancel.
 */
export async function executeLiveMyRentOutboundCancel(params: {
  bookingId: string;
  myrentRentId: string;
  myrentRentGuid: string;
  objectId: number;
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
  if (method !== 'rent_save_active_n') {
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

  if (!Number.isFinite(params.objectId) || params.objectId <= 0) {
    return {
      ok: false,
      mode: 'blocked',
      error: 'missing_object_id',
      confirmedLiveCancel: false,
      uncertain: false,
      requestNotSent: true,
    };
  }

  const body = buildMyRentOutboundCancelSaveBody({
    myrentRentGuid: params.myrentRentGuid,
    objectId: params.objectId,
  });

  try {
    await prepareMyRentAuthForLiveWrite();
    const raw = await myrentRequest<unknown>({
      method: 'POST',
      path: '/user/rent_save',
      body,
      allowAuthRetry: false,
    });
    const parsed = parseMyRentOutboundCancelSaveResponse(raw);
    if (!parsed.ok || !parsed.unambiguous) {
      return {
        ok: false,
        mode: 'live',
        error: 'MyRent rent_save odgovor nije nedvosmislen ok.',
        confirmedLiveCancel: false,
        uncertain: true,
        requestNotSent: false,
      };
    }

    const active = await confirmRentInactiveViaRentGet(params.myrentRentGuid);
    if (active === 'N') {
      return {
        ok: true,
        mode: 'live',
        error: null,
        confirmedLiveCancel: true,
        uncertain: false,
        requestNotSent: false,
      };
    }

    return {
      ok: false,
      mode: 'live',
      error: `rent_save ok, ali rent_get active=${active} — bez potvrde cancel.`,
      confirmedLiveCancel: false,
      uncertain: true,
      requestNotSent: false,
    };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'outbound_cancel_error';
    if (isTimeoutLikeError(err) || (err instanceof MyRentApiError && err.status === 0)) {
      return {
        ok: false,
        mode: 'live',
        error: `MyRent timeout/network — moguće da je cancel zaprimljen: ${message}`,
        confirmedLiveCancel: false,
        uncertain: true,
        requestNotSent: false,
      };
    }
    if (err instanceof MyRentApiError) {
      return {
        ok: false,
        mode: 'live',
        error: `MyRent rent_save HTTP ${err.status}: ${message}`,
        confirmedLiveCancel: false,
        uncertain: true,
        requestNotSent: false,
      };
    }
    return {
      ok: false,
      mode: 'live',
      error: message,
      confirmedLiveCancel: false,
      uncertain: true,
      requestNotSent: false,
    };
  }
}

export async function transportMyRentOutboundCancel(params: {
  bookingId: string;
  myrentRentId: string;
  myrentRentGuid: string;
  objectId: number;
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
