import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Regresija: kontakt modal mora slati relative same-origin POST.
 * Hardkodirani host (stari tau / apex) lomi cutover na www i CSP connect-src 'self'.
 */
describe('AskQuestionModal contact submit contract', () => {
  const source = readFileSync(
    path.join(__dirname, 'AskQuestionModal.tsx'),
    'utf8',
  );

  it('šalje POST na relative /api/questions (bez apsolutnog URL-a)', () => {
    expect(source).toMatch(/fetch\(\s*['"]\/api\/questions['"]/);
    expect(source).toMatch(/method:\s*['"]POST['"]/);
    expect(source).not.toMatch(/https?:\/\/[^'"]+\/api\/questions/);
    expect(source).not.toMatch(/ginko-tau\.vercel\.app/);
    expect(source).not.toMatch(/NEXT_PUBLIC_SITE_URL/);
  });

  it('šalje JSON polja email, question, locale', () => {
    expect(source).toMatch(/JSON\.stringify\(\s*\{[\s\S]*email:/);
    expect(source).toMatch(/question:/);
    expect(source).toMatch(/locale,/);
  });

  it('ne koristi Turnstile na kontakt obrascu', () => {
    expect(source).not.toMatch(/turnstile/i);
    expect(source).not.toMatch(/captcha/i);
  });

  it('mrežni failure i API sendFailed mapiraju na istu guest poruku (errorGeneric path)', () => {
    expect(source).toMatch(/errorGeneric/);
    expect(source).toMatch(/catch\s*\{/);
  });
});
