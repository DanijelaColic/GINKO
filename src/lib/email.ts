// Ginko booking emails — Resend HTML templates (guest + owner).

import { Resend } from 'resend';
import { formatDisplayDate, parseLocalDate } from '@/modules/booking/dates';
import {
  SITE_NAME,
  CONTACT_EMAIL,
  CONTACT_PHONE_TEL,
  CONTACT_PHONE_DISPLAY,
  CONTACT_WHATSAPP_URL,
  FREE_CANCELLATION_DAYS,
  bookingReference,
} from '@/modules/booking/booking.config';
import {
  PROPERTY_ADDRESS,
  PROPERTY_MAP_URL,
} from '@/modules/property/property-details.config';
import { createServerSupabaseClient } from '@/lib/supabase';
import { getBookingCaptureSettlement } from '@/modules/payments/payment.repository';
import { createBookingViewToken, getBookingConfirmationUrl } from '@/lib/bookingConfirmation';
import { getRoomDisplayName } from '@/modules/rooms/room.repository';
import { hasInboundStayUpdateAudit } from '@/modules/booking/confirmation-price';
import {
  BOOKING_EMAIL_REPLY_TO,
  EmailConfigError,
  envelopeRecipient,
  resolveOwnerInbox,
  resolveResendFrom,
} from '@/lib/email-delivery';

export type BookingEmailData = {
  guestName: string;
  guestFirstName?: string | null;
  guestEmail: string;
  guestPhone?: string | null;
  guestCountry?: string | null;
  needsCrib?: boolean;
  needsExtraBed?: boolean;
  breakfastGuests?: number;
  includeWellness?: boolean;
  isBusiness?: boolean;
  companyName?: string | null;
  vatId?: string | null;
  bookingFor?: 'self' | 'other';
  guestStayingName?: string | null;
  roomName: string;
  checkIn: Date;
  checkOut: Date;
  nights: number;
  totalPrice: number;
  deposit: number;
  bookingId?: string;
  confirmationUrl?: string;
  locale?: 'hr' | 'en' | 'cs';
  adults?: number;
  children?: number;
  status?: 'pending' | 'confirmed' | 'cancelled';
  depositPaid?: boolean;
  notes?: string | null;
  pricePerNight?: number | null;
  /** Termin naknadno izmijenjen; MyRent total nije u Ginku. */
  stayModifiedAfterQuote?: boolean;
};

const OWNER_INBOX = () => resolveOwnerInbox();

function getResend(): Resend | null {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  if (!apiKey) {
    console.warn('[email] RESEND_API_KEY nije postavljen — emailovi se ne šalju');
    return null;
  }
  return new Resend(apiKey);
}

/** Validated From — throws EmailConfigError if RESEND_FROM missing/empty. */
function FROM(): string {
  return resolveResendFrom().from;
}

type FullData = BookingEmailData & {
  checkInStr: string;
  checkOutStr: string;
  reference: string | null;
  balance: number;
};

function buildFullData(data: BookingEmailData): FullData {
  const total = Number(data.totalPrice) || 0;
  const deposit = Number(data.deposit) || 0;
  return {
    ...data,
    checkInStr: formatDisplayDate(data.checkIn, data.locale ?? 'hr'),
    checkOutStr: formatDisplayDate(data.checkOut, data.locale ?? 'hr'),
    reference: data.bookingId ? bookingReference(data.bookingId) : null,
    balance: Math.max(0, Math.round((total - deposit) * 100) / 100),
  };
}

