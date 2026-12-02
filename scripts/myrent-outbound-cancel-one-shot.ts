/**
 * Lokalni one-shot Ginko→MyRent outbound cancel (default DRY-RUN).
 *
 *   npx tsx --env-file=.env.local scripts/myrent-outbound-cancel-one-shot.ts \
 *     --booking-id=<UUID>
 *
 * Live HTTP je blokiran dok MYRENT_OUTBOUND_CANCEL_METHOD nije potvrđen.
 * Ne radi Saferpay refund. Ne dira rent 2522887 / 2525194 (protected).
 */

import { runMyRentOutboundCancelOneShotCli } from '../src/modules/myrent/myrent.outbound-cancel-one-shot';

runMyRentOutboundCancelOneShotCli(process.argv.slice(2))
  .then((code) => process.exit(code))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
