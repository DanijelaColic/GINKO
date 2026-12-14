/**
 * Isolates refund UI from the edit-booking <form>.
 * Buttons must be type="button"; Enter in amount must not submit a parent form.
 */

export const PAYMENT_ACTION_BUTTON_TYPE = 'button' as const;

export type RefundUiPhase = 'idle' | 'processing' | 'success' | 'failed' | 'uncertain';

export function isRefundActionBlocked(
  refunding: boolean,
  inFlightOperationId: string | null,
): boolean {
  return refunding || Boolean(inFlightOperationId);
}

/** Block Enter from submitting a surrounding edit form. */
export function preventRefundAmountFormSubmit(e: {
  key: string;
  preventDefault: () => void;
  stopPropagation?: () => void;
}): void {
  if (e.key !== 'Enter') return;
  e.preventDefault();
  e.stopPropagation?.();
}

/** Refund confirm / open / cancel clicks must never bubble as form submit. */
export function stopPaymentActionEvent(e: {
  preventDefault: () => void;
  stopPropagation: () => void;
}): void {
  e.preventDefault();
  e.stopPropagation();
}

export function formatRefundOutcomeMessage(input: {
  ok: boolean;
  code?: string;
  error?: string;
  note?: string;
  amountCents?: number;
  providerRefundId?: string;
}): { phase: Exclude<RefundUiPhase, 'idle' | 'processing'>; message: string } {
  if (input.ok) {
    const amtStr =
      input.amountCents != null
        ? ` (${(input.amountCents / 100).toFixed(2)} EUR)`
        : '';
    return {
      phase: 'success',
      message: `Povrat uspješan${amtStr}${
        input.providerRefundId ? ` · ID: ${input.providerRefundId}` : ''
      }`,
    };
  }

  if (
    input.code === 'uncertain_outcome' ||
    input.code === 'local_persist_failed' ||
    input.code === 'parallel_in_flight' ||
    input.code === 'already_claimed'
  ) {
    return {
      phase: 'uncertain',
      message:
        input.error ??
        input.note ??
        'Ishod povrata je nejasan ili je već u tijeku. Ne ponavljajte klik — provjerite Saferpay Backoffice / reconcile.',
    };
  }

  return {
    phase: 'failed',
    message: input.error ?? input.note ?? 'Greška pri povratu',
  };
}
