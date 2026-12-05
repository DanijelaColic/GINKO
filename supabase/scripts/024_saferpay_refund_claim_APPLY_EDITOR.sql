-- =============================================================================
-- KOPIRAJ CIJELI OVAJ FILE u Supabase SQL Editor → Run
-- Worktree: Ginko-saferpay-refund-claim · migracija 024 (jedna transakcija)
-- Preduvjet: payment_intents + payment_transactions (003/004) već postoje
-- Ne zahtijeva 023 (outbound cancel). Ne mijenja MyRent gateove / ENV.
-- Ne šalje Saferpay / MyRent zahtjeve.
-- Prije/poslije: pokreni 024_..._verify_readonly.sql (zasebno, read-only).
-- =============================================================================

begin;

-- === preflight: payment tablice ===
do $$
begin
  if to_regclass('public.payment_intents') is null then
    raise exception 'ABORT: payment_intents ne postoji (003/004 nisu primijenjene)';
  end if;
  if to_regclass('public.payment_transactions') is null then
    raise exception 'ABORT: payment_transactions ne postoji';
  end if;
  if to_regclass('public.bookings') is null then
    raise exception 'ABORT: bookings ne postoji';
  end if;
  -- provider_payment_id = post-004; stripe_payment_intent_id = pre-004
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'payment_intents'
      and column_name = 'provider_payment_id'
  ) then
    raise exception 'ABORT: payment_intents.provider_payment_id nedostaje (primijeni 004_worldline_provider_columns)';
  end if;
end $$;

-- === preflight: 024 još nije primijenjena ===
do $$
begin
  if to_regclass('public.saferpay_refund_operations') is not null then
    raise exception 'ABORT: saferpay_refund_operations već postoji';
  end if;
  if to_regprocedure(
    'public.claim_saferpay_refund_operation(uuid,integer,text,text,text,uuid)'
  ) is not null then
    raise exception 'ABORT: claim_saferpay_refund_operation već postoji';
  end if;
end $$;

-- === tijelo migracije 024 (inline) ===

-- Atomski Saferpay refund claim ledger (claim PRIJE HTTP-a).
-- Broj 024: 023 je rezerviran za outbound cancel na drugom branchu.
-- Pokreni RUČNO / lokalno testiraj. Ne primjenjuj automatski na produkciju.
--
-- Saferpay napomena (službena dokumentacija):
-- - RequestId NIJE idempotency key — samo debug / RetryIndicator praćenje.
-- - Saferpay po defaultu NE validira refund iznos naspram capturea; merchant mora
--   sam držati cap (pending + uncertain + succeeded).
-- - Nakon timeouta / nejasnog odgovora NE smijemo auto-retry Refund HTTP-a
--   (rizik dvostrukog povrata). Reconcile je ručni / Inquire, ne novi Refund.

-- ── Ledger ─────────────────────────────────────────────────────────
create table if not exists saferpay_refund_operations (
  id                      uuid primary key default gen_random_uuid(),
  operation_id            text not null,
  payment_intent_id       uuid not null references payment_intents(id) on delete cascade,
  booking_id              uuid references bookings(id) on delete set null,
  amount_cents            integer not null,
  currency                text not null default 'eur',
  status                  text not null default 'pending'
    check (status in ('pending', 'uncertain', 'succeeded', 'failed')),
  capture_id              text not null,
  saferpay_request_id     text not null,
  saferpay_retry_indicator integer not null default 0
    check (saferpay_retry_indicator >= 0 and saferpay_retry_indicator <= 9),
  provider_refund_id      text,
  provider_refund_status  text,
  last_error              text,
  reconcile_audit         text,
  metadata                jsonb not null default '{}'::jsonb,
  claimed_at              timestamptz not null default now(),
  http_started_at         timestamptz,
  completed_at            timestamptz,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),
  constraint saferpay_refund_operations_operation_unique unique (operation_id),
  constraint saferpay_refund_operations_request_unique unique (saferpay_request_id),
  constraint saferpay_refund_operations_amount_positive check (amount_cents > 0),
  constraint saferpay_refund_operations_operation_nonempty
    check (length(trim(operation_id)) > 0),
  constraint saferpay_refund_operations_capture_nonempty
    check (length(trim(capture_id)) > 0),
  constraint saferpay_refund_operations_request_nonempty
    check (length(trim(saferpay_request_id)) > 0)
);

