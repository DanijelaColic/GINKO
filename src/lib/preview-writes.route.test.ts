import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { POST as createGuestBooking } from '@/app/api/bookings/route';
import { POST as quoteStay } from '@/app/api/bookings/quote/route';
import { POST as checkout } from '@/app/api/payments/checkout/route';
import { POST as refund } from '@/app/api/admin/payments/refund/route';
import { POST as blockDates } from '@/app/api/admin/blocked-dates/route';
import { PATCH as updateBooking } from '@/app/api/admin/bookings/[id]/route';
import { GET as saferpayNotify } from '@/app/api/webhooks/saferpay/route';
import { POST as holdCron } from '@/app/api/cron/payment-hold-release/route';
import { GET as availability } from '@/app/api/bookings/route';

describe('Vercel preview ne piše u produkcijske podatke', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  async function expectBlocked(response: Response) {
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({
      error: 'previewWritesDisabled',
    });
  }

  it('odbija rezervaciju, naplatu, izmjenu, blokadu, refund, webhook i cron', async () => {
    vi.stubEnv('VERCEL_ENV', 'preview');

    await expectBlocked(
      await createGuestBooking(
        new NextRequest('http://localhost/api/bookings', { method: 'POST' }),
      ),
    );
    await expectBlocked(
      await checkout(
        new NextRequest('http://localhost/api/payments/checkout', {
          method: 'POST',
        }),
      ),
    );
    await expectBlocked(
      await refund(
        new NextRequest('http://localhost/api/admin/payments/refund', {
          method: 'POST',
        }),
      ),
    );
    await expectBlocked(
      await blockDates(
        new NextRequest('http://localhost/api/admin/blocked-dates', {
          method: 'POST',
        }),
      ),
    );
    await expectBlocked(
      await updateBooking(
        new NextRequest('http://localhost/api/admin/bookings/id', {
          method: 'PATCH',
          body: JSON.stringify({ status: 'cancelled' }),
        }),
        { params: Promise.resolve({ id: 'id' }) },
      ),
    );
    await expectBlocked(
      await saferpayNotify(
        new NextRequest(
          'http://localhost/api/webhooks/saferpay?oid=order-1&result=success',
        ),
      ),
    );
    await expectBlocked(
      await holdCron(
        new NextRequest('http://localhost/api/cron/payment-hold-release', {
          method: 'POST',
        }),
      ),
    );
  });

  it('preview i dalje smije tražiti cijenu i dostupnost', async () => {
    vi.stubEnv('VERCEL_ENV', 'preview');

    const quote = await quoteStay(
      new NextRequest('http://localhost/api/bookings/quote', {
        method: 'POST',
        body: JSON.stringify({}),
        headers: { 'content-type': 'application/json' },
      }),
    );
    expect(quote.status).not.toBe(403);

    const ranges = await availability(
      new NextRequest('http://localhost/api/bookings?room=ginko-1'),
    );
    expect(ranges.status).not.toBe(403);
  });

  it('webhook bez preview oznake ne vraća preview zabranu', async () => {
    vi.stubEnv('VERCEL_ENV', 'production');
    const response = await saferpayNotify(
      new NextRequest('http://localhost/api/webhooks/saferpay'),
    );
    expect(response.status).toBe(400);
  });
});
