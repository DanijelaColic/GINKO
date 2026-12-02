/**
 * Lokalni one-shot MyRent payment_add (default DRY-RUN).
 *
 *   npx tsx --env-file=.env.local scripts/myrent-payment-one-shot.ts \
 *     --booking-id=fd3c29ba-4677-4cc1-af52-249d35bee0de
 *
 * Stvarni write (jedan pokušaj) — NE pokretati bez odobrenja:
 *   ... --confirm-live-payment=I_UNDERSTAND_LIVE_MYRENT_PAYMENT_ADD
 *
 * Ručna potvrda da je uplata već u MyRent UI (bez POST):
 *   ... --confirm-live-payment=I_UNDERSTAND_LIVE_MYRENT_PAYMENT_ADD \
 *       --mark-already-paid-manual
 */
import { runMyRentPaymentOneShotCli } from '../src/modules/myrent/myrent.payment-one-shot';

void runMyRentPaymentOneShotCli(process.argv.slice(2)).then((code) => {
  process.exit(code);
});
