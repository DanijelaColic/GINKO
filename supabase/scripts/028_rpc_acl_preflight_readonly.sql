-- READ-ONLY: stvarni ACL za dvije MyRent RPC funkcije.
-- proacl NULL = default (EXECUTE za PUBLIC).
-- Nemoj grantati PUBLIC u rollbacku ako ovdje nema PUBLIC u ACL-u.

select
  p.proname,
  pg_get_function_identity_arguments(p.oid) as args,
  case
    when p.proacl is null then '(null → default EXECUTE for PUBLIC)'
    else p.proacl::text
  end as proacl,
  (p.proacl is null) as default_public_execute,
  exists (
    select 1
    from unnest(coalesce(p.proacl, array[]::aclitem[])) a
    where a::text like '%=X/%'
       or a::text like '%=X'
  ) as any_public_style_execute_acl,
  has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
  has_function_privilege('authenticated', p.oid, 'EXECUTE') as authenticated_exec,
  has_function_privilege('service_role', p.oid, 'EXECUTE') as service_role_exec,
  has_function_privilege('postgres', p.oid, 'EXECUTE') as postgres_exec
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname in (
    'acquire_myrent_booking_sync_lock',
    'claim_myrent_one_shot_attempt'
  )
order by 1;
