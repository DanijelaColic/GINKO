-- =============================================================================
-- KOPIRAJ CIJELI OVAJ FILE u Supabase SQL Editor → Run
-- Worktree: Ginko-payment-sync · migracija 022 (jedna transakcija)
-- Preduvjet: 018 (myrent_payment_sync) već primijenjena
-- Ne mijenja bookings podatke, env, Vercel niti šalje MyRent zahtjeve.
-- Prije/poslije: pokreni 022_..._verify_readonly.sql (zasebno, read-only).
-- =============================================================================

begin;

-- === preflight: 018 objekti ===
do $$
begin
  if to_regclass('public.myrent_payment_sync') is null then
    raise exception 'ABORT: myrent_payment_sync ne postoji (018 nije primijenjena)';
  end if;
  if to_regprocedure(
    'public.acquire_myrent_payment_sync_lock(uuid,text,integer,numeric,integer)'
  ) is null then
    raise exception 'ABORT: acquire_myrent_payment_sync_lock ne postoji';
  end if;
end $$;

-- === preflight: 022 još nije primijenjena ===
do $$
begin
  if to_regclass('public.myrent_payment_refund_sync') is not null then
    raise exception 'ABORT: myrent_payment_refund_sync već postoji';
  end if;
  if to_regprocedure(
    'public.claim_myrent_payment_sync_attempt(uuid,text,integer,numeric,text)'
  ) is not null then
    raise exception 'ABORT: claim_myrent_payment_sync_attempt već postoji';
  end if;
  if to_regprocedure(
    'public.transition_myrent_payment_sync_status(uuid,text,text,integer,numeric,text,boolean,text)'
  ) is not null then
    raise exception 'ABORT: transition_myrent_payment_sync_status već postoji';
  end if;
end $$;

-- === tijelo migracije 022 (inline) ===

-- Atomski one-shot claim, kontrolirane statusne tranzicije, refund ledger.
-- Pokreni RUČNO u Supabase SQL Editoru (ne automatski iz agenta).
-- Pretpostavlja da je 018 (myrent_payment_sync) već primijenjena.
-- Ne mijenja bookings / payments / Vercel env. Ne mijenja 018 datoteku.

-- ── Deposit ledger hardening (018 tablica) ───────────────────────────────
alter table myrent_payment_sync
  add column if not exists myrent_payment_confirmed boolean not null default false;

alter table myrent_payment_sync
  add column if not exists reconcile_audit text;

alter table myrent_payment_sync
  drop constraint if exists myrent_payment_sync_amount_positive;
alter table myrent_payment_sync
  add constraint myrent_payment_sync_amount_positive check (amount > 0);

alter table myrent_payment_sync
  drop constraint if exists myrent_payment_sync_method_positive;
alter table myrent_payment_sync
  add constraint myrent_payment_sync_method_positive check (payment_method_id > 0);

alter table myrent_payment_sync
  drop constraint if exists myrent_payment_sync_rent_id_nonempty;
alter table myrent_payment_sync
  add constraint myrent_payment_sync_rent_id_nonempty
    check (length(trim(myrent_rent_id)) > 0);

comment on column myrent_payment_sync.myrent_payment_confirmed is
  'true samo uz pouzdan dokaz da je uplata u MyRent Payments (live_ok ili ručni reconcile s potvrdom).';

-- ── Controlled deposit status transition ───────────────────────────────
-- Ne dopušta demociju uncertain/live_ok/skipped_already_paid → pending/failed/skipped_disabled.
create or replace function transition_myrent_payment_sync_status(
  p_booking_id uuid,
  p_to_status text,
  p_myrent_rent_id text,
  p_payment_method_id integer,
  p_amount numeric,
  p_last_error text default null,
  p_myrent_payment_confirmed boolean default null,
  p_reconcile_audit text default null
)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_row myrent_payment_sync%rowtype;
  v_from text;
  v_allowed boolean := false;
  v_confirmed boolean;