/** Map DB booking row → email payload */
export function bookingRowToEmailData(
  booking: Record<string, unknown>,
  opts?: { confirmationUrl?: string; roomName?: string },
): BookingEmailData {
  const localeRaw = booking.locale;
  const locale =
    localeRaw === 'en' || localeRaw === 'cs' ? localeRaw : 'hr';
  const slug = String(booking.room_slug ?? '');

  return {
    guestName: String(booking.guest_name ?? ''),
    guestFirstName: (booking.guest_first_name as string | null) ?? null,
    guestEmail: String(booking.guest_email ?? ''),
    guestPhone: (booking.guest_phone as string | null) ?? null,
    guestCountry: (booking.guest_country as string | null) ?? null,
    needsCrib: booking.needs_crib === true,
    needsExtraBed: booking.needs_extra_bed === true,
    breakfastGuests: Number(booking.breakfast_guests ?? 0),
    includeWellness: booking.include_wellness === true,
    isBusiness: booking.is_business === true,
    companyName: (booking.company_name as string | null) ?? null,
    vatId: (booking.vat_id as string | null) ?? null,
    bookingFor: booking.booking_for === 'other' ? 'other' : 'self',
    guestStayingName: (booking.guest_staying_name as string | null) ?? null,
    roomName: opts?.roomName ?? getRoomDisplayName(slug, locale),
    checkIn: parseLocalDate(String(booking.check_in)),
    checkOut: parseLocalDate(String(booking.check_out)),
    nights: Number(booking.nights ?? 0),
    totalPrice: Number(booking.total_price ?? 0),
    deposit: Number(booking.deposit ?? 0),
    bookingId: String(booking.id ?? ''),
    confirmationUrl: opts?.confirmationUrl,
    locale,
    adults: Number(booking.adults ?? 1),
    children: Number(booking.children ?? 0),
    status:
      booking.status === 'confirmed' || booking.status === 'cancelled'
        ? booking.status
        : 'pending',
    depositPaid: booking.deposit_paid === true,
    notes: (booking.notes as string | null) ?? null,
    pricePerNight: booking.price_per_night != null ? Number(booking.price_per_night) : null,
    // stayModifiedAfterQuote puni pozivatelj (notify / resend) iz stay audita
  };
}

/** Obavijest vlasniku tek za potvrđenu rezervaciju (nakon naplate). */
export async function sendOwnerNewBookingNotification(data: BookingEmailData): Promise<void> {
  if (data.status !== 'confirmed') {
    console.warn(
      '[email] skip owner notification — status is not confirmed:',
      data.status,
    );
    return;
  }

  const resend = getResend();
  if (!resend) {
    throw new Error('Email servis nije konfiguriran');
  }

  const d = buildFullData(data);
  const ref = d.reference ? ` ${d.reference}` : '';

  let from: string;
  try {
    from = FROM();
  } catch (err) {
    if (err instanceof EmailConfigError) {
      console.error('[email] config:', err.message);
      throw err;
    }
    throw err;
  }

  const result = await resend.emails.send({
    from,
    to: envelopeRecipient(OWNER_INBOX()),
    subject: `Rezervacija potvrđena${ref} – ${d.guestName} | ${d.roomName}`,
    html: ownerNewBookingHtml(d),
  });

  if (result.error) {
    console.error('[email] Owner email API error:', result.error);
    throw new Error(result.error.message);
  }
}

/** @deprecated Koristi sendOwnerNewBookingNotification */
export async function sendNewBookingEmails(data: BookingEmailData): Promise<void> {
  await sendOwnerNewBookingNotification(data);
}

export type GuestQuestionEmailData = {
  guestEmail: string;
  question: string;
  locale?: 'hr' | 'en' | 'cs';
};

/** Obavijest vlasniku o pitanju s FAQ sekcije. */
export async function sendGuestQuestionNotification(
  data: GuestQuestionEmailData,
): Promise<void> {
  const resend = getResend();
  if (!resend) {
    throw new Error('Email servis nije konfiguriran');
  }

  const locale = data.locale ?? 'hr';
  const subject =
    locale === 'en'
      ? `Guest question – ${SITE_NAME}`
      : locale === 'cs'
        ? `Dotaz hosta – ${SITE_NAME}`
        : `Pitanje gosta – ${SITE_NAME}`;

  let from: string;
  try {
    from = FROM();
  } catch (err) {
    if (err instanceof EmailConfigError) {
      console.error('[email] config:', err.message);
      throw err;
    }
    throw err;
  }

  const result = await resend.emails.send({
    from,
    to: envelopeRecipient(OWNER_INBOX()),
    replyTo: data.guestEmail,
    subject,
    html: guestQuestionHtml(data),
  });

  if (result.error) {
    console.error('[email] Guest question API error:', result.error);
    throw new Error(result.error.message);
  }
}

