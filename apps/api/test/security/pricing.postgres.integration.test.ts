import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { pricingFixture, pricingPostgres } from '../helpers/pricing.fixture.js';
import { priceMoney } from '../../src/modules/pricing/pricing.schemas.js';
import { ApprovalReadService } from '../../src/modules/approvals/approval-read.service.js';
describe.skipIf(
  !process.env.PRICING_TEST_DATABASE_URL && process.env.RUN_POSTGRES_INTEGRATION !== 'true',
)('Pricing PostgreSQL 17 foundation AC-GEN', () => {
  let db: Awaited<ReturnType<typeof pricingPostgres>>,
    f: Awaited<ReturnType<typeof pricingFixture>>;
  beforeAll(async () => {
    db = await pricingPostgres();
    f = await pricingFixture(db.database);
  }, 60000);
  afterAll(async () => db?.close());
  const draft = async () => {
    const list = await f.service.save(f.actor, randomUUID(), f.listInput());
    const item = await f.service.save(
      f.actor,
      randomUUID(),
      f.itemInput(),
      undefined,
      undefined,
      list.id,
    );
    return { list, item };
  };
  it('migration 000026 verified and has no business/role/policy defaults', async () => {
    const migrations = (
      await db.pool.query<{ version: string }>(
        'SELECT version FROM schema_migrations ORDER BY version',
      )
    ).rows.map((row) => row.version);
    expect(migrations.length).toBeGreaterThanOrEqual(28);
    expect(migrations).toEqual(expect.arrayContaining(['000026', '000027', '000028']));
    expect(
      (await db.pool.query('SELECT id FROM price_lists WHERE company_id=$1', [f.company])).rows,
    ).toHaveLength(0);
    expect(
      (
        await db.pool.query(
          "SELECT id FROM approval_policies WHERE action_code='master.price_list.activate_item' AND company_id=$1",
          [f.company],
        )
      ).rows,
    ).toHaveLength(0);
  });
  it.each(['1', '-1.00', '1.001', 'NaN', 'Infinity', '1e2', '123456789012345678.00', 1.23])(
    'rejects invalid exact money %s',
    (value) => {
      expect(priceMoney.safeParse(value).success).toBe(false);
    },
  );
  it('stores numeric(19,2) exactly and inactive draft cannot affect inventory', async () => {
    const { item } = await draft();
    expect(item).toMatchObject({
      selling_price: '12345678901234567.89',
      minimum_price: '10.00',
      active: false,
      version_no: 1,
    });
    expect(
      (await sql`SELECT id FROM inventory_ledger WHERE company_id=${f.company}`.execute(f.db)).rows,
    ).toHaveLength(0);
  });
  it('scope, company and FK are fail-closed', async () => {
    const { list } = await draft(),
      other = await pricingFixture(f.db);
    await expect(f.service.detail(other.actor, list.id)).rejects.toMatchObject({
      code: 'RESOURCE_NOT_FOUND',
    });
    await expect(
      sql`UPDATE price_lists SET customer_type_id=${other.type.id},version_no=version_no+1 WHERE id=${list.id}`.execute(
        f.db,
      ),
    ).rejects.toMatchObject({ code: '23514' });
    const empty = await f.service.save(f.actor, randomUUID(), f.listInput());
    await expect(
      sql`UPDATE price_lists SET customer_type_id=${other.type.id},version_no=version_no+1 WHERE id=${empty.id}`.execute(
        f.db,
      ),
    ).rejects.toMatchObject({ code: '23503' });
  });
  it('branch DENY filters list and hides detail/direct command', async () => {
    const branch = randomUUID();
    await sql`INSERT INTO branches(id,company_id,code,name,address_json,created_by) VALUES(${branch},${f.company},'DENIED','Test branch','{}',${f.actor.userId})`.execute(
      f.db,
    );
    const list = await f.service.save(f.actor, randomUUID(), f.listInput({ branch_id: branch }));
    await sql`INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by) VALUES(${f.company},${f.actor.userId},'BRANCH',${branch},'DENY',${f.actor.userId})`.execute(
      f.db,
    );
    expect(
      (await f.service.list(f.actor, { page_size: 100 })).items.some((r) => r.id === list.id),
    ).toBe(false);
    await expect(f.service.detail(f.actor, list.id)).rejects.toMatchObject({
      code: 'RESOURCE_NOT_FOUND',
    });
    await expect(
      f.service.save(f.actor, randomUUID(), { name: 'Attack' }, list.id, 1),
    ).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
  });
  it('concurrent overlap rejects one; adjacent periods are allowed', async () => {
    const input = f.listInput(),
      r = await Promise.allSettled([0, 1].map(() => f.service.save(f.actor, randomUUID(), input)));
    expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    expect(r.find((x) => x.status === 'rejected')).toMatchObject({ reason: { code: '23P01' } });
    const first = await f.service.save(
      f.actor,
      randomUUID(),
      f.listInput({ effective_to: f.itemInput().effective_to }),
    );
    await expect(
      f.service.save(
        f.actor,
        randomUUID(),
        f.listInput({ code: first.code, effective_from: first.effective_to }),
      ),
    ).resolves.toMatchObject({ code: first.code });
  });
  it('OCC race preserves winner', async () => {
    const row = await f.service.save(f.actor, randomUUID(), f.listInput());
    const r = await Promise.allSettled(
      ['A', 'B'].map((name) => f.service.save(f.actor, randomUUID(), { name }, row.id, 1)),
    );
    expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    expect(r.find((x) => x.status === 'rejected')).toMatchObject({
      reason: { code: 'VERSION_CONFLICT' },
    });
    expect(await f.service.detail(f.actor, row.id)).toMatchObject({ version_no: 2 });
  });
  it('identical concurrent replay has one row, audit and event; changed payload conflicts', async () => {
    const key = randomUUID(),
      input = f.listInput(),
      [a, b] = await Promise.all([0, 1].map(() => f.service.save(f.actor, key, input)));
    expect(a).toEqual(b);
    expect(
      (await sql`SELECT id FROM outbox_events WHERE aggregate_id=${a!.id}`.execute(f.db)).rows,
    ).toHaveLength(1);
    expect(
      (await sql`SELECT id FROM audit_logs WHERE entity_id=${a!.id}`.execute(f.db)).rows,
    ).toHaveLength(1);
    await expect(
      f.service.save(f.actor, key, { ...input, name: 'Different' }),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
  });
  it('rollback restores row, audit, outbox and idempotency', async () => {
    const key = randomUUID(),
      input = f.listInput();
    const count = async () =>
      (
        await sql`SELECT (SELECT count(*) FROM price_lists WHERE company_id=${f.company}) lists,(SELECT count(*) FROM audit_logs WHERE company_id=${f.company}) audits,(SELECT count(*) FROM outbox_events WHERE company_id=${f.company}) events`.execute(
          f.db,
        )
      ).rows[0];
    const before = await count(),
      fault = vi.spyOn(f.outbox, 'append').mockRejectedValueOnce(Error('Pricing fault'));
    await expect(f.service.save(f.actor, key, input)).rejects.toThrow('Pricing fault');
    fault.mockRestore();
    expect(await count()).toEqual(before);
    expect(
      (
        await sql`SELECT id FROM idempotency_keys WHERE company_id=${f.company} AND key_value=${key}`.execute(
          f.db,
        )
      ).rows,
    ).toHaveLength(0);
  });
  it('invalid unit and interval fail closed', async () => {
    const list = await f.service.save(f.actor, randomUUID(), f.listInput());
    await expect(
      f.service.save(
        f.actor,
        randomUUID(),
        f.itemInput({ unit_id: randomUUID() }),
        undefined,
        undefined,
        list.id,
      ),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(
      f.service.save(
        f.actor,
        randomUUID(),
        f.itemInput({ effective_to: f.listInput().effective_from }),
        undefined,
        undefined,
        list.id,
      ),
    ).rejects.toThrow();
  });
  it('missing policy has zero activation; database rejects direct activation', async () => {
    const { item } = await draft();
    await expect(f.propose(item)).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    await expect(
      sql`UPDATE price_list_items SET active=true,version_no=version_no+1,updated_by=${f.actor.userId} WHERE id=${item.id}`.execute(
        f.db,
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });
  it('revalidates inactive sales SKU at draft creation and final activation', async () => {
    const g = await pricingFixture(f.db);
    await g.policy();
    const list = await g.service.save(g.actor, randomUUID(), g.listInput());
    const item = await g.service.save(
      g.actor,
      randomUUID(),
      g.itemInput(),
      undefined,
      undefined,
      list.id,
    );
    const request = await g.propose(item);
    await sql`UPDATE product_skus SET sales_enabled=false,version_no=version_no+1 WHERE id=${g.sku.id}`.execute(
      g.db,
    );
    await expect(
      g.service.save(g.actor, randomUUID(), g.itemInput(), undefined, undefined, list.id),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(
      g.actions.record(g.checker, request.id, randomUUID(), {
        action: 'APPROVE',
        expectedVersion: 1,
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect((await g.service.list(g.actor, { page_size: 100 }, list.id)).items[0]).toMatchObject({
      active: false,
      version_no: 1,
    });
    expect(
      (
        await sql`SELECT id FROM approval_actions WHERE approval_request_id=${request.id}`.execute(
          g.db,
        )
      ).rows,
    ).toHaveLength(0);
  });
  it('backdating is blocked at canonical save boundary', async () => {
    const list = await f.service.save(f.actor, randomUUID(), f.listInput());
    await expect(
      f.service.save(
        f.actor,
        randomUUID(),
        f.itemInput({ effective_from: '2020-01-01T00:00:00Z' }),
        undefined,
        undefined,
        list.id,
      ),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });
  it('revoked session cannot use even an identical saved idempotency result', async () => {
    const g = await pricingFixture(f.db),
      key = randomUUID(),
      input = g.listInput();
    await g.service.save(g.actor, key, input);
    await sql`UPDATE user_sessions SET status='REVOKED',revoked_at=now(),revocation_reason='Synthetic native verification',version_no=version_no+1 WHERE id=${g.actor.sessionId}`.execute(
      g.db,
    );
    await expect(g.service.save(g.actor, key, input)).rejects.toMatchObject({
      code: 'AUTHENTICATION_REQUIRED',
    });
  });
  it('generic audit/outbox contain no raw minimum price', async () => {
    const { item } = await draft();
    const evidence =
      await sql`SELECT before_json,after_json FROM audit_logs WHERE entity_id=${item.id}`.execute(
        f.db,
      );
    expect(evidence.rows).toHaveLength(1);
    expect(JSON.stringify(evidence.rows)).not.toContain('10.00');
    expect(
      JSON.stringify(
        (
          await sql`SELECT payload_json FROM outbox_events WHERE aggregate_id=${item.id}`.execute(
            f.db,
          )
        ).rows,
      ),
    ).not.toContain('10.00');
  });
  it('unknown policy conditions fail closed instead of falling back to unconditional policy', async () => {
    const g = await pricingFixture(f.db);
    const policy = await g.policy();
    await sql`UPDATE approval_policies SET condition_json='{"unrecognized_rule":true}',version_no=version_no+1 WHERE id=${policy}`.execute(
      g.db,
    );
    const list = await g.service.save(g.actor, randomUUID(), g.listInput()),
      item = await g.service.save(
        g.actor,
        randomUUID(),
        g.itemInput(),
        undefined,
        undefined,
        list.id,
      );
    await expect(g.propose(item)).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
  });
  it('unrelated approval reader cannot view sensitive price proposals; assigned checker can', async () => {
    const g = await pricingFixture(f.db),
      readerRole = randomUUID();
    await g.policy();
    const list = await g.service.save(g.actor, randomUUID(), g.listInput()),
      item = await g.service.save(
        g.actor,
        randomUUID(),
        g.itemInput(),
        undefined,
        undefined,
        list.id,
      ),
      request = await g.propose(item);
    await sql`INSERT INTO roles(id,company_id,code,name,system_role,created_by) VALUES(${readerRole},${g.company},'UNRELATED_READER','Unrelated test reader',false,${g.actor.userId})`.execute(
      g.db,
    );
    await sql`INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by) VALUES(${g.company},${g.branchOnly.userId},${readerRole},now()-interval '1 day',${g.actor.userId})`.execute(
      g.db,
    );
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by) SELECT ${g.company},${readerRole},id,CASE WHEN code='approval.request.read' THEN 'ALLOW' ELSE 'DENY' END,${g.actor.userId} FROM permissions WHERE code IN ('approval.request.read','master.price_list.read','master.price_list.update')`.execute(
      g.db,
    );
    const read = new ApprovalReadService(g.db, g.registry, g.service.access);
    await expect(read.detail(g.branchOnly, request.id)).rejects.toMatchObject({
      code: 'RESOURCE_NOT_FOUND',
    });
    expect((await read.detail(g.checker, request.id)).data.proposed_change).toMatchObject({
      minimum_price: '10.00',
    });
  });
  it('a historical checker cannot read a changed resubmission assigned to another role', async () => {
    const g = await pricingFixture(f.db),
      nextRole = randomUUID(),
      policy = await g.policy();
    const list = await g.service.save(g.actor, randomUUID(), g.listInput()),
      item = await g.service.save(
        g.actor,
        randomUUID(),
        g.itemInput(),
        undefined,
        undefined,
        list.id,
      ),
      request = await g.propose(item);
    await g.actions.record(g.checker, request.id, randomUUID(), {
      action: 'RETURN',
      expectedVersion: 1,
      comment: 'Revise minimum',
    });
    await sql`INSERT INTO roles(id,company_id,code,name,system_role,created_by) VALUES(${nextRole},${g.company},'NEXT_CHECKER','Next test checker',false,${g.actor.userId})`.execute(
      g.db,
    );
    await sql`INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by) VALUES(${g.company},${g.branchOnly.userId},${nextRole},now()-interval '1 day',${g.actor.userId})`.execute(
      g.db,
    );
    await sql`UPDATE approval_policy_steps SET approver_role_id=${nextRole},version_no=version_no+1 WHERE approval_policy_id=${policy}`.execute(
      g.db,
    );
    await sql`UPDATE approval_policies SET version_no=version_no+1 WHERE id=${policy}`.execute(
      g.db,
    );
    const changed = await g.service.save(
        g.actor,
        randomUUID(),
        { minimum_price: '11.00' },
        item.id,
        1,
        list.id,
      ),
      resubmission = await g.propose(changed, randomUUID(), request.id);
    const read = new ApprovalReadService(g.db, g.registry, g.service.access);
    expect((await read.detail(g.checker, request.id)).data.proposed_change).toMatchObject({
      minimum_price: '10.00',
    });
    await expect(read.detail(g.checker, resubmission.id)).rejects.toMatchObject({
      code: 'RESOURCE_NOT_FOUND',
    });
    expect((await read.detail(g.branchOnly, resubmission.id)).data.proposed_change).toMatchObject({
      minimum_price: '11.00',
    });
  });
  it('final activation rolls back approval, price, audit, outbox and retry result together', async () => {
    const g = await pricingFixture(f.db);
    await g.policy();
    const list = await g.service.save(g.actor, randomUUID(), g.listInput()),
      item = await g.service.save(
        g.actor,
        randomUUID(),
        g.itemInput(),
        undefined,
        undefined,
        list.id,
      ),
      request = await g.propose(item),
      key = randomUUID();
    const before = (
      await sql`SELECT (SELECT count(*) FROM audit_logs WHERE company_id=${g.company}) audits,(SELECT count(*) FROM outbox_events WHERE company_id=${g.company}) events`.execute(
        g.db,
      )
    ).rows[0];
    const fault = vi
      .spyOn(g.outbox, 'append')
      .mockRejectedValueOnce(Error('Activation outbox fault'));
    await expect(
      g.actions.record(g.checker, request.id, key, { action: 'APPROVE', expectedVersion: 1 }),
    ).rejects.toThrow('Activation outbox fault');
    fault.mockRestore();
    expect((await g.service.list(g.actor, { page_size: 100 }, list.id)).items[0]).toMatchObject({
      active: false,
      version_no: 1,
    });
    expect(
      (
        await sql`SELECT status,version_no FROM approval_requests WHERE id=${request.id}`.execute(
          g.db,
        )
      ).rows[0],
    ).toMatchObject({ status: 'PENDING', version_no: 1 });
    expect(
      (
        await sql`SELECT id FROM approval_actions WHERE approval_request_id=${request.id}`.execute(
          g.db,
        )
      ).rows,
    ).toHaveLength(0);
    expect(
      (
        await sql`SELECT id FROM idempotency_keys WHERE company_id=${g.company} AND key_value=${key}`.execute(
          g.db,
        )
      ).rows,
    ).toHaveLength(0);
    expect(
      (
        await sql`SELECT (SELECT count(*) FROM audit_logs WHERE company_id=${g.company}) audits,(SELECT count(*) FROM outbox_events WHERE company_id=${g.company}) events`.execute(
          g.db,
        )
      ).rows[0],
    ).toEqual(before);
  });
  it('checker branch DENY blocks approval despite valid configured role', async () => {
    const g = await pricingFixture(f.db),
      branch = randomUUID();
    await sql`INSERT INTO branches(id,company_id,code,name,address_json,created_by) VALUES(${branch},${g.company},'CHECKER_DENIED','Test branch','{}',${g.actor.userId})`.execute(
      g.db,
    );
    await g.policy(branch, 'BRANCH');
    const list = await g.service.save(g.actor, randomUUID(), g.listInput({ branch_id: branch })),
      item = await g.service.save(
        g.actor,
        randomUUID(),
        g.itemInput(),
        undefined,
        undefined,
        list.id,
      ),
      request = await g.propose(item);
    await sql`INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by) VALUES(${g.company},${g.checker.userId},'BRANCH',${branch},'DENY',${g.actor.userId})`.execute(
      g.db,
    );
    await expect(
      g.actions.record(g.checker, request.id, randomUUID(), {
        action: 'APPROVE',
        expectedVersion: 1,
      }),
    ).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
    expect((await g.service.list(g.actor, { page_size: 100 }, list.id)).items[0]).toMatchObject({
      active: false,
      version_no: 1,
    });
  });
  it('F0-B independent final approval activates both prices exactly once and freezes history', async () => {
    await f.policy();
    const { list, item } = await draft(),
      request = await f.propose(item);
    await sql`INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by) VALUES(${f.company},${f.actor.userId},${f.checkerRole},now()-interval '1 day',${f.actor.userId})`.execute(
      f.db,
    );
    await expect(
      f.actions.record(f.actor, request.id, randomUUID(), {
        action: 'APPROVE',
        expectedVersion: 1,
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const key = randomUUID(),
      result = await f.actions.record(f.checker, request.id, key, {
        action: 'APPROVE',
        expectedVersion: 1,
      });
    expect(result.approval.status).toBe('APPROVED');
    expect(
      await f.actions.record(f.checker, request.id, key, { action: 'APPROVE', expectedVersion: 1 }),
    ).toEqual(result);
    expect((await f.service.list(f.actor, { page_size: 100 }, list.id)).items[0]).toMatchObject({
      active: true,
      version_no: 2,
      selling_price: item.selling_price,
      minimum_price: item.minimum_price,
      currently_effective: false,
    });
    await expect(
      f.service.save(f.actor, randomUUID(), { selling_price: '1.00' }, item.id, 2, list.id),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    expect(
      (
        await sql`SELECT id FROM outbox_events WHERE aggregate_id=${item.id} AND payload_json->>'active'='true'`.execute(
          f.db,
        )
      ).rows,
    ).toHaveLength(1);
    expect(
      JSON.stringify(
        (
          await sql`SELECT before_json,after_json FROM audit_logs WHERE entity_id IN (${item.id},${request.id})`.execute(
            f.db,
          )
        ).rows,
      ),
    ).not.toContain('10.00');
  });
  it.each(['REJECT', 'RETURN'] as const)('%s leaves prices ineffective', async (action) => {
    const { list, item } = await draft(),
      request = await f.propose(item);
    await f.actions.record(f.checker, request.id, randomUUID(), {
      action,
      expectedVersion: 1,
      comment: 'Synthetic negative outcome',
    });
    expect((await f.service.list(f.actor, { page_size: 100 }, list.id)).items[0]).toMatchObject({
      active: false,
      version_no: 1,
    });
  });
  it('pending snapshot is immutable; concurrent overlapping activations commit only one', async () => {
    const list = await f.service.save(f.actor, randomUUID(), f.listInput());
    const items = await Promise.all(
      [0, 1].map(() =>
        f.service.save(f.actor, randomUUID(), f.itemInput(), undefined, undefined, list.id),
      ),
    );
    const requests = await Promise.all(items.map((item) => f.propose(item)));
    await expect(
      f.service.save(f.actor, randomUUID(), { minimum_price: '9.00' }, items[0]!.id, 1, list.id),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    const result = await Promise.allSettled(
      requests.map((r) =>
        f.actions.record(f.checker, r.id, randomUUID(), { action: 'APPROVE', expectedVersion: 1 }),
      ),
    );
    expect(result.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(
      (await f.service.list(f.actor, { page_size: 100, active: true }, list.id)).items,
    ).toHaveLength(1);
    expect(
      (
        await sql`SELECT id FROM approval_actions WHERE approval_request_id=${requests[result[0]!.status === 'rejected' ? 0 : 1]!.id}`.execute(
          f.db,
        )
      ).rows,
    ).toHaveLength(0);
  });
});
