import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pricingPostgres } from '../helpers/pricing.fixture.js';

// Negative PostgreSQL-native proof for the cash-session / receipt / posting guards introduced by
// migrations 000055-000062. Every case must be rejected by the database itself, independent of the
// application services. Runs only against an explicit disposable PostgreSQL 17 database.
describe.skipIf(
  !process.env.PRICING_TEST_DATABASE_URL && process.env.RUN_POSTGRES_INTEGRATION !== 'true',
)('CMD-04 cash payment database guards (negative, PostgreSQL native)', () => {
  let db: Awaited<ReturnType<typeof pricingPostgres>>;
  const id = {
    company: randomUUID(),
    user: randomUUID(),
    branch: randomUUID(),
    otherBranch: randomUUID(),
    warehouse: randomUUID(),
    counter: randomUUID(),
    method: randomUUID(),
    context: randomUUID(),
    session: randomUUID(),
    closedSession: randomUUID(),
    receipt: randomUUID(),
    line: randomUUID(),
  };
  const code = id.company.slice(0, 8);

  /** Runs statements in one transaction and returns the rejection (statement-time or commit-time). */
  async function attempt(
    work: (client: PoolClient) => Promise<void>,
    isolation = 'READ COMMITTED',
  ): Promise<{ message: string; code?: string } | null> {
    const client = await db.pool.connect();
    try {
      await client.query(`BEGIN ISOLATION LEVEL ${isolation}`);
      await work(client);
      await client.query('COMMIT');
      return null;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      const e = error as { message: string; code?: string };
      return { message: e.message, code: e.code };
    } finally {
      client.release();
    }
  }
  const count = async (table: string) =>
    Number(
      (
        await db.pool.query<{ n: string }>(`SELECT count(*) n FROM ${table} WHERE company_id=$1`, [
          id.company,
        ])
      ).rows[0]!.n,
    );

  beforeAll(async () => {
    db = await pricingPostgres();
    const setup = await attempt(async (c) => {
      await c.query(`INSERT INTO companies(id,code,name) VALUES($1,$2,'Cash guard fixture')`, [
        id.company,
        code,
      ]);
      await c.query(
        `INSERT INTO users(id,company_id,username,account_status,created_by) VALUES($1::uuid,$2,$1::text,'ACTIVE',$1::uuid)`,
        [id.user, id.company],
      );
      for (const [branch, suffix] of [
        [id.branch, 'A'],
        [id.otherBranch, 'B'],
      ] as const)
        await c.query(
          `INSERT INTO branches(id,company_id,code,name,address_json,created_by) VALUES($1,$2,$3,'Cabang uji','{}',$4)`,
          [branch, id.company, `CG_${suffix}`, id.user],
        );
      await c.query(
        `INSERT INTO warehouses(id,company_id,branch_id,code,name,address_json,created_by) VALUES($1,$2,$3,'CG_W','Gudang uji','{}',$4)`,
        [id.warehouse, id.company, id.branch, id.user],
      );
      await c.query(
        `INSERT INTO counters(id,company_id,branch_id,code,name,default_warehouse_id,created_by) VALUES($1,$2,$3,'CG_C','Loket uji',$4,$5)`,
        [id.counter, id.company, id.branch, id.warehouse, id.user],
      );
      await c.query(
        `INSERT INTO payment_methods(id,company_id,code,name,method_type,created_by) VALUES($1,$2,'CG_CASH','Tunai uji','CASH',$3)`,
        [id.method, id.company, id.user],
      );
      for (const [session, status, doc] of [
        [id.session, 'OPEN', 'CG-OPEN'],
        [id.closedSession, 'CLOSED', 'CG-CLOSED'],
      ] as const)
        await c.query(
          `INSERT INTO cash_sessions(id,company_id,branch_id,document_no,status,created_by,counter_id,cashier_id,opened_at,opening_amount,expected_amount_cache)
           VALUES($1,$2,$3,$4,$5,$6,$7,$6,now(),100000,100000)`,
          [session, id.company, id.branch, doc, status, id.user, id.counter],
        );
      await c.query(
        `INSERT INTO payment_receipts(id,company_id,branch_id,document_no,status,created_by,received_at,total_amount,unallocated_amount_cache,cash_session_id)
         VALUES($1,$2,$3,'CG-RCP-1','DRAFT',$4,now(),50000,50000,$5)`,
        [id.receipt, id.company, id.branch, id.user, id.session],
      );
      await c.query(
        `INSERT INTO payment_lines(id,company_id,line_no,payment_receipt_id,payment_method_id,amount,settlement_status)
         VALUES($1,$2,1,$3,$4,50000,'PENDING')`,
        [id.line, id.company, id.receipt, id.method],
      );
    });
    expect(setup, `fixture must be accepted: ${setup?.message}`).toBeNull();
  }, 120_000);
  afterAll(async () => db?.close());

  it.each([
    'payment_receipts',
    'payment_lines',
    'payment_postings',
    'payment_cash_tenders',
    'payment_allocations',
    'receivable_ledger',
    'cash_movements',
    'sales_invoices',
  ])('refuses TRUNCATE on %s', async (table) => {
    const rejected = await attempt(async (c) => {
      await c.query(`TRUNCATE ${table} CASCADE`);
    });
    expect(rejected?.code).toBe('23514');
  });

  it('refuses deleting a receipt', async () => {
    const rejected = await attempt(async (c) => {
      await c.query('DELETE FROM payment_receipts WHERE id=$1', [id.receipt]);
    });
    expect(rejected?.message).toMatch(/Receipt history cannot be deleted/);
  });

  it('refuses a receipt whose lines do not sum to the header total (commit time)', async () => {
    const rejected = await attempt(async (c) => {
      await c.query('UPDATE payment_receipts SET total_amount=60000 WHERE id=$1', [id.receipt]);
    });
    expect(rejected?.message).toMatch(/Receipt lines must sum exactly/);
  });

  it('refuses marking a receipt POSTED without its canonical posting (commit time)', async () => {
    const rejected = await attempt(async (c) => {
      await c.query(
        `UPDATE payment_receipts SET status='POSTED',posted_at=now(),posted_by=$2,unallocated_amount_cache=0 WHERE id=$1`,
        [id.receipt, id.user],
      );
    });
    expect(rejected?.message).toMatch(/Posted receipt requires its canonical posting/);
  });

  it('refuses a posting row for a receipt that is not POSTED / has no draft intent', async () => {
    const rejected = await attempt(async (c) => {
      await c.query(
        `INSERT INTO payment_postings(id,company_id,payment_receipt_id,cash_session_id,posted_at,posted_by) VALUES($1,$2,$3,$4,now(),$5)`,
        [randomUUID(), id.company, id.receipt, id.session, id.user],
      );
    });
    expect(rejected?.message).toMatch(
      /Cash posting header mismatch|Cash posting must match immutable draft intent/,
    );
  });

  it('refuses a POSTED receipt + posting with no tender, cash movement or allocation', async () => {
    const rejected = await attempt(async (c) => {
      const at = (await c.query<{ at: Date }>('SELECT clock_timestamp() at')).rows[0]!.at;
      await c.query(
        `UPDATE payment_receipts SET status='POSTED',posted_at=$3,posted_by=$2,unallocated_amount_cache=0 WHERE id=$1`,
        [id.receipt, id.user, at],
      );
      await c.query(
        `INSERT INTO payment_postings(id,company_id,payment_receipt_id,cash_session_id,posted_at,posted_by) VALUES($1,$2,$3,$4,$5,$6)`,
        [randomUUID(), id.company, id.receipt, id.session, at, id.user],
      );
    });
    expect(rejected?.code).toBe('23514');
    expect(rejected?.message).toMatch(
      /Complete cash tender snapshot required|Cash posting must match immutable draft intent/,
    );
  });

  it('refuses a second posting for the same receipt', async () => {
    const rejected = await attempt(async (c) => {
      for (let i = 0; i < 2; i += 1)
        await c.query(
          `INSERT INTO payment_postings(id,company_id,payment_receipt_id,cash_session_id,posted_at,posted_by) VALUES($1,$2,$3,$4,now(),$5)`,
          [randomUUID(), id.company, id.receipt, id.session, id.user],
        );
    });
    expect(rejected?.code).toBe('23505');
  });

  it('refuses cash movements for a closed or unknown session', async () => {
    for (const session of [id.closedSession, randomUUID()]) {
      const rejected = await attempt(async (c) => {
        await c.query(
          `INSERT INTO cash_movements(id,company_id,posting_id,sequence_no,occurred_at,created_by,cash_session_id,movement_type,amount_delta,reference_type,reference_id)
           VALUES($1,$2,$3,1,now(),$4,$5,'PAYMENT_RECEIPT',50000,'payment_receipt',$6)`,
          [randomUUID(), id.company, randomUUID(), id.user, session, id.receipt],
        );
      });
      expect(rejected?.message).toMatch(/Cash movement requires an open canonical session/);
    }
  });

  it('keeps cash session opening identity immutable and undeletable', async () => {
    const changed = await attempt(async (c) => {
      await c.query('UPDATE cash_sessions SET opening_amount=1 WHERE id=$1', [id.session]);
    });
    expect(changed?.message).toMatch(/Cash session opening identity is immutable/);
    const deleted = await attempt(async (c) => {
      await c.query('DELETE FROM cash_sessions WHERE id=$1', [id.session]);
    });
    expect(deleted?.message).toMatch(/Cash session history cannot be deleted/);
  });

  it('refuses moving a receipt to another drawer', async () => {
    const rejected = await attempt(async (c) => {
      await c.query('UPDATE payment_receipts SET cash_session_id=$2 WHERE id=$1', [
        id.receipt,
        id.closedSession,
      ]);
    });
    expect(rejected?.message).toMatch(/Receipt cannot be detached or moved to another drawer/);
  });

  it('refuses allocations for a receipt that is still DRAFT', async () => {
    const rejected = await attempt(async (c) => {
      await c.query(
        `INSERT INTO payment_allocations(id,company_id,created_by,payment_line_id,sales_invoice_id,amount,allocated_at) VALUES($1,$2,$3,$4,$5,50000,now())`,
        [randomUUID(), id.company, id.user, id.line, randomUUID()],
      );
    });
    expect(rejected?.message).toMatch(/Allocation requires the verified posting or posted receipt/);
  });

  it('refuses allocation writes outside read committed isolation', async () => {
    const rejected = await attempt(async (c) => {
      await c.query(
        `INSERT INTO payment_allocations(id,company_id,created_by,payment_line_id,sales_invoice_id,amount,allocated_at) VALUES($1,$2,$3,$4,$5,50000,now())`,
        [randomUUID(), id.company, id.user, id.line, randomUUID()],
      );
    }, 'SERIALIZABLE');
    expect(rejected?.code).toBe('0A000');
  });

  it('refuses an inconsistent tender (tendered - change <> amount)', async () => {
    const rejected = await attempt(async (c) => {
      await c.query(
        `INSERT INTO payment_method_contexts(id,company_id,payment_method_id,branch_id,counter_id,version_no,effective_from) VALUES($1,$2,$3,$4,$5,1,now())`,
        [id.context, id.company, id.method, id.branch, id.counter],
      );
      await c.query(
        `INSERT INTO payment_cash_tenders(id,company_id,posting_id,payment_line_id,method_version,context_id,context_version,amount,tendered_amount,change_amount)
         VALUES($1,$2,$3,$4,1,$5,1,50000,100000,10000)`,
        [randomUUID(), id.company, randomUUID(), id.line, id.context],
      );
    });
    expect(rejected?.code).toBe('23514');
    expect(rejected?.message).toMatch(/payment_cash_tenders_check/);
  });

  it('leaves no partial settlement rows behind after all rejected attempts', async () => {
    for (const table of [
      'payment_postings',
      'payment_cash_tenders',
      'payment_allocations',
      'cash_movements',
      'receivable_ledger',
    ])
      expect(await count(table), table).toBe(0);
    const receipt = await db.pool.query<{ status: string; total_amount: string }>(
      'SELECT status,total_amount FROM payment_receipts WHERE id=$1',
      [id.receipt],
    );
    expect(receipt.rows[0]).toMatchObject({ status: 'DRAFT' });
    expect(Number(receipt.rows[0]!.total_amount)).toBe(50000);
  });

  // PRC-05 (closed by migration 000063): an unapproved context must never be active or direct-post,
  // whether inserted directly or flipped on later; inactive unapproved rows stay allowed.
  it.each([
    ['active + direct post', true, true],
    ['active only', true, false],
    ['direct post only', false, true],
  ])('rejects an unapproved cash context that is %s (PRC-05)', async (_label, active, direct) => {
    const context = randomUUID();
    const rejected = await attempt(async (c) => {
      await c.query(
        `INSERT INTO payment_method_contexts(id,company_id,payment_method_id,branch_id,counter_id,version_no,active,direct_post_enabled,effective_from)
         VALUES($1,$2,$3,$4,$5,1,$6,$7,now())`,
        [context, id.company, id.method, id.branch, id.counter, active, direct],
      );
    });
    // Never leave an unapproved enabled context behind in the disposable database.
    await db.pool.query('DELETE FROM payment_method_contexts WHERE id=$1', [context]);
    expect(rejected?.code).toBe('23514');
    expect(rejected?.message).toMatch(/payment_method_contexts_enabled_requires_approval/);
  });

  it('rejects switching an existing unapproved inactive context on (PRC-05)', async () => {
    const context = randomUUID();
    await db.pool.query(
      `INSERT INTO payment_method_contexts(id,company_id,payment_method_id,branch_id,counter_id,version_no,effective_from)
       VALUES($1,$2,$3,$4,$5,1,now())`,
      [context, id.company, id.method, id.branch, id.counter],
    );
    const rejected = await attempt(async (c) => {
      await c.query(
        'UPDATE payment_method_contexts SET active=true,direct_post_enabled=true WHERE id=$1',
        [context],
      );
    });
    await db.pool.query('DELETE FROM payment_method_contexts WHERE id=$1', [context]);
    expect(rejected?.code).toBe('23514');
  });
});
