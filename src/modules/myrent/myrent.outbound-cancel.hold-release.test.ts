/**
 * Hold-release i live MyRent rent.
 * Normalni putovi se isključuju: cron otkazuje samo pending + neplaćeno,
 * a rent nastaje tek nakon confirmed + plaćenog depozita.
 * Logika hold-releasea se ovdje ne mijenja.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { decideHoldRelease } from '@/modules/payments/payment-hold.policy';

const root = resolve(__dirname, '../../..');

const paidConfirmed = {
  status: 'confirmed',
  depositPaid: true,
  paymentHoldUntil: '2020-01-01T00:00:00.000Z',
  paymentFinalizingAt: null,
  paymentFinalizingIntentId: null,
};

describe('hold-release ne hvata normalni live MyRent rent', () => {
  it('SQL otkazuje samo pending bez depozita i ne gleda MyRent', () => {
    const sql = readFileSync(
      resolve(root, 'supabase/migrations/020_payment_hold.sql'),
      'utf8',
    );
    const start = sql.indexOf('function public.release_unpaid_booking_hold');
    const fn = sql.slice(start, sql.indexOf('$$;', start));
    expect(fn).toContain("status = 'pending'");
    expect(fn).toContain('deposit_paid = false');
    expect(fn).not.toMatch(/myrent/i);
  });

  it('payment hook traži confirmed i plaćeni depozit', () => {
    const src = readFileSync(
      resolve(root, 'src/modules/myrent/myrent.booking-sync.ts'),
      'utf8',
    );
    const start = src.indexOf('export async function syncBookingToMyRentAfterPayment');
    const fn = src.slice(start, start + 400);
    expect(fn).toContain('requireDepositPaid: true');
    expect(fn).toContain('requireConfirmed: true');
  });

  it('istekli hold na confirmed plaćenoj rezervaciji se preskače', () => {
    expect(
      decideHoldRelease({
        booking: paidConfirmed,
        intents: [],
        classes: {},
        nowMs: Date.parse('2026-12-05T00:00:00.000Z'),
      }),
    ).toEqual({ action: 'skip', reason: 'not_pending' });
  });

  it('neplaćeni pending se i dalje smije pustiti u release odluku', () => {
    const decision = decideHoldRelease({
      booking: {
        ...paidConfirmed,
        status: 'pending',
        depositPaid: false,
      },
      intents: [],
      classes: {},
      nowMs: Date.parse('2026-12-05T00:00:00.000Z'),
    });
    expect(decision.action).toBe('release');
  });
});
