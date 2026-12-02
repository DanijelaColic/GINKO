-- =============================================================================
-- READ-ONLY preflight PRIJE primjene 024
-- Supabase → SQL Editor → New query → zalijepi CIJELI file → Run
-- Ne mijenja podatke. Ne šalje Saferpay / MyRent zahtjeve.
-- Očekivano prije APPLY-a:
--   saferpay_refund_operations = NULL
--   claim_024 = NULL
--   payment_intents / payment_transactions / provider_* = postoje
--   claim_022 / myrent_payment_* = postoje (022 već na produ)
--   myrent_outbound_cancel = NULL (023 nije na produ)
-- =============================================================================

select
  current_setting('server_version') as server_version,
  now() at time zone 'utc' as checked_at_utc;

-- Preduvjeti za 024
select
  to_regclass('public.bookings') as bookings,
  to_regclass('public.payment_intents') as payment_intents,
  to_regclass('public.payment_transactions') as payment_transactions,
  exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'payment_intents'
      and column_name = 'provider_payment_id'
  ) as has_provider_payment_id,
  exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'payment_transactions'
      and column_name = 'provider_transaction_id'
  ) as has_provider_transaction_id;

-- 024 još NIJE primijenjena
select
  to_regclass('public.saferpay_refund_operations') as saferpay_refund_operations,
  to_regprocedure(
    'public.claim_saferpay_refund_operation(uuid,integer,text,text,text,uuid)'
  ) as claim_024,
  to_regprocedure(
    'public.reconcile_saferpay_refund_operation_manual(text,text,text,text,text,text)'
  ) as reconcile_024;

-- Kontekst do 022 (bez 023)
select
  to_regclass('public.myrent_payment_sync') as myrent_payment_sync,
  to_regclass('public.myrent_payment_refund_sync') as myrent_payment_refund_sync,
  to_regprocedure(
    'public.claim_myrent_payment_sync_attempt(uuid,text,integer,numeric,text)'
  ) as claim_022,
  to_regclass('public.myrent_outbound_cancel') as myrent_outbound_cancel_should_be_null;

-- Brojevi (bez PII) — samo orijentacija
select
  (select count(*)::int from payment_intents where status = 'succeeded') as succeeded_intents,
  (select count(*)::int from payment_transactions where type = 'refund' and status = 'succeeded') as succeeded_refund_txs;