begin
  if p_amount is null or p_amount <= 0 then
    return jsonb_build_object('ok', false, 'reason', 'invalid_amount');
  end if;
  if p_payment_method_id is null or p_payment_method_id <= 0 then
    return jsonb_build_object('ok', false, 'reason', 'invalid_method_id');
  end if;
  if p_myrent_rent_id is null or length(trim(p_myrent_rent_id)) = 0 then
    return jsonb_build_object('ok', false, 'reason', 'invalid_rent_id');
  end if;

  select * into v_row
  from myrent_payment_sync
  where booking_id = p_booking_id
  for update;

  if not found then
    if p_to_status in (
      'pending', 'skipped_disabled', 'failed', 'skipped_duplicate', 'uncertain',
      'live_ok', 'skipped_already_paid'
    ) then
      insert into myrent_payment_sync (
        booking_id, status, myrent_rent_id, payment_method_id, amount,
        last_error, attempt_count, sync_lock_until, last_attempted_at,
        myrent_payment_confirmed, reconcile_audit, updated_at
      ) values (
        p_booking_id, p_to_status, trim(p_myrent_rent_id), p_payment_method_id, p_amount,
        p_last_error, 1, null, now(),
        coalesce(
          p_myrent_payment_confirmed,
          p_to_status in ('live_ok', 'skipped_already_paid')
        ),
        p_reconcile_audit, now()
      )
      returning * into v_row;
      return jsonb_build_object('ok', true, 'reason', null, 'row', to_jsonb(v_row));
    end if;
    return jsonb_build_object('ok', false, 'reason', 'missing_row');
  end if;

  v_from := v_row.status;

  if v_from = p_to_status then
    update myrent_payment_sync set
      myrent_rent_id = trim(p_myrent_rent_id),
      payment_method_id = p_payment_method_id,
      amount = p_amount,
      last_error = p_last_error,
      last_attempted_at = now(),
      sync_lock_until = null,
      myrent_payment_confirmed = coalesce(
        p_myrent_payment_confirmed, myrent_payment_confirmed
      ),
      reconcile_audit = coalesce(p_reconcile_audit, reconcile_audit),
      updated_at = now()
    where booking_id = p_booking_id
    returning * into v_row;
    return jsonb_build_object('ok', true, 'reason', 'noop', 'row', to_jsonb(v_row));
  end if;

  -- Terminal: live_ok / skipped_already_paid — samo noop ili potvrda polja, ne democija.
  if v_from in ('live_ok', 'skipped_already_paid') then
    return jsonb_build_object(
      'ok', false,
      'reason', 'terminal_status',
      'row', to_jsonb(v_row)
    );
  end if;

  -- uncertain: samo → live_ok (ili ostaje uncertain s update error teksta).
  if v_from = 'uncertain' then
    if p_to_status = 'live_ok' then
      v_allowed := true;
      v_confirmed := coalesce(p_myrent_payment_confirmed, true);
    elsif p_to_status = 'uncertain' then
      v_allowed := true;
      v_confirmed := coalesce(p_myrent_payment_confirmed, v_row.myrent_payment_confirmed);
    elsif p_to_status = 'skipped_already_paid' and p_reconcile_audit is not null then
      -- Ručni reconcile s auditom — bez novog POST-a (claim i dalje blokiran).
      v_allowed := true;
      v_confirmed := coalesce(p_myrent_payment_confirmed, false);
    else
      return jsonb_build_object(
        'ok', false,
        'reason', 'illegal_transition_from_uncertain',
        'row', to_jsonb(v_row)
      );
    end if;
  else
    -- pending / failed / skipped_disabled / skipped_duplicate
    if p_to_status in (
      'pending', 'failed', 'skipped_disabled', 'skipped_duplicate',
      'uncertain', 'live_ok', 'skipped_already_paid'
    ) then
      v_allowed := true;
      v_confirmed := coalesce(p_myrent_payment_confirmed, v_row.myrent_payment_confirmed);
    end if;
  end if;

  if not v_allowed then
    return jsonb_build_object(
      'ok', false,
      'reason', 'illegal_transition',
      'row', to_jsonb(v_row)
    );
  end if;

  update myrent_payment_sync set
    status = p_to_status,
    myrent_rent_id = trim(p_myrent_rent_id),
    payment_method_id = p_payment_method_id,
    amount = p_amount,
    last_error = p_last_error,
    attempt_count = attempt_count + case when p_to_status = v_from then 0 else 0 end,
    last_attempted_at = now(),
    sync_lock_until = null,
    myrent_payment_confirmed = v_confirmed,
    reconcile_audit = coalesce(p_reconcile_audit, reconcile_audit),
    updated_at = now()
  where booking_id = p_booking_id
  returning * into v_row;

  return jsonb_build_object('ok', true, 'reason', null, 'row', to_jsonb(v_row));