/**
 * Oba automatska maila nakon potvrde: gost i vlasnik.
 * Poziva se samo kad je CAS pending→confirmed uspio. Greška slanja se baca
 * pozivatelju; ne dira status rezervacije ni naplatu.
 */
export async function notifyGuestBookingConfirmed(bookingId: string): Promise<void> {
  const supabase = createServerSupabaseClient();
  const { data: booking, error } = await supabase
    .from('bookings')
    .select('*')
    .eq('id', bookingId)
    .single();

  if (error || !booking?.guest_email) return;

  if (booking.status !== 'confirmed') {
    console.warn(
      '[email] skip confirmation emails — booking not confirmed:',
      bookingId,
      booking.status,
    );
    return;
  }

  const token = createBookingViewToken(booking.id, booking.guest_email);
  const confirmationUrl = getBookingConfirmationUrl(
    booking.id,
    token,
    undefined,
    typeof booking.locale === 'string' ? booking.locale : 'hr',
  );

  const paid = await paidConfirmationAmounts(bookingId);
  if (!paid) return;

  const emailData = bookingRowToEmailData(booking as Record<string, unknown>, {
    confirmationUrl,
  });
  emailData.deposit = paid.euros;
  emailData.depositPaid = true;
  emailData.stayModifiedAfterQuote = await hasInboundStayUpdateAudit(bookingId);
  const failures: string[] = [];

  try {
    await sendConfirmationEmail(emailData);
  } catch (err) {
    console.error('[email] notify guest confirmation:', err);
    failures.push(err instanceof Error ? err.message : 'guest confirmation failed');
  }

  try {
    await sendOwnerNewBookingNotification(emailData);
  } catch (err) {
    console.error('[email] notify owner confirmation:', err);
    failures.push(err instanceof Error ? err.message : 'owner notification failed');
  }

  if (failures.length > 0) {
    throw new Error(failures.join('; '));
  }
}

/** CAPTURED minus uspjeli povrati. null = nema što prikazati kao uplatu. */
export async function paidConfirmationAmounts(
  bookingId: string,
): Promise<{ euros: number } | null> {
  const settlement = await getBookingCaptureSettlement(bookingId);
  if (!settlement.captured || settlement.netCents <= 0) return null;
  return { euros: settlement.netCents / 100 };
}

export function formatEur(amount: number): string {
  const cents = Math.round(amount * 100);
  const euros = cents / 100;
  return Number.isInteger(euros) ? `${euros} €` : `${euros.toFixed(2)} €`;
}

/** Ponovno slanje gostu (admin) — potvrda rezervacije. */
export async function sendConfirmationEmail(data: BookingEmailData): Promise<void> {
  if (data.status !== 'confirmed') {
    console.warn(
      '[email] skip confirmation email — status is not confirmed:',
      data.status,
    );
    return;
  }

  const resend = getResend();
  if (!resend) {
    throw new Error('Email servis nije konfiguriran');
  }

  const d = buildFullData(data);
  const locale = data.locale ?? 'hr';
  const refBit = d.reference ? ` ${d.reference}` : '';

  let from: string;
  try {
    from = FROM();
  } catch (err) {
    if (err instanceof EmailConfigError) {
      console.error('[email] config:', err.message);
      throw err;
    }
    throw err;
  }

  const result = await resend.emails.send({
    from,
    to: envelopeRecipient(data.guestEmail),
    replyTo: BOOKING_EMAIL_REPLY_TO,
    subject:
      locale === 'en'
        ? `Booking confirmed${refBit} – ${d.roomName} | ${SITE_NAME}`
        : locale === 'cs'
          ? `Rezervace byla potvrzena${refBit} – ${d.roomName} | ${SITE_NAME}`
          : `Rezervacija potvrđena${refBit} – ${d.roomName} | ${SITE_NAME}`,
    html: guestConfirmedHtml(d, locale),
  });

  if (result.error) {
    console.error('[email] Confirmation email failed:', result.error);
    throw new Error(result.error.message);
  }
}

