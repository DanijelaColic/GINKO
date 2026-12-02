-- ROLLBACK: 022 MyRent payment one-shot claim + transitions + refund ledger
-- Pokreni RUČNO samo ako treba poništiti 022 PRIJE nego što produkcijski
-- kod počne ovisiti o claim_*/transition_*/reconcile_* RPC-ima / refund tablici.
-- Ne briše myrent_payment_sync (018) niti acquire_myrent_payment_sync_lock.
-- Stupci myrent_payment_confirmed / reconcile_audit na 018 tablici ostaju
-- (bezopasni defaulti); ukloni ih ručno samo ako je nužno.

begin;

drop function if exists public.claim_myrent_payment_refund_sync_attempt(
  uuid, text, text, integer, numeric, text, integer
);
-- stari potpis bez currency_id (ako je ikad primijenjen)
drop function if exists public.claim_myrent_payment_refund_sync_attempt(
  uuid, text, text, integer, numeric, text
);

drop function if exists public.transition_myrent_payment_refund_sync_status(
  text, text, uuid, text, integer, numeric, text, boolean, text, integer
);

drop function if exists public.claim_myrent_payment_sync_attempt(
  uuid, text, integer, numeric, text
);

drop function if exists public.reconcile_myrent_payment_sync_manual(
  uuid, text, text, text, boolean
);

drop function if exists public.transition_myrent_payment_sync_status(
  uuid, text, text, integer, numeric, text, boolean, text
);

drop table if exists public.myrent_payment_refund_sync;

-- 018 tablica + acquire_myrent_payment_sync_lock ostaju netaknuti.

commit;
