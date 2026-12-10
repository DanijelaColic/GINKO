-- Aditivno: stay audit noći + ugovorena cijena (Ginko) + observed MyRent price_sum.
-- Ne primjenjuj na produkciju bez odobrenja.
-- Ne dira payment_*, deposit, outbound cancel.

alter table public.myrent_inbound_stay_audit
  add column if not exists previous_nights integer;

alter table public.myrent_inbound_stay_audit
  add column if not exists new_nights integer;

alter table public.myrent_inbound_stay_audit
  add column if not exists previous_total_price numeric(12, 2);

alter table public.myrent_inbound_stay_audit
  add column if not exists new_total_price numeric(12, 2);

-- Observed MyRent rent_get.price_sum (ne automatski upis u bookings.total_price
-- dok semantika nije potvrđena s MyRent podrškom).
alter table public.myrent_inbound_stay_audit
  add column if not exists myrent_price_sum numeric(12, 2);

alter table public.myrent_inbound_stay_audit
  add column if not exists myrent_currency_code text;

comment on column public.myrent_inbound_stay_audit.previous_nights is
  'Ginko nights prije stay sync UPDATE-a.';
comment on column public.myrent_inbound_stay_audit.new_nights is
  'Ginko nights nakon stay sync UPDATE-a (kalendarski check_out - check_in).';
comment on column public.myrent_inbound_stay_audit.previous_total_price is
  'Ginko total_price prije stay synca (ne Saferpay).';
comment on column public.myrent_inbound_stay_audit.new_total_price is
  'Ginko total_price nakon stay synca (trenutačno ne prepisujemo iz MyRent).';
comment on column public.myrent_inbound_stay_audit.myrent_price_sum is
  'Observed rent_get.price_sum; audit-only dok total_price sync nije odobren.';
comment on column public.myrent_inbound_stay_audit.myrent_currency_code is
  'Observed rent_get.currency_code (npr. EUR).';
