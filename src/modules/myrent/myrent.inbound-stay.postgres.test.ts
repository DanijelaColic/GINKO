/**
 * Embedded Postgres: 021 overlap + stay UPDATE conflict (023 nije potreban).
 * Skip ako BOOKING_OVERLAP_EMBEDDED_POSTGRES nije postavljen.
 */
import { rm } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isBookingOverlapConflict } from '@/modules/booking/booking-overlap';

const embeddedPath = process.env.BOOKING_OVERLAP_EMBEDDED_POSTGRES;
const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../..',
);
const migration021 = readFileSync(
  path.join(root, 'supabase/migrations/021_booking_overlap_exclusion.sql'),
  'utf8',
);
const migration025 = readFileSync(
  path.join(root, 'supabase/migrations/025_myrent_inbound_stay_sync.sql'),
  'utf8',
);

type PgError = { code?: string; message?: string };
type PgClient = {
  connect: () => Promise<void>;
  end: () => Promise<void>;
  query: (
    sql: string,
    params?: unknown[],
  ) => Promise<{ rows: Array<Record<string, unknown>>; rowCount: number | null }>;
};
type EmbeddedServer = {
  initialise: () => Promise<void>;
  start: () => Promise<void>;
  stop: () => Promise<void>;
  createDatabase: (name: string) => Promise<void>;
  getPgClient: (database?: string) => PgClient;
};

const stubSql = `
  do $$ begin
    create role anon nologin;
    create role authenticated nologin;
    create role service_role nologin bypassrls;
  exception when duplicate_object then null; end $$;

  create table bookings (
    id uuid primary key default gen_random_uuid(),
    room_slug text not null,
    check_in date not null,
    check_out date not null,
    status text not null default 'pending'
      check (status in ('pending', 'confirmed', 'cancelled')),
    deposit numeric not null default 0,
    deposit_paid boolean not null default false,
    total_price numeric not null default 0,
    payment_hold_until timestamptz,
    constraint bookings_dates_valid check (check_out > check_in)
  );

  create table myrent_booking_sync (
    booking_id uuid primary key references bookings(id) on delete cascade,
    status text not null default 'live_ok',
    confirmed_live_sync boolean not null default true,
    myrent_rent_id text,
    updated_at timestamptz
  );
`;

describe.skipIf(!embeddedPath)(
  'inbound stay + 021 overlap u Postgresu',
  () => {
    let server: EmbeddedServer;
    let client: PgClient;
    const dataDir = '/tmp/ginko-inbound-stay-pg';

    beforeAll(async () => {
      await rm(dataDir, { recursive: true, force: true });
      const loaded = (await import(embeddedPath!)) as {
        default: new (options: Record<string, unknown>) => EmbeddedServer;
      };
      server = new loaded.default({
        databaseDir: dataDir,
        port: 54331,
        user: 'postgres',
        password: 'postgres',
        persistent: true,
        onLog: () => undefined,
        onError: () => undefined,
      });
      await server.initialise();
      await server.start();
      await server.createDatabase('stay');
      client = server.getPgClient('stay');
      await client.connect();
      await client.query(stubSql);
      await client.query(migration021);
      await client.query(migration025);
    }, 120_000);

    afterAll(async () => {
      await client?.end().catch(() => undefined);
      await server?.stop().catch(() => undefined);
      await rm(dataDir, { recursive: true, force: true });
    });

    it('025 grants: anon nema SELECT, service_role ima', async () => {
      const priv = await client.query(`
        select
          has_table_privilege('anon', 'public.myrent_inbound_stay_audit', 'select') as anon_select,
          has_table_privilege('authenticated', 'public.myrent_inbound_stay_audit', 'insert') as auth_insert,
          has_table_privilege('service_role', 'public.myrent_inbound_stay_audit', 'select') as sr_select,
          has_table_privilege('service_role', 'public.myrent_inbound_stay_audit', 'insert') as sr_insert
      `);
      expect(priv.rows[0]).toMatchObject({
        anon_select: false,
        auth_insert: false,
        sr_select: true,
        sr_insert: true,
      });
    });

    it('stay UPDATE u overlap → 23P01; deposit netaknut', async () => {
      await client.query('delete from myrent_inbound_stay_audit');
      await client.query('delete from myrent_booking_sync');
      await client.query('delete from bookings');

      const a = await client.query(
        `insert into bookings (room_slug, check_in, check_out, status, deposit, deposit_paid, total_price)
         values ('ginko-1', '2027-06-01', '2027-06-05', 'confirmed', 99, true, 300)
         returning id`,
      );
      await client.query(
        `insert into bookings (room_slug, check_in, check_out, status, deposit, deposit_paid, total_price)
         values ('ginko-1', '2027-06-10', '2027-06-12', 'confirmed', 40, true, 80)`,
      );

      const id = String(a.rows[0]!.id);
      let err: PgError | null = null;
      try {
        await client.query(
          `update bookings
              set check_in = '2027-06-09', check_out = '2027-06-11'
            where id = $1
              and status = 'confirmed'
              and check_in = '2027-06-01'
              and check_out = '2027-06-05'
              and room_slug = 'ginko-1'`,
          [id],
        );
      } catch (e) {
        err = e as PgError;
      }

      expect(isBookingOverlapConflict(err)).toBe(true);
      expect(err?.code).toBe('23P01');

      const row = await client.query(
        `select check_in::text, check_out::text, deposit::float8 as deposit, deposit_paid, total_price::float8 as total_price
           from bookings where id = $1`,
        [id],
      );
      expect(row.rows[0]).toMatchObject({
        check_in: '2027-06-01',
        check_out: '2027-06-05',
        deposit: 99,
        deposit_paid: true,
        total_price: 300,
      });
    });

    it('SPA mapiranje: ginko-spa-1 i ginko-spa-2 dijele occupancy (021)', async () => {
      await client.query('delete from bookings');
      await client.query(
        `insert into bookings (room_slug, check_in, check_out, status)
         values ('ginko-spa-1', '2027-07-01', '2027-07-04', 'confirmed')`,
      );
      let err: PgError | null = null;
      try {
        await client.query(
          `insert into bookings (room_slug, check_in, check_out, status)
           values ('ginko-spa-2', '2027-07-02', '2027-07-03', 'confirmed')`,
        );
      } catch (e) {
        err = e as PgError;
      }
      expect(err?.code).toBe('23P01');
    });

    it('023 outbound tablica nije potrebna za 025', async () => {
      const r = await client.query(
        `select to_regclass('public.myrent_outbound_cancel_sync') as outbound`,
      );
      expect(r.rows[0]?.outbound).toBeNull();
    });
  },
);
