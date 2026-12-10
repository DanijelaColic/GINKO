#!/usr/bin/env bash
# Primjena ISKLJUČIVO migracije 027 (aditivni ALTER na myrent_inbound_stay_audit).
# Traži DB lozinku jednom (-W). Ne dira payment_*, deposit, outbound.
# Ne pokreće gateove, naplate, refundove ni MyRent write.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
SQL_FILE="$ROOT/supabase/migrations/027_inbound_stay_audit_nights_price.sql"
PSQL="${PSQL:-/usr/lib/postgresql/17/bin/psql}"

HOST="${SUPABASE_DB_HOST:-aws-0-eu-west-1.pooler.supabase.com}"
PORT="${SUPABASE_DB_PORT:-5432}"
USER_NAME="${SUPABASE_DB_USER:-postgres.lrxigzcahtldrkmsnrhx}"
DB_NAME="${SUPABASE_DB_NAME:-postgres}"

if [[ ! -f "$SQL_FILE" ]]; then
  echo "ABORT: nedostaje $SQL_FILE" >&2
  exit 1
fi

echo "psql: $PSQL"
"$PSQL" --version
echo "SQL: $SQL_FILE"
echo "Unesi database password iz Supabase Dashboard → Project Settings → Database"
echo "--- APPLY 027 + VERIFY (jedna sesija) ---"

PGSSLMODE=require PAGER=cat "$PSQL" \
  -h "$HOST" \
  -p "$PORT" \
  -U "$USER_NAME" \
  -d "$DB_NAME" \
  -W \
  -v ON_ERROR_STOP=1 \
  -P pager=off \
  -f "$SQL_FILE" \
  -c "select column_name, data_type
      from information_schema.columns
      where table_schema = 'public'
        and table_name = 'myrent_inbound_stay_audit'
        and column_name in (
          'previous_nights','new_nights','previous_total_price','new_total_price',
          'myrent_price_sum','myrent_currency_code'
        )
      order by column_name;" \
  -c "select count(*)::int as stay_audit_rows from public.myrent_inbound_stay_audit;" \
  -c "select relrowsecurity as rls_enabled
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relname = 'myrent_inbound_stay_audit';" \
  -c "select
        has_table_privilege('anon', 'public.myrent_inbound_stay_audit', 'select') as anon_select,
        has_table_privilege('authenticated', 'public.myrent_inbound_stay_audit', 'insert') as auth_insert,
        has_table_privilege('service_role', 'public.myrent_inbound_stay_audit', 'select') as sr_select,
        has_table_privilege('service_role', 'public.myrent_inbound_stay_audit', 'insert') as sr_insert;" \
  -c "select count(*)::int as confirmed_bookings from public.bookings where status = 'confirmed';" \
  -c "select count(*)::int as payment_intents from public.payment_intents;" \
  -c "select count(*)::int as payment_transactions from public.payment_transactions;" \
  -c "select count(*)::int as refund_ops from public.saferpay_refund_operations;"

echo "OK: migracija 027 primijenjena."