end;
$$;

comment on function transition_myrent_payment_sync_status(
  uuid, text, text, integer, numeric, text, boolean, text
) is
  'Kontrolirane statusne tranzicije deposit ledgera; zabranjuje demociju uncertain/live_ok.';

revoke all on function transition_myrent_payment_sync_status(
  uuid, text, text, integer, numeric, text, boolean, text
) from public, anon, authenticated;
grant execute on function transition_myrent_payment_sync_status(
  uuid, text, text, integer, numeric, text, boolean, text
) to service_role;

-- Ručni reconcile: uncertain → live_ok ili skipped_already_paid uz audit; bez otključavanja POST-a.
create or replace function reconcile_myrent_payment_sync_manual(
  p_booking_id uuid,
  p_to_status text,
  p_confirm_token text,
  p_audit_note text,
  p_myrent_payment_confirmed boolean default true
)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_row myrent_payment_sync%rowtype;
  v_audit text;
begin
  if p_confirm_token is distinct from 'I_CONFIRM_MYRENT_PAYMENT_STATE' then
    return jsonb_build_object('ok', false, 'reason', 'missing_confirm_token');
  end if;
  if p_to_status not in ('live_ok', 'skipped_already_paid') then
    return jsonb_build_object('ok', false, 'reason', 'invalid_reconcile_status');
  end if;
  if p_audit_note is null or length(trim(p_audit_note)) < 8 then
    return jsonb_build_object('ok', false, 'reason', 'audit_required');
  end if;

  select * into v_row
  from myrent_payment_sync
  where booking_id = p_booking_id
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'reason', 'missing_row');
  end if;

  if v_row.status is distinct from 'uncertain'
     and v_row.status is distinct from 'failed'
     and v_row.status is distinct from 'pending' then
    return jsonb_build_object(
      'ok', false,
      'reason', 'reconcile_not_allowed_from_status',
      'row', to_jsonb(v_row)
    );
  end if;

  v_audit := 'MANUAL_RECONCILE|' || to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
    || '|' || trim(p_audit_note);

  update myrent_payment_sync set
    status = p_to_status,
    myrent_payment_confirmed = p_myrent_payment_confirmed,
    reconcile_audit = v_audit,
    last_error = v_audit,
    last_attempted_at = now(),
    sync_lock_until = null,
    updated_at = now()
  where booking_id = p_booking_id
  returning * into v_row;

  return jsonb_build_object('ok', true, 'reason', null, 'row', to_jsonb(v_row));
end;
$$;

comment on function reconcile_myrent_payment_sync_manual(uuid, text, text, text, boolean) is
  'Ručni reconcile uz eksplicitni token i audit; ne omogućuje novi payment_add POST.';

revoke all on function reconcile_myrent_payment_sync_manual(uuid, text, text, text, boolean)
  from public, anon, authenticated;
grant execute on function reconcile_myrent_payment_sync_manual(uuid, text, text, text, boolean)
  to service_role;

-- One-shot claim PRIJE HTTP-a.
create or replace function claim_myrent_payment_sync_attempt(
  p_booking_id uuid,
  p_myrent_rent_id text,
  p_payment_method_id integer,
  p_amount numeric,
  p_claim_error text default null
)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_row myrent_payment_sync%rowtype;
  v_claim text := coalesce(
    nullif(trim(p_claim_error), ''),
    'MYRENT_PAYMENT_ONE_SHOT_CLAIM|' ||
      to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') ||
      '|' || p_booking_id::text
  );
