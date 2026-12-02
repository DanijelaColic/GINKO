-- READ-ONLY verify prije/poslije 024.
-- Ne mijenja podatke. Ne šalje Saferpay / MyRent zahtjeve.

-- 1) Objekti
select
  to_regclass('public.saferpay_refund_operations') as refund_ops_table,
  to_regprocedure(
    'public.saferpay_refund_reserved_cents(uuid)'
  ) as reserved_fn,
  to_regprocedure(
    'public.claim_saferpay_refund_operation(uuid,integer,text,text,text,uuid)'
  ) as claim_fn,
  to_regprocedure(
    'public.mark_saferpay_refund_operation_http_started(text)'
  ) as http_started_fn,
  to_regprocedure(
    'public.complete_saferpay_refund_operation(text,text,text,jsonb)'
  ) as complete_fn,
  to_regprocedure(
    'public.fail_saferpay_refund_operation(text,text,boolean)'
  ) as fail_fn,
  to_regprocedure(
    'public.annotate_saferpay_refund_operation_uncertain(text,text,text,text,jsonb)'
  ) as annotate_fn,
  to_regprocedure(
    'public.reconcile_saferpay_refund_operation_manual(text,text,text,text,text,text)'
  ) as reconcile_fn;

-- 2) RLS
select c.relname, c.relrowsecurity as rls_enabled, c.relforcerowsecurity as rls_forced
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public'
  and c.relname = 'saferpay_refund_operations';

select schemaname, tablename, policyname, roles, cmd
from pg_policies
where tablename = 'saferpay_refund_operations'
order by policyname;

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
    'saferpay_refund_reserved_cents',
    'claim_saferpay_refund_operation',
    'mark_saferpay_refund_operation_http_started',
    'complete_saferpay_refund_operation',
    'fail_saferpay_refund_operation',
    'annotate_saferpay_refund_operation_uncertain',
    'reconcile_saferpay_refund_operation_manual'
  )
order by p.proname, args;

-- 4) Table privileges
select
  has_table_privilege('anon', 'public.saferpay_refund_operations', 'select') as anon_select,
  has_table_privilege('authenticated', 'public.saferpay_refund_operations', 'select') as authenticated_select,
  has_table_privilege('anon', 'public.saferpay_refund_operations', 'insert') as anon_insert,
  has_table_privilege('authenticated', 'public.saferpay_refund_operations', 'insert') as authenticated_insert,
  has_table_privilege('service_role', 'public.saferpay_refund_operations', 'select') as service_role_select,
  has_table_privilege('service_role', 'public.saferpay_refund_operations', 'insert') as service_role_insert;

-- 5) Constraints / indexes
select c.conname, c.contype, pg_get_constraintdef(c.oid) as def
from pg_constraint c
join pg_class t on t.oid = c.conrelid
join pg_namespace n on n.oid = t.relnamespace
where n.nspname = 'public'
  and t.relname = 'saferpay_refund_operations'
order by c.conname;

select indexname, indexdef
from pg_indexes
where schemaname = 'public'
  and tablename = 'saferpay_refund_operations'
order by indexname;

-- 6) Status distribution (samo brojevi; bez PII)
select status, count(*)::int as n
from saferpay_refund_operations
group by status
order by status;

-- 7) Reconcile funkcija ne smije sadržavati HTTP/dblink
select
  (pg_get_functiondef(
     'reconcile_saferpay_refund_operation_manual(text,text,text,text,text,text)'::regprocedure
   ) !~* 'dblink|http[s]?://|transaction/refund') as reconcile_db_only;

-- 8) Nema ovisnosti o 023 outbound cancel objektima
select
  to_regclass('public.myrent_outbound_cancel') as outbound_cancel_table_maybe_null,
  (
    select count(*)::int
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname like '%saferpay_refund%'
      and pg_get_functiondef(p.oid) ~* 'outbound_cancel|023_'
  ) as saferpay_refund_fns_referencing_023;
