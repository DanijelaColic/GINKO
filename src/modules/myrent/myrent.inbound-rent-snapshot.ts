/**
 * Read-only MyRent rent snapshot za inbound cancel + stay sync.
 * Jedan rent_get (ili rent_list fallback samo za active) — bez writea.
 */

import { myrentRequest, MyRentApiError } from './myrent.client';
import { MyRentAuthError } from './myrent.auth';
import {
  parseRentActiveFlag,
  type InboundCancelCandidate,
  type RentActiveStatus,
} from './myrent.inbound-cancel';

export type MyRentRentSnapshot = {
  active: RentActiveStatus;
  checkIn: string | null;
  checkOut: string | null;
  objectId: number | null;
  /**
   * Observed rent_get.price_sum (EUR u produkcijskim testovima).
   * Ne koristi se za automatske overwrite bookings.total_price dok
   * MyRent podrška ne potvrdi semantiku (extras/popusti/privremene vrijednosti).
   */
  priceSum: number | null;
  currencyCode: string | null;
  /** true = dohvat nije pouzdan (auth/API/parse). */
  unclear: boolean;
  source: 'rent_get' | 'rent_list_active_only' | 'none';
};

/** Fail-closed parser za observed price_sum (bez overwrite semantike). */
export function parseMyRentPriceSum(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) {
    // Max 2 decimale u centima — odbaci patologiju.
    const cents = Math.round(raw * 100);
    if (!Number.isFinite(cents) || cents < 0) return null;
    return cents / 100;
  }
  if (typeof raw === 'string' && raw.trim()) {
    const n = Number(raw.trim().replace(',', '.'));
    if (!Number.isFinite(n) || n < 0) return null;
    return Math.round(n * 100) / 100;
  }
  return null;
}

function unwrapRentRow(raw: unknown): Record<string, unknown> | null {
  if (Array.isArray(raw)) {
    const first = raw[0];
    return first && typeof first === 'object'
      ? (first as Record<string, unknown>)
      : null;
  }
  if (raw && typeof raw === 'object') return raw as Record<string, unknown>;
  return null;
}

/** MyRent date_from / from_date → YYYY-MM-DD. */
export function parseMyRentIsoDate(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const m = raw.trim().match(/^(\d{4}-\d{2}-\d{2})/);
  return m?.[1] ?? null;
}

export function parseMyRentObjectId(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return Math.trunc(raw);
  }
  if (typeof raw === 'string' && raw.trim()) {
    const n = Number(raw.trim());
    if (Number.isFinite(n) && n > 0) return Math.trunc(n);
  }
  return null;
}

export function parseMyRentRentSnapshot(raw: unknown): MyRentRentSnapshot {
  const row = unwrapRentRow(raw);
  if (!row) {
    return {
      active: 'unknown',
      checkIn: null,
      checkOut: null,
      objectId: null,
      priceSum: null,
      currencyCode: null,
      unclear: true,
      source: 'none',
    };
  }

  const checkIn =
    parseMyRentIsoDate(row.date_from) ??
    parseMyRentIsoDate(row.from_date) ??
    parseMyRentIsoDate(row.check_in);
  const checkOut =
    parseMyRentIsoDate(row.date_until) ??
    parseMyRentIsoDate(row.until_date) ??
    parseMyRentIsoDate(row.check_out);
  const objectId = parseMyRentObjectId(row.object_id);
  const active = parseRentActiveFlag(row);
  const currencyRaw = row.currency_code;
  const currencyCode =
    typeof currencyRaw === 'string' && currencyRaw.trim()
      ? currencyRaw.trim().toUpperCase()
      : null;

  return {
    active,
    checkIn,
    checkOut,
    objectId,
    priceSum: parseMyRentPriceSum(row.price_sum),
    currencyCode,
    unclear: active === 'unknown',
    source: 'rent_get',
  };
}

function addDaysIso(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d!));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

/**
 * Preferira rent_get(guid) (puni snapshot).
 * Bez GUID-a: samo active Y/N preko rent_list — datumi/object nepouzdani.
 */
export async function fetchMyRentRentSnapshot(
  candidate: InboundCancelCandidate,
): Promise<MyRentRentSnapshot> {
  const guid = candidate.myrentRentGuid?.trim() || null;

  if (guid) {
    try {
      const raw = await myrentRequest<unknown>({
        method: 'GET',
        path: `/user/rent_get/${encodeURIComponent(guid)}`,
      });
      return parseMyRentRentSnapshot(raw);
    } catch (err) {
      if (err instanceof MyRentAuthError || err instanceof MyRentApiError) {
        return {
          active: 'unknown',
          checkIn: null,
          checkOut: null,
          objectId: null,
          priceSum: null,
          currencyCode: null,
          unclear: true,
          source: 'none',
        };
      }
      return {
        active: 'unknown',
        checkIn: null,
        checkOut: null,
        objectId: null,
        priceSum: null,
        currencyCode: null,
        unclear: true,
        source: 'none',
      };
    }
  }

  // Fallback bez GUID-a: samo active (cancel put); stay sync će skipati missing_guid.
  try {
    const dateFrom = addDaysIso(candidate.checkIn, -1);
    const dateUntil = addDaysIso(candidate.checkOut, 1);
    const baseQuery = {
      date_from: dateFrom,
      date_until: dateUntil,
      type: 'check_in',
    } as const;

    const findByRentId = (raw: unknown): unknown | null => {
      const rows = Array.isArray(raw) ? raw : [];
      const matches = rows.filter((row) => {
        if (!row || typeof row !== 'object') return false;
        return (
          String((row as Record<string, unknown>).id ?? '') ===
          candidate.myrentRentId
        );
      });
      return matches.length === 1 ? matches[0] : null;
    };

    const activeList = await myrentRequest<unknown>({
      method: 'GET',
      path: '/user/rent_list',
      query: { ...baseQuery, active: 'Y' },
    });
    if (findByRentId(activeList)) {
      return {
        active: 'Y',
        checkIn: null,
        checkOut: null,
        objectId: null,
        priceSum: null,
        currencyCode: null,
        unclear: false,
        source: 'rent_list_active_only',
      };
    }

    const inactiveList = await myrentRequest<unknown>({
      method: 'GET',
      path: '/user/rent_list',
      query: { ...baseQuery, active: 'N' },
    });
    if (findByRentId(inactiveList)) {
      return {
        active: 'N',
        checkIn: null,
        checkOut: null,
        objectId: null,
        priceSum: null,
        currencyCode: null,
        unclear: false,
        source: 'rent_list_active_only',
      };
    }

    return {
      active: 'unknown',
      checkIn: null,
      checkOut: null,
      objectId: null,
      priceSum: null,
      currencyCode: null,
      unclear: true,
      source: 'none',
    };
  } catch {
    return {
      active: 'unknown',
      checkIn: null,
      checkOut: null,
      objectId: null,
      priceSum: null,
      currencyCode: null,
      unclear: true,
      source: 'none',
    };
  }
}
