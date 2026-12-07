/**
 * Stvarni Postgres (PGlite) za migraciju 023.
 * PGlite je jedna konekcija — paralelni unique race je u
 * myrent.outbound-cancel.postgres.test.ts. Ovdje: serijski claim,
 * zaštita uncertain / live_ok i da druge SQL greške nisu claimed:false.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const root = resolve(__dirname, '../../..');
const uuidDefault =
  "default (md5(random()::text || clock_timestamp()::text)::uuid)";

type PgErr = { code?: string; message?: string };

describe('PGlite: outbound cancel claim 023', () => {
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

        create table bookings (id uuid primary key);
      `);

      const sql023 = readFileSync(
        resolve(root, 'supabase/migrations/023_myrent_outbound_cancel_sync.sql'),
        'utf8',
      ).replace(/default gen_random_uuid\(\)/g, uuidDefault);

      await db.exec(sql023);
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

  async function seedBooking(): Promise<string> {
    const id = crypto.randomUUID();
    await db.query(`insert into bookings(id) values ($1::uuid)`, [id]);
    return id;
  }

  function sqlError(err: unknown): PgErr {
    return err as PgErr;
  }

  it('drugi claim istog bookinga ostaje uncertain i claimed:false', async () => {
    if (!available) return;
    const booking = await seedBooking();
    const first = await db.query(
      `select claim_myrent_outbound_cancel_sync_attempt($1::uuid, 'rent-1', 'guid-1') as r`,
      [booking],
    );
    expect(first.rows[0].r.claimed).toBe(true);
    expect(first.rows[0].r.existing.status).toBe('uncertain');

    const second = await db.query(
      `select claim_myrent_outbound_cancel_sync_attempt($1::uuid, 'rent-1', 'guid-1') as r`,
      [booking],
    );
    expect(second.rows[0].r.claimed).toBe(false);
    expect(second.rows[0].r.reason).toBe('already_claimed');
    expect(second.rows[0].r.existing.status).toBe('uncertain');
    expect(second.rows[0].r.existing.attempt_count).toBe(1);
  });

  it('live_ok se ne smije ponovno claimati ni prepisati', async () => {
    if (!available) return;
    const booking = await seedBooking();
    await db.query(
      `select claim_myrent_outbound_cancel_sync_attempt($1::uuid, 'rent-2', 'guid-2') as r`,
      [booking],
    );
    await db.query(
      `select transition_myrent_outbound_cancel_sync(
         $1::uuid, 'live_ok', 'rent-2', 'guid-2', null, 1, true, false, null
       )`,
      [booking],
    );

    const again = await db.query(
      `select claim_myrent_outbound_cancel_sync_attempt($1::uuid, 'rent-2', 'guid-2') as r`,
      [booking],
    );
    expect(again.rows[0].r.claimed).toBe(false);
    expect(again.rows[0].r.reason).toBe('already_synced');

    await expect(
      db.query(
        `select transition_myrent_outbound_cancel_sync(
           $1::uuid, 'pending', 'rent-2', 'guid-2', 'nope', 2, false, true, null
         )`,
        [booking],
      ),
    ).rejects.toThrow(/illegal_outbound_cancel_transition:live_ok->pending/);

    const row = await db.query(
      `select status, myrent_cancel_confirmed from myrent_outbound_cancel_sync where booking_id = $1::uuid`,
      [booking],
    );
    expect(row.rows[0].status).toBe('live_ok');
    expect(row.rows[0].myrent_cancel_confirmed).toBe(true);
  });

  it('uncertain se ne smije vratiti u pending', async () => {
    if (!available) return;
    const booking = await seedBooking();
    await db.query(
      `select claim_myrent_outbound_cancel_sync_attempt($1::uuid, 'rent-3', 'guid-3') as r`,
      [booking],
    );
    await expect(
      db.query(
        `select transition_myrent_outbound_cancel_sync(
           $1::uuid, 'pending', 'rent-3', 'guid-3', 'nope', 1, false, true, null
         )`,
        [booking],
      ),
    ).rejects.toThrow(/illegal_outbound_cancel_transition:uncertain->pending/);

    const row = await db.query(
      `select status from myrent_outbound_cancel_sync where booking_id = $1::uuid`,
      [booking],
    );
    expect(row.rows[0].status).toBe('uncertain');
  });

  it('FK i tuđi unique nisu claimed:false', async () => {
    if (!available) return;
    const missing = crypto.randomUUID();
    try {
      await db.query(
        `select claim_myrent_outbound_cancel_sync_attempt($1::uuid, 'rent-x', 'guid-x') as r`,
        [missing],
      );
      throw new Error('expected foreign key error');
    } catch (err) {
      const pg = sqlError(err);
      const text = `${pg.code ?? ''} ${pg.message ?? ''}`;
      expect(text).toMatch(/23503|foreign key/i);
      expect(text).not.toMatch(/"claimed":false|claimed: false/);
    }

    await db.exec(`
      alter table public.myrent_outbound_cancel_sync
        add constraint myrent_outbound_cancel_sync_guid_unique unique (myrent_rent_guid);
    `);
    try {
      const a = await seedBooking();
      const b = await seedBooking();
      const first = await db.query(
        `select claim_myrent_outbound_cancel_sync_attempt($1::uuid, 'rent-a', 'shared-guid') as r`,
        [a],
      );
      expect(first.rows[0].r.claimed).toBe(true);
      try {
        await db.query(
          `select claim_myrent_outbound_cancel_sync_attempt($1::uuid, 'rent-b', 'shared-guid') as r`,
          [b],
        );
        throw new Error('expected unique violation');
      } catch (err) {
        const pg = sqlError(err);
        const text = `${pg.code ?? ''} ${pg.message ?? ''}`;
        expect(text).toMatch(/23505|myrent_outbound_cancel_sync_guid_unique/i);
        expect(text).not.toMatch(/myrent_outbound_cancel_sync_booking_unique/);
      }
      const rows = await db.query(
        `select booking_id::text from myrent_outbound_cancel_sync where myrent_rent_guid = 'shared-guid'`,
      );
      expect(rows.rows).toHaveLength(1);
      expect(rows.rows[0].booking_id).toBe(a);
    } finally {
      await db.exec(`
        alter table public.myrent_outbound_cancel_sync
          drop constraint if exists myrent_outbound_cancel_sync_guid_unique;
      `);
    }
  });
});
