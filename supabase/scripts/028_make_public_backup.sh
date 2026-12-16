#!/usr/bin/env bash
# =============================================================================
# Lokalni backup PRIJE primjene 028 (READ-ONLY prema bazi).
# =============================================================================
# Veza: Supabase Session Pooler (IPv4-friendly; izbjegava db.*.supabase.co IPv6)
#   Host: aws-0-eu-west-1.pooler.supabase.com
#   Port: 5432
#   Database: postgres
#   User: postgres.lrxigzcahtldrkmsnrhx
#   SSL: sslmode=require
#
# Pokriva:
#   A) public schema: shema + poslovni podaci (custom pg_dump)
#   B) privilege snapshot: GRANT, RLS, Storage policies, RPC EXECUTE,
#      sekvence, pg_default_acl, role membership
#
# Lozinka: SAMO preko PGPASSWORD u shellu. Ne sprema se u datoteke.
# Ne ispisuje lozinku. Ne primjenjuje migraciju 028.
# =============================================================================
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
OUT_DIR="$ROOT/supabase/scripts/backups"
mkdir -p "$OUT_DIR"
chmod 700 "$OUT_DIR"

# EXISTING_DUMP=path → ne radi novi pg_dump; validira postojeću arhivu + privilege snapshot.
# Ne briše postojeće dumpove.
EXISTING_DUMP="${EXISTING_DUMP:-}"

if [[ -n "$EXISTING_DUMP" ]]; then
  if [[ ! -f "$EXISTING_DUMP" ]]; then
    echo "ERROR: EXISTING_DUMP ne postoji: $EXISTING_DUMP" >&2
    exit 1
  fi
  OUT_FILE="$(cd "$(dirname "$EXISTING_DUMP")" && pwd)/$(basename "$EXISTING_DUMP")"
  base="$(basename "$OUT_FILE" .dump)"
  # ginko-public-pre028-YYYYMMDD-HHMMSS → stamp
  STAMP="${base#ginko-public-pre028-}"
  if [[ "$STAMP" == "$base" || -z "$STAMP" ]]; then
    STAMP="$(date +%Y%m%d-%H%M%S)"
  fi
  PRIV_FILE="$OUT_DIR/ginko-privileges-pre028-${STAMP}.txt"
  MANIFEST="$OUT_DIR/ginko-pre028-${STAMP}.manifest.txt"
  SNAP_SQL="$OUT_DIR/.028_privilege_snapshot_${STAMP}.sql"
  SKIP_DUMP=1
else
  STAMP="$(date +%Y%m%d-%H%M%S)"
  OUT_FILE="$OUT_DIR/ginko-public-pre028-${STAMP}.dump"
  PRIV_FILE="$OUT_DIR/ginko-privileges-pre028-${STAMP}.txt"
  MANIFEST="$OUT_DIR/ginko-pre028-${STAMP}.manifest.txt"
  SNAP_SQL="$OUT_DIR/.028_privilege_snapshot_${STAMP}.sql"
  SKIP_DUMP=0
fi

PG_DUMP="${PG_DUMP:-/usr/lib/postgresql/17/bin/pg_dump}"
PG_RESTORE="${PG_RESTORE:-/usr/lib/postgresql/17/bin/pg_restore}"
PSQL="${PSQL:-psql}"

# Session Pooler — potvrđeni parametri (IPv4)
HOST="${SUPABASE_DB_HOST:-aws-0-eu-west-1.pooler.supabase.com}"
PORT="${SUPABASE_DB_PORT:-5432}"
USER_NAME="${SUPABASE_DB_USER:-postgres.lrxigzcahtldrkmsnrhx}"
DB_NAME="${SUPABASE_DB_NAME:-postgres}"

if [[ ! -x "$PG_DUMP" ]]; then
  PG_DUMP="$(command -v pg_dump)"
fi
if [[ ! -x "$PG_RESTORE" ]]; then
  PG_RESTORE="$(command -v pg_restore)"
fi

if [[ -z "${PGPASSWORD:-}" ]]; then
  echo "ERROR: PGPASSWORD nije postavljen." >&2
  echo "U Zsh terminalu (lozinka se ne sprema u datoteku):" >&2
  echo "  cd /home/orisnik/Ginko" >&2
  echo "  read -s 'Supabase DB password: ' PGPASSWORD && echo && export PGPASSWORD" >&2
  echo "  # samo privilege snapshot uz postojeći dump:" >&2
  echo "  EXISTING_DUMP=supabase/scripts/backups/ginko-public-pre028-20261216-112121.dump \\" >&2
  echo "    bash supabase/scripts/028_make_public_backup.sh" >&2
  echo "  unset PGPASSWORD" >&2
  exit 2
fi

echo "pg_dump: $PG_DUMP ($("$PG_DUMP" --version))"
echo "psql:    $("$PSQL" --version)"
echo "host: $HOST  port: $PORT  user: $USER_NAME  db: $DB_NAME  sslmode=require"
echo "schema dump: $OUT_FILE"
echo "privileges:  $PRIV_FILE"

