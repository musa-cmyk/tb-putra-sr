import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { pricingFixture, pricingPostgres } from '../helpers/pricing.fixture.js';
import {
  ManualPriceAuthorityProvider,
  ManualPriceDiscountProvider,
  ManualPriceService,
  type ManualPriceInput,
  type ManualPriceAuthority,
  type ManualPriceDiscount,
} from '../../src/modules/pricing/manual-price.service.js';
import { PricingResolverService } from '../../src/modules/pricing/pricing-resolver.service.js';
const permission = 'test.manual_price'; // Disposable catalog fixture, NOT a public contract/grant.
describe.skipIf(
  !process.env.PRICING_TEST_DATABASE_URL && process.env.RUN_POSTGRES_INTEGRATION !== 'true',
)('K-PRC-02 manual authority PostgreSQL boundary', () => {
  let db: Awaited<ReturnType<typeof pricingPostgres>>,
    f: Awaited<ReturnType<typeof pricingFixture>>,
    service: ManualPriceService,
    body: ManualPriceInput,
    authority: ManualPriceAuthority | null,
    discount: ManualPriceDiscount | null,
    authorityPort: ManualPriceAuthorityProvider,
    discountPort: ManualPriceDiscountProvider;
  beforeAll(async () => {
    db = await pricingPostgres();
  }, 60000);
  afterAll(async () => db?.close());
  beforeEach(async () => {
    f = await pricingFixture(db.database);
    await f.policy();
    const list = await f.service.save(f.actor, randomUUID(), f.listInput());
    const item = await f.service.save(
      f.actor,
      randomUUID(),
      f.itemInput({ selling_price: '100.25', minimum_price: '80.05' }),
      undefined,
      undefined,
      list.id,
    );
    const request = await f.propose(item);
    await f.actions.record(f.checker, request.id, randomUUID(), {
      action: 'APPROVE',
      expectedVersion: 1,
    });
    for (const code of ['sales.order.create', permission]) {
      await sql`INSERT INTO permissions(id,code,module,action,description) VALUES(${randomUUID()},${code},${code.slice(0, code.lastIndexOf('.'))},${code.slice(code.lastIndexOf('.') + 1)},'Disposable manual boundary') ON CONFLICT(code) DO NOTHING`.execute(
        f.db,
      );
      await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by) SELECT ${f.company},${f.role},id,'ALLOW',${f.actor.userId} FROM permissions WHERE code=${code}`.execute(
        f.db,
      );
    }
    const reason = randomUUID();
    await sql`INSERT INTO reason_codes(id,company_id,module,code,name,requires_note,created_by) VALUES(${reason},${f.company},'SYNTHETIC_MANUAL','TEST','Synthetic reason',true,${f.actor.userId})`.execute(
      f.db,
    );
    const resolver = new PricingResolverService(f.service);
    const original = await resolver.resolveConfiguredLists(f.actor, {
      sku_id: f.sku.id,
      unit_id: f.unit.id,
      branch_id: null,
      customer_id: null,
      customer_type_id: null,
      as_of: item.effective_from,
    });
    body = {
      sku_id: f.sku.id,
      unit_id: f.unit.id,
      branch_id: null,
      customer_id: null,
      customer_type_id: null,
      as_of: original.data_as_of,
      sales_line_id: randomUUID(),
      expected_line_version: 1,
      expected_price_item_id: original.source.item_id,
      expected_price_version: original.source.item_version_no,
      expected_price_list_version: original.source.list_version_no,
      quantity: '1.0000',
      price_override: '95.15',
      reason_code_id: reason,
      note: 'Synthetic private note',
      idempotency_key: randomUUID(),
      approval_request_id: null,
    };
    authority = {
      configuration_id: randomUUID(),
      version_no: 1,
      company_id: f.company,
      branch_id: null,
      user_id: f.actor.userId,
      role_id: f.role,
      permission_code: permission,
      effective_from: '2000-01-01T00:00:00.000Z',
      effective_to: null,
      active: true,
      resolution: 'UNAMBIGUOUS',
      reason_module: 'SYNTHETIC_MANUAL',
      max_reduction: '30.00',
      max_increase: '10.00',
      max_discount_amount: '30.00',
      discount_policy_id: randomUUID(),
      discount_policy_version: 1,
    };
    discount = {
      company_id: f.company,
      sales_line_id: body.sales_line_id,
      line_version: 1,
      quantity: body.quantity,
      proposed_price: body.price_override,
      calculation_id: randomUUID(),
      calculation_version: 1,
      line_discount_amount: '0.00',
      invoice_discount_allocated_amount: '0.00',
      policy_id: authority.discount_policy_id,
      policy_version: 1,
    };
    authorityPort = new ManualPriceAuthorityProvider();
    discountPort = new ManualPriceDiscountProvider();
    vi.spyOn(authorityPort, 'resolve').mockImplementation(() => Promise.resolve(authority));
    vi.spyOn(discountPort, 'resolve').mockImplementation(() => Promise.resolve(discount));
    service = new ManualPriceService(f.service, resolver, authorityPort, discountPort);
  });
  const counts = async () =>
    (
      await sql`SELECT
    (SELECT count(*) FROM audit_logs WHERE company_id=${f.company}) audits,
    (SELECT count(*) FROM outbox_events WHERE company_id=${f.company}) events,
    (SELECT count(*) FROM approval_requests WHERE company_id=${f.company}) requests,
    (SELECT count(*) FROM approval_actions WHERE company_id=${f.company}) actions,
    (SELECT count(*) FROM idempotency_keys WHERE company_id=${f.company}) keys,
    (SELECT jsonb_agg(to_jsonb(i) ORDER BY id) FROM price_list_items i WHERE company_id=${f.company}) items`.execute(
        f.db,
      )
    ).rows[0];
  const prepare = () =>
    f.db.transaction().execute((trx) => service.prepareWithinTransaction(f.actor, body, trx));
  const revalidate = (hash: string) =>
    f.db
      .transaction()
      .execute((trx) => service.revalidateWithinTransaction(f.actor, body, hash, trx));
  const price = (value: string) => {
    body.price_override = value;
    discount!.proposed_price = value;
  };
  it('prepares immutable nonfinal evidence, deterministic replay and zero writes', async () => {
    const before = await counts(),
      a = await service.evaluate(f.actor, body),
      b = await service.evaluate(f.actor, body);
    expect(a).toEqual(b);
    expect(a).toMatchObject({
      usable_for_sale: false,
      final_authorized_price: null,
      sales_line_binding: 'UNVERIFIED',
      approval_requirement: 'NONE',
    });
    expect(Object.isFrozen(a.original.source)).toBe(true);
    expect(await revalidate(a.proposal_fingerprint)).toEqual(a);
    body.idempotency_key = randomUUID();
    const c = await prepare();
    expect(c.proposal_fingerprint).toBe(a.proposal_fingerprint);
    expect(c.idempotency_fingerprint).not.toBe(a.idempotency_fingerprint);
    expect(await counts()).toEqual(before);
  });
  it.each(['95.15', '105.00', '80.04'])(
    'missing authority has zero allowance (%s) even below floor',
    async (value) => {
      authority = null;
      price(value);
      await expect(prepare()).rejects.toMatchObject({ code: 'FORBIDDEN' });
    },
  );
  it('same original price still needs configured reason/authority and stays nonfinal', async () => {
    price('100.25');
    authority = null;
    await expect(prepare()).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
  });
  it('zero caps deny increases/reductions but permit unchanged nonfinal evaluation', async () => {
    authority!.max_reduction = '0.00';
    authority!.max_increase = '0.00';
    await expect(prepare()).rejects.toMatchObject({ code: 'FORBIDDEN' });
    price('100.25');
    expect((await prepare()).usable_for_sale).toBe(false);
    price('100.26');
    await expect(prepare()).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
  it.each(['permission', 'permission-deny', 'role', 'scope', 'session', 'user'])(
    'revalidates canonical actor %s',
    async (kind) => {
      const before = await counts();
      if (kind === 'permission')
        await sql`DELETE FROM role_permissions WHERE company_id=${f.company} AND permission_id=(SELECT id FROM permissions WHERE code=${permission})`.execute(
          f.db,
        );
      if (kind === 'permission-deny')
        await sql`UPDATE role_permissions SET effect='DENY' WHERE company_id=${f.company} AND permission_id=(SELECT id FROM permissions WHERE code=${permission})`.execute(
          f.db,
        );
      if (kind === 'role') authority!.role_id = randomUUID();
      if (kind === 'scope')
        await sql`INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by) VALUES(${f.company},${f.actor.userId},'COMPANY',${f.company},'DENY',${f.actor.userId})`.execute(
          f.db,
        );
      if (kind === 'session')
        await sql`UPDATE user_sessions SET status='REVOKED',revoked_at=now(),revocation_reason='SYNTHETIC_TEST',version_no=version_no+1 WHERE id=${f.actor.sessionId}`.execute(
          f.db,
        );
      if (kind === 'user')
        await sql`UPDATE users SET active=false,version_no=version_no+1 WHERE id=${f.actor.userId}`.execute(
          f.db,
        );
      await expect(prepare()).rejects.toMatchObject({
        code:
          kind === 'scope'
            ? 'SCOPE_FORBIDDEN'
            : ['session', 'user'].includes(kind)
              ? 'AUTHENTICATION_REQUIRED'
              : 'FORBIDDEN',
      });
      expect(await counts()).toEqual(before);
    },
  );
  it.each([
    'company',
    'branch',
    'user',
    'future',
    'expired',
    'inactive',
    'ambiguous',
    'invalid-cap',
    'version',
  ])('rejects invalid authority %s', async (kind) => {
    if (kind === 'company') authority!.company_id = randomUUID();
    if (kind === 'branch') authority!.branch_id = randomUUID();
    if (kind === 'user') authority!.user_id = randomUUID();
    if (kind === 'future') authority!.effective_from = '2999-01-01T00:00:00.000Z';
    if (kind === 'expired') authority!.effective_to = '2001-01-01T00:00:00.000Z';
    if (kind === 'inactive') Object.assign(authority!, { active: false });
    if (kind === 'ambiguous') Object.assign(authority!, { resolution: 'AMBIGUOUS' });
    if (kind === 'invalid-cap') authority!.max_reduction = '1e2';
    if (kind === 'version') authority!.version_no = 0;
    await expect(prepare()).rejects.toMatchObject({
      code: ['company', 'branch', 'user'].includes(kind) ? 'SCOPE_FORBIDDEN' : 'STATE_CONFLICT',
    });
  });
  it('checks manual authority even when actor holds SYSTEM_ADMIN', async () => {
    await sql`UPDATE roles SET code='SYSTEM_ADMIN',system_role=true,version_no=version_no+1 WHERE id=${f.role}`.execute(
      f.db,
    );
    authority = null;
    await expect(prepare()).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
  it.each(['idle', 'absolute', 'epoch'])('rejects expired/stale session %s', async (kind) => {
    if (kind === 'idle')
      await sql`UPDATE user_sessions SET idle_expires_at=now()-interval '1 second' WHERE id=${f.actor.sessionId}`.execute(
        f.db,
      );
    if (kind === 'absolute')
      await sql`UPDATE user_sessions SET idle_expires_at=now()-interval '2 seconds',absolute_expires_at=now()-interval '1 second' WHERE id=${f.actor.sessionId}`.execute(
        f.db,
      );
    if (kind === 'epoch') f.actor.securityEpoch++;
    await expect(prepare()).rejects.toMatchObject({ code: 'AUTHENTICATION_REQUIRED' });
  });
  it('wrong company/branch and explicit branch DENY cannot evaluate a line', async () => {
    const branch = randomUUID();
    await sql`INSERT INTO branches(id,company_id,code,name,address_json,created_by) VALUES(${branch},${f.company},'MANUAL','Synthetic branch','{}',${f.actor.userId})`.execute(
      f.db,
    );
    await sql`INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by) VALUES(${f.company},${f.actor.userId},'BRANCH',${branch},'DENY',${f.actor.userId})`.execute(
      f.db,
    );
    body.branch_id = branch;
    await expect(prepare()).rejects.toMatchObject({ code: 'SCOPE_FORBIDDEN' });
    await expect(
      service.evaluate({ ...f.actor, companyId: randomUUID() }, body),
    ).rejects.toMatchObject({ code: 'AUTHENTICATION_REQUIRED' });
  });
  it.each(['unknown', 'inactive', 'module', 'note', 'attachment', 'company'])(
    'enforces canonical reason %s',
    async (kind) => {
      if (kind === 'unknown') body.reason_code_id = randomUUID();
      if (kind === 'inactive')
        await sql`UPDATE reason_codes SET active=false,version_no=version_no+1 WHERE id=${body.reason_code_id}`.execute(
          f.db,
        );
      if (kind === 'module')
        await sql`UPDATE reason_codes SET module='INVENTORY',version_no=version_no+1 WHERE id=${body.reason_code_id}`.execute(
          f.db,
        );
      if (kind === 'note') body.note = null;
      if (kind === 'attachment')
        await sql`UPDATE reason_codes SET requires_attachment=true,version_no=version_no+1 WHERE id=${body.reason_code_id}`.execute(
          f.db,
        );
      if (kind === 'company') {
        const other = await pricingFixture(f.db),
          id = randomUUID();
        await sql`INSERT INTO reason_codes(id,company_id,module,code,name,created_by) VALUES(${id},${other.company},'SYNTHETIC_MANUAL','OTHER','Synthetic',${other.actor.userId})`.execute(
          f.db,
        );
        body.reason_code_id = id;
      }
      await expect(prepare()).rejects.toMatchObject({
        code: ['module', 'attachment'].includes(kind) ? 'STATE_CONFLICT' : 'VALIDATION_FAILED',
      });
    },
  );
  it('compares floor after both discounts and never treats approval as ordinary allowance', async () => {
    price('100.25');
    discount!.line_discount_amount = '10.00';
    discount!.invoice_discount_allocated_amount = '10.20';
    expect((await prepare()).approval_requirement).toBe('NONE');
    discount!.invoice_discount_allocated_amount = '10.21';
    expect((await prepare()).approval_requirement).toBe('BELOW_MINIMUM');
    await expect(service.evaluate(f.actor, body)).rejects.toMatchObject({
      code: 'APPROVAL_REQUIRED',
    });
    authority!.max_discount_amount = '20.20';
    await expect(prepare()).rejects.toMatchObject({ code: 'FORBIDDEN' });
    discount!.line_discount_amount = '0.00';
    discount!.invoice_discount_allocated_amount = '0.00';
    price('80.04');
    expect((await prepare()).approval_requirement).toBe('BELOW_MINIMUM');
    body.approval_request_id = randomUUID();
    await expect(prepare()).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
  });
  it.each([
    'missing',
    'company',
    'line',
    'version',
    'quantity',
    'price',
    'policy',
    'policy-version',
  ])('rejects unavailable/stale discounts %s', async (kind) => {
    if (kind === 'missing') discount = null;
    if (kind === 'company') discount!.company_id = randomUUID();
    if (kind === 'line') discount!.sales_line_id = randomUUID();
    if (kind === 'version') discount!.line_version++;
    if (kind === 'quantity') discount!.quantity = '2.0000';
    if (kind === 'price') discount!.proposed_price = '99.00';
    if (kind === 'policy') discount!.policy_id = randomUUID();
    if (kind === 'policy-version') discount!.policy_version++;
    await expect(prepare()).rejects.toMatchObject({
      code: kind === 'missing' ? 'STATE_CONFLICT' : 'VERSION_CONFLICT',
    });
  });
  it('source versions, sales UOM and precision are revalidated', async () => {
    body.expected_price_list_version++;
    await expect(prepare()).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    body.expected_price_list_version--;
    body.expected_price_version++;
    await expect(prepare()).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    body.expected_price_version--;
    body.quantity = '1.0001';
    await expect(prepare()).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    body.quantity = '1.0000';
    await sql`UPDATE product_skus SET sales_enabled=false,version_no=version_no+1 WHERE id=${f.sku.id}`.execute(
      f.db,
    );
    await expect(prepare()).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });
  it('rejects client limits, originals, free-text reason and discounts', async () => {
    for (const extra of [
      { max_reduction: '999.00' },
      { original_price: '1.00' },
      { reason: 'any text' },
      { line_discount_amount: '0.00' },
    ])
      await expect(service.evaluate(f.actor, { ...body, ...extra })).rejects.toBeDefined();
  });
  it.each(['price', 'quantity', 'line', 'reason', 'note', 'limit', 'discount', 'policy', 'epoch'])(
    'invalidates approval fingerprint on material %s change',
    async (kind) => {
      const before = await prepare();
      if (kind === 'price') price('96.00');
      if (kind === 'quantity') {
        body.quantity = '2.0000';
        discount!.quantity = body.quantity;
      }
      if (kind === 'line') {
        body.expected_line_version++;
        discount!.line_version++;
      }
      if (kind === 'reason')
        await sql`UPDATE reason_codes SET version_no=version_no+1 WHERE id=${body.reason_code_id}`.execute(
          f.db,
        );
      if (kind === 'note') body.note = 'Different evidence';
      if (kind === 'limit') authority!.version_no++;
      if (kind === 'discount') discount!.line_discount_amount = '0.01';
      if (kind === 'policy') {
        authority!.discount_policy_version++;
        discount!.policy_version++;
      }
      if (kind === 'epoch') {
        await sql`UPDATE user_sessions SET security_epoch=security_epoch+1 WHERE id=${f.actor.sessionId}`.execute(
          f.db,
        );
        f.actor.securityEpoch++;
      }
      await expect(revalidate(before.proposal_fingerprint)).rejects.toMatchObject({
        code: 'VERSION_CONFLICT',
      });
    },
  );
  it.each(['customer', 'branch', 'sku', 'unit', 'price-source', 'list-source'])(
    'revalidates changed canonical %s context',
    async (kind) => {
      const before = await prepare();
      if (kind === 'customer')
        body.customer_id = (
          await f.customerService.saveCustomer(f.actor, randomUUID(), f.input())
        ).id;
      if (kind === 'branch') body.branch_id = randomUUID();
      if (kind === 'sku') body.sku_id = randomUUID();
      if (kind === 'unit') body.unit_id = randomUUID();
      if (kind === 'price-source') body.expected_price_version++;
      if (kind === 'list-source') body.expected_price_list_version++;
      await expect(revalidate(before.proposal_fingerprint)).rejects.toMatchObject({
        code:
          kind === 'branch'
            ? 'SCOPE_FORBIDDEN'
            : ['sku', 'unit'].includes(kind)
              ? 'VALIDATION_FAILED'
              : 'VERSION_CONFLICT',
      });
    },
  );
  it('failed evaluation and enclosing rollback write no partial master/audit/outbox/approval', async () => {
    const before = await counts();
    await expect(
      f.db.transaction().execute(async (trx) => {
        await service.prepareWithinTransaction(f.actor, body, trx);
        throw Error('Synthetic enclosing rollback');
      }),
    ).rejects.toThrow('Synthetic enclosing rollback');
    price('70.00');
    await expect(service.evaluate(f.actor, body)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(await counts()).toEqual(before);
    expect(vi.mocked(authorityPort).resolve.mock.calls.length).toBeGreaterThan(0);
    expect(vi.mocked(discountPort).resolve.mock.calls.length).toBeGreaterThan(0);
  });
});
