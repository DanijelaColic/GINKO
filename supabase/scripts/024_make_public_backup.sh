#!/usr/bin/env bash
# Svježi backup public sheme (custom format), isti postupak kao prije 022.
# Traži DB lozinku interaktivno (-W). Ne mijenja produkciju.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
OUT_DIR="$ROOT/supabase/scripts/backups"
mkdir -p "$OUT_DIR"
chmod 700 "$OUT_DIR"

STAMP="$(date +%Y%m%d-%H%M%S)"
OUT_FILE="$OUT_DIR/ginko-public-${STAMP}.dump"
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
echo "--- pg_restore -l (prvih 30 TOC stavki) ---"
"$PG_RESTORE" -l "$OUT_FILE" | head -30
echo "---"
ls -la "$OUT_FILE"
echo "OK backup: $OUT_FILE"
