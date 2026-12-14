import { beforeEach, describe, expect, it, vi } from 'vitest';

const auditQuery = vi.hoisted(() => ({
  rows: [] as Array<{ id: string }>,
  error: null as { message: string } | null,
}));

vi.mock('@/lib/supabase', () => ({
  createServerSupabaseClient: () => ({
    from: () => ({
      select: () => ({
        eq: () => ({
          eq: () => ({
            limit: async () => ({
              data: auditQuery.rows,
              error: auditQuery.error,
            }),
          }),
        }),
      }),
    }),
  }),
}));

import { calculatePrice } from './dates';
import {
  buildConfirmationPriceBreakdown,
  buildPersistedConfirmationPriceBreakdown,
  hasInboundStayUpdateAudit,
} from './confirmation-price';
import type { Room } from '@/modules/rooms/room.types';
import { CLEANING_FEE } from './booking.config';

const room = {
  slug: 'ginko-6',
  name: 'Ginko 6',
  price: 42,
} as Room;

describe('buildPersistedConfirmationPriceBreakdown', () => {
  it('REZ-1FCA7893: snimljeni 42/21 za 2 noći, ne room.price × 2', () => {
    const persisted = buildPersistedConfirmationPriceBreakdown({
      nights: 2,
      totalPrice: 42,
      deposit: 21,
    });
    expect(persisted).toMatchObject({
      nights: 2,
      totalPrice: 42,
      deposit: 21,
    });
    expect(persisted.lines).toHaveLength(1);
    expect(persisted.lines[0]?.subtotal).toBe(42);
    expect(persisted.lines[0]?.nights).toBe(2);

    const recalculated = calculatePrice(
      new Date(2027, 0, 22),
      new Date(2027, 0, 24),
      room,
    );
    expect(recalculated.totalPrice).toBe(84 + CLEANING_FEE);
    expect(recalculated.deposit).toBeGreaterThan(21);
  });
});

describe('buildConfirmationPriceBreakdown', () => {
  const checkIn = new Date(2027, 0, 22);
  const checkOut = new Date(2027, 0, 24);

  it('stay modified → samo snimljeni total/deposit', () => {
    const breakdown = buildConfirmationPriceBreakdown({
      checkIn,
      checkOut,
      room,
      nights: 2,
      totalPrice: 42,
      deposit: 21,
      stayModifiedAfterQuote: true,
    });
    expect(breakdown.totalPrice).toBe(42);
    expect(breakdown.deposit).toBe(21);
    expect(breakdown.lines.reduce((s, l) => s + l.subtotal, 0)).toBe(42);
  });

  it('neizmijenjena rezervacija: zadrži dodatke kad se zbroj podudara s totalom', () => {
    const withExtras = calculatePrice(checkIn, checkOut, room, {
      crib: true,
    });
    const breakdown = buildConfirmationPriceBreakdown({
      checkIn,
      checkOut,
      room,
      nights: withExtras.nights,
      totalPrice: withExtras.totalPrice,
      deposit: withExtras.deposit,
      stayModifiedAfterQuote: false,
      extras: { crib: true },
    });
    expect(breakdown.totalPrice).toBe(withExtras.totalPrice);
    expect(breakdown.deposit).toBe(withExtras.deposit);
    expect(breakdown.lines.some((l) => l.label.includes('krevetić') || l.subtotal > 0)).toBe(
      true,
    );
    expect(breakdown.lines.length).toBeGreaterThan(1);
  });

  it('neizmijenjena: proturječne stavke → fallback na snimljeni total', () => {
    const breakdown = buildConfirmationPriceBreakdown({
      checkIn,
      checkOut,
      room,
      nights: 2,
      totalPrice: 42,
      deposit: 21,
      stayModifiedAfterQuote: false,
    });
    // room×2 ≠ 42 → jedna usklađena linija
    expect(breakdown.totalPrice).toBe(42);
    expect(breakdown.deposit).toBe(21);
    expect(breakdown.lines).toHaveLength(1);
    expect(breakdown.lines[0]?.subtotal).toBe(42);
  });
});

describe('hasInboundStayUpdateAudit', () => {
  beforeEach(() => {
    auditQuery.rows = [];
    auditQuery.error = null;
  });

  it('true kad postoji outcome=updated', async () => {
    auditQuery.rows = [{ id: 'audit-1' }];
    await expect(hasInboundStayUpdateAudit('1fca7893-a204-40ea-a391-6177c0424c1f')).resolves.toBe(
      true,
    );
  });

  it('false bez updated audita', async () => {
    auditQuery.rows = [];
    await expect(hasInboundStayUpdateAudit('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee')).resolves.toBe(
      false,
    );
  });
});
