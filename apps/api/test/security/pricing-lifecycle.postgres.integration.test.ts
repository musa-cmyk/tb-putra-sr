import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { pricingFixture, pricingPostgres } from '../helpers/pricing.fixture.js';
import { PricingResolverService } from '../../src/modules/pricing/pricing-resolver.service.js';
import type { PricingRow } from '../../src/modules/pricing/pricing.service.js';

describe.skipIf(
  !process.env.PRICING_TEST_DATABASE_URL && process.env.RUN_POSTGRES_INTEGRATION !== 'true',
)('BR-02.05/03.01..06 Pricing lifecycle and configured resolver PostgreSQL', () => {
  let db: Awaited<ReturnType<typeof pricingPostgres>>,
    f: Awaited<ReturnType<typeof pricingFixture>>,
    resolver: PricingResolverService;
  beforeAll(async () => {
    db = await pricingPostgres();
  }, 60000);
  beforeEach(async () => {
    f = await pricingFixture(db.database);
    resolver = new PricingResolverService(f.service);
    await f.policy();
  });
  afterAll(async () => db?.close());
  const make = async (
    listChanges: Record<string, unknown> = {},
    itemChanges: Record<string, unknown> = {},
  ) => {
    const list = await f.service.save(f.actor, randomUUID(), f.listInput(listChanges));
    const item = await f.service.save(
      f.actor,
      randomUUID(),
      f.itemInput(itemChanges),
      undefined,
      undefined,
      list.id,
    );
    return { list, item };
  };
  const approve = async (item: PricingRow) => {
    const req = await f.propose(item);
    await f.actions.record(f.checker, req.id, randomUUID(), {
      action: 'APPROVE',
      expectedVersion: 1,
    });
    return {
      req,
      item: await f.service.db
        .transaction()
        .execute((trx) => f.service.row(trx, f.actor, item.id, true)),
    };
  };
  const next = async (prior: PricingRow, changes: Record<string, unknown> = {}) =>
    f.service.save(
      f.actor,
      randomUUID(),
      f.itemInput({
        effective_from: new Date(new Date(prior.effective_from).getTime() + 600000).toISOString(),
        selling_price: '100.25',
        minimum_price: '20.05',
        supersedes_price_item_id: prior.id,
        supersedes_price_item_version_no: prior.version_no,
        ...changes,
      }),
      undefined,
      undefined,
      String(prior.price_list_id),
    );
  const read = (changes: Record<string, unknown> = {}) =>
    resolver.resolveConfiguredLists(f.actor, {
      sku_id: f.sku.id,
      unit_id: f.unit.id,
      branch_id: null,
      customer_id: null,
      customer_type_id: null,
      as_of: f.itemInput().effective_from,
      ...changes,
    });
  const state = async () =>
    (
      await sql`SELECT (SELECT count(*) FROM audit_logs WHERE company_id=${f.company}) audits,(SELECT count(*) FROM outbox_events WHERE company_id=${f.company}) events,(SELECT count(*) FROM approval_actions WHERE company_id=${f.company}) actions`.execute(
        f.db,
      )
    ).rows[0];
  it('pending successor leaves predecessor interval and both prices unchanged', async () => {
    const { item } = await make(),
      old = (await approve(item)).item,
      draft = await next(old);
    await f.propose(draft);
    expect(
      await f.service.db.transaction().execute((trx) => f.service.row(trx, f.actor, old.id, true)),
    ).toEqual(old);
    expect(draft.active).toBe(false);
    expect((await read({ as_of: draft.effective_from })).source.item_id).toBe(old.id);
  });
  it('final approval atomically end-dates and activates; historical/as-of and future boundaries are exact', async () => {
    const { item } = await make(),
      old = (await approve(item)).item,
      draft = await next(old),
      approved = await approve(draft);
    const prior = await f.service.db
      .transaction()
      .execute((trx) => f.service.row(trx, f.actor, old.id, true));
    expect(prior).toMatchObject({
      selling_price: old.selling_price,
      minimum_price: old.minimum_price,
      effective_to: draft.effective_from,
      version_no: 3,
    });
    const before = await read(),
      after = await read({ as_of: draft.effective_from });
    expect(before.source.item_id).toBe(old.id);
    expect(after.source.item_id).toBe(draft.id);
    expect(after).toMatchObject({
      selling_price: '100.25',
      minimum_price: '20.05',
      approval: { request_id: approved.req.id },
      usable_for_sale: false,
      resolution_complete: true,
    });
    expect(after.approval.approver_ids).toEqual([f.checker.userId]);
    await expect(
      read({ as_of: new Date(new Date(String(old.effective_from)).getTime() - 1).toISOString() }),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
  });
  it('identical final approval replay produces no new activation, end-date, audit or event', async () => {
    const { item } = await make(),
      old = (await approve(item)).item,
      draft = await next(old),
      r = await f.propose(draft),
      key = randomUUID();
    const result = await f.actions.record(f.checker, r.id, key, {
        action: 'APPROVE',
        expectedVersion: 1,
      }),
      counts = await state();
    expect(
      await f.actions.record(f.checker, r.id, key, { action: 'APPROVE', expectedVersion: 1 }),
    ).toEqual(result);
    expect(await state()).toEqual(counts);
  });
  it('two concurrent successor approvals commit only one complete transition', async () => {
    const { item } = await make(),
      old = (await approve(item)).item;
    const drafts = await Promise.all([next(old), next(old)]),
      requests = await Promise.all(drafts.map((x) => f.propose(x)));
    const result = await Promise.allSettled(
      requests.map((r) =>
        f.actions.record(f.checker, r.id, randomUUID(), { action: 'APPROVE', expectedVersion: 1 }),
      ),
    );
    expect(result.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(result.find((r) => r.status === 'rejected')).toMatchObject({
      reason: { code: 'VERSION_CONFLICT' },
    });
    const rows = (
      await sql`SELECT active FROM price_list_items WHERE supersedes_price_item_id=${old.id}`.execute(
        f.db,
      )
    ).rows;
    expect(rows.filter((r) => r.active)).toHaveLength(1);
    expect(
      (
        await sql<{
          status: string;
        }>`SELECT status FROM approval_requests WHERE id IN (${sql.join(requests.map((r) => r.id))})`.execute(
          f.db,
        )
      ).rows
        .map((r) => r.status)
        .sort(),
    ).toEqual(['APPROVED', 'PENDING']);
  });
  it('concurrent checker decisions on one successor activate exactly once', async () => {
    const { item } = await make(),
      old = (await approve(item)).item,
      draft = await next(old),
      r = await f.propose(draft);
    const results = await Promise.allSettled(
      [0, 1].map(() =>
        f.actions.record(f.checker, r.id, randomUUID(), { action: 'APPROVE', expectedVersion: 1 }),
      ),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(
      (
        await sql`SELECT id FROM outbox_events WHERE aggregate_id=${draft.id} AND payload_json->>'active'='true'`.execute(
          f.db,
        )
      ).rows,
    ).toHaveLength(1);
  });
  it.each(['REJECT', 'RETURN', 'CANCEL'] as const)(
    '%s has zero predecessor or active price effect',
    async (action) => {
      const { item } = await make(),
        old = (await approve(item)).item,
        draft = await next(old),
        r = await f.propose(draft);
      await f.actions.record(f.checker, r.id, randomUUID(), {
        action,
        expectedVersion: 1,
        comment: 'Synthetic terminal outcome',
      });
      expect(
        await f.service.db
          .transaction()
          .execute((trx) => f.service.row(trx, f.actor, old.id, true)),
      ).toEqual(old);
      expect((await read({ as_of: draft.effective_from })).source.item_id).toBe(old.id);
    },
  );
  it('real command materializes expiry and cannot activate; no wait or modified immutable request', async () => {
    const { item } = await make(),
      old = (await approve(item)).item,
      draft = await next(old);
    await sql`UPDATE approval_policies SET expires_after_minutes=1,version_no=version_no+1 WHERE company_id=${f.company}`.execute(
      f.db,
    );
    // Only request-origin clock is injected; action expiry uses real PostgreSQL time.
    const clock = vi
      .spyOn(f.requests as unknown as { databaseTime: () => Promise<Date> }, 'databaseTime')
      .mockResolvedValue(new Date(Date.now() - 120000));
    let r;
    try {
      r = await f.propose(draft);
    } finally {
      clock.mockRestore();
    }
    await expect(
      f.actions.record(f.checker, r.id, randomUUID(), { action: 'APPROVE', expectedVersion: 1 }),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    expect(
      (await sql`SELECT status FROM approval_requests WHERE id=${r.id}`.execute(f.db)).rows[0],
    ).toMatchObject({ status: 'EXPIRED' });
    expect(
      (await sql`SELECT id FROM approval_actions WHERE approval_request_id=${r.id}`.execute(f.db))
        .rows,
    ).toHaveLength(0);
    expect(
      (
        await sql`SELECT id FROM outbox_events WHERE aggregate_id=${r.id} AND event_type='approval.expired'`.execute(
          f.db,
        )
      ).rows,
    ).toHaveLength(1);
    expect(
      await f.service.db.transaction().execute((trx) => f.service.row(trx, f.actor, old.id, true)),
    ).toEqual(old);
  });
  it.each(['role', 'scope', 'permission'] as const)(
    'current checker %s revocation blocks final activation',
    async (kind) => {
      const { item } = await make(),
        r = await f.propose(item);
      if (kind === 'role')
        await sql`UPDATE user_roles SET effective_to=now() WHERE company_id=${f.company} AND user_id=${f.checker.userId}`.execute(
          f.db,
        );
      if (kind === 'scope')
        await sql`INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by) VALUES(${f.company},${f.checker.userId},'COMPANY',${f.company},'DENY',${f.actor.userId})`.execute(
          f.db,
        );
      if (kind === 'permission')
        await sql`UPDATE role_permissions SET effect='DENY' WHERE role_id=${f.checkerRole} AND permission_id=(SELECT id FROM permissions WHERE code='approval.action.create')`.execute(
          f.db,
        );
      await expect(
        f.actions.record(f.checker, r.id, randomUUID(), { action: 'APPROVE', expectedVersion: 1 }),
      ).rejects.toMatchObject(
        kind === 'scope' ? { code: 'RESOURCE_NOT_FOUND' } : { code: 'FORBIDDEN' },
      );
      expect(
        (await sql`SELECT active FROM price_list_items WHERE id=${item.id}`.execute(f.db)).rows[0],
      ).toMatchObject({ active: false });
    },
  );
  it('policy drift cannot replace the captured checker or threshold', async () => {
    const { item } = await make(),
      r = await f.propose(item);
    await sql`UPDATE approval_policy_steps SET min_approvals=2,version_no=version_no+1 WHERE company_id=${f.company}`.execute(
      f.db,
    );
    await sql`UPDATE approval_policies SET active=false,version_no=version_no+1 WHERE company_id=${f.company}`.execute(
      f.db,
    );
    expect(
      (
        await f.actions.record(f.checker, r.id, randomUUID(), {
          action: 'APPROVE',
          expectedVersion: 1,
        })
      ).approval.status,
    ).toBe('APPROVED');
  });
  it('multi-step approval keeps draft ineffective until final checker', async () => {
    const secondRole = randomUUID();
    await sql`INSERT INTO roles(id,company_id,code,name,created_by) VALUES(${secondRole},${f.company},'SECOND','Second',${f.actor.userId})`.execute(
      f.db,
    );
    await sql`INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by) VALUES(${f.company},${f.branchOnly.userId},${secondRole},now()-interval '1 day',${f.actor.userId})`.execute(
      f.db,
    );
    const policy = (
      await sql<{
        id: string;
      }>`SELECT id FROM approval_policies WHERE company_id=${f.company}`.execute(f.db)
    ).rows[0]!;
    await sql`INSERT INTO approval_policy_steps(id,company_id,approval_policy_id,step_no,approver_role_id,min_approvals,allow_self_approval,created_by) VALUES(${randomUUID()},${f.company},${policy.id},2,${secondRole},1,false,${f.actor.userId})`.execute(
      f.db,
    );
    const { item } = await make(),
      r = await f.propose(item);
    expect(
      (
        await f.actions.record(f.checker, r.id, randomUUID(), {
          action: 'APPROVE',
          expectedVersion: 1,
        })
      ).approval.status,
    ).toBe('IN_REVIEW');
    expect(
      (await sql`SELECT active FROM price_list_items WHERE id=${item.id}`.execute(f.db)).rows[0]
        ?.active,
    ).toBe(false);
    expect(
      (
        await f.actions.record(f.branchOnly, r.id, randomUUID(), {
          action: 'APPROVE',
          expectedVersion: 2,
        })
      ).approval.status,
    ).toBe('APPROVED');
  });
  it('outbox failure rolls back predecessor, successor, request, action and idempotency atomically', async () => {
    const { item } = await make(),
      old = (await approve(item)).item,
      draft = await next(old),
      r = await f.propose(draft),
      before = await state(),
      key = randomUUID();
    const fault = vi
      .spyOn(f.outbox, 'append')
      .mockRejectedValueOnce(Error('Supersession outbox fault'));
    try {
      await expect(
        f.actions.record(f.checker, r.id, key, { action: 'APPROVE', expectedVersion: 1 }),
      ).rejects.toThrow('Supersession outbox fault');
    } finally {
      fault.mockRestore();
    }
    expect(await state()).toEqual(before);
    expect(
      await f.service.db.transaction().execute((trx) => f.service.row(trx, f.actor, old.id, true)),
    ).toEqual(old);
    expect(
      (await sql`SELECT active,version_no FROM price_list_items WHERE id=${draft.id}`.execute(f.db))
        .rows[0],
    ).toMatchObject({ active: false, version_no: 1 });
    expect(
      (await sql`SELECT id FROM idempotency_keys WHERE key_value=${key}`.execute(f.db)).rows,
    ).toHaveLength(0);
  });
  it('database forbids direct end-date, predecessor relinking and commercial edits', async () => {
    const { item } = await make(),
      old = (await approve(item)).item,
      draft = await next(old);
    await expect(
      sql`UPDATE price_list_items SET effective_to=${draft.effective_from}::timestamptz,version_no=version_no+1 WHERE id=${old.id}`.execute(
        f.db,
      ),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      sql`UPDATE price_list_items SET supersedes_price_item_id=NULL,supersedes_price_item_version_no=NULL,version_no=version_no+1 WHERE id=${draft.id}`.execute(
        f.db,
      ),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      sql`UPDATE price_list_items SET selling_price=1,version_no=version_no+1 WHERE id=${old.id}`.execute(
        f.db,
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });
  it('deferred database guard rejects a partial transition at commit even after final checker action', async () => {
    const { item } = await make(),
      old = (await approve(item)).item,
      draft = await next(old),
      r = await f.propose(draft),
      before = await state();
    const fault = vi
      .spyOn(f.adapter, 'activateApprovedProposal')
      .mockImplementation(async (context) => {
        await sql`UPDATE price_list_items SET effective_to=${draft.effective_from}::timestamptz,version_no=version_no+1,updated_at=now(),updated_by=${f.checker.userId} WHERE id=${old.id}`.execute(
          context.transaction,
        );
        return {
          subject: { ...context.subject, versionNo: (context.subject.versionNo ?? 0) + 1 },
          safeResult: context.subject.data as PricingRow,
          audit: { action: 'test.partial.transition' },
          event: {
            aggregateType: 'master.price_list_item',
            aggregateId: draft.id,
            eventType: 'master.price.changed',
            payload: { active: false },
          },
        };
      });
    try {
      await expect(
        f.actions.record(f.checker, r.id, randomUUID(), { action: 'APPROVE', expectedVersion: 1 }),
      ).rejects.toMatchObject({ code: '23514' });
    } finally {
      fault.mockRestore();
    }
    expect(await state()).toEqual(before);
    expect(
      await f.service.db.transaction().execute((trx) => f.service.row(trx, f.actor, old.id, true)),
    ).toEqual(old);
  });
  it('repeated supersession retains every historical pair and exact half-open boundary', async () => {
    const { item } = await make(),
      first = (await approve(item)).item,
      second = (await approve(await next(first))).item,
      third = (await approve(await next(second, { selling_price: '100.26' }))).item;
    expect((await read({ as_of: first.effective_from })).source.item_id).toBe(first.id);
    expect((await read({ as_of: second.effective_from })).source.item_id).toBe(second.id);
    expect((await read({ as_of: third.effective_from })).selling_price).toBe('100.26');
    expect(
      (
        await sql`SELECT id FROM price_list_items WHERE price_list_id=${item.price_list_id}`.execute(
          f.db,
        )
      ).rows,
    ).toHaveLength(3);
  });
  it.each(['version', 'sku', 'unit', 'company', 'start', 'end'] as const)(
    'invalid successor %s fails closed',
    async (kind) => {
      const { item } = await make(),
        old = (await approve(item)).item;
      const changes: Record<string, unknown> =
        kind === 'version'
          ? { supersedes_price_item_version_no: 1 }
          : kind === 'sku'
            ? { sku_id: randomUUID() }
            : kind === 'unit'
              ? { unit_id: randomUUID() }
              : kind === 'company'
                ? { supersedes_price_item_id: randomUUID() }
                : kind === 'start'
                  ? { effective_from: old.effective_from }
                  : { effective_from: old.effective_to, effective_to: null };
      await expect(next(old, changes)).rejects.toBeDefined();
    },
  );
  it('customer segment then branch then global; branch-specific segment is most specific', async () => {
    const branch = randomUUID();
    await sql`INSERT INTO branches(id,company_id,code,name,address_json,created_by) VALUES(${branch},${f.company},'RESOLVE','Resolve','{}',${f.actor.userId})`.execute(
      f.db,
    );
    const global = await make(),
      br = await make({ branch_id: branch }),
      segment = await make({ customer_type_id: f.type.id }),
      specific = await make({ customer_type_id: f.type.id, branch_id: branch });
    for (const x of [global, br, segment, specific]) await approve(x.item);
    expect((await read()).source.item_id).toBe(global.item.id);
    expect((await read({ branch_id: branch })).source.item_id).toBe(br.item.id);
    expect((await read({ customer_type_id: f.type.id })).source.item_id).toBe(segment.item.id);
    expect((await read({ customer_type_id: f.type.id, branch_id: branch })).source.item_id).toBe(
      specific.item.id,
    );
  });
  it('equal-specificity ambiguity blocks, even when stored priority differs', async () => {
    for (const priority of [1, 999]) await approve((await make({ priority })).item);
    await expect(read()).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
  });
  it('missing, inactive, wrong company/branch/type/SKU/unit and denied branch are rejected', async () => {
    await expect(read()).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    const { item } = await make();
    await approve(item);
    for (const changes of [
      { branch_id: randomUUID() },
      { customer_type_id: randomUUID() },
      { customer_id: randomUUID() },
      { sku_id: randomUUID() },
      { unit_id: randomUUID() },
    ])
      await expect(read(changes)).rejects.toBeDefined();
    const other = await pricingFixture(f.db);
    await expect(
      resolver.resolveConfiguredLists(other.actor, {
        sku_id: f.sku.id,
        unit_id: f.unit.id,
        branch_id: null,
        customer_type_id: null,
        customer_id: null,
        as_of: item.effective_from,
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    const branch = randomUUID();
    await sql`INSERT INTO branches(id,company_id,code,name,address_json,created_by) VALUES(${branch},${f.company},'DENY','Denied','{}',${f.actor.userId})`.execute(
      f.db,
    );
    await sql`INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by) VALUES(${f.company},${f.actor.userId},'BRANCH',${branch},'DENY',${f.actor.userId})`.execute(
      f.db,
    );
    await expect(read({ branch_id: branch })).rejects.toMatchObject({ code: 'SCOPE_FORBIDDEN' });
    await sql`UPDATE product_skus SET sales_enabled=false,version_no=version_no+1 WHERE id=${f.sku.id}`.execute(
      f.db,
    );
    await expect(read()).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });
  it('customer type derives canonically and cannot be substituted by a caller', async () => {
    const customer = await f.customerService.saveCustomer(f.actor, randomUUID(), f.input());
    await approve((await make({ customer_type_id: f.type.id })).item);
    expect((await read({ customer_id: customer.id })).tier).toBe('CUSTOMER_SEGMENT');
    await expect(
      read({ customer_id: customer.id, customer_type_id: randomUUID() }),
    ).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
    const other = await pricingFixture(f.db),
      foreign = await other.customerService.saveCustomer(other.actor, randomUUID(), other.input());
    await expect(read({ customer_id: foreign.id })).rejects.toMatchObject({
      code: 'RESOURCE_NOT_FOUND',
    });
  });
  it('Pricing read alone cannot probe identified customers or segments', async () => {
    const denyRole = randomUUID();
    await sql`INSERT INTO roles(id,company_id,code,name,created_by) VALUES(${denyRole},${f.company},'CUSTOMER_DENY','Customer deny',${f.actor.userId})`.execute(
      f.db,
    );
    await sql`INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by) VALUES(${f.company},${f.actor.userId},${denyRole},now()-interval '1 day',${f.actor.userId})`.execute(
      f.db,
    );
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by) SELECT ${f.company},${denyRole},id,'DENY',${f.actor.userId} FROM permissions WHERE code IN ('master.customer.read','master.customer_type.read')`.execute(
      f.db,
    );
    await expect(read({ customer_id: randomUUID() })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(read({ customer_type_id: f.type.id })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
  });
  it('exact decimal floor, zero discount authority and incomplete source block Sales use', async () => {
    await approve((await make()).item);
    const result = await read();
    expect(result.selling_price).toBe('12345678901234567.89');
    expect(() => resolver.validateUndiscountedFloor(result, '9.99')).toThrow(
      expect.objectContaining({ code: 'APPROVAL_REQUIRED' }),
    );
    expect(() => resolver.validateUndiscountedFloor(result, '10.00')).toThrow(
      expect.objectContaining({ code: 'FORBIDDEN' }),
    );
    expect(resolver.validateUndiscountedFloor(result, result.selling_price)).toBe(
      result.selling_price,
    );
    expect(() => resolver.requireCompleteResolution(result)).toThrow(
      expect.objectContaining({ code: 'STATE_CONFLICT' }),
    );
    expect(result.unavailable_tiers).toEqual([]);
    expect(result.usable_for_sale).toBe(false);
  });
});
