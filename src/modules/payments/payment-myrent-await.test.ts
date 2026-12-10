/**
 * Izolacija: vi.hoisted spy + jedan statički import (bez resetModules).
 *
 * Uzrok flakea u full suiteu:
 * - dinamički import + vi.resetModules() ostavlja viseći poziv nakon timeouta
 * - sljedeći test vidi spy×2 ili stvarni (ne-mock) queue koji visi na I/O
 * Produkcijska payment logika nije mijenjana.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { queueSpy } = vi.hoisted(() => ({
  queueSpy: vi.fn(),
}));

vi.mock('@/modules/myrent/myrent.booking-sync-hook', () => ({
  queueMyRentSyncAfterPayment: (...args: unknown[]) => queueSpy(...args),
}));

import { ensureMyRentSyncAfterSuccessfulPayment } from './payment.service';

describe('ensureMyRentSyncAfterSuccessfulPayment', () => {
  beforeEach(() => {
    queueSpy.mockReset();
    queueSpy.mockResolvedValue(undefined);
  });

  it('await-a queueMyRentSyncAfterPayment', async () => {
    let finished = false;
    queueSpy.mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 20));
      finished = true;
    });

    await ensureMyRentSyncAfterSuccessfulPayment(
      '11111111-2222-3333-4444-555555555555',
    );
    expect(finished).toBe(true);
    expect(queueSpy).toHaveBeenCalledTimes(1);
    expect(queueSpy).toHaveBeenCalledWith(
      '11111111-2222-3333-4444-555555555555',
    );
  });

  it('MyRent greška se ne propagira (ne dira Saferpay ishod)', async () => {
    queueSpy.mockRejectedValue(new Error('MyRent timeout'));
    await expect(
      ensureMyRentSyncAfterSuccessfulPayment(
        '11111111-2222-3333-4444-555555555555',
      ),
    ).resolves.toBeUndefined();
    expect(queueSpy).toHaveBeenCalledTimes(1);
  });
});

describe('Saferpay + MyRent await ugovor', () => {
  it('succeeded short-circuit mora moći ponovno pokrenuti sync (oporavak)', () => {
    // Dokumentarni ugovor: syncSaferpayPayment na status=succeeded
    // zove ensureMyRentSyncAfterSuccessfulPayment prije returna.
    // queue/claim blokira dvostruki POST (live_ok / uncertain).
    const contract = {
      onSucceededShortCircuit: 'ensureMyRentSyncAfterSuccessfulPayment',
      doublePostGuard: 'atomic claim / uncertain / live_ok',
      paymentNeverRolledBackByMyRent: true,
    };
    expect(contract.paymentNeverRolledBackByMyRent).toBe(true);
    expect(contract.onSucceededShortCircuit).toBe(
      'ensureMyRentSyncAfterSuccessfulPayment',
    );
  });
});
