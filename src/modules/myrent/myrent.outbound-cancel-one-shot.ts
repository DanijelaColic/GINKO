/**
 * CLI: default DRY-RUN za jedan booking outbound cancel.
 */

import {
  ensureMyRentOutboundCancel,
} from './myrent.outbound-cancel';
import {
  getMyRentOutboundCancelMethod,
  isMyRentOutboundCancelFeatureEnabled,
  isMyRentOutboundCancelMethodConfirmed,
  isProtectedMyRentRentId,
} from './myrent.outbound-cancel-config';
import { scanCancelledBookingsNeedingOutboundCancel } from './myrent.outbound-cancel-reconcile';
import { MYRENT_OUTBOUND_CANCEL_ADMIN_CONFIRM } from './myrent.outbound-cancel.types';
import { getMyRentSyncStore } from './myrent.sync-store';

function parseArgs(argv: string[]): {
  bookingId: string | null;
  confirm: string | null;
  scan: boolean;
} {
  let bookingId: string | null = null;
  let confirm: string | null = null;
  let scan = false;
  for (const arg of argv) {
    if (arg.startsWith('--booking-id=')) {
      bookingId = arg.slice('--booking-id='.length).trim();
    } else if (arg.startsWith('--confirm-outbound-cancel=')) {
      confirm = arg.slice('--confirm-outbound-cancel='.length).trim();
    } else if (arg === '--scan-cancelled') {
      scan = true;
    }
  }
  return { bookingId, confirm, scan };
}

export async function runMyRentOutboundCancelOneShotCli(
  argv: string[],
): Promise<number> {
  const { bookingId, confirm, scan } = parseArgs(argv);
  const dryRun = confirm !== MYRENT_OUTBOUND_CANCEL_ADMIN_CONFIRM;

  if (scan) {
    const items = await scanCancelledBookingsNeedingOutboundCancel();
    console.log(
      JSON.stringify(
        {
          scanned: items.length,
          needingOutbound: items.filter((i) => i.needsOutboundCancel).length,
          items,
        },
        null,
        2,
      ),
    );
    return 0;
  }

  if (!bookingId) {
    console.error(
      'Usage: npx tsx --env-file=.env.local scripts/myrent-outbound-cancel-one-shot.ts --booking-id=<UUID> [--scan-cancelled]',
    );
    return 2;
  }

  const sync = await getMyRentSyncStore().get(bookingId);
  console.log(
    JSON.stringify(
      {
        bookingId,
        dryRun,
        featureEnabled: isMyRentOutboundCancelFeatureEnabled(),
        method: getMyRentOutboundCancelMethod(),
        methodConfirmed: isMyRentOutboundCancelMethodConfirmed(),
        syncStatus: sync?.status ?? null,
        myrentRentId: sync?.myrentRentId ?? null,
        protectedRent: isProtectedMyRentRentId(sync?.myrentRentId),
      },
      null,
      2,
    ),
  );

  const result = await ensureMyRentOutboundCancel({
    bookingId,
    dryRun,
    adminConfirm: dryRun ? null : confirm,
  });

  console.log(JSON.stringify(result, null, 2));
  if (dryRun) {
    console.log(
      'DRY-RUN OK. Live HTTP ostaje blokiran dok cancel metoda nije potvrđena u MyRent docs/support.',
    );
  }
  return 0;
}
