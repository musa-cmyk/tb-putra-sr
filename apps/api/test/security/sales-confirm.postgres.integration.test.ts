import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { local024Postgres } from '../helpers/local024-postgres.js';
import { salesConfirmFixture } from '../helpers/sales-confirm.fixture.js';
import { SalesConfirmService } from '../../src/modules/sales/sales-confirm.service.js';
import { SalesDraftRuntime } from '../../src/modules/sales/sales-draft-runtime.js';
import { readSalesConfirmGrant } from '../../src/modules/sales/sales-confirm-authority.js';

describe.skipIf(!process.env.LOCAL024_RUN)('LOCAL025-P1 AC-CMD-02 confirm pickup native', () => {
  let pg: Awaited<ReturnType<typeof local024Postgres>>,
    f: Awaited<ReturnType<typeof salesConfirmFixture>>;
  let tables: string[] = [];
  const checks: string[] = [];
  const snapshot = async () => {
    const state: Record<string, unknown[]> = {};
    for (const t of tables)
      state[t] = (
        await sql`SELECT to_jsonb(t) row FROM ${sql.table(t)} t ORDER BY to_jsonb(t)::text`.execute(
          f.db,
        )
      ).rows;
    return state;
  };
  const inventory = async () => await snapshot();
  const attempt = (id: string, key = randomUUID(), input: unknown = { expected_version: 1 }) =>
    f.confirm.confirm(f.cashier, key, id, input, f.context);
  const rejectUnchanged = async (work: () => Promise<unknown>, code: string) => {
    const before = await snapshot();
    await expect(work()).rejects.toMatchObject({ code });
    expect(await snapshot()).toEqual(before);
  };
  beforeAll(async () => {
    pg = await local024Postgres();
    f = await salesConfirmFixture(pg.database);
    tables = (
      await sql<{
        table_name: string;
      }>`SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY table_name`.execute(
        f.db,
      )
    ).rows.map((r) => r.table_name);
  }, 60000);
  afterAll(async () => {
    try {
      if (process.env.LOCAL024_OUTPUT)
        await writeFile(
          join(process.env.LOCAL024_OUTPUT, 'sales-confirm-native-proof.json'),
          JSON.stringify(
            { result: checks.length === 13 ? 'PASS' : 'FAIL', checks, tables: tables.length },
            null,
            2,
          ),
        );
    } finally {
      await pg?.close();
    }
  });
  it('01 positif atomic, tanpa master grant dan tanpa efek persediaan/keuangan', async () => {
    const o = await f.order(),
      before = await inventory();
    expect(await f.writer.access.hasPermission(f.cashier, 'master.price_list.read')).toBe(false);
    const receipt = await attempt(o.id);
    expect(receipt).toMatchObject({
      id: o.id,
      status: 'CONFIRMED',
      version_no: 2,
      grand_total: '11.00',
      reservation_ids: [],
      posting_available: false,
    });
    const after = await snapshot();
    for (const table of tables.filter(
      (t) =>
        ![
          'sales_orders',
          'sales_order_confirmations',
          'audit_logs',
          'outbox_events',
          'idempotency_keys',
        ].includes(t),
    ))
      expect(after[table]).toEqual(before[table]);
    expect(
      (
        await sql`SELECT id FROM audit_logs WHERE entity_id=${o.id} AND action='sales.order.confirmed'`.execute(
          f.db,
        )
      ).rows,
    ).toHaveLength(1);
    expect(
      (
        await sql`SELECT id FROM outbox_events WHERE aggregate_id=${o.id} AND event_type='sales.order.confirmed'`.execute(
          f.db,
        )
      ).rows,
    ).toHaveLength(1);
    checks.push('AC-CMD-02-01_ATOMIC_PICKUP_NO_FINANCIAL_EFFECT');
  });
  it('02 stale dan state invalid tanpa residu', async () => {
    const o = await f.order();
    await rejectUnchanged(
      () => attempt(o.id, randomUUID(), { expected_version: 2 }),
      'VERSION_CONFLICT',
    );
    await attempt(o.id);
    await rejectUnchanged(
      () => attempt(o.id, randomUUID(), { expected_version: 2 }),
      'STATE_CONFLICT',
    );
    checks.push('AC-CMD-02-03_VERSION_AND_STATE');
  });
  it('03 replay sama dan key conflict tanpa efek tambahan', async () => {
    const o = await f.order(),
      key = randomUUID(),
      receipt = await attempt(o.id, key),
      before = await snapshot();
    expect(await attempt(o.id, key)).toEqual(receipt);
    expect(await snapshot()).toEqual(before);
    await rejectUnchanged(
      () => attempt(o.id, key, { expected_version: 1, note: 'berbeda' }),
      'IDEMPOTENCY_CONFLICT',
    );
    checks.push('AC-CMD-02-04_REPLAY_KEY_CONFLICT');
  });
  it('04 pencabutan permission juga menolak replay', async () => {
    const o = await f.order(),
      key = randomUUID();
    await attempt(o.id, key);
    await sql`UPDATE role_permissions SET effect='DENY' WHERE company_id=${f.company} AND role_id=${f.cashierRole} AND permission_id=(SELECT id FROM permissions WHERE code='sales.order.confirm')`.execute(
      f.db,
    );
    try {
      await rejectUnchanged(() => attempt(o.id, key), 'FORBIDDEN');
    } finally {
      await sql`UPDATE role_permissions SET effect='ALLOW' WHERE company_id=${f.company} AND role_id=${f.cashierRole} AND permission_id=(SELECT id FROM permissions WHERE code='sales.order.confirm')`.execute(
        f.db,
      );
    }
    checks.push('AC-CMD-02-02_CURRENT_PERMISSION_REPLAY');
  });
  it('05 company, scope DENY dan sesi terbaru', async () => {
    const o = await f.order();
    await rejectUnchanged(
      () =>
        f.confirm.confirm(
          { ...f.cashier, companyId: randomUUID() },
          randomUUID(),
          o.id,
          { expected_version: 1 },
          f.context,
        ),
      'AUTHENTICATION_REQUIRED',
    );
    await rejectUnchanged(
      () =>
        f.confirm.confirm(
          { ...f.cashier, securityEpoch: f.cashier.securityEpoch + 1 },
          randomUUID(),
          o.id,
          { expected_version: 1 },
          f.context,
        ),
      'AUTHENTICATION_REQUIRED',
    );
    await sql`INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by) VALUES(${f.company},${f.cashier.userId},'WAREHOUSE',${f.warehouse},'DENY',${f.actor.userId})`.execute(
      f.db,
    );
    try {
      await rejectUnchanged(() => attempt(o.id), 'SCOPE_FORBIDDEN');
    } finally {
      await sql`UPDATE user_scopes SET effect='ALLOW' WHERE company_id=${f.company} AND user_id=${f.cashier.userId} AND scope_type='WAREHOUSE' AND scope_id=${f.warehouse}`.execute(
        f.db,
      );
    }
    checks.push('AC-GEN_02_03_06_COMPANY_SCOPE_SESSION');
  });
  it('06 harga/source version berubah tanpa repricing diam-diam', async () => {
    const o = await f.order();
    const prior = await f.db
      .transaction()
      .execute((trx) => f.service.row(trx, f.actor, f.price.id, true));
    const from = new Date(Date.now() + 4000).toISOString();
    const successor = await f.service.save(
      f.actor,
      randomUUID(),
      f.itemInput({
        sku_id: f.draftSku.id,
        unit_id: f.draftUnit.id,
        selling_price: '12.03',
        minimum_price: '9.00',
        effective_from: from,
        effective_to: null,
        supersedes_price_item_id: prior.id,
        supersedes_price_item_version_no: prior.version_no,
      }),
      undefined,
      undefined,
      f.list.id,
    );
    const request = await f.propose(successor);
    await f.actions.record(f.checker, request.id, randomUUID(), {
      action: 'APPROVE',
      expectedVersion: 1,
    });
    await rejectUnchanged(() => attempt(o.id), 'VERSION_CONFLICT');
    const wait = new Date(from).getTime() - Date.now() + 20;
    if (wait > 0) await new Promise((done) => setTimeout(done, wait));
    checks.push('SB01_PRICE_VERSION_RECHECK');
  });
  it('07 unit/SKU tidak aktif menolak', async () => {
    const o = await f.order();
    await sql`UPDATE product_skus SET sales_enabled=false,version_no=version_no+1 WHERE company_id=${f.company} AND id=${f.draftSku.id}`.execute(
      f.db,
    );
    try {
      await rejectUnchanged(() => attempt(o.id), 'VERSION_CONFLICT');
    } finally {
      await sql`UPDATE product_skus SET sales_enabled=true,version_no=version_no+1 WHERE company_id=${f.company} AND id=${f.draftSku.id}`.execute(
        f.db,
      );
    }
    checks.push('BR03_EFFECTIVE_SKU_UNIT_RECHECK');
  });
  it('08 kebutuhan gabungan SKU/lokasi menolak walau tiap baris cukup', async () => {
    const l = { sku_id: f.draftSku.id, unit_id: f.draftUnit.id, qty: '6.0000' };
    const o = await f.writer.create(
      f.cashier,
      randomUUID(),
      f.draftInput({ items: [l, l] }),
      f.context,
    );
    await rejectUnchanged(() => attempt(o.id), 'INSUFFICIENT_STOCK');
    checks.push('BR06_AGGREGATE_AVAILABLE_NO_TOLERANCE');
  });
  it('09 proyeksi reserved tidak cocok canonical menolak', async () => {
    const o = await f.order();
    await sql`UPDATE stock_balances SET reserved_qty=1,version_no=version_no+1 WHERE company_id=${f.company} AND sku_id=${f.draftSku.id} AND stock_location_id=${f.location}`.execute(
      f.db,
    );
    try {
      await rejectUnchanged(() => attempt(o.id), 'DEPENDENCY_UNAVAILABLE');
    } finally {
      await sql`UPDATE stock_balances SET reserved_qty=0,version_no=version_no+1 WHERE company_id=${f.company} AND sku_id=${f.draftSku.id} AND stock_location_id=${f.location}`.execute(
        f.db,
      );
    }
    checks.push('BR06_CANONICAL_STOCK_RECONCILIATION');
  });
  it('10 kebijakan reservation, delivery dan kredit belum lengkap ditolak', async () => {
    const o = await f.order();
    await rejectUnchanged(
      () =>
        attempt(o.id, randomUUID(), { expected_version: 1, reservation_policy: 'TIDAK_DIKARANG' }),
      'DEPENDENCY_UNAVAILABLE',
    );
    await sql`UPDATE sales_orders SET fulfillment_type='DELIVERY' WHERE id=${o.id}`.execute(f.db);
    await rejectUnchanged(() => attempt(o.id), 'DEPENDENCY_UNAVAILABLE');
    await sql`UPDATE sales_orders SET fulfillment_type='PICKUP',customer_id=${f.customer.id} WHERE id=${o.id}`.execute(
      f.db,
    );
    // P5 membuka CASH customer terikat resolver; perubahan SQL tanpa rebind tetap ditolak.
    await rejectUnchanged(() => attempt(o.id), 'VERSION_CONFLICT');
    checks.push('CONFIG_RESERVATION_CREDIT_FAIL_CLOSED');
  });
  it('11 rollback audit/outbox dan retry bersih', async () => {
    for (const target of [f.audit, f.outbox]) {
      const o = await f.order();
      const spy = vi.spyOn(target, 'append').mockRejectedValueOnce(new Error('fault synthetic'));
      const before = await snapshot();
      try {
        await expect(attempt(o.id)).rejects.toThrow('fault synthetic');
        expect(await snapshot()).toEqual(before);
      } finally {
        spy.mockRestore();
      }
      expect(await attempt(o.id)).toMatchObject({ status: 'CONFIRMED', version_no: 2 });
    }
    checks.push('AC-CMD-02-02_AUDIT_OUTBOX_ROLLBACK_RETRY');
  });
  it('12 dua command bersamaan, satu efek; SQL history/POST diblokir', async () => {
    const o = await f.order(),
      key = randomUUID(),
      receipts = await Promise.all([attempt(o.id, key), attempt(o.id, key)]);
    expect(receipts[0]).toEqual(receipts[1]);
    await expect(
      sql`UPDATE sales_order_confirmations SET snapshot_hash=${'0'.repeat(64)} WHERE sales_order_id=${o.id}`.execute(
        f.db,
      ),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      sql`UPDATE sales_orders SET status='POSTED',version_no=version_no+1 WHERE id=${o.id}`.execute(
        f.db,
      ),
    ).rejects.toMatchObject({ code: '23514' });
    const fresh = await f.order();
    await expect(
      sql`UPDATE sales_orders SET status='CONFIRMED',version_no=version_no+1 WHERE id=${fresh.id}`.execute(
        f.db,
      ),
    ).rejects.toMatchObject({ code: '23514' });
    checks.push('AC-CMD-02-04_CONCURRENCY_AND_SQL_FENCE');
  });
  it('13 default runtime tertutup, grant palsu ditolak, receipt tersedia sesudah service dibuat ulang', async () => {
    const o = await f.order();
    const closed = new SalesConfirmService(
      f.db,
      f.writer.pricing,
      new SalesDraftRuntime(),
      f.audit,
      f.outbox,
      f.idempotency,
    );
    await rejectUnchanged(
      () => closed.confirm(f.cashier, randomUUID(), o.id, { expected_version: 1 }, f.context),
      'DEPENDENCY_UNAVAILABLE',
    );
    await f.db.transaction().execute((trx) =>
      Promise.resolve().then(() => {
        expect(() => readSalesConfirmGrant({}, trx)).toThrow(
          'Otoritas konfirmasi Sales tidak sah.',
        );
      }),
    );
    const key = randomUUID(),
      receipt = await attempt(o.id, key);
    const restarted = new SalesConfirmService(
      f.db,
      f.writer.pricing,
      f.runtime,
      f.audit,
      f.outbox,
      f.idempotency,
    );
    const before = await snapshot();
    expect(
      await restarted.confirm(f.cashier, key, o.id, { expected_version: 1 }, f.context),
    ).toEqual(receipt);
    expect(await snapshot()).toEqual(before);
    const witness = (
      await sql<{
        snapshot_hash: string;
        snapshot_json: unknown;
        result_json: unknown;
      }>`SELECT snapshot_hash,snapshot_json,result_json FROM sales_order_confirmations WHERE sales_order_id=${o.id}`.execute(
        f.db,
      )
    ).rows[0]!;
    expect(witness.result_json).toEqual(receipt);
    expect(witness.snapshot_hash).toBe(f.idempotency.requestHash(witness.snapshot_json));
    checks.push('DEFAULT_CLOSED_BRANDED_GRANT_RECREATED_SERVICE_REPLAY');
  });
});
