import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BookingForMyRentSync } from './myrent.booking-payload';
import * as paymentSyncConfig from './myrent.payment-sync-config';
import { MYRENT_TEST_PAYMENT_SYNC_CONFIRM_TOKEN } from './myrent.payment-sync-config';
import {
  ensureMyRentDepositRefundSync,
  isMyRentPaymentRefundSyncBlocked,
} from './myrent.payment-refund-sync';
import {
  buildMyRentPaymentAddRequestBody,
  normalizeMyRentPaymentAmount,
  normalizeMyRentPaymentAmountFromCents,
  parseMyRentPaymentAddResponse,
} from './myrent.payment-transport';
import * as paymentTransport from './myrent.payment-transport';
import {
  createMemoryMyRentPaymentSyncStore,
  setMyRentPaymentSyncStoreForTests,
} from './myrent.payment-sync-store';
import {
  ensureMyRentDepositPaymentSync,
  isMyRentPaymentSyncBlocked,
} from './myrent.payment-sync';
import {
  MYRENT_PAYMENT_AMOUNT_INVALID,
  MYRENT_PAYMENT_AMOUNT_TOO_MANY_DECIMALS,
} from './myrent.payment-sync.types';
import * as rentDepositRead from './myrent.rent-deposit-read';
import * as syncStoreMod from './myrent.sync-store';
import * as paymentRepository from '@/modules/payments/payment.repository';

function mockCapturedMatchingDeposit(depositEur: number) {
  const cents = Math.round(Number(depositEur) * 100);
  vi.spyOn(paymentRepository, 'getBookingCaptureSettlement').mockResolvedValue({
    captured: true,
    capturedCents: cents,
    refundedCents: 0,
    netCents: cents,
  });
}

function sampleBooking(
  overrides: Partial<BookingForMyRentSync> = {},
): BookingForMyRentSync {
  return {
    id: 'c9699632-a6b0-4d86-b861-671c64a88f79',
    room_slug: 'ginko-1',
    check_in: '2027-01-13',
    check_out: '2027-01-14',
    guest_name: 'Test Guest',
    guest_email: 'test@example.com',
    guest_phone: null,
    adults: 2,
    children: 0,
    total_price: 60,
    deposit: 30,
    deposit_paid: true,
    include_wellness: false,
    notes: null,
    status: 'confirmed',
    ...overrides,
  };
}

describe('normalizeMyRentPaymentAmount / buildMyRentPaymentAddRequestBody', () => {
  it('mapira cijeli euro depozit 30 bez Math.round', () => {
    const body = buildMyRentPaymentAddRequestBody({
      myrentRentId: '2521022',
      depositAmount: 30,
      paymentMethodId: 122675,
    });
    expect(body).toEqual({
      rent_id: 2521022,
      price: 30,
      payment_method_id: 122675,
      currency_id: 2,
      exchange: 1,
      direction: 1,
      paid: 'Y',
      price_with_tax: 'Y',
    });
  });

  it('refund direction=-1, pozitivan price', () => {
    const body = buildMyRentPaymentAddRequestBody({
      myrentRentId: '2521022',
      depositAmount: 21,
      paymentMethodId: 122675,
      direction: -1,
    });
    expect(body.direction).toBe(-1);
    expect(body.price).toBe(21);
  });

  it('legacy direction=0 i dalje gradi body (samo ledger kompatibilnost)', () => {
    const body = buildMyRentPaymentAddRequestBody({
      myrentRentId: '2521022',
      depositAmount: 21,
      paymentMethodId: 122675,
      direction: 0,
    });
    expect(body.direction).toBe(0);
  });

  it('prihvaća decimalne iznose (21.50, 12.35, 0.01) kao JSON number', () => {
    expect(normalizeMyRentPaymentAmount(21.5)).toEqual({
      ok: true,
      amount: 21.5,
      amountCents: 2150,
    });
    expect(normalizeMyRentPaymentAmount(12.35)).toEqual({
      ok: true,
      amount: 12.35,
      amountCents: 1235,
    });
    expect(normalizeMyRentPaymentAmount(0.01)).toEqual({
      ok: true,
      amount: 0.01,
      amountCents: 1,
    });
    expect(
      buildMyRentPaymentAddRequestBody({
        myrentRentId: '2521022',
        depositAmount: 21.5,
        paymentMethodId: 122675,
        direction: -1,
      }).price,
    ).toBe(21.5);
  });

  it('cents putanja i floating-point šum oko 2 decimale', () => {
    expect(normalizeMyRentPaymentAmountFromCents(2135)).toEqual({
      ok: true,
      amount: 21.35,
      amountCents: 2135,
    });
    // Tipičan binary float oko 12.35
    expect(normalizeMyRentPaymentAmount(12.35)).toMatchObject({
      ok: true,
      amount: 12.35,
    });
    expect(normalizeMyRentPaymentAmount(21.5 + Number.EPSILON)).toMatchObject({
      ok: true,
      amount: 21.5,
    });
  });

  it('odbija nevaljane iznose bez tihog zaokruživanja', () => {
    expect(normalizeMyRentPaymentAmount(0)).toEqual({
      ok: false,
      error: MYRENT_PAYMENT_AMOUNT_INVALID,
    });
    expect(normalizeMyRentPaymentAmount(-1)).toEqual({
      ok: false,
      error: MYRENT_PAYMENT_AMOUNT_INVALID,
    });
    expect(normalizeMyRentPaymentAmount(Number.NaN)).toEqual({
      ok: false,
      error: MYRENT_PAYMENT_AMOUNT_INVALID,
    });
    expect(normalizeMyRentPaymentAmount(21.501)).toEqual({
      ok: false,
      error: MYRENT_PAYMENT_AMOUNT_TOO_MANY_DECIMALS,
    });
    expect(() =>
      buildMyRentPaymentAddRequestBody({
        myrentRentId: '2521022',
        depositAmount: 21.501,
        paymentMethodId: 122675,
      }),
    ).toThrow(MYRENT_PAYMENT_AMOUNT_TOO_MANY_DECIMALS);
  });
});

