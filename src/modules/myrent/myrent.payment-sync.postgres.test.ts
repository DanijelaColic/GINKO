/**
 * Izolirani embedded Postgres: paralelni refund claim + 026 direction.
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
  '022+026 paralelni refund claim u embedded Postgresu',
  () => {
    let server: EmbeddedServer;
    let clientA: PgClient;
    let clientB: PgClient;
    const dataDir = '/tmp/ginko-payment-refund-pg';

    beforeAll(async () => {
      await rm(dataDir, { recursive: true, force: true });
      const loaded = (await import(embeddedPath!)) as {
        default: new (options: Record<string, unknown>) => EmbeddedServer;
      };
      server = new loaded.default({
        databaseDir: dataDir,
        port: 54334,
        user: 'postgres',
        password: 'postgres',
        persistent: true,
        onLog: () => undefined,
        onError: () => undefined,
      });
      await server.initialise();
      await server.start();
      await server.createDatabase('payment_refund');
      clientA = server.getPgClient('payment_refund');
      clientB = server.getPgClient('payment_refund');
      await clientA.connect();
      await clientB.connect();
      await clientA.query(stubSql);

      const uuidDefault =
        "default (md5(random()::text || clock_timestamp()::text)::uuid)";
      const sql018 = readFileSync(
        path.join(root, 'supabase/migrations/018_myrent_payment_sync.sql'),
        'utf8',
      ).replace(/default gen_random_uuid\(\)/g, uuidDefault);
      const sql022 = readFileSync(
        path.join(
          root,
          'supabase/migrations/022_myrent_payment_sync_one_shot_claim.sql',
        ),
        'utf8',
      ).replace(/default gen_random_uuid\(\)/g, uuidDefault);
      const sql026 = readFileSync(
        path.join(
          root,
          'supabase/migrations/026_myrent_payment_refund_direction.sql',
        ),
        'utf8',
      );
      await clientA.query(sql018);
      await clientA.query(sql022);
      await clientA.query(sql026);
    }, 120_000);

    afterAll(async () => {
      await clientA?.end().catch(() => undefined);
      await clientB?.end().catch(() => undefined);
      await server?.stop().catch(() => undefined);
      await rm(dataDir, { recursive: true, force: true });
    });

    it('paralelni claim istog provider_refund_id: jedan claimed, direction=-1', async () => {
      const booking = crypto.randomUUID();
      await clientA.query(`insert into bookings(id) values ($1::uuid)`, [
        booking,
      ]);
      await clientA.query(
        `insert into myrent_payment_sync (
           booking_id,status,myrent_rent_id,payment_method_id,amount,
           myrent_payment_confirmed,currency_id
         ) values ($1,'live_ok','2525194',122675,21.50,true,2)`,
        [booking],
      );

      const [a, b] = await Promise.all([
        clientA.query(
          `select claim_myrent_payment_refund_sync_attempt(
             $1::uuid,'rf_par','2525194',122675,21.50::numeric,'A',2
           ) as r`,
          [booking],
        ),
        clientB.query(
          `select claim_myrent_payment_refund_sync_attempt(
             $1::uuid,'rf_par','2525194',122675,21.50::numeric,'B',2
           ) as r`,
          [booking],
        ),
      ]);

      const results = [a.rows[0].r, b.rows[0].r] as Array<{
        claimed: boolean;
        reason?: string;
        row?: { direction?: number; amount?: string | number };
      }>;
      expect(results.filter((row) => row.claimed).length).toBe(1);
      const winner = results.find((row) => row.claimed);
      expect(Number(winner?.row?.direction)).toBe(-1);
      expect(Number(winner?.row?.amount)).toBe(21.5);
      const loser = results.find((row) => !row.claimed);
      expect(loser?.reason).toBe('already_claimed');
    });

    it('reclaim skipped_disabled direction=0 → -1; uncertain/live_ok zabranjeni', async () => {
      const booking = crypto.randomUUID();
      await clientA.query(`insert into bookings(id) values ($1::uuid)`, [
        booking,
      ]);
      await clientA.query(
        `insert into myrent_payment_sync (
           booking_id,status,myrent_rent_id,payment_method_id,amount,
           myrent_payment_confirmed,currency_id
         ) values ($1,'live_ok','2525194',122675,30,true,2)`,
        [booking],
      );
      await clientA.query(
        `insert into myrent_payment_refund_sync (
           booking_id,provider_refund_id,status,myrent_rent_id,
           payment_method_id,amount,direction
         ) values ($1,'rf_skip','skipped_disabled','2525194',122675,12.35,0)`,
        [booking],
      );

      const reclaim = await clientA.query(
        `select claim_myrent_payment_refund_sync_attempt(
           $1::uuid,'rf_skip','2525194',122675,12.35::numeric,'R',2
         ) as r`,
        [booking],
      );
      expect(
        (reclaim.rows[0].r as { claimed: boolean }).claimed,
      ).toBe(true);
      expect(
        Number((reclaim.rows[0].r as { row: { direction: number } }).row.direction),
      ).toBe(-1);

      const again = await clientB.query(
        `select claim_myrent_payment_refund_sync_attempt(
           $1::uuid,'rf_skip','2525194',122675,12.35::numeric,'R2',2
         ) as r`,
        [booking],
      );
      expect((again.rows[0].r as { claimed: boolean }).claimed).toBe(false);
      expect((again.rows[0].r as { reason: string }).reason).toBe(
        'already_claimed',
      );

      await clientA.query(
        `update myrent_payment_refund_sync
         set status='live_ok', direction=0
         where provider_refund_id='rf_skip'`,
      );
      const live = await clientA.query(
        `select claim_myrent_payment_refund_sync_attempt(
           $1::uuid,'rf_skip','2525194',122675,12.35::numeric,'L',2
         ) as r`,
        [booking],
      );
      expect((live.rows[0].r as { claimed: boolean }).claimed).toBe(false);
      expect((live.rows[0].r as { reason: string }).reason).toBe(
        'already_synced',
      );
      const dir = await clientA.query(
        `select direction from myrent_payment_refund_sync
         where provider_refund_id='rf_skip'`,
      );
      expect(Number(dir.rows[0].direction)).toBe(0);
    });
  },
);
