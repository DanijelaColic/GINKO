import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const sendGuestQuestionNotification = vi.hoisted(() => vi.fn());

vi.mock('@/lib/email', () => ({
  sendGuestQuestionNotification: (...args: unknown[]) =>
    sendGuestQuestionNotification(...args),
}));

import { POST } from './route';

function questionsRequest(
  body: unknown,
  opts?: { ip?: string; method?: string },
) {
  const headers = new Headers({ 'content-type': 'application/json' });
  if (opts?.ip) headers.set('x-forwarded-for', opts.ip);
  return new NextRequest('http://localhost/api/questions', {
    method: opts?.method ?? 'POST',
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

describe('POST /api/questions', () => {
  beforeEach(() => {
    sendGuestQuestionNotification.mockReset();
    sendGuestQuestionNotification.mockResolvedValue(undefined);
    delete process.env.VERCEL_ENV;
  });

  it('preview okruženje blokira slanje (403 previewWritesDisabled)', async () => {
    process.env.VERCEL_ENV = 'preview';
    const res = await POST(
      questionsRequest(
        { email: 'gost@example.com', question: 'Imate li parking?', locale: 'hr' },
        { ip: '203.0.113.1' },
      ),
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'previewWritesDisabled' });
    expect(sendGuestQuestionNotification).not.toHaveBeenCalled();
  });

  it('nevaljani JSON → 400 invalidRequest', async () => {
    const req = new NextRequest('http://localhost/api/questions', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-forwarded-for': '203.0.113.2',
      },
      body: '{not-json',
    });
    const res = await POST(req);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'invalidRequest' });
  });

  it('nevaljani email → 400 invalidEmail', async () => {
    const res = await POST(
      questionsRequest(
        { email: 'nije-email', question: 'Imate li parking?', locale: 'hr' },
        { ip: '203.0.113.3' },
      ),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'invalidEmail' });
    expect(sendGuestQuestionNotification).not.toHaveBeenCalled();
  });

  it('kratko pitanje → 400 questionTooShort', async () => {
    const res = await POST(
      questionsRequest(
        { email: 'gost@example.com', question: 'ab', locale: 'hr' },
        { ip: '203.0.113.4' },
      ),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'questionTooShort' });
  });

  it('predugo pitanje → 400 questionTooLong', async () => {
    const res = await POST(
      questionsRequest(
        {
          email: 'gost@example.com',
          question: 'x'.repeat(301),
          locale: 'hr',
        },
        { ip: '203.0.113.5' },
      ),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'questionTooLong' });
  });

  it('valjani upit → šalje notifikaciju i 200 ok', async () => {
    const res = await POST(
      questionsRequest(
        {
          email: ' gost@example.com ',
          question: '  Imate li parking?  ',
          locale: 'hr',
        },
        { ip: '203.0.113.6' },
      ),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(sendGuestQuestionNotification).toHaveBeenCalledWith({
      guestEmail: 'gost@example.com',
      question: 'Imate li parking?',
      locale: 'hr',
    });
  });

  it('greška Resenda → 500 sendFailed (bez curenja detalja)', async () => {
    sendGuestQuestionNotification.mockRejectedValue(new Error('resend down'));
    const res = await POST(
      questionsRequest(
        { email: 'gost@example.com', question: 'Imate li parking?', locale: 'en' },
        { ip: '203.0.113.7' },
      ),
    );
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'sendFailed' });
  });

  it('rate limit nakon 8 upita s istog IP → 429', async () => {
    const ip = '203.0.113.99';
    for (let i = 0; i < 8; i += 1) {
      const res = await POST(
        questionsRequest(
          {
            email: `gost${i}@example.com`,
            question: 'Imate li parking?',
            locale: 'hr',
          },
          { ip },
        ),
      );
      expect(res.status).toBe(200);
    }
    const blocked = await POST(
      questionsRequest(
        {
          email: 'gost9@example.com',
          question: 'Imate li parking?',
          locale: 'hr',
        },
        { ip },
      ),
    );
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get('Retry-After')).toBeTruthy();
    expect(sendGuestQuestionNotification).toHaveBeenCalledTimes(8);
  });
});
