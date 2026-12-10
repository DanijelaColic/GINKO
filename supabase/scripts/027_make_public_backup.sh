#!/usr/bin/env bash
# Svježi backup public sheme (custom format) PRIJE primjene 027.
# Isti postupak kao 024/025. Traži DB lozinku interaktivno (-W).
# Ne mijenja produkciju. Ne primjenjuje migracije.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
OUT_DIR="$ROOT/supabase/scripts/backups"
mkdir -p "$OUT_DIR"
chmod 700 "$OUT_DIR"

STAMP="$(date +%Y%m%d-%H%M%S)"
OUT_FILE="$OUT_DIR/ginko-public-pre027-${STAMP}.dump"
PG_DUMP="${PG_DUMP:-/usr/lib/postgresql/17/bin/pg_dump}"
PG_RESTORE="${PG_RESTORE:-/usr/lib/postgresql/17/bin/pg_restore}"

HOST="${SUPABASE_DB_HOST:-aws-0-eu-west-1.pooler.supabase.com}"
PORT="${SUPABASE_DB_PORT:-5432}"
USER_NAME="${SUPABASE_DB_USER:-postgres.lrxigzcahtldrkmsnrhx}"
DB_NAME="${SUPABASE_DB_NAME:-postgres}"

echo "pg_dump: $PG_DUMP"
"$PG_DUMP" --version
echo "output: $OUT_FILE"
echo "Unesi database password iz Supabase Dashboard → Project Settings → Database"

PGSSLMODE=require "$PG_DUMP" \
  -h "$HOST" \
  -p "$PORT" \
  -U "$USER_NAME" \
  -d "$DB_NAME" \
  -W \
  --format=custom \
  --no-owner \
  --no-privileges \
  --schema=public \
  --file="$OUT_FILE"

chmod 600 "$OUT_FILE"

echo "--- veličina ---"
ls -lah "$OUT_FILE"
stat -c 'bytes=%s' "$OUT_FILE"

echo "--- SHA256 ---"
sha256sum "$OUT_FILE"

echo "--- pg_restore -l (prvih 40 TOC stavki) ---"
"$PG_RESTORE" -l "$OUT_FILE" | head -40
echo "---"

echo "--- očekivano u TOC-u ---"
"$PG_RESTORE" -l "$OUT_FILE" | grep -E 'TABLE public\.(bookings|myrent_booking_sync|myrent_inbound_stay_audit|payment_intents|payment_transactions|saferpay_refund_operations|myrent_outbound_cancel_sync)\b' || true

echo "--- 027 stupci još NE smiju biti pretpostavka ovog dumpa (aditivno nakon) ---"
if "$PG_RESTORE" -l "$OUT_FILE" | grep -qE 'COLUMN public\.myrent_inbound_stay_audit\.(previous_nights|myrent_price_sum)'; then
  echo "INFO: dump TOC može ne sadržavati COLUMN retke u custom formatu — OK"
else
  echo "OK: nema eksplicitnih 027 COLUMN TOC stavki (očekivano prije ALTER)"
fi

echo "OK backup: $OUT_FILE"
echo "SHA256: $(sha256sum "$OUT_FILE" | awk '{print $1}')"
