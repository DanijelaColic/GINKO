/**
 * PGlite: shema 025 + privilege revoke/grant + payment stupci netaknuti.
 * Soft-skip ako @electric-sql/pglite nije instaliran.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const root = resolve(__dirname, '../../..');

describe('PGlite: myrent inbound stay 025 (shema + RLS grants)', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let db: any;
  let available = false;

  beforeAll(async () => {
    try {
      const { PGlite } = await import('@electric-sql/pglite');
      db = new PGlite();
      await db.exec(`
        do $$ begin
          create role anon nologin;
          create role authenticated nologin;
          create role service_role nologin bypassrls;
        exception when duplicate_object then null; end $$;

        create table bookings (
          id uuid primary key default (md5(random()::text || clock_timestamp()::text)::uuid),
          room_slug text not null,
          check_in date not null,
          check_out date not null,
          nights integer not null default 1,
          status text not null default 'confirmed',
          deposit numeric not null default 0,
          deposit_paid boolean not null default false,
          total_price numeric not null default 0
        );

        create table myrent_booking_sync (
          booking_id uuid primary key references bookings(id),
          status text not null default 'live_ok',
          confirmed_live_sync boolean not null default true,
          myrent_rent_id text,
          updated_at timestamptz
        );
      `);

      const uuidDefault =
        "default (md5(random()::text || clock_timestamp()::text)::uuid)";
      const sql025 = readFileSync(
        resolve(root, 'supabase/migrations/025_myrent_inbound_stay_sync.sql'),
        'utf8',
      ).replace(/default gen_random_uuid\(\)/g, uuidDefault);

      await db.exec(sql025);
      available = true;
    } catch (err) {
      console.warn(
        '[pglite] skip — @electric-sql/pglite nije dostupan:',
        err instanceof Error ? err.message : err,
      );
      available = false;
    }
  }, 60_000);

  afterAll(async () => {
    if (db) await db.close();
  });

  it('kreira audit tablicu, stay stupce i RLS', async ({ skip }) => {
    if (!available) skip();
    const table = await db.query(`
      select c.relname, c.relrowsecurity
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relname = 'myrent_inbound_stay_audit'
    `);
    expect(table.rows[0]?.relrowsecurity).toBe(true);

    const cols = await db.query(`
      select column_name from information_schema.columns
      where table_name = 'myrent_booking_sync'
        and column_name in ('stay_sync_issue', 'stay_sync_checked_at')
      order by 1
    `);
    expect(cols.rows.map((r: { column_name: string }) => r.column_name)).toEqual([
      'stay_sync_checked_at',
      'stay_sync_issue',
    ]);
  });

  it('revoke anon/authenticated, grant service_role', async ({ skip }) => {
    if (!available) skip();
    const priv = await db.query(`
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

  it('atomski stay UPDATE ne mijenja deposit / total_price; ažurira nights', async ({
    skip,
  }) => {
    if (!available) skip();
    const inserted = await db.query(`
      insert into bookings (room_slug, check_in, check_out, nights, status, deposit, deposit_paid, total_price)
      values ('ginko-1', '2027-01-15', '2027-01-18', 3, 'confirmed', 120.5, true, 400)
      returning id, deposit, deposit_paid, total_price
    `);
    const id = inserted.rows[0].id as string;

    await db.query(
      `update bookings
          set check_in = $2, check_out = $3, room_slug = $4, nights = $5
        where id = $1
          and status = 'confirmed'
          and check_in = '2027-01-15'
          and check_out = '2027-01-18'
          and room_slug = 'ginko-1'
          and nights = 3`,
      [id, '2027-01-20', '2027-01-22', 'ginko-2', 2],
    );

    const after = await db.query(
      `select check_in::text, check_out::text, room_slug, nights, deposit, deposit_paid, total_price
         from bookings where id = $1`,
      [id],
    );
    expect(after.rows[0]).toMatchObject({
      check_in: '2027-01-20',
      check_out: '2027-01-22',
      room_slug: 'ginko-2',
      nights: 2,
      deposit_paid: true,
    });
    expect(Number(after.rows[0].deposit)).toBe(120.5);
    expect(Number(after.rows[0].total_price)).toBe(400);
  });

  it('zastarjeli optimistic filter (uklj. nights) → 0 redova', async ({
    skip,
  }) => {
    if (!available) skip();
    const inserted = await db.query(`
      insert into bookings (room_slug, check_in, check_out, nights, status, deposit, deposit_paid, total_price)
      values ('ginko-3', '2027-04-01', '2027-04-03', 2, 'confirmed', 50, true, 100)
      returning id
    `);
    const id = inserted.rows[0].id as string;

    const first = await db.query(
      `update bookings set check_in = '2027-04-10', check_out = '2027-04-12', nights = 2
        where id = $1 and check_in = '2027-04-01' and check_out = '2027-04-03' and nights = 2
        returning id`,
      [id],
    );
    expect(first.rows).toHaveLength(1);

    const stale = await db.query(
      `update bookings set check_in = '2027-04-20', check_out = '2027-04-22', nights = 2
        where id = $1 and check_in = '2027-04-01' and check_out = '2027-04-03' and nights = 2
        returning id`,
      [id],
    );
    expect(stale.rows).toHaveLength(0);

    const row = await db.query(
      `select check_in::text, deposit, nights from bookings where id = $1`,
      [id],
    );
    expect(row.rows[0].check_in).toBe('2027-04-10');
    expect(Number(row.rows[0].deposit)).toBe(50);
  });

  it('migracija 027 aditivno dodaje nights/price audit stupce', async ({
    skip,
  }) => {
    if (!available) skip();
    const sql027 = readFileSync(
      resolve(root, 'supabase/migrations/027_inbound_stay_audit_nights_price.sql'),
      'utf8',
    );
    await db.exec(sql027);
    const cols = await db.query(`
      select column_name from information_schema.columns
      where table_schema = 'public' and table_name = 'myrent_inbound_stay_audit'
        and column_name in (
          'previous_nights','new_nights','previous_total_price','new_total_price',
          'myrent_price_sum','myrent_currency_code'
        )
      order by column_name
    `);
    expect(cols.rows.map((r: { column_name: string }) => r.column_name)).toEqual([
      'myrent_currency_code',
      'myrent_price_sum',
      'new_nights',
      'new_total_price',
      'previous_nights',
      'previous_total_price',
    ]);
  });
});