describe('parseMyRentPaymentAddResponse', () => {
  it('prihvaća string ok', () => {
    expect(parseMyRentPaymentAddResponse('ok').ok).toBe(true);
  });
  it('prazan objekt je nejasan', () => {
    expect(parseMyRentPaymentAddResponse({}).unambiguous).toBe(false);
  });
});

describe('ensureMyRentDepositPaymentSync', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let transportSpy: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let evidenceSpy: any;
  let store: ReturnType<typeof createMemoryMyRentPaymentSyncStore>;

  beforeEach(() => {
    store = createMemoryMyRentPaymentSyncStore();
    setMyRentPaymentSyncStoreForTests(store);
    vi.restoreAllMocks();
    transportSpy = vi.spyOn(paymentTransport, 'transportMyRentPaymentAdd');
    evidenceSpy = vi.spyOn(rentDepositRead, 'fetchMyRentRentPaymentEvidence');
    mockCapturedMatchingDeposit(30);
    delete process.env.MYRENT_PAYMENT_SYNC_ENABLED;
    delete process.env.MYRENT_PAYMENT_REFUND_SYNC_ENABLED;
    delete process.env.MYRENT_PAYMENT_METHOD_SAFERPAY_ID;
    delete process.env.MYRENT_PAYMENT_SYNC_ON_SAFERPAY_TEST;
    delete process.env.MYRENT_TEST_PAYMENT_SYNC_CONFIRM;
    delete process.env.MYRENT_PRODUCTION_PAYMENT_SYNC_CONFIRM;
    delete process.env.VERCEL_ENV;
    evidenceSpy.mockResolvedValue({
      hasPaymentList: false,
      inAdvancePaid: 'N',
      paid: 'N',
      priceInAdvance: 30,
      priceSum: 60,
      priceLeftToPay: 60,
      hasConfirmedRecordedPayment: false,
    });
  });

  afterEach(() => {
    setMyRentPaymentSyncStoreForTests(null);
  });

  it('default: skipped_disabled bez HTTP', async () => {
    process.env.MYRENT_PAYMENT_METHOD_SAFERPAY_ID = '122675';
    const result = await ensureMyRentDepositPaymentSync({
      booking: sampleBooking(),
      myrentRentId: '2521022',
    });
    expect(result?.record.status).toBe('skipped_disabled');
    expect(transportSpy).not.toHaveBeenCalled();
  });

  it('in_advance_paid=Y bez payment liste NE skipa payment_add', async () => {
    process.env.MYRENT_PAYMENT_SYNC_ENABLED = 'true';
    process.env.MYRENT_PAYMENT_METHOD_SAFERPAY_ID = '122675';
    vi.spyOn(
      paymentSyncConfig,
      'isMyRentPaymentSyncLiveAllowedForBooking',
    ).mockReturnValue(true);
    evidenceSpy.mockResolvedValue({
      hasPaymentList: false,
      inAdvancePaid: 'Y',
      paid: 'N',
      priceInAdvance: 30,
      priceSum: 60,
      priceLeftToPay: 60,
      hasConfirmedRecordedPayment: false,
    });
    transportSpy.mockResolvedValue({
      ok: true,
      mode: 'live',
      error: null,
      confirmedLiveSync: true,
      uncertain: false,
    });

    const result = await ensureMyRentDepositPaymentSync({
      booking: sampleBooking(),
      myrentRentId: '2521022',
      myrentRentGuid: 'guid-1',
    });
    expect(result?.record.status).toBe('live_ok');
    expect(transportSpy).toHaveBeenCalledTimes(1);
  });

  it('unknown evidence ne tretira kao dokaz da uplata ne postoji — i dalje POST', async () => {
    process.env.MYRENT_PAYMENT_SYNC_ENABLED = 'true';
    process.env.MYRENT_PAYMENT_METHOD_SAFERPAY_ID = '122675';
    vi.spyOn(
      paymentSyncConfig,
      'isMyRentPaymentSyncLiveAllowedForBooking',
    ).mockReturnValue(true);
    evidenceSpy.mockResolvedValue(null);
    transportSpy.mockResolvedValue({
      ok: true,
      mode: 'live',
      error: null,
      confirmedLiveSync: true,
      uncertain: false,
    });
    const result = await ensureMyRentDepositPaymentSync({
      booking: sampleBooking(),
      myrentRentId: '2521022',
    });
    expect(result?.record.status).toBe('live_ok');
    expect(transportSpy).toHaveBeenCalledTimes(1);
  });

  it('uncertain nakon nejasnog odgovora — bez drugog pokušaja', async () => {
    process.env.MYRENT_PAYMENT_SYNC_ENABLED = 'true';
    process.env.MYRENT_PAYMENT_METHOD_SAFERPAY_ID = '122675';
    vi.spyOn(
      paymentSyncConfig,
      'isMyRentPaymentSyncLiveAllowedForBooking',
    ).mockReturnValue(true);

    transportSpy.mockResolvedValueOnce({
      ok: false,
      mode: 'live',
      error: 'nejasan',
      confirmedLiveSync: false,
      uncertain: true,
    });

    const first = await ensureMyRentDepositPaymentSync({
      booking: sampleBooking(),
      myrentRentId: '2521022',
    });
    expect(first?.record.status).toBe('uncertain');
    expect(transportSpy).toHaveBeenCalledTimes(1);

    const second = await ensureMyRentDepositPaymentSync({
      booking: sampleBooking(),
      myrentRentId: '2521022',
    });
    expect(isMyRentPaymentSyncBlocked({ status: 'uncertain' }).blocked).toBe(
      true,
    );
    expect(second?.record.status).toBe('uncertain');
    expect(transportSpy).toHaveBeenCalledTimes(1);
  });

  it('live_ok na uspjehu; ponovljeni webhook → skipped_duplicate', async () => {
    process.env.MYRENT_PAYMENT_SYNC_ENABLED = 'true';
    process.env.MYRENT_PAYMENT_METHOD_SAFERPAY_ID = '122675';
    vi.spyOn(
      paymentSyncConfig,
      'isMyRentPaymentSyncLiveAllowedForBooking',
    ).mockReturnValue(true);

    transportSpy.mockResolvedValue({
      ok: true,
      mode: 'live',
      error: null,
      confirmedLiveSync: true,
      uncertain: false,
    });

    const first = await ensureMyRentDepositPaymentSync({
      booking: sampleBooking(),
      myrentRentId: '2521022',
    });
    expect(first?.record.status).toBe('live_ok');
    expect(transportSpy).toHaveBeenCalledTimes(1);

    const second = await ensureMyRentDepositPaymentSync({
      booking: sampleBooking(),
      myrentRentId: '2521022',
    });
    expect(second?.record.status).toBe('skipped_duplicate');
    expect(transportSpy).toHaveBeenCalledTimes(1);
  });

  it('paralelni claim: samo jedan POST', async () => {
    process.env.MYRENT_PAYMENT_SYNC_ENABLED = 'true';
    process.env.MYRENT_PAYMENT_METHOD_SAFERPAY_ID = '122675';
    vi.spyOn(
      paymentSyncConfig,
      'isMyRentPaymentSyncLiveAllowedForBooking',
    ).mockReturnValue(true);

    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    transportSpy.mockImplementation(async () => {
      await gate;
      return {
        ok: true,
        mode: 'live' as const,
        error: null,
        confirmedLiveSync: true,
        uncertain: false,
      };
    });

    const p1 = ensureMyRentDepositPaymentSync({
      booking: sampleBooking(),
      myrentRentId: '2521022',
    });
    await vi.waitFor(() => {
      expect(transportSpy).toHaveBeenCalledTimes(1);
    });
    const p2 = ensureMyRentDepositPaymentSync({
      booking: sampleBooking(),
      myrentRentId: '2521022',
    });
    release();
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(transportSpy).toHaveBeenCalledTimes(1);
    expect([r1?.record.status, r2?.record.status]).toEqual(
      expect.arrayContaining(['live_ok', 'uncertain']),
    );
  });

  it('pad transitionDeposit(live_ok) nakon confirmedLiveSync → uncertain, bez drugog POST-a', async () => {
    process.env.MYRENT_PAYMENT_SYNC_ENABLED = 'true';
    process.env.MYRENT_PAYMENT_METHOD_SAFERPAY_ID = '122675';
    vi.spyOn(
      paymentSyncConfig,
      'isMyRentPaymentSyncLiveAllowedForBooking',
    ).mockReturnValue(true);
    transportSpy.mockResolvedValue({
      ok: true,
      mode: 'live',
      error: null,
      confirmedLiveSync: true,
      uncertain: false,
    });

    const realTransition = store.transitionDeposit.bind(store);
    let liveOkAttempts = 0;
    store.transitionDeposit = async (record) => {
      if (record.status === 'live_ok') {
        liveOkAttempts += 1;
        if (liveOkAttempts === 1) {
          throw new Error('simulated save failure');
        }
      }
      return realTransition(record);
    };

    const first = await ensureMyRentDepositPaymentSync({
      booking: sampleBooking(),
      myrentRentId: '2521022',
    });
    expect(first?.record.status).toBe('uncertain');
    expect(first?.adminAlert?.type).toBe('myrent_payment_sync_uncertain');
    expect(transportSpy).toHaveBeenCalledTimes(1);

    const second = await ensureMyRentDepositPaymentSync({
      booking: sampleBooking(),
      myrentRentId: '2521022',
    });
    expect(second?.record.status).toBe('uncertain');
    expect(transportSpy).toHaveBeenCalledTimes(1);
  });

  it('zabranjuje demociju uncertain → pending/failed/skipped_disabled', async () => {
    await store.claimOneShotAttempt({
      bookingId: sampleBooking().id,
      myrentRentId: '2521022',
      paymentMethodId: 122675,
      amount: 30,
    });
    await expect(
      store.transitionDeposit({
        bookingId: sampleBooking().id,
        status: 'pending',
        myrentRentId: '2521022',
        paymentMethodId: 122675,
        amount: 30,
        error: null,
        attemptedAt: new Date().toISOString(),
        attemptCount: 1,
      }),
    ).rejects.toThrow(/illegal_deposit_transition/);
    await expect(
      store.transitionDeposit({
        bookingId: sampleBooking().id,
        status: 'failed',
        myrentRentId: '2521022',
        paymentMethodId: 122675,
        amount: 30,
        error: 'x',
        attemptedAt: new Date().toISOString(),
        attemptCount: 1,
      }),
    ).rejects.toThrow(/illegal_deposit_transition/);
    await expect(
      store.transitionDeposit({
        bookingId: sampleBooking().id,
        status: 'skipped_disabled',
        myrentRentId: '2521022',
        paymentMethodId: 122675,
        amount: 30,
        error: 'x',
        attemptedAt: new Date().toISOString(),
        attemptCount: 1,
      }),
    ).rejects.toThrow(/illegal_deposit_transition/);
  });

  it('ručni reconcile uncertain → skipped_already_paid zahtijeva token + audit; ne otključava POST', async () => {
    await store.claimOneShotAttempt({
      bookingId: sampleBooking().id,
      myrentRentId: '2521022',
      paymentMethodId: 122675,
      amount: 30,
    });
    await expect(
      store.reconcileDepositManual({
        bookingId: sampleBooking().id,
        toStatus: 'skipped_already_paid',
        confirmToken: 'wrong',
        auditNote: 'seen_in_myrent_ui',
      }),
    ).rejects.toThrow('missing_confirm_token');

    const row = await store.reconcileDepositManual({
      bookingId: sampleBooking().id,
      toStatus: 'skipped_already_paid',
      confirmToken: 'I_CONFIRM_MYRENT_PAYMENT_STATE',
      auditNote: 'seen_in_myrent_ui',
      myrentPaymentConfirmed: true,
    });
    expect(row.status).toBe('skipped_already_paid');
    expect(row.myrentPaymentConfirmed).toBe(true);
    expect(row.reconcileAudit).toMatch(/^MANUAL_RECONCILE\|/);

    process.env.MYRENT_PAYMENT_SYNC_ENABLED = 'true';
    process.env.MYRENT_PAYMENT_METHOD_SAFERPAY_ID = '122675';
    vi.spyOn(
      paymentSyncConfig,
      'isMyRentPaymentSyncLiveAllowedForBooking',
    ).mockReturnValue(true);
    transportSpy.mockResolvedValue({
      ok: true,
      mode: 'live',
      error: null,
      confirmedLiveSync: true,
      uncertain: false,
    });
    const again = await ensureMyRentDepositPaymentSync({
      booking: sampleBooking(),
      myrentRentId: '2521022',
    });
    expect(again?.record.status).toBe('skipped_duplicate');
    expect(transportSpy).not.toHaveBeenCalled();
  });

  it('Saferpay TEST blokira bez MYRENT_PAYMENT_SYNC_ON_SAFERPAY_TEST', async () => {
    process.env.MYRENT_PAYMENT_SYNC_ENABLED = 'true';
    process.env.MYRENT_PAYMENT_METHOD_SAFERPAY_ID = '122675';
    process.env.MYRENT_WRITE_ENABLED = 'true';
    process.env.MYRENT_WRITE_MODE = 'live';
    process.env.MYRENT_LIVE_SCOPE = 'test';
    process.env.MYRENT_TEST_LIVE_CONFIRM = 'I_UNDERSTAND_TEST_LIVE_MYRENT_WRITE';
    process.env.MYRENT_LIVE_INSTALL_ID = 'x';
    process.env.MYRENT_EXPECTED_INSTALL_ID = 'x';
    process.env.MYRENT_TEST_LIVE_SITE_HOSTS = 'localhost';
    process.env.NEXT_PUBLIC_SITE_URL = 'http://localhost:3000';
    process.env.SAFERPAY_BASE_URL = 'https://test.saferpay.com/api';

    const result = await ensureMyRentDepositPaymentSync({
      booking: sampleBooking(),
      myrentRentId: '2521022',
    });
    expect(result?.record.status).toBe('skipped_disabled');
    expect(result?.record.error).toBe('saferpay_test_blocked');
    expect(transportSpy).not.toHaveBeenCalled();
  });

  it('HTTP 4xx nakon slanja → uncertain (ishod nije pouzdano "nije knjiženo")', async () => {
    process.env.MYRENT_PAYMENT_SYNC_ENABLED = 'true';
    process.env.MYRENT_PAYMENT_METHOD_SAFERPAY_ID = '122675';
    vi.spyOn(
      paymentSyncConfig,
      'isMyRentPaymentSyncLiveAllowedForBooking',
    ).mockReturnValue(true);
    transportSpy.mockResolvedValueOnce({
      ok: false,
      mode: 'live',
      error: 'HTTP 400',
      confirmedLiveSync: false,
      uncertain: true,
    });
    const result = await ensureMyRentDepositPaymentSync({
      booking: sampleBooking(),
      myrentRentId: '2521022',
    });
    expect(result?.record.status).toBe('uncertain');
    expect(result?.adminAlert).not.toBeNull();
  });

  it('preview env blokira live payment gate', () => {
    process.env.VERCEL_ENV = 'preview';
    process.env.MYRENT_PAYMENT_SYNC_ENABLED = 'true';
    process.env.MYRENT_PAYMENT_METHOD_SAFERPAY_ID = '122675';
    expect(
      paymentSyncConfig.isMyRentPaymentSyncLiveAllowedForBooking(
        sampleBooking().id,
      ),
    ).toBe(false);
    expect(
      paymentSyncConfig.explainMyRentPaymentSyncBlocked(sampleBooking().id),
    ).toBe('preview_blocked');
  });

  it('Saferpay TEST dopušten uz test payment confirm token', async () => {
    process.env.MYRENT_PAYMENT_SYNC_ENABLED = 'true';
    process.env.MYRENT_PAYMENT_METHOD_SAFERPAY_ID = '122675';
    process.env.MYRENT_PAYMENT_SYNC_ON_SAFERPAY_TEST = 'true';
    process.env.MYRENT_TEST_PAYMENT_SYNC_CONFIRM =
      MYRENT_TEST_PAYMENT_SYNC_CONFIRM_TOKEN;
    process.env.SAFERPAY_BASE_URL = 'https://test.saferpay.com/api';
    vi.spyOn(
      paymentSyncConfig,
      'isMyRentPaymentSyncLiveAllowedForBooking',
    ).mockReturnValue(true);

    transportSpy.mockResolvedValue({
      ok: true,
      mode: 'live',
      error: null,
      confirmedLiveSync: true,
      uncertain: false,
    });

    const result = await ensureMyRentDepositPaymentSync({
      booking: sampleBooking(),
      myrentRentId: '2521022',
    });
    expect(result?.record.status).toBe('live_ok');
    expect(transportSpy).toHaveBeenCalledTimes(1);
  });

  it('postojeći rentId (skipped_duplicate rent put) i dalje može payment sync', async () => {
    process.env.MYRENT_PAYMENT_SYNC_ENABLED = 'true';
    process.env.MYRENT_PAYMENT_METHOD_SAFERPAY_ID = '122675';
    mockCapturedMatchingDeposit(21);
    vi.spyOn(
      paymentSyncConfig,
      'isMyRentPaymentSyncLiveAllowedForBooking',
    ).mockReturnValue(true);
    transportSpy.mockResolvedValue({
      ok: true,
      mode: 'live',
      error: null,
      confirmedLiveSync: true,
      uncertain: false,
    });
    // Hook prosljeđuje rentId iz ledger-a; ovdje samo ensure s rentId
    const result = await ensureMyRentDepositPaymentSync({
      booking: sampleBooking({ deposit: 21 }),
      myrentRentId: '2525194',
      myrentRentGuid: 'existing-guid',
    });
    expect(result?.record.status).toBe('live_ok');
    expect(result?.record.myrentRentId).toBe('2525194');
    expect(result?.record.amount).toBe(21);
  });

  it('uključivanje gatea ne reclaima historical skipped_disabled bez allowReclaim', async () => {
    process.env.MYRENT_PAYMENT_METHOD_SAFERPAY_ID = '122675';
    const gated = await ensureMyRentDepositPaymentSync({
      booking: sampleBooking(),
      myrentRentId: '2521022',
    });
    expect(gated?.record.status).toBe('skipped_disabled');
    expect(transportSpy).not.toHaveBeenCalled();

    process.env.MYRENT_PAYMENT_SYNC_ENABLED = 'true';
    process.env.MYRENT_PAYMENT_REFUND_SYNC_ENABLED = 'false';
    vi.spyOn(
      paymentSyncConfig,
      'isMyRentPaymentSyncLiveAllowedForBooking',
    ).mockReturnValue(true);
    transportSpy.mockResolvedValue({
      ok: true,
      mode: 'live',
      error: null,
      confirmedLiveSync: true,
      uncertain: false,
    });

    const reclaimBlocked = await ensureMyRentDepositPaymentSync({
      booking: sampleBooking(),
      myrentRentId: '2521022',
    });
    expect(reclaimBlocked?.record.status).toBe('skipped_disabled');
    expect(transportSpy).not.toHaveBeenCalled();
    expect(isMyRentPaymentSyncBlocked({ status: 'skipped_disabled' }).blocked).toBe(
      true,
    );

    const forced = await ensureMyRentDepositPaymentSync({
      booking: sampleBooking(),
      myrentRentId: '2521022',
      allowReclaimSkippedDisabled: true,
    });
    expect(forced?.record.status).toBe('live_ok');
    expect(transportSpy).toHaveBeenCalledTimes(1);
    expect(transportSpy).toHaveBeenCalledWith(
      expect.objectContaining({ direction: 1, depositAmount: 30 }),
    );
  });

  it('uplate ON + povrati OFF: deposit sync radi; refund feature ostaje zatvoren', async () => {
    process.env.MYRENT_PAYMENT_SYNC_ENABLED = 'true';
    delete process.env.MYRENT_PAYMENT_REFUND_SYNC_ENABLED;
    process.env.MYRENT_PAYMENT_METHOD_SAFERPAY_ID = '122675';
    mockCapturedMatchingDeposit(21.5);
    vi.spyOn(
      paymentSyncConfig,
      'isMyRentPaymentSyncLiveAllowedForBooking',
    ).mockReturnValue(true);
    transportSpy.mockResolvedValue({
      ok: true,
      mode: 'live',
      error: null,
      confirmedLiveSync: true,
      uncertain: false,
    });

    const deposit = await ensureMyRentDepositPaymentSync({
      booking: sampleBooking({ deposit: 21.5 }),
      myrentRentId: '2521022',
    });
    expect(deposit?.record.status).toBe('live_ok');
    expect(deposit?.record.amount).toBe(21.5);
    expect(transportSpy).toHaveBeenCalledWith(
      expect.objectContaining({ direction: 1, depositAmount: 21.5 }),
    );
    expect(paymentSyncConfig.isMyRentPaymentRefundSyncFeatureEnabled()).toBe(
      false,
    );
    expect(
      paymentSyncConfig.isMyRentPaymentRefundSyncLiveAllowedForBooking(
        sampleBooking().id,
      ),
    ).toBe(false);
  });

  it('deposit ≠ CAPTURED → failed bez HTTP', async () => {
    process.env.MYRENT_PAYMENT_SYNC_ENABLED = 'true';
    process.env.MYRENT_PAYMENT_METHOD_SAFERPAY_ID = '122675';
    vi.spyOn(
      paymentSyncConfig,
      'isMyRentPaymentSyncLiveAllowedForBooking',
    ).mockReturnValue(true);
    vi.spyOn(paymentRepository, 'getBookingCaptureSettlement').mockResolvedValue(
      {
        captured: true,
        capturedCents: 2100,
        refundedCents: 0,
        netCents: 2100,
      },
    );
    transportSpy.mockResolvedValue({
      ok: true,
      mode: 'live',
      error: null,
      confirmedLiveSync: true,
      uncertain: false,
    });

    const result = await ensureMyRentDepositPaymentSync({
      booking: sampleBooking({ deposit: 30 }),
      myrentRentId: '2521022',
    });
    expect(result?.record.status).toBe('failed');
    expect(result?.record.error).toMatch(/deposit_captured_mismatch/);
    expect(transportSpy).not.toHaveBeenCalled();
  });

  it('bez CAPTURED Saferpay → failed bez HTTP', async () => {
    process.env.MYRENT_PAYMENT_SYNC_ENABLED = 'true';
    process.env.MYRENT_PAYMENT_METHOD_SAFERPAY_ID = '122675';
    vi.spyOn(
      paymentSyncConfig,
      'isMyRentPaymentSyncLiveAllowedForBooking',
    ).mockReturnValue(true);
    vi.spyOn(paymentRepository, 'getBookingCaptureSettlement').mockResolvedValue(
      {
        captured: false,
        capturedCents: 0,
        refundedCents: 0,
        netCents: 0,
      },
    );

    const result = await ensureMyRentDepositPaymentSync({
      booking: sampleBooking({ deposit: 30 }),
      myrentRentId: '2521022',
    });
    expect(result?.record.status).toBe('failed');
    expect(result?.record.error).toBe('missing_captured_saferpay_amount');
    expect(transportSpy).not.toHaveBeenCalled();
  });
});

