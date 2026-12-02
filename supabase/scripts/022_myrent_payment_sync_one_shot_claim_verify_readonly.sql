-- READ-ONLY verify nakon (ili prije) 022.
-- Ne mijenja podatke.

-- 1) Objekti
select
  to_regclass('public.myrent_payment_sync') as payment_sync_table,
  to_regclass('public.myrent_payment_refund_sync') as refund_sync_table,
  to_regprocedure(
    'public.acquire_myrent_payment_sync_lock(uuid,text,integer,numeric,integer)'
  ) as acquire_lock_fn,
  to_regprocedure(
    'public.claim_myrent_payment_sync_attempt(uuid,text,integer,numeric,text)'
  ) as claim_payment_fn,
  to_regprocedure(
    'public.transition_myrent_payment_sync_status(uuid,text,text,integer,numeric,text,boolean,text)'
  ) as transition_payment_fn,
  to_regprocedure(
    'public.reconcile_myrent_payment_sync_manual(uuid,text,text,text,boolean)'
  ) as reconcile_payment_fn,
  to_regprocedure(
    'public.claim_myrent_payment_refund_sync_attempt(uuid,text,text,integer,numeric,text,integer)'
  ) as claim_refund_fn,
  to_regprocedure(
    'public.transition_myrent_payment_refund_sync_status(text,text,uuid,text,integer,numeric,text,boolean,text,integer)'
  ) as transition_refund_fn;

-- 2) RLS
select c.relname, c.relrowsecurity as rls_enabled, c.relforcerowsecurity as rls_forced
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public'
  and c.relname in ('myrent_payment_sync', 'myrent_payment_refund_sync')
order by c.relname;

select schemaname, tablename, policyname, roles, cmd, qual, with_check
from pg_policies
where tablename in ('myrent_payment_sync', 'myrent_payment_refund_sync')
order by tablename, policyname;

-- 3) Function execute privileges (očekivano: anon/auth = false, service_role = true)
select
  p.proname,
  pg_get_function_identity_arguments(p.oid) as args,
  has_function_privilege('anon', p.oid, 'execute') as anon_exec,
  has_function_privilege('authenticated', p.oid, 'execute') as authenticated_exec,
  has_function_privilege('service_role', p.oid, 'execute') as service_role_exec
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname in (
    'acquire_myrent_payment_sync_lock',
    'claim_myrent_payment_sync_attempt',
    'transition_myrent_payment_sync_status',
    'reconcile_myrent_payment_sync_manual',
    'claim_myrent_payment_refund_sync_attempt',
    'transition_myrent_payment_refund_sync_status'
  )
order by p.proname, args;

-- 4) Table privileges
select
  t.tablename,
  has_table_privilege('anon', format('public.%I', t.tablename), 'select') as anon_select,
  has_table_privilege('authenticated', format('public.%I', t.tablename), 'select') as authenticated_select,
  has_table_privilege('anon', format('public.%I', t.tablename), 'insert') as anon_insert,
  has_table_privilege('authenticated', format('public.%I', t.tablename), 'insert') as authenticated_insert,
  has_table_privilege('service_role', format('public.%I', t.tablename), 'select') as service_role_select
from (values
  ('myrent_payment_sync'),
  ('myrent_payment_refund_sync')
) as t(tablename)
order by t.tablename;

-- 5) Constraints (amount / method / ids)
select c.conname, c.contype, pg_get_constraintdef(c.oid) as def
from pg_constraint c
join pg_class t on t.oid = c.conrelid
join pg_namespace n on n.oid = t.relnamespace
where n.nspname = 'public'
  and t.relname in ('myrent_payment_sync', 'myrent_payment_refund_sync')
  and c.contype = 'c'
order by t.relname, c.conname;

-- 6) Status distribution (payment deposit ledger)
select status, count(*) as n,
       count(*) filter (where myrent_payment_confirmed) as confirmed_n
from public.myrent_payment_sync
group by status
order by status;

-- 7) Suspicious rows
select booking_id, status, myrent_rent_id, payment_method_id, amount,
       myrent_payment_confirmed, attempt_count, sync_lock_until,
       left(coalesce(last_error, ''), 80) as last_error_prefix,
       left(coalesce(reconcile_audit, ''), 80) as reconcile_prefix
from public.myrent_payment_sync
where status in ('uncertain', 'failed', 'live_ok', 'skipped_already_paid')
   or sync_lock_until is not null
   or myrent_rent_id is null
   or amount <= 0
   or (status in ('live_ok', 'skipped_already_paid') and myrent_payment_confirmed is not true)
order by updated_at desc
limit 50;

-- 8) Refund ledger
select status, count(*) as n,
       count(*) filter (where saferpay_ok) as saferpay_ok_n
from public.myrent_payment_refund_sync
group by status
order by status;

-- 9) Refunds without confirmed deposit / cap risk
select r.provider_refund_id, r.booking_id, r.status as refund_status, r.amount as refund_amount,
       r.myrent_rent_id as refund_rent_id, r.currency_id as refund_currency,
       p.status as deposit_status, p.amount as deposit_amount,
       p.myrent_payment_confirmed, p.myrent_rent_id as deposit_rent_id, p.currency_id as deposit_currency
from public.myrent_payment_refund_sync r
left join public.myrent_payment_sync p on p.booking_id = r.booking_id
where p.booking_id is null
   or p.myrent_payment_confirmed is not true
   or p.status not in ('live_ok', 'skipped_already_paid')
   or trim(p.myrent_rent_id) is distinct from trim(r.myrent_rent_id)
   or p.currency_id is distinct from r.currency_id
order by r.created_at desc
limit 50;

-- 10) Partial refund sum vs deposit (uključujući uncertain)
select p.booking_id, p.amount as deposit_amount,
       coalesce(sum(r.amount) filter (
         where r.status in ('live_ok', 'uncertain', 'pending')
       ), 0) as reserved_refunds
from public.myrent_payment_sync p
left join public.myrent_payment_refund_sync r on r.booking_id = p.booking_id
where p.myrent_payment_confirmed
group by p.booking_id, p.amount
having coalesce(sum(r.amount) filter (
  where r.status in ('live_ok', 'uncertain', 'pending')
), 0) > p.amount
order by p.booking_id
limit 50;
