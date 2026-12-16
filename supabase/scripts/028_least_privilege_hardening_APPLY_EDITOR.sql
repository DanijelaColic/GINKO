-- =============================================================================
-- 028 APPLY EDITOR — zalijepi U CIJELOSTI u Supabase SQL Editor (jedan Run).
-- SAMO nakon odobrenja + lokalnog backupa.
-- File je u BEGIN/COMMIT — ne pokretati statement-by-statement.
-- Izvor: supabase/migrations/028_least_privilege_hardening.sql
-- Poslije: 028_least_privilege_verify_readonly.sql
-- Rollback: 028_least_privilege_hardening_rollback.sql
-- =============================================================================

-- =============================================================================
-- 028_least_privilege_hardening.sql
-- =============================================================================
-- Produkcijski audit (CSV 2026-03-16) potvrdio:
--   - 15/17 tablica: anon/authenticated imaju SELECT/INSERT/UPDATE/DELETE
--   - 13 tablica: "Service role full access *" = ALL roles=public USING(true)
--   - gallery-media: SELECT + ALL policies na roles=public
--   - acquire_myrent_booking_sync_lock / claim_myrent_one_shot_attempt:
--     EXECUTE za anon/authenticated (REVOKE FROM PUBLIC u 012/015 nije skinuo
--     eksplicitne grantove na API role)
--
-- Aplikacija: SAMO createServerSupabaseClient() + SUPABASE_SERVICE_KEY.
-- Nema browser/anon klijenta. Javni SELECT policyji nisu potrebni.
--
-- NE mijenja: poslovnu logiku, Saferpay/MyRent gateove, shemu podataka,
--             bucket public flag (fotografije su /images, bucket prazan).
-- service_role BYPASSRLS — zadrži GRANT ALL; politike dokumentiraju namjeru.
--
-- Transakcija: cijeli hardening u jednom BEGIN/COMMIT. Pri grešci → ROLLBACK
-- (SQL Editor: pokreni cijeli file odjednom, ne statement-by-statement).
-- =============================================================================

begin;

-- ── 1) Osjetljive public tablice: RLS politike → service_role, REVOKE API role ─

-- bookings (PII + cijene)
drop policy if exists "Service role full access bookings" on public.bookings;
create policy "Service role full access bookings"
  on public.bookings
  to service_role
  using (true)
  with check (true);
revoke all on table public.bookings from public, anon, authenticated;
grant all on table public.bookings to service_role;

-- payment_intents
drop policy if exists "Service role full access payment_intents" on public.payment_intents;
create policy "Service role full access payment_intents"
  on public.payment_intents
  to service_role
  using (true)
  with check (true);
revoke all on table public.payment_intents from public, anon, authenticated;
grant all on table public.payment_intents to service_role;

-- payment_transactions
drop policy if exists "Service role full access payment_transactions"
  on public.payment_transactions;
create policy "Service role full access payment_transactions"
  on public.payment_transactions
  to service_role
  using (true)
  with check (true);
revoke all on table public.payment_transactions from public, anon, authenticated;
grant all on table public.payment_transactions to service_role;

-- webhook_events
drop policy if exists "Service role full access webhook_events" on public.webhook_events;
create policy "Service role full access webhook_events"
  on public.webhook_events
  to service_role
  using (true)
  with check (true);
revoke all on table public.webhook_events from public, anon, authenticated;
grant all on table public.webhook_events to service_role;

-- room_channel_mappings (export_token + import_ical_url)
drop policy if exists "Service role full access room_channel_mappings"
  on public.room_channel_mappings;
create policy "Service role full access room_channel_mappings"
  on public.room_channel_mappings
  to service_role
  using (true)
  with check (true);
revoke all on table public.room_channel_mappings from public, anon, authenticated;
grant all on table public.room_channel_mappings to service_role;

-- blocked_dates
drop policy if exists "Service role full access blocked_dates" on public.blocked_dates;
create policy "Service role full access blocked_dates"
  on public.blocked_dates
  to service_role
  using (true)
  with check (true);
revoke all on table public.blocked_dates from public, anon, authenticated;
grant all on table public.blocked_dates to service_role;

-- seasonal_rates
drop policy if exists "Service role full access seasonal_rates" on public.seasonal_rates;
create policy "Service role full access seasonal_rates"
  on public.seasonal_rates
  to service_role
  using (true)
  with check (true);
revoke all on table public.seasonal_rates from public, anon, authenticated;
grant all on table public.seasonal_rates to service_role;