export PGSSLMODE=require

REQUIRED_TABLES=(
  bookings payment_intents payment_transactions webhook_events
  room_channel_mappings blocked_dates seasonal_rates site_settings
  external_calendar_events rooms room_translations room_media gallery_items
  myrent_booking_sync
)

# pg_restore -l format: "302; 1259 17611 TABLE public bookings postgres"
# (RAZMAK između sheme i imena — NIJE "TABLE public.bookings")
validate_dump_toc() {
  local dump="$1"
  local toc
  local t
  local missing=0

  echo "=== validacija TOC (cijeli popis, format: TABLE public <name>) ==="
  toc="$("$PG_RESTORE" -l "$dump")"
  echo "$toc" | head -20
  echo "... ($(echo "$toc" | wc -l) TOC redaka) ..."

  for t in "${REQUIRED_TABLES[@]}"; do
    if ! echo "$toc" | grep -qE "TABLE public ${t} "; then
      echo "ERROR: u dumpu nedostaje TABLE public ${t}" >&2
      missing=1
    elif ! echo "$toc" | grep -qE "TABLE DATA public ${t} "; then
      echo "ERROR: u dumpu nedostaje TABLE DATA public ${t}" >&2
      missing=1
    else
      echo "OK  TABLE + TABLE DATA  public ${t}"
    fi
  done

  if [[ "$missing" -ne 0 ]]; then
    return 1
  fi
  echo "OK: sve kritične public tablice imaju TABLE + TABLE DATA u TOC-u"
}

if [[ "$SKIP_DUMP" -eq 0 ]]; then
  echo "=== A) pg_dump public schema (shema + podaci, bez privilege DDL) ==="
  "$PG_DUMP" \
    -h "$HOST" \
    -p "$PORT" \
    -U "$USER_NAME" \
    -d "$DB_NAME" \
    --format=custom \
    --no-owner \
    --no-privileges \
    --schema=public \
    --file="$OUT_FILE"
  chmod 600 "$OUT_FILE"
else
  echo "=== A) SKIP pg_dump — koristim postojeći dump (ne brišem ga) ==="
  echo "EXISTING_DUMP=$OUT_FILE"
fi

validate_dump_toc "$OUT_FILE"

echo "=== B) read-only privilege / RLS / Storage / RPC / default ACL snapshot ==="
cat > "$SNAP_SQL" <<'EOSQL'
-- READ ONLY snapshot — bez DML/DDL
\pset format aligned
\pset tuples_only off

\echo '--- 1_roles ---'
SELECT rolname, rolsuper, rolcreaterole, rolcanlogin, rolbypassrls
FROM pg_roles
WHERE rolname IN ('anon','authenticated','service_role','postgres','supabase_admin')
ORDER BY rolname;

\echo '--- 1b_role_membership (postgres/supabase_admin) ---'
SELECT r.rolname AS role, m.rolname AS member_of
FROM pg_auth_members am
JOIN pg_roles r ON r.oid = am.member
JOIN pg_roles m ON m.oid = am.roleid
WHERE r.rolname IN ('postgres','supabase_admin')
   OR m.rolname IN ('postgres','supabase_admin')
ORDER BY 1, 2;

