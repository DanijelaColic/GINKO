-- =============================================================================
-- READ-ONLY verify: migracija 025 (MyRent inbound stay sync)
-- Ne mijenja podatke. Ne pokreće refund. Ne zove MyRent API.
-- =============================================================================

-- 1) Tablica + constraint outcomes
select
  c.relname as table_name,
  obj_description(c.oid) as comment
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

-- 3) RLS uključen
select c.relname, c.relrowsecurity
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public'
  and c.relname = 'myrent_inbound_stay_audit';

-- 4) Broj audit redova po outcome (pregled)
select outcome, count(*) as n
from public.myrent_inbound_stay_audit
group by outcome
order by outcome;

-- 5) 023 outbound i dalje ne smije biti pretpostavka ovog featurea
select to_regclass('public.myrent_outbound_cancel_sync') as outbound_table;
