/**
 * Izolirani embedded Postgres: stvarni paralelni claim na 023.
 * PGlite ima jednu konekciju pa unique race ne može reproducirati.
 * Skip ako BOOKING_OVERLAP_EMBEDDED_POSTGRES nije postavljen.
 * Baza je lokalna (/tmp), ne produkcijski Supabase.
 */
import { rm } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const embeddedPath = process.env.BOOKING_OVERLAP_EMBEDDED_POSTGRES;
const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../..',
);
const migration023 = readFileSync(
  path.join(root, 'supabase/migrations/023_myrent_outbound_cancel_sync.sql'),
  'utf8',
);

type PgClient = {
  connect: () => Promise<void>;
  end: () => Promise<void>;
  query: (
    sql: string,
    params?: unknown[],
  ) => Promise<{ rows: Array<Record<string, unknown>> }>;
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
    id uuid primary key
  );
`;

describe.skipIf(!embeddedPath)(
  '023 paralelni claim u embedded Postgresu',
  () => {
    let server: EmbeddedServer;
    let clientA: PgClient;
    let clientB: PgClient;
    const dataDir = '/tmp/ginko-outbound-cancel-pg';

    beforeAll(async () => {
      await rm(dataDir, { recursive: true, force: true });
      const loaded = (await import(embeddedPath!)) as {
        default: new (options: Record<string, unknown>) => EmbeddedServer;
      };
      server = new loaded.default({
        databaseDir: dataDir,
        port: 54333,
        user: 'postgres',
        password: 'postgres',
        persistent: true,
        onLog: () => undefined,
        onError: () => undefined,
      });
      await server.initialise();
      await server.start();
      await server.createDatabase('outbound_cancel');
      clientA = server.getPgClient('outbound_cancel');
      clientB = server.getPgClient('outbound_cancel');
      await clientA.connect();
      await clientB.connect();
      await clientA.query(stubSql);
      await clientA.query(migration023);
    }, 120_000);

    afterAll(async () => {
      await clientA?.end().catch(() => undefined);
      await clientB?.end().catch(() => undefined);
      await server?.stop().catch(() => undefined);
      await rm(dataDir, { recursive: true, force: true });
    });

    it('dva istodobna prva claima: jedan claimed, drugi unique → claimed false', async () => {
      const booking = crypto.randomUUID();
      await clientA.query(`insert into bookings(id) values ($1::uuid)`, [
        booking,
      ]);
      await clientA.query(
        `select set_config('ginko.outbound_cancel_claim_gap_ms', '400', false)`,
      );
      await clientB.query(
        `select set_config('ginko.outbound_cancel_claim_gap_ms', '400', false)`,
      );

      const [a, b] = await Promise.all([
        clientA.query(
          `select claim_myrent_outbound_cancel_sync_attempt($1::uuid, 'rent-p', 'guid-p') as r`,
          [booking],
        ),
        clientB.query(
          `select claim_myrent_outbound_cancel_sync_attempt($1::uuid, 'rent-p', 'guid-p') as r`,
          [booking],
        ),
      ]);

      const results = [a.rows[0].r, b.rows[0].r] as Array<{
        claimed: boolean;
        reason?: string;
      }>;
      expect(results.filter((row) => row.claimed).length).toBe(1);
      const loser = results.find((row) => !row.claimed);
      expect(loser?.reason).toBe('already_claimed');

      const stored = await clientA.query(
        `select status, attempt_count from myrent_outbound_cancel_sync where booking_id = $1::uuid`,
        [booking],
      );
      expect(stored.rows).toHaveLength(1);
      expect(stored.rows[0].status).toBe('uncertain');
      expect(Number(stored.rows[0].attempt_count)).toBe(1);
    });

    it('nakon live_ok paralelni claim ne mijenja red', async () => {
      const booking = crypto.randomUUID();
      await clientA.query(`insert into bookings(id) values ($1::uuid)`, [
        booking,
      ]);
      await clientA.query(
        `select set_config('ginko.outbound_cancel_claim_gap_ms', '', false)`,
      );
      await clientB.query(
        `select set_config('ginko.outbound_cancel_claim_gap_ms', '', false)`,
      );
      await clientA.query(
        `select claim_myrent_outbound_cancel_sync_attempt($1::uuid, 'rent-l', 'guid-l')`,
        [booking],
      );
      await clientA.query(
        `select transition_myrent_outbound_cancel_sync(
           $1::uuid, 'live_ok', 'rent-l', 'guid-l', null, 1, true, false, null
         )`,
        [booking],
      );

      const [a, b] = await Promise.all([
        clientA.query(
          `select claim_myrent_outbound_cancel_sync_attempt($1::uuid, 'rent-l', 'guid-l') as r`,
          [booking],
        ),
        clientB.query(
          `select claim_myrent_outbound_cancel_sync_attempt($1::uuid, 'rent-l', 'guid-l') as r`,
          [booking],
        ),
      ]);
      for (const row of [a.rows[0].r, b.rows[0].r] as Array<{
        claimed: boolean;
        reason?: string;
      }>) {
        expect(row.claimed).toBe(false);
        expect(row.reason).toBe('already_synced');
      }
      const stored = await clientA.query(
        `select status, attempt_count, myrent_cancel_confirmed
         from myrent_outbound_cancel_sync where booking_id = $1::uuid`,
        [booking],
      );
      expect(stored.rows[0].status).toBe('live_ok');
      expect(stored.rows[0].myrent_cancel_confirmed).toBe(true);
      expect(Number(stored.rows[0].attempt_count)).toBe(1);
    });
  },
);
