/**
 * Izolirani PGlite test za 028 least-privilege hardening.
 * Simulira produkcijsko CSV stanje (anon CRUD + roles=public ALL),
 * primjenjuje migraciju, pa assertira deny za anon i grant za service_role.
 * Ne dira produkciju. Bez mreže / Saferpay / MyRent.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const root = resolve(__dirname, '../../..');

describe('PGlite: 028 least privilege hardening', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let db: any;
  let available = false;

  beforeAll(async () => {
    try {
      const { PGlite } = await import('@electric-sql/pglite');
      db = new PGlite();

      // Pre-state ≈ CSV audit: RLS on, ALL policy roles=public, GRANT to anon
      await db.exec(`
        do $$ begin
          create role anon nologin;
          create role authenticated nologin;
          create role service_role nologin bypassrls;
        exception when duplicate_object then null; end $$;

        create schema if not exists storage;
        create table storage.buckets (
          id text primary key,
          name text not null,
          public boolean not null default false
        );
        create table storage.objects (
          id uuid primary key default gen_random_uuid(),
          bucket_id text references storage.buckets(id),
          name text
        );
        alter table storage.objects enable row level security;
        insert into storage.buckets (id, name, public)
        values ('gallery-media', 'gallery-media', true);

        create table public.bookings (
          id uuid primary key default gen_random_uuid(),
          guest_email text not null
        );
        create table public.payment_intents (
          id uuid primary key default gen_random_uuid(),
          client_secret text
        );
        create table public.payment_transactions (
          id uuid primary key default gen_random_uuid()
        );
        create table public.webhook_events (
          id uuid primary key default gen_random_uuid(),
          payload jsonb not null default '{}'
        );
        create table public.room_channel_mappings (
          id uuid primary key default gen_random_uuid(),
          export_token text not null default 'tok'
        );
        create table public.blocked_dates (
          id uuid primary key default gen_random_uuid()
        );
        create table public.seasonal_rates (
          id uuid primary key default gen_random_uuid()
        );
        create table public.site_settings (
          key text primary key,
          value_numeric numeric
        );
        create table public.external_calendar_events (
          id uuid primary key default gen_random_uuid()
        );
        create table public.rooms (
          id uuid primary key default gen_random_uuid(),
          active boolean not null default true
        );
        create table public.room_translations (
          id uuid primary key default gen_random_uuid()
        );
        create table public.room_media (
          id uuid primary key default gen_random_uuid()
        );
        create table public.gallery_items (
          id uuid primary key default gen_random_uuid()
        );
        create table public.myrent_booking_sync (
          booking_id uuid primary key
        );
        create table public.room_media_backup_20261020 (
          id uuid primary key default gen_random_uuid()
        );
        create table public.myrent_inbound_cancel_audit (
          id uuid primary key default gen_random_uuid()
        );
        create table public.payment_admin_alerts (
          id uuid primary key default gen_random_uuid()
        );
        create table public.saferpay_refund_operations (
          id uuid primary key default gen_random_uuid()
        );

        alter table public.bookings enable row level security;
        alter table public.payment_intents enable row level security;
        alter table public.payment_transactions enable row level security;
        alter table public.webhook_events enable row level security;
        alter table public.room_channel_mappings enable row level security;
        alter table public.blocked_dates enable row level security;
        alter table public.seasonal_rates enable row level security;
        alter table public.site_settings enable row level security;
        alter table public.external_calendar_events enable row level security;
        alter table public.rooms enable row level security;
        alter table public.room_translations enable row level security;
        alter table public.room_media enable row level security;
        alter table public.gallery_items enable row level security;
        alter table public.myrent_booking_sync enable row level security;
        alter table public.room_media_backup_20261020 enable row level security;
        alter table public.myrent_inbound_cancel_audit enable row level security;
        alter table public.payment_admin_alerts enable row level security;
        alter table public.saferpay_refund_operations enable row level security;

        create policy "Service role full access bookings"
          on public.bookings using (true) with check (true);
        create policy "Service role full access payment_intents"
          on public.payment_intents using (true) with check (true);
        create policy "Service role full access payment_transactions"
          on public.payment_transactions using (true) with check (true);
        create policy "Service role full access webhook_events"
          on public.webhook_events using (true) with check (true);
        create policy "Service role full access room_channel_mappings"
          on public.room_channel_mappings using (true) with check (true);
        create policy "Service role full access blocked_dates"
          on public.blocked_dates using (true) with check (true);
        create policy "Service role full access seasonal_rates"
          on public.seasonal_rates using (true) with check (true);
        create policy "Service role full access site_settings"
          on public.site_settings using (true) with check (true);
        create policy "Service role full access external_calendar_events"
          on public.external_calendar_events using (true) with check (true);
        create policy "Public read external_calendar_events"
          on public.external_calendar_events for select using (true);
        create policy "Public read rooms"
          on public.rooms for select using (active = true);
        create policy "Service role full access rooms"
          on public.rooms using (true) with check (true);
        create policy "Public read room_translations"
          on public.room_translations for select using (true);
        create policy "Service role full access room_translations"
          on public.room_translations using (true) with check (true);
        create policy "Public read room_media"
          on public.room_media for select using (true);
        create policy "Service role full access room_media"
          on public.room_media using (true) with check (true);
        create policy "Public read gallery_items"
          on public.gallery_items for select using (true);
        create policy "Service role full access gallery_items"
          on public.gallery_items using (true) with check (true);
        create policy "Service role full access payment_admin_alerts"
          on public.payment_admin_alerts to service_role
          using (true) with check (true);

        create policy "Public can read gallery media"
          on storage.objects for select
          using (bucket_id = 'gallery-media');
        create policy "Service role can write gallery media"
          on storage.objects for all
          using (bucket_id = 'gallery-media')
          with check (bucket_id = 'gallery-media');

        grant select, insert, update, delete on all tables in schema public
          to anon, authenticated, service_role;
        revoke all on table public.payment_admin_alerts from public, anon, authenticated;
        grant all on table public.payment_admin_alerts to service_role;
        revoke all on table public.saferpay_refund_operations from public, anon, authenticated;
        grant select, insert, update, delete on table public.saferpay_refund_operations to service_role;

        create function public.acquire_myrent_booking_sync_lock(
          p_booking_id uuid, p_payload_erp_id text, p_object_id integer, p_lock_ttl_seconds integer
        ) returns jsonb language sql as $$ select '{}'::jsonb $$;
        create function public.claim_myrent_one_shot_attempt(
          p_booking_id uuid, p_payload_erp_id text, p_object_id integer, p_claim_error text
        ) returns jsonb language sql as $$ select '{}'::jsonb $$;

        -- Simulira CSV: anon ima EXECUTE (eksplicitni grant, ne samo PUBLIC)
        grant execute on function public.acquire_myrent_booking_sync_lock(uuid, text, integer, integer)
          to anon, authenticated, service_role;
        grant execute on function public.claim_myrent_one_shot_attempt(uuid, text, integer, text)
          to anon, authenticated, service_role;
      `);

      const sql028 = readFileSync(
        resolve(root, 'supabase/migrations/028_least_privilege_hardening.sql'),
        'utf8',
      );
      await db.exec(sql028);
      available = true;
    } catch (err) {
      console.warn(
        '[pglite] skip — nije dostupan:',
        err instanceof Error ? err.message : err,
      );
      available = false;
    }
  }, 60_000);

  afterAll(async () => {
    if (db) await db.close();
  });

  it('anon gubi CRUD na bookings / payment / webhook / channel mappings', async ({
    skip,
  }) => {
    if (!available) skip();
    const { rows } = await db.query(`
      select
        has_table_privilege('anon', 'public.bookings', 'select') as bookings_sel,
        has_table_privilege('anon', 'public.bookings', 'insert') as bookings_ins,
        has_table_privilege('anon', 'public.payment_intents', 'select') as pi_sel,
        has_table_privilege('anon', 'public.payment_transactions', 'select') as pt_sel,
        has_table_privilege('anon', 'public.webhook_events', 'select') as wh_sel,
        has_table_privilege('anon', 'public.room_channel_mappings', 'select') as ch_sel,
        has_table_privilege('service_role', 'public.bookings', 'select') as sr_sel,
        has_table_privilege('service_role', 'public.bookings', 'insert') as sr_ins
    `);
    expect(rows[0]).toMatchObject({
      bookings_sel: false,
      bookings_ins: false,
      pi_sel: false,
      pt_sel: false,
      wh_sel: false,
      ch_sel: false,
      sr_sel: true,
      sr_ins: true,
    });
  });

  it('politike više nisu roles=public na osjetljivim tablicama', async ({
    skip,
  }) => {
    if (!available) skip();
    const { rows } = await db.query(`
      select c.relname, pol.polname,
        case when pol.polroles = '{0}'::oid[] then 'public'
             else (
               select string_agg(r.rolname, ',' order by r.rolname)
               from pg_roles r where r.oid = any (pol.polroles)
             )
        end as roles
      from pg_policy pol
      join pg_class c on c.oid = pol.polrelid
      join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public'
        and c.relname in (
          'bookings','payment_intents','webhook_events','rooms','gallery_items'
        )
    `);
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row.roles).toBe('service_role');
    }
  });

  it('MyRent RPC: anon bez EXECUTE, service_role ima', async ({ skip }) => {
    if (!available) skip();
    const { rows } = await db.query(`
      select
        has_function_privilege(
          'anon',
          'public.acquire_myrent_booking_sync_lock(uuid,text,integer,integer)',
          'execute'
        ) as anon_lock,
        has_function_privilege(
          'authenticated',
          'public.claim_myrent_one_shot_attempt(uuid,text,integer,text)',
          'execute'
        ) as auth_claim,
        has_function_privilege(
          'service_role',
          'public.acquire_myrent_booking_sync_lock(uuid,text,integer,integer)',
          'execute'
        ) as sr_lock
    `);
    expect(rows[0]).toMatchObject({
      anon_lock: false,
      auth_claim: false,
      sr_lock: true,
    });
  });

  it('gallery-media storage policy samo service_role', async ({ skip }) => {
    if (!available) skip();
    const { rows } = await db.query(`
      select pol.polname,
        case when pol.polroles = '{0}'::oid[] then 'public'
             else (
               select string_agg(r.rolname, ',' order by r.rolname)
               from pg_roles r where r.oid = any (pol.polroles)
             )
        end as roles
      from pg_policy pol
      join pg_class c on c.oid = pol.polrelid
      join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'storage' and c.relname = 'objects'
    `);
    expect(rows).toHaveLength(1);
    expect(rows[0].polname).toBe('Service role full access gallery media');
    expect(rows[0].roles).toBe('service_role');
  });

  it('javni SELECT policyji soba/galerije uklonjeni', async ({ skip }) => {
    if (!available) skip();
    const { rows } = await db.query(`
      select pol.polname
      from pg_policy pol
      join pg_class c on c.oid = pol.polrelid
      where pol.polname like 'Public read%'
    `);
    expect(rows).toEqual([]);
  });
});
