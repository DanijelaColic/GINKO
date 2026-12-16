-- =============================================================================
-- 028 VERIFY (READ-ONLY) — pokrenuti NAKON primjene 028.
-- Ne vraća goste, tokene, payload ni ključeve.
-- Očekivano: svi anon_*/authenticated_* = false; service_role_* = true;
--             politike roles=service_role; anon ne smije EXECUTE na MyRent RPC.
-- =============================================================================

with roles as (
  select rolname::text as role_name,
         rolbypassrls::text as bypassrls
  from pg_roles
  where rolname in ('anon', 'authenticated', 'service_role', 'postgres')
),
tables as (
  select c.oid, n.nspname as schema_name, c.relname as table_name,
         c.relrowsecurity as rls_on
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public'
    and c.relkind = 'r'
    and c.relname = any (array[
      'blocked_dates','bookings','external_calendar_events','gallery_items',
      'payment_intents','payment_transactions','room_channel_mappings',
      'room_media','room_translations','rooms','seasonal_rates',
      'site_settings','webhook_events','room_media_backup_20261020',
      'payment_admin_alerts','saferpay_refund_operations','myrent_booking_sync',
      'myrent_inbound_cancel_audit','myrent_inbound_stay_audit',
      'myrent_payment_sync','myrent_payment_refund_sync',
      'myrent_outbound_cancel_sync','myrent_outbound_cancel_audit'
    ])
)
select * from (
  select
    '1_role'::text as section,
    role_name as object_name,
    'bypassrls=' || bypassrls as detail,
    null::text as anon_select, null::text as anon_insert,
    null::text as anon_update, null::text as anon_delete,
    null::text as authenticated_select, null::text as authenticated_insert,
    null::text as authenticated_update, null::text as authenticated_delete,
    null::text as service_role_select,
    null::text as fail_hint
  from roles

  union all

  select
    '2_grant',
    schema_name || '.' || table_name,
    'rls=' || rls_on::text,
    has_table_privilege('anon', oid, 'SELECT')::text,
    has_table_privilege('anon', oid, 'INSERT')::text,
    has_table_privilege('anon', oid, 'UPDATE')::text,
    has_table_privilege('anon', oid, 'DELETE')::text,
    has_table_privilege('authenticated', oid, 'SELECT')::text,
    has_table_privilege('authenticated', oid, 'INSERT')::text,
    has_table_privilege('authenticated', oid, 'UPDATE')::text,
    has_table_privilege('authenticated', oid, 'DELETE')::text,
    has_table_privilege('service_role', oid, 'SELECT')::text,
    case
      when has_table_privilege('anon', oid, 'SELECT')
        or has_table_privilege('anon', oid, 'INSERT')
        or has_table_privilege('anon', oid, 'UPDATE')
        or has_table_privilege('anon', oid, 'DELETE')
        or has_table_privilege('authenticated', oid, 'SELECT')
        or has_table_privilege('authenticated', oid, 'INSERT')
        or has_table_privilege('authenticated', oid, 'UPDATE')
        or has_table_privilege('authenticated', oid, 'DELETE')
        then 'FAIL: anon/authenticated still has table privilege'
      when not has_table_privilege('service_role', oid, 'SELECT')
        then 'FAIL: service_role lost SELECT'
      else 'ok'
    end
  from tables

  union all

  select
    '3_policy',
    n.nspname || '.' || c.relname || ' :: ' || pol.polname,
    case pol.polcmd
      when 'r' then 'SELECT' when 'a' then 'INSERT'
      when 'w' then 'UPDATE' when 'd' then 'DELETE'
      when '*' then 'ALL' else pol.polcmd::text
    end
    || ' roles=' ||
    case when pol.polroles = '{0}'::oid[] then 'public'
         else coalesce((
           select string_agg(r.rolname, ',' order by r.rolname)
           from pg_roles r where r.oid = any (pol.polroles)
         ), '')
    end
    || ' using=' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '(none)'),
    null, null, null, null, null, null, null, null, null,
    case
      when pol.polroles = '{0}'::oid[]
        and (n.nspname = 'public' or (
          n.nspname = 'storage' and c.relname = 'objects'
          and (
            coalesce(pg_get_expr(pol.polqual, pol.polrelid), '') ilike '%gallery-media%'
            or pol.polname ilike '%gallery%'
          )
        ))
        then 'FAIL: policy still roles=public'
      when pol.polroles <> '{0}'::oid[]
        and not exists (
          select 1 from pg_roles r
          where r.oid = any (pol.polroles) and r.rolname = 'service_role'
        )
        and n.nspname = 'public'
        then 'WARN: no service_role on policy'
      else 'ok'
    end
  from pg_policy pol
  join pg_class c on c.oid = pol.polrelid
  join pg_namespace n on n.oid = c.relnamespace
  where (n.nspname = 'public' and c.relname = any (array[
      'blocked_dates','bookings','external_calendar_events','gallery_items',
      'payment_intents','payment_transactions','room_channel_mappings',
      'room_media','room_translations','rooms','seasonal_rates',
      'site_settings','webhook_events','room_media_backup_20261020',
      'payment_admin_alerts','saferpay_refund_operations','myrent_booking_sync',
      'myrent_inbound_cancel_audit'
    ]))
     or (n.nspname = 'storage' and c.relname = 'objects'
         and (
           coalesce(pg_get_expr(pol.polqual, pol.polrelid), '') ilike '%gallery-media%'
           or coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '') ilike '%gallery-media%'
           or pol.polname ilike '%gallery%'
         ))

  union all

  select
    '4_storage_bucket',
    id,
    'public=' || public::text,
    has_table_privilege('anon', 'storage.objects'::regclass, 'SELECT')::text,
    has_table_privilege('anon', 'storage.objects'::regclass, 'INSERT')::text,
    has_table_privilege('anon', 'storage.objects'::regclass, 'UPDATE')::text,
    has_table_privilege('anon', 'storage.objects'::regclass, 'DELETE')::text,
    null, null, null, null,
    has_table_privilege('service_role', 'storage.objects'::regclass, 'SELECT')::text,
    'info: table grants on storage.objects may stay; gallery policies must be service_role only'
  from storage.buckets
  where id = 'gallery-media'

  union all

  select
    '5_fn_exec',
    n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')',
    'security_definer=' || p.prosecdef::text,
    has_function_privilege('anon', p.oid, 'EXECUTE')::text,
    null, null, null,
    has_function_privilege('authenticated', p.oid, 'EXECUTE')::text,
    null, null, null,
    has_function_privilege('service_role', p.oid, 'EXECUTE')::text,
    case
      when has_function_privilege('anon', p.oid, 'EXECUTE')
        or has_function_privilege('authenticated', p.oid, 'EXECUTE')
        then 'FAIL: anon/authenticated can EXECUTE'
      when not has_function_privilege('service_role', p.oid, 'EXECUTE')
        then 'FAIL: service_role lost EXECUTE'
      else 'ok'
    end
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public'
    and p.proname in (
      'acquire_myrent_booking_sync_lock',
      'claim_myrent_one_shot_attempt'
    )

  union all

  select
    '6_anon_any_exec',
    n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')',
    'security_definer=' || p.prosecdef::text,
    'true', null, null, null,
    has_function_privilege('authenticated', p.oid, 'EXECUTE')::text,
    null, null, null,
    has_function_privilege('service_role', p.oid, 'EXECUTE')::text,
    'FAIL: unexpected anon EXECUTE after 028'
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public'
    and has_function_privilege('anon', p.oid, 'EXECUTE')
) report
order by section, object_name;

-- Sažetak: broj FAIL redova (očekivano 0)
select count(*) as fail_rows
from (
  -- reuse compact check
  select 1
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public'
    and c.relkind = 'r'
    and c.relname in (
      'bookings','payment_intents','payment_transactions','webhook_events',
      'room_channel_mappings','blocked_dates','seasonal_rates','site_settings',
      'external_calendar_events','rooms','room_translations','room_media',
      'gallery_items','myrent_booking_sync'
    )
    and (
      has_table_privilege('anon', c.oid, 'SELECT')
      or has_table_privilege('anon', c.oid, 'INSERT')
      or has_table_privilege('anon', c.oid, 'UPDATE')
      or has_table_privilege('anon', c.oid, 'DELETE')
    )
) x;
