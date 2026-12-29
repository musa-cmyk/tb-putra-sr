import { randomUUID } from 'node:crypto';
import type { Database, DatabaseSchema } from '@tbpsr/database';
import { createTestDatabase } from '@tbpsr/testing';
import { sql, type Transaction } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ActorContext } from '../../src/common/contracts.js';
import { AuditService } from '../../src/modules/audit/audit.service.js';
import { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';
import { AccessPolicyService } from '../../src/modules/identity-access/access-policy.service.js';
import { OutboxService } from '../../src/modules/outbox/outbox.service.js';
import {
  productCreateSchema,
  productUpdateSchema,
  skuCreateSchema,
  skuUpdateSchema,
} from '../../src/modules/reference-master/product-sku.controller.js';
import { ProductSkuService } from '../../src/modules/reference-master/product-sku.service.js';

const ids = {
  company: '52000000-0000-4000-8000-000000000001',
  otherCompany: '52000000-0000-4000-8000-000000000002',
  user: '52000000-0000-4000-8000-000000000003',
  otherUser: '52000000-0000-4000-8000-000000000004',
  role: '52000000-0000-4000-8000-000000000005',
  denyRole: '52000000-0000-4000-8000-000000000006',
  category: '52000000-0000-4000-8000-000000000007',
  otherCategory: '52000000-0000-4000-8000-000000000008',
  brand: '52000000-0000-4000-8000-000000000009',
  otherBrand: '52000000-0000-4000-8000-000000000010',
  unit: '52000000-0000-4000-8000-000000000011',
  otherUnit: '52000000-0000-4000-8000-000000000012',
} as const;

class FailingOutboxService extends OutboxService {
  override append(
    transaction: Transaction<DatabaseSchema>,
    input: Parameters<OutboxService['append']>[1],
  ): Promise<string> {
    void transaction;
    void input;
    return Promise.reject(new Error('injected outbox failure'));
  }
}

describe('F1-A.3 Product and SKU master', () => {
  let db: Database;
  let close: () => Promise<void>;
  let service: ProductSkuService;
  let access: AccessPolicyService;
  let productId = '';
  let skuId = '';
  const actor: ActorContext = {
    companyId: ids.company,
    userId: ids.user,
    sessionId: randomUUID(),
    securityEpoch: 1,
    requestId: randomUUID(),
  };

  beforeAll(async () => {
    ({ database: db, close } = await createTestDatabase());
    service = new ProductSkuService(
      db,
      new AuditService(),
      new IdempotencyService(),
      new OutboxService(),
    );
    access = new AccessPolicyService(db);
    await sql`INSERT INTO companies(id,code,name) VALUES
      (${ids.company},'F1A3','F1-A.3 Tenant'),
      (${ids.otherCompany},'OTHER','Other Tenant')`.execute(db);
    await sql`INSERT INTO users(id,company_id,username,account_status,active,created_by) VALUES
      (${ids.user},${ids.company},'product-admin','ACTIVE',true,${ids.user}),
      (${ids.otherUser},${ids.otherCompany},'other-admin','ACTIVE',true,${ids.otherUser})`.execute(
      db,
    );
    await sql`INSERT INTO categories(id,company_id,code,name,created_by) VALUES
      (${ids.category},${ids.company},'TOOLS','Tools',${ids.user}),
      (${ids.otherCategory},${ids.otherCompany},'TOOLS','Other Tools',${ids.otherUser})`.execute(
      db,
    );
    await sql`INSERT INTO brands(id,company_id,code,name,created_by) VALUES
      (${ids.brand},${ids.company},'PUTRA','Putra',${ids.user}),
      (${ids.otherBrand},${ids.otherCompany},'OTHER','Other Brand',${ids.otherUser})`.execute(db);
    await sql`INSERT INTO units(id,company_id,code,name,dimension,decimal_scale,created_by) VALUES
      (${ids.unit},${ids.company},'PCS','Piece','COUNT',0,${ids.user}),
      (${ids.otherUnit},${ids.otherCompany},'PCS','Piece','COUNT',0,${ids.otherUser})`.execute(db);
    await sql`INSERT INTO roles(id,company_id,code,name,created_by) VALUES
      (${ids.role},${ids.company},'PRODUCT_ADMIN','Product Admin',${ids.user}),
      (${ids.denyRole},${ids.company},'PRODUCT_DENY','Product Deny',${ids.user})`.execute(db);
    await sql`INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by)
      VALUES (${ids.company},${ids.user},${ids.role},now(),${ids.user})`.execute(db);
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
      SELECT ${ids.company},${ids.role},id,'ALLOW',${ids.user} FROM permissions
      WHERE code LIKE 'master.product.%' OR code LIKE 'master.sku.%'`.execute(db);
    await sql`INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by)
      VALUES (${ids.company},${ids.user},'COMPANY',${ids.company},'ALLOW',${ids.user})`.execute(db);
  }, 60_000);

  afterAll(async () => close());

  it('creates and normalizes a company-scoped product with valid active references', async () => {
    const created = await service.createProduct(actor, 'product-create', {
      code: '  prod-01 ',
      name: '  Cafe\u0301   Premium ',
      alias: '  Produk   Utama ',
      category_id: ids.category,
      brand_id: ids.brand,
      description: '  Deskripsi   produk ',
    });
    productId = created.id;
    expect(created).toMatchObject({
      code: 'PROD-01',
      name: 'Café Premium',
      alias: 'Produk Utama',
      description: 'Deskripsi produk',
      category_id: ids.category,
      brand_id: ids.brand,
      active: true,
      version_no: 1,
    });
    expect(
      await service.createProduct(actor, 'product-create', {
        code: '  prod-01 ',
        name: '  Cafe\u0301   Premium ',
        alias: '  Produk   Utama ',
        category_id: ids.category,
        brand_id: ids.brand,
        description: '  Deskripsi   produk ',
      }),
    ).toEqual(created);
    await expect(
      service.createProduct(actor, 'product-duplicate', {
        code: 'prod-01',
        name: 'Another product',
        category_id: ids.category,
      }),
    ).rejects.toThrow();
    await expect(service.product(ids.otherCompany, productId)).rejects.toMatchObject({
      code: 'RESOURCE_NOT_FOUND',
    });
  });

  it('rejects invalid and cross-company category/brand references and permits null brand', async () => {
    await expect(
      service.createProduct(actor, 'cross-category', {
        code: 'CROSS-CAT',
        name: 'Cross category',
        category_id: ids.otherCategory,
      }),
    ).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
    await expect(
      service.createProduct(actor, 'cross-brand', {
        code: 'CROSS-BRAND',
        name: 'Cross brand',
        category_id: ids.category,
        brand_id: ids.otherBrand,
      }),
    ).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
    const unbranded = await service.createProduct(actor, 'unbranded', {
      code: 'UNBRANDED',
      name: 'Unbranded product',
      category_id: ids.category,
      brand_id: null,
    });
    expect(unbranded.brand_id).toBeNull();
  });

  it('updates products with optimistic concurrency and explicit lifecycle commands', async () => {
    await expect(
      service.updateProduct(actor, 'product-stale', productId, 99, { name: 'Stale' }),
    ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    const updated = await service.updateProduct(actor, 'product-update', productId, 1, {
      name: '  Produk   Diperbarui ',
      brand_id: null,
    });
    expect(updated).toMatchObject({ name: 'Produk Diperbarui', brand_id: null, version_no: 2 });
    const inactive = await service.setProductActive(actor, 'product-off', productId, 2, false);
    expect(inactive).toMatchObject({ active: false, version_no: 3 });
    expect(await service.product(ids.company, productId)).toMatchObject({ active: false });
    const active = await service.setProductActive(actor, 'product-on', productId, 3, true);
    expect(active).toMatchObject({ active: true, version_no: 4, returnable: true });
    // RET-02 (Owner 2026-11-26): the "boleh diretur" flag is a versioned product field.
    const locked = await service.updateProduct(actor, 'product-no-return', productId, 4, {
      returnable: false,
    });
    expect(locked).toMatchObject({ returnable: false, version_no: 5, name: 'Produk Diperbarui' });
    expect(await service.product(ids.company, productId)).toMatchObject({ returnable: false });
    const reopened = await service.updateProduct(actor, 'product-return-again', productId, 5, {
      returnable: true,
    });
    expect(reopened).toMatchObject({ returnable: true, version_no: 6 });
    expect(productUpdateSchema.safeParse({ returnable: 'ya' }).success).toBe(false);
  });

  it('creates an SKU and its immutable factor-1 base SKU-unit atomically and idempotently', async () => {
    const created = await service.createSku(actor, 'sku-create', productId, {
      sku: '  sku-001 ',
      base_unit_id: ids.unit,
      purchase_enabled: true,
      sales_enabled: true,
    });
    skuId = created.id;
    expect(created).toMatchObject({
      sku: 'SKU-001',
      product_id: productId,
      base_unit_id: ids.unit,
      active: true,
      version_no: 1,
      base_sku_unit: {
        unit_id: ids.unit,
        conversion_to_base: '1.00000000',
        revision_no: 1,
        effective_to: null,
        active: true,
      },
    });
    const replay = await service.createSku(actor, 'sku-create', productId, {
      sku: '  sku-001 ',
      base_unit_id: ids.unit,
      purchase_enabled: true,
      sales_enabled: true,
    });
    expect(replay).toEqual(created);
    const counts = await sql<{ skus: number; units: number }>`SELECT
      (SELECT count(*)::int FROM product_skus WHERE company_id=${ids.company} AND sku='SKU-001') AS skus,
      (SELECT count(*)::int FROM sku_units WHERE company_id=${ids.company} AND sku_id=${skuId} AND unit_id=${ids.unit}) AS units`.execute(
      db,
    );
    expect(counts.rows[0]).toEqual({ skus: 1, units: 1 });
  });

  it('rejects duplicate SKU, missing/cross-company references, and absent base unit input', async () => {
    expect(skuCreateSchema.safeParse({ sku: 'NO-UNIT' }).success).toBe(false);
    // STOK-MIN-01: a plain decimal in the base unit; nothing negative, grouped or too precise.
    for (const min_stock_default of ['0', '20', '2.5', '1000.0000'])
      expect(skuUpdateSchema.safeParse({ min_stock_default }).success).toBe(true);
    for (const min_stock_default of ['-1', '1,5', '1.23456', '', 'abc', 20])
      expect(skuUpdateSchema.safeParse({ min_stock_default }).success).toBe(false);
    await expect(
      service.createSku(actor, 'sku-duplicate', productId, {
        sku: 'sku-001',
        base_unit_id: ids.unit,
      }),
    ).rejects.toThrow();
    await expect(
      service.createSku(actor, 'sku-cross-unit', productId, {
        sku: 'CROSS-UNIT',
        base_unit_id: ids.otherUnit,
      }),
    ).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
    await expect(
      service.createSku(actor, 'sku-cross-product', randomUUID(), {
        sku: 'CROSS-PRODUCT',
        base_unit_id: ids.unit,
      }),
    ).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
  });

  it('rejects base-unit changes and supports mutable SKU metadata, versions, and lifecycle', async () => {
    await expect(
      service.updateSku(actor, 'sku-rebase', skuId, 1, { base_unit_id: ids.otherUnit }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(
      service.updateSku(actor, 'sku-stale', skuId, 99, { sku: 'STALE' }),
    ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    const updated = await service.updateSku(actor, 'sku-update', skuId, 1, {
      sku: '  sku-main ',
      sales_enabled: false,
    });
    expect(updated).toMatchObject({ sku: 'SKU-MAIN', sales_enabled: false, version_no: 2 });
    const inactive = await service.setSkuActive(actor, 'sku-off', skuId, 2, false);
    expect(inactive).toMatchObject({ active: false, version_no: 3 });
    expect(await service.sku(ids.company, skuId)).toMatchObject({ active: false });
    const active = await service.setSkuActive(actor, 'sku-on', skuId, 3, true);
    expect(active).toMatchObject({ active: true, version_no: 4 });
  });

  it('does not cascade Product deactivation into SKU history', async () => {
    await service.setProductActive(actor, 'product-off-with-sku', productId, 6, false);
    expect(await service.sku(ids.company, skuId)).toMatchObject({ active: true });
    await service.setProductActive(actor, 'product-on-with-sku', productId, 7, true);
  });

  it('paginates/searches Product and nested SKU lists while retaining inactive admin reads', async () => {
    await service.createProduct(actor, 'product-second', {
      code: 'PROD-Z',
      name: 'Product Z',
      category_id: ids.category,
    });
    const first = await service.products(ids.company, { pageSize: 1 });
    const second = await service.products(ids.company, { pageSize: 20, cursor: first.next! });
    expect(first.next).not.toBeNull();
    expect(new Set([...first.items, ...second.items].map((row) => row.id)).size).toBeGreaterThan(1);
    const skus = await service.skus(ids.company, productId, { pageSize: 25, search: 'sku-main' });
    expect(skus.items.map((row) => row.id)).toContain(skuId);
  });

  it('rolls back Product/SKU/base-unit/audit/idempotency when outbox append fails', async () => {
    const failing = new ProductSkuService(
      db,
      new AuditService(),
      new IdempotencyService(),
      new FailingOutboxService(),
    );
    await expect(
      failing.createProduct(actor, 'product-rollback', {
        code: 'ROLLBACK-P',
        name: 'Rollback Product',
        category_id: ids.category,
      }),
    ).rejects.toThrow('injected outbox failure');
    await expect(
      failing.createSku(actor, 'sku-rollback', productId, {
        sku: 'ROLLBACK-SKU',
        base_unit_id: ids.unit,
      }),
    ).rejects.toThrow('injected outbox failure');
    const evidence = await sql<{
      products: number;
      skus: number;
      units: number;
      keys: number;
    }>`SELECT
      (SELECT count(*)::int FROM products WHERE company_id=${ids.company} AND code='ROLLBACK-P') AS products,
      (SELECT count(*)::int FROM product_skus WHERE company_id=${ids.company} AND sku='ROLLBACK-SKU') AS skus,
      (SELECT count(*)::int FROM sku_units u JOIN product_skus s ON s.id=u.sku_id WHERE s.company_id=${ids.company} AND s.sku='ROLLBACK-SKU') AS units,
      (SELECT count(*)::int FROM idempotency_keys WHERE company_id=${ids.company} AND key_value IN ('product-rollback','sku-rollback')) AS keys`.execute(
      db,
    );
    expect(evidence.rows[0]).toEqual({ products: 0, skus: 0, units: 0, keys: 0 });
  });

  it('records canonical Product/SKU/base-unit audit and outbox evidence', async () => {
    const evidence = await sql<{
      product_events: number;
      sku_events: number;
      unit_events: number;
      unit_audits: number;
    }>`SELECT
      (SELECT count(*)::int FROM outbox_events WHERE company_id=${ids.company} AND event_type='master.product.changed') AS product_events,
      (SELECT count(*)::int FROM outbox_events WHERE company_id=${ids.company} AND event_type='master.sku.changed') AS sku_events,
      (SELECT count(*)::int FROM outbox_events WHERE company_id=${ids.company} AND event_type='master.sku_unit.changed') AS unit_events,
      (SELECT count(*)::int FROM audit_logs WHERE company_id=${ids.company} AND action='master.sku_unit.created') AS unit_audits`.execute(
      db,
    );
    expect(evidence.rows[0]?.product_events).toBeGreaterThan(0);
    expect(evidence.rows[0]?.sku_events).toBeGreaterThan(0);
    expect(evidence.rows[0]).toMatchObject({ unit_events: 1, unit_audits: 1 });
  });

  it('uses shared permission and company scope evaluation with explicit DENY winning', async () => {
    expect(await access.hasPermission(actor, 'master.product.read')).toBe(true);
    expect(await access.hasPermission(actor, 'master.sku.create')).toBe(true);
    expect(await access.hasCompanyScope(actor)).toBe(true);
    await sql`INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by)
      VALUES (${ids.company},${ids.user},${ids.denyRole},now(),${ids.user})`.execute(db);
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
      SELECT ${ids.company},${ids.denyRole},id,'DENY',${ids.user} FROM permissions
      WHERE code IN ('master.product.read','master.sku.create')`.execute(db);
    expect(await access.hasPermission(actor, 'master.product.read')).toBe(false);
    expect(await access.hasPermission(actor, 'master.sku.create')).toBe(false);
  });

  it('rejects uncontracted pricing, stock, barcode, media, publication, and SKU-name fields', () => {
    expect(
      productCreateSchema.safeParse({
        code: 'BAD',
        name: 'Bad',
        category_id: ids.category,
        selling_price: 1,
      }).success,
    ).toBe(false);
    expect(
      skuCreateSchema.safeParse({
        sku: 'BAD',
        name: 'Not in locked schema',
        barcode: '001',
        base_unit_id: ids.unit,
        stock: 10,
      }).success,
    ).toBe(false);
  });
});