begin
  if p_amount is null or p_amount <= 0 then
    return jsonb_build_object('claimed', false, 'reason', 'invalid_amount', 'row', null);
  end if;
  if p_payment_method_id is null or p_payment_method_id <= 0 then
    return jsonb_build_object('claimed', false, 'reason', 'invalid_method_id', 'row', null);
  end if;
  if p_myrent_rent_id is null or length(trim(p_myrent_rent_id)) = 0 then
    return jsonb_build_object('claimed', false, 'reason', 'invalid_rent_id', 'row', null);
  end if;

  insert into myrent_payment_sync (
    booking_id, status, myrent_rent_id, payment_method_id, amount,
    last_error, attempt_count, sync_lock_until, last_attempted_at,
    myrent_payment_confirmed, updated_at
  ) values (
    p_booking_id, 'uncertain', trim(p_myrent_rent_id), p_payment_method_id, p_amount,
    v_claim, 1, null, now(), false, now()
  )
  on conflict (booking_id) do update set
    status = 'uncertain',
    myrent_rent_id = excluded.myrent_rent_id,
    payment_method_id = excluded.payment_method_id,
    amount = excluded.amount,
    last_error = excluded.last_error,
    attempt_count = myrent_payment_sync.attempt_count + 1,
    sync_lock_until = null,
    last_attempted_at = now(),
    updated_at = now()
  where
    myrent_payment_sync.status is distinct from 'uncertain'
    and myrent_payment_sync.status is distinct from 'live_ok'
    and myrent_payment_sync.status is distinct from 'skipped_already_paid'
  returning * into v_row;

  if found then
    return jsonb_build_object('claimed', true, 'reason', null, 'row', to_jsonb(v_row));
  end if;

  select * into v_row from myrent_payment_sync where booking_id = p_booking_id;

  if not found then
    return jsonb_build_object('claimed', false, 'reason', 'error', 'row', null);
  end if;

  if v_row.status in ('live_ok', 'skipped_already_paid') then
    return jsonb_build_object('claimed', false, 'reason', 'already_synced', 'row', to_jsonb(v_row));
  end if;

  if v_row.status = 'uncertain' then
    return jsonb_build_object('claimed', false, 'reason', 'already_claimed', 'row', to_jsonb(v_row));
  end if;

  return jsonb_build_object('claimed', false, 'reason', 'error', 'row', to_jsonb(v_row));
end;
$$;

comment on function claim_myrent_payment_sync_attempt(uuid, text, integer, numeric, text) is
  'Atomski one-shot claim za payment_add: status=uncertain prije HTTP-a.';

revoke all on function claim_myrent_payment_sync_attempt(uuid, text, integer, numeric, text)
  from public, anon, authenticated;
grant execute on function claim_myrent_payment_sync_attempt(uuid, text, integer, numeric, text)
  to service_role;

-- ── Refund ledger ───────────────────────────────────────────────────
create table if not exists myrent_payment_refund_sync (
  id                    uuid primary key default gen_random_uuid(),
  booking_id            uuid not null references bookings(id) on delete cascade,
  provider_refund_id    text not null,
  status                text not null default 'pending'
    check (status in (
      'pending',
      'live_ok',
      'skipped_disabled',
      'skipped_duplicate',
      'uncertain',
      'failed'
    )),
  myrent_rent_id        text not null,
  payment_method_id     integer not null,
  amount                numeric(10, 2) not null,
  direction             integer not null default 0
    check (direction = 0),
  currency_id           integer not null default 2,
  last_error            text,
  attempt_count         integer not null default 0,
  last_attempted_at     timestamptz,
  saferpay_ok           boolean not null default true,
  reconcile_audit       text,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  constraint myrent_payment_refund_sync_provider_unique unique (provider_refund_id),
  constraint myrent_payment_refund_sync_amount_positive check (amount > 0),
  constraint myrent_payment_refund_sync_method_positive check (payment_method_id > 0),
  constraint myrent_payment_refund_sync_rent_id_nonempty
    check (length(trim(myrent_rent_id)) > 0),
  constraint myrent_payment_refund_sync_provider_nonempty
    check (length(trim(provider_refund_id)) > 0)
);

