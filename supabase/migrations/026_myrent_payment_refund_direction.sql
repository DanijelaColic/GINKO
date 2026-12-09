-- MyRent payment_add refund direction: -1 (Payout).
-- Aditivno na 022. Ne mijenja 022, 023, 024, 025.
-- Povijesni redovi s direction=0 ostaju valjani.
-- Novi claim/insert → direction=-1.
-- ON CONFLICT mijenja direction samo za whitelist:
-- skipped_disabled | failed | pending (HTTP nije poslan).
-- Ne primjenjuj na produkciju bez odobrenja.

-- Dopusti legacy 0 i novi -1
alter table public.myrent_payment_refund_sync
  drop constraint if exists myrent_payment_refund_sync_direction_check;

alter table public.myrent_payment_refund_sync
  add constraint myrent_payment_refund_sync_direction_check
  check (direction in (0, -1));

comment on table public.myrent_payment_refund_sync is
  'Evidencija Ginko→MyRent payment_add refund. Novi HTTP: direction=-1 (pozitivan amount). Legacy direction=0 ostaje. Idempotency=provider_refund_id. uncertain/live_ok ulaze u cap. live_ok=API ok, ne neovisni ledger audit.';

comment on column public.myrent_payment_refund_sync.direction is
  '1 nije dopušten na refund ledgeru. -1=novi payout HTTP; 0=legacy zapis prije 026.';

-- Transition: novi INSERT → -1; UPDATE ne dira postojeći direction
create or replace function public.transition_myrent_payment_refund_sync_status(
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
      p_payment_method_id, p_amount, -1, coalesce(p_currency_id, 2), p_last_error, 1,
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

  -- Ne mijenjaj direction na postojećem redu (povijesni 0 ostaje; reclaim via claim).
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

revoke all on function public.transition_myrent_payment_refund_sync_status(
  text, text, uuid, text, integer, numeric, text, boolean, text, integer
) from public, anon, authenticated;
grant execute on function public.transition_myrent_payment_refund_sync_status(
  text, text, uuid, text, integer, numeric, text, boolean, text, integer
) to service_role;

-- Claim: VALUES direction=-1; ON CONFLICT direction=-1 samo kad HTTP nije poslan
create or replace function public.claim_myrent_payment_refund_sync_attempt(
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
    p_payment_method_id, p_amount, -1, coalesce(p_currency_id, 2), v_claim, 1,
    true, now(), now()
  )
  on conflict (provider_refund_id) do update set
    status = 'uncertain',
    myrent_rent_id = excluded.myrent_rent_id,
    payment_method_id = excluded.payment_method_id,
    amount = excluded.amount,
    -- Reclaim samo kad je dokazano da HTTP nije poslan:
    -- skipped_disabled = gate off; failed = soft-fail prije claim/HTTP;
    -- pending = ledger bez claima. uncertain/live_ok/skipped_duplicate = ne.
    direction = -1,
    last_error = excluded.last_error,
    attempt_count = myrent_payment_refund_sync.attempt_count + 1,
    last_attempted_at = now(),
    updated_at = now()
  where myrent_payment_refund_sync.status in (
    'skipped_disabled',
    'failed',
    'pending'
  )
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

comment on function public.claim_myrent_payment_refund_sync_attempt(
  uuid, text, text, integer, numeric, text, integer
) is
  'Atomski refund claim (direction=-1). Reclaim samo skipped_disabled/failed/pending (bez HTTP). uncertain/live_ok/skipped_duplicate zabranjeni.';

revoke all on function public.claim_myrent_payment_refund_sync_attempt(
  uuid, text, text, integer, numeric, text, integer
) from public, anon, authenticated;
grant execute on function public.claim_myrent_payment_refund_sync_attempt(
  uuid, text, text, integer, numeric, text, integer
) to service_role;
