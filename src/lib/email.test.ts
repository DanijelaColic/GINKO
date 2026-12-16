import { beforeEach, describe, expect, it, vi } from 'vitest';

const send = vi.hoisted(() => vi.fn());

vi.mock('resend', () => ({
  Resend: class {
    emails = { send };
  },
}));

const bookingRow = vi.hoisted(() => ({
  current: null as Record<string, unknown> | null,
}));

vi.mock('@/lib/supabase', () => ({
  createServerSupabaseClient: () => ({
    from: () => ({
      select: () => ({
        eq: () => ({
          single: async () => ({ data: bookingRow.current, error: null }),
        }),
      }),
    }),
  }),
}));

const settlement = vi.hoisted(() => ({
  value: {
    captured: true,
    capturedCents: 6000,
    refundedCents: 0,
    netCents: 6000,
  },
}));

vi.mock('@/modules/payments/payment.repository', () => ({
  getBookingCaptureSettlement: vi.fn(async () => settlement.value),
}));

const stayAudit = vi.hoisted(() => ({ modified: false }));

vi.mock('@/modules/booking/confirmation-price', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/modules/booking/confirmation-price')>();
  return {
    ...actual,
    hasInboundStayUpdateAudit: vi.fn(async () => stayAudit.modified),
  };
});

import {
  notifyGuestBookingConfirmed,
  sendConfirmationEmail,
  sendGuestQuestionNotification,
  sendOwnerNewBookingNotification,
  type BookingEmailData,
} from './email';

const BOOKING_ID = '11111111-1111-4111-8111-111111111111';

function emailData(overrides: Partial<BookingEmailData> = {}): BookingEmailData {
  return {
    guestName: 'Ana Anić',
    guestEmail: 'gost@example.com',
    roomName: 'Ginko 1',
    checkIn: new Date(2027, 5, 1),
    checkOut: new Date(2027, 5, 3),
    nights: 2,
    totalPrice: 120,
    deposit: 60,
    bookingId: BOOKING_ID,
    status: 'confirmed',
    depositPaid: true,
    locale: 'hr',
    ...overrides,
  };
}

function confirmedBooking(overrides: Record<string, unknown> = {}) {
  return {
    id: BOOKING_ID,
    guest_name: 'Ana Anić',
    guest_email: 'gost@example.com',
    room_slug: 'ginko-1',
    check_in: '2027-06-01',
    check_out: '2027-06-03',
    nights: 2,
    total_price: 120,
    deposit: 60,
    adults: 2,
    children: 0,
    status: 'confirmed',
    deposit_paid: true,
    locale: 'hr',
    price_per_night: 60,
    ...overrides,
  };
}

