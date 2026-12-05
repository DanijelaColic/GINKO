/**
 * Gate za Ginko → MyRent outbound cancel.
 * Default: isključeno. Live HTTP dodatno blokiran dok metoda nije potvrđena.
 */

import { isVercelPreviewEnv } from '@/lib/vercel-env';
import {
  getMyRentWriteConfig,
  isMyRentLiveWriteAllowedForBooking,
  isMyRentProductionLiveOpen,
  isMyRentTestLiveOpen,
} from './myrent.write-config';
import type { MyRentOutboundCancelMethod } from './myrent.outbound-cancel.types';
import { MYRENT_OUTBOUND_CANCEL_METHOD_SEMANTICS_BLOCKER } from './myrent.outbound-cancel.types';

export const MYRENT_OUTBOUND_CANCEL_ENABLED_DEFAULT = false;

/** Rents koje nikad ne smiju ići u live outbound cancel u ovoj fazi. */
export const MYRENT_OUTBOUND_CANCEL_PROTECTED_RENT_IDS = new Set([
  '2522887',
  '2525194',
]);

function parseBool(raw: string | undefined, defaultValue: boolean): boolean {
  if (raw === undefined || raw.trim() === '') return defaultValue;
  const v = raw.trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(v)) return true;
  if (['0', 'false', 'no', 'off'].includes(v)) return false;
  return defaultValue;
}

/**
 * Default false. Dok je false, admin PATCH status=cancelled ne ulazi u
 * outbound tok: Ginko se otkazuje lokalno, bez MyRent HTTP-a i bez 409.
 */
export function isMyRentOutboundCancelFeatureEnabled(): boolean {
  return parseBool(
    process.env.MYRENT_OUTBOUND_CANCEL_ENABLED,
    MYRENT_OUTBOUND_CANCEL_ENABLED_DEFAULT,
  );
}

/**
 * Koja MyRent metoda je odobrena.
 * Default `unconfirmed` → transport ne smije slati HTTP.
 * Postavljanje `rent_del` / `rent_status` zahtijeva eksplicitnu potvrdu semantike
 * (povijest + uplate) — ne raditi dok MyRent support ne odgovori.
 */
export function getMyRentOutboundCancelMethod(): MyRentOutboundCancelMethod {
  const raw = (process.env.MYRENT_OUTBOUND_CANCEL_METHOD ?? 'unconfirmed')
    .trim()
    .toLowerCase();
  if (raw === 'rent_del') return 'rent_del';
  if (raw === 'rent_status') return 'rent_status';
  return 'unconfirmed';
}

export function isMyRentOutboundCancelMethodConfirmed(): boolean {
  return getMyRentOutboundCancelMethod() !== 'unconfirmed';
}

export function isProtectedMyRentRentId(rentId: string | null | undefined): boolean {
  const id = (rentId ?? '').trim();
  return id.length > 0 && MYRENT_OUTBOUND_CANCEL_PROTECTED_RENT_IDS.has(id);
}

/**
 * Smije li se pokušati live MyRent cancel HTTP za booking?
 * Preview: uvijek false. Traži feature flag + write gate + potvrđenu metodu.
 */
export function isMyRentOutboundCancelLiveAllowedForBooking(
  bookingId: string,
): boolean {
  if (isVercelPreviewEnv()) return false;
  if (!isMyRentOutboundCancelFeatureEnabled()) return false;
  if (!isMyRentOutboundCancelMethodConfirmed()) return false;
  if (!isMyRentLiveWriteAllowedForBooking(bookingId)) return false;

  const cfg = getMyRentWriteConfig();
  if (!cfg.enabled || cfg.mode !== 'live') return false;

  return isMyRentTestLiveOpen() || isMyRentProductionLiveOpen();
}

export type OutboundCancelBlockReason =
  | 'preview_blocked'
  | 'disabled'
  | 'method_unconfirmed'
  | 'rent_gate_closed'
  | 'protected_rent';

export function explainMyRentOutboundCancelBlocked(
  bookingId: string,
  rentId?: string | null,
): OutboundCancelBlockReason {
  if (isVercelPreviewEnv()) return 'preview_blocked';
  if (!isMyRentOutboundCancelFeatureEnabled()) return 'disabled';
  if (isProtectedMyRentRentId(rentId)) return 'protected_rent';
  if (!isMyRentOutboundCancelMethodConfirmed()) return 'method_unconfirmed';
  if (!isMyRentLiveWriteAllowedForBooking(bookingId)) return 'rent_gate_closed';
  return 'disabled';
}

export function outboundCancelMethodBlockerMessage(): string {
  return MYRENT_OUTBOUND_CANCEL_METHOD_SEMANTICS_BLOCKER;
}
