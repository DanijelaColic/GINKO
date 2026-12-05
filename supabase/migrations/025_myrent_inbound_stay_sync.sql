-- MyRent → Ginko inbound stay sync (datumi + smještajna jedinica)
-- Primijeni RUČNO u Supabase SQL Editoru NAKON odobrenja.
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

-- Eksplicitne dozvole (isti pattern kao 020/022): bez policyja + revoke s
-- public/anon/authenticated. service_role zaobilazi RLS i smije CRUD.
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
