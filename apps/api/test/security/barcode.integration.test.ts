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
import { barcodeAssignmentSchema } from '../../src/modules/reference-master/barcode.controller.js';
import { BarcodeService } from '../../src/modules/reference-master/barcode.service.js';

const ids = {
  company: '55000000-0000-4000-8000-000000000001',
  otherCompany: '55000000-0000-4000-8000-000000000002',
  user: '55000000-0000-4000-8000-000000000003',
  otherUser: '55000000-0000-4000-8000-000000000004',
  role: '55000000-0000-4000-8000-000000000005',
  denyRole: '55000000-0000-4000-8000-000000000006',
  category: '55000000-0000-4000-8000-000000000007',
  otherCategory: '55000000-0000-4000-8000-000000000008',
  unit: '55000000-0000-4000-8000-000000000009',
  otherUnit: '55000000-0000-4000-8000-000000000010',
  product: '55000000-0000-4000-8000-000000000011',
  otherProduct: '55000000-0000-4000-8000-000000000012',
  sku: '55000000-0000-4000-8000-000000000013',
  skuSecond: '55000000-0000-4000-8000-000000000014',
  skuRollback: '55000000-0000-4000-8000-000000000015',
  otherSku: '55000000-0000-4000-8000-000000000016',
  skuUnit: '55000000-0000-4000-8000-000000000017',
  skuUnitSecond: '55000000-0000-4000-8000-000000000018',
  skuUnitRollback: '55000000-0000-4000-8000-000000000019',
  otherSkuUnit: '55000000-0000-4000-8000-000000000020',
} as const;

class FailingOutboxService extends OutboxService {
  override append(
    transaction: Transaction<DatabaseSchema>,
    input: Parameters<OutboxService['append']>[1],
  ): Promise<string> {
    void transaction;
    void input;
    return Promise.reject(new Error('injected barcode outbox failure'));
  }
}

class FailingAuditService extends AuditService {
  override append(
    transaction: Transaction<DatabaseSchema>,
    input: Parameters<AuditService['append']>[1],
  ): Promise<string> {
    void transaction;
    void input;
    return Promise.reject(new Error('injected barcode audit failure'));
  }
}

