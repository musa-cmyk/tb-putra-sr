import { randomUUID } from 'node:crypto';
import { createTestDatabase } from '@tbpsr/testing';
import { revokeAffectedUserSessions } from '@tbpsr/database';
import { sql } from 'kysely';
import { beforeAll, afterAll, describe, it, expect, vi } from 'vitest';
import { customerFixture, type CustomerFixture } from '../helpers/customer.fixture.js';
import { customerCreate } from '../../src/modules/customer-master/customer.schemas.js';
describe('Batch 1A.1 service transaction, duplicate and authority boundaries', () => {
  let f: CustomerFixture, close: () => Promise<void>;
  beforeAll(async () => {
    const test = await createTestDatabase();
    close = test.close;
    f = await customerFixture(test.database);
  }, 60_000);
  afterAll(async () => close?.());
  it('creates basic customer without credit grant; exact replay writes no new evidence', async () => {
    const key = randomUUID(),
      input = customerCreate.parse(f.input());
    const row = await f.service.saveCustomer(f.actor, key, input);
    expect(row).toMatchObject({
      active: true,
      version_no: 1,
      default_payment_term_days: 0,
      identity_number: null,
    });
    expect(await f.service.saveCustomer(f.actor, key, input)).toEqual(row);
    const count = (
      await sql<{
        n: string;
      }>`SELECT count(*)::text n FROM outbox_events WHERE aggregate_id=${row.id}`.execute(f.db)
    ).rows[0];
    expect(count?.n).toBe('1');
    await expect(
      f.service.saveCustomer(f.actor, key, { ...input, name: 'Changed request' }),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
  });
  it('normalizes candidates, blocks unresolved review without score, and never merges', async () => {
    await f.service.saveCustomer(
      f.actor,
      randomUUID(),
      customerCreate.parse(f.input({ name: 'Unique Candidate', phone: '+62 (812) 123-45' })),
    );
    await expect(
      f.service.saveCustomer(
        f.actor,
        randomUUID(),
        customerCreate.parse(f.input({ name: 'Different person', phone: '+6281212345' })),
      ),
    ).rejects.toMatchObject({
      code: 'STATE_CONFLICT',
      fieldErrors: [{ code: 'CUSTOMER_DUPLICATE_REVIEW_REQUIRED' }],
    });
  });
  it('masks encrypted identity/tax in response, evidence and replay; preserves absent PATCH', async () => {
    const input = customerCreate.parse(
      f.input({ identity_number: 'TEST-PRIVATE-IDENTITY', tax_number: 'TEST-PRIVATE-TAX' }),
    );
    const row = await f.service.saveCustomer(f.actor, randomUUID(), input);
    expect(row).toMatchObject({ identity_number: 'MASKED', tax_number: 'MASKED' });
    const updated = await f.service.saveCustomer(
      f.actor,
      randomUUID(),
      { alias: 'Safe alias' },
      row.id,
      1,
    );
    expect(updated).toMatchObject({
      identity_number: 'MASKED',
      tax_number: 'MASKED',
      version_no: 2,
    });
    const stored = (
      await sql<{
        identity_number_encrypted: string;
        tax_number: string | null;
        tax_number_ciphertext: Buffer;
      }>`SELECT identity_number_encrypted,tax_number,tax_number_ciphertext FROM customers WHERE id=${row.id}`.execute(
        f.db,
      )
    ).rows[0]!;
    expect(stored.identity_number_encrypted).not.toContain('TEST-PRIVATE-IDENTITY');
    expect(stored.tax_number).toBeNull();
    const evidence = (
      await sql`SELECT before_json,after_json FROM audit_logs WHERE entity_id=${row.id} UNION ALL SELECT NULL,payload_json FROM outbox_events WHERE aggregate_id=${row.id} UNION ALL SELECT NULL,response_json FROM idempotency_keys WHERE resource_id=${row.id}`.execute(
        f.db,
      )
    ).rows;
    expect(JSON.stringify(evidence)).not.toContain('TEST-PRIVATE');
    expect(JSON.stringify(evidence)).not.toContain('ciphertext');
  });
  it('rejects duplicate number, invalid type and stale version', async () => {
    const input = customerCreate.parse(f.input()),
      row = await f.service.saveCustomer(f.actor, randomUUID(), input);
    await expect(
      f.service.saveCustomer(f.actor, randomUUID(), { ...input, name: 'Different' }),
    ).rejects.toMatchObject({ code: 'DUPLICATE_BUSINESS_KEY' });
    await expect(
      f.service.saveCustomer(f.actor, randomUUID(), { name: 'Edit' }, row.id, 9),
    ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    await expect(
      f.service.saveCustomer(
        f.actor,
        randomUUID(),
        customerCreate.parse(f.input({ customer_type_id: randomUUID() })),
      ),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await sql`UPDATE customer_types SET active=false WHERE id=${f.type.id}`.execute(f.db);
    await expect(
      f.service.saveCustomer(f.actor, randomUUID(), customerCreate.parse(f.input())),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await sql`UPDATE customer_types SET active=true WHERE id=${f.type.id}`.execute(f.db);
  });
  it.each(['name', 'email', 'alias', 'tax_number'] as const)(
    'normalized %s is a candidate, never an automatic merge',
    async (field) => {
      const signal = `Signal-${randomUUID()}`;
      const original = field === 'email' ? `${signal}@example.invalid` : signal;
      await f.service.saveCustomer(
        f.actor,
        randomUUID(),
        customerCreate.parse(f.input({ [field]: original })),
      );
      const candidate =
        field === 'alias' ? { name: original.toUpperCase() } : { [field]: original.toUpperCase() };
      await expect(
        f.service.saveCustomer(f.actor, randomUUID(), customerCreate.parse(f.input(candidate))),
      ).rejects.toMatchObject({
        code: 'STATE_CONFLICT',
        fieldErrors: [{ code: 'CUSTOMER_DUPLICATE_REVIEW_REQUIRED' }],
      });
    },
  );
  it('sensitive null clears encrypted storage; inactive customer edit fails closed', async () => {
    const row = await f.service.saveCustomer(
      f.actor,
      randomUUID(),
      customerCreate.parse(
        f.input({ tax_number: `Private ${randomUUID()}`, identity_number: 'Private clear test' }),
      ),
    );
    expect(
      await f.service.saveCustomer(
        f.actor,
        randomUUID(),
        { tax_number: null, identity_number: null },
        row.id,
        1,
      ),
    ).toMatchObject({ tax_number: null, identity_number: null, version_no: 2 });
    await sql`UPDATE customers SET active=false WHERE id=${row.id}`.execute(f.db);
    await expect(
      f.service.saveCustomer(f.actor, randomUUID(), { alias: 'Inactive change' }, row.id, 2),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
  });
  it('key rotation cannot silently miss existing sensitive tax candidates', async () => {
    const row = await f.service.saveCustomer(
      f.actor,
      randomUUID(),
      customerCreate.parse(f.input({ tax_number: `Legacy ${randomUUID()}` })),
    );
    await sql`UPDATE customers SET tax_number_key_id='retired-test-key' WHERE id=${row.id}`.execute(
      f.db,
    );
    await expect(
      f.service.saveCustomer(
        f.actor,
        randomUUID(),
        customerCreate.parse(f.input({ tax_number: 'New input' })),
      ),
    ).rejects.toMatchObject({
      code: 'STATE_CONFLICT',
      fieldErrors: [{ code: 'CUSTOMER_IDENTITY_KEY_MIGRATION_REQUIRED' }],
    });
    await sql`UPDATE customers SET tax_number_key_id=${f.config.encryption.keyId} WHERE id=${row.id}`.execute(
      f.db,
    );
  });
  it('revalidates authority before replay and rejects missing permission', async () => {
    await expect(
      f.service.list(f.noPermission, 'customer', { page_size: 25 }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const key = randomUUID(),
      input = customerCreate.parse(f.input());
    await f.service.saveCustomer(f.actor, key, input);
    await f.db.transaction().execute((trx) =>
      revokeAffectedUserSessions(trx, f.audit, f.outbox, {
        actor: f.actor,
        userId: f.actor.userId,
        reason: 'Isolated authority regression',
      }),
    );
    await expect(f.service.saveCustomer(f.actor, key, input)).rejects.toMatchObject({
      code: 'AUTHENTICATION_REQUIRED',
    });
    f.actor.sessionId = randomUUID();
    await sql`INSERT INTO user_sessions(id,company_id,user_id,client_type,auth_time,last_seen_at,idle_expires_at,absolute_expires_at,csrf_token_hash,created_by)
      VALUES(${f.actor.sessionId},${f.company},${f.actor.userId},'OPERATIONS_WEB',now(),now(),now()+interval '1 hour',now()+interval '2 hours',${'0'.repeat(64)},${f.actor.userId})`.execute(
      f.db,
    );
  });
  it('rolls back source, idempotency and evidence on outbox failure', async () => {
    const input = customerCreate.parse(f.input()),
      key = randomUUID();
    const count = async () =>
      (
        await sql`SELECT
      (SELECT count(*) FROM customers WHERE company_id=${f.company}) customers,
      (SELECT count(*) FROM idempotency_keys WHERE company_id=${f.company}) idempotency,
      (SELECT count(*) FROM audit_logs WHERE company_id=${f.company}) audit,
      (SELECT count(*) FROM outbox_events WHERE company_id=${f.company}) outbox`.execute(f.db)
      ).rows[0];
    const before = await count();
    const fault = vi
      .spyOn(f.outbox, 'append')
      .mockRejectedValueOnce(new Error('injected outbox failure'));
    await expect(f.service.saveCustomer(f.actor, key, input)).rejects.toThrow('injected');
    fault.mockRestore();
    expect(await count()).toEqual(before);
    expect(
      (await sql`SELECT id FROM customers WHERE customer_no=${input.customer_no}`.execute(f.db))
        .rows,
    ).toHaveLength(0);
  });
});
