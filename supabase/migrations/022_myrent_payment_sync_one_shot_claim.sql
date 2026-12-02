-- Atomski one-shot claim za MyRent payment_add (depozit) + refund ledger.
-- Pokreni RUČNO u Supabase SQL Editoru (ne automatski iz agenta).
-- Pretpostavlja da je 018 (myrent_payment_sync) već primijenjena.
-- Ne mijenja bookings / payments / Vercel env.

-- Trajno rezervira pravo na JEDAN HTTP payment_add pokušaj (status=uncertain).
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
  insert into myrent_payment_sync (
    booking_id,
    status,
    myrent_rent_id,
    payment_method_id,
    amount,
    last_error,
    attempt_count,
    sync_lock_until,
    last_attempted_at,
    updated_at
  ) values (
    p_booking_id,
    'uncertain',
    p_myrent_rent_id,
    p_payment_method_id,
    p_amount,
    v_claim,
    1,
    null,
    now(),
    now()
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
    return jsonb_build_object(
      'claimed', true,
      'reason', null,
      'row', to_jsonb(v_row)
    );
  end if;

  select * into v_row
  from myrent_payment_sync
  where booking_id = p_booking_id;

  if not found then
    return jsonb_build_object(
      'acquired', false,
      'claimed', false,
      'reason', 'error',
      'row', null
    );
  end if;

  if v_row.status = 'live_ok' or v_row.status = 'skipped_already_paid' then
    return jsonb_build_object(
      'claimed', false,
      'reason', 'already_synced',
      'row', to_jsonb(v_row)
    );
  end if;

  if v_row.status = 'uncertain' then
    return jsonb_build_object(
      'claimed', false,
      'reason', 'already_claimed',
      'row', to_jsonb(v_row)
    );
  end if;

  return jsonb_build_object(
    'claimed', false,
    'reason', 'error',
    'row', to_jsonb(v_row)
  );
end;
$$;

comment on function claim_myrent_payment_sync_attempt(uuid, text, integer, numeric, text) is
  'Atomski one-shot claim za payment_add: status=uncertain prije HTTP-a; sprečava drugi POST.';

revoke all on function claim_myrent_payment_sync_attempt(uuid, text, integer, numeric, text) from public;
grant execute on function claim_myrent_payment_sync_attempt(uuid, text, integer, numeric, text) to service_role;

-- Refund ledger: zasebni idempotency ključ = Saferpay provider_refund_id.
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
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  constraint myrent_payment_refund_sync_provider_unique unique (provider_refund_id)
);

create index if not exists myrent_payment_refund_sync_booking_idx
  on myrent_payment_refund_sync (booking_id);

create index if not exists myrent_payment_refund_sync_attention_idx
  on myrent_payment_refund_sync (status)
  where status in ('uncertain', 'failed');

comment on table myrent_payment_refund_sync is
  'Evidencija Ginko→MyRent payment_add direction=0 (refund). Idempotency = provider_refund_id.';

alter table myrent_payment_refund_sync enable row level security;

create or replace function claim_myrent_payment_refund_sync_attempt(
  p_booking_id uuid,
  p_provider_refund_id text,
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
  v_row myrent_payment_refund_sync%rowtype;
  v_claim text := coalesce(
    nullif(trim(p_claim_error), ''),
    'MYRENT_PAYMENT_REFUND_ONE_SHOT_CLAIM|' ||
      to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') ||
      '|' || p_provider_refund_id
  );
begin
  insert into myrent_payment_refund_sync (
    booking_id,
    provider_refund_id,
    status,
    myrent_rent_id,
    payment_method_id,
    amount,
    direction,
    last_error,
    attempt_count,
    last_attempted_at,
    updated_at
  ) values (
    p_booking_id,
    p_provider_refund_id,
    'uncertain',
    p_myrent_rent_id,
    p_payment_method_id,
    p_amount,
    0,
    v_claim,
    1,
    now(),
    now()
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
    return jsonb_build_object(
      'claimed', true,
      'reason', null,
      'row', to_jsonb(v_row)
    );
  end if;

  select * into v_row
  from myrent_payment_refund_sync
  where provider_refund_id = p_provider_refund_id;

  if not found then
    return jsonb_build_object(
      'claimed', false,
      'reason', 'error',
      'row', null
    );
  end if;

  if v_row.status = 'live_ok' then
    return jsonb_build_object(
      'claimed', false,
      'reason', 'already_synced',
      'row', to_jsonb(v_row)
    );
  end if;

  if v_row.status = 'uncertain' then
    return jsonb_build_object(
      'claimed', false,
      'reason', 'already_claimed',
      'row', to_jsonb(v_row)
    );
  end if;

  return jsonb_build_object(
    'claimed', false,
    'reason', 'error',
    'row', to_jsonb(v_row)
  );
end;
$$;

comment on function claim_myrent_payment_refund_sync_attempt(uuid, text, text, integer, numeric, text) is
  'Atomski one-shot claim za refund payment_add (direction=0); unique po provider_refund_id.';

revoke all on function claim_myrent_payment_refund_sync_attempt(uuid, text, text, integer, numeric, text) from public;
grant execute on function claim_myrent_payment_refund_sync_attempt(uuid, text, text, integer, numeric, text) to service_role;
