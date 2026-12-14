'use client';

// Payment status panel — must stay OUTSIDE the edit-booking <form>.

import { useState, useEffect, useCallback } from 'react';
import { Loader2, Copy, ExternalLink, RefreshCw, CheckCircle, XCircle, Clock, RotateCcw } from 'lucide-react';
import clsx from 'clsx';
import { centsToEur } from '@/modules/payments/payment.types';
import type { PaymentIntentStatus } from '@/modules/payments/payment.types';
import type { BookingAdminFinancialSummary } from '@/modules/payments/payment.admin-financial';
import {
  PAYMENT_ACTION_BUTTON_TYPE,
  formatRefundOutcomeMessage,
  isRefundActionBlocked,
  preventRefundAmountFormSubmit,
  stopPaymentActionEvent,
} from './booking-payment-panel.guards';

type PaymentRecord = {
  id: string;
  provider_payment_id: string;
  amount: number;
  currency: string;
  status: PaymentIntentStatus;
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
};

// ── Status helpers ────────────────────────────────────────────────

const STATUS_LABELS: Record<string, string> = {
  requires_payment_method: 'Čeka uplatu',
  requires_confirmation:   'Potvrda na čekanju',
  requires_action:         'Akcija potrebna',
  processing:              'Obrađuje se',
  requires_capture:        'Capture potreban',
  cancelled:               'Otkazano',
  succeeded:               'Plaćeno',
};

const STATUS_COLORS: Record<string, string> = {
  requires_payment_method: 'text-amber-700 bg-amber-50 border-amber-200',
  requires_confirmation:   'text-amber-700 bg-amber-50 border-amber-200',
  requires_action:         'text-amber-700 bg-amber-50 border-amber-200',
  processing:              'text-blue-700  bg-blue-50  border-blue-200',
  requires_capture:        'text-blue-700  bg-blue-50  border-blue-200',
  cancelled:               'text-gray-600  bg-gray-50  border-gray-200',
  succeeded:               'text-green-700 bg-green-50 border-green-200',
};

function StatusIcon({ status }: { status: string }) {
  if (status === 'succeeded') return <CheckCircle size={13} className="shrink-0" />;
  if (status === 'cancelled') return <XCircle size={13} className="shrink-0" />;
  return <Clock size={13} className="shrink-0" />;
}

// ── Main panel ────────────────────────────────────────────────────

type Props = {
  bookingId: string;
  /** Deposit amount in EUR (from booking.deposit) */
  depositEur: number;
  /** Ugovorena ukupna cijena (bookings.total_price) */
  totalPriceEur?: number;
  /** Omogući refund UI i za cancelled booking s raspoloživim iznosom */
  bookingStatus?: string;
};