-- site_settings
drop policy if exists "Service role full access site_settings" on public.site_settings;
create policy "Service role full access site_settings"
  on public.site_settings
  to service_role
  using (true)
  with check (true);
revoke all on table public.site_settings from public, anon, authenticated;
grant all on table public.site_settings to service_role;

-- external_calendar_events (ukloni suvišni Public read — app koristi service key)
drop policy if exists "Public read external_calendar_events"
  on public.external_calendar_events;
drop policy if exists "Service role full access external_calendar_events"
  on public.external_calendar_events;
create policy "Service role full access external_calendar_events"
  on public.external_calendar_events
  to service_role
  using (true)
  with check (true);
revoke all on table public.external_calendar_events from public, anon, authenticated;
grant all on table public.external_calendar_events to service_role;

-- rooms (Public read + ALL public → samo service_role)
drop policy if exists "Public read rooms" on public.rooms;
drop policy if exists "Service role full access rooms" on public.rooms;
create policy "Service role full access rooms"
  on public.rooms
  to service_role
  using (true)
  with check (true);
revoke all on table public.rooms from public, anon, authenticated;
grant all on table public.rooms to service_role;

-- room_translations
drop policy if exists "Public read room_translations" on public.room_translations;
drop policy if exists "Service role full access room_translations"
  on public.room_translations;
create policy "Service role full access room_translations"
  on public.room_translations
  to service_role
  using (true)
  with check (true);
revoke all on table public.room_translations from public, anon, authenticated;
grant all on table public.room_translations to service_role;

-- room_media
drop policy if exists "Public read room_media" on public.room_media;
drop policy if exists "Service role full access room_media" on public.room_media;
create policy "Service role full access room_media"
  on public.room_media
  to service_role
  using (true)
  with check (true);
revoke all on table public.room_media from public, anon, authenticated;
grant all on table public.room_media to service_role;

-- gallery_items
drop policy if exists "Public read gallery_items" on public.gallery_items;
drop policy if exists "Service role full access gallery_items" on public.gallery_items;
create policy "Service role full access gallery_items"
  on public.gallery_items
  to service_role
  using (true)
  with check (true);
revoke all on table public.gallery_items from public, anon, authenticated;
grant all on table public.gallery_items to service_role;

-- myrent_booking_sync (RLS bez policyja; CSV: anon CRUD grantovi)
alter table public.myrent_booking_sync enable row level security;
drop policy if exists "Service role full access myrent_booking_sync"
  on public.myrent_booking_sync;
create policy "Service role full access myrent_booking_sync"
  on public.myrent_booking_sync
  to service_role
  using (true)
  with check (true);
revoke all on table public.myrent_booking_sync from public, anon, authenticated;
grant all on table public.myrent_booking_sync to service_role;

-- room_media_backup_20261020 (legacy backup tablica na PostgREST-u)
do $$
begin
  if to_regclass('public.room_media_backup_20261020') is not null then
    execute 'alter table public.room_media_backup_20261020 enable row level security';
    execute 'drop policy if exists "Service role full access room_media_backup_20261020" on public.room_media_backup_20261020';
    execute $p$
      create policy "Service role full access room_media_backup_20261020"
        on public.room_media_backup_20261020
        to service_role
        using (true)
        with check (true)
    $p$;
    execute 'revoke all on table public.room_media_backup_20261020 from public, anon, authenticated';
    execute 'grant all on table public.room_media_backup_20261020 to service_role';
  end if;
end $$;

-- myrent_inbound_cancel_audit (017: RLS bez REVOKE — defense in depth)
do $$
begin
  if to_regclass('public.myrent_inbound_cancel_audit') is not null then
    execute 'alter table public.myrent_inbound_cancel_audit enable row level security';
    execute 'drop policy if exists "Service role full access myrent_inbound_cancel_audit" on public.myrent_inbound_cancel_audit';
    execute $p$
      create policy "Service role full access myrent_inbound_cancel_audit"
        on public.myrent_inbound_cancel_audit
        to service_role
        using (true)
        with check (true)
    $p$;
    execute 'revoke all on table public.myrent_inbound_cancel_audit from public, anon, authenticated';
    execute 'grant all on table public.myrent_inbound_cancel_audit to service_role';
  end if;
end $$;

-- Već zatvorene tablice — idempotentni REVOKE (ne dira service_role)
revoke all on table public.payment_admin_alerts from public, anon, authenticated;
grant all on table public.payment_admin_alerts to service_role;

