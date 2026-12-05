-- =============================================================================
-- KOPIRAJ CIJELI OVAJ FILE u Supabase SQL Editor → Run
-- Feature branch: feature/myrent-inbound-stay-sync · migracija 025
-- Preduvjet: 021 overlap + myrent_booking_sync (+ 017/019 cancel put)
-- Ne zahtijeva 023 (outbound cancel). Ne dira 022 payment sync ni 024 refund.
-- Ne šalje MyRent / Saferpay zahtjeve. Ne pokreće refund. Ne mijenja iznose.
-- Prije: 025_..._preflight_readonly.sql
-- Poslije: 025_..._verify_readonly.sql
-- =============================================================================

begin;

-- === preflight: preduvjeti ===
do $$
begin
  if to_regclass('public.bookings') is null then
    raise exception 'ABORT: bookings ne postoji';
  end if;
  if to_regclass('public.myrent_booking_sync') is null then
    raise exception 'ABORT: myrent_booking_sync ne postoji (012+)';
  end if;
  if not exists (
    select 1 from pg_constraint where conname = 'bookings_no_active_overlap'
  ) then
    raise exception 'ABORT: bookings_no_active_overlap nedostaje (primijeni 021)';
  end if;
end $$;

-- === preflight: 023 nije potrebna / nije pretpostavka ===
do $$
begin
  if to_regclass('public.myrent_outbound_cancel') is not null
     or to_regclass('public.myrent_outbound_cancel_sync') is not null then
    raise notice 'INFO: outbound cancel objekt postoji — 025 ga ne koristi.';
  end if;
end $$;

-- === preflight: 025 još nije primijenjena ===
do $$
begin
  if to_regclass('public.myrent_inbound_stay_audit') is not null then
    raise exception 'ABORT: myrent_inbound_stay_audit već postoji';
  end if;
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'myrent_booking_sync'
      and column_name = 'stay_sync_issue'
  ) then
    raise exception 'ABORT: myrent_booking_sync.stay_sync_issue već postoji';
  end if;
end $$;

-- === tijelo migracije 025 (inline) ===

-- MyRent → Ginko inbound stay sync (datumi + smještajna jedinica)
-- Ne dira Saferpay, payment_intents, payment_transactions, deposit ni iznose.
-- Ne pokreće refund. Ne importira MyRent-only rezervacije.
-- Numeracija: 023 = outbound cancel (ne primjenjivati); 024 = saferpay refund claim.

-- Audit uspješnih / odbačenih stay promjena
create table if not exists public.myrent_inbound_stay_audit (
  id                  uuid primary key default gen_random_uuid(),
  booking_id          uuid not null references public.bookings(id) on delete cascade,
  myrent_rent_id      text not null,
  myrent_rent_guid    text,
  previous_check_in   date not null,
  previous_check_out  date not null,
  previous_room_slug  text not null,
  new_check_in        date,
  new_check_out       date,
  new_room_slug       text,
  myrent_object_id    integer,
  outcome             text not null,
  detail              text,
  detected_at         timestamptz not null default now(),
  created_at          timestamptz not null default now(),
  constraint myrent_inbound_stay_audit_outcome_chk check (
    outcome in (
      'updated',
      'skipped_unchanged',
      'skipped_not_active',
      'skipped_unclear_api',
      'skipped_invalid_dates',
      'skipped_unknown_object',
      'skipped_ambiguous_unit',
      'skipped_missing_guid',
      'conflict_overlap',
      'error'
    )
  )
);

create index if not exists myrent_inbound_stay_audit_booking_idx
  on public.myrent_inbound_stay_audit (booking_id, detected_at desc);

create index if not exists myrent_inbound_stay_audit_outcome_idx
  on public.myrent_inbound_stay_audit (outcome, detected_at desc);

comment on table public.myrent_inbound_stay_audit is
  'Audit MyRent→Ginko promjena datuma/jedinice. Bez automatskog refunda ili izmjene naplate.';

alter table public.myrent_inbound_stay_audit enable row level security;

-- Eksplicitne dozvole (isti pattern kao 020/022)
revoke all on table public.myrent_inbound_stay_audit from public, anon, authenticated;
grant all on table public.myrent_inbound_stay_audit to service_role;

-- Trajni signal za admin / cron (ne mijenja bookings)
alter table public.myrent_booking_sync
  add column if not exists stay_sync_issue text;

alter table public.myrent_booking_sync
  add column if not exists stay_sync_checked_at timestamptz;

comment on column public.myrent_booking_sync.stay_sync_issue is
  'Zadnji stay-sync problem: ambiguous_unit | unknown_object | unclear_api | invalid_dates | conflict_overlap | missing_guid. NULL = nema otvorenog problema.';

comment on column public.myrent_booking_sync.stay_sync_checked_at is
  'Zadnji trenutak kad je inbound stay sync pročitao MyRent rent za ovaj booking.';

-- === post-apply sanity (payment tablice netaknute) ===
do $$
declare
  pi_count int;
  pt_count int;
begin
  select count(*) into pi_count from public.payment_intents;
  select count(*) into pt_count from public.payment_transactions;
  raise notice '025 applied. payment_intents=% payment_transactions=% (counts unchanged by this DDL)',
    pi_count, pt_count;
end $$;

commit;