create index if not exists myrent_payment_refund_sync_booking_idx
  on myrent_payment_refund_sync (booking_id);

create index if not exists myrent_payment_refund_sync_attention_idx
  on myrent_payment_refund_sync (status)
  where status in ('uncertain', 'failed', 'skipped_disabled');

comment on table myrent_payment_refund_sync is
  'Evidencija Ginko→MyRent payment_add direction=0. Idempotency=provider_refund_id. uncertain/live_ok ulaze u cap.';

alter table myrent_payment_refund_sync enable row level security;

create or replace function transition_myrent_payment_refund_sync_status(
  p_provider_refund_id text,
  p_to_status text,
  p_booking_id uuid,
  p_myrent_rent_id text,
  p_payment_method_id integer,
  p_amount numeric,
  p_last_error text default null,
  p_saferpay_ok boolean default true,
  p_reconcile_audit text default null,
  p_currency_id integer default 2
)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_row myrent_payment_refund_sync%rowtype;
  v_from text;
begin
  if p_amount is null or p_amount <= 0 then
    return jsonb_build_object('ok', false, 'reason', 'invalid_amount');
  end if;
  if p_provider_refund_id is null or length(trim(p_provider_refund_id)) = 0 then
    return jsonb_build_object('ok', false, 'reason', 'invalid_provider_refund_id');
  end if;

  select * into v_row
  from myrent_payment_refund_sync
  where provider_refund_id = trim(p_provider_refund_id)
  for update;

  if not found then
    insert into myrent_payment_refund_sync (
      booking_id, provider_refund_id, status, myrent_rent_id, payment_method_id,
      amount, direction, currency_id, last_error, attempt_count,
      saferpay_ok, reconcile_audit, last_attempted_at, updated_at
    ) values (
      p_booking_id, trim(p_provider_refund_id), p_to_status, trim(p_myrent_rent_id),
      p_payment_method_id, p_amount, 0, coalesce(p_currency_id, 2), p_last_error, 1,
      coalesce(p_saferpay_ok, true), p_reconcile_audit, now(), now()
    )
    returning * into v_row;
    return jsonb_build_object('ok', true, 'reason', null, 'row', to_jsonb(v_row));
  end if;

  v_from := v_row.status;
  if v_from = 'live_ok' and p_to_status is distinct from 'live_ok' then
    return jsonb_build_object('ok', false, 'reason', 'terminal_status', 'row', to_jsonb(v_row));
  end if;
  if v_from = 'uncertain' and p_to_status not in ('uncertain', 'live_ok') then
    return jsonb_build_object(
      'ok', false,
      'reason', 'illegal_transition_from_uncertain',
      'row', to_jsonb(v_row)
    );
  end if;

  update myrent_payment_refund_sync set
    status = p_to_status,
    booking_id = p_booking_id,
    myrent_rent_id = trim(p_myrent_rent_id),
    payment_method_id = p_payment_method_id,
    amount = p_amount,
    currency_id = coalesce(p_currency_id, currency_id),
    last_error = p_last_error,
    saferpay_ok = coalesce(p_saferpay_ok, saferpay_ok),
    reconcile_audit = coalesce(p_reconcile_audit, reconcile_audit),
    last_attempted_at = now(),
    updated_at = now()
  where provider_refund_id = trim(p_provider_refund_id)
  returning * into v_row;

  return jsonb_build_object('ok', true, 'reason', null, 'row', to_jsonb(v_row));
end;
$$;

revoke all on function transition_myrent_payment_refund_sync_status(
  text, text, uuid, text, integer, numeric, text, boolean, text, integer
) from public, anon, authenticated;
grant execute on function transition_myrent_payment_refund_sync_status(
  text, text, uuid, text, integer, numeric, text, boolean, text, integer
) to service_role;