\echo '--- 1c_can_alter_default_privileges_probe ---'
SELECT
  current_user AS connected_as,
  session_user,
  EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'supabase_admin') AS supabase_admin_exists,
  EXISTS (
    SELECT 1
    FROM pg_auth_members am
    JOIN pg_roles r ON r.oid = am.member
    JOIN pg_roles m ON m.oid = am.roleid
    WHERE r.rolname = current_user AND m.rolname = 'supabase_admin'
  ) AS current_user_member_of_supabase_admin,
  (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS current_user_is_super;

\echo '--- 2_table_grants ---'
SELECT table_schema||'.'||table_name AS obj, grantee, privilege_type
FROM information_schema.role_table_grants
WHERE table_schema = 'public'
  AND grantee IN ('anon','authenticated','service_role','PUBLIC','public')
ORDER BY 1, 2, 3;

\echo '--- 2b_sequence_grants ---'
SELECT n.nspname||'.'||c.relname AS seq,
       has_sequence_privilege('anon', c.oid, 'USAGE') AS anon_usage,
       has_sequence_privilege('authenticated', c.oid, 'USAGE') AS authenticated_usage,
       has_sequence_privilege('service_role', c.oid, 'USAGE') AS service_usage
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relkind = 'S'
ORDER BY 1;

\echo '--- 3_rls_flags ---'
SELECT n.nspname||'.'||c.relname AS obj, c.relrowsecurity AS rls, c.relforcerowsecurity AS forced
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relkind = 'r'
ORDER BY 1;

\echo '--- 3b_policies_public_and_storage ---'
SELECT schemaname||'.'||tablename AS obj, policyname, roles::text, cmd,
       qual, with_check
FROM pg_policies
WHERE schemaname IN ('public','storage')
ORDER BY 1, 2;

\echo '--- 4_storage_buckets ---'
SELECT id, name, public, created_at
FROM storage.buckets
ORDER BY id;

\echo '--- 4b_storage_objects_table_grants ---'
SELECT grantee, privilege_type
FROM information_schema.role_table_grants
WHERE table_schema = 'storage' AND table_name = 'objects'
  AND grantee IN ('anon','authenticated','service_role','PUBLIC','public')
ORDER BY 1, 2;

\echo '--- 5_rpc_execute_anon_or_target ---'
SELECT n.nspname||'.'||p.proname||'('||pg_get_function_identity_arguments(p.oid)||')' AS fn,
       has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated_exec,
       has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_exec,
       has_function_privilege('postgres', p.oid, 'EXECUTE') AS postgres_exec
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND (
    p.proname IN (
      'acquire_myrent_booking_sync_lock',
      'claim_myrent_one_shot_attempt'
    )
    OR has_function_privilege('anon', p.oid, 'EXECUTE')
    OR has_function_privilege('authenticated', p.oid, 'EXECUTE')
  )
ORDER BY 1;

\echo '--- 6_default_privileges_pg_default_acl ---'
SELECT
  pg_get_userbyid(d.defaclrole) AS grantor_role,
  n.nspname AS schema,
  CASE d.defaclobjtype
    WHEN 'r' THEN 'table'
    WHEN 'S' THEN 'sequence'
    WHEN 'f' THEN 'function'
    WHEN 'T' THEN 'type'
    WHEN 'n' THEN 'schema'
    ELSE d.defaclobjtype::text
  END AS object_type,
  pg_catalog.array_to_string(d.defaclacl, ', ') AS acl
FROM pg_default_acl d
LEFT JOIN pg_namespace n ON n.oid = d.defaclnamespace
WHERE n.nspname IS NULL OR n.nspname IN ('public', 'storage')
ORDER BY 1, 2, 3;

\echo '--- 7_row_counts_public_business ---'
SELECT 'bookings' AS t, count(*) FROM public.bookings
UNION ALL SELECT 'payment_intents', count(*) FROM public.payment_intents
UNION ALL SELECT 'payment_transactions', count(*) FROM public.payment_transactions
UNION ALL SELECT 'webhook_events', count(*) FROM public.webhook_events
UNION ALL SELECT 'room_channel_mappings', count(*) FROM public.room_channel_mappings
UNION ALL SELECT 'rooms', count(*) FROM public.rooms
UNION ALL SELECT 'myrent_booking_sync', count(*) FROM public.myrent_booking_sync
UNION ALL SELECT 'saferpay_refund_operations', count(*) FROM public.saferpay_refund_operations
ORDER BY 1;
EOSQL
chmod 600 "$SNAP_SQL"

"$PSQL" \
  -h "$HOST" \
  -p "$PORT" \
  -U "$USER_NAME" \
  -d "$DB_NAME" \
  -v ON_ERROR_STOP=1 \
  -f "$SNAP_SQL" \
  > "$PRIV_FILE"

chmod 600 "$PRIV_FILE"
rm -f "$SNAP_SQL"

for needle in '1_roles' '2_table_grants' '3b_policies_public_and_storage' '5_rpc_execute' '6_default_privileges'; do
  if ! grep -q "$needle" "$PRIV_FILE"; then
    echo "ERROR: privilege snapshot nedostaje sekcija: $needle" >&2
    exit 1
  fi
done

DUMP_BYTES=$(wc -c < "$OUT_FILE")
PRIV_BYTES=$(wc -c < "$PRIV_FILE")
# TOC format: "TABLE public bookings" (razmak), ne "TABLE public.bookings"
TOC_TABLES=$("$PG_RESTORE" -l "$OUT_FILE" | grep -cE 'TABLE public [a-zA-Z0-9_]+ ' || true)

{
  echo "stamp=$STAMP"
  echo "host=$HOST"
  echo "port=$PORT"
  echo "user=$USER_NAME"
  echo "connection=session_pooler"
  echo "sslmode=require"
  echo "dump=$OUT_FILE"
  echo "dump_bytes=$DUMP_BYTES"
  echo "privileges=$PRIV_FILE"
  echo "privileges_bytes=$PRIV_BYTES"
  echo "toc_public_tables=$TOC_TABLES"
  echo "skip_dump=$SKIP_DUMP"
  echo "pg_dump=$("$PG_DUMP" --version)"
  echo "created_at=$(date -Iseconds)"
  echo "git_branch=$(git -C "$ROOT" branch --show-current 2>/dev/null || echo unknown)"
  echo "note=read-only dump+snapshot via session pooler; migration 028 NOT applied"
} > "$MANIFEST"
chmod 600 "$MANIFEST"

unset PGPASSWORD || true

echo "=== RESULT ==="
ls -la "$OUT_FILE" "$PRIV_FILE" "$MANIFEST"
echo "dump_bytes=$DUMP_BYTES privileges_bytes=$PRIV_BYTES toc_public_tables=$TOC_TABLES"
echo "OK backup. Datoteke su pod supabase/scripts/backups/ (.gitignore)."
echo "Migracija 028 NIJE primijenjena."