revoke all on table public.saferpay_refund_operations from public, anon, authenticated;
grant select, insert, update, delete on table public.saferpay_refund_operations to service_role;

do $$
begin
  if to_regclass('public.myrent_payment_sync') is not null then
    execute 'revoke all on table public.myrent_payment_sync from public, anon, authenticated';
    execute 'grant all on table public.myrent_payment_sync to service_role';
  end if;
  if to_regclass('public.myrent_payment_refund_sync') is not null then
    execute 'revoke all on table public.myrent_payment_refund_sync from public, anon, authenticated';
    execute 'grant all on table public.myrent_payment_refund_sync to service_role';
  end if;
  if to_regclass('public.myrent_outbound_cancel_sync') is not null then
    execute 'revoke all on table public.myrent_outbound_cancel_sync from public, anon, authenticated';
    execute 'grant all on table public.myrent_outbound_cancel_sync to service_role';
  end if;
  if to_regclass('public.myrent_outbound_cancel_audit') is not null then
    execute 'revoke all on table public.myrent_outbound_cancel_audit from public, anon, authenticated';
    execute 'grant all on table public.myrent_outbound_cancel_audit to service_role';
  end if;
  if to_regclass('public.myrent_inbound_stay_audit') is not null then
    execute 'revoke all on table public.myrent_inbound_stay_audit from public, anon, authenticated';
    execute 'grant all on table public.myrent_inbound_stay_audit to service_role';
  end if;
end $$;

-- ── 2) MyRent RPC: eksplicitni REVOKE s anon/authenticated (ne samo PUBLIC) ───
-- 012/015 su radili REVOKE FROM PUBLIC; produkcija i dalje ima anon EXECUTE.

revoke all on function public.acquire_myrent_booking_sync_lock(uuid, text, integer, integer)
  from public, anon, authenticated;
grant execute on function public.acquire_myrent_booking_sync_lock(uuid, text, integer, integer)
  to service_role;

revoke all on function public.claim_myrent_one_shot_attempt(uuid, text, integer, text)
  from public, anon, authenticated;
grant execute on function public.claim_myrent_one_shot_attempt(uuid, text, integer, text)
  to service_role;

-- ── 3) Storage gallery-media: bez javnog ALL/write; bez listanja za anon ──────
-- Bucket ostaje public=true (poznati URL-ovi). Stranica koristi /images — ne lista.
-- NE diramo GRANT na storage.objects (dijeljena tablica svih bucketova).

drop policy if exists "Public can read gallery media" on storage.objects;
drop policy if exists "Service role can write gallery media" on storage.objects;

create policy "Service role full access gallery media"
  on storage.objects
  to service_role
  using (bucket_id = 'gallery-media')
  with check (bucket_id = 'gallery-media');

-- ── 4) Sekvence u public: API role ne treba USAGE za identity/serial ──────────

revoke all on all sequences in schema public from public, anon, authenticated;
grant all on all sequences in schema public to service_role;

-- ── 5) Default privileges: budući objekti (postgres / supabase_admin) ─────────
-- Ne skidamo grantove s service_role.

do $$
declare
  creator text;
begin
  foreach creator in array array['postgres', 'supabase_admin']
  loop
    if exists (select 1 from pg_roles where rolname = creator) then
      begin
        execute format(
          'alter default privileges for role %I in schema public
             revoke all on tables from public, anon, authenticated',
          creator
        );
        execute format(
          'alter default privileges for role %I in schema public
             revoke all on sequences from public, anon, authenticated',
          creator
        );
        execute format(
          'alter default privileges for role %I in schema public
             revoke execute on functions from public, anon, authenticated',
          creator
        );
        execute format(
          'alter default privileges for role %I in schema public
             grant all on tables to service_role',
          creator
        );
        execute format(
          'alter default privileges for role %I in schema public
             grant all on sequences to service_role',
          creator
        );
        execute format(
          'alter default privileges for role %I in schema public
             grant execute on functions to service_role',
          creator
        );
        raise notice '028: default privileges updated for role %', creator;
      exception
        when insufficient_privilege then
          raise notice
            '028: skip default privileges for role % (insufficient_privilege)',
            creator;
        when OTHERS then
          -- Ne ruši hardening grant/policy zbog ACL edge-casea na hosted Supabase
          raise notice
            '028: skip default privileges for role % (%)',
            creator, SQLERRM;
      end;
    end if;
  end loop;
end $$;

comment on schema public is
  'Ginko public schema. API roles (anon/authenticated): least privilege od 028; app koristi service_role.';

commit;
