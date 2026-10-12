import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { pricingFixture, pricingPostgres } from '../helpers/pricing.fixture.js';
import { PricingResolverService } from '../../src/modules/pricing/pricing-resolver.service.js';
import {
  ManualPriceService,
  ManualPriceAuthorityProvider,
  ManualPriceDiscountProvider,
} from '../../src/modules/pricing/manual-price.service.js';
import type { PricingRow } from '../../src/modules/pricing/pricing.service.js';

describe.skipIf(
  !process.env.PRICING_TEST_DATABASE_URL && process.env.RUN_POSTGRES_INTEGRATION !== 'true',
)('K-PRC-01 customer contracts and manual boundary PostgreSQL', () => {
  let db: Awaited<ReturnType<typeof pricingPostgres>>,
    f: Awaited<ReturnType<typeof pricingFixture>>,
    resolver: PricingResolverService,
    customer: { id: string },
    another: { id: string };
  beforeAll(async () => {
    db = await pricingPostgres();
  }, 60000);
  beforeEach(async () => {
    f = await pricingFixture(db.database);
    resolver = new PricingResolverService(f.service);
    customer = await f.customerService.saveCustomer(f.actor, randomUUID(), f.input());
    another = await f.customerService.saveCustomer(f.actor, randomUUID(), f.input());
    await f.policy();
  });
  afterAll(async () => db?.close());
  const make = async (
    listChanges: Record<string, unknown> = {},
    itemChanges: Record<string, unknown> = {},
  ) => {
    const list = await f.service.save(
      f.actor,
      randomUUID(),
      f.listInput({
        customer_id: customer.id,
        contract_reference: 'SYNTHETIC-CONTRACT',
        ...listChanges,
      }),
    );
    const item = await f.service.save(
      f.actor,
      randomUUID(),
      f.itemInput({ selling_price: '100.25', minimum_price: '80.05', ...itemChanges }),
      undefined,
      undefined,
      list.id,
    );
    return { list, item };
  };
  const approve = async (item: PricingRow) => {
    const r = await f.propose(item);
    await f.actions.record(f.checker, r.id, randomUUID(), {
      action: 'APPROVE',
      expectedVersion: 1,
    });
    return {
      r,
      item: await f.db.transaction().execute((trx) => f.service.row(trx, f.actor, item.id, true)),
    };
  };
  const read = (changes: Record<string, unknown> = {}) =>
    resolver.resolveConfiguredLists(f.actor, {
      sku_id: f.sku.id,
      unit_id: f.unit.id,
      branch_id: null,
      customer_id: customer.id,
      customer_type_id: null,
      as_of: f.itemInput().effective_from,
      ...changes,
    });
  const counts = async () =>
    (
      await sql`SELECT
      (SELECT count(*) FROM audit_logs WHERE company_id=${f.company}) audits,
      (SELECT count(*) FROM outbox_events WHERE company_id=${f.company}) events,
      (SELECT count(*) FROM approval_actions WHERE company_id=${f.company}) actions`.execute(f.db)
    ).rows[0];
  const branch = async () => {
    const id = randomUUID();
    await sql`INSERT INTO branches(id,company_id,code,name,address_json,created_by) VALUES(${id},${f.company},${id.slice(0, 8)},'Synthetic branch','{}',${f.actor.userId})`.execute(
      f.db,
    );
    return id;
  };
  it('approved contract precedes segment/branch/global and snapshots exact customer lineage', async () => {
    const base = await make({
      customer_id: null,
      contract_reference: null,
      customer_type_id: f.type.id,
    });
    await approve(base.item);
    const contract = await make(),
      { r } = await approve(contract.item),
      result = await read();
    expect(result).toMatchObject({
      tier: 'CONTRACT',
      selling_price: '100.25',
      minimum_price: '80.05',
      context: { customer_id: customer.id },
      source: { item_id: contract.item.id, contract_reference: 'SYNTHETIC-CONTRACT' },
      approval: { request_id: r.id },
      resolution_complete: true,
      usable_for_sale: false,
      unavailable_tiers: [],
    });
    expect((await read({ customer_id: another.id })).source.item_id).toBe(base.item.id);
    expect((await read({ customer_id: null, customer_type_id: f.type.id })).tier).toBe(
      'CUSTOMER_SEGMENT',
    );
  });
  it('different customer and walk-in never receive another contract', async () => {
    await approve((await make()).item);
    for (const id of [another.id, null])
      await expect(read({ customer_id: id })).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
  });
  it('pending/future/expired contracts permit fallback only to an applicable approved base', async () => {
    const base = await make(
      { customer_id: null, contract_reference: null },
      { effective_to: null },
    );
    await approve(base.item);
    const contract = await make();
    await f.propose(contract.item);
    expect((await read()).source.item_id).toBe(base.item.id);
    const r = (
      await sql<{
        id: string;
      }>`SELECT id FROM approval_requests WHERE subject_id=${contract.item.id}`.execute(f.db)
    ).rows[0]!;
    await f.actions.record(f.checker, r.id, randomUUID(), {
      action: 'APPROVE',
      expectedVersion: 1,
    });
    expect((await read()).source.item_id).toBe(contract.item.id);
    expect((await read({ as_of: contract.item.effective_to })).source.item_id).toBe(base.item.id);
  });
  it('future contract does not apply before its start', async () => {
    const base = await make(
      { customer_id: null, contract_reference: null },
      { effective_to: null },
    );
    await approve(base.item);
    const future = await make({}, { effective_from: new Date(Date.now() + 5400000).toISOString() });
    await approve(future.item);
    expect((await read()).source.item_id).toBe(base.item.id);
    expect((await read({ as_of: future.item.effective_from })).source.item_id).toBe(future.item.id);
  });
  it('branch-specific contract is more specific; wrong branch cannot use it', async () => {
    const b = await branch(),
      other = await branch();
    const global = await make(),
      local = await make({ branch_id: b });
    await approve(global.item);
    await approve(local.item);
    expect((await read({ branch_id: b })).source.item_id).toBe(local.item.id);
    expect((await read({ branch_id: other })).source.item_id).toBe(global.item.id);
  });
  it('explicit branch DENY blocks maker, checker and resolver', async () => {
    const b = await branch(),
      x = await make({ branch_id: b }),
      r = await f.propose(x.item);
    for (const a of [f.actor, f.checker])
      await sql`INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by) VALUES(${f.company},${a.userId},'BRANCH',${b},'DENY',${f.actor.userId})`.execute(
        f.db,
      );
    await expect(read({ branch_id: b })).rejects.toMatchObject({ code: 'SCOPE_FORBIDDEN' });
    await expect(f.service.detail(f.actor, x.list.id)).rejects.toMatchObject({
      code: 'RESOURCE_NOT_FOUND',
    });
    await expect(
      f.actions.record(f.checker, r.id, randomUUID(), { action: 'APPROVE', expectedVersion: 1 }),
    ).rejects.toBeDefined();
    expect(
      (await sql`SELECT active FROM price_list_items WHERE id=${x.item.id}`.execute(f.db)).rows[0],
    ).toMatchObject({ active: false });
  });
  it('contract cannot target a wrong-company customer; composite FK rejects bypass', async () => {
    const other = await pricingFixture(f.db),
      foreign = await other.customerService.saveCustomer(other.actor, randomUUID(), other.input());
    await expect(make({ customer_id: foreign.id })).rejects.toMatchObject({
      code: 'RESOURCE_NOT_FOUND',
    });
    await expect(
      sql`INSERT INTO price_lists(id,company_id,code,name,customer_id,contract_reference,effective_from,created_by) VALUES(${randomUUID()},${f.company},'INVALID','Invalid',${foreign.id},'INVALID',now(),${f.actor.userId})`.execute(
        f.db,
      ),
    ).rejects.toMatchObject({ code: '23503' });
  });
  it('requires paired contract identity/reference and rejects customer+segment', async () => {
    for (const changes of [
      { contract_reference: null },
      { customer_id: null },
      { customer_type_id: f.type.id },
    ])
      await expect(make(changes)).rejects.toBeDefined();
  });
  it('concurrent identical-applicability activation across lists has exactly one winner', async () => {
    const a = await make(),
      b = await make({ contract_reference: 'SECOND-REFERENCE' });
    const requests = await Promise.all([f.propose(a.item), f.propose(b.item)]);
    const result = await Promise.allSettled(
      requests.map((r) =>
        f.actions.record(f.checker, r.id, randomUUID(), { action: 'APPROVE', expectedVersion: 1 }),
      ),
    );
    expect(result.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    expect(result.find((x) => x.status === 'rejected')).toMatchObject({
      reason: { code: '23P01' },
    });
    expect(
      (
        await sql`SELECT id FROM price_list_items WHERE company_id=${f.company} AND active`.execute(
          f.db,
        )
      ).rows,
    ).toHaveLength(1);
    expect(
      (
        await sql<{
          status: string;
        }>`SELECT status FROM approval_requests WHERE company_id=${f.company} ORDER BY status`.execute(
          f.db,
        )
      ).rows.map((r) => r.status),
    ).toEqual(['APPROVED', 'PENDING']);
  });
  it('independent approval replay is exact once and maker self-approval is rejected', async () => {
    const x = await make(),
      r = await f.propose(x.item),
      key = randomUUID();
    const before = await counts();
    await expect(
      f.actions.record(f.actor, r.id, randomUUID(), { action: 'APPROVE', expectedVersion: 1 }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(await counts()).toEqual({ ...before, audits: String(Number(before!.audits) + 1) });
    expect(
      (
        await sql`SELECT id FROM audit_logs WHERE company_id=${f.company} AND action='approval.action.denied'`.execute(
          f.db,
        )
      ).rows,
    ).toHaveLength(1);
    const result = await f.actions.record(f.checker, r.id, key, {
        action: 'APPROVE',
        expectedVersion: 1,
      }),
      after = await counts();
    expect(
      await f.actions.record(f.checker, r.id, key, { action: 'APPROVE', expectedVersion: 1 }),
    ).toEqual(result);
    expect(await counts()).toEqual(after);
  });
  it.each(['REJECT', 'RETURN', 'CANCEL'] as const)(
    '%s never activates contract',
    async (action) => {
      const x = await make(),
        r = await f.propose(x.item);
      await f.actions.record(f.checker, r.id, randomUUID(), {
        action,
        expectedVersion: 1,
        comment: 'Synthetic reason',
      });
      await expect(read()).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
      expect(
        (
          await sql`SELECT active,version_no FROM price_list_items WHERE id=${x.item.id}`.execute(
            f.db,
          )
        ).rows[0],
      ).toMatchObject({ active: false, version_no: 1 });
    },
  );
  it('successor preserves exact customer, contract and as-of historical amounts', async () => {
    const x = await make(),
      old = (await approve(x.item)).item;
    const next = await f.service.save(
      f.actor,
      randomUUID(),
      f.itemInput({
        selling_price: '95.15',
        minimum_price: '80.05',
        effective_from: new Date(new Date(old.effective_from).getTime() + 600000).toISOString(),
        supersedes_price_item_id: old.id,
        supersedes_price_item_version_no: old.version_no,
      }),
      undefined,
      undefined,
      x.list.id,
    );
    await approve(next);
    expect((await read()).selling_price).toBe('100.25');
    expect((await read({ as_of: next.effective_from })).selling_price).toBe('95.15');
    await expect(
      f.service.save(f.actor, randomUUID(), { customer_id: another.id }, x.list.id, 1),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    await expect(
      sql`UPDATE price_list_items SET contract_customer_id=${another.id},version_no=version_no+1 WHERE id=${next.id}`.execute(
        f.db,
      ),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      sql`DELETE FROM price_list_items WHERE id=${old.id}`.execute(f.db),
    ).rejects.toMatchObject({ code: '23514' });
  });
  it('inactive customer blocks final activation, preserving history and request', async () => {
    const x = await make(),
      r = await f.propose(x.item);
    await sql`UPDATE customers SET active=false,version_no=version_no+1 WHERE id=${customer.id}`.execute(
      f.db,
    );
    await expect(
      f.actions.record(f.checker, r.id, randomUUID(), { action: 'APPROVE', expectedVersion: 1 }),
    ).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
    expect(
      (await sql`SELECT status FROM approval_requests WHERE id=${r.id}`.execute(f.db)).rows[0],
    ).toMatchObject({ status: 'PENDING' });
  });
  it('outbox fault rolls back contract activation, action, audit and idempotency', async () => {
    const x = await make(),
      r = await f.propose(x.item),
      before = await counts(),
      key = randomUUID();
    const fault = vi
      .spyOn(f.outbox, 'append')
      .mockRejectedValueOnce(Error('Synthetic outbox fault'));
    try {
      await expect(
        f.actions.record(f.checker, r.id, key, { action: 'APPROVE', expectedVersion: 1 }),
      ).rejects.toThrow('Synthetic outbox fault');
    } finally {
      fault.mockRestore();
    }
    expect(await counts()).toEqual(before);
    expect(
      (await sql`SELECT id FROM idempotency_keys WHERE key_value=${key}`.execute(f.db)).rows,
    ).toHaveLength(0);
    await expect(read()).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
  });
  it('master list access without customer read hides contracts', async () => {
    const x = await make();
    await sql`DELETE FROM role_permissions WHERE company_id=${f.company} AND role_id=${f.role} AND permission_id IN (SELECT id FROM permissions WHERE code='master.customer.read')`.execute(
      f.db,
    );
    expect((await f.service.list(f.actor, { page_size: 100 })).items).toHaveLength(0);
    await expect(f.service.detail(f.actor, x.list.id)).rejects.toMatchObject({
      code: 'RESOURCE_NOT_FOUND',
    });
    await expect(read()).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
  it.each(['role', 'permission', 'company'] as const)(
    'pending contract rechecks current checker %s',
    async (kind) => {
      const x = await make(),
        r = await f.propose(x.item);
      if (kind === 'role')
        await sql`UPDATE user_roles SET effective_to=now() WHERE company_id=${f.company} AND user_id=${f.checker.userId}`.execute(
          f.db,
        );
      if (kind === 'permission')
        await sql`UPDATE role_permissions SET effect='DENY' WHERE role_id=${f.checkerRole} AND permission_id=(SELECT id FROM permissions WHERE code='approval.action.create')`.execute(
          f.db,
        );
      if (kind === 'company')
        await sql`INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by) VALUES(${f.company},${f.checker.userId},'COMPANY',${f.company},'DENY',${f.actor.userId})`.execute(
          f.db,
        );
      await expect(
        f.actions.record(f.checker, r.id, randomUUID(), { action: 'APPROVE', expectedVersion: 1 }),
      ).rejects.toBeDefined();
      expect(
        (await sql`SELECT active FROM price_list_items WHERE id=${x.item.id}`.execute(f.db))
          .rows[0],
      ).toMatchObject({ active: false });
      expect(
        (await sql`SELECT id FROM approval_actions WHERE approval_request_id=${r.id}`.execute(f.db))
          .rows,
      ).toHaveLength(0);
    },
  );
  it('contract expiry materializes once with zero price effect', async () => {
    const x = await make();
    await sql`UPDATE approval_policies SET expires_after_minutes=1,version_no=version_no+1 WHERE company_id=${f.company}`.execute(
      f.db,
    );
    const clock = vi
      .spyOn(f.requests as unknown as { databaseTime: () => Promise<Date> }, 'databaseTime')
      .mockResolvedValue(new Date(Date.now() - 120000));
    let r;
    try {
      r = await f.propose(x.item);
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
      (await sql`SELECT active FROM price_list_items WHERE id=${x.item.id}`.execute(f.db)).rows[0],
    ).toMatchObject({ active: false });
    expect(
      (
        await sql`SELECT id FROM outbox_events WHERE aggregate_id=${r.id} AND event_type='approval.expired'`.execute(
          f.db,
        )
      ).rows,
    ).toHaveLength(1);
  });
  it('contract multi-step and policy drift retain the captured independent checkers', async () => {
    const role = randomUUID();
    await sql`INSERT INTO roles(id,company_id,code,name,created_by) VALUES(${role},${f.company},'CONTRACT_SECOND','Second checker',${f.actor.userId})`.execute(
      f.db,
    );
    await sql`INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by) VALUES(${f.company},${f.branchOnly.userId},${role},now()-interval '1 day',${f.actor.userId})`.execute(
      f.db,
    );
    const policy = (
      await sql<{
        id: string;
      }>`SELECT id FROM approval_policies WHERE company_id=${f.company}`.execute(f.db)
    ).rows[0]!;
    await sql`INSERT INTO approval_policy_steps(id,company_id,approval_policy_id,step_no,approver_role_id,min_approvals,allow_self_approval,created_by) VALUES(${randomUUID()},${f.company},${policy.id},2,${role},1,false,${f.actor.userId})`.execute(
      f.db,
    );
    const x = await make(),
      r = await f.propose(x.item);
    await sql`UPDATE approval_policies SET active=false,version_no=version_no+1 WHERE id=${policy.id}`.execute(
      f.db,
    );
    expect(
      (
        await f.actions.record(f.checker, r.id, randomUUID(), {
          action: 'APPROVE',
          expectedVersion: 1,
        })
      ).approval.status,
    ).toBe('IN_REVIEW');
    await expect(read()).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    expect(
      (
        await f.actions.record(f.branchOnly, r.id, randomUUID(), {
          action: 'APPROVE',
          expectedVersion: 2,
        })
      ).approval.status,
    ).toBe('APPROVED');
    expect((await read()).approval.approver_ids).toHaveLength(2);
  });
  it('contract creation replay/OCC and pending commercial edits retain exact state', async () => {
    const key = randomUUID(),
      input = f.listInput({ customer_id: customer.id, contract_reference: 'REPLAY' });
    const list = await f.service.save(f.actor, key, input),
      before = await counts();
    expect(await f.service.save(f.actor, key, input)).toEqual(list);
    expect(await counts()).toEqual(before);
    const changed = await f.service.save(
      f.actor,
      randomUUID(),
      { name: 'Updated draft' },
      list.id,
      1,
    );
    expect(changed).toMatchObject({
      version_no: 2,
      customer_id: customer.id,
      contract_reference: 'REPLAY',
    });
    await expect(
      f.service.save(f.actor, randomUUID(), { name: 'Stale' }, list.id, 1),
    ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    const item = await f.service.save(
      f.actor,
      randomUUID(),
      f.itemInput(),
      undefined,
      undefined,
      list.id,
    );
    await f.propose(item);
    await expect(
      f.service.save(f.actor, randomUUID(), { selling_price: '0.01' }, item.id, 1, list.id),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
  });
  it('generic audit/outbox does not expose reference or customer personal fields', async () => {
    await approve((await make()).item);
    const evidence = (
      await sql`SELECT after_json::text evidence FROM audit_logs WHERE company_id=${f.company} UNION ALL SELECT payload_json::text FROM outbox_events WHERE company_id=${f.company}`.execute(
        f.db,
      )
    ).rows;
    expect(JSON.stringify(evidence)).not.toContain('SYNTHETIC-CONTRACT');
  });
  const manual = async (authority = true) => {
    await approve((await make()).item);
    // Future CMD-01 permission catalog fixture only. No production seed/grant.
    await sql`INSERT INTO permissions(id,code,module,action,description) VALUES(${randomUUID()},'sales.order.create','sales.order','create','Synthetic future CMD-01 permission') ON CONFLICT(code) DO NOTHING`.execute(
      f.db,
    );
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by) SELECT ${f.company},${f.role},id,'ALLOW',${f.actor.userId} FROM permissions WHERE code='sales.order.create'`.execute(
      f.db,
    );
    const reason = randomUUID();
    await sql`INSERT INTO reason_codes(id,company_id,module,code,name,requires_note,created_by) VALUES(${reason},${f.company},'SALES','SYNTHETIC','Synthetic reason',true,${f.actor.userId})`.execute(
      f.db,
    );
    const provider = new ManualPriceAuthorityProvider(),
      discounts = new ManualPriceDiscountProvider(),
      discountPolicy = randomUUID(),
      calculation = randomUUID();
    if (authority)
      vi.spyOn(provider, 'resolve').mockResolvedValue({
        configuration_id: randomUUID(),
        version_no: 1,
        company_id: f.company,
        branch_id: null,
        user_id: f.actor.userId,
        role_id: f.role,
        permission_code: 'sales.order.create',
        effective_from: '2000-01-01T00:00:00.000Z',
        effective_to: null,
        active: true,
        resolution: 'UNAMBIGUOUS',
        discount_policy_id: discountPolicy,
        discount_policy_version: 1,
        max_discount_amount: '0.00',
        reason_module: 'SALES',
        max_reduction: '10.00',
        max_increase: '0.00',
      });
    const service = new ManualPriceService(f.service, resolver, provider, discounts),
      snapshot = await read();
    const input = {
      ...snapshot.context,
      as_of: snapshot.data_as_of,
      sales_line_id: randomUUID(),
      expected_line_version: 1,
      expected_price_item_id: snapshot.source.item_id,
      expected_price_version: snapshot.source.item_version_no,
      expected_price_list_version: snapshot.source.list_version_no,
      quantity: '1.0000',
      price_override: '95.15',
      reason_code_id: reason,
      note: 'Synthetic review',
      idempotency_key: randomUUID(),
    };
    const { company_id: _company, ...body } = input;
    void _company;
    vi.spyOn(discounts, 'resolve').mockImplementation((_trx, actor, input) =>
      Promise.resolve({
        company_id: actor.companyId,
        sales_line_id: input.sales_line_id,
        line_version: input.expected_line_version,
        quantity: input.quantity,
        proposed_price: input.price_override,
        calculation_id: calculation,
        calculation_version: 1,
        line_discount_amount: '0.00',
        invoice_discount_allocated_amount: '0.00',
        policy_id: discountPolicy,
        policy_version: 1,
      }),
    );
    return { service, body, provider, reason };
  };
  it('authorized manual proposal is exact, line-bound, replay-stable and writes zero master/evidence', async () => {
    const m = await manual(),
      before = await counts(),
      original = await read();
    const a = await m.service.evaluate(f.actor, m.body),
      b = await m.service.evaluate(f.actor, m.body);
    expect(a).toEqual(b);
    expect(a).toMatchObject({
      state: 'PROPOSED',
      usable_for_sale: false,
      price_override: '95.15',
      original: { selling_price: '100.25', minimum_price: '80.05' },
    });
    expect(await read()).toEqual(original);
    expect(await counts()).toEqual(before);
    expect(
      (await m.service.evaluate(f.actor, { ...m.body, sales_line_id: randomUUID() }))
        .idempotency_fingerprint,
    ).not.toBe(a.idempotency_fingerprint);
  });
  it('manual authority defaults fail closed and unauthorized actor is denied', async () => {
    const m = await manual(false);
    await expect(m.service.evaluate(f.actor, m.body)).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    await expect(m.service.evaluate(f.checker, m.body)).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
  });
  it('manual floor, decrease/increase limits and source OCC are enforced', async () => {
    const m = await manual();
    for (const [change, code] of [
      // Ordinary authority still applies before special below-floor approval.
      [{ price_override: '80.04' }, 'FORBIDDEN'],
      [{ price_override: '90.24' }, 'FORBIDDEN'],
      [{ price_override: '100.26' }, 'FORBIDDEN'],
      [{ expected_price_version: 1 }, 'VERSION_CONFLICT'],
    ] as const)
      await expect(m.service.evaluate(f.actor, { ...m.body, ...change })).rejects.toMatchObject({
        code,
      });
  });
  it('manual cannot trust a supplied approval ID, limit or client original price', async () => {
    const m = await manual();
    await expect(
      m.service.evaluate(f.actor, { ...m.body, approval_request_id: randomUUID() }),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    await expect(
      m.service.evaluate(f.actor, { ...m.body, max_reduction: '100.00' }),
    ).rejects.toBeDefined();
    await expect(
      m.service.evaluate(f.actor, { ...m.body, original_price: '1.00' }),
    ).rejects.toBeDefined();
  });
  it('manual reason missing/wrong-company/inactive/note/attachment semantics fail closed', async () => {
    const m = await manual();
    await expect(
      m.service.evaluate(f.actor, { ...m.body, reason_code_id: randomUUID() }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    const other = await pricingFixture(f.db),
      foreign = randomUUID();
    await sql`INSERT INTO reason_codes(id,company_id,module,code,name,created_by) VALUES(${foreign},${other.company},'SALES','FOREIGN','Foreign synthetic',${other.actor.userId})`.execute(
      f.db,
    );
    await expect(
      m.service.evaluate(f.actor, { ...m.body, reason_code_id: foreign }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(m.service.evaluate(f.actor, { ...m.body, note: null })).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
    });
    await sql`UPDATE reason_codes SET module='INVENTORY',version_no=version_no+1 WHERE id=${m.reason}`.execute(
      f.db,
    );
    await expect(m.service.evaluate(f.actor, m.body)).rejects.toMatchObject({
      code: 'STATE_CONFLICT',
    });
    await sql`UPDATE reason_codes SET module='SALES',requires_attachment=true,version_no=version_no+1 WHERE id=${m.reason}`.execute(
      f.db,
    );
    await expect(m.service.evaluate(f.actor, m.body)).rejects.toMatchObject({
      code: 'STATE_CONFLICT',
    });
    await sql`UPDATE reason_codes SET requires_attachment=false,active=false,version_no=version_no+1 WHERE id=${m.reason}`.execute(
      f.db,
    );
    await expect(m.service.evaluate(f.actor, m.body)).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
    });
  });
});
