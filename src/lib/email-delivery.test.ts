import { afterEach, describe, expect, it } from 'vitest';
import {
  BOOKING_EMAIL_REPLY_TO,
  EmailConfigError,
  RESEND_SANDBOX_FROM,
  RESEND_SANDBOX_TO,
  envelopeRecipient,
  resolveOwnerInbox,
  resolveResendFrom,
} from './email-delivery';

describe('resolveResendFrom', () => {
  const prev = process.env.RESEND_FROM;

  afterEach(() => {
    if (prev === undefined) delete process.env.RESEND_FROM;
    else process.env.RESEND_FROM = prev;
  });

  it('undefined → EmailConfigError', () => {
    expect(() => resolveResendFrom({})).toThrow(EmailConfigError);
  });

  it('nullish / empty / whitespace → EmailConfigError', () => {
    expect(() => resolveResendFrom({ RESEND_FROM: '' })).toThrow(/prazan/i);
    expect(() => resolveResendFrom({ RESEND_FROM: '   ' })).toThrow(/prazan/i);
  });

  it('onboarding@resend.dev → sandbox', () => {
    expect(resolveResendFrom({ RESEND_FROM: RESEND_SANDBOX_FROM })).toEqual({
      from: RESEND_SANDBOX_FROM,
      address: RESEND_SANDBOX_FROM,
      mode: 'sandbox',
    });
  });

  it('produkcijski From → production', () => {
    const from =
      'Ginko Boutique Rooms & Wellness <rezervacije@ginko-sobe.com>';
    expect(resolveResendFrom({ RESEND_FROM: from })).toMatchObject({
      from,
      address: 'rezervacije@ginko-sobe.com',
      mode: 'production',
    });
  });
});

describe('envelopeRecipient', () => {
  it('sandbox preusmjerava na testni inbox', () => {
    expect(
      envelopeRecipient('gost@example.com', {
        RESEND_FROM: RESEND_SANDBOX_FROM,
      }),
    ).toBe(RESEND_SANDBOX_TO);
  });

  it('production šalje na stvarnog primatelja (gost)', () => {
    expect(
      envelopeRecipient('gost@example.com', {
        RESEND_FROM: 'Ginko <rezervacije@ginko-sobe.com>',
      }),
    ).toBe('gost@example.com');
  });

  it('production šalje vlasniku na info@', () => {
    expect(
      envelopeRecipient('info@ginko-sobe.com', {
        RESEND_FROM: 'Ginko <rezervacije@ginko-sobe.com>',
      }),
    ).toBe('info@ginko-sobe.com');
  });

  it('production ne preusmjerava na Gmail', () => {
    const to = envelopeRecipient('gost@example.com', {
      RESEND_FROM: 'Ginko <rezervacije@ginko-sobe.com>',
    });
    expect(to).not.toContain('gmail.com');
    expect(to).not.toBe(RESEND_SANDBOX_TO);
  });
});

describe('resolveOwnerInbox / reply-to', () => {
  it('OWNER_EMAIL env ima prednost', () => {
    expect(resolveOwnerInbox({ OWNER_EMAIL: 'info@ginko-sobe.com' })).toBe(
      'info@ginko-sobe.com',
    );
  });

  it('default owner inbox je info@', () => {
    expect(resolveOwnerInbox({})).toBe('info@ginko-sobe.com');
  });

  it('booking reply-to je info@', () => {
    expect(BOOKING_EMAIL_REPLY_TO).toBe('info@ginko-sobe.com');
  });
});