// ── Shared HTML bits ──────────────────────────────────────────────

type Locale = 'hr' | 'en' | 'cs';

function t(
  locale: Locale,
  strings: { hr: string; en: string; cs: string },
): string {
  return strings[locale];
}

function row(label: string, value: string, opts?: { strong?: boolean; accent?: boolean }) {
  const style = opts?.accent
    ? 'font-weight:600;font-size:16px;color:#3a6b4a;'
    : opts?.strong
      ? 'font-weight:600;color:#1e2d22;'
      : 'color:#1e2d22;';
  return `<tr>
    <td style="padding:8px 0;color:#6b7a6e;width:140px;vertical-align:top;">${label}</td>
    <td style="padding:8px 0;${style}">${value}</td>
  </tr>`;
}

function extrasRows(d: FullData, locale: Locale): string {
  const parts: string[] = [];
  if (d.bookingFor === 'other' && d.guestStayingName) {
    parts.push(
      row(
        t(locale, { hr: 'Boravi gost', en: 'Staying guest', cs: 'Ubytovaný host' }),
        escapeHtml(d.guestStayingName),
        { strong: true },
      ),
    );
  }
  if (d.needsExtraBed) {
    parts.push(
      row(
        t(locale, { hr: 'Pomoćni ležaj', en: 'Extra bed', cs: 'Přistýlka' }),
        t(locale, { hr: 'Da (20 €/noć)', en: 'Yes (€20/night)', cs: 'Ano (20 €/noc)' }),
        { strong: true },
      ),
    );
  }
  if (d.needsCrib) {
    parts.push(
      row(
        t(locale, { hr: 'Dječji krevetić', en: 'Baby crib', cs: 'Dětská postýlka' }),
        t(locale, { hr: 'Da (20 €/noć)', en: 'Yes (€20/night)', cs: 'Ano (20 €/noc)' }),
        { strong: true },
      ),
    );
  }
  if (d.breakfastGuests && d.breakfastGuests > 0) {
    parts.push(
      row(
        t(locale, { hr: 'Doručak', en: 'Breakfast', cs: 'Snídaně' }),
        `${d.breakfastGuests}×`,
        { strong: true },
      ),
    );
  }
  if (d.includeWellness) {
    parts.push(
      row(
        t(locale, { hr: 'Wellness', en: 'Wellness', cs: 'Wellness' }),
        t(locale, {
          hr: 'Sauna + jacuzzi uključeni',
          en: 'Sauna + jacuzzi included',
          cs: 'Sauna + vířivka v ceně',
        }),
        { strong: true },
      ),
    );
  }
  if (d.isBusiness) {
    const biz = [
      d.companyName ? escapeHtml(d.companyName) : '',
      d.vatId
        ? `${t(locale, { hr: 'PDV', en: 'VAT', cs: 'DIČ' })}: ${escapeHtml(d.vatId)}`
        : '',
    ]
      .filter(Boolean)
      .join(' · ');
    parts.push(
      row(
        t(locale, { hr: 'Poslovno', en: 'Business', cs: 'Služebně' }),
        biz || t(locale, { hr: 'Da', en: 'Yes', cs: 'Ano' }),
      ),
    );
  }
  return parts.join('');
}

function slavicCount(n: number, one: string, few: string, many: string) {
  if (n === 1) return one;
  if (n >= 2 && n <= 4) return `${n} ${few}`;
  return `${n} ${many}`;
}

