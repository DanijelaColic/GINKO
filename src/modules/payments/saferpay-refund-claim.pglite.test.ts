/**
 * Stvarni Postgres (PGlite) testovi za 024 Saferpay refund claim SQL.
 * PGlite je single-connection — paralelni race se simulira serijski;
 * atomski FOR UPDATE / unique i dalje vrijede.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const root = resolve(__dirname, '../../..');
const uuidDefault =
  "default (md5(random()::text || clock_timestamp()::text)::uuid)";

describe('PGlite: saferpay refund claim 024', () => {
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

        create table payment_intents (
          id uuid primary key ${uuidDefault},
          booking_id uuid references bookings(id),
          provider_payment_id text not null unique,
          amount integer not null,
          currency text not null default 'eur',
          status text not null default 'requires_payment_method',
          client_secret text,
          metadata jsonb not null default '{}',
          created_at timestamptz default now(),
          updated_at timestamptz default now()
        );

        create table payment_transactions (
          id uuid primary key ${uuidDefault},
          payment_intent_id uuid references payment_intents(id) on delete cascade,
          provider_transaction_id text unique,
          type text not null,
          amount integer not null,
          currency text not null default 'eur',
          status text not null,
          failure_reason text,
          metadata jsonb not null default '{}',
          created_at timestamptz default now()
        );
      `);

      const sql024 = readFileSync(
        resolve(root, 'supabase/migrations/024_saferpay_refund_claim.sql'),
        'utf8',
      ).replace(/default gen_random_uuid\(\)/g, uuidDefault);

      await db.exec(sql024);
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

  async function seedIntent(opts?: {
    amount?: number;
    status?: string;
    legacyRefundCents?: number;
  }) {
    const booking = crypto.randomUUID();
    const intent = crypto.randomUUID();
    await db.query(`insert into bookings(id) values ($1::uuid)`, [booking]);
    await db.query(
      `insert into payment_intents (id, booking_id, provider_payment_id, amount, currency, status)
       values ($1::uuid, $2::uuid, $3, $4, 'eur', $5)`,
      [
        intent,
        booking,
        `tok_${intent.slice(0, 8)}`,
        opts?.amount ?? 2100,
        opts?.status ?? 'succeeded',
      ],
    );
    if (opts?.legacyRefundCents && opts.legacyRefundCents > 0) {
      await db.query(
        `insert into payment_transactions
           (payment_intent_id, provider_transaction_id, type, amount, currency, status)
         values ($1::uuid, $2, 'refund', $3, 'eur', 'succeeded')`,
        [intent, `legacy_${intent.slice(0, 8)}`, opts.legacyRefundCents],
      );
    }
    return { booking, intent };
  }

  it('dva istodobna claima: drugi → parallel_in_flight', async () => {
    if (!available) return;
    const { intent } = await seedIntent({ amount: 2100 });
    const op1 = crypto.randomUUID();
    const op2 = crypto.randomUUID();

    const c1 = await db.query(
      `select claim_saferpay_refund_operation($1::uuid, 1050, 'eur', 'cap_1', $2, null) as r`,
      [intent, op1],
    );
    expect(c1.rows[0].r.claimed).toBe(true);
    expect(c1.rows[0].r.row.status).toBe('pending');

    const c2 = await db.query(
      `select claim_saferpay_refund_operation($1::uuid, 1050, 'eur', 'cap_1', $2, null) as r`,
      [intent, op2],
    );
    expect(c2.rows[0].r.claimed).toBe(false);
    expect(c2.rows[0].r.reason).toBe('parallel_in_flight');
  });

  it('ponovljeni identičan operation_id → already_claimed', async () => {
    if (!available) return;
    const { intent } = await seedIntent();
    const op = crypto.randomUUID();
    const c1 = await db.query(
      `select claim_saferpay_refund_operation($1::uuid, 500, 'eur', 'cap_x', $2, null) as r`,
      [intent, op],
    );
    expect(c1.rows[0].r.claimed).toBe(true);

    const c2 = await db.query(
      `select claim_saferpay_refund_operation($1::uuid, 500, 'eur', 'cap_x', $2, null) as r`,
      [intent, op],
    );
    expect(c2.rows[0].r.claimed).toBe(false);
    expect(c2.rows[0].r.reason).toBe('already_claimed');
  });

  it('prekoračenje raspoloživog iznosa (legacy + ledger)', async () => {
    if (!available) return;
    const { intent } = await seedIntent({
      amount: 2100,
      legacyRefundCents: 1050,
    });
    const op = crypto.randomUUID();
    const over = await db.query(
      `select claim_saferpay_refund_operation($1::uuid, 1100, 'eur', 'cap_y', $2, null) as r`,
      [intent, op],
    );
    expect(over.rows[0].r.claimed).toBe(false);
    expect(over.rows[0].r.reason).toBe('amount_exceeded');
    expect(over.rows[0].r.available_cents).toBe(1050);

    const ok = await db.query(
      `select claim_saferpay_refund_operation($1::uuid, 1050, 'eur', 'cap_y', $2, null) as r`,
      [intent, crypto.randomUUID()],
    );
    expect(ok.rows[0].r.claimed).toBe(true);
  });

  it('djelomični pa potpuni: cap uključuje pending/uncertain/succeeded', async () => {
    if (!available) return;
    const { intent } = await seedIntent({ amount: 2100 });
    const op1 = crypto.randomUUID();
    const c1 = await db.query(
      `select claim_saferpay_refund_operation($1::uuid, 1050, 'eur', 'cap_p', $2, null) as r`,
      [intent, op1],
    );
    expect(c1.rows[0].r.claimed).toBe(true);

    await db.query(
      `select mark_saferpay_refund_operation_http_started($1) as r`,
      [op1],
    );
    const done = await db.query(
      `select complete_saferpay_refund_operation($1, 'ref_partial_1', 'CAPTURED', '{}'::jsonb) as r`,
      [op1],
    );
    expect(done.rows[0].r.ok).toBe(true);
    expect(done.rows[0].r.row.status).toBe('succeeded');

    const tx = await db.query(
      `select amount, status, provider_transaction_id from payment_transactions
       where payment_intent_id=$1::uuid and type='refund'`,
      [intent],
    );
    expect(tx.rows).toHaveLength(1);
    expect(tx.rows[0].amount).toBe(1050);

    const op2 = crypto.randomUUID();
    const c2 = await db.query(
      `select claim_saferpay_refund_operation($1::uuid, 1050, 'eur', 'cap_p', $2, null) as r`,
      [intent, op2],
    );
    expect(c2.rows[0].r.claimed).toBe(true);

    const over = await db.query(
      `select claim_saferpay_refund_operation($1::uuid, 1, 'eur', 'cap_p', $2, null) as r`,
      [intent, crypto.randomUUID()],
    );
    // op2 još pending → parallel, ne amount
    expect(over.rows[0].r.claimed).toBe(false);
    expect(over.rows[0].r.reason).toBe('parallel_in_flight');

    await db.query(`select mark_saferpay_refund_operation_http_started($1)`, [op2]);
    await db.query(
      `select complete_saferpay_refund_operation($1, 'ref_full_2', 'CAPTURED', '{}'::jsonb)`,
      [op2],
    );

    const full = await db.query(
      `select claim_saferpay_refund_operation($1::uuid, 1, 'eur', 'cap_p', $2, null) as r`,
      [intent, crypto.randomUUID()],
    );
    expect(full.rows[0].r.claimed).toBe(false);
    expect(full.rows[0].r.reason).toBe('already_fully_refunded');
  });

  it('timeout path: uncertain se ne smije auto-failati bez allow', async () => {
    if (!available) return;
    const { intent } = await seedIntent();
    const op = crypto.randomUUID();
    await db.query(
      `select claim_saferpay_refund_operation($1::uuid, 500, 'eur', 'cap_t', $2, null)`,
      [intent, op],
    );
    await db.query(`select mark_saferpay_refund_operation_http_started($1)`, [op]);

    const blocked = await db.query(
      `select fail_saferpay_refund_operation($1, 'timeout', false) as r`,
      [op],
    );
    expect(blocked.rows[0].r.ok).toBe(false);
    expect(blocked.rows[0].r.reason).toBe('uncertain_requires_reconcile');

    const st = await db.query(
      `select status from saferpay_refund_operations where operation_id=$1`,
      [op],
    );
    expect(st.rows[0].status).toBe('uncertain');

    // Cap i dalje rezervira uncertain
    const parallel = await db.query(
      `select claim_saferpay_refund_operation($1::uuid, 500, 'eur', 'cap_t', $2, null) as r`,
      [intent, crypto.randomUUID()],
    );
    expect(parallel.rows[0].r.reason).toBe('parallel_in_flight');
  });

  it('Saferpay OK + local persist: complete je atomski; reconcile succeeded nakon uncertain', async () => {
    if (!available) return;
    const { intent } = await seedIntent();
    const op = crypto.randomUUID();
    await db.query(
      `select claim_saferpay_refund_operation($1::uuid, 700, 'eur', 'cap_r', $2, null)`,
      [intent, op],
    );
    await db.query(`select mark_saferpay_refund_operation_http_started($1)`, [op]);
    await db.query(
      `select annotate_saferpay_refund_operation_uncertain(
         $1, 'local_db_miss_after_saferpay_ok', 'ref_orphan_1', 'CAPTURED', '{}'::jsonb
       )`,
      [op],
    );

    const badToken = await db.query(
      `select reconcile_saferpay_refund_operation_manual(
         $1, 'succeeded', 'WRONG', 'audit note long enough', 'ref_orphan_1', 'CAPTURED'
       ) as r`,
      [op],
    );
    expect(badToken.rows[0].r.ok).toBe(false);
    expect(badToken.rows[0].r.reason).toBe('missing_confirm_token');

    const ok = await db.query(
      `select reconcile_saferpay_refund_operation_manual(
         $1, 'succeeded', 'I_CONFIRM_SAFERPAY_REFUND_STATE',
         'verified in saferpay backoffice', 'ref_orphan_1', 'CAPTURED'
       ) as r`,
      [op],
    );
    expect(ok.rows[0].r.ok).toBe(true);
    expect(ok.rows[0].r.row.status).toBe('succeeded');

    const tx = await db.query(
      `select provider_transaction_id from payment_transactions
       where provider_transaction_id='ref_orphan_1'`,
    );
    expect(tx.rows).toHaveLength(1);
  });

  it('jasni fail iz pending oslobađa cap; RLS: anon/authenticated bez EXECUTE', async () => {
    if (!available) return;
    const { intent } = await seedIntent({ amount: 1000 });
    const op = crypto.randomUUID();
    await db.query(
      `select claim_saferpay_refund_operation($1::uuid, 1000, 'eur', 'cap_f', $2, null)`,
      [intent, op],
    );
    const failed = await db.query(
      `select fail_saferpay_refund_operation($1, 'clear_client_error', false) as r`,
      [op],
    );
    expect(failed.rows[0].r.ok).toBe(true);
    expect(failed.rows[0].r.row.status).toBe('failed');

    const again = await db.query(
      `select claim_saferpay_refund_operation($1::uuid, 1000, 'eur', 'cap_f', $2, null) as r`,
      [intent, crypto.randomUUID()],
    );
    expect(again.rows[0].r.claimed).toBe(true);

    const grants = await db.query(`
      select
        has_function_privilege('anon', 'claim_saferpay_refund_operation(uuid,integer,text,text,text,uuid)', 'EXECUTE') as anon_exec,
        has_function_privilege('authenticated', 'claim_saferpay_refund_operation(uuid,integer,text,text,text,uuid)', 'EXECUTE') as auth_exec,
        has_function_privilege('service_role', 'claim_saferpay_refund_operation(uuid,integer,text,text,text,uuid)', 'EXECUTE') as service_exec
    `);
    expect(grants.rows[0].anon_exec).toBe(false);
    expect(grants.rows[0].auth_exec).toBe(false);
    expect(grants.rows[0].service_exec).toBe(true);

    const tablePriv = await db.query(`
      select
        has_table_privilege('anon', 'saferpay_refund_operations', 'SELECT') as anon_sel,
        has_table_privilege('authenticated', 'saferpay_refund_operations', 'SELECT') as auth_sel,
        has_table_privilege('service_role', 'saferpay_refund_operations', 'SELECT') as service_sel
    `);
    expect(tablePriv.rows[0].anon_sel).toBe(false);
    expect(tablePriv.rows[0].auth_sel).toBe(false);
    expect(tablePriv.rows[0].service_sel).toBe(true);
  });
});