export default function BookingPaymentPanel({
  bookingId,
  depositEur,
  totalPriceEur,
  bookingStatus,
}: Props) {
  const [record, setRecord] = useState<PaymentRecord | null>(null);
  const [financial, setFinancial] = useState<BookingAdminFinancialSummary | null>(
    null,
  );
  const [loading, setLoading] = useState(true);
  const [generatingLink, setGeneratingLink] = useState(false);
  const [generatedUrl, setGeneratedUrl] = useState<string | null>(null);
  const [copyFeedback, setCopyFeedback] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Refund state (refunding + inFlightOperationId štite od dvostrukog klika)
  const [showRefund, setShowRefund] = useState(false);
  const [refundAmount, setRefundAmount] = useState('');
  const [refunding, setRefunding] = useState(false);
  const [refundResult, setRefundResult] = useState<string | null>(null);
  const [refundWarning, setRefundWarning] = useState<string | null>(null);
  const [inFlightOperationId, setInFlightOperationId] = useState<string | null>(null);

  const refundBlocked = isRefundActionBlocked(refunding, inFlightOperationId);

  const fetchPayment = useCallback(async () => {
    setLoading(true);
    setError(null);
    const [payRes, finRes] = await Promise.all([
      fetch(`/api/admin/payments?bookingId=${bookingId}`),
      fetch(`/api/admin/bookings/${bookingId}/financial-summary`),
    ]);
    if (payRes.ok) {
      const list = (await payRes.json()) as PaymentRecord[];
      setRecord(list[0] ?? null); // latest
    }
    if (finRes.ok) {
      const data = (await finRes.json()) as {
        summary?: BookingAdminFinancialSummary;
      };
      setFinancial(data.summary ?? null);
    } else {
      setFinancial(null);
    }
    setLoading(false);
  }, [bookingId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    fetchPayment();
  }, [fetchPayment]);

  const handleGenerateLink = async (
    e?: React.MouseEvent<HTMLButtonElement>,
  ) => {
    if (e) stopPaymentActionEvent(e);
    setGeneratingLink(true);
    setError(null);
    const res = await fetch('/api/admin/payments/link', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ bookingId }),
    });
    const data = await res.json() as { url?: string; error?: string };
    if (res.ok && data.url) {
      setGeneratedUrl(data.url);
      await fetchPayment(); // refresh status
    } else {
      setError(data.error ?? 'Greška pri kreiranju linka');
    }
    setGeneratingLink(false);
  };

  const copyUrl = (url: string) => {
    navigator.clipboard.writeText(url).catch(() => {});
    setCopyFeedback(true);
    setTimeout(() => setCopyFeedback(false), 2000);
  };

  const handleRefund = async (e?: React.MouseEvent<HTMLButtonElement>) => {
    if (e) stopPaymentActionEvent(e);
    if (!record || refundBlocked) return;
    setRefunding(true);
    setRefundResult(null);
    setRefundWarning(null);
    setError(null);

    // Trajni operation id za ovaj klik — server claima prije Saferpay HTTP-a.
    const operationId =
      typeof crypto !== 'undefined' && 'randomUUID' in crypto
        ? crypto.randomUUID()
        : `refund_${Date.now()}_${Math.random().toString(16).slice(2)}`;
    setInFlightOperationId(operationId);

    const amtCents = refundAmount ? Math.round(parseFloat(refundAmount) * 100) : undefined;
    try {
      // Isključivo refund API — nikad PATCH /api/admin/bookings/:id
      const res = await fetch('/api/admin/payments/refund', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          paymentIntentId: record.id,
          amountCents: amtCents,
          reason: 'requested_by_customer',
          operationId,
        }),
      });
      const data = await res.json() as {
        ok?: boolean;
        note?: string;
        providerRefundId?: string;
        amountCents?: number;
        error?: string;
        code?: string;
        operationId?: string;
        retryAllowed?: boolean;
      };
      const outcome = formatRefundOutcomeMessage({
        ok: Boolean(res.ok && data.ok),
        code: data.code,
        error: data.error,
        note: data.note,
        amountCents: data.amountCents,
        providerRefundId: data.providerRefundId,
      });

      if (outcome.phase === 'success') {
        setRefundResult(outcome.message);
        setRefundAmount('');
        setShowRefund(false);
        setInFlightOperationId(null);
        await fetchPayment();
      } else if (outcome.phase === 'uncertain') {
        // Ne brišemo inFlightOperationId — blokira ponovljeni klik / auto-retry.
        setRefundWarning(outcome.message);
        setShowRefund(false);
      } else {
        setError(outcome.message);
        setInFlightOperationId(null);
      }
    } catch {
      setRefundWarning(
        'Mrežna greška tijekom povrata. Ishod je neizvjestan — ne ponavljajte klik dok ne provjerite Saferpay Backoffice.',
      );
      setShowRefund(false);
    }
    setRefunding(false);
  };

  const activeUrl = generatedUrl;

  return (
    <div className="border-t border-gray-100 pt-4 mt-1">
      <div className="flex items-center justify-between mb-3">
        <h3 className="text-xs font-semibold text-gray-400 uppercase tracking-wide">
          Saferpay plaćanje
        </h3>
        <button
          type={PAYMENT_ACTION_BUTTON_TYPE}
          onClick={(e) => {
            stopPaymentActionEvent(e);
            void fetchPayment();
          }}
          disabled={loading}
          className="p-1 text-gray-400 hover:text-gray-600 rounded transition-colors"
          title="Osvježi"
        >
          <RefreshCw size={12} className={clsx(loading && 'animate-spin')} />
        </button>
      </div>

      {loading ? (
        <div className="flex items-center gap-2 text-xs text-gray-400 py-2">
          <Loader2 size={12} className="animate-spin" /> Učitavanje...
        </div>
      ) : record ? (
        <div className="space-y-2.5 text-sm">
          {/* Status badge */}
          <div className="flex items-center gap-2">
            <span
              className={clsx(
                'inline-flex items-center gap-1 text-xs font-medium border rounded-full px-2.5 py-0.5',
                STATUS_COLORS[record.status] ?? 'text-gray-600 bg-gray-50 border-gray-200',
              )}
            >
              <StatusIcon status={record.status} />
              {STATUS_LABELS[record.status] ?? record.status}
            </span>
          </div>

          {/* Amounts — Ginko evidentirano vs kartični settlement */}
          <div className="grid grid-cols-2 gap-2 text-xs text-gray-600">
            <div>
              <span className="text-gray-400">Evidentirana cijena u Ginku</span>
              <div className="font-semibold text-gray-800 mt-0.5">
                {(financial?.totalPriceEur ?? totalPriceEur ?? '—')}
                {(financial?.totalPriceEur != null || totalPriceEur != null) ? ' €' : ''}
              </div>
            </div>
            <div>
              <span className="text-gray-400">Ugovoreni depozit</span>
              <div className="font-semibold text-gray-800 mt-0.5">
                {financial?.depositEur ?? depositEur} €
              </div>
            </div>
            <div>
              <span className="text-gray-400">Kartično uplaćeno</span>
              <div className="font-semibold text-gray-800 mt-0.5">
                {financial?.cardSettlementKnown
                  ? `${centsToEur(financial.cardCapturedCents).toFixed(2)} €`
                  : 'Nepoznato'}
              </div>
            </div>
            <div>
              <span className="text-gray-400">Kartično vraćeno</span>
              <div className="font-semibold text-gray-800 mt-0.5">
                {financial?.cardSettlementKnown
                  ? `${centsToEur(financial.cardRefundedCents).toFixed(2)} €`
                  : 'Nepoznato'}
              </div>
            </div>
            <div>
              <span className="text-gray-400">Neto kartično</span>
              <div className="font-semibold text-gray-800 mt-0.5">
                {financial?.cardSettlementKnown
                  ? `${centsToEur(financial.cardNetCents).toFixed(2)} €`
                  : 'Nepoznato'}
              </div>
            </div>
            <div>
              <span className="text-gray-400">Preostalo / preplata (info)</span>
              <div className="font-semibold text-gray-800 mt-0.5">
                {financial?.remainingToPayCents != null
                  ? financial.remainingToPayCents > 0
                    ? `${centsToEur(financial.remainingToPayCents).toFixed(2)} € (info)`
                    : financial.overpaymentCents && financial.overpaymentCents > 0
                      ? `Preplata ${centsToEur(financial.overpaymentCents).toFixed(2)} € (info)`
                      : '0,00 € (info)'
                  : 'Nepoznato'}
              </div>
            </div>
            <div className="col-span-2">
              <span className="text-gray-400">Raspoloživo za kartični povrat</span>
              <div className="font-semibold text-gray-800 mt-0.5">
                {financial?.cardSettlementKnown
                  ? `${centsToEur(financial.refundAvailableCents).toFixed(2)} €`
                  : 'Nepoznato'}
                <span className="font-normal text-gray-400">
                  {' '}
                  (uključuje pending/uncertain rezervacije)
                </span>
              </div>
            </div>
            <div className="col-span-2">
              <span className="text-gray-400">Intent iznos (referenca)</span>
              <div className="font-semibold text-gray-800 mt-0.5">
                {centsToEur(record.amount).toFixed(2)} {record.currency.toUpperCase()}
              </div>
            </div>
          </div>
          {financial?.ginkoPriceSyncNote && (
            <p className="text-[11px] text-gray-400 leading-snug">
              {financial.ginkoPriceSyncNote}
            </p>
          )}
          {financial?.balanceInformationalNote && (
            <p className="text-[11px] text-gray-400 leading-snug">
              {financial.balanceInformationalNote}
            </p>
          )}
          {financial?.untrackedPaymentsNote && (
            <p className="text-[11px] text-gray-400 leading-snug">
              {financial.untrackedPaymentsNote}
            </p>
          )}
          {financial?.priceMismatchWarning && (
            <p className="text-[11px] text-amber-700/90 leading-snug">
              {financial.priceMismatchWarning}
            </p>
          )}
          {bookingStatus === 'cancelled' && (
            <p className="text-[11px] text-amber-700 leading-snug">
              Rezervacija je otkazana — kartični povrat i dalje moguć ako postoji
              raspoloživi iznos. Promjena cijene ne pokreće automatski naplatu/povrat.
            </p>
          )}

          {/* Saferpay ID */}
          <div className="text-xs">
            <span className="text-gray-400">Saferpay ID</span>
            <div className="font-mono text-gray-700 mt-0.5 truncate text-xs">
              {record.provider_payment_id}
            </div>
          </div>

          {/* Created */}
          <div className="text-xs text-gray-400">
            Kreirano: {new Date(record.created_at).toLocaleString('hr-HR')}
          </div>
        </div>
      ) : (
        <p className="text-xs text-gray-400 py-1">Nema aktivnog plaćanja za ovu rezervaciju.</p>
      )}

      {error && (
        <p className="text-xs text-red-600 bg-red-50 border border-red-100 rounded-lg px-3 py-2 mt-2">
          ✗ Povrat neuspješan: {error}
        </p>
      )}

      {/* Actions */}
      <div className="flex flex-wrap gap-2 mt-3">
        <button
          type={PAYMENT_ACTION_BUTTON_TYPE}
          onClick={handleGenerateLink}
          disabled={generatingLink}
          className="flex items-center gap-1.5 text-xs border border-gray-200 text-gray-700 px-3 py-1.5 rounded-full hover:border-primary hover:text-primary transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {generatingLink
            ? <Loader2 size={11} className="animate-spin" />
            : <RefreshCw size={11} />}
          {record ? 'Rekreiraj link' : 'Generiraj link'}
        </button>

        {activeUrl && (
          <>
            <button
              type={PAYMENT_ACTION_BUTTON_TYPE}
              onClick={(e) => {
                stopPaymentActionEvent(e);
                copyUrl(activeUrl);
              }}
              className="flex items-center gap-1.5 text-xs border border-gray-200 text-gray-700 px-3 py-1.5 rounded-full hover:border-primary hover:text-primary transition-colors"
            >
              <Copy size={11} />
              {copyFeedback ? 'Kopirano!' : 'Kopiraj link'}
            </button>
            <a
              href={activeUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-1.5 text-xs border border-gray-200 text-gray-700 px-3 py-1.5 rounded-full hover:border-primary hover:text-primary transition-colors"
            >
              <ExternalLink size={11} /> Otvori
            </a>
          </>
        )}

        {/* Refund — succeeded intent; cancelled booking OK ako ima raspoloživo */}
        {record?.status === 'succeeded' &&
          (financial == null || financial.refundAvailableCents > 0) && (
          <button
            type={PAYMENT_ACTION_BUTTON_TYPE}
            onClick={(e) => {
              stopPaymentActionEvent(e);
              if (refundBlocked) return;
              setShowRefund((v) => !v);
              setError(null);
            }}
            disabled={refundBlocked}
            className="flex items-center gap-1.5 text-xs border border-red-200 text-red-600 px-3 py-1.5 rounded-full hover:bg-red-50 transition-colors disabled:opacity-50"
          >
            <RotateCcw size={11} />
            Povrat
          </button>
        )}
      </div>

      {/* Refund success note */}
      {refundResult && (
        <p className="text-xs text-green-700 bg-green-50 border border-green-200 rounded-lg px-3 py-2 mt-2">
          ✓ {refundResult}
        </p>
      )}

      {/* Uncertain / parallel — bez retry CTA */}
      {refundWarning && (
        <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 mt-2">
          ⚠ Neizvjestan ishod: {refundWarning}
          {inFlightOperationId ? ` · op: ${inFlightOperationId.slice(0, 8)}…` : ''}
        </p>
      )}

      {/* Inline refund controls — NOT a nested <form> */}
      {showRefund && record?.status === 'succeeded' && (
        <div className="mt-3 p-3 bg-red-50 border border-red-100 rounded-xl space-y-2">
          <p className="text-xs font-semibold text-red-700">Povrat plaćanja</p>
          <div className="flex items-center gap-2">
            <input
              type="number"
              min="0.01"
              step="0.01"
              max={(
                (financial?.refundAvailableCents ?? record.amount) / 100
              ).toFixed(2)}
              value={refundAmount}
              onChange={(e) => setRefundAmount(e.target.value)}
              onKeyDown={preventRefundAmountFormSubmit}
              placeholder={`Max ${((financial?.refundAvailableCents ?? record.amount) / 100).toFixed(2)} € (prazno = puni raspoloživi)`}
              className="flex-1 border border-red-200 rounded-lg px-2.5 py-1.5 text-xs focus:outline-none focus:border-red-400 bg-white"
              disabled={refundBlocked}
            />
            <button
              type={PAYMENT_ACTION_BUTTON_TYPE}
              onClick={handleRefund}
              disabled={refundBlocked}
              className="flex items-center gap-1 text-xs bg-red-600 text-white px-3 py-1.5 rounded-full hover:opacity-90 transition-opacity disabled:opacity-50"
            >
              {refunding ? <Loader2 size={10} className="animate-spin" /> : <RotateCcw size={10} />}
              Potvrdi
            </button>
            <button
              type={PAYMENT_ACTION_BUTTON_TYPE}
              onClick={(e) => {
                stopPaymentActionEvent(e);
                if (refunding) return;
                setShowRefund(false);
                setRefundAmount('');
              }}
              disabled={refunding}
              className="text-xs text-gray-400 hover:text-gray-700 px-2 disabled:opacity-50"
            >
              Odustani
            </button>
          </div>
          <p className="text-xs text-red-500">
            Ova akcija je ireverzibilna. Prazno polje = puni raspoloživi povrat
            (umanjen za pending/uncertain). Pri nejasnom ishodu ne ponavljajte klik.
            Povrat ne mijenja ugovorenu cijenu, depozit, datume ni status rezervacije.
          </p>
        </div>
      )}
    </div>
  );
}
