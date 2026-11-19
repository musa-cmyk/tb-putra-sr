import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pricingFixture, pricingPostgres } from '../helpers/pricing.fixture.js';
import { AuditService } from '../../src/modules/audit/audit.service.js';
import { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';
import { AccessPolicyService } from '../../src/modules/identity-access/access-policy.service.js';
import { DocumentNumberService } from '../../src/modules/purchasing/document-number.service.js';
import { ReceiptSequenceConfigurationAdapter } from '../../src/modules/payments/payment-configuration.adapter.js';
import { PaymentConfigurationProposalService } from '../../src/modules/payments/payment-configuration-proposal.service.js';

// SETUP-01 (Owner decision 2026-11-19, DEMO-B3b/B3d): numbering for cash sessions, purchase
// orders and goods receipts is proposed by an administrator and approved by an independent
// checker, like payment receipts. {SEQ:n} is accepted. Real PostgreSQL 17 with migration 000074.
describe.skipIf(
  !process.env.PRICING_TEST_DATABASE_URL && process.env.RUN_POSTGRES_INTEGRATION !== 'true',
)('SETUP-01 penomoran dokumen lewat maker-checker (PostgreSQL native)', () => {
  let pg: Awaited<ReturnType<typeof pricingPostgres>>,
    f: Awaited<ReturnType<typeof pricingFixture>>,
    proposals: PaymentConfigurationProposalService;
  const branch = randomUUID();
  const numbers = new DocumentNumberService(new AuditService());

  beforeAll(async () => {
    pg = await pricingPostgres();
    f = await pricingFixture(pg.database);
    await sql`INSERT INTO branches(id,company_id,code,name,address_json,created_by)
      VALUES(${branch},${f.company},'PST','Toko Pusat uji','{}',${f.actor.userId})`.execute(f.db);
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
      SELECT ${f.company},${f.role},id,'ALLOW',${f.actor.userId} FROM permissions
      WHERE code='admin.document_sequence.create' ON CONFLICT DO NOTHING`.execute(f.db);
    const policy = randomUUID();
    await sql`INSERT INTO approval_policies(id,company_id,module,action_code,scope_type,scope_id,condition_json,effective_from,created_by)
      VALUES(${policy},${f.company},'admin.document_sequence','admin.document_sequence.create','COMPANY',${f.company},'{}',now()-interval '1 day',${f.actor.userId})`.execute(
      f.db,
    );
    await sql`INSERT INTO approval_policy_steps(id,company_id,approval_policy_id,step_no,approver_role_id,min_approvals,allow_self_approval,created_by)
      VALUES(${randomUUID()},${f.company},${policy},1,${f.checkerRole},1,false,${f.actor.userId})`.execute(
      f.db,
    );
    const access = new AccessPolicyService(f.db);
    new ReceiptSequenceConfigurationAdapter(f.registry, access).onModuleInit();
    proposals = new PaymentConfigurationProposalService(
      f.db,
      access,
      new IdempotencyService(),
      f.requests,
    );
  }, 120_000);
  afterAll(async () => {
    // The shared CI database also checks that catalog permission 000069 is granted to nobody,
    // so this disposable fixture removes its own test grant again.
    if (f)
      await sql`DELETE FROM role_permissions WHERE company_id=${f.company} AND permission_id IN
        (SELECT id FROM permissions WHERE code='admin.document_sequence.create')`.execute(f.db);
    await pg?.close();
  });

  const startsSoon = () => new Date(Date.now() + 1500).toISOString();
  async function proposeAndApprove(body: Record<string, unknown>) {
    const queued = (await proposals.proposeSequence(f.actor, randomUUID(), {
      branch_id: branch,
      period_pattern: 'YYYYMM',
      effective_from: startsSoon(),
      effective_to: null,
      ...body,
    })) as { configuration_id: string; approval_request_id: string };
    await f.actions.record(f.checker, queued.approval_request_id, randomUUID(), {
      action: 'APPROVE',
      expectedVersion: 1,
    });
    await new Promise((done) => setTimeout(done, 1700));
    return queued;
  }
  const allocate = (documentType: string) =>
    f.db
      .transaction()
      .execute((trx) => numbers.allocate(trx, f.actor, branch, documentType, randomUUID()));
  const month = () =>
    new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Jakarta',
      year: 'numeric',
      month: '2-digit',
    })
      .format(new Date())
      .replace('-', '');

  it('membuat penomoran sesi kas lewat persetujuan dan memakai {SEQ:4}', async () => {
    const queued = await proposeAndApprove({
      document_type: 'CASH_SESSION',
      prefix_template: 'KAS/{BR}/{PERIOD}/{SEQ:4}',
    });
    const row = (
      await sql<{ document_type: string; approval_request_id: string }>`SELECT document_type,
        approval_request_id FROM document_sequences WHERE id=${queued.configuration_id}`.execute(
        f.db,
      )
    ).rows[0];
    expect(row).toEqual({
      document_type: 'CASH_SESSION',
      approval_request_id: queued.approval_request_id,
    });
    expect(await allocate('CASH_SESSION')).toBe(`KAS/PST/${month()}/0001`);
    expect(await allocate('CASH_SESSION')).toBe(`KAS/PST/${month()}/0002`);
  }, 30_000);

  it('membuat penomoran PO dan penerimaan barang dengan jenis dokumen masing-masing', async () => {
    await proposeAndApprove({
      document_type: 'PURCHASE_ORDER',
      prefix_template: 'PO/{BR}/{PERIOD}/{SEQ:4}',
    });
    await proposeAndApprove({
      document_type: 'GOODS_RECEIPT',
      prefix_template: 'GR/{BR}/{PERIOD}/{SEQ:4}',
    });
    expect(await allocate('PURCHASE_ORDER')).toBe(`PO/PST/${month()}/0001`);
    expect(await allocate('GOODS_RECEIPT')).toBe(`GR/PST/${month()}/0001`);
  }, 30_000);

  it('struk pembayaran tetap memakai bentuk pengajuan lama dan kini boleh {SEQ:4}', async () => {
    const queued = await proposeAndApprove({
      document_type: 'PAYMENT_RECEIPT',
      prefix_template: 'KW/{BR}/{PERIOD}/{SEQ:4}',
    });
    const payload = (
      await sql<{ payload: Record<string, unknown> }>`SELECT proposed_payload_json AS payload
        FROM approval_requests WHERE id=${queued.approval_request_id}`.execute(f.db)
    ).rows[0]!.payload;
    expect(payload).not.toHaveProperty('document_type');
    expect(await allocate('PAYMENT_RECEIPT')).toBe(`KW/PST/${month()}/0001`);
  }, 30_000);

  it.each([
    ['dua token urutan', 'KAS/{SEQ}/{SEQ:4}'],
    ['tanpa token urutan', 'KAS/{BR}'],
    ['token tidak dikenal', 'KAS/{SEQ:4}/{YEAR}'],
    ['lebar di luar batas', 'KAS/{SEQ:20}'],
  ])('menolak template dengan %s', async (_label, template) => {
    await expect(
      (async () =>
        proposals.proposeSequence(f.actor, randomUUID(), {
          branch_id: branch,
          document_type: 'CASH_SESSION',
          prefix_template: template,
          period_pattern: 'NONE',
          effective_from: startsSoon(),
          effective_to: null,
        }))(),
    ).rejects.toThrow(/prefix_template/);
  });

  it('menolak jenis dokumen yang tidak boleh diajukan (penjualan diatur lewat aktivasi)', async () => {
    await expect(
      (async () =>
        proposals.proposeSequence(f.actor, randomUUID(), {
          branch_id: branch,
          document_type: 'SALES_INVOICE',
          prefix_template: 'INV/{SEQ}',
          period_pattern: 'NONE',
          effective_from: startsSoon(),
          effective_to: null,
        }))(),
    ).rejects.toThrow(/document_type/);
  });

  it('database menolak mengubah format penomoran yang sudah disetujui tanpa pengajuan baru', async () => {
    const error = await f.db
      .transaction()
      .execute(async (trx) => {
        await sql`UPDATE document_sequences SET prefix_template='X/{SEQ}'
          WHERE company_id=${f.company} AND document_type='CASH_SESSION'`.execute(trx);
      })
      .then(
        () => null,
        (e: { code?: string }) => e,
      );
    expect(error?.code).toBe('23514');
  });

  it('database menolak memindahkan penomoran yang disetujui ke jenis dokumen lain', async () => {
    const error = await f.db
      .transaction()
      .execute(async (trx) => {
        await sql`UPDATE document_sequences SET document_type='PURCHASE_ORDER'
          WHERE company_id=${f.company} AND document_type='CASH_SESSION'`.execute(trx);
      })
      .then(
        () => null,
        (e: { code?: string }) => e,
      );
    expect(error?.code).toBe('23514');
  });
});
