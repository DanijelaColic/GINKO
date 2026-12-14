import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({
  existing: {
    id: '1fca7893-a204-40ea-a391-6177c0424c1f',
    room_slug: 'ginko-6',
    check_in: '2027-01-22',
    check_out: '2027-01-24',
    nights: 2,
    total_price: 42,
    deposit: 21,
    price_per_night: 21,
    status: 'cancelled',
    deposit_paid: true,
    adults: 1,
    children: 0,
  } as Record<string, unknown>,
  lastUpdate: null as Record<string, unknown> | null,
  captured: true,
}));

vi.mock('@/lib/admin-auth', () => ({
  isAdminAuthenticatedFromRequest: vi.fn(async () => true),
}));

vi.mock('@/lib/vercel-env', () => ({
  isVercelPreviewEnv: () => false,
  previewWriteBlockedResponse: () =>
    new Response(JSON.stringify({ error: 'preview' }), { status: 403 }),
}));

vi.mock('@/modules/myrent/myrent.outbound-cancel-config', () => ({
  isMyRentOutboundCancelFeatureEnabled: () => false,
}));

vi.mock('@/modules/payments/payment.repository', () => ({
  getBookingCaptureSettlement: vi.fn(async () => ({
    captured: db.captured,
    capturedCents: 2100,
    refundedCents: 0,
    netCents: 2100,
  })),
}));

vi.mock('@/lib/supabase', () => ({
  createServerSupabaseClient: () => ({
    from: () => ({
      select: () => ({
        eq: () => ({
          single: async () => ({ data: { ...db.existing }, error: null }),
        }),
      }),
      update: (payload: Record<string, unknown>) => {
        db.lastUpdate = payload;
        return {
          eq: () => ({
            select: () => ({
              single: async () => ({
                data: { ...db.existing, ...payload },
                error: null,
              }),
            }),
          }),
        };
      },
    }),
  }),
}));

import { PATCH } from './[id]/route';

const bookingId = '1fca7893-a204-40ea-a391-6177c0424c1f';

function patchRequest(body: Record<string, unknown>) {
  return new NextRequest(`http://localhost/api/admin/bookings/${bookingId}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('admin PATCH price preservation', () => {
  beforeEach(() => {
    db.lastUpdate = null;
    db.captured = true;
    db.existing = {
      id: bookingId,
      room_slug: 'ginko-6',
      check_in: '2027-01-22',
      check_out: '2027-01-24',
      nights: 2,
      total_price: 42,
      deposit: 21,
      price_per_night: 21,
      status: 'cancelled',
      deposit_paid: true,
      adults: 1,
      children: 0,
    };
    process.env.VERCEL_ENV = '';
  });

  it('nepromijenjeni datumi + CAPTURED otkazana: čuva 42/21', async () => {
    const response = await PATCH(
      patchRequest({
        check_in: '2027-01-22',
        check_out: '2027-01-24',
        room_slug: 'ginko-6',
        guest_name: 'Test',
        status: 'cancelled',
      }),
      { params: Promise.resolve({ id: bookingId }) },
    );
    expect(response.status).toBe(200);
    expect(db.lastUpdate).not.toBeNull();
    expect(db.lastUpdate?.total_price).toBeUndefined();
    expect(db.lastUpdate?.deposit).toBeUndefined();
    expect(db.lastUpdate?.nights).toBeUndefined();
  });

  it('neplaćena rezervacija, isti stay: ne recalculira', async () => {
    db.captured = false;
    db.existing.deposit_paid = false;
    db.existing.status = 'confirmed';
    const response = await PATCH(
      patchRequest({
        check_in: '2027-01-22',
        check_out: '2027-01-24',
        room_slug: 'ginko-6',
      }),
      { params: Promise.resolve({ id: bookingId }) },
    );
    expect(response.status).toBe(200);
    expect(db.lastUpdate?.total_price).toBeUndefined();
    expect(db.lastUpdate?.deposit).toBeUndefined();
  });

  it('CAPTURED potvrđena, stvarna promjena datuma: nights da, cijene ne', async () => {
    db.existing.status = 'confirmed';
    const response = await PATCH(
      patchRequest({
        check_in: '2027-01-22',
        check_out: '2027-01-25',
        room_slug: 'ginko-6',
      }),
      { params: Promise.resolve({ id: bookingId }) },
    );
    expect(response.status).toBe(200);
    expect(db.lastUpdate?.nights).toBe(3);
    expect(db.lastUpdate?.total_price).toBeUndefined();
    expect(db.lastUpdate?.deposit).toBeUndefined();
  });

  it('bez CAPTURED, stvarna promjena datuma: puni recalculate', async () => {
    db.captured = false;
    db.existing.deposit_paid = false;
    db.existing.status = 'pending';
    const response = await PATCH(
      patchRequest({
        check_in: '2027-01-22',
        check_out: '2027-01-25',
        room_slug: 'ginko-6',
      }),
      { params: Promise.resolve({ id: bookingId }) },
    );
    expect(response.status).toBe(200);
    expect(db.lastUpdate?.nights).toBe(3);
    expect(db.lastUpdate?.total_price).toBe(126);
    expect(db.lastUpdate?.deposit).toBe(63);
  });

  it('potpuno refundirana (CAPTURED povijest): isti stay čuva iznose', async () => {
    db.captured = true;
    db.existing.status = 'cancelled';
    const response = await PATCH(
      patchRequest({
        check_in: '2027-01-22',
        check_out: '2027-01-24',
        room_slug: 'ginko-6',
        notes: 'refunded note',
      }),
      { params: Promise.resolve({ id: bookingId }) },
    );
    expect(response.status).toBe(200);
    expect(db.lastUpdate?.total_price).toBeUndefined();
    expect(db.lastUpdate?.deposit).toBeUndefined();
  });
});
