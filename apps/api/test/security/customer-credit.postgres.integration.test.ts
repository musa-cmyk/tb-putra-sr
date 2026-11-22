import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pricingFixture, pricingPostgres } from '../helpers/pricing.fixture.js';
import { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';
import { AccessPolicyService } from '../../src/modules/identity-access/access-policy.service.js';
import { CustomerCreditService } from '../../src/modules/customer-credit/customer-credit.service.js';

// CRD-01a (Owner decisions 2026-11-22: CR-01 term per customer, CR-04 the Owner sets it directly).
// Real PostgreSQL 17 with migration 000080.
describe.skipIf(
  !process.env.PRICING_TEST_DATABASE_URL && process.env.RUN_POSTGRES_INTEGRATION !== 'true',
)('CRD-01a profil kredit pelanggan (PostgreSQL native)', () => {
  let pg: Awaited<ReturnType<typeof pricingPostgres>>,
    f: Awaited<ReturnType<typeof pricingFixture>>,
    service: CustomerCreditService;
  const codes = [
    'finance.customer_credit.read',
    'finance.customer_credit.create',
    'finance.customer_credit.update',
    'finance.customer_credit.deactivate',
  ];

  beforeAll(async () => {
    pg = await pricingPostgres();
    f = await pricingFixture(pg.database);
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
      SELECT ${f.company},${f.role},id,'ALLOW',${f.actor.userId} FROM permissions
      WHERE code IN (${sql.join(codes)}) ON CONFLICT DO NOTHING`.execute(f.db);
    service = new CustomerCreditService(
      f.db,
      new AccessPolicyService(f.db),
      f.audit,
      f.outbox,
      new IdempotencyService(),
    );
  }, 120_000);
  afterAll(async () => {
    // The shared CI database checks that new catalog permissions are granted to nobody.
    if (f)
      await sql`DELETE FROM role_permissions WHERE company_id=${f.company} AND permission_id IN
        (SELECT id FROM permissions WHERE code IN (${sql.join(codes)}))`.execute(f.db);
    await pg?.close();
  });
  const customer = () =>
    f.customerService.saveCustomer(
      f.actor,
      randomUUID(),
      f.input({ name: `Kontraktor ${randomUUID().slice(0, 6)}` }),
    );

  it('izin baru tercatat di katalog resmi dan tidak diberikan otomatis', async () => {
    const rows = await sql<{ code: string }>`SELECT code FROM permissions
      WHERE id IN ('5a1e0000-0000-4000-8000-000000000926','5a1e0000-0000-4000-8000-000000000927',
        '5a1e0000-0000-4000-8000-000000000928','5a1e0000-0000-4000-8000-000000000929') ORDER BY code`.execute(
      f.db,
    );
    expect(rows.rows.map((r) => r.code)).toEqual([...codes].sort());
  });

  it('membuat profil: batas, tempo, paparan dihitung dari piutang', async () => {
    const c = await customer();
    const created = await service.create(f.actor, randomUUID(), {
      customer_id: c.id,
      credit_limit: '5000000',
      payment_term_days: 14,
    });
    expect(created).toMatchObject({
      customer_id: c.id,
      credit_limit: '5000000.00',
      payment_term_days: 14,
      credit_status: 'ACTIVE',
      version_no: 1,
      exposure: {
        outstanding: '0.00',
        available: '5000000.00',
        overdue_invoices: 0,
        grace_days: 7,
      },
      credit_allowed: true,
    });
    await expect(
      service.create(f.actor, randomUUID(), {
        customer_id: c.id,
        credit_limit: '1',
        payment_term_days: 7,
      }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    const audit = await sql<{ n: number }>`SELECT count(*)::int n FROM audit_logs
      WHERE company_id=${f.company} AND entity_id=${created.id} AND action='finance.customer_credit.created'`.execute(
      f.db,
    );
    expect(audit.rows[0]!.n).toBe(1);
  });

  it('mengubah dengan versi, menghentikan, lalu mengaktifkan lagi', async () => {
    const c = await customer();
    const p = await service.create(f.actor, randomUUID(), {
      customer_id: c.id,
      credit_limit: '1000000',
      payment_term_days: 7,
    });
    const updated = await service.update(f.actor, randomUUID(), p.id, {
      expected_version: 1,
      credit_limit: '2500000.5',
      payment_term_days: 30,
    });
    expect(updated).toMatchObject({
      credit_limit: '2500000.50',
      payment_term_days: 30,
      version_no: 2,
    });
    await expect(
      service.update(f.actor, randomUUID(), p.id, {
        expected_version: 1,
        credit_limit: '1',
        payment_term_days: 1,
      }),
    ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    const stopped = await service.deactivate(f.actor, randomUUID(), p.id, {
      expected_version: 2,
      reason: 'Sering telat bayar',
    });
    expect(stopped).toMatchObject({
      credit_status: 'INACTIVE',
      version_no: 3,
      credit_allowed: false,
    });
    await expect(
      service.update(f.actor, randomUUID(), p.id, {
        expected_version: 3,
        credit_limit: '1',
        payment_term_days: 1,
      }),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    const again = await service.update(f.actor, randomUUID(), p.id, {
      expected_version: 3,
      credit_limit: '500000',
      payment_term_days: 7,
      credit_status: 'ACTIVE',
    });
    expect(again).toMatchObject({ credit_status: 'ACTIVE', version_no: 4 });
  });

  it('tempo 0 hari atau batas 0 berarti tidak boleh kredit', async () => {
    const c = await customer();
    const p = await service.create(f.actor, randomUUID(), {
      customer_id: c.id,
      credit_limit: '1000000',
      payment_term_days: 0,
    });
    expect(p.credit_allowed).toBe(false);
  });

  it('mengulang kunci yang sama tidak membuat dua kali; nilai tidak sah ditolak', async () => {
    const c = await customer();
    const key = randomUUID();
    const body = { customer_id: c.id, credit_limit: '100000', payment_term_days: 7 };
    const first = await service.create(f.actor, key, body);
    expect((await service.create(f.actor, key, body)).id).toBe(first.id);
    await expect(
      (async () =>
        service.create(f.actor, randomUUID(), {
          customer_id: c.id,
          credit_limit: '-5',
          payment_term_days: 7,
        }))(),
    ).rejects.toThrow();
    await expect(
      (async () =>
        service.create(f.actor, randomUUID(), {
          customer_id: c.id,
          credit_limit: '5',
          payment_term_days: 400,
        }))(),
    ).rejects.toThrow();
  });

  it('pengguna tanpa izin ditolak; database menjaga riwayat dan versi', async () => {
    const c = await customer();
    await expect(
      service.create(f.noPermission, randomUUID(), {
        customer_id: c.id,
        credit_limit: '1',
        payment_term_days: 7,
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const p = await service.create(f.actor, randomUUID(), {
      customer_id: c.id,
      credit_limit: '1',
      payment_term_days: 7,
    });
    for (const statement of [
      sql`DELETE FROM customer_credit_profiles WHERE id=${p.id}::uuid`,
      sql`UPDATE customer_credit_profiles SET credit_limit=999 WHERE id=${p.id}::uuid`,
    ])
      await expect(statement.execute(f.db)).rejects.toMatchObject({ code: '23514' });
  });
});
