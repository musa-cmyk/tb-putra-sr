import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pricingFixture, pricingPostgres } from '../helpers/pricing.fixture.js';
import { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';
import { AccessPolicyService } from '../../src/modules/identity-access/access-policy.service.js';
import { BankCreateService } from '../../src/modules/payments/bank-create.service.js';

// PAY-NC-01a (Owner decision 2026-11-22, NC-02): the Owner adds destination bank accounts through
// the menu; only the last four digits are ever stored. Real PostgreSQL 17 with migration 000078.
describe.skipIf(
  !process.env.PRICING_TEST_DATABASE_URL && process.env.RUN_POSTGRES_INTEGRATION !== 'true',
)('PAY-NC-01a menambah rekening bank (PostgreSQL native)', () => {
  let pg: Awaited<ReturnType<typeof pricingPostgres>>,
    f: Awaited<ReturnType<typeof pricingFixture>>,
    service: BankCreateService;
  const account = '1234567890';

  beforeAll(async () => {
    pg = await pricingPostgres();
    f = await pricingFixture(pg.database);
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
      SELECT ${f.company},${f.role},id,'ALLOW',${f.actor.userId} FROM permissions
      WHERE code='master.bank.create' ON CONFLICT DO NOTHING`.execute(f.db);
    service = new BankCreateService(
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
        (SELECT id FROM permissions WHERE code='master.bank.create')`.execute(f.db);
    await pg?.close();
  });

  it('izin baru tercatat di katalog resmi dan tidak diberikan otomatis', async () => {
    const row = (
      await sql<{ code: string; sensitive: boolean }>`SELECT code,sensitive FROM permissions
        WHERE id='5a1e0000-0000-4000-8000-000000000925'`.execute(f.db)
    ).rows[0];
    expect(row).toEqual({ code: 'master.bank.create', sensitive: true });
  });

  it('menyimpan rekening hanya dengan 4 angka terakhir, di mana pun', async () => {
    const created = await service.create(f.actor, randomUUID(), {
      code: 'bca-toko',
      name: '  BCA  ',
      account_name: 'TB Putra SR',
      account_no: '1234-5678 90',
    });
    expect(created).toMatchObject({
      code: 'BCA-TOKO',
      name: 'BCA',
      account_name: 'TB Putra SR',
      account_no_masked: '•••• 7890',
      branch_id: null,
      active: true,
      version_no: 1,
    });
    // The full number appears in no table this command wrote.
    const leaks = await sql<{ n: number }>`SELECT
        (SELECT count(*) FROM banks WHERE company_id=${f.company} AND to_jsonb(banks)::text LIKE ${'%' + account + '%'})
      + (SELECT count(*) FROM audit_logs WHERE company_id=${f.company} AND to_jsonb(audit_logs)::text LIKE ${'%' + account + '%'})
      + (SELECT count(*) FROM outbox_events WHERE company_id=${f.company} AND to_jsonb(outbox_events)::text LIKE ${'%' + account + '%'})
      + (SELECT count(*) FROM idempotency_keys WHERE company_id=${f.company} AND to_jsonb(idempotency_keys)::text LIKE ${'%' + account + '%'})
      AS n`.execute(f.db);
    expect(Number(leaks.rows[0]!.n)).toBe(0);
    const audit = await sql<{ n: number }>`SELECT count(*)::int AS n FROM audit_logs
      WHERE company_id=${f.company} AND entity_id=${created.id} AND action='master.bank.created'`.execute(
      f.db,
    );
    expect(audit.rows[0]!.n).toBe(1);
  });

  it('mengulang kunci yang sama memberi bukti yang sama; kode ganda ditolak', async () => {
    const key = randomUUID();
    const body = {
      code: 'BRI-TOKO',
      name: 'BRI',
      account_name: 'TB Putra SR',
      account_no: '9876543210',
    };
    const first = await service.create(f.actor, key, body);
    expect(await service.create(f.actor, key, body)).toEqual(first);
    await expect(
      service.create(f.actor, randomUUID(), { ...body, account_no: '11112222' }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('menolak nomor yang bukan angka dan pengguna tanpa izin', async () => {
    await expect(
      (async () =>
        service.create(f.actor, randomUUID(), {
          code: 'X',
          name: 'X',
          account_name: 'X',
          account_no: '12ab',
        }))(),
    ).rejects.toThrow(/account_no|Nomor rekening/);
    await expect(
      service.create(f.checker, randomUUID(), {
        code: 'LAIN',
        name: 'Lain',
        account_name: 'X',
        account_no: '123456',
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('tidak melewati aturan persetujuan bila aturan itu dipasang untuk tindakan ini', async () => {
    const policy = randomUUID();
    await sql`INSERT INTO approval_policies(id,company_id,module,action_code,scope_type,scope_id,condition_json,effective_from,created_by)
      VALUES(${policy},${f.company},'master.bank','master.bank.create','COMPANY',${f.company},'{}',now()-interval '1 day',${f.actor.userId})`.execute(
      f.db,
    );
    await expect(
      service.create(f.actor, randomUUID(), {
        code: 'MANDIRI',
        name: 'Mandiri',
        account_name: 'X',
        account_no: '123456',
      }),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    await sql`UPDATE approval_policies SET active=false WHERE id=${policy}`.execute(f.db);
  });
});
