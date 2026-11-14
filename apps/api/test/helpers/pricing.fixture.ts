import { randomUUID } from 'node:crypto';
import { createPool, createDatabase, runDatabaseRelease, verifyMigrations } from '@tbpsr/database';
import { sql } from 'kysely';
import { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';
import { customerFixture } from './customer.fixture.js';
import { PricingService, pricingParent } from '../../src/modules/pricing/pricing.service.js';
import {
  PricingApprovalAdapter,
  PRICE_ACTION,
  PRICE_SUBJECT,
} from '../../src/modules/pricing/pricing-approval.adapter.js';
import { ApprovalSubjectAdapterRegistry } from '../../src/modules/approvals/approval-subject-adapter.js';
import { ApprovalRequestService } from '../../src/modules/approvals/approval-request.service.js';
import { ApprovalActionService } from '../../src/modules/approvals/approval-action.service.js';
import { ReferenceMasterService } from '../../src/modules/reference-master/reference-master.service.js';
import { ProductSkuService } from '../../src/modules/reference-master/product-sku.service.js';
export async function pricingPostgres() {
  const ci =
    process.env.CI === 'true' &&
    process.env.GITHUB_ACTIONS === 'true' &&
    process.env.RUN_POSTGRES_INTEGRATION === 'true';
  const address =
    process.env.PRICING_TEST_DATABASE_URL ?? (ci ? process.env.DATABASE_URL : undefined);
  if (!address) throw new Error('Explicit disposable Pricing database required');
  const url = new URL(address);
  if (
    !['localhost', '127.0.0.1'].includes(url.hostname) ||
    !(
      (ci && url.pathname === '/tbpsr_test') ||
      (process.env.PRICING_TEST_DISPOSABLE === 'true' &&
        /^\/pricing_test_[a-z0-9_]+$/.test(url.pathname))
    )
  )
    throw new Error('Unsafe Pricing database target');
  const pool = createPool(address);
  const result = await pool.query<{ name: string; version: string }>(
    "SELECT current_database() name,current_setting('server_version') version",
  );
  if (
    result.rows[0]?.name !== url.pathname.slice(1) ||
    !result.rows[0]?.version.startsWith(ci ? '17.' : '17.9')
  ) {
    await pool.end();
    throw new Error('Disposable PostgreSQL identity mismatch');
  }
  try {
    await runDatabaseRelease(pool);
    await verifyMigrations(pool);
  } catch (e) {
    await pool.end();
    throw e;
  }
  const database = createDatabase(pool);
  return { pool, database, close: () => database.destroy() };
}
export async function pricingFixture(db: Parameters<typeof customerFixture>[0]) {
  const idempotency = new IdempotencyService();
  const f = await customerFixture(db),
    access = new (
      await import('../../src/modules/identity-access/access-policy.service.js')
    ).AccessPolicyService(db);
  await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by) SELECT ${f.company},${f.role},id,'ALLOW',${f.actor.userId} FROM permissions WHERE code LIKE 'master.price_list.%' OR code IN ('approval.request.read','approval.action.create')`.execute(
    db,
  );
  const checkerRole = randomUUID(),
    checker = f.noPermission;
  await sql`INSERT INTO roles(id,company_id,code,name,system_role,created_by) VALUES(${checkerRole},${f.company},'PRICING_CHECKER_TEST','Test checker',false,${f.actor.userId})`.execute(
    db,
  );
  await sql`INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by) VALUES(${f.company},${checker.userId},${checkerRole},now()-interval '1 day',${f.actor.userId})`.execute(
    db,
  );
  await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by) SELECT ${f.company},${checkerRole},id,'ALLOW',${f.actor.userId} FROM permissions WHERE code IN ('approval.request.read','approval.action.create')`.execute(
    db,
  );
  const reference = new ReferenceMasterService(db, f.audit, idempotency, f.outbox),
    products = new ProductSkuService(db, f.audit, idempotency, f.outbox);
  const category = await reference.create('category', f.actor, randomUUID(), {
      code: 'PRICE',
      name: 'Pricing test category',
    }),
    unit = await reference.create('unit', f.actor, randomUUID(), {
      code: 'PCS',
      name: 'Pricing test pieces',
      dimension: 'COUNT',
      decimal_scale: 0,
    });
  const product = await products.createProduct(f.actor, randomUUID(), {
      code: 'PRICE',
      name: 'Pricing test product',
      category_id: category.id,
    }),
    sku = await products.createSku(f.actor, randomUUID(), product.id, {
      sku: 'PRICE-SKU',
      base_unit_id: unit.id,
    });
  const service = new PricingService(db, access, f.audit, idempotency, f.outbox),
    registry = new ApprovalSubjectAdapterRegistry(),
    adapter = new PricingApprovalAdapter(registry, service);
  adapter.onModuleInit();
  const requests = new ApprovalRequestService(db, registry, access, idempotency, f.audit, f.outbox),
    actions = new ApprovalActionService(db, registry, access, idempotency, f.audit, f.outbox);
  const from = new Date(Date.now() + 3600000).toISOString(),
    to = new Date(Date.now() + 7200000).toISOString();
  const listInput = (changes: Record<string, unknown> = {}) => ({
    code: randomUUID().slice(0, 8).toUpperCase(),
    name: 'Pricing test',
    branch_id: null,
    customer_type_id: null,
    priority: 100,
    effective_from: from,
    effective_to: null,
    ...changes,
  });
  const itemInput = (changes: Record<string, unknown> = {}) => ({
    sku_id: sku.id,
    unit_id: unit.id,
    selling_price: '12345678901234567.89',
    minimum_price: '10.00',
    effective_from: from,
    effective_to: to,
    ...changes,
  });
  const policy = async (scopeId = f.company, scopeType = 'COMPANY') => {
    const id = randomUUID();
    await sql`INSERT INTO approval_policies(id,company_id,module,action_code,scope_type,scope_id,condition_json,effective_from,created_by) VALUES(${id},${f.company},'master',${PRICE_ACTION},${scopeType},${scopeId},'{}',now()-interval '1 day',${f.actor.userId})`.execute(
      db,
    );
    await sql`INSERT INTO approval_policy_steps(id,company_id,approval_policy_id,step_no,approver_role_id,min_approvals,allow_self_approval,created_by) VALUES(${randomUUID()},${f.company},${id},1,${checkerRole},1,false,${f.actor.userId})`.execute(
      db,
    );
    return id;
  };
  const propose = async (
    item: Awaited<ReturnType<PricingService['save']>>,
    key = randomUUID(),
    supersedes?: string,
  ) => {
    const parent = await service.detail(f.actor, pricingParent(item));
    return requests.create(f.actor, key, {
      subjectType: PRICE_SUBJECT,
      subjectId: item.id,
      actionCode: PRICE_ACTION,
      payloadSchemaVersion: parent.customer_id ? 2 : 1,
      expectedSubjectVersion: item.version_no,
      ...(supersedes ? { supersedesApprovalRequestId: supersedes } : {}),
      proposedPayload: {
        ...itemInput(),
        ...Object.fromEntries(
          [
            'sku_id',
            'unit_id',
            'selling_price',
            'minimum_price',
            'supersedes_price_item_id',
            'supersedes_price_item_version_no',
            'effective_from',
            'effective_to',
          ].map((k) => [k, item[k]]),
        ),
        price_list_id: parent.id,
        price_list_version_no: parent.version_no,
        ...(parent.customer_id
          ? {
              contract_customer_id: parent.customer_id,
              contract_reference: parent.contract_reference,
              contract_branch_id: parent.branch_id,
            }
          : {}),
        reason: 'Synthetic verification',
      },
    });
  };
  return {
    ...f,
    customerService: f.service,
    service,
    registry,
    adapter,
    requests,
    actions,
    checker,
    checkerRole,
    unit,
    sku,
    product,
    listInput,
    itemInput,
    policy,
    propose,
  };
}
