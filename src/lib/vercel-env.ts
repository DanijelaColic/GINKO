import { NextResponse } from 'next/server';

export type VercelEnvSource = Record<string, string | undefined>;

/**
 * Vercel Preview dijeli produkcijski Supabase i MyRent.
 * Samo ovo okruženje smije odbiti upise; production, development i lokalni
 * next dev (varijabla nije postavljena) prolaze.
 */
export function isVercelPreviewEnv(
  env: VercelEnvSource = process.env,
): boolean {
  return (env.VERCEL_ENV ?? '').trim().toLowerCase() === 'preview';
}

/** Stabilan 403 prije Supabase upisa i prije poziva Saferpaya ili MyRenta. */
export function previewWriteBlockedResponse(): NextResponse {
  return NextResponse.json({ error: 'previewWritesDisabled' }, { status: 403 });
}