create index if not exists saferpay_refund_operations_intent_idx
  on saferpay_refund_operations (payment_intent_id);

create index if not exists saferpay_refund_operations_status_idx
  on saferpay_refund_operations (status)
  where status in ('pending', 'uncertain');

create index if not exists saferpay_refund_operations_provider_idx
  on saferpay_refund_operations (provider_refund_id)
  where provider_refund_id is not null;

comment on table saferpay_refund_operations is
  'Trajni claim Saferpay refunda prije HTTP-a. Cap uključuje pending+uncertain+succeeded. Bez auto-retryja.';

alter table saferpay_refund_operations enable row level security;

-- Nema policyja za anon/authenticated — samo service_role (bypass RLS).
revoke all on table saferpay_refund_operations from public, anon, authenticated;
grant select, insert, update, delete on table saferpay_refund_operations to service_role;

-- ── Cap helper (legacy payment_transactions + ledger) ──────────────
create or replace function saferpay_refund_reserved_cents(p_payment_intent_id uuid)
returns integer
language plpgsql
stable
security invoker
set search_path = public
as $$
declare
  v_ledger integer := 0;
  v_legacy integer := 0;
begin
  select coalesce(sum(amount_cents), 0)::integer into v_ledger
  from saferpay_refund_operations
  where payment_intent_id = p_payment_intent_id
    and status in ('pending', 'uncertain', 'succeeded');

  -- Legacy uspješni refundi koji još nisu pokriveni ledger succeeded redom.
  select coalesce(sum(pt.amount), 0)::integer into v_legacy
  from payment_transactions pt
  where pt.payment_intent_id = p_payment_intent_id
    and pt.type = 'refund'
    and pt.status = 'succeeded'
    and (
      pt.provider_transaction_id is null
      or not exists (
        select 1
        from saferpay_refund_operations op
        where op.payment_intent_id = p_payment_intent_id
          and op.status = 'succeeded'
          and op.provider_refund_id is not null
          and op.provider_refund_id = pt.provider_transaction_id
      )
    );

  return v_ledger + v_legacy;
end;
$$;

comment on function saferpay_refund_reserved_cents(uuid) is
  'Zbroj pending+uncertain+succeeded ledgera + legacy succeeded refund transakcija.';

revoke all on function saferpay_refund_reserved_cents(uuid) from public, anon, authenticated;
grant execute on function saferpay_refund_reserved_cents(uuid) to service_role;

-- ── Claim PRIJE HTTP-a ─────────────────────────────────────────────
create or replace function claim_saferpay_refund_operation(
  p_payment_intent_id uuid,
  p_amount_cents integer,
  p_currency text,
  p_capture_id text,
  p_operation_id text,
  p_booking_id uuid default null
)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_intent payment_intents%rowtype;
  v_existing saferpay_refund_operations%rowtype;
  v_row saferpay_refund_operations%rowtype;
  v_reserved integer;
  v_available integer;
  v_inflight integer;
  v_op text := trim(p_operation_id);
  v_capture text := trim(p_capture_id);
  v_currency text := lower(coalesce(nullif(trim(p_currency), ''), 'eur'));