function guestsLabel(d: FullData, locale: Locale): string {
  const adults = d.adults ?? 1;
  const children = d.children ?? 0;
  if (locale === 'en') {
    return `${adults} adult${adults === 1 ? '' : 's'}${children ? `, ${children} child${children === 1 ? '' : 'ren'}` : ''}`;
  }
  if (locale === 'cs') {
    const a = slavicCount(adults, '1 dospělý', 'dospělí', 'dospělých');
    if (!children) return a;
    const c = slavicCount(children, '1 dítě', 'děti', 'dětí');
    return `${a}, ${c}`;
  }
  const a =
    adults === 1 ? '1 odrasla' : adults < 5 ? `${adults} odrasle` : `${adults} odraslih`;
  if (!children) return a;
  const c = children === 1 ? '1 dijete' : `${children} djece`;
  return `${a}, ${c}`;
}

function paymentBlock(d: FullData, locale: Locale, _forGuest: boolean): string {
  const depositNote = d.depositPaid
    ? t(locale, {
        hr: 'Uplaćeni depozit',
        en: 'Deposit paid',
        cs: 'Zaplacená záloha',
      })
    : t(locale, {
        hr: 'Depozit (čeka uplatu)',
        en: 'Deposit (awaiting payment)',
        cs: 'Záloha (čeká na platbu)',
      });

  const stayNote = d.stayModifiedAfterQuote
    ? `<p style="margin:12px 0 0;font-size:12px;color:#92400e;line-height:1.55;">${t(locale, {
        hr: 'Rezervacija je naknadno izmijenjena. Prikazani iznosi su ugovorena cijena i stvarno uplaćeni depozit. Aktualnu cijenu i konačni iznos za plaćanje potvrdite s objektom — ukupna cijena iz MyRenta još nije sinkronizirana u Ginko.',
        en: 'This booking was changed after confirmation. Amounts shown are the contracted total and the deposit actually paid. Please confirm the current price and final amount due with the property — the MyRent total is not yet synced into Ginko.',
        cs: 'Rezervace byla po potvrzení změněna. Zobrazené částky jsou sjednaná cena a skutečně zaplacená záloha. Aktuální cenu a konečnou částku k úhradě potvrďte u objektu — celková cena z MyRentu ještě není synchronizována do Ginka.',
      })}</p>`
    : '';

  return `
    <div style="background:#f2ede6;border-radius:8px;padding:16px;margin:20px 0;">
      <table style="width:100%;font-size:14px;border-collapse:collapse;">
        ${row(t(locale, { hr: 'Ukupno', en: 'Total', cs: 'Celkem' }), formatEur(d.totalPrice), { accent: true })}
        ${row(depositNote, formatEur(d.deposit), { strong: true })}
        ${row(
          t(locale, {
            hr: 'Ostatak na dolasku',
            en: 'Balance on arrival',
            cs: 'Zbytek při příjezdu',
          }),
          formatEur(d.balance),
          { strong: true },
        )}
      </table>
      ${stayNote}
    </div>`;
}

function guestFirstName(d: { guestFirstName?: string | null; guestName: string }): string {
  const fromField = d.guestFirstName?.trim();
  if (fromField) return fromField;
  return d.guestName.trim().split(/\s+/)[0] || d.guestName;
}

function contactFooter(locale: Locale): string {
  return `
    <div style="margin-top:24px;padding-top:16px;border-top:1px solid #e8e4dc;font-size:13px;color:#6b7a6e;line-height:1.7;">
      <p style="margin:0 0 4px;font-weight:600;color:#1e2d22;">${SITE_NAME}</p>
      <p style="margin:0;">
        <a href="${PROPERTY_MAP_URL}" style="color:#3a6b4a;">${PROPERTY_ADDRESS}</a>
      </p>
      <p style="margin:8px 0 0;">
        <a href="tel:${CONTACT_PHONE_TEL}" style="color:#3a6b4a;">${CONTACT_PHONE_DISPLAY}</a>
        ·
        <a href="mailto:${CONTACT_EMAIL}" style="color:#3a6b4a;">${CONTACT_EMAIL}</a>
        ·
        <a href="${CONTACT_WHATSAPP_URL}" style="color:#3a6b4a;">WhatsApp</a>
      </p>
    </div>`;
}

