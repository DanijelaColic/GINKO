-- =============================================================================
-- READ-ONLY verify: migracija 025 (MyRent inbound stay sync)
-- Ne mijenja podatke. Ne pokreće refund. Ne zove MyRent API.
-- Pokreni POSLIJE APPLY-a (i opcionalno usporedi s preflightom).
-- =============================================================================

select
  current_setting('server_version') as server_version,
  now() at time zone 'utc' as checked_at_utc;

-- 1) Tablica + comment + outcome constraint
select
  c.relname as table_name,
  obj_description(c.oid) as comment,
  c.relrowsecurity as rls_enabled
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public'
  and c.relname = 'myrent_inbound_stay_audit';

select conname, pg_get_constraintdef(oid) as def
from pg_constraint
where conrelid = 'public.myrent_inbound_stay_audit'::regclass
  and contype = 'c';

-- 2) Stupci na myrent_booking_sync
select column_name, data_type
from information_schema.columns
where table_schema = 'public'
  and table_name = 'myrent_booking_sync'
  and column_name in ('stay_sync_issue', 'stay_sync_checked_at')
order by column_name;

-- 3) RLS policies (očekivano: 0 — deny-by-default + revoke)
select schemaname, tablename, policyname, roles, cmd
from pg_policies
where tablename = 'myrent_inbound_stay_audit'
order by policyname;

-- 4) Eksplicitne table privileges
-- Očekivano: anon/authenticated = false za select/insert/update/delete
--            service_role = true
select
  has_table_privilege('anon', 'public.myrent_inbound_stay_audit', 'select') as anon_select,
  has_table_privilege('anon', 'public.myrent_inbound_stay_audit', 'insert') as anon_insert,
  has_table_privilege('anon', 'public.myrent_inbound_stay_audit', 'update') as anon_update,
  has_table_privilege('anon', 'public.myrent_inbound_stay_audit', 'delete') as anon_delete,
  has_table_privilege('authenticated', 'public.myrent_inbound_stay_audit', 'select') as authenticated_select,
  has_table_privilege('authenticated', 'public.myrent_inbound_stay_audit', 'insert') as authenticated_insert,
  has_table_privilege('authenticated', 'public.myrent_inbound_stay_audit', 'update') as authenticated_update,
  has_table_privilege('authenticated', 'public.myrent_inbound_stay_audit', 'delete') as authenticated_delete,
  has_table_privilege('service_role', 'public.myrent_inbound_stay_audit', 'select') as service_role_select,
  has_table_privilege('service_role', 'public.myrent_inbound_stay_audit', 'insert') as service_role_insert,
  has_table_privilege('service_role', 'public.myrent_inbound_stay_audit', 'update') as service_role_update,
  has_table_privilege('service_role', 'public.myrent_inbound_stay_audit', 'delete') as service_role_delete;

-- 5) Broj audit redova po outcome (pregled)
select outcome, count(*) as n
from public.myrent_inbound_stay_audit
group by outcome
order by outcome;

-- 6) Kompatibilnost: 021 i dalje aktivan; 023 nije pretpostavka; 022 netaknut
select
  exists (
    select 1 from pg_constraint where conname = 'bookings_no_active_overlap'
  ) as has_021_overlap,
  to_regclass('public.myrent_payment_sync') as payment_sync_022,
  to_regclass('public.myrent_outbound_cancel_sync') as outbound_023_should_be_null,
  to_regclass('public.saferpay_refund_operations') as refund_024_optional;

-- 7) Payment shema netaknuta (stupci postoje — DDL 025 ih ne dira)
select column_name
from information_schema.columns
where table_schema = 'public'
  and table_name = 'bookings'
  and column_name in ('deposit', 'deposit_paid', 'total_price', 'check_in', 'check_out', 'room_slug')
order by column_name;
