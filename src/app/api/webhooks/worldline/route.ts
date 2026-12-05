// Legacy Worldline Direct webhook — replaced by Saferpay.
// Keep endpoint so old portal configs get a clear response instead of 404.

import { NextResponse } from 'next/server';
import {
  isVercelPreviewEnv,
  previewWriteBlockedResponse,
} from '@/lib/vercel-env';

export async function GET() {
  if (isVercelPreviewEnv()) return previewWriteBlockedResponse();
  return NextResponse.json(
    {
      error: 'Worldline Direct webhook je zamijenjen Saferpayom',
      use: '/api/webhooks/saferpay',
    },
    { status: 410 },
  );
}

export async function POST() {
  if (isVercelPreviewEnv()) return previewWriteBlockedResponse();
  return NextResponse.json(
    {
      error: 'Worldline Direct webhook je zamijenjen Saferpayom',
      use: '/api/webhooks/saferpay',
    },
    { status: 410 },
  );
}