function houseRulesBlock(locale: Locale): string {
  const items =
    locale === 'en'
      ? [
          'Free private parking on site',
          'No smoking indoors (terrace/yard OK)',
          'Quiet hours 23:00–07:00',
          'Pets on request (cleaning fee €15 / day)',
        ]
      : locale === 'cs'
        ? [
            'Soukromé parkování u objektu zdarma',
            'Kouření pouze na terase / na dvoře',
            'Noční klid 23:00–07:00',
            'Domácí mazlíčci na vyžádání (úklid 15 € / den)',
          ]
        : [
            'Besplatan privatni parking uz objekt',
            'Pušenje samo na terasi / u dvorištu',
            'Mir od 23:00 do 07:00',
            'Kućni ljubimci na upit (čišćenje 15 € / dan)',
          ];

  return `
    <div style="margin-top:20px;">
      <p style="margin:0 0 8px;font-size:13px;font-weight:600;color:#1e2d22;text-transform:uppercase;letter-spacing:0.04em;">
        ${t(locale, { hr: 'Korisne informacije', en: 'Useful information', cs: 'Užitečné informace' })}
      </p>
      <ul style="margin:0;padding-left:18px;color:#6b7a6e;font-size:13px;line-height:1.7;">
        ${items.map((i) => `<li>${i}</li>`).join('')}
      </ul>
    </div>`;
}