begin
  if p_payment_intent_id is null then
    return jsonb_build_object('claimed', false, 'reason', 'invalid_payment_intent');
  end if;
  if p_amount_cents is null or p_amount_cents <= 0 then
    return jsonb_build_object('claimed', false, 'reason', 'invalid_amount');
  end if;
  if v_op is null or length(v_op) = 0 then
    return jsonb_build_object('claimed', false, 'reason', 'invalid_operation_id');
  end if;
  if v_capture is null or length(v_capture) = 0 then
    return jsonb_build_object('claimed', false, 'reason', 'invalid_capture_id');
  end if;

  -- Idempotent replay istog operation_id.
  select * into v_existing
  from saferpay_refund_operations
  where operation_id = v_op
  for update;

  if found then
    if v_existing.payment_intent_id is distinct from p_payment_intent_id then
      return jsonb_build_object(
        'claimed', false,
        'reason', 'operation_id_conflict',
        'row', to_jsonb(v_existing)
      );
    end if;
    if v_existing.status = 'succeeded' then
      return jsonb_build_object(
        'claimed', false,
        'reason', 'already_succeeded',
        'row', to_jsonb(v_existing)
      );
    end if;
    if v_existing.status in ('pending', 'uncertain') then
      return jsonb_build_object(
        'claimed', false,
        'reason', 'already_claimed',
        'row', to_jsonb(v_existing)
      );
    end if;
    -- failed: novi pokušaj treba NOVI operation_id (ne reuse).
    return jsonb_build_object(
      'claimed', false,
      'reason', 'operation_failed_use_new_id',
      'row', to_jsonb(v_existing)
    );
  end if;

  select * into v_intent
  from payment_intents
  where id = p_payment_intent_id
  for update;

  if not found then
    return jsonb_build_object('claimed', false, 'reason', 'payment_intent_not_found');
  end if;

  if v_intent.status is distinct from 'succeeded' then
    return jsonb_build_object(
      'claimed', false,
      'reason', 'payment_not_succeeded',
      'payment_status', v_intent.status
    );
  end if;

  select count(*)::integer into v_inflight
  from saferpay_refund_operations
  where payment_intent_id = p_payment_intent_id
    and status in ('pending', 'uncertain');

  if v_inflight > 0 then
    return jsonb_build_object(
      'claimed', false,
      'reason', 'parallel_in_flight',
      'inflight_count', v_inflight
    );
  end if;

  v_reserved := saferpay_refund_reserved_cents(p_payment_intent_id);
  v_available := v_intent.amount - v_reserved;

  if v_available <= 0 then
    return jsonb_build_object(
      'claimed', false,
      'reason', 'already_fully_refunded',
      'reserved_cents', v_reserved,
      'available_cents', 0,
      'intent_amount_cents', v_intent.amount
    );
  end if;

  if p_amount_cents > v_available then
    return jsonb_build_object(
      'claimed', false,
      'reason', 'amount_exceeded',
      'reserved_cents', v_reserved,
      'available_cents', v_available,
      'intent_amount_cents', v_intent.amount,
      'requested_cents', p_amount_cents
    );
  end if;

  insert into saferpay_refund_operations (
    operation_id,
    payment_intent_id,
    booking_id,
    amount_cents,
    currency,
    status,
    capture_id,
    saferpay_request_id,
    saferpay_retry_indicator,
    last_error,
    claimed_at,
    updated_at
  ) values (
    v_op,
    p_payment_intent_id,
    coalesce(p_booking_id, v_intent.booking_id),
    p_amount_cents,
    v_currency,
    'pending',
    v_capture,
    v_op, -- RequestId = operation_id (debug korelacija; NIJE Saferpay idempotency)
    0,
    'SAFERPAY_REFUND_CLAIM|' || to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    now(),
    now()
  )
  returning * into v_row;

  return jsonb_build_object(
    'claimed', true,
    'reason', null,
    'reserved_cents', v_reserved + p_amount_cents,
    'available_cents_after', v_available - p_amount_cents,
    'row', to_jsonb(v_row)
  );
exception
  when unique_violation then
    select * into v_existing
    from saferpay_refund_operations
    where operation_id = v_op;
    return jsonb_build_object(
      'claimed', false,
      'reason', 'already_claimed',
      'row', to_jsonb(v_existing)
    );
end;
$$;

comment on function claim_saferpay_refund_operation(uuid, integer, text, text, text, uuid) is
  'Atomski claim refunda (status=pending) prije Saferpay HTTP-a; blokira parallel in-flight i over-cap.';

revoke all on function claim_saferpay_refund_operation(uuid, integer, text, text, text, uuid)
  from public, anon, authenticated;
grant execute on function claim_saferpay_refund_operation(uuid, integer, text, text, text, uuid)
  to service_role;

