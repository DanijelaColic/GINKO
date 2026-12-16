-- =============================================================================
-- 028 ROLLBACK — vraća STVARNO prethodno stanje iz privilege snapshota
-- supabase/scripts/backups/ginko-privileges-pre028-20261216-112121.txt
-- =============================================================================
-- Izvor: Session Pooler snapshot (ne pretpostavke).
-- SAMO nakon odobrenja. Vraća preširoke grantove — namjerno na poznato stanje.
-- Transakcijski: BEGIN/COMMIT. Pri grešci → ROLLBACK.
-- =============================================================================

begin;

-- ── RPC (snapshot §5: anon_exec=t, authenticated_exec=t, service_exec=t) ──────
-- NE grantati PUBLIC: migracije 012/015 su radile REVOKE FROM PUBLIC;
-- snapshot dokazuje samo da anon/authenticated imaju EXECUTE (eksplicitno ili
-- preko default ACL), ne da PUBLIC ima ACL. Bez proacl dokaza → bez PUBLIC.

grant execute on function public.acquire_myrent_booking_sync_lock(uuid, text, integer, integer)
  to anon, authenticated;
grant execute on function public.claim_myrent_one_shot_attempt(uuid, text, integer, text)
  to anon, authenticated;
grant execute on function public.acquire_myrent_booking_sync_lock(uuid, text, integer, integer)
  to service_role;
grant execute on function public.claim_myrent_one_shot_attempt(uuid, text, integer, text)
  to service_role;

-- ── Storage gallery-media (snapshot §3b + §4: bucket public=true) ─────────────
-- 028 ne dira GRANT na storage.objects (ostaju anon SELECT/INSERT/UPDATE/DELETE).

drop policy if exists "Service role full access gallery media" on storage.objects;
drop policy if exists "Public can read gallery media" on storage.objects;
drop policy if exists "Service role can write gallery media" on storage.objects;

create policy "Public can read gallery media"
  on storage.objects for select
  using (bucket_id = 'gallery-media');

create policy "Service role can write gallery media"
  on storage.objects for all
  using (bucket_id = 'gallery-media')
  with check (bucket_id = 'gallery-media');

-- ── Tablice s anon ALL grantovima (snapshot §2: arwdDxtm na 16 tablica) ───────
-- Privilege tipovi u snapshotu: SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER
-- → GRANT ALL to anon, authenticated, service_role

-- bookings: policy ALL {public}
drop policy if exists "Service role full access bookings" on public.bookings;
create policy "Service role full access bookings"
  on public.bookings using (true) with check (true);
grant all on table public.bookings to anon, authenticated, service_role;

-- payment_intents
drop policy if exists "Service role full access payment_intents" on public.payment_intents;
create policy "Service role full access payment_intents"
  on public.payment_intents using (true) with check (true);
grant all on table public.payment_intents to anon, authenticated, service_role;

-- payment_transactions
drop policy if exists "Service role full access payment_transactions"
  on public.payment_transactions;
create policy "Service role full access payment_transactions"
  on public.payment_transactions using (true) with check (true);
grant all on table public.payment_transactions to anon, authenticated, service_role;

-- webhook_events
drop policy if exists "Service role full access webhook_events" on public.webhook_events;
create policy "Service role full access webhook_events"
  on public.webhook_events using (true) with check (true);
grant all on table public.webhook_events to anon, authenticated, service_role;

-- room_channel_mappings
drop policy if exists "Service role full access room_channel_mappings"
  on public.room_channel_mappings;
create policy "Service role full access room_channel_mappings"
  on public.room_channel_mappings using (true) with check (true);
grant all on table public.room_channel_mappings to anon, authenticated, service_role;

-- blocked_dates
drop policy if exists "Service role full access blocked_dates" on public.blocked_dates;
create policy "Service role full access blocked_dates"
  on public.blocked_dates using (true) with check (true);
grant all on table public.blocked_dates to anon, authenticated, service_role;

-- seasonal_rates
drop policy if exists "Service role full access seasonal_rates" on public.seasonal_rates;
create policy "Service role full access seasonal_rates"
  on public.seasonal_rates using (true) with check (true);
grant all on table public.seasonal_rates to anon, authenticated, service_role;

-- site_settings
drop policy if exists "Service role full access site_settings" on public.site_settings;
create policy "Service role full access site_settings"
  on public.site_settings using (true) with check (true);
grant all on table public.site_settings to anon, authenticated, service_role;