function ctaButton(href: string, label: string): string {
  return `
    <p style="margin:24px 0 0;text-align:center;">
      <a href="${href}"
         style="display:inline-block;background:#3a6b4a;color:#fff;text-decoration:none;
                font-weight:600;font-size:14px;padding:12px 28px;border-radius:8px;">
        ${label}
      </a>
    </p>`;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ── Templates ─────────────────────────────────────────────────────

/** Isti tekst kao terms.cancellationBody, uz {days} = FREE_CANCELLATION_DAYS. */
function cancellationCopy(locale: Locale, _reference: string | null): string {
  const days = FREE_CANCELLATION_DAYS;
  return t(locale, {
    hr: `Besplatno otkazivanje i povrat depozita moguće je do ${days} dana prije datuma dolaska. Za otkazivanja unutar ${days} dana prije dolaska depozit se ne vraća, osim u slučajevima predviđenima zakonom. Zahtjev za otkaz pošaljite na e-mail objekta s brojem rezervacije.`,
    en: `Free cancellation and deposit refund is available up to ${days} days before arrival. Cancellations within ${days} days of arrival are non-refundable except where required by law. Send cancellation requests by email with your booking reference.`,
    cs: `Bezplatné storno a vrácení zálohy je možné do ${days} dnů před příjezdem. Storno v posledních ${days} dnech před příjezdem je bez náhrady zálohy, pokud zákon nestanoví jinak. Žádosti o storno posílejte e-mailem s číslem rezervace.`,
  });
}

function guestConfirmedHtml(d: FullData, locale: Locale): string {
  const name = escapeHtml(guestFirstName(d));
  const greeting = t(locale, {
    hr: `Poštovani/a ${name},`,
    en: `Dear ${name},`,
    cs: `Vážená/ý ${name},`,
  });
  const msg = t(locale, {
    hr: 'Vaša rezervacija je potvrđena. Veselimo se vašem dolasku.',
    en: 'Your booking is confirmed. We look forward to your stay.',
    cs: 'Vaše rezervace byla potvrzena. Těšíme se na váš pobyt.',
  });
  const cancellation = cancellationCopy(locale, d.reference);

  const nightsLabel =
    locale === 'en'
      ? `${d.nights} night${d.nights === 1 ? '' : 's'}`
      : locale === 'cs'
        ? slavicCount(d.nights, '1 noc', 'noci', 'nocí')
        : d.nights === 1
          ? '1 noć'
          : `${d.nights} noći`;

  return emailShell(
    `
    <div style="background:#3a6b4a;padding:28px 24px;text-align:center;">
      <h1 style="color:#fff;font-size:20px;margin:0;font-family:Georgia,serif;">${SITE_NAME}</h1>
      ${
        d.reference
          ? `<p style="color:#e8f0ea;margin:10px 0 0;font-size:13px;font-family:monospace;">${d.reference}</p>`
          : ''
      }
      <p style="color:#fff;margin:16px 0 0;font-size:17px;font-weight:600;">${greeting}</p>
    </div>
    <div style="padding:28px 24px;">
      <p style="color:#166534;font-weight:600;margin:0 0 20px;font-size:16px;">✓ ${msg}</p>

      <table style="width:100%;font-size:14px;border-collapse:collapse;">
        ${
          d.reference
            ? row(
                t(locale, {
                  hr: 'Broj rezervacije',
                  en: 'Booking reference',
                  cs: 'Číslo rezervace',
                }),
                d.reference,
                { strong: true },
              )
            : ''
        }
        ${row(t(locale, { hr: 'Soba', en: 'Room', cs: 'Pokoj' }), escapeHtml(d.roomName), { strong: true })}
        ${row(
          t(locale, { hr: 'Prijava', en: 'Check-in', cs: 'Příjezd' }),
          `${d.checkInStr} · 14:00–22:00`,
          { strong: true },
        )}
        ${row(
          t(locale, { hr: 'Odjava', en: 'Check-out', cs: 'Odjezd' }),
          `${d.checkOutStr} · ${t(locale, { hr: 'do 10:00', en: 'by 10:00', cs: 'do 10:00' })}`,
          { strong: true },
        )}
        ${row(t(locale, { hr: 'Trajanje', en: 'Duration', cs: 'Délka pobytu' }), nightsLabel)}
        ${row(t(locale, { hr: 'Gosti', en: 'Guests', cs: 'Hosté' }), guestsLabel(d, locale))}
        ${extrasRows(d, locale)}
      </table>

      ${paymentBlock(d, locale, true)}

      <p style="margin:0 0 8px;font-size:13px;color:#6b7a6e;line-height:1.6;">${cancellation}</p>

      ${
        d.confirmationUrl
          ? ctaButton(
              d.confirmationUrl,
              t(locale, {
                hr: 'Otvori rezervaciju',
                en: 'Open your booking',
                cs: 'Otevřít rezervaci',
              }),
            )
          : ''
      }

      ${houseRulesBlock(locale)}
      ${contactFooter(locale)}
    </div>
  `,
    locale,
  );
}

function ownerNewBookingHtml(d: FullData): string {
  const locale: Locale = 'hr';
  const statusLabel =
    d.status === 'confirmed'
      ? 'Potvrđena'
      : d.status === 'cancelled'
        ? 'Otkazana'
        : 'Na čekanju (pending)';
  const statusColor =
    d.status === 'confirmed' ? '#166534' : d.status === 'cancelled' ? '#b45309' : '#c26c0a';

  const phone = d.guestPhone
    ? `<a href="tel:${escapeHtml(d.guestPhone)}" style="color:#3a6b4a;">${escapeHtml(d.guestPhone)}</a>`
    : '—';
  const waPrefill = encodeURIComponent(
    `Pozdrav ${d.guestName}, vezano uz rezervaciju ${d.reference ?? d.roomName}…`,
  );
  const guestWa = d.guestPhone
    ? `https://wa.me/${d.guestPhone.replace(/\D/g, '')}?text=${waPrefill}`
    : null;

  return emailShell(`
    <div style="background:#3a6b4a;padding:20px 24px;">
      <h1 style="color:#fff;font-size:18px;margin:0;">Rezervacija potvrđena</h1>
      ${
        d.reference
          ? `<p style="color:#e8f0ea;margin:8px 0 0;font-size:13px;font-family:monospace;">${d.reference}</p>`
          : ''
      }
    </div>
    <div style="padding:24px;">
      <p style="margin:0 0 16px;">
        <span style="display:inline-block;background:#f2ede6;color:${statusColor};
                     font-size:12px;font-weight:600;padding:4px 10px;border-radius:999px;">
          ${statusLabel}${d.depositPaid ? ' · depozit plaćen' : ''}
        </span>
      </p>

      <table style="width:100%;font-size:14px;border-collapse:collapse;">
        ${d.reference ? row('Broj rezervacije', d.reference, { strong: true }) : ''}
        ${row('Soba', escapeHtml(d.roomName), { strong: true })}
        ${row('Gost', escapeHtml(d.guestName), { strong: true })}
        ${row('Email', `<a href="mailto:${escapeHtml(d.guestEmail)}" style="color:#3a6b4a;">${escapeHtml(d.guestEmail)}</a>`)}
        ${row('Telefon', phone)}
        ${d.guestCountry ? row('Zemlja', escapeHtml(d.guestCountry)) : ''}
        ${row('Gosti', guestsLabel(d, locale))}
        ${extrasRows(d, locale)}
        ${row('Check-in', `${d.checkInStr} · od 14:00`, { strong: true })}
        ${row('Check-out', `${d.checkOutStr} · do 10:00`, { strong: true })}
        ${row('Noći', String(d.nights))}
        ${
          d.pricePerNight
            ? row('Cijena / noć', `${d.pricePerNight} €`)
            : ''
        }
      </table>

      ${paymentBlock(d, locale, false)}

      <p style="margin:0 0 8px;font-size:13px;color:#6b7a6e;line-height:1.6;">${cancellationCopy('hr', d.reference)}</p>

      ${
        d.notes
          ? `<div style="margin:16px 0;padding:12px;background:#fff8e6;border-radius:8px;font-size:13px;color:#6b7a6e;">
               <strong style="color:#1e2d22;">Napomena gosta:</strong><br/>
               ${escapeHtml(d.notes).replace(/\n/g, '<br/>')}
             </div>`
          : ''
      }

      <p style="margin:20px 0 0;font-size:13px;line-height:1.8;">
        ${
          d.confirmationUrl
            ? `<a href="${d.confirmationUrl}" style="color:#3a6b4a;font-weight:600;">Otvori potvrdu / admin link</a><br/>`
            : ''
        }
        <a href="mailto:${escapeHtml(d.guestEmail)}" style="color:#3a6b4a;">Odgovori emailom</a>
        ${
          d.guestPhone
            ? ` · <a href="tel:${escapeHtml(d.guestPhone)}" style="color:#3a6b4a;">Nazovi</a>`
            : ''
        }
        ${
          guestWa
            ? ` · <a href="${guestWa}" style="color:#3a6b4a;">WhatsApp gostu</a>`
            : ''
        }
      </p>
    </div>
  `);
}

function guestQuestionHtml(data: GuestQuestionEmailData): string {
  const escapedQuestion = escapeHtml(data.question).replace(/\n/g, '<br>');

  return emailShell(`
    <div style="background:#3a6b4a;padding:20px 24px;">
      <h1 style="color:#fff;font-size:18px;margin:0;">Novo pitanje gosta</h1>
    </div>
    <div style="padding:24px;">
      <p style="margin:0 0 16px;font-size:14px;color:#6b7a6e;">
        Pitanje poslano s FAQ sekcije na web stranici.
      </p>
      <table style="width:100%;font-size:14px;border-collapse:collapse;">
        <tr>
          <td style="padding:8px 0;color:#6b7a6e;width:120px;vertical-align:top;">Email</td>
          <td><a href="mailto:${escapeHtml(data.guestEmail)}" style="color:#3a6b4a;">${escapeHtml(data.guestEmail)}</a></td>
        </tr>
        <tr>
          <td style="padding:8px 0;color:#6b7a6e;vertical-align:top;">Pitanje</td>
          <td style="line-height:1.6;white-space:pre-wrap;">${escapedQuestion}</td>
        </tr>
      </table>
    </div>
  `);
}

function emailShell(inner: string, locale: Locale = 'hr'): string {
  return `<!DOCTYPE html><html lang="${locale}"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:16px;background:#faf8f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
<div style="max-width:560px;margin:0 auto;background:#fff;border-radius:12px;overflow:hidden;border:1px solid #e8e4dc;">${inner}</div>
</body></html>`;
}
