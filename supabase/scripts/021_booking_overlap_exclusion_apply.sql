-- Ručni primjer migracije 021 za Supabase SQL Editor.
-- Nije u supabase/migrations, pa se ne primjenjuje sam.
-- Zalijepi cijeli file i pokreni ga jednom. Nemoj ga izvršavati naredbu po naredbu.
--
-- BEGIN/COMMIT drže create extension, guard i constraint u jednoj transakciji.
-- lock_timeout 5s i statement_timeout 60s prekidaju čekanje na zaključavanje tablice.
-- Ako CHECK datuma nije validiran, ili occupancy_unit / bookings_no_active_overlap
-- već postoje, skripta staje prije izmjene sheme.
-- Ako guard baci iznimku, COMMIT se ne izvrši i ništa od ovog filea ne ostane.
-- Rollback zasebnog scenarija je supabase/scripts/021_booking_overlap_exclusion_rollback.sql.

begin;

set local lock_timeout = '5s';
set local statement_timeout = '60s';

do $column_guard$
declare
  missing_not_null text;
  date_check text;
  date_check_valid boolean;
begin
  select string_agg(need.attname, ', ' order by need.attname)
    into missing_not_null
  from (
    values ('room_slug'), ('status'), ('check_in'), ('check_out')
  ) as need(attname)
  left join pg_attribute a
    on a.attrelid = 'public.bookings'::regclass
   and a.attname = need.attname
   and a.attnum > 0
   and not a.attisdropped
   and a.attnotnull
  where a.attname is null;

  if missing_not_null is not null then
    raise exception
      'bookings nema NOT NULL za: %. Constraint nije dodan.',
      missing_not_null;
  end if;

  select pg_get_constraintdef(oid), convalidated
    into date_check, date_check_valid
  from pg_constraint
  where conrelid = 'public.bookings'::regclass
    and contype = 'c'
    and pg_get_constraintdef(oid) ~* 'check_out\s*>\s*check_in'
  limit 1;

  if date_check is null then
    raise exception
      'Nedostaje CHECK (check_out > check_in). Constraint nije dodan.';
  end if;

  if date_check_valid is not true then
    raise exception
      'CHECK (check_out > check_in) nije validiran. Constraint nije dodan.';
  end if;

  if exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'bookings'
      and column_name = 'occupancy_unit'
  ) then
    raise exception
      'occupancy_unit već postoji. Constraint nije dodan.';
  end if;

  if exists (
    select 1
    from pg_constraint
    where conrelid = 'public.bookings'::regclass
      and conname = 'bookings_no_active_overlap'
  ) then
    raise exception
      'bookings_no_active_overlap već postoji. Constraint nije dodan.';
  end if;
end
$column_guard$;

create schema if not exists extensions;

create extension if not exists btree_gist with schema extensions;

set local search_path = public, extensions;

do $guard$
declare
  overlap_count int;
  sample text;
begin
  if exists (
    select 1
    from public.bookings
    where status not in ('pending', 'confirmed', 'cancelled')
  ) then
    raise exception
      'bookings.status ima vrijednost izvan pending, confirmed, cancelled. Constraint nije dodan.';
  end if;

  select count(*) into overlap_count
  from public.bookings a
  join public.bookings b
    on a.id < b.id
   and a.status in ('pending', 'confirmed')
   and b.status in ('pending', 'confirmed')
   and (
     case
       when a.room_slug in ('ginko-spa-1', 'ginko-spa-2') then 'unit:7460'
       else 'room:' || a.room_slug
     end
   ) = (
     case
       when b.room_slug in ('ginko-spa-1', 'ginko-spa-2') then 'unit:7460'
       else 'room:' || b.room_slug
     end
   )
   and daterange(a.check_in, a.check_out, '[)')
       && daterange(b.check_in, b.check_out, '[)');

  if overlap_count > 0 then
    select string_agg(line, E'\n') into sample
    from (
      select format(
        'REZ-%s %s %s %s→%s  |  REZ-%s %s %s %s→%s',
        upper(left(a.id::text, 8)),
        a.room_slug,
        a.status,
        a.check_in,
        a.check_out,
        upper(left(b.id::text, 8)),
        b.room_slug,
        b.status,
        b.check_in,
        b.check_out
      ) as line
      from public.bookings a
      join public.bookings b
        on a.id < b.id
       and a.status in ('pending', 'confirmed')
       and b.status in ('pending', 'confirmed')
       and (
         case
           when a.room_slug in ('ginko-spa-1', 'ginko-spa-2') then 'unit:7460'
           else 'room:' || a.room_slug
         end
       ) = (
         case
           when b.room_slug in ('ginko-spa-1', 'ginko-spa-2') then 'unit:7460'
           else 'room:' || b.room_slug
         end
       )
       and daterange(a.check_in, a.check_out, '[)')
           && daterange(b.check_in, b.check_out, '[)')
      limit 10
    ) found;

    raise exception
      'Aktivnih preklapanja: %. Constraint nije dodan. Prvo otkaži jedan red iz para.%',
      overlap_count,
      E'\n' || coalesce(sample, '');
  end if;
end
$guard$;

alter table public.bookings
  add column if not exists occupancy_unit text
  generated always as (
    case
      when room_slug in ('ginko-spa-1', 'ginko-spa-2') then 'unit:7460'
      else 'room:' || room_slug
    end
  ) stored;

alter table public.bookings
  drop constraint if exists bookings_no_active_overlap;

alter table public.bookings
  add constraint bookings_no_active_overlap
  exclude using gist (
    occupancy_unit with =,
    daterange(check_in, check_out, '[)') with &&
  )
  where (status in ('pending', 'confirmed'));

comment on column public.bookings.occupancy_unit is
  'Fizička jedinica za zabranu preklapanja. SPA 1 i SPA 2 su unit:7460.';

comment on constraint bookings_no_active_overlap on public.bookings is
  'pending i confirmed ne smiju dijeliti jedinicu i [check_in, check_out). cancelled smije.';

commit;
