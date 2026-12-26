import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asOwner } from '../helpers/owner-direct.fixture.js';
import { pricingFixture, pricingPostgres } from '../helpers/pricing.fixture.js';
import { AccessPolicyService } from '../../src/modules/identity-access/access-policy.service.js';
import { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';
import { InventoryPostingService } from '../../src/modules/inventory/inventory-posting.service.js';
import { ProductSkuService } from '../../src/modules/reference-master/product-sku.service.js';
import { TemplateImportService } from '../../src/modules/template-import/template-import.service.js';
import { TemplateImportApprovalAdapter } from '../../src/modules/template-import/template-import.adapter.js';

// IMP-04 (Owner 2026-12-08): opening customer deposits from deposit-awal.csv into the deposit ledger.
const HEADER = 'kode_pelanggan;saldo_deposit';
const csv = (...lines: string[]) =>
  Buffer.from('\uFEFF' + [HEADER, ...lines].join('\r\n') + '\r\n', 'utf8').toString('base64');

describe.skipIf(
  !process.env.PRICING_TEST_DATABASE_URL && process.env.RUN_POSTGRES_INTEGRATION !== 'true',
)('IMP-04 template import of opening deposits PostgreSQL', () => {
  let db: Awaited<ReturnType<typeof pricingPostgres>>,
    f: Awaited<ReturnType<typeof pricingFixture>>,
    service: TemplateImportService,
    known: string;
  beforeAll(async () => {
    db = await pricingPostgres();
    f = await pricingFixture(db.database);
    const access = new AccessPolicyService(f.db),
      idem = new IdempotencyService();
    service = new TemplateImportService(
      f.db,
      access,
      f.audit,
      f.outbox,
      idem,
      f.requests,
      f.actions,
      f.customerService,
      new ProductSkuService(f.db, f.audit, idem, f.outbox),
      f.service,
      new InventoryPostingService(f.db, f.audit, idem, f.outbox),
    );
    new TemplateImportApprovalAdapter(f.registry, service).onModuleInit();
    const maker = [
      'migration.manage',
      'migration.read',
      'migration.validate',
      'migration.commit',
      'reconciliation.run',
      'approval.request.create',
    ];
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
      SELECT ${f.company},${f.role},id,'ALLOW',${f.actor.userId} FROM permissions
      WHERE code IN (${sql.join(maker)}) ON CONFLICT DO NOTHING`.execute(f.db);
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
      SELECT ${f.company},${f.checkerRole},id,'ALLOW',${f.actor.userId} FROM permissions
      WHERE code IN('migration.read','migration.approve') ON CONFLICT DO NOTHING`.execute(f.db);
    const policy = randomUUID();
    await sql`INSERT INTO approval_policies(id,company_id,module,action_code,scope_type,scope_id,condition_json,effective_from,created_by)
      VALUES(${policy},${f.company},'migration','migration.template.approve','COMPANY',${f.company},'{}',now()-interval '1 day',${f.actor.userId})`.execute(
      f.db,
    );
    await sql`INSERT INTO approval_policy_steps(id,company_id,approval_policy_id,step_no,approver_role_id,min_approvals,allow_self_approval,created_by)
      VALUES(${randomUUID()},${f.company},${policy},1,${f.checkerRole},1,false,${f.actor.userId})`.execute(
      f.db,
    );
    const customer = async (no: string, name: string) =>
      (await f.customerService.saveCustomer(f.actor, randomUUID(), {
        customer_no: no,
        customer_type_id: (f.type as { id: string }).id,
        name,
      })) as { id: string };
    await customer('DEP-A', 'Toko Deposit A');
    await customer('DEP-B', 'Toko Deposit B');
    known = (await customer('DEP-C', 'Toko Sudah Setor')).id;
    // DEP-C already has deposit history (a synthetic top-up entry; its top-up record check is
    // switched off for this one insert), so an opening deposit is refused for it.
    const posting = randomUUID(),
      topup = randomUUID();
    await f.db.transaction().execute(async (trx) => {
      await sql`ALTER TABLE customer_deposit_ledger DISABLE TRIGGER customer_deposit_ledger_topup_check`.execute(
        trx,
      );
      await sql`INSERT INTO customer_deposit_ledger(id,company_id,posting_id,sequence_no,occurred_at,created_by,
          customer_id,entry_type,amount_delta,reference_type,reference_id)
        VALUES(${randomUUID()},${f.company},${posting},1,now(),${f.actor.userId},${known},'TOPUP',10000,
          'customer_deposit_topup',${topup})`.execute(trx);
      await sql`ALTER TABLE customer_deposit_ledger ENABLE TRIGGER customer_deposit_ledger_topup_check`.execute(
        trx,
      );
    });
  }, 120_000);
  afterAll(async () => db?.close());

  const start = () =>
    service.create(f.actor, randomUUID(), {
      source_system: 'TEMPLATE',
      import_type: 'OPENING_DEPOSIT',
    });
  async function check(id: string, version: number, content: string) {
    const up = await service.upload(f.actor, randomUUID(), id, {
      expected_version: version,
      file_name: 'deposit-awal.csv',
      content_base64: content,
    });
    const mapped = await service.map(f.actor, randomUUID(), id, up.version_no);
    return service.validate(f.actor, randomUUID(), id, mapped.version_no);
  }
  async function approve(id: string) {
    const b = await service.read(f.actor, id);
    const request = (
      await sql<{ version_no: number }>`SELECT version_no FROM approval_requests
        WHERE id=${b.approval_request_id}`.execute(f.db)
    ).rows[0]!;
    await expect(
      service.approve(f.actor, randomUUID(), id, b.version_no, request.version_no),
    ).rejects.toMatchObject({ status: 403 });
    await service.approve(f.checker, randomUUID(), id, b.version_no, request.version_no);
    return service.read(f.actor, id);
  }
  const balance = async (no: string) =>
    (
      await sql<{ b: string }>`SELECT coalesce(sum(l.amount_delta),0)::numeric(19,2)::text b
        FROM customer_deposit_ledger l JOIN customers c ON c.id=l.customer_id
        WHERE c.company_id=${f.company} AND c.customer_no=${no}`.execute(f.db)
    ).rows[0]!.b;

  it('marks unknown customers, duplicates, bad amounts and customers with deposit history', async () => {
    const b = await start();
    const result = await check(
      b.id,
      b.version_no,
      csv('TIDAK-ADA;1000', 'DEP-A;abc', 'dep-b;0', 'DEP-C;5000', 'DEP-A;7000'),
    );
    expect(result.status).toBe('VALIDATED');
    expect(result.approval_request_id).toBeNull();
    const rows = (await service.preview(f.actor, b.id)).rows.map((r) => r.issues.join(' | '));
    expect(rows[0]).toMatch(/belum ada/u);
    expect(rows[1]).toMatch(/tidak valid/u);
    expect(rows[1]).toMatch(/lebih dari sekali/u);
    expect(rows[2]).toMatch(/lebih dari 0/u);
    expect(rows[3]).toMatch(/sudah punya riwayat deposit/u);
    expect(await balance('DEP-A')).toBe('0.00');
  });

  it('adds opening deposits through the deposit ledger once; replays add nothing; the DB refuses entries without evidence', async () => {
    const b = await start();
    const checked = await check(b.id, b.version_no, csv('DEP-A;Rp 250.000', 'dep-b;1.500,50'));
    expect(checked.status).toBe('NEEDS_REVIEW');
    const approved = await approve(b.id);
    const committed = await service.commit(f.actor, randomUUID(), b.id, approved.version_no);
    expect(committed.summary).toMatchObject({ created: 2, replayed: 0 });
    expect(await balance('DEP-A')).toBe('250000.00');
    expect(await balance('DEP-B')).toBe('1500.50');
    const done = await service.reconcile(f.actor, randomUUID(), b.id, committed.version_no);
    expect(done.summary.reconciliation).toMatchObject({ matched: 2, result: 'MATCHED' });

    // OWNER-DIRECT-01: the Owner approves their own import, with a reason.
    const own = await start();
    const ownChecked = await check(own.id, own.version_no, csv('DEP-A;250000'));
    const owner = { company: f.company, user: f.actor.userId, approverRole: f.checkerRole };
    await asOwner(f.db, owner, async () => {
      await f.actions.record(f.actor, ownChecked.approval_request_id!, randomUUID(), {
        action: 'APPROVE',
        comment: 'Data lama sudah saya cek',
        expectedVersion: 1,
      });
    });
    const ownApproved = await service.read(f.actor, own.id);
    expect(ownApproved.status).toBe('APPROVED');
    expect(
      (await service.commit(f.actor, randomUUID(), own.id, ownApproved.version_no)).summary,
    ).toMatchObject({ created: 0, replayed: 1 });

    const again = await start();
    const replay = await check(again.id, again.version_no, csv('DEP-A;250000', 'DEP-B;1500.5'));
    expect(replay.summary).toMatchObject({ error: 0, create: 0, replay: 2 });
    const ok = await approve(again.id);
    const second = await service.commit(f.actor, randomUUID(), again.id, ok.version_no);
    expect(second.summary).toMatchObject({ created: 0, replayed: 2 });
    expect(await balance('DEP-A')).toBe('250000.00');

    const changed = await start();
    const refused = await check(changed.id, changed.version_no, csv('DEP-A;300000'));
    expect(refused.status).toBe('VALIDATED');
    expect((await service.preview(f.actor, changed.id)).rows[0]!.issues.join(' ')).toMatch(
      /jumlah lain/u,
    );

    // Without an approved import row, the database refuses an opening deposit entry.
    const customerB = (
      await sql<{
        id: string;
      }>`SELECT id FROM customers WHERE company_id=${f.company} AND customer_no='DEP-B'`.execute(
        f.db,
      )
    ).rows[0]!.id;
    await expect(
      f.db.transaction().execute(async (trx) => {
        await sql`INSERT INTO customer_deposit_ledger(id,company_id,posting_id,sequence_no,occurred_at,created_by,
            customer_id,entry_type,amount_delta,reference_type,reference_id)
          VALUES(${randomUUID()},${f.company},${randomUUID()},1,now(),${f.actor.userId},${customerB},
            'OPENING_BALANCE',100,'migration_row',${randomUUID()})`.execute(trx);
      }),
    ).rejects.toThrow();
  });
});
