/**
 * Resend delivery modes:
 * - sandbox: RESEND_FROM is exactly onboarding@resend.dev → all mail to SANDBOX_TO
 * - production: verified domain From → real recipients; no silent Gmail override
 *
 * Empty / whitespace RESEND_FROM → clear config error (do not send).
 */

export const RESEND_SANDBOX_FROM = 'onboarding@resend.dev';
/** Controlled test inbox while Resend domain is unverified (sandbox From only). */
export const RESEND_SANDBOX_TO = 'ginkosobe3@gmail.com';

/** Reply-To on guest booking confirmations (object inbox). */
export const BOOKING_EMAIL_REPLY_TO = 'info@ginko-sobe.com';

export type EmailDeliveryMode = 'sandbox' | 'production';

export class EmailConfigError extends Error {
  readonly code = 'email_config_invalid';
  constructor(message: string) {
    super(message);
    this.name = 'EmailConfigError';
  }
}

function extractEmailAddress(raw: string): string {
  const match = raw.match(/<([^>]+)>/);
  return (match?.[1] ?? raw).trim().toLowerCase();
}

/** Resolve and validate RESEND_FROM. Throws EmailConfigError if unusable. */
type EnvLike = Record<string, string | undefined>;

export function resolveResendFrom(
  env: EnvLike = process.env,
): { from: string; address: string; mode: EmailDeliveryMode } {
  const raw = env.RESEND_FROM;
  if (raw == null) {
    throw new EmailConfigError(
      'RESEND_FROM nije postavljen. Postavi sandbox (onboarding@resend.dev) ili verificirani From.',
    );
  }
  const trimmed = String(raw).trim();
  if (!trimmed) {
    throw new EmailConfigError(
      'RESEND_FROM je prazan. Postavi sandbox (onboarding@resend.dev) ili verificirani From.',
    );
  }

  const address = extractEmailAddress(trimmed);
  if (!address || !address.includes('@')) {
    throw new EmailConfigError('RESEND_FROM nema valjanu e-mail adresu.');
  }

  if (address === RESEND_SANDBOX_FROM) {
    return { from: trimmed, address, mode: 'sandbox' };
  }

  return { from: trimmed, address, mode: 'production' };
}

export function isResendSandboxMode(env: EnvLike = process.env): boolean {
  try {
    return resolveResendFrom(env).mode === 'sandbox';
  } catch {
    return false;
  }
}

/**
 * Map intended recipient → actual Resend `to`.
 * Sandbox only: force SANDBOX_TO. Production: intended unchanged.
 */
export function envelopeRecipient(
  intended: string,
  env: EnvLike = process.env,
): string {
  const { mode } = resolveResendFrom(env);
  if (mode === 'sandbox') return RESEND_SANDBOX_TO;
  return intended.trim();
}

export function resolveOwnerInbox(env: EnvLike = process.env): string {
  const fromEnv = env.OWNER_EMAIL?.trim();
  if (fromEnv) return fromEnv;
  // Default production inbox (booking.config may also export OWNER_EMAIL).
  return 'info@ginko-sobe.com';
}