describe('booking confirmation emails', () => {
  beforeEach(() => {
    send.mockReset();
    send.mockResolvedValue({ data: { id: 'email_1' }, error: null });
    process.env.RESEND_API_KEY = 're_test';
    process.env.RESEND_FROM = 'onboarding@resend.dev';
    process.env.BOOKING_VIEW_SECRET = 'test-secret';
    delete process.env.OWNER_EMAIL;
    bookingRow.current = confirmedBooking();
    stayAudit.modified = false;
    settlement.value = {
      captured: true,
      capturedCents: 6000,
      refundedCents: 0,
      netCents: 6000,
    };
  });

  it('sandbox From preusmjerava potvrdu gostu na testnu adresu', async () => {
    await sendConfirmationEmail(emailData());
    expect(send).toHaveBeenCalledTimes(1);
    const payload = send.mock.calls[0][0];
    expect(payload.from).toBe('onboarding@resend.dev');
    expect(payload.to).toBe('ginkosobe3@gmail.com');
    expect(payload.html).toContain('REZ-11111111');
    expect(payload.html).toContain('Ginko 1');
    expect(payload.html).toContain('120 €');
    expect(payload.html).toContain('Uplaćeni depozit');
    expect(payload.html).toContain('60 €');
    expect(payload.html).toContain('Ostatak na dolasku');
    expect(payload.html).toContain('14 dana');
    expect(payload.html).toContain('depozit se ne vraća');
    expect(payload.html).toContain('predviđenima zakonom');
    expect(payload.html).toContain('info@ginko-sobe.com');
    expect(payload.html).toContain(
      'Besplatno otkazivanje i povrat depozita moguće je do 14 dana prije datuma dolaska. Za otkazivanja unutar 14 dana prije dolaska depozit se ne vraća, osim u slučajevima predviđenima zakonom. Zahtjev za otkaz pošaljite na e-mail objekta s brojem rezervacije.',
    );
  });

  it('verificirani From šalje na stvarnu adresu gosta + Reply-To info@', async () => {
    process.env.RESEND_FROM =
      'Ginko Boutique Rooms & Wellness <rezervacije@ginko-sobe.com>';
    process.env.OWNER_EMAIL = 'info@ginko-sobe.com';
    await sendConfirmationEmail(emailData());
    expect(send.mock.calls[0][0].to).toBe('gost@example.com');
    expect(send.mock.calls[0][0].from).toContain('rezervacije@ginko-sobe.com');
    expect(send.mock.calls[0][0].replyTo).toBe('info@ginko-sobe.com');
  });

  it('prazan RESEND_FROM → jasna konfiguracijska greška, bez slanja', async () => {
    process.env.RESEND_FROM = '   ';
    await expect(sendConfirmationEmail(emailData())).rejects.toThrow(/RESEND_FROM/i);
    expect(send).not.toHaveBeenCalled();
  });

  it('slična adresa ne ostavlja sandbox preusmjeravanje', async () => {
    for (const from of [
      'info@ginko-sobe.com',
      'not-onboarding@resend.dev',
      'onboarding@resend.dev.evil.com',
      'Ginko <info@ginko-sobe.com>',
    ]) {
      send.mockClear();
      process.env.RESEND_FROM = from;
      await sendConfirmationEmail(emailData());
      expect(send.mock.calls[0][0].to).toBe('gost@example.com');
    }
  });

  it('bez CAPTURED ili nakon povrata ne šalje nijedan automatski mail', async () => {
    settlement.value = {
      captured: false,
      capturedCents: 0,
      refundedCents: 0,
      netCents: 0,
    };
    await notifyGuestBookingConfirmed(BOOKING_ID);
    settlement.value = {
      captured: true,
      capturedCents: 6000,
      refundedCents: 6000,
      netCents: 0,
    };
    await notifyGuestBookingConfirmed(BOOKING_ID);
    expect(send).not.toHaveBeenCalled();
  });

  it('predložak pokazuje naplaćeni iznos, ne planirani depozit', async () => {
    bookingRow.current = confirmedBooking({ deposit: 50, total_price: 120 });
    settlement.value = {
      captured: true,
      capturedCents: 6050,
      refundedCents: 0,
      netCents: 6050,
    };
    await notifyGuestBookingConfirmed(BOOKING_ID);
    const html = send.mock.calls[0][0].html as string;
    expect(html).toContain('60.50 €');
    expect(html).toContain('59.50 €');
    expect(html).not.toMatch(/(^|[^.\d])50 €/);
  });

  it('resend nakon stay synca: ugovoreni total + CAPTURED depozit + napomena, bez room×nights', async () => {
    // REZ-1FCA7893: audit outcome=updated, MyRent zadržao 42/21
    stayAudit.modified = true;
    bookingRow.current = confirmedBooking({
      check_in: '2027-01-22',
      check_out: '2027-01-24',
      nights: 2,
      total_price: 42,
      deposit: 21,
      price_per_night: 42,
    });
    settlement.value = {
      captured: true,
      capturedCents: 2100,
      refundedCents: 0,
      netCents: 2100,
    };
    await notifyGuestBookingConfirmed(BOOKING_ID);
    const guestHtml = send.mock.calls[0][0].html as string;
    expect(guestHtml).toContain('42 €');
    expect(guestHtml).toContain('21 €');
    expect(guestHtml).toContain('Ostatak na dolasku');
    expect(guestHtml).not.toContain('84 €');
    expect(guestHtml).toContain('Rezervacija je naknadno izmijenjena');
    expect(guestHtml).toContain('konačni iznos za plaćanje');
    expect(guestHtml).toContain('MyRenta još nije sinkronizirana');
  });

  it('pending ne šalje ni gostu ni vlasniku', async () => {
    await sendConfirmationEmail(emailData({ status: 'pending', depositPaid: false }));
    await sendOwnerNewBookingNotification(
      emailData({ status: 'pending', depositPaid: false }),
    );
    expect(send).not.toHaveBeenCalled();
  });

  it('potvrđena rezervacija šalje oba maila samo na testnu adresu', async () => {
    await notifyGuestBookingConfirmed(BOOKING_ID);
    expect(send).toHaveBeenCalledTimes(2);
    for (const call of send.mock.calls) {
      expect(call[0].from).toBe('onboarding@resend.dev');
      expect(call[0].to).toBe('ginkosobe3@gmail.com');
    }
    const owner = send.mock.calls.find((call) =>
      String(call[0].subject).includes('Ana Anić'),
    );
    expect(owner?.[0].html).toContain('REZ-11111111');
    expect(owner?.[0].html).toContain('Uplaćeni depozit');
    expect(owner?.[0].html).toContain('gost@example.com');
  });

  it('produkcijski From: gost→svoja adresa, vlasnik→info@, bez Gmail overridea', async () => {
    process.env.RESEND_FROM =
      'Ginko Boutique Rooms & Wellness <rezervacije@ginko-sobe.com>';
    process.env.OWNER_EMAIL = 'info@ginko-sobe.com';
    await notifyGuestBookingConfirmed(BOOKING_ID);
    expect(send).toHaveBeenCalledTimes(2);
    const tos = send.mock.calls.map((c) => c[0].to as string).sort();
    expect(tos).toEqual(['gost@example.com', 'info@ginko-sobe.com'].sort());
    expect(tos.join(' ')).not.toMatch(/gmail\.com/i);
    const guest = send.mock.calls.find((c) => c[0].to === 'gost@example.com');
    expect(guest?.[0].replyTo).toBe('info@ginko-sobe.com');
  });

  it('odbijeni mail gostu ne preskače obavijest vlasniku i baca grešku', async () => {
    send.mockImplementation(async (payload: { subject: string }) => {
      if (payload.subject.includes('Ana Anić')) {
        return { data: { id: 'owner_1' }, error: null };
      }
      return { error: { message: 'sandbox rejected' } };
    });
    await expect(notifyGuestBookingConfirmed(BOOKING_ID)).rejects.toThrow(
      'sandbox rejected',
    );
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('engleski predložak nosi stvarni uvjet otkazivanja', async () => {
    bookingRow.current = confirmedBooking({ locale: 'en' });
    await sendConfirmationEmail(emailData({ locale: 'en' }));
    const html = send.mock.calls[0][0].html as string;
    expect(html).toContain(
      'Free cancellation and deposit refund is available up to 14 days before arrival. Cancellations within 14 days of arrival are non-refundable except where required by law. Send cancellation requests by email with your booking reference.',
    );
  });

  it('češki predložak nosi češke opće uvjete', async () => {
    await sendConfirmationEmail(emailData({ locale: 'cs' }));
    const html = send.mock.calls[0][0].html as string;
    expect(html).toContain(
      'Bezplatné storno a vrácení zálohy je možné do 14 dnů před příjezdem. Storno v posledních 14 dnech před příjezdem je bez náhrady zálohy, pokud zákon nestanoví jinak. Žádosti o storno posílejte e-mailem s číslem rezervace.',
    );
    expect(send.mock.calls[0][0].subject).toContain('Rezervace byla potvrzena');
  });
});

describe('sendGuestQuestionNotification (isti Resend stack kao potvrde)', () => {
  beforeEach(() => {
    send.mockReset();
    send.mockResolvedValue({ data: { id: 'email_q1' }, error: null });
    process.env.RESEND_API_KEY = 're_test';
    process.env.RESEND_FROM =
      'Ginko Boutique Rooms & Wellness <rezervacije@ginko-sobe.com>';
    process.env.OWNER_EMAIL = 'info@ginko-sobe.com';
  });

  it('šalje vlasniku s Reply-To = email gosta i From s & u display name', async () => {
    await sendGuestQuestionNotification({
      guestEmail: 'gost@example.com',
      question: 'Imate li parking?',
      locale: 'hr',
    });
    expect(send).toHaveBeenCalledTimes(1);
    const payload = send.mock.calls[0][0];
    expect(payload.from).toBe(
      'Ginko Boutique Rooms & Wellness <rezervacije@ginko-sobe.com>',
    );
    expect(payload.to).toBe('info@ginko-sobe.com');
    expect(payload.replyTo).toBe('gost@example.com');
    expect(payload.subject).toMatch(/Pitanje gosta/);
    expect(payload.html).toContain('Imate li parking?');
    expect(payload.html).toContain('gost@example.com');
  });

  it('sandbox From preusmjerava pitanje na SANDBOX_TO (ne na OWNER_EMAIL)', async () => {
    process.env.RESEND_FROM = 'onboarding@resend.dev';
    await sendGuestQuestionNotification({
      guestEmail: 'gost@example.com',
      question: 'Imate li parking?',
      locale: 'en',
    });
    expect(send.mock.calls[0][0].to).toBe('ginkosobe3@gmail.com');
    expect(send.mock.calls[0][0].from).toBe('onboarding@resend.dev');
    expect(send.mock.calls[0][0].subject).toMatch(/Guest question/);
  });
});
