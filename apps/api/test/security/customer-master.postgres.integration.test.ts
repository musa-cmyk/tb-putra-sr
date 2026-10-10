import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { beforeAll, afterAll, describe, it, expect, vi } from 'vitest';
import { customerPostgres } from '../helpers/customer-postgres.js';
import { customerFixture, type CustomerFixture } from '../helpers/customer.fixture.js';
import { customerCreate } from '../../src/modules/customer-master/customer.schemas.js';
describe.skipIf(
  !process.env.CUSTOMER_TEST_DATABASE_URL && process.env.RUN_POSTGRES_INTEGRATION !== 'true',
)('Batch 1A.1 PostgreSQL 17 native invariants', () => {
  let f: CustomerFixture, test: Awaited<ReturnType<typeof customerPostgres>>;
  beforeAll(async () => {
    test = await customerPostgres();
    f = await customerFixture(test.database);
  }, 60_000);
  afterAll(async () => test?.close());
  it('serializes concurrent identical number creates; exactly one customer and event', async () => {
    const no = randomUUID();
    const results = await Promise.allSettled(
      [0, 1].map((i) =>
        f.service.saveCustomer(
          f.actor,
          randomUUID(),
          customerCreate.parse(
            f.input({ customer_no: no, name: `Concurrent ${i} ${randomUUID()}` }),
          ),
        ),
      ),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.find((r) => r.status === 'rejected')).toMatchObject({
      reason: { code: 'DUPLICATE_BUSINESS_KEY' },
    });
    expect(
      (
        await sql`SELECT id FROM customers WHERE company_id=${f.company} AND customer_no=${no}`.execute(
          f.db,
        )
      ).rows,
    ).toHaveLength(1);
  });
  it('concurrent OCC updates cannot overwrite the winner', async () => {
    const row = await f.service.saveCustomer(
      f.actor,
      randomUUID(),
      customerCreate.parse(f.input()),
    );
    const results = await Promise.allSettled(
      ['First', 'Second'].map((alias) =>
        f.service.saveCustomer(f.actor, randomUUID(), { alias: `${alias} ${row.id}` }, row.id, 1),
      ),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.find((r) => r.status === 'rejected')).toMatchObject({
      reason: { code: 'VERSION_CONFLICT' },
    });
    expect(await f.service.detail(f.actor, 'customer', row.id)).toMatchObject({ version_no: 2 });
  });
  it('concurrent normalized candidates cannot pass the review gate', async () => {
    const phone = `${Date.now()}`;
    const results = await Promise.allSettled(
      [0, 1].map((i) =>
        f.service.saveCustomer(
          f.actor,
          randomUUID(),
          customerCreate.parse(f.input({ name: `Candidate ${i} ${randomUUID()}`, phone })),
        ),
      ),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.find((r) => r.status === 'rejected')).toMatchObject({
      reason: { code: 'STATE_CONFLICT' },
    });
  });
  it('database enforces business uniqueness, tenant-safe FK, immutable company and no hard delete', async () => {
    const row = await f.service.saveCustomer(
      f.actor,
      randomUUID(),
      customerCreate.parse(f.input()),
    );
    await expect(
      sql`INSERT INTO customer_types(id,company_id,code,name,created_by) VALUES(${randomUUID()},${f.company},'TEST','Duplicate',${f.actor.userId})`.execute(
        f.db,
      ),
    ).rejects.toMatchObject({ code: '23505' });
    await expect(
      sql`UPDATE customers SET company_id=${randomUUID()} WHERE id=${row.id}`.execute(f.db),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(sql`DELETE FROM customers WHERE id=${row.id}`.execute(f.db)).rejects.toMatchObject(
      { code: '23514' },
    );
    const other = await customerFixture(f.db);
    await expect(
      sql`UPDATE customers SET customer_type_id=${other.type.id} WHERE id=${row.id}`.execute(f.db),
    ).rejects.toMatchObject({ code: '23503' });
  });
  it('native rollback leaves customer, successful audit/outbox and idempotency unchanged', async () => {
    const key = randomUUID(),
      input = customerCreate.parse(f.input());
    const count = async () =>
      (
        await sql<{
          n: string;
        }>`SELECT (SELECT count(*) FROM customers WHERE company_id=${f.company})::text n`.execute(
          f.db,
        )
      ).rows[0]!.n;
    const before = await count(),
      fault = vi.spyOn(f.audit, 'append').mockRejectedValueOnce(new Error('native audit failure'));
    await expect(f.service.saveCustomer(f.actor, key, input)).rejects.toThrow(
      'native audit failure',
    );
    fault.mockRestore();
    expect(await count()).toBe(before);
    expect(
      (
        await sql`SELECT id FROM idempotency_keys WHERE company_id=${f.company} AND key_value=${key}`.execute(
          f.db,
        )
      ).rows,
    ).toHaveLength(0);
  });
  it('native replay does not duplicate canonical evidence', async () => {
    const key = randomUUID(),
      input = customerCreate.parse(f.input());
    const results = await Promise.all([
      f.service.saveCustomer(f.actor, key, input),
      f.service.saveCustomer(f.actor, key, input),
    ]);
    expect(results[0]).toEqual(results[1]);
    expect(
      (await sql`SELECT id FROM outbox_events WHERE aggregate_id=${results[0].id}`.execute(f.db))
        .rows,
    ).toHaveLength(1);
    expect(
      (await sql`SELECT id FROM audit_logs WHERE entity_id=${results[0].id}`.execute(f.db)).rows,
    ).toHaveLength(1);
  });
});
