/**
 * Ispiši početne „Od” cijene (live MyRent). Samo čitanje.
 * npx tsx --env-file=.env.local scripts/print-listing-from-prices.ts
 */
import { getRoomBySlug } from '../src/modules/rooms/room.repository';
import { computeListingFromPriceMap } from '../src/modules/myrent/myrent.listing-from-price';

process.env.MYRENT_PRICING_ENABLED = 'true';
process.env.MYRENT_PRICING_MOCK = 'false';

async function main() {
  const spa1 = getRoomBySlug('ginko-spa-1');
  if (spa1) {
    console.log(
      'ginko-spa-1',
      'fiksno',
      spa1.price,
      'EUR/noc (rooms.config)',
    );
  }
  const map = await computeListingFromPriceMap();
  for (const slug of Object.keys(map).sort()) {
    const e = map[slug]!;
    if (e.mode === 'from') {
      console.log(
        slug,
        'Od',
        e.perNight,
        'EUR/noc',
        '| ref',
        e.referenceCheckIn,
        'x',
        e.referenceNights,
        'noc(i)',
        '|',
        e.source,
      );
    } else {
      console.log(slug, '→', e.mode, '(prikaz: odaberite datume)');
    }
  }
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});