describe('ensureMyRentDepositRefundSync', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let transportSpy: any;
  let store: ReturnType<typeof createMemoryMyRentPaymentSyncStore>;
  const bookingId = 'c9699632-a6b0-4d86-b861-671c64a88f79';

  async function seedConfirmedDeposit(amount = 30) {
    await store.transitionDeposit({
      bookingId,
      status: 'live_ok',
      myrentRentId: '2521022',
      paymentMethodId: 122675,
      amount,
      error: null,
      attemptedAt: new Date().toISOString(),
      attemptCount: 1,
      myrentPaymentConfirmed: true,
    });
  }

  beforeEach(() => {
    store = createMemoryMyRentPaymentSyncStore();
    setMyRentPaymentSyncStoreForTests(store);
    vi.restoreAllMocks();
    transportSpy = vi.spyOn(paymentTransport, 'transportMyRentPaymentAdd');
    delete process.env.VERCEL_ENV;
    delete process.env.MYRENT_PAYMENT_SYNC_ENABLED;
    delete process.env.MYRENT_PAYMENT_REFUND_SYNC_ENABLED;
    delete process.env.MYRENT_PAYMENT_METHOD_SAFERPAY_ID;
    vi.spyOn(syncStoreMod, 'getMyRentSyncStore').mockReturnValue({
      get: async () =>
        ({
          bookingId,
          status: 'live_ok',
          myrentRentId: '2521022',
          myrentRentGuid: 'g',
          confirmedLiveSync: true,
        }) as never,
    } as never);
  });

  afterEach(() => {
    setMyRentPaymentSyncStoreForTests(null);
  });

  it('refund live_ok s direction=-1; duplicate po provider_refund_id', async () => {
    await seedConfirmedDeposit(21);
    process.env.MYRENT_PAYMENT_REFUND_SYNC_ENABLED = 'true';
    process.env.MYRENT_PAYMENT_METHOD_SAFERPAY_ID = '122675';
    vi.spyOn(
      paymentSyncConfig,
      'isMyRentPaymentRefundSyncLiveAllowedForBooking',
    ).mockReturnValue(true);
    transportSpy.mockResolvedValue({
      ok: true,
      mode: 'live',
      error: null,
      confirmedLiveSync: true,
      uncertain: false,
    });

    const first = await ensureMyRentDepositRefundSync({
      bookingId,
      providerRefundId: 'refund_abc',
      amountEur: 21,
      myrentRentId: '2521022',
    });
    expect(first?.record.status).toBe('live_ok');
    expect(transportSpy).toHaveBeenCalledWith(
      expect.objectContaining({ direction: -1, depositAmount: 21 }),
    );

    const second = await ensureMyRentDepositRefundSync({
      bookingId,
      providerRefundId: 'refund_abc',
      amountEur: 21,
      myrentRentId: '2521022',
    });
    expect(second?.record.status).toBe('skipped_duplicate');
    expect(transportSpy).toHaveBeenCalledTimes(1);
    expect(
      isMyRentPaymentRefundSyncBlocked({ status: 'live_ok' }).blocked,
    ).toBe(true);
  });

  it('kritično: refund bez potvrđene MyRent uplate → needs_manual, bez POST-a', async () => {
    // skipped_already_paid BEZ myrent_payment_confirmed nije dovoljno
    await store.transitionDeposit({
      bookingId,
      status: 'skipped_already_paid',
      myrentRentId: '2521022',
      paymentMethodId: 122675,
      amount: 30,
      error: null,
      attemptedAt: new Date().toISOString(),
      attemptCount: 1,
      myrentPaymentConfirmed: false,
    });
    expect((await store.get(bookingId))?.myrentPaymentConfirmed).toBe(false);

    process.env.MYRENT_PAYMENT_REFUND_SYNC_ENABLED = 'true';
    process.env.MYRENT_PAYMENT_METHOD_SAFERPAY_ID = '122675';
    vi.spyOn(
      paymentSyncConfig,
      'isMyRentPaymentRefundSyncLiveAllowedForBooking',
    ).mockReturnValue(true);

    const claimBlocked = await store.claimRefundOneShotAttempt({
      bookingId,
      providerRefundId: 'refund_no_deposit',
      myrentRentId: '2521022',
      paymentMethodId: 122675,
      amount: 10,
    });
    expect(claimBlocked.claimed).toBe(false);
    expect(claimBlocked.reason).toBe('deposit_not_confirmed_in_myrent');

    const result = await ensureMyRentDepositRefundSync({
      bookingId,
      providerRefundId: 'refund_no_deposit',
      amountEur: 10,
      myrentRentId: '2521022',
    });
    expect(result?.adminAlert?.type).toBe(
      'myrent_payment_refund_needs_manual',
    );
    expect(result?.record.saferpayOk).toBe(true);
    expect(transportSpy).not.toHaveBeenCalled();
  });

  it('višestruki djelomični refundi + uncertain ulaze u cap', async () => {
    await seedConfirmedDeposit(30);
    process.env.MYRENT_PAYMENT_REFUND_SYNC_ENABLED = 'true';
    process.env.MYRENT_PAYMENT_METHOD_SAFERPAY_ID = '122675';
    vi.spyOn(
      paymentSyncConfig,
      'isMyRentPaymentRefundSyncLiveAllowedForBooking',
    ).mockReturnValue(true);
    transportSpy
      .mockResolvedValueOnce({
        ok: true,
        mode: 'live',
        error: null,
        confirmedLiveSync: true,
        uncertain: false,
      })
      .mockResolvedValueOnce({
        ok: false,
        mode: 'live',
        error: 'nejasan',
        confirmedLiveSync: false,
        uncertain: true,
      });

    const r1 = await ensureMyRentDepositRefundSync({
      bookingId,
      providerRefundId: 'refund_p1',
      amountEur: 10,
      myrentRentId: '2521022',
    });
    expect(r1?.record.status).toBe('live_ok');

    const r2 = await ensureMyRentDepositRefundSync({
      bookingId,
      providerRefundId: 'refund_p2',
      amountEur: 15,
      myrentRentId: '2521022',
    });
    expect(r2?.record.status).toBe('uncertain');

    const over = await store.claimRefundOneShotAttempt({
      bookingId,
      providerRefundId: 'refund_p3',
      myrentRentId: '2521022',
      paymentMethodId: 122675,
      amount: 6,
    });
    expect(over.claimed).toBe(false);
    expect(over.reason).toBe('refund_exceeds_deposit');

    const okExact = await store.claimRefundOneShotAttempt({
      bookingId,
      providerRefundId: 'refund_p3',
      myrentRentId: '2521022',
      paymentMethodId: 122675,
      amount: 5,
    });
    expect(okExact.claimed).toBe(true);
  });

  it('rent_id mismatch i currency mismatch blokiraju claim', async () => {
    await seedConfirmedDeposit(30);
    const rentMismatch = await store.claimRefundOneShotAttempt({
      bookingId,
      providerRefundId: 'refund_rent',
      myrentRentId: '9999999',
      paymentMethodId: 122675,
      amount: 5,
    });
    expect(rentMismatch.reason).toBe('rent_id_mismatch');

    const currencyMismatch = await store.claimRefundOneShotAttempt({
      bookingId,
      providerRefundId: 'refund_cur',
      myrentRentId: '2521022',
      paymentMethodId: 122675,
      amount: 5,
      currencyId: 1,
    });
    expect(currencyMismatch.reason).toBe('currency_mismatch');
  });

  it('paralelni refund claim: samo jedan POST', async () => {
    await seedConfirmedDeposit(30);
    process.env.MYRENT_PAYMENT_REFUND_SYNC_ENABLED = 'true';
    process.env.MYRENT_PAYMENT_METHOD_SAFERPAY_ID = '122675';
    vi.spyOn(
      paymentSyncConfig,
      'isMyRentPaymentRefundSyncLiveAllowedForBooking',
    ).mockReturnValue(true);

    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    transportSpy.mockImplementation(async () => {
      await gate;
      return {
        ok: true,
        mode: 'live' as const,
        error: null,
        confirmedLiveSync: true,
        uncertain: false,
      };
    });

    const p1 = ensureMyRentDepositRefundSync({
      bookingId,
      providerRefundId: 'refund_parallel',
      amountEur: 10,
      myrentRentId: '2521022',
    });
    await vi.waitFor(() => {
      expect(transportSpy).toHaveBeenCalledTimes(1);
    });
    const p2 = ensureMyRentDepositRefundSync({
      bookingId,
      providerRefundId: 'refund_parallel',
      amountEur: 10,
      myrentRentId: '2521022',
    });
    release();
    const [a, b] = await Promise.all([p1, p2]);
    expect(transportSpy).toHaveBeenCalledTimes(1);
    expect([a?.record.status, b?.record.status]).toEqual(
      expect.arrayContaining(['live_ok', 'uncertain']),
    );
  });

  it('Saferpay ok / MyRent fail → trajni uncertain + alert, bez ponovnog POST-a', async () => {
    await seedConfirmedDeposit(21);
    process.env.MYRENT_PAYMENT_REFUND_SYNC_ENABLED = 'true';
    process.env.MYRENT_PAYMENT_METHOD_SAFERPAY_ID = '122675';
    vi.spyOn(
      paymentSyncConfig,
      'isMyRentPaymentRefundSyncLiveAllowedForBooking',
    ).mockReturnValue(true);
    transportSpy.mockResolvedValue({
      ok: false,
      mode: 'live',
      error: 'HTTP 500',
      confirmedLiveSync: false,
      uncertain: true,
    });

    const first = await ensureMyRentDepositRefundSync({
      bookingId,
      providerRefundId: 'refund_saferpay_ok',
      amountEur: 21,
      myrentRentId: '2521022',
    });
    expect(first?.record.status).toBe('uncertain');
    expect(first?.record.saferpayOk).toBe(true);
    expect(first?.adminAlert?.type).toBe(
      'myrent_payment_refund_needs_manual',
    );

    const second = await ensureMyRentDepositRefundSync({
      bookingId,
      providerRefundId: 'refund_saferpay_ok',
      amountEur: 21,
      myrentRentId: '2521022',
    });
    expect(second?.record.status).toBe('uncertain');
    expect(transportSpy).toHaveBeenCalledTimes(1);
  });

  it('ne pokreće refund sync za already_fully_refunded sentinel', async () => {
    const result = await ensureMyRentDepositRefundSync({
      bookingId,
      providerRefundId: 'already_fully_refunded',
      amountEur: 21,
    });
    expect(result).toBeNull();
    expect(transportSpy).not.toHaveBeenCalled();
  });

  it('payment sync ON ne uključuje refund; refund gate off → skipped_disabled', async () => {
    await seedConfirmedDeposit(21);
    process.env.MYRENT_PAYMENT_SYNC_ENABLED = 'true';
    delete process.env.MYRENT_PAYMENT_REFUND_SYNC_ENABLED;
    process.env.MYRENT_PAYMENT_METHOD_SAFERPAY_ID = '122675';
    vi.spyOn(
      paymentSyncConfig,
      'isMyRentPaymentSyncLiveAllowedForBooking',
    ).mockReturnValue(true);

    const gated = await ensureMyRentDepositRefundSync({
      bookingId,
      providerRefundId: 'refund_payment_on_refund_off',
      amountEur: 21,
      myrentRentId: '2521022',
    });
    expect(gated?.record.status).toBe('skipped_disabled');
    expect(gated?.record.error).toBe('refund_disabled');
    expect(transportSpy).not.toHaveBeenCalled();
  });

  it('gate off → skipped_disabled bez HTTP; reclaim skipped_disabled šalje direction=-1', async () => {
    await seedConfirmedDeposit(21.5);
    delete process.env.MYRENT_PAYMENT_REFUND_SYNC_ENABLED;

    const gated = await ensureMyRentDepositRefundSync({
      bookingId,
      providerRefundId: 'refund_reclaim_disabled',
      amountEur: 21.5,
      myrentRentId: '2521022',
    });
    expect(gated?.record.status).toBe('skipped_disabled');
    expect(transportSpy).not.toHaveBeenCalled();

    process.env.MYRENT_PAYMENT_REFUND_SYNC_ENABLED = 'true';
    process.env.MYRENT_PAYMENT_METHOD_SAFERPAY_ID = '122675';
    vi.spyOn(
      paymentSyncConfig,
      'isMyRentPaymentRefundSyncLiveAllowedForBooking',
    ).mockReturnValue(true);
    transportSpy.mockResolvedValue({
      ok: true,
      mode: 'live',
      error: null,
      confirmedLiveSync: true,
      uncertain: false,
    });

    const reclaim = await ensureMyRentDepositRefundSync({
      bookingId,
      providerRefundId: 'refund_reclaim_disabled',
      amountEur: 21.5,
      myrentRentId: '2521022',
    });
    expect(reclaim?.record.status).toBe('live_ok');
    expect(transportSpy).toHaveBeenCalledTimes(1);
    expect(transportSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        direction: -1,
        depositAmount: 21.5,
      }),
    );
  });

  it('uncertain i live_ok se ne reclaimaju; HTTP ostaje jedan', async () => {
    await seedConfirmedDeposit(21);
    process.env.MYRENT_PAYMENT_REFUND_SYNC_ENABLED = 'true';
    process.env.MYRENT_PAYMENT_METHOD_SAFERPAY_ID = '122675';
    vi.spyOn(
      paymentSyncConfig,
      'isMyRentPaymentRefundSyncLiveAllowedForBooking',
    ).mockReturnValue(true);
    transportSpy.mockResolvedValue({
      ok: false,
      mode: 'live',
      error: 'timeout',
      confirmedLiveSync: false,
      uncertain: true,
    });

    await ensureMyRentDepositRefundSync({
      bookingId,
      providerRefundId: 'refund_no_reclaim',
      amountEur: 21,
      myrentRentId: '2521022',
    });
    expect(
      isMyRentPaymentRefundSyncBlocked({ status: 'uncertain' }).blocked,
    ).toBe(true);

    await ensureMyRentDepositRefundSync({
      bookingId,
      providerRefundId: 'refund_no_reclaim',
      amountEur: 21,
      myrentRentId: '2521022',
    });
    expect(transportSpy).toHaveBeenCalledTimes(1);
    expect(transportSpy.mock.calls[0][0].direction).toBe(-1);
  });
});
