// POST /api/admin/payments/refund
import { NextRequest, NextResponse } from 'next/server';
import { isAdminAuthenticatedFromRequest } from '@/lib/admin-auth';
import { issueRefund } from '@/modules/payments/payment.service';
import { SaferpayRefundClaimError } from '@/modules/payments/saferpay-refund-claim.types';
import {
  isVercelPreviewEnv,
  previewWriteBlockedResponse,
} from '@/lib/vercel-env';

export async function POST(request: NextRequest) {
  // Preview ne smije poslati Refund prema Saferpayu.
  if (isVercelPreviewEnv()) return previewWriteBlockedResponse();

  if (!(await isAdminAuthenticatedFromRequest(request))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { paymentIntentId, amountCents, operationId } = (await request.json()) as {
    paymentIntentId?: string;
    amountCents?: number;
    reason?: string;
    operationId?: string;
  };

  if (!paymentIntentId) {
    return NextResponse.json({ error: 'Nedostaje paymentIntentId' }, { status: 400 });
  }
  if (amountCents !== undefined && (typeof amountCents !== 'number' || amountCents <= 0)) {
    return NextResponse.json({ error: 'amountCents mora biti pozitivan broj' }, { status: 400 });
  }

  try {
    const result = await issueRefund({
      paymentIntentDbId: paymentIntentId,
      amountCents,
      operationId,
    });

    if (result.alreadyRefunded) {
      return NextResponse.json({
        ok: false,
        code: 'already_fully_refunded',
        note: 'Već je u potpunosti vraćen',
        operationId: result.operationId,
        retryAllowed: false,
      });
    }

    return NextResponse.json({
      ok: true,
      providerRefundId: result.providerRefundId,
      amountCents: result.amountCents,
      currency: result.currency,
      operationId: result.operationId,
      status: result.status ?? 'succeeded',
      retryAllowed: false,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error('[admin/payments/refund]', message);

    if (err instanceof SaferpayRefundClaimError) {
      const status =
        err.code === 'parallel_in_flight' || err.code === 'already_claimed'
          ? 409
          : err.code === 'uncertain_outcome' || err.code === 'local_persist_failed'
            ? 409
            : 422;
      return NextResponse.json(
        {
          ok: false,
          error: message,
          code: err.code,
          operationId: err.operationId,
          availableCents: err.availableCents,
          // Timeout / uncertain / parallel — admin ne smije ponoviti isti klik kao retry.
          retryAllowed: false,
        },
        { status },
      );
    }

    if (
      message.includes('SAFERPAY_') ||
      message.includes('Saferpay') ||
      message.includes('Nedostaju Saferpay')
    ) {
      return NextResponse.json({ error: 'Saferpay nije konfiguriran' }, { status: 503 });
    }
    return NextResponse.json({ error: message, retryAllowed: false }, { status: 422 });
  }
}
