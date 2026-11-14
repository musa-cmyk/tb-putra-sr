import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sql } from 'kysely';
import { beforeAll, afterAll, describe, it, expect, vi } from 'vitest';
import { local024Postgres } from '../helpers/local024-postgres.js';
import { salesConfirmManualFixture } from '../helpers/sales-confirm-manual.fixture.js';
import type { ActorContext } from '../../src/common/contracts.js';
import { manualProposalHash } from '../../src/modules/pricing/manual-price.contract.js';

describe.skipIf(!process.env.LOCAL024_RUN)('LOCAL025-P2 manual confirm canonical', () => {
  let pg: Awaited<ReturnType<typeof local024Postgres>>,
    f: Awaited<ReturnType<typeof salesConfirmManualFixture>>,
    tables: string[] = [];
  const checks: string[] = [];
  const snapshot = async () => {
    const r: Record<string, unknown[]> = {};
    for (const table of tables)
      r[table] = (
        await sql`SELECT to_jsonb(t) row FROM ${sql.table(table)} t ORDER BY to_jsonb(t)::text`.execute(
          f.db,
        )
      ).rows;
    return r;
  };
  const confirm = (id: string, actor: ActorContext = f.cashier, key = randomUUID(), version = 2) =>
    f.confirm.confirm(actor, key, id, { expected_version: version }, f.context);
  const rejected = async (work: () => Promise<unknown>, code: string) => {
    const before = await snapshot();
    await expect(work()).rejects.toMatchObject({ code });
    expect(await snapshot()).toEqual(before);
  };
  beforeAll(async () => {
    pg = await local024Postgres();
    f = await salesConfirmManualFixture(pg.database);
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
          join(process.env.LOCAL024_OUTPUT, 'sales-confirm-manual-proof.json'),
          JSON.stringify(
            { result: checks.length === 14 ? 'PASS' : 'FAIL', checks, tables: tables.length },
            null,
            2,
          ),
        );
    } finally {
      await pg?.close();
    }
  });
  it('01 manual biasa, snapshot baru terikat application lama, stok tidak berubah', async () => {
    const x = await f.applied(),
      before = await snapshot(),
      r = await confirm(x.order.id);
    expect(r).toMatchObject({
      status: 'CONFIRMED',
      version_no: 3,
      manual_price_applied: true,
      grand_total: '10.00',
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
    const witness = (
      await sql<{
        snapshot_json: {
          manual_price: {
            proposal_id: string;
            proposal_snapshot_hash: string;
            source_order_version: number;
            snapshot: { order_version: number };
          };
        };
        snapshot_hash: string;
      }>`SELECT snapshot_json,snapshot_hash FROM sales_order_confirmations WHERE sales_order_id=${x.order.id}`.execute(
        f.db,
      )
    ).rows[0]!;
    expect(witness.snapshot_json.manual_price).toMatchObject({
      proposal_id: x.proposal.id,
      proposal_snapshot_hash: x.proposal.snapshot_hash,
      source_order_version: 1,
      snapshot: { order_version: 2 },
    });
    expect(manualProposalHash(witness.snapshot_json)).toBe(witness.snapshot_hash);
    checks.push('SB01_APPLICATION_VERSION_AND_IMMUTABLE_CHAIN');
  });
  it('02 gabungan diskon dan alokasi invoice dinilai ulang exact', async () => {
    const x = await f.applied({
      qtys: ['1.0000', '1.0000', '1.0000'],
      lineDiscount: '0.03',
      invoice: '0.02',
    });
    expect(await confirm(x.order.id)).toMatchObject({
      grand_total: '31.00',
      manual_price_applied: true,
    });
    const rows = (
      await sql<{
        discount_amount: string;
      }>`SELECT discount_amount FROM sales_order_items WHERE sales_order_id=${x.order.id} ORDER BY line_no`.execute(
        f.db,
      )
    ).rows;
    expect(rows.map((r) => r.discount_amount)).toEqual(['0.04', '0.04', '0.03']);
    checks.push('SB05_SB06_COMBINED_EXACT_REAL_ORDER');
  });
  it('03 bawah minimum memakai action F0-B independen yang sudah menerapkan harga', async () => {
    const x = await f.applied({ price: '8.00' }),
      before = await snapshot();
    expect(await confirm(x.order.id)).toMatchObject({
      status: 'CONFIRMED',
      grand_total: '9.00',
      version_no: 3,
    });
    const after = await snapshot();
    expect(after.approval_requests).toEqual(before.approval_requests);
    expect(after.approval_actions).toEqual(before.approval_actions);
    const w = (
      await sql<{
        snapshot_json: {
          manual_price: { approval: { request_id: string; checker_ids: string[] } };
        };
      }>`SELECT snapshot_json FROM sales_order_confirmations WHERE sales_order_id=${x.order.id}`.execute(
        f.db,
      )
    ).rows[0]!;
    expect(w.snapshot_json.manual_price.approval).toMatchObject({
      request_id: x.approvalId,
      checker_ids: [f.checker.userId],
    });
    checks.push('ACGEN006_BELOW_FLOOR_EXISTING_INDEPENDENT_APPROVAL');
  });
  it('04 pencabutan override maker menolak confirm dan replay', async () => {
    const a = await f.applied(),
      b = await f.applied(),
      key = randomUUID();
    await confirm(a.order.id, f.cashier, key);
    await sql`UPDATE role_permissions SET effect='DENY' WHERE company_id=${f.company} AND role_id=${f.cashierRole} AND permission_id=(SELECT id FROM permissions WHERE code='sales.price.override')`.execute(
      f.db,
    );
    try {
      await rejected(() => confirm(b.order.id), 'FORBIDDEN');
      await rejected(() => confirm(a.order.id, f.cashier, key), 'FORBIDDEN');
    } finally {
      await sql`UPDATE role_permissions SET effect='ALLOW' WHERE company_id=${f.company} AND role_id=${f.cashierRole} AND permission_id=(SELECT id FROM permissions WHERE code='sales.price.override')`.execute(
        f.db,
      );
    }
    checks.push('ACGEN005_CURRENT_OVERRIDE_AND_REPLAY');
  });
  it('05 checker permission revoked menolak tanpa approval baru', async () => {
    const x = await f.applied({ price: '8.00' });
    await sql`UPDATE role_permissions SET effect='DENY' WHERE company_id=${f.company} AND role_id=${f.checkerRole} AND permission_id=(SELECT id FROM permissions WHERE code='sales.price.below_minimum.approve')`.execute(
      f.db,
    );
    try {
      await rejected(() => confirm(x.order.id), 'FORBIDDEN');
    } finally {
      await sql`UPDATE role_permissions SET effect='ALLOW' WHERE company_id=${f.company} AND role_id=${f.checkerRole} AND permission_id=(SELECT id FROM permissions WHERE code='sales.price.below_minimum.approve')`.execute(
        f.db,
      );
    }
    checks.push('ACGEN006_CHECKER_CURRENT_PERMISSION');
  });
  it('06 checker warehouse DENY diperiksa ulang', async () => {
    const x = await f.applied({ price: '8.00' });
    await sql`INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by) VALUES(${f.company},${f.checker.userId},'WAREHOUSE',${f.warehouse},'DENY',${f.actor.userId})`.execute(
      f.db,
    );
    try {
      await rejected(() => confirm(x.order.id), 'FORBIDDEN');
    } finally {
      await sql`UPDATE user_scopes SET effect='ALLOW' WHERE company_id=${f.company} AND user_id=${f.checker.userId} AND scope_type='WAREHOUSE' AND scope_id=${f.warehouse}`.execute(
        f.db,
      );
    }
    checks.push('ACGEN004_CHECKER_CURRENT_SCOPE_DENY');
  });
  it('07 perubahan alasan dan syarat lampiran menolak', async () => {
    const x = await f.applied();
    await sql`UPDATE reason_codes SET requires_attachment=true,version_no=version_no+1 WHERE id=${f.manualReason}`.execute(
      f.db,
    );
    try {
      await rejected(() => confirm(x.order.id), 'VALIDATION_FAILED');
    } finally {
      await sql`UPDATE reason_codes SET requires_attachment=false,version_no=version_no+1 WHERE id=${f.manualReason}`.execute(
        f.db,
      );
    }
    checks.push('SB04_REASON_ATTACHMENT_REQUIREMENT_RECHECK');
  });
  it('08 allowance user baru lebih kecil menolak, tanpa limit rekaan', async () => {
    const actor = await f.newManualActor(),
      x = await f.applied({ actor }),
      from = new Date(Date.now() + 3000).toISOString();
    const cap = await f.limits.create(f.actor, randomUUID(), {
      scope_type: 'USER',
      scope_id: actor.userId,
      allowance_amount: '0.01',
      effective_from: from,
      effective_to: null,
      reason: 'Batas uji LOCAL025 terpisah',
    });
    await f.activateLimit(cap);
    const wait = new Date(from).getTime() - Date.now() + 20;
    if (wait > 0) await new Promise((done) => setTimeout(done, wait));
    await rejected(() => confirm(x.order.id, actor), 'FORBIDDEN');
    checks.push('SB03_SB06_EFFECTIVE_SMALLER_USER_LIMIT');
  });
  it('09 perubahan nilai/qty tersimpan tanpa aplikasi baru menolak', async () => {
    const a = await f.applied();
    await sql`UPDATE sales_order_items SET selling_price=selling_price-0.01 WHERE sales_order_id=${a.order.id}`.execute(
      f.db,
    );
    await rejected(() => confirm(a.order.id), 'VERSION_CONFLICT');
    const b = await f.applied();
    await sql`UPDATE sales_order_items SET qty=2,qty_base=2*conversion_to_base WHERE sales_order_id=${b.order.id}`.execute(
      f.db,
    );
    await rejected(() => confirm(b.order.id), 'VERSION_CONFLICT');
    checks.push('SB01_PERSISTED_MONEY_QTY_BINDING');
  });
  it('10 pengajuan baru yang belum diterapkan menahan confirm', async () => {
    const x = await f.applied({ prepareOnly: true });
    await rejected(() => confirm(x.order.id, f.cashier, randomUUID(), 1), 'DEPENDENCY_UNAVAILABLE');
    checks.push('PENDING_PROPOSAL_NO_STALE_ORPHAN');
  });
  it('11 actor/sesi/versi lain tidak mengambil alih snapshot', async () => {
    const x = await f.applied(),
      other = await f.newManualActor();
    await rejected(() => confirm(x.order.id, other), 'FORBIDDEN');
    await rejected(
      () => confirm(x.order.id, { ...f.cashier, securityEpoch: f.cashier.securityEpoch + 1 }),
      'AUTHENTICATION_REQUIRED',
    );
    await rejected(() => confirm(x.order.id, f.cashier, randomUUID(), 1), 'VERSION_CONFLICT');
    checks.push('SB01_MAKER_SESSION_AND_VERSION_BINDING');
  });
  it('12 dua penerapan berurutan menelusuri sumber writer asli', async () => {
    const x = await f.applied();
    const p = await f.manual.prepare(
      f.cashier,
      randomUUID(),
      {
        ...x.input,
        expected_order_version: 2,
        lines: x.input.lines.map((l) => ({ ...l, price_override: '9.25' })),
      },
      f.context,
    );
    await f.manual.apply(f.cashier, randomUUID(), p.id);
    expect(await confirm(x.order.id, f.cashier, randomUUID(), 3)).toMatchObject({
      status: 'CONFIRMED',
      version_no: 4,
    });
    const w = (
      await sql<{
        snapshot_json: { manual_price: { source_order_version: number; chain: unknown[] } };
      }>`SELECT snapshot_json FROM sales_order_confirmations WHERE sales_order_id=${x.order.id}`.execute(
        f.db,
      )
    ).rows[0]!;
    expect(w.snapshot_json.manual_price.source_order_version).toBe(1);
    expect(w.snapshot_json.manual_price.chain).toHaveLength(2);
    checks.push('MULTIPLE_APPLICATIONS_ROOT_LINEAGE');
  });
  it('13 rollback outbox, retry/replay dan concurrency tidak menambah aplikasi', async () => {
    const x = await f.applied(),
      key = randomUUID(),
      spy = vi.spyOn(f.outbox, 'append').mockRejectedValueOnce(new Error('fault manual confirm'));
    const before = await snapshot();
    try {
      await expect(confirm(x.order.id, f.cashier, key)).rejects.toThrow('fault manual confirm');
      expect(await snapshot()).toEqual(before);
    } finally {
      spy.mockRestore();
    }
    const results = await Promise.all([
      confirm(x.order.id, f.cashier, key),
      confirm(x.order.id, f.cashier, key),
    ]);
    expect(results[0]).toEqual(results[1]);
    const after = await snapshot();
    expect(await confirm(x.order.id, f.cashier, key)).toEqual(results[0]);
    expect(await snapshot()).toEqual(after);
    expect(after.sales_manual_price_applications).toEqual(before.sales_manual_price_applications);
    checks.push('ACCMD020204_MANUAL_ROLLBACK_CONCURRENT_REPLAY');
  });
  it('14 source harga berganti melalui persetujuan canonical menolak harga lama', async () => {
    const x = await f.applied(),
      prior = await f.db
        .transaction()
        .execute((trx) => f.service.row(trx, f.actor, f.price.id, true)),
      from = new Date(Date.now() + 4000).toISOString();
    const next = await f.service.save(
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
      ),
      request = await f.propose(next);
    await f.actions.record(f.checker, request.id, randomUUID(), {
      action: 'APPROVE',
      expectedVersion: 1,
    });
    await rejected(() => confirm(x.order.id), 'VERSION_CONFLICT');
    checks.push('SB01_LATEST_CANONICAL_PRICE_SOURCE');
  });
});
