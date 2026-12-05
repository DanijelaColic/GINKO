-- Ginko → MyRent outbound cancel ledger (schema only).
-- NE primjenjuj na produkciju u ovoj fazi — samo lokalija u repo.
-- Live MyRent HTTP ostaje blokiran dok cancel metoda nije potvrđena.
-- Ne mijenja inbound cancel, payment sync, bookings overlap constraint.

create table if not exists public.myrent_outbound_cancel_sync (
  id                       uuid primary key default gen_random_uuid(),
  booking_id               uuid not null references public.bookings(id) on delete cascade,
  status                   text not null,
  myrent_rent_id           text,
  myrent_rent_guid         text,
  last_error               text,
  attempt_count            integer not null default 0,
  last_attempted_at        timestamptz,
  sync_lock_until          timestamptz,
  myrent_cancel_confirmed  boolean not null default false,
  hold_availability        boolean not null default true,
  reconcile_audit          text,
  created_at               timestamptz not null default now(),
  updated_at               timestamptz not null default now(),
  constraint myrent_outbound_cancel_sync_booking_unique unique (booking_id),
  constraint myrent_outbound_cancel_sync_status_check check (
    status in (
      'pending',
      'uncertain',
      'live_ok',
      'failed',
      'skipped_disabled',
      'skipped_no_myrent_rent',
      'skipped_already_inactive',
      'skipped_method_unconfirmed',
      'skipped_protected_rent'
    )
  )
);

comment on table public.myrent_outbound_cancel_sync is
  'Ginko→MyRent outbound cancel ledger. Odvojeno od refund/payment. uncertain = bez ponovnog HTTP.';

comment on column public.myrent_outbound_cancel_sync.hold_availability is
  'true = Ginko termin se ne smije tretirati kao slobodan dok MyRent cancel nije potvrđen.';

create index if not exists myrent_outbound_cancel_sync_status_idx
  on public.myrent_outbound_cancel_sync (status, updated_at desc);

alter table public.myrent_outbound_cancel_sync enable row level security;

revoke all on table public.myrent_outbound_cancel_sync from public, anon, authenticated;
grant all on table public.myrent_outbound_cancel_sync to service_role;

create table if not exists public.myrent_outbound_cancel_audit (
  id               uuid primary key default gen_random_uuid(),
  booking_id       uuid not null references public.bookings(id) on delete cascade,
  myrent_rent_id   text,
  myrent_rent_guid text,
  from_status      text,
  to_status        text not null,
  reason           text not null,
  detected_at      timestamptz not null default now(),
  created_at       timestamptz not null default now()
);

comment on table public.myrent_outbound_cancel_audit is
  'Audit Ginko→MyRent outbound cancel pokušaja. Bez automatskog Saferpay refunda.';

create index if not exists myrent_outbound_cancel_audit_booking_idx
  on public.myrent_outbound_cancel_audit (booking_id, detected_at desc);

alter table public.myrent_outbound_cancel_audit enable row level security;
revoke all on table public.myrent_outbound_cancel_audit from public, anon, authenticated;
grant all on table public.myrent_outbound_cancel_audit to service_role;