-- ── pending → uncertain neposredno PRIJE HTTP-a ────────────────────
create or replace function mark_saferpay_refund_operation_http_started(
  p_operation_id text
)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_row saferpay_refund_operations%rowtype;
  v_op text := trim(p_operation_id);
begin
  if v_op is null or length(v_op) = 0 then
    return jsonb_build_object('ok', false, 'reason', 'invalid_operation_id');
  end if;

  update saferpay_refund_operations set
    status = 'uncertain',
    http_started_at = coalesce(http_started_at, now()),
    last_error = 'SAFERPAY_REFUND_HTTP_STARTED|' ||
      to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    updated_at = now()
  where operation_id = v_op
    and status = 'pending'
  returning * into v_row;

  if found then
    return jsonb_build_object('ok', true, 'reason', null, 'row', to_jsonb(v_row));
  end if;

  select * into v_row from saferpay_refund_operations where operation_id = v_op;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if v_row.status = 'uncertain' then
    return jsonb_build_object('ok', true, 'reason', 'noop', 'row', to_jsonb(v_row));
  end if;
  return jsonb_build_object('ok', false, 'reason', 'illegal_transition', 'row', to_jsonb(v_row));
end;
$$;

comment on function mark_saferpay_refund_operation_http_started(text) is
  'pending→uncertain neposredno prije Saferpay Refund HTTP poziva.';

revoke all on function mark_saferpay_refund_operation_http_started(text)
  from public, anon, authenticated;
grant execute on function mark_saferpay_refund_operation_http_started(text)
  to service_role;

