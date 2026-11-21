import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pricingFixture, pricingPostgres } from '../helpers/pricing.fixture.js';
import { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';
import { AccessPolicyService } from '../../src/modules/identity-access/access-policy.service.js';
import { PaymentMethodCreateService } from '../../src/modules/payments/payment-method-create.service.js';

// SETUP-02 (Owner decision 2026-11-19, DEMO-B3a): payment methods are created through the menu.
// Real PostgreSQL 17 with migration 000075.
describe.skipIf(
  !process.env.PRICING_TEST_DATABASE_URL && process.env.RUN_POSTGRES_INTEGRATION !== 'true',
)('SETUP-02 membuat metode bayar (PostgreSQL native)', () => {
  let pg: Awaited<ReturnType<typeof pricingPostgres>>,
    f: Awaited<ReturnType<typeof pricingFixture>>,
    service: PaymentMethodCreateService;

  beforeAll(async () => {
    pg = await pricingPostgres();
    f = await pricingFixture(pg.database);
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
      SELECT ${f.company},${f.role},id,'ALLOW',${f.actor.userId} FROM permissions
      WHERE code='master.payment_method.create' ON CONFLICT DO NOTHING`.execute(f.db);
    service = new PaymentMethodCreateService(
      f.db,
      new AccessPolicyService(f.db),
      f.audit,
      f.outbox,
      new IdempotencyService(),
    );
  }, 120_000);
  afterAll(async () => {
    if (f)
      await sql`DELETE FROM role_permissions WHERE company_id=${f.company} AND permission_id IN
        (SELECT id FROM permissions WHERE code='master.payment_method.create')`.execute(f.db);
    await pg?.close();
  });

  it('izin baru tercatat di katalog resmi dan tidak diberikan otomatis', async () => {
    const row = (
      await sql<{ code: string; sensitive: boolean }>`SELECT code,sensitive FROM permissions
        WHERE id='5a1e0000-0000-4000-8000-000000000922'`.execute(f.db)
    ).rows[0];
    expect(row).toEqual({ code: 'master.payment_method.create', sensitive: true });
  });

  it.each([
    ['CASH', 'TUNAI', 'Tunai', false, false],
    ['BANK_TRANSFER', 'TRF-BCA', 'Transfer BCA', true, false],
    ['QRIS', 'QRIS', 'QRIS toko', true, false],
    ['RECEIVABLE', 'TEMPO', 'Kredit / tempo', false, true],
  ] as const)(
    'membuat metode %s dengan tanda yang sesuai jenisnya',
    async (type, code, name, reference, receivable) => {
      const created = await service.create(f.actor, randomUUID(), {
        code: code.toLowerCase(),
        name: `  ${name}  `,
        method_type: type,
      });
      expect(created).toMatchObject({
        code,
        name,
        method_type: type,
        requires_reference: reference,
        creates_receivable: receivable,
        active: true,
        version_no: 1,
      });
      const audit = await sql<{ n: number }>`SELECT count(*)::int AS n FROM audit_logs
        WHERE company_id=${f.company} AND entity_id=${created.id}
          AND action='master.payment_method.created'`.execute(f.db);
      expect(audit.rows[0]!.n).toBe(1);
      const outbox = await sql<{ n: number }>`SELECT count(*)::int AS n FROM outbox_events
        WHERE company_id=${f.company} AND aggregate_id=${created.id}`.execute(f.db);
      expect(outbox.rows[0]!.n).toBe(1);
    },
  );

  it('mengulang kunci yang sama memberi bukti yang sama tanpa membuat dua kali', async () => {
    const key = randomUUID();
    const body = { code: 'TRF-BRI', name: 'Transfer BRI', method_type: 'BANK_TRANSFER' };
    const first = await service.create(f.actor, key, body);
    const again = await service.create(f.actor, key, body);
    expect(again).toEqual(first);
    const rows = await sql<{ n: number }>`SELECT count(*)::int AS n FROM payment_methods
      WHERE company_id=${f.company} AND code='TRF-BRI'`.execute(f.db);
    expect(rows.rows[0]!.n).toBe(1);
  });

  it('menolak kode yang sudah dipakai dengan pesan yang jelas', async () => {
    await expect(
      service.create(f.actor, randomUUID(), {
        code: 'TUNAI',
        name: 'Tunai kedua',
        method_type: 'CASH',
      }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('menolak jenis yang belum didukung dan pengguna tanpa izin', async () => {
    await expect(
      (async () =>
        service.create(f.actor, randomUUID(), {
          code: 'KARTU',
          name: 'Kartu debit',
          method_type: 'CARD',
        }))(),
    ).rejects.toThrow(/method_type/);
    await expect(
      service.create(f.checker, randomUUID(), {
        code: 'LAIN',
        name: 'Lain',
        method_type: 'CASH',
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('tidak melewati aturan persetujuan bila aturan itu dipasang untuk tindakan ini', async () => {
    const policy = randomUUID();
    await sql`INSERT INTO approval_policies(id,company_id,module,action_code,scope_type,scope_id,condition_json,effective_from,created_by)
      VALUES(${policy},${f.company},'master.payment_method','master.payment_method.create','COMPANY',${f.company},'{}',now()-interval '1 day',${f.actor.userId})`.execute(
      f.db,
    );
    await expect(
      service.create(f.actor, randomUUID(), {
        code: 'GIRO',
        name: 'Giro',
        method_type: 'CASH',
      }),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    await sql`UPDATE approval_policies SET active=false WHERE id=${policy}`.execute(f.db);
  });
});