-- Atomski claim → uncertain
create or replace function public.claim_myrent_outbound_cancel_sync_attempt(
  p_booking_id uuid,
  p_myrent_rent_id text,
  p_myrent_rent_guid text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  existing public.myrent_outbound_cancel_sync%rowtype;
  v_constraint text;
  v_gap_ms text;
begin
  if p_myrent_rent_id is null or btrim(p_myrent_rent_id) = '' then
    return jsonb_build_object('claimed', false, 'reason', 'invalid_rent_id');
  end if;
  if p_myrent_rent_guid is null or btrim(p_myrent_rent_guid) = '' then
    return jsonb_build_object('claimed', false, 'reason', 'missing_guid');
  end if;

  select * into existing
  from public.myrent_outbound_cancel_sync
  where booking_id = p_booking_id
  for update;

  if found then
    if existing.status = 'live_ok' then
      return jsonb_build_object(
        'claimed', false,
        'reason', 'already_synced',
        'existing', to_jsonb(existing)
      );
    end if;
    if existing.status = 'uncertain' then
      return jsonb_build_object(
        'claimed', false,
        'reason', 'already_claimed',
        'existing', to_jsonb(existing)
      );
    end if;

    update public.myrent_outbound_cancel_sync set
      status = 'uncertain',
      myrent_rent_id = btrim(p_myrent_rent_id),
      myrent_rent_guid = btrim(p_myrent_rent_guid),
      last_error = null,
      attempt_count = existing.attempt_count + 1,
      last_attempted_at = now(),
      myrent_cancel_confirmed = false,
      hold_availability = true,
      updated_at = now()
    where booking_id = p_booking_id
    returning * into existing;

    return jsonb_build_object('claimed', true, 'existing', to_jsonb(existing));
  end if;

  -- Paralelni prvi insert: oba SELECT FOR UPDATE ne vide red, drugi INSERT
  -- dobije unique_violation. Hvata se samo booking unique. Ostale greške
  -- (drugi unique, FK, check) se ponovo bacaju.
  -- ginko.outbound_cancel_claim_gap_ms je prazan u produkciji; izolirani
  -- test ga postavi da otvori prozor između SELECT i INSERT.
  begin
    v_gap_ms := nullif(
      current_setting('ginko.outbound_cancel_claim_gap_ms', true),
      ''
    );
  exception
    when undefined_object then
      v_gap_ms := null;
  end;
  if v_gap_ms is not null then
    perform pg_sleep(v_gap_ms::numeric / 1000.0);
  end if;

  begin
    insert into public.myrent_outbound_cancel_sync (
      booking_id, status, myrent_rent_id, myrent_rent_guid,
      attempt_count, last_attempted_at, myrent_cancel_confirmed, hold_availability
    ) values (
      p_booking_id, 'uncertain', btrim(p_myrent_rent_id), btrim(p_myrent_rent_guid),
      1, now(), false, true
    )
    returning * into existing;

    return jsonb_build_object('claimed', true, 'existing', to_jsonb(existing));
  exception
    when unique_violation then
      get stacked diagnostics v_constraint = constraint_name;
      if v_constraint is distinct from 'myrent_outbound_cancel_sync_booking_unique' then
        raise;
      end if;

      select * into existing
      from public.myrent_outbound_cancel_sync
      where booking_id = p_booking_id;

      if not found then
        raise;
      end if;

      return jsonb_build_object(
        'claimed', false,
        'reason', case
          when existing.status = 'live_ok' then 'already_synced'
          else 'already_claimed'
        end,
        'existing', to_jsonb(existing)
      );
  end;
end;
$$;

revoke all on function public.claim_myrent_outbound_cancel_sync_attempt(uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.claim_myrent_outbound_cancel_sync_attempt(uuid, text, text)
  to service_role;

create or replace function public.transition_myrent_outbound_cancel_sync(
  p_booking_id uuid,
  p_to_status text,
  p_myrent_rent_id text,
  p_myrent_rent_guid text,
  p_last_error text,
  p_attempt_count integer,
  p_myrent_cancel_confirmed boolean,
  p_hold_availability boolean,
  p_reconcile_audit text default null
)
returns public.myrent_outbound_cancel_sync
language plpgsql
security definer
set search_path = public
as $$
declare
  existing public.myrent_outbound_cancel_sync%rowtype;
  result public.myrent_outbound_cancel_sync%rowtype;
begin
  select * into existing
  from public.myrent_outbound_cancel_sync
  where booking_id = p_booking_id
  for update;

  if found then
    if existing.status in (
      'live_ok', 'skipped_no_myrent_rent', 'skipped_already_inactive', 'skipped_protected_rent'
    ) and existing.status is distinct from p_to_status then
      raise exception 'illegal_outbound_cancel_transition:%->%', existing.status, p_to_status;
    end if;
    if existing.status = 'uncertain'
       and p_to_status not in (
         'live_ok', 'uncertain', 'failed',
         'skipped_method_unconfirmed', 'skipped_already_inactive', 'skipped_protected_rent'
       )
    then
      raise exception 'illegal_outbound_cancel_transition:uncertain->%', p_to_status;
    end if;

    update public.myrent_outbound_cancel_sync set
      status = p_to_status,
      myrent_rent_id = p_myrent_rent_id,
      myrent_rent_guid = p_myrent_rent_guid,
      last_error = p_last_error,
      attempt_count = coalesce(p_attempt_count, attempt_count),
      last_attempted_at = now(),
      myrent_cancel_confirmed = coalesce(p_myrent_cancel_confirmed, false),
      hold_availability = coalesce(p_hold_availability, true),
      reconcile_audit = coalesce(p_reconcile_audit, reconcile_audit),
      updated_at = now()
    where booking_id = p_booking_id
    returning * into result;
  else
    insert into public.myrent_outbound_cancel_sync (
      booking_id, status, myrent_rent_id, myrent_rent_guid, last_error,
      attempt_count, last_attempted_at, myrent_cancel_confirmed, hold_availability, reconcile_audit
    ) values (
      p_booking_id, p_to_status, p_myrent_rent_id, p_myrent_rent_guid, p_last_error,
      coalesce(p_attempt_count, 1), now(),
      coalesce(p_myrent_cancel_confirmed, false),
      coalesce(p_hold_availability, true),
      p_reconcile_audit
    )
    returning * into result;
  end if;

  insert into public.myrent_outbound_cancel_audit (
    booking_id, myrent_rent_id, myrent_rent_guid, from_status, to_status, reason
  ) values (
    p_booking_id,
    p_myrent_rent_id,
    p_myrent_rent_guid,
    existing.status,
    p_to_status,
    coalesce(p_last_error, p_to_status)
  );

  return result;
end;
$$;

revoke all on function public.transition_myrent_outbound_cancel_sync(
  uuid, text, text, text, text, integer, boolean, boolean, text
) from public, anon, authenticated;
grant execute on function public.transition_myrent_outbound_cancel_sync(
  uuid, text, text, text, text, integer, boolean, boolean, text
) to service_role;