-- ── Uspjeh: uncertain/pending → succeeded + payment_transactions ───
create or replace function complete_saferpay_refund_operation(
  p_operation_id text,
  p_provider_refund_id text,
  p_provider_refund_status text default null,
  p_metadata jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_row saferpay_refund_operations%rowtype;
  v_op text := trim(p_operation_id);
  v_provider text := trim(p_provider_refund_id);
  v_tx payment_transactions%rowtype;
begin
  if v_op is null or length(v_op) = 0 then
    return jsonb_build_object('ok', false, 'reason', 'invalid_operation_id');
  end if;
  if v_provider is null or length(v_provider) = 0 then
    return jsonb_build_object('ok', false, 'reason', 'invalid_provider_refund_id');
  end if;

  select * into v_row
  from saferpay_refund_operations
  where operation_id = v_op
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  if v_row.status = 'succeeded' then
    if v_row.provider_refund_id is not distinct from v_provider then
      return jsonb_build_object('ok', true, 'reason', 'noop', 'row', to_jsonb(v_row));
    end if;
    return jsonb_build_object('ok', false, 'reason', 'terminal_status', 'row', to_jsonb(v_row));
  end if;

  if v_row.status = 'failed' then
    return jsonb_build_object('ok', false, 'reason', 'terminal_status', 'row', to_jsonb(v_row));
  end if;

  if v_row.status not in ('pending', 'uncertain') then
    return jsonb_build_object('ok', false, 'reason', 'illegal_transition', 'row', to_jsonb(v_row));
  end if;

  update saferpay_refund_operations set
    status = 'succeeded',
    provider_refund_id = v_provider,
    provider_refund_status = coalesce(nullif(trim(p_provider_refund_status), ''), provider_refund_status),
    metadata = coalesce(metadata, '{}'::jsonb) || coalesce(p_metadata, '{}'::jsonb),
    last_error = null,
    completed_at = now(),
    updated_at = now()
  where operation_id = v_op
  returning * into v_row;

  -- Atomski lokalni upis transakcije (izbjegava Saferpay OK + DB miss).
  insert into payment_transactions (
    payment_intent_id,
    provider_transaction_id,
    type,
    amount,
    currency,
    status,
    metadata
  ) values (
    v_row.payment_intent_id,
    v_provider,
    'refund',
    v_row.amount_cents,
    v_row.currency,
    'succeeded',
    jsonb_build_object(
      'saferpay_refund_id', v_provider,
      'saferpay_refund_status', coalesce(v_row.provider_refund_status, 'CAPTURED'),
      'saferpay_refund_operation_id', v_row.operation_id
    ) || coalesce(p_metadata, '{}'::jsonb)
  )
  on conflict (provider_transaction_id) do update set
    status = excluded.status,
    metadata = payment_transactions.metadata || excluded.metadata
  returning * into v_tx;

  return jsonb_build_object(
    'ok', true,
    'reason', null,
    'row', to_jsonb(v_row),
    'transaction', to_jsonb(v_tx)
  );
end;
$$;

comment on function complete_saferpay_refund_operation(text, text, text, jsonb) is
  'uncertain/pending→succeeded + insert payment_transactions u istoj transakciji.';

revoke all on function complete_saferpay_refund_operation(text, text, text, jsonb)
  from public, anon, authenticated;
grant execute on function complete_saferpay_refund_operation(text, text, text, jsonb)
  to service_role;

-- ── Jasni fail PRIJE pouzdanog Saferpay efekta ─────────────────────
create or replace function fail_saferpay_refund_operation(
  p_operation_id text,
  p_last_error text,
  p_allow_from_uncertain boolean default false
)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_row saferpay_refund_operations%rowtype;
  v_op text := trim(p_operation_id);
begin
  if v_op is null or length(v_op) = 0 then
    return jsonb_build_object('ok', false, 'reason', 'invalid_operation_id');
  end if;

  select * into v_row
  from saferpay_refund_operations
  where operation_id = v_op
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  if v_row.status = 'failed' then
    return jsonb_build_object('ok', true, 'reason', 'noop', 'row', to_jsonb(v_row));
  end if;

  if v_row.status = 'succeeded' then
    return jsonb_build_object('ok', false, 'reason', 'terminal_status', 'row', to_jsonb(v_row));
  end if;

  if v_row.status = 'uncertain' and not coalesce(p_allow_from_uncertain, false) then
    -- Timeout / nejasan odgovor: ostaje uncertain; bez auto-fail (cap ostaje rezerviran).
    return jsonb_build_object('ok', false, 'reason', 'uncertain_requires_reconcile', 'row', to_jsonb(v_row));
  end if;

  if v_row.status not in ('pending', 'uncertain') then
    return jsonb_build_object('ok', false, 'reason', 'illegal_transition', 'row', to_jsonb(v_row));
  end if;

  update saferpay_refund_operations set
    status = 'failed',
    last_error = coalesce(nullif(trim(p_last_error), ''), last_error),
    completed_at = now(),
    updated_at = now()
  where operation_id = v_op
  returning * into v_row;

  return jsonb_build_object('ok', true, 'reason', null, 'row', to_jsonb(v_row));
end;
$$;

comment on function fail_saferpay_refund_operation(text, text, boolean) is
  'pending→failed slobodno; uncertain→failed samo uz allow (jasni DO_NOT_RETRY / ručni reconcile).';

revoke all on function fail_saferpay_refund_operation(text, text, boolean)
  from public, anon, authenticated;
grant execute on function fail_saferpay_refund_operation(text, text, boolean)
  to service_role;

-- Zabilježi provider id dok je uncertain (timeout nakon potencijalnog uspjeha).
create or replace function annotate_saferpay_refund_operation_uncertain(
  p_operation_id text,
  p_last_error text,
  p_provider_refund_id text default null,
  p_provider_refund_status text default null,
  p_metadata jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_row saferpay_refund_operations%rowtype;
  v_op text := trim(p_operation_id);
begin
  if v_op is null or length(v_op) = 0 then
    return jsonb_build_object('ok', false, 'reason', 'invalid_operation_id');
  end if;

  update saferpay_refund_operations set
    status = 'uncertain',
    provider_refund_id = coalesce(nullif(trim(p_provider_refund_id), ''), provider_refund_id),
    provider_refund_status = coalesce(nullif(trim(p_provider_refund_status), ''), provider_refund_status),
    last_error = coalesce(nullif(trim(p_last_error), ''), last_error),
    metadata = coalesce(metadata, '{}'::jsonb) || coalesce(p_metadata, '{}'::jsonb),
    http_started_at = coalesce(http_started_at, now()),
    updated_at = now()
  where operation_id = v_op
    and status in ('pending', 'uncertain')
  returning * into v_row;

  if found then
    return jsonb_build_object('ok', true, 'reason', null, 'row', to_jsonb(v_row));
  end if;

  select * into v_row from saferpay_refund_operations where operation_id = v_op;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  return jsonb_build_object('ok', false, 'reason', 'illegal_transition', 'row', to_jsonb(v_row));
end;
$$;

revoke all on function annotate_saferpay_refund_operation_uncertain(text, text, text, text, jsonb)
  from public, anon, authenticated;
grant execute on function annotate_saferpay_refund_operation_uncertain(text, text, text, text, jsonb)
  to service_role;

-- ── Ručni reconcile ────────────────────────────────────────────────
create or replace function reconcile_saferpay_refund_operation_manual(
  p_operation_id text,
  p_to_status text,
  p_confirm_token text,
  p_audit_note text,
  p_provider_refund_id text default null,
  p_provider_refund_status text default null
)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_row saferpay_refund_operations%rowtype;
  v_op text := trim(p_operation_id);
  v_audit text;
  v_complete jsonb;
begin
  if p_confirm_token is distinct from 'I_CONFIRM_SAFERPAY_REFUND_STATE' then
    return jsonb_build_object('ok', false, 'reason', 'missing_confirm_token');
  end if;
  if p_to_status not in ('succeeded', 'failed') then
    return jsonb_build_object('ok', false, 'reason', 'invalid_reconcile_status');
  end if;
  if p_audit_note is null or length(trim(p_audit_note)) < 8 then
    return jsonb_build_object('ok', false, 'reason', 'audit_required');
  end if;

  select * into v_row
  from saferpay_refund_operations
  where operation_id = v_op
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  if v_row.status not in ('uncertain', 'pending') then
    return jsonb_build_object(
      'ok', false,
      'reason', 'reconcile_not_allowed_from_status',
      'row', to_jsonb(v_row)
    );
  end if;

  v_audit := 'MANUAL_RECONCILE|' ||
    to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') ||
    '|' || trim(p_audit_note);

  if p_to_status = 'failed' then
    update saferpay_refund_operations set
      status = 'failed',
      reconcile_audit = v_audit,
      last_error = v_audit,
      completed_at = now(),
      updated_at = now()
    where operation_id = v_op
    returning * into v_row;
    return jsonb_build_object('ok', true, 'reason', null, 'row', to_jsonb(v_row));
  end if;

  -- succeeded via complete (uključuje payment_transactions)
  update saferpay_refund_operations set
    reconcile_audit = v_audit,
    updated_at = now()
  where operation_id = v_op;

  v_complete := complete_saferpay_refund_operation(
    v_op,
    coalesce(nullif(trim(p_provider_refund_id), ''), v_row.provider_refund_id, 'manual_' || v_op),
    coalesce(nullif(trim(p_provider_refund_status), ''), v_row.provider_refund_status, 'RECONCILED'),
    jsonb_build_object('reconcile_audit', v_audit)
  );

  return v_complete;
end;
$$;

comment on function reconcile_saferpay_refund_operation_manual(text, text, text, text, text, text) is
  'Ručni reconcile uncertain/pending → succeeded|failed uz token i audit; bez novog Saferpay Refund HTTP-a.';

revoke all on function reconcile_saferpay_refund_operation_manual(text, text, text, text, text, text)
  from public, anon, authenticated;
grant execute on function reconcile_saferpay_refund_operation_manual(text, text, text, text, text, text)
  to service_role;

-- === postflight ===
do $$
begin
  if to_regclass('public.saferpay_refund_operations') is null then
    raise exception 'ABORT postflight: tablica nije kreirana';
  end if;
  if to_regprocedure(
    'public.claim_saferpay_refund_operation(uuid,integer,text,text,text,uuid)'
  ) is null then
    raise exception 'ABORT postflight: claim RPC nije kreiran';
  end if;
  if not exists (
    select 1 from pg_class
    where oid = 'public.saferpay_refund_operations'::regclass
      and relrowsecurity = true
  ) then
    raise exception 'ABORT postflight: RLS nije uključen';
  end if;
end $$;

commit;

-- Nakon Run: pokreni 024_saferpay_refund_claim_verify_readonly.sql
