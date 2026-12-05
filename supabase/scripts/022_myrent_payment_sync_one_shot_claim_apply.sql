-- APPLY: 022 MyRent payment one-shot claim + controlled transitions + refund ledger
-- Pokreni RUČNO u Supabase SQL Editoru NAKON odobrenja.
-- Preduvjet: 018 već primijenjena.
-- Napomena: SQL Editor ne podržava psql \i — zalijepi cijeli sadržaj
--   supabase/migrations/022_myrent_payment_sync_one_shot_claim.sql
-- između oznaka APPLY_022_BODY ispod, unutar iste transakcije.

begin;

-- === preflight: 018 objekti ===
do $$
begin
  if to_regclass('public.myrent_payment_sync') is null then
    raise exception 'ABORT: myrent_payment_sync ne postoji (018 nije primijenjena)';
  end if;
  if to_regprocedure(
    'public.acquire_myrent_payment_sync_lock(uuid,text,integer,numeric,integer)'
  ) is null then
    raise exception 'ABORT: acquire_myrent_payment_sync_lock ne postoji';
  end if;
end $$;

-- === preflight: 022 još nije primijenjena ===
do $$
begin
  if to_regclass('public.myrent_payment_refund_sync') is not null then
    raise exception 'ABORT: myrent_payment_refund_sync već postoji';
  end if;
  if to_regprocedure(
    'public.claim_myrent_payment_sync_attempt(uuid,text,integer,numeric,text)'
  ) is not null then
    raise exception 'ABORT: claim_myrent_payment_sync_attempt već postoji';
  end if;
  if to_regprocedure(
    'public.transition_myrent_payment_sync_status(uuid,text,text,integer,numeric,text,boolean,text)'
  ) is not null then
    raise exception 'ABORT: transition_myrent_payment_sync_status već postoji';
  end if;
end $$;

-- >>> APPLY_022_BODY: zalijepi cijeli 022_myrent_payment_sync_one_shot_claim.sql ovdje <<<

-- === hardening grantova (usklađeno s migracijom; idempotentno) ===
revoke all on table public.myrent_payment_sync from public, anon, authenticated;
revoke all on table public.myrent_payment_refund_sync from public, anon, authenticated;
grant all on table public.myrent_payment_sync to service_role;
grant all on table public.myrent_payment_refund_sync to service_role;

revoke all on function public.transition_myrent_payment_sync_status(
  uuid, text, text, integer, numeric, text, boolean, text
) from public, anon, authenticated;
grant execute on function public.transition_myrent_payment_sync_status(
  uuid, text, text, integer, numeric, text, boolean, text
) to service_role;

revoke all on function public.reconcile_myrent_payment_sync_manual(
  uuid, text, text, text, boolean
) from public, anon, authenticated;
grant execute on function public.reconcile_myrent_payment_sync_manual(
  uuid, text, text, text, boolean
) to service_role;

revoke all on function public.claim_myrent_payment_sync_attempt(
  uuid, text, integer, numeric, text
) from public, anon, authenticated;
grant execute on function public.claim_myrent_payment_sync_attempt(
  uuid, text, integer, numeric, text
) to service_role;

revoke all on function public.transition_myrent_payment_refund_sync_status(
  text, text, uuid, text, integer, numeric, text, boolean, text, integer
) from public, anon, authenticated;
grant execute on function public.transition_myrent_payment_refund_sync_status(
  text, text, uuid, text, integer, numeric, text, boolean, text, integer
) to service_role;

revoke all on function public.claim_myrent_payment_refund_sync_attempt(
  uuid, text, text, integer, numeric, text, integer
) from public, anon, authenticated;
grant execute on function public.claim_myrent_payment_refund_sync_attempt(
  uuid, text, text, integer, numeric, text, integer
) to service_role;

revoke all on function public.acquire_myrent_payment_sync_lock(
  uuid, text, integer, numeric, integer
) from public, anon, authenticated;
grant execute on function public.acquire_myrent_payment_sync_lock(
  uuid, text, integer, numeric, integer
) to service_role;

commit;
