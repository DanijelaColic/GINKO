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
import { MYRENT_PAYMENT_AMOUNT_DECIMAL_BLOCKER } from './myrent.payment-sync.types';
import * as rentDepositRead from './myrent.rent-deposit-read';
import * as syncStoreMod from './myrent.sync-store';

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

  it('refund direction=0', () => {
    const body = buildMyRentPaymentAddRequestBody({
      myrentRentId: '2521022',
      depositAmount: 21,
      paymentMethodId: 122675,
      direction: 0,
    });
    expect(body.direction).toBe(0);
    expect(body.price).toBe(21);
  });

  it('decimalni iznos je blocker (dokumentacija: int32, bez jasnog decimal formata)', () => {
    expect(normalizeMyRentPaymentAmount(21.5)).toEqual({
      ok: false,
      error: MYRENT_PAYMENT_AMOUNT_DECIMAL_BLOCKER,
    });
    expect(() =>
      buildMyRentPaymentAddRequestBody({
        myrentRentId: '2521022',
        depositAmount: 21.5,
        paymentMethodId: 122675,
      }),
    ).toThrow(MYRENT_PAYMENT_AMOUNT_DECIMAL_BLOCKER);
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
  let transportSpy: ReturnType<typeof vi.spyOn>;
  let evidenceSpy: ReturnType<typeof vi.spyOn>;
  let store: ReturnType<typeof createMemoryMyRentPaymentSyncStore>;

  beforeEach(() => {
    store = createMemoryMyRentPaymentSyncStore();
    setMyRentPaymentSyncStoreForTests(store);
    vi.restoreAllMocks();
    transportSpy = vi.spyOn(paymentTransport, 'transportMyRentPaymentAdd');
    evidenceSpy = vi.spyOn(rentDepositRead, 'fetchMyRentRentPaymentEvidence');
    delete process.env.MYRENT_PAYMENT_SYNC_ENABLED;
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

  it('pad save nakon confirmedLiveSync → uncertain, bez drugog POST-a', async () => {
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

    const realSave = store.save.bind(store);
    let saveCalls = 0;
    store.save = async (record) => {
      saveCalls += 1;
      if (record.status === 'live_ok' && saveCalls === 1) {
        throw new Error('simulated save failure');
      }
      return realSave(record);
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
});

describe('ensureMyRentDepositRefundSync', () => {
  let transportSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    setMyRentPaymentSyncStoreForTests(createMemoryMyRentPaymentSyncStore());
    vi.restoreAllMocks();
    transportSpy = vi.spyOn(paymentTransport, 'transportMyRentPaymentAdd');
    delete process.env.VERCEL_ENV;
    vi.spyOn(syncStoreMod, 'getMyRentSyncStore').mockReturnValue({
      get: async () =>
        ({
          bookingId: 'c9699632-a6b0-4d86-b861-671c64a88f79',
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

  it('refund live_ok s direction=0; duplicate po provider_refund_id', async () => {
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

    const first = await ensureMyRentDepositRefundSync({
      bookingId: 'c9699632-a6b0-4d86-b861-671c64a88f79',
      providerRefundId: 'refund_abc',
      amountEur: 21,
      myrentRentId: '2521022',
    });
    expect(first?.record.status).toBe('live_ok');
    expect(transportSpy).toHaveBeenCalledWith(
      expect.objectContaining({ direction: 0, depositAmount: 21 }),
    );

    const second = await ensureMyRentDepositRefundSync({
      bookingId: 'c9699632-a6b0-4d86-b861-671c64a88f79',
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

  it('ne pokreće refund sync za already_fully_refunded sentinel', async () => {
    const result = await ensureMyRentDepositRefundSync({
      bookingId: 'c9699632-a6b0-4d86-b861-671c64a88f79',
      providerRefundId: 'already_fully_refunded',
      amountEur: 21,
    });
    expect(result).toBeNull();
    expect(transportSpy).not.toHaveBeenCalled();
  });
});