-- Atomski refund claim: zahtijeva potvrđenu depozitnu uplatu + cap (live_ok+uncertain).
create or replace function claim_myrent_payment_refund_sync_attempt(
  p_booking_id uuid,
  p_provider_refund_id text,
  p_myrent_rent_id text,
  p_payment_method_id integer,
  p_amount numeric,
  p_claim_error text default null,
  p_currency_id integer default 2
)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_dep myrent_payment_sync%rowtype;
  v_row myrent_payment_refund_sync%rowtype;
  v_reserved numeric(12, 2);
  v_claim text := coalesce(
    nullif(trim(p_claim_error), ''),
    'MYRENT_PAYMENT_REFUND_ONE_SHOT_CLAIM|' ||
      to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') ||
      '|' || trim(p_provider_refund_id)
  );
begin
  if p_amount is null or p_amount <= 0 then
    return jsonb_build_object('claimed', false, 'reason', 'invalid_amount', 'row', null);
  end if;
  if p_provider_refund_id is null or length(trim(p_provider_refund_id)) = 0 then
    return jsonb_build_object('claimed', false, 'reason', 'invalid_provider_refund_id', 'row', null);
  end if;
  if p_myrent_rent_id is null or length(trim(p_myrent_rent_id)) = 0 then
    return jsonb_build_object('claimed', false, 'reason', 'invalid_rent_id', 'row', null);
  end if;
  if p_payment_method_id is null or p_payment_method_id <= 0 then
    return jsonb_build_object('claimed', false, 'reason', 'invalid_method_id', 'row', null);
  end if;

  -- Lock deposit row first (ordering avoids deadlocks with refund inserts).
  select * into v_dep
  from myrent_payment_sync
  where booking_id = p_booking_id
  for update;

  if not found then
    return jsonb_build_object('claimed', false, 'reason', 'deposit_not_recorded', 'row', null);
  end if;

  if v_dep.myrent_payment_confirmed is not true then
    return jsonb_build_object(
      'claimed', false,
      'reason', 'deposit_not_confirmed_in_myrent',
      'row', null
    );
  end if;

  if v_dep.status not in ('live_ok', 'skipped_already_paid') then
    return jsonb_build_object(
      'claimed', false,
      'reason', 'deposit_not_confirmed_in_myrent',
      'row', null
    );
  end if;

  if trim(v_dep.myrent_rent_id) is distinct from trim(p_myrent_rent_id) then
    return jsonb_build_object('claimed', false, 'reason', 'rent_id_mismatch', 'row', null);
  end if;

  if v_dep.currency_id is distinct from coalesce(p_currency_id, 2) then
    return jsonb_build_object('claimed', false, 'reason', 'currency_mismatch', 'row', null);
  end if;

  select coalesce(sum(amount), 0) into v_reserved
  from myrent_payment_refund_sync
  where booking_id = p_booking_id
    and provider_refund_id is distinct from trim(p_provider_refund_id)
    and status in ('live_ok', 'uncertain', 'pending');

  if v_reserved + p_amount > v_dep.amount then
    return jsonb_build_object(
      'claimed', false,
      'reason', 'refund_exceeds_deposit',
      'row', null
    );
  end if;

  insert into myrent_payment_refund_sync (
    booking_id, provider_refund_id, status, myrent_rent_id, payment_method_id,
    amount, direction, currency_id, last_error, attempt_count,
    saferpay_ok, last_attempted_at, updated_at
  ) values (
    p_booking_id, trim(p_provider_refund_id), 'uncertain', trim(p_myrent_rent_id),
    p_payment_method_id, p_amount, 0, coalesce(p_currency_id, 2), v_claim, 1,
    true, now(), now()
  )
  on conflict (provider_refund_id) do update set
    status = 'uncertain',
    myrent_rent_id = excluded.myrent_rent_id,
    payment_method_id = excluded.payment_method_id,
    amount = excluded.amount,
    last_error = excluded.last_error,
    attempt_count = myrent_payment_refund_sync.attempt_count + 1,
    last_attempted_at = now(),
    updated_at = now()
  where
    myrent_payment_refund_sync.status is distinct from 'uncertain'
    and myrent_payment_refund_sync.status is distinct from 'live_ok'
  returning * into v_row;

  if found then
    return jsonb_build_object('claimed', true, 'reason', null, 'row', to_jsonb(v_row));
  end if;

  select * into v_row
  from myrent_payment_refund_sync
  where provider_refund_id = trim(p_provider_refund_id);

  if not found then
    return jsonb_build_object('claimed', false, 'reason', 'error', 'row', null);
  end if;

  if v_row.status = 'live_ok' then
    return jsonb_build_object('claimed', false, 'reason', 'already_synced', 'row', to_jsonb(v_row));
  end if;

  if v_row.status = 'uncertain' then
    return jsonb_build_object('claimed', false, 'reason', 'already_claimed', 'row', to_jsonb(v_row));
  end if;

  return jsonb_build_object('claimed', false, 'reason', 'error', 'row', to_jsonb(v_row));
