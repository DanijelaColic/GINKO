-- =============================================================================
-- READ-ONLY preflight PRIJE primjene 025 (MyRent inbound stay sync)
-- Supabase → SQL Editor → New query → zalijepi CIJELI file → Run
-- Ne mijenja podatke. Ne šalje MyRent / Saferpay zahtjeve. Ne pokreće refund.
-- Očekivano prije APPLY-a:
--   myrent_inbound_stay_audit = NULL
--   stay_sync_issue / stay_sync_checked_at = false
--   bookings_no_active_overlap (021) = true
--   myrent_payment_sync / claim_022 (022) = postoje
--   myrent_outbound_cancel* (023) = NULL
--   saferpay_refund_operations (024) = NULL ili postoji (oba OK; 025 ne ovisi)
-- =============================================================================

select
  current_setting('server_version') as server_version,
  now() at time zone 'utc' as checked_at_utc;

-- Preduvjeti
select
  to_regclass('public.bookings') as bookings,
  to_regclass('public.myrent_booking_sync') as myrent_booking_sync,
  exists (
    select 1 from pg_constraint
    where conname = 'bookings_no_active_overlap'
  ) as has_021_overlap,
  exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'bookings'
      and column_name = 'occupancy_unit'
  ) as has_occupancy_unit,
  exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'myrent_booking_sync'
      and column_name = 'seen_active_at'
  ) as has_019_seen_active_at,
  to_regclass('public.myrent_inbound_cancel_audit') as cancel_audit_017;

-- 022 payment sync (kompatibilnost; 025 ne dira te tablice)
select
  to_regclass('public.myrent_payment_sync') as myrent_payment_sync,
  to_regclass('public.myrent_payment_refund_sync') as myrent_payment_refund_sync,
  to_regprocedure(
    'public.claim_myrent_payment_sync_attempt(uuid,text,integer,numeric,text)'
  ) as claim_022;

-- 023 outbound NE smije biti pretpostavka ovog featurea
select
  to_regclass('public.myrent_outbound_cancel') as outbound_023_a,
  to_regclass('public.myrent_outbound_cancel_sync') as outbound_023_b;

-- 024 (opcionalno; 025 ne ovisi)
select
  to_regclass('public.saferpay_refund_operations') as saferpay_refund_024;

-- 025 još NIJE primijenjena
select
  to_regclass('public.myrent_inbound_stay_audit') as stay_audit_should_be_null,
  exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'myrent_booking_sync'
      and column_name = 'stay_sync_issue'
  ) as has_stay_sync_issue_should_be_false,
  exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'myrent_booking_sync'
      and column_name = 'stay_sync_checked_at'
  ) as has_stay_sync_checked_at_should_be_false;

-- Brojevi (bez PII) — orijentacija
select
  (select count(*)::int from public.bookings where status = 'confirmed') as confirmed_bookings,
  (select count(*)::int
     from public.myrent_booking_sync
    where status = 'live_ok' and confirmed_live_sync = true) as live_ok_sync_rows;