-- external_calendar_events: ALL {public} + Public read SELECT {public}
drop policy if exists "Service role full access external_calendar_events"
  on public.external_calendar_events;
drop policy if exists "Public read external_calendar_events"
  on public.external_calendar_events;
create policy "Service role full access external_calendar_events"
  on public.external_calendar_events using (true) with check (true);
create policy "Public read external_calendar_events"
  on public.external_calendar_events for select using (true);
grant all on table public.external_calendar_events to anon, authenticated, service_role;

-- rooms: Public read (active=true) + ALL {public}
drop policy if exists "Service role full access rooms" on public.rooms;
drop policy if exists "Public read rooms" on public.rooms;
create policy "Service role full access rooms"
  on public.rooms using (true) with check (true);
create policy "Public read rooms"
  on public.rooms for select using (active = true);
grant all on table public.rooms to anon, authenticated, service_role;

-- room_translations
drop policy if exists "Service role full access room_translations"
  on public.room_translations;
drop policy if exists "Public read room_translations" on public.room_translations;
create policy "Service role full access room_translations"
  on public.room_translations using (true) with check (true);
create policy "Public read room_translations"
  on public.room_translations for select using (true);
grant all on table public.room_translations to anon, authenticated, service_role;

-- room_media
drop policy if exists "Service role full access room_media" on public.room_media;
drop policy if exists "Public read room_media" on public.room_media;
create policy "Service role full access room_media"
  on public.room_media using (true) with check (true);
create policy "Public read room_media"
  on public.room_media for select using (true);
grant all on table public.room_media to anon, authenticated, service_role;

-- gallery_items
drop policy if exists "Service role full access gallery_items" on public.gallery_items;
drop policy if exists "Public read gallery_items" on public.gallery_items;
create policy "Service role full access gallery_items"
  on public.gallery_items using (true) with check (true);
create policy "Public read gallery_items"
  on public.gallery_items for select using (true);
grant all on table public.gallery_items to anon, authenticated, service_role;

-- myrent_booking_sync (snapshot: anon GRANT da; NEMA policyja)
drop policy if exists "Service role full access myrent_booking_sync"
  on public.myrent_booking_sync;
grant all on table public.myrent_booking_sync to anon, authenticated, service_role;

-- room_media_backup_20261020 (anon GRANT da; NEMA policyja)
do $$
begin
  if to_regclass('public.room_media_backup_20261020') is not null then
    execute 'drop policy if exists "Service role full access room_media_backup_20261020" on public.room_media_backup_20261020';
    execute 'grant all on table public.room_media_backup_20261020 to anon, authenticated, service_role';
  end if;
end $$;

-- myrent_inbound_cancel_audit (snapshot §2: anon ALL grantovi; §3b: NEMA policyja)
do $$
begin
  if to_regclass('public.myrent_inbound_cancel_audit') is not null then
    execute 'drop policy if exists "Service role full access myrent_inbound_cancel_audit" on public.myrent_inbound_cancel_audit';
    execute 'grant all on table public.myrent_inbound_cancel_audit to anon, authenticated, service_role';
  end if;
end $$;

-- payment_admin_alerts / saferpay_refund_operations:
-- snapshot: SAMO service_role grantovi + policy TO service_role — NE otvarati.

-- Sekvence: snapshot §2b = 0 redaka u public; default ACL ipak daje anon rwU.
-- 028 radi REVOKE ALL ON ALL SEQUENCES — rollback vraća USAGE/SELECT ako postoje.
grant usage, select on all sequences in schema public to anon, authenticated;
grant all on all sequences in schema public to service_role;

-- Default privileges (snapshot §6) — public shema, postgres + supabase_admin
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
             grant all on tables to anon, authenticated, service_role',
          creator
        );
        execute format(
          'alter default privileges for role %I in schema public
             grant all on sequences to anon, authenticated, service_role',
          creator
        );
        execute format(
          'alter default privileges for role %I in schema public
             grant execute on functions to anon, authenticated, service_role',
          creator
        );
      exception
        when insufficient_privilege then
          raise notice '028 rollback: skip default privileges for %', creator;
        when OTHERS then
          raise notice '028 rollback: skip default privileges for % (%)', creator, SQLERRM;
      end;
    end if;
  end loop;
end $$;

-- Napomena: snapshot §6 ima i storage default ACL (postgres). 028 ih ne mijenja
-- → rollback ih ne dira.

commit;