describe('F1-A.5 permanent barcode registry', () => {
  let db: Database;
  let close: () => Promise<void>;
  let service: BarcodeService;
  let access: AccessPolicyService;
  const actor: ActorContext = {
    companyId: ids.company,
    userId: ids.user,
    sessionId: randomUUID(),
    securityEpoch: 1,
    requestId: randomUUID(),
  };

  async function insertSkuWithBase(input: {
    companyId: string;
    userId: string;
    productId: string;
    unitId: string;
    skuId: string;
    skuUnitId: string;
    code: string;
  }): Promise<void> {
    await db.transaction().execute(async (transaction) => {
      await sql`INSERT INTO product_skus(id,company_id,product_id,sku,base_unit_id,created_by)
        VALUES (${input.skuId},${input.companyId},${input.productId},${input.code},${input.unitId},${input.userId})`.execute(
        transaction,
      );
      await sql`INSERT INTO sku_units(
        id,company_id,sku_id,unit_id,conversion_to_base,effective_from,created_by
      ) VALUES (
        ${input.skuUnitId},${input.companyId},${input.skuId},${input.unitId},1.00000000,
        '2026-01-01T00:00:00Z',${input.userId}
      )`.execute(transaction);
    });
  }

  beforeAll(async () => {
    ({ database: db, close } = await createTestDatabase());
    service = new BarcodeService(
      db,
      new AuditService(),
      new IdempotencyService(),
      new OutboxService(),
    );
    access = new AccessPolicyService(db);
    await sql`INSERT INTO companies(id,code,name) VALUES
      (${ids.company},'F1A5','F1-A.5 Tenant'),
      (${ids.otherCompany},'F1A5-B','Other Tenant')`.execute(db);
    await sql`INSERT INTO users(id,company_id,username,account_status,active,created_by) VALUES
      (${ids.user},${ids.company},'barcode-admin','ACTIVE',true,${ids.user}),
      (${ids.otherUser},${ids.otherCompany},'other-barcode-admin','ACTIVE',true,${ids.otherUser})`.execute(
      db,
    );
    await sql`INSERT INTO categories(id,company_id,code,name,created_by) VALUES
      (${ids.category},${ids.company},'BARCODE','Barcode',${ids.user}),
      (${ids.otherCategory},${ids.otherCompany},'BARCODE','Barcode',${ids.otherUser})`.execute(db);
    await sql`INSERT INTO units(id,company_id,code,name,dimension,decimal_scale,created_by) VALUES
      (${ids.unit},${ids.company},'PCS','Piece','COUNT',0,${ids.user}),
      (${ids.otherUnit},${ids.otherCompany},'PCS','Piece','COUNT',0,${ids.otherUser})`.execute(db);
    await sql`INSERT INTO products(id,company_id,code,name,category_id,created_by) VALUES
      (${ids.product},${ids.company},'BARCODE-P','Barcode Product',${ids.category},${ids.user}),
      (${ids.otherProduct},${ids.otherCompany},'BARCODE-P','Barcode Product',${ids.otherCategory},${ids.otherUser})`.execute(
      db,
    );
    for (const fixture of [
      {
        companyId: ids.company,
        userId: ids.user,
        productId: ids.product,
        unitId: ids.unit,
        skuId: ids.sku,
        skuUnitId: ids.skuUnit,
        code: 'BARCODE-1',
      },
      {
        companyId: ids.company,
        userId: ids.user,
        productId: ids.product,
        unitId: ids.unit,
        skuId: ids.skuSecond,
        skuUnitId: ids.skuUnitSecond,
        code: 'BARCODE-2',
      },
      {
        companyId: ids.company,
        userId: ids.user,
        productId: ids.product,
        unitId: ids.unit,
        skuId: ids.skuRollback,
        skuUnitId: ids.skuUnitRollback,
        code: 'BARCODE-ROLLBACK',
      },
      {
        companyId: ids.otherCompany,
        userId: ids.otherUser,
        productId: ids.otherProduct,
        unitId: ids.otherUnit,
        skuId: ids.otherSku,
        skuUnitId: ids.otherSkuUnit,
        code: 'BARCODE-OTHER',
      },
    ]) {
      await insertSkuWithBase(fixture);
    }
    await sql`INSERT INTO roles(id,company_id,code,name,created_by) VALUES
      (${ids.role},${ids.company},'BARCODE_ADMIN','Barcode Admin',${ids.user}),
      (${ids.denyRole},${ids.company},'BARCODE_DENY','Barcode Deny',${ids.user})`.execute(db);
    await sql`INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by)
      VALUES (${ids.company},${ids.user},${ids.role},now(),${ids.user})`.execute(db);
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
      SELECT ${ids.company},${ids.role},id,'ALLOW',${ids.user} FROM permissions
      WHERE code IN ('master.sku.read','master.sku.update','master.sku_unit.update')`.execute(db);
    await sql`INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by)
      VALUES (${ids.company},${ids.user},'COMPANY',${ids.company},'ALLOW',${ids.user})`.execute(db);
  }, 60_000);

  afterAll(async () => close());

  it('trims outer whitespace while preserving leading zeroes and exact internal characters', async () => {
    const result = await service.assignSku(actor, 'barcode-sku', ids.sku, '  001 23-a  ', 1);
    expect(result).toMatchObject({
      barcode: '001 23-a',
      target_type: 'SKU',
      target_id: ids.sku,
      target_version_no: 2,
      association_state: 'CURRENT',
    });
    expect(await service.lookup(ids.company, '  001 23-a ')).toEqual(result);
    expect(
      barcodeAssignmentSchema.parse({ barcode: '  00001 ', expected_version: 1 }).barcode,
    ).toBe('00001');
  });

  it('assigns a barcode to an effective SKU-unit exactly once', async () => {
    const result = await service.assignSkuUnit(
      actor,
      'barcode-unit',
      ids.skuUnitSecond,
      '00000042',
      1,
    );
    expect(result).toMatchObject({
      barcode: '00000042',
      target_type: 'SKU_UNIT',
      target_id: ids.skuUnitSecond,
      target_version_no: 2,
      association_state: 'CURRENT',
    });
    const persisted = await sql<{ barcode: string; claims: number }>`SELECT su.barcode,
      (SELECT count(*)::int FROM barcode_registry registry
       WHERE registry.company_id=${ids.company} AND registry.barcode='00000042') AS claims
      FROM sku_units su WHERE su.company_id=${ids.company} AND su.id=${ids.skuUnitSecond}`.execute(
      db,
    );
    expect(persisted.rows[0]).toEqual({ barcode: '00000042', claims: 1 });
  });

  it('enforces one company-wide namespace across SKU and SKU-unit targets', async () => {
    await expect(
      service.assignSku(actor, 'barcode-duplicate-sku', ids.skuSecond, '001 23-a', 1),
    ).rejects.toMatchObject({ code: 'DUPLICATE_BUSINESS_KEY' });
    await expect(
      service.assignSkuUnit(actor, 'barcode-duplicate-unit', ids.skuUnit, '00000042', 1),
    ).rejects.toMatchObject({ code: 'DUPLICATE_BUSINESS_KEY' });
    await expect(
      service.assignSku(actor, 'barcode-duplicate-cross-type', ids.skuSecond, '00000042', 1),
    ).rejects.toMatchObject({ code: 'DUPLICATE_BUSINESS_KEY' });
    const otherActor = { ...actor, companyId: ids.otherCompany, userId: ids.otherUser };
    const other = await service.assignSku(
      otherActor,
      'barcode-other-company',
      ids.otherSku,
      '00000042',
      1,
    );
    expect(other).toMatchObject({ company_id: ids.otherCompany, barcode: '00000042' });
  });

  it('keeps the permanent claim and rejects replacement, removal, and reuse', async () => {
    await expect(
      service.assignSku(actor, 'barcode-replace', ids.sku, 'NEW-BARCODE', 2),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    await expect(
      sql`UPDATE product_skus SET barcode=NULL,version_no=version_no+1,updated_at=now(),updated_by=${ids.user}
        WHERE company_id=${ids.company} AND id=${ids.sku}`.execute(db),
    ).rejects.toThrow();
    const registry = await sql<{
      count: number;
    }>`SELECT count(*)::int AS count FROM barcode_registry
      WHERE company_id=${ids.company} AND barcode='001 23-a'`.execute(db);
    expect(registry.rows[0]?.count).toBe(1);
  });

  it('replays identically and rejects a changed request under the same idempotency key', async () => {
    const replay = await service.assignSkuUnit(
      actor,
      'barcode-unit',
      ids.skuUnitSecond,
      '00000042',
      1,
    );
    expect(typeof replay.registry_id).toBe('string');
    expect(replay.barcode).toBe('00000042');
    await expect(
      service.assignSkuUnit(actor, 'barcode-unit', ids.skuUnitSecond, 'DIFFERENT', 1),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    const evidence = await sql<{ claims: number; audits: number; events: number }>`SELECT
      (SELECT count(*)::int FROM barcode_registry WHERE company_id=${ids.company} AND barcode='00000042') AS claims,
      (SELECT count(*)::int FROM audit_logs WHERE company_id=${ids.company}
        AND action='master.sku_unit.barcode_assigned' AND entity_id=${ids.skuUnitSecond}) AS audits,
      (SELECT count(*)::int FROM outbox_events WHERE company_id=${ids.company}
        AND event_type='master.sku_unit.changed' AND aggregate_id=${ids.skuUnitSecond}) AS events`.execute(
      db,
    );
    expect(evidence.rows[0]).toEqual({ claims: 1, audits: 1, events: 1 });
  });

  it('fails closed for stale, cross-company, inactive, and invalid targets', async () => {
    await expect(
      service.assignSku(actor, 'barcode-stale', ids.skuSecond, 'STALE', 99),
    ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    await expect(
      service.assignSku(actor, 'barcode-cross-company', ids.otherSku, 'CROSS', 2),
    ).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
    await expect(
      service.assignSkuUnit(actor, 'barcode-unit-cross-company', ids.otherSkuUnit, 'CROSS-UNIT', 1),
    ).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
    await expect(
      service.assignSku(actor, 'barcode-missing', randomUUID(), 'MISSING', 1),
    ).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
    await sql`UPDATE product_skus SET active=false,version_no=version_no+1,updated_at=now(),updated_by=${ids.user}
      WHERE company_id=${ids.company} AND id=${ids.skuSecond}`.execute(db);
    await expect(
      service.assignSku(actor, 'barcode-inactive', ids.skuSecond, 'INACTIVE', 2),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    await sql`UPDATE product_skus SET active=false,version_no=version_no+1,updated_at=now(),updated_by=${ids.user}
      WHERE company_id=${ids.company} AND id=${ids.skuRollback}`.execute(db);
    await expect(
      service.assignSkuUnit(
        actor,
        'barcode-unit-inactive-owner',
        ids.skuUnitRollback,
        'INACTIVE-UNIT',
        1,
      ),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    await sql`UPDATE product_skus SET active=true,version_no=version_no+1,updated_at=now(),updated_by=${ids.user}
      WHERE company_id=${ids.company} AND id=${ids.skuRollback}`.execute(db);
  });

  it('rolls back target, claim, audit, outbox, and idempotency when evidence fails', async () => {
    const failingAudit = new BarcodeService(
      db,
      new FailingAuditService(),
      new IdempotencyService(),
      new OutboxService(),
    );
    await expect(
      failingAudit.assignSku(actor, 'barcode-audit-rollback', ids.skuRollback, 'AUDIT-ROLLBACK', 3),
    ).rejects.toThrow('injected barcode audit failure');
    const failing = new BarcodeService(
      db,
      new AuditService(),
      new IdempotencyService(),
      new FailingOutboxService(),
    );
    await expect(
      failing.assignSkuUnit(actor, 'barcode-rollback', ids.skuUnitRollback, 'ROLLBACK', 1),
    ).rejects.toThrow('injected barcode outbox failure');
    const evidence = await sql<{
      sku_barcode: string | null;
      unit_barcode: string | null;
      claims: number;
      audits: number;
      keys: number;
    }>`SELECT
      sku.barcode AS sku_barcode,su.barcode AS unit_barcode,
      (SELECT count(*)::int FROM barcode_registry WHERE company_id=${ids.company}
        AND barcode IN ('ROLLBACK','AUDIT-ROLLBACK')) AS claims,
      (SELECT count(*)::int FROM audit_logs WHERE company_id=${ids.company}
        AND entity_id=${ids.skuUnitRollback} AND action='master.sku_unit.barcode_assigned') AS audits,
      (SELECT count(*)::int FROM idempotency_keys WHERE company_id=${ids.company}
        AND key_value IN ('barcode-rollback','barcode-audit-rollback')) AS keys
      FROM sku_units su JOIN product_skus sku ON sku.company_id=su.company_id
        AND sku.id=${ids.skuRollback}
      WHERE su.company_id=${ids.company} AND su.id=${ids.skuUnitRollback}`.execute(db);
    expect(evidence.rows[0]).toEqual({
      sku_barcode: null,
      unit_barcode: null,
      claims: 0,
      audits: 0,
      keys: 0,
    });
  });

  it('uses existing SKU permissions and explicit DENY wins without a new permission family', async () => {
    expect(await access.hasPermission(actor, 'master.sku.read')).toBe(true);
    expect(await access.hasPermission(actor, 'master.sku.update')).toBe(true);
    expect(await access.hasPermission(actor, 'master.sku_unit.update')).toBe(true);
    await sql`INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by)
      VALUES (${ids.company},${ids.user},${ids.denyRole},now(),${ids.user})`.execute(db);
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
      SELECT ${ids.company},${ids.denyRole},id,'DENY',${ids.user} FROM permissions
      WHERE code IN ('master.sku.read','master.sku.update','master.sku_unit.update')`.execute(db);
    expect(await access.hasPermission(actor, 'master.sku.read')).toBe(false);
    expect(await access.hasPermission(actor, 'master.sku.update')).toBe(false);
    expect(await access.hasPermission(actor, 'master.sku_unit.update')).toBe(false);
  });
});
