import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { Database } from '@tbpsr/database';
import { salesReadFixture } from './sales-read.fixture.js';
import { ReferenceMasterService } from '../../src/modules/reference-master/reference-master.service.js';
import { ProductSkuService } from '../../src/modules/reference-master/product-sku.service.js';
import { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';
import { PricingResolverService } from '../../src/modules/pricing/pricing-resolver.service.js';
import { DocumentNumberService } from '../../src/modules/purchasing/document-number.service.js';
import { SalesDraftRuntime } from '../../src/modules/sales/sales-draft-runtime.js';
import { SalesDraftWriteService } from '../../src/modules/sales/sales-draft-write.service.js';
import { SalesReadService } from '../../src/modules/sales/sales-read.service.js';
import { activateSalesLive } from './sales-live.fixture.js';

// options.live: business runtime (SIP-05) on the plain CI/pricing database, without LOCAL024.
export async function salesDraftFixture(db: Database, options: { live?: boolean } = {}) {
  const f = await salesReadFixture(db),
    idempotency = new IdempotencyService();
  // Semua akun, permission dan konfigurasi ini hanya dibuat setelah guard target fixture.
  for (const code of ['sales.order.create', 'sales.order.update']) {
    await sql`INSERT INTO permissions(id,code,module,action,description,sensitive) VALUES(${randomUUID()},${code},'sales.order',${code.split('.').at(-1)!},'DRAFT DEMO sintetis',false) ON CONFLICT(code) DO NOTHING`.execute(
      db,
    );
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by) SELECT ${f.company},${f.role},id,'ALLOW',${f.actor.userId} FROM permissions WHERE code=${code} ON CONFLICT DO NOTHING`.execute(
      db,
    );
  }
  for (const actor of [f.actor, f.noPermission, f.branchOnly])
    await sql`UPDATE user_sessions SET selected_branch_id=${f.branch},selected_counter_id=${f.counter},selected_warehouse_id=${f.warehouse} WHERE company_id=${f.company} AND id=${actor.sessionId}`.execute(
      db,
    );
  await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by) SELECT ${f.company},${f.role},id,'ALLOW',${f.actor.userId} FROM permissions WHERE code='master.sku.read' ON CONFLICT DO NOTHING`.execute(
    db,
  );
  await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by) SELECT ${f.company},${f.checkerRole},id,'ALLOW',${f.actor.userId} FROM permissions WHERE code='sales.order.read' ON CONFLICT DO NOTHING`.execute(
    db,
  );
  const reference = new ReferenceMasterService(db, f.audit, idempotency, f.outbox),
    products = new ProductSkuService(db, f.audit, idempotency, f.outbox);
  const unit = await reference.create('unit', f.actor, randomUUID(), {
    code: 'MTR-DEMO',
    name: 'Meter sintetis',
    dimension: 'LENGTH',
    decimal_scale: 4,
  });
  const sku = await products.createSku(f.actor, randomUUID(), f.product.id, {
    sku: 'DRAFT-MTR-DEMO',
    base_unit_id: unit.id,
  });
  // Pricing melarang backdate. Harga fixture disiapkan untuk waktu mendatang,
  // disetujui checker canonical, kemudian ditunggu sampai efektif.
  const from = new Date(Date.now() + 5000).toISOString();
  const list = await f.service.save(f.actor, randomUUID(), f.listInput({ effective_from: from }));
  const price = await f.service.save(
    f.actor,
    randomUUID(),
    f.itemInput({
      sku_id: sku.id,
      unit_id: unit.id,
      selling_price: '10.01',
      minimum_price: '9.00',
      effective_from: from,
      effective_to: null,
    }),
    undefined,
    undefined,
    list.id,
  );
  await f.policy();
  const request = await f.propose(price);
  await f.actions.record(f.checker, request.id, randomUUID(), {
    action: 'APPROVE',
    expectedVersion: 1,
  });
  const waitMs = new Date(from).getTime() - Date.now() + 20;
  if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs));
  let runtime: SalesDraftRuntime,
    activation: Awaited<ReturnType<typeof activateSalesLive>> | null = null;
  if (options.live) {
    runtime = new SalesDraftRuntime();
    activation = await activateSalesLive(f);
  } else {
    await sql`INSERT INTO document_sequences(id,company_id,branch_id,document_type,prefix_template,period_pattern,last_value,reset_policy,effective_from,created_by) VALUES(${randomUUID()},${f.company},NULL,'SALES_ORDER','DEMO-SAL-{SEQ}','NONE',0,'NONE',now(),${f.actor.userId})`.execute(
      db,
    );
    const address = process.env.PRICING_TEST_DATABASE_URL!,
      run = process.env.LOCAL024_RUN!;
    runtime = await SalesDraftRuntime.verifiedDemo(db, address, run);
  }
  const resolver = new PricingResolverService(f.service);
  const writer = new SalesDraftWriteService(
    db,
    f.service.access,
    f.audit,
    idempotency,
    f.outbox,
    resolver,
    new DocumentNumberService(f.audit),
    runtime,
  );
  const reader = new SalesReadService(db, f.service.access, runtime);
  const context = { branch_id: f.branch, counter_id: f.counter, warehouse_id: f.warehouse };
  const input = (changes: Record<string, unknown> = {}) => ({
    branch_id: f.branch,
    counter_id: f.counter,
    customer_id: null,
    fulfillment_type: 'PICKUP',
    settlement_intent: 'CASH',
    items: [{ sku_id: sku.id, unit_id: unit.id, qty: '1.0000' }],
    ...changes,
  });
  return {
    ...f,
    draftUnit: unit,
    draftSku: sku,
    price,
    list,
    writer,
    reader,
    runtime,
    activation,
    idempotency,
    context,
    draftInput: input,
  };
}
