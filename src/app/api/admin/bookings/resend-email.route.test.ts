import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const sendConfirmationEmail = vi.hoisted(() => vi.fn());
const paidConfirmationAmounts = vi.hoisted(() =>
  vi.fn(async (_bookingId: string): Promise<{ euros: number } | null> => ({ euros: 60.5 })),
);

vi.mock('@/lib/admin-auth', () => ({
  isAdminAuthenticatedFromRequest: vi.fn(async () => true),
}));

vi.mock('@/lib/email', () => ({
  sendConfirmationEmail: (...args: unknown[]) => sendConfirmationEmail(...args),
  paidConfirmationAmounts: (bookingId: string) => paidConfirmationAmounts(bookingId),
  bookingRowToEmailData: (booking: Record<string, unknown>) => ({
    guestName: 'Ana Anić',
    guestEmail: booking.guest_email,
    roomName: 'Ginko 1',
    checkIn: new Date(2027, 5, 1),
    checkOut: new Date(2027, 5, 3),
    nights: 2,
    totalPrice: 120,
    deposit: 60,
    bookingId: booking.id,
    status: booking.status,
    depositPaid: true,
    locale: 'hr',
  }),
}));

vi.mock('@/lib/supabase', () => ({
  createServerSupabaseClient: () => ({
    from: () => ({
      select: () => ({
        eq: () => ({
          single: async () => ({
            data: {
              id: '11111111-1111-4111-8111-111111111111',
              status: 'confirmed',
              guest_email: 'gost@example.com',
              guest_name: 'Ana Anić',
              room_slug: 'ginko-1',
              check_in: '2027-06-01',
              check_out: '2027-06-03',
            },
            error: null,
          }),
        }),
      }),
    }),
  }),
}));

import { PATCH } from './[id]/route';

const bookingId = '11111111-1111-4111-8111-111111111111';

function resendRequest() {
  return new NextRequest(`http://localhost/api/admin/bookings/${bookingId}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ _resend_email: true }),
  });
}

describe('admin resend email', () => {
  beforeEach(() => {
    sendConfirmationEmail.mockReset();
    paidConfirmationAmounts.mockReset();
    paidConfirmationAmounts.mockResolvedValue({ euros: 60.5 });
    process.env.BOOKING_VIEW_SECRET = 'test-secret';
    process.env.VERCEL_ENV = '';
  });

  it('vraćeni depozit ne šalje potvrdu', async () => {
    paidConfirmationAmounts.mockResolvedValue(null);
    const response = await PATCH(resendRequest(), {
      params: Promise.resolve({ id: bookingId }),
    });
    expect(response.status).toBe(409);
    expect(sendConfirmationEmail).not.toHaveBeenCalled();
  });

  it('Resend odbijanje nije uspjeh', async () => {
    sendConfirmationEmail.mockRejectedValue(new Error('sandbox rejected'));
    const response = await PATCH(resendRequest(), {
      params: Promise.resolve({ id: bookingId }),
    });
    expect(response.status).toBe(502);
    await expect(response.json()).resolves.toEqual({ error: 'Email nije poslan.' });
  });

  it('uspješan Resend vraća success', async () => {
    sendConfirmationEmail.mockResolvedValue(undefined);
    const response = await PATCH(resendRequest(), {
      params: Promise.resolve({ id: bookingId }),
    });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ success: true });
  });
});
