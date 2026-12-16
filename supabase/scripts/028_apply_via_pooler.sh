#!/usr/bin/env bash
# =============================================================================
# Primjena 028 preko Session Poolera (READ-WRITE: samo privilege/RLS hardening).
# Ne dira podatke redaka. Ne šalje Saferpay/MyRent/mail.
# =============================================================================
# Zsh:
#   cd /home/orisnik/Ginko
#   read -s 'Supabase DB password: ' PGPASSWORD && echo && export PGPASSWORD
#   bash supabase/scripts/028_apply_via_pooler.sh
#   unset PGPASSWORD
# =============================================================================
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
MIG="$ROOT/supabase/migrations/028_least_privilege_hardening.sql"
VERIFY="$ROOT/supabase/scripts/028_least_privilege_verify_readonly.sql"
PREFLIGHT="$ROOT/supabase/scripts/028_rpc_acl_preflight_readonly.sql"
OUT_DIR="$ROOT/supabase/scripts/backups"
mkdir -p "$OUT_DIR"
chmod 700 "$OUT_DIR"

STAMP="$(date +%Y%m%d-%H%M%S)"
LOG="$OUT_DIR/ginko-028-apply-${STAMP}.log"

PSQL="${PSQL:-psql}"
HOST="${SUPABASE_DB_HOST:-aws-0-eu-west-1.pooler.supabase.com}"
PORT="${SUPABASE_DB_PORT:-5432}"
USER_NAME="${SUPABASE_DB_USER:-postgres.lrxigzcahtldrkmsnrhx}"
DB_NAME="${SUPABASE_DB_NAME:-postgres}"

if [[ -z "${PGPASSWORD:-}" ]]; then
  echo "ERROR: PGPASSWORD nije postavljen." >&2
  exit 2
fi

if [[ ! -f "$MIG" ]]; then
  echo "ERROR: nedostaje $MIG" >&2
  exit 1
fi

export PGSSLMODE=require

echo "host=$HOST user=$USER_NAME db=$DB_NAME"
echo "log=$LOG"
echo "=== 0) RPC ACL preflight (read-only) ===" | tee "$LOG"

"$PSQL" -h "$HOST" -p "$PORT" -U "$USER_NAME" -d "$DB_NAME" \
  -v ON_ERROR_STOP=1 \
  -f "$PREFLIGHT" 2>&1 | tee -a "$LOG"

echo "=== 1) APPLY 028 (jedna transakcija BEGIN/COMMIT) ===" | tee -a "$LOG"
"$PSQL" -h "$HOST" -p "$PORT" -U "$USER_NAME" -d "$DB_NAME" \
  -v ON_ERROR_STOP=1 \
  -f "$MIG" 2>&1 | tee -a "$LOG"

echo "=== 2) VERIFY (read-only) ===" | tee -a "$LOG"
"$PSQL" -h "$HOST" -p "$PORT" -U "$USER_NAME" -d "$DB_NAME" \
  -v ON_ERROR_STOP=1 \
  -f "$VERIFY" 2>&1 | tee -a "$LOG"

chmod 600 "$LOG"
unset PGPASSWORD || true

echo "=== DONE ==="
echo "Log: $LOG"
echo "Traži u logu: NOTICE, fail_rows, COMMIT"
echo "Ako fail_rows != 0 — NE pokretati rollback automatski; javi agentu."