end;
$$;

comment on function claim_myrent_payment_refund_sync_attempt(
  uuid, text, text, integer, numeric, text, integer
) is
  'Atomski refund claim uz potvrđenu depozitnu uplatu i cap (uključujući uncertain).';

revoke all on function claim_myrent_payment_refund_sync_attempt(
  uuid, text, text, integer, numeric, text, integer
) from public, anon, authenticated;
grant execute on function claim_myrent_payment_refund_sync_attempt(
  uuid, text, text, integer, numeric, text, integer
) to service_role;

-- Eksplicitni revoke tablica (018 pattern + 020-style hardening)
revoke all on table public.myrent_payment_sync from public, anon, authenticated;
revoke all on table public.myrent_payment_refund_sync from public, anon, authenticated;
grant all on table public.myrent_payment_sync to service_role;
grant all on table public.myrent_payment_refund_sync to service_role;

revoke all on function public.acquire_myrent_payment_sync_lock(uuid, text, integer, numeric, integer)
  from public, anon, authenticated;
grant execute on function public.acquire_myrent_payment_sync_lock(uuid, text, integer, numeric, integer)
  to service_role;

-- === hardening grantova (idempotentno) ===
revoke all on table public.myrent_payment_sync from public, anon, authenticated;
revoke all on table public.myrent_payment_refund_sync from public, anon, authenticated;
grant all on table public.myrent_payment_sync to service_role;
grant all on table public.myrent_payment_refund_sync to service_role;

revoke all on function public.transition_myrent_payment_sync_status(
  uuid, text, text, integer, numeric, text, boolean, text
) from public, anon, authenticated;
grant execute on function public.transition_myrent_payment_sync_status(
  uuid, text, text, integer, numeric, text, boolean, text
) to service_role;

revoke all on function public.reconcile_myrent_payment_sync_manual(
  uuid, text, text, text, boolean
) from public, anon, authenticated;
grant execute on function public.reconcile_myrent_payment_sync_manual(
  uuid, text, text, text, boolean
) to service_role;

revoke all on function public.claim_myrent_payment_sync_attempt(
  uuid, text, integer, numeric, text
) from public, anon, authenticated;
grant execute on function public.claim_myrent_payment_sync_attempt(
  uuid, text, integer, numeric, text
) to service_role;

revoke all on function public.transition_myrent_payment_refund_sync_status(
  text, text, uuid, text, integer, numeric, text, boolean, text, integer
) from public, anon, authenticated;
grant execute on function public.transition_myrent_payment_refund_sync_status(
  text, text, uuid, text, integer, numeric, text, boolean, text, integer
) to service_role;

revoke all on function public.claim_myrent_payment_refund_sync_attempt(
  uuid, text, text, integer, numeric, text, integer
) from public, anon, authenticated;
grant execute on function public.claim_myrent_payment_refund_sync_attempt(
  uuid, text, text, integer, numeric, text, integer
) to service_role;

revoke all on function public.acquire_myrent_payment_sync_lock(
  uuid, text, integer, numeric, integer
) from public, anon, authenticated;
grant execute on function public.acquire_myrent_payment_sync_lock(
  uuid, text, integer, numeric, integer
) to service_role;

commit;
