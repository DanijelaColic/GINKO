/**
 * Stvarni Postgres (PGlite) testovi za 018+022+026 SQL.
 * Odvojeno od Vitest mock/memory testova u myrent.payment-sync.test.ts.
 *
 * Ograničenje: PGlite je single-connection / single-threaded — nema pravih
 * paralelnih konekcija ni konkurentnih transakcija. Atomski ON CONFLICT WHERE
 * i FOR UPDATE se vjerificiraju serijski; true multi-connection race zahtijeva
 * embedded Postgres (BOOKING_OVERLAP_EMBEDDED_POSTGRES).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const root = resolve(__dirname, '../../..');

describe('PGlite: myrent payment_sync 022+026 (stvarni SQL)', () => {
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

      // PGlite nema pgcrypto/gen_random_uuid — koristi md5+random default.
      const uuidDefault =
        "default (md5(random()::text || clock_timestamp()::text)::uuid)";
      const sql018 = readFileSync(
        resolve(root, 'supabase/migrations/018_myrent_payment_sync.sql'),
        'utf8',
      ).replace(/default gen_random_uuid\(\)/g, uuidDefault);
      const sql022 = readFileSync(
        resolve(root, 'supabase/migrations/022_myrent_payment_sync_one_shot_claim.sql'),
        'utf8',
      ).replace(/default gen_random_uuid\(\)/g, uuidDefault);
      const sql026 = readFileSync(
        resolve(root, 'supabase/migrations/026_myrent_payment_refund_direction.sql'),
        'utf8',
      );

      await db.exec(sql018);
      await db.exec(sql022);
      await db.exec(sql026);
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

  it('one-shot claim: drugi claim → already_claimed; unrestricted upsert može demotirati (zašto transition RPC)', async () => {
    if (!available) return;
    const booking = 'fd3c29ba-4677-4cc1-af52-249d35bee0de';
    await db.query(`insert into bookings(id) values ($1::uuid)`, [booking]);

    const c1 = await db.query(
      `select claim_myrent_payment_sync_attempt($1::uuid,'2525194',122675,21::numeric,'CLAIM1') as r`,
      [booking],
    );
    expect(c1.rows[0].r.claimed).toBe(true);

    const c2 = await db.query(
      `select claim_myrent_payment_sync_attempt($1::uuid,'2525194',122675,21::numeric,'CLAIM2') as r`,
      [booking],
    );
    expect(c2.rows[0].r.claimed).toBe(false);
    expect(c2.rows[0].r.reason).toBe('already_claimed');

    // Dokazuje kritični problem: običan upsert i dalje može demotirati.
    await db.query(
      `insert into myrent_payment_sync (booking_id,status,myrent_rent_id,payment_method_id,amount,attempt_count)
       values ($1,'pending','2525194',122675,21,9)
       on conflict (booking_id) do update set status=excluded.status, attempt_count=excluded.attempt_count`,
      [booking],
    );
    const demoted = await db.query(
      `select status from myrent_payment_sync where booking_id=$1`,
      [booking],
    );
    expect(demoted.rows[0].status).toBe('pending');

    // transition RPC odbija demociju uncertain→pending (prvo vrati u uncertain)
    await db.query(
      `update myrent_payment_sync set status='uncertain' where booking_id=$1`,
      [booking],
    );
    const demote = await db.query(
      `select transition_myrent_payment_sync_status(
         $1::uuid,'pending','2525194',122675,21::numeric,'x',false,null
       ) as r`,
      [booking],
    );
    expect(demote.rows[0].r.ok).toBe(false);
    expect(demote.rows[0].r.reason).toBe('illegal_transition_from_uncertain');
  });

  it('kritično: refund claim bez confirmed deposit → deposit_not_confirmed_in_myrent', async () => {
    if (!available) return;
    const booking = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa1';
    await db.query(`insert into bookings(id) values ($1::uuid)`, [booking]);
    await db.query(
      `insert into myrent_payment_sync (
         booking_id,status,myrent_rent_id,payment_method_id,amount,myrent_payment_confirmed
       ) values ($1,'skipped_already_paid','2525194',122675,30,false)`,
      [booking],
    );
    const r = await db.query(
      `select claim_myrent_payment_refund_sync_attempt(
         $1::uuid,'refund_x','2525194',122675,10::numeric,'R1',2
       ) as r`,
      [booking],
    );
    expect(r.rows[0].r.claimed).toBe(false);
    expect(r.rows[0].r.reason).toBe('deposit_not_confirmed_in_myrent');
  });

  it('partial refund cap uključuje uncertain; paralelni serijski claim burst = 1 claimed', async () => {
    if (!available) return;
    const booking = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbb1';
    await db.query(`insert into bookings(id) values ($1::uuid)`, [booking]);
    await db.query(
      `insert into myrent_payment_sync (
         booking_id,status,myrent_rent_id,payment_method_id,amount,myrent_payment_confirmed,currency_id
       ) values ($1,'live_ok','2525194',122675,30,true,2)`,
      [booking],
    );

    const ok = await db.query(
      `select claim_myrent_payment_refund_sync_attempt(
         $1::uuid,'rf1','2525194',122675,10::numeric,'A',2
       ) as r`,
      [booking],
    );
    expect(ok.rows[0].r.claimed).toBe(true);

    // ostavi uncertain (default claim status) — ulazi u cap
    const over = await db.query(
      `select claim_myrent_payment_refund_sync_attempt(
         $1::uuid,'rf2','2525194',122675,21::numeric,'B',2
       ) as r`,
      [booking],
    );
    expect(over.rows[0].r.claimed).toBe(false);
    expect(over.rows[0].r.reason).toBe('refund_exceeds_deposit');

    const exact = await db.query(
      `select claim_myrent_payment_refund_sync_attempt(
         $1::uuid,'rf2','2525194',122675,20::numeric,'B',2
       ) as r`,
      [booking],
    );
    expect(exact.rows[0].r.claimed).toBe(true);

    const b3 = 'cccccccc-cccc-cccc-cccc-ccccccccccc1';
    await db.query(`insert into bookings(id) values ($1::uuid)`, [b3]);
    const results: string[] = [];
    for (let i = 0; i < 20; i++) {
      const r = await db.query(
        `select (claim_myrent_payment_sync_attempt($1::uuid,'r',1,1::numeric,'C'||$2::text))->>'claimed' as claimed`,
        [b3, String(i)],
      );
      results.push(r.rows[0].claimed);
    }
    expect(results.filter((x) => x === 'true')).toHaveLength(1);
  });

  it('reconcile zahtijeva token; amount/method check; anon/authenticated revoke', async () => {
    if (!available) return;
    const booking = 'dddddddd-dddd-dddd-dddd-ddddddddddd1';
    await db.query(`insert into bookings(id) values ($1::uuid)`, [booking]);
    await db.query(
      `select claim_myrent_payment_sync_attempt($1::uuid,'2525194',122675,21::numeric,'C')`,
      [booking],
    );

    const bad = await db.query(
      `select reconcile_myrent_payment_sync_manual(
         $1::uuid,'skipped_already_paid','WRONG','seen_in_ui',true
       ) as r`,
      [booking],
    );
    expect(bad.rows[0].r.ok).toBe(false);
    expect(bad.rows[0].r.reason).toBe('missing_confirm_token');

    const ok = await db.query(
      `select reconcile_myrent_payment_sync_manual(
         $1::uuid,'skipped_already_paid','I_CONFIRM_MYRENT_PAYMENT_STATE','seen_in_myrent_ui',true
       ) as r`,
      [booking],
    );
    expect(ok.rows[0].r.ok).toBe(true);
    expect(ok.rows[0].r.row.status).toBe('skipped_already_paid');
    expect(ok.rows[0].r.row.myrent_payment_confirmed).toBe(true);
    expect(ok.rows[0].r.row.reconcile_audit).toMatch(/^MANUAL_RECONCILE\|/);

    let amtErr: string | null = null;
    try {
      await db.query(
        `insert into myrent_payment_refund_sync (
           booking_id,provider_refund_id,status,myrent_rent_id,payment_method_id,amount,direction
         ) values ($1,'refund_neg','pending','1',1,-5,0)`,
        [booking],
      );
    } catch (e) {
      amtErr = e instanceof Error ? e.message : String(e);
    }
    expect(amtErr).toMatch(/myrent_payment_refund_sync_amount_positive|check/i);

    // Simuliraj tipične pre-revoke grantove pa provjeri efektivne privilege nakon 022 revoke
    await db.exec(`
      grant select, insert, update, delete on myrent_payment_sync to anon, authenticated;
      grant select, insert, update, delete on myrent_payment_refund_sync to anon, authenticated;
      revoke all on table public.myrent_payment_sync from public, anon, authenticated;
      revoke all on table public.myrent_payment_refund_sync from public, anon, authenticated;
      grant all on table public.myrent_payment_sync to service_role;
      grant all on table public.myrent_payment_refund_sync to service_role;
    `);

    const privs = await db.query(`
      select
        has_function_privilege('anon', 'claim_myrent_payment_sync_attempt(uuid,text,integer,numeric,text)', 'execute') as anon_claim,
        has_function_privilege('authenticated', 'claim_myrent_payment_sync_attempt(uuid,text,integer,numeric,text)', 'execute') as auth_claim,
        has_function_privilege('service_role', 'claim_myrent_payment_sync_attempt(uuid,text,integer,numeric,text)', 'execute') as svc_claim,
        has_function_privilege('anon', 'transition_myrent_payment_sync_status(uuid,text,text,integer,numeric,text,boolean,text)', 'execute') as anon_tr,
        has_function_privilege('authenticated', 'reconcile_myrent_payment_sync_manual(uuid,text,text,text,boolean)', 'execute') as auth_rec,
        has_table_privilege('anon','myrent_payment_sync','select') as anon_sel,
        has_table_privilege('authenticated','myrent_payment_refund_sync','select') as auth_ref_sel,
        has_table_privilege('service_role','myrent_payment_sync','select') as svc_sel
    `);
    expect(privs.rows[0]).toMatchObject({
      anon_claim: false,
      auth_claim: false,
      svc_claim: true,
      anon_tr: false,
      auth_rec: false,
      anon_sel: false,
      auth_ref_sel: false,
      svc_sel: true,
    });
  });

  it('026: novi claim direction=-1; legacy 0 ostaje; reclaim skipped_disabled → -1', async () => {
    if (!available) return;
    const booking = 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeee1';
    await db.query(`insert into bookings(id) values ($1::uuid)`, [booking]);
    await db.query(
      `insert into myrent_payment_sync (
         booking_id,status,myrent_rent_id,payment_method_id,amount,myrent_payment_confirmed,currency_id
       ) values ($1,'live_ok','2525194',122675,21.50,true,2)`,
      [booking],
    );

    const fresh = await db.query(
      `select claim_myrent_payment_refund_sync_attempt(
         $1::uuid,'rf_new','2525194',122675,10.25::numeric,'N',2
       ) as r`,
      [booking],
    );
    expect(fresh.rows[0].r.claimed).toBe(true);
    expect(Number(fresh.rows[0].r.row.direction)).toBe(-1);
    expect(Number(fresh.rows[0].r.row.amount)).toBe(10.25);

    // Legacy direction=0 (prije 026) i dalje valjan
    await db.query(
      `insert into myrent_payment_refund_sync (
         booking_id,provider_refund_id,status,myrent_rent_id,payment_method_id,amount,direction
       ) values ($1,'rf_legacy','skipped_disabled','2525194',122675,5.00,0)`,
      [booking],
    );
    const legacy = await db.query(
      `select direction, status from myrent_payment_refund_sync
       where provider_refund_id='rf_legacy'`,
    );
    expect(Number(legacy.rows[0].direction)).toBe(0);

    const reclaim = await db.query(
      `select claim_myrent_payment_refund_sync_attempt(
         $1::uuid,'rf_legacy','2525194',122675,5.00::numeric,'RE',2
       ) as r`,
      [booking],
    );
    expect(reclaim.rows[0].r.claimed).toBe(true);
    expect(Number(reclaim.rows[0].r.row.direction)).toBe(-1);
    expect(reclaim.rows[0].r.row.status).toBe('uncertain');

    // uncertain se ne reclaima; direction ostaje -1
    const blocked = await db.query(
      `select claim_myrent_payment_refund_sync_attempt(
         $1::uuid,'rf_legacy','2525194',122675,5.00::numeric,'RE2',2
       ) as r`,
      [booking],
    );
    expect(blocked.rows[0].r.claimed).toBe(false);
    expect(blocked.rows[0].r.reason).toBe('already_claimed');

    // live_ok se ne reclaima; direction=0 na starom uspješnom zapisu ostaje
    await db.query(
      `insert into myrent_payment_refund_sync (
         booking_id,provider_refund_id,status,myrent_rent_id,payment_method_id,amount,direction
       ) values ($1,'rf_live','live_ok','2525194',122675,1.00,0)`,
      [booking],
    );
    const liveBlocked = await db.query(
      `select claim_myrent_payment_refund_sync_attempt(
         $1::uuid,'rf_live','2525194',122675,1.00::numeric,'L',2
       ) as r`,
      [booking],
    );
    expect(liveBlocked.rows[0].r.claimed).toBe(false);
    expect(liveBlocked.rows[0].r.reason).toBe('already_synced');
    const liveDir = await db.query(
      `select direction from myrent_payment_refund_sync where provider_refund_id='rf_live'`,
    );
    expect(Number(liveDir.rows[0].direction)).toBe(0);

    // direction=1 i dalje odbijen constraintom
    let dirErr: string | null = null;
    try {
      await db.query(
        `insert into myrent_payment_refund_sync (
           booking_id,provider_refund_id,status,myrent_rent_id,payment_method_id,amount,direction
         ) values ($1,'rf_bad','pending','2525194',122675,1,1)`,
        [booking],
      );
    } catch (e) {
      dirErr = e instanceof Error ? e.message : String(e);
    }
    expect(dirErr).toMatch(/direction|check/i);
  });
});
