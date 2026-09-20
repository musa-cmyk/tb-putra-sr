import { randomUUID } from 'node:crypto';
import type { Database, DatabaseSchema } from '@tbpsr/database';
import { createTestDatabase } from '@tbpsr/testing';
import { sql, type Transaction } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ActorContext } from '../../src/common/contracts.js';
import {
  categoryCreateSchema,
  referencePageSchema,
  unitCreateSchema,
} from '../../src/modules/reference-master/reference-master.controller.js';
import { ReferenceMasterService } from '../../src/modules/reference-master/reference-master.service.js';
import { AuditService } from '../../src/modules/audit/audit.service.js';
import { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';
import { AccessPolicyService } from '../../src/modules/identity-access/access-policy.service.js';
import { OutboxService } from '../../src/modules/outbox/outbox.service.js';

const companyId = '51000000-0000-4000-8000-000000000001';
const otherCompanyId = '51000000-0000-4000-8000-000000000002';
const userId = '51000000-0000-4000-8000-000000000003';
const roleId = '51000000-0000-4000-8000-000000000004';
const denyRoleId = '51000000-0000-4000-8000-000000000005';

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

describe('F1-A.2 company-scoped reference masters', () => {
  let db: Database;
  let close: () => Promise<void>;
  let service: ReferenceMasterService;
  let access: AccessPolicyService;
  const actor: ActorContext = {
    companyId,
    userId,
    sessionId: randomUUID(),
    securityEpoch: 1,
    requestId: randomUUID(),
  };

  beforeAll(async () => {
    ({ database: db, close } = await createTestDatabase());
    service = new ReferenceMasterService(
      db,
      new AuditService(),
      new IdempotencyService(),
      new OutboxService(),
    );
    access = new AccessPolicyService(db);
    await sql`INSERT INTO companies(id,code,name) VALUES
      (${companyId},'REF','Reference Tenant'),(${otherCompanyId},'OTH','Other Tenant')`.execute(db);
    await sql`INSERT INTO users(id,company_id,username,account_status,active,created_by) VALUES
      (${userId},${companyId},'reference-admin','ACTIVE',true,${userId})`.execute(db);
    await sql`INSERT INTO roles(id,company_id,code,name,created_by) VALUES
      (${roleId},${companyId},'REFERENCE_ADMIN','Reference Admin',${userId}),
      (${denyRoleId},${companyId},'REFERENCE_DENY','Reference Deny',${userId})`.execute(db);
    await sql`INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by)
      VALUES (${companyId},${userId},${roleId},now(),${userId})`.execute(db);
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
      SELECT ${companyId},${roleId},id,'ALLOW',${userId} FROM permissions WHERE code LIKE 'master.%'`.execute(
      db,
    );
    await sql`INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by)
      VALUES (${companyId},${userId},'COMPANY',${companyId},'ALLOW',${userId})`.execute(db);
  }, 60_000);

  afterAll(async () => close());

  it('creates, normalizes, updates, pages, and lifecycle-manages categories atomically', async () => {
    const created = await service.create('category', actor, 'category-create', {
      code: '  cat-a ',
      name: '  Baha\u0301n   Bangunan  ',
      parent_id: null,
    });
    expect(created).toMatchObject({
      code: 'CAT-A',
      name: 'Bahán Bangunan',
      active: true,
      version_no: 1,
    });
    expect(
      await service.create('category', actor, 'category-create', {
        code: '  cat-a ',
        name: '  Baha\u0301n   Bangunan  ',
        parent_id: null,
      }),
    ).toEqual(created);
    await expect(
      service.create('category', actor, 'category-duplicate-code', {
        code: 'cat-a',
        name: 'Different',
        parent_id: null,
      }),
    ).rejects.toThrow();
    await expect(
      service.create('category', actor, 'category-duplicate-name', {
        code: 'CAT-B',
        name: 'Bahán Bangunan',
        parent_id: null,
      }),
    ).rejects.toThrow();
    await expect(service.detail('category', otherCompanyId, created.id)).rejects.toMatchObject({
      code: 'RESOURCE_NOT_FOUND',
    });
    await expect(
      service.update('category', actor, 'category-stale', created.id, 99, { name: 'Stale' }),
    ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    const updated = await service.update('category', actor, 'category-update', created.id, 1, {
      name: '  Material   Utama ',
    });
    expect(updated).toMatchObject({ name: 'Material Utama', version_no: 2 });
    const deactivated = await service.setActive(
      'category',
      actor,
      'category-off',
      created.id,
      2,
      false,
    );
    expect(deactivated).toMatchObject({ active: false, version_no: 3 });
    expect(await service.detail('category', companyId, created.id)).toMatchObject({
      active: false,
    });
    const activated = await service.setActive(
      'category',
      actor,
      'category-on',
      created.id,
      3,
      true,
    );
    expect(activated).toMatchObject({ active: true, version_no: 4 });
    await service.create('category', actor, 'category-second', { code: 'CAT-Z', name: 'Zeta' });
    const first = await service.list('category', companyId, { pageSize: 1 });
    const second = await service.list('category', companyId, { pageSize: 10, cursor: first.next! });
    expect(first.next).not.toBeNull();
    expect(new Set([...first.items, ...second.items].map((row) => row.id)).size).toBe(2);
  });

  it('creates and manages brands with canonical uniqueness and inactive search visibility', async () => {
    const created = await service.create('brand', actor, 'brand-create', {
      code: '  abc ',
      name: '  Merek   Utama ',
      description: '  Deskripsi  ',
    });
    expect(created).toMatchObject({ code: 'ABC', name: 'Merek Utama', description: 'Deskripsi' });
    const updated = await service.update('brand', actor, 'brand-update', created.id, 1, {
      description: null,
    });
    expect(updated).toMatchObject({ description: null, version_no: 2 });
    await expect(
      service.update('brand', actor, 'brand-stale', created.id, 1, { name: 'Old' }),
    ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    const inactive = await service.setActive('brand', actor, 'brand-off', created.id, 2, false);
    expect(inactive.active).toBe(false);
    const result = await service.list('brand', companyId, {
      pageSize: 25,
      search: 'merek',
      active: false,
    });
    expect(result.items.map((row) => row.id)).toContain(created.id);
    await service.setActive('brand', actor, 'brand-on', created.id, 3, true);
  });

  it('accepts only unit decimal scales 0 through 4 and supports canonical mutations', async () => {
    expect(
      unitCreateSchema.safeParse({
        code: 'EA',
        name: 'Each',
        dimension: 'COUNT',
        decimal_scale: -1,
      }).success,
    ).toBe(false);
    expect(
      unitCreateSchema.safeParse({ code: 'EA', name: 'Each', dimension: 'COUNT', decimal_scale: 5 })
        .success,
    ).toBe(false);
    const zero = await service.create('unit', actor, 'unit-zero', {
      code: ' pcs ',
      name: '  Piece ',
      dimension: ' COUNT ',
      decimal_scale: 0,
    });
    const four = await service.create('unit', actor, 'unit-four', {
      code: ' kg ',
      name: ' Kilogram ',
      dimension: ' MASS ',
      decimal_scale: 4,
    });
    expect(zero).toMatchObject({
      code: 'PCS',
      name: 'Piece',
      dimension: 'COUNT',
      decimal_scale: 0,
    });
    expect(four).toMatchObject({ code: 'KG', decimal_scale: 4 });
    const updated = await service.update('unit', actor, 'unit-update', zero.id, 1, {
      decimal_scale: 2,
    });
    expect(updated).toMatchObject({ decimal_scale: 2, version_no: 2 });
    await service.setActive('unit', actor, 'unit-off', zero.id, 2, false);
    await service.setActive('unit', actor, 'unit-on', zero.id, 3, true);
  });

  it('enforces ALLOW plus explicit DENY-wins through the shared F0-A policy service', async () => {
    expect(await access.hasPermission(actor, 'master.category.read')).toBe(true);
    expect(await access.hasCompanyScope(actor)).toBe(true);
    await sql`INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by)
      VALUES (${companyId},${userId},${denyRoleId},now(),${userId})`.execute(db);
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
      SELECT ${companyId},${denyRoleId},id,'DENY',${userId} FROM permissions WHERE code='master.category.read'`.execute(
      db,
    );
    expect(await access.hasPermission(actor, 'master.category.read')).toBe(false);
  });

  it('writes one atomic audit, outbox, and idempotency record per canonical mutation', async () => {
    const evidence = await sql<{ audits: number; events: number; keys: number }>`SELECT
      (SELECT count(*)::int FROM audit_logs WHERE company_id=${companyId} AND action LIKE 'master.%') AS audits,
      (SELECT count(*)::int FROM outbox_events WHERE company_id=${companyId} AND event_type IN ('master.category.changed','master.brand.changed','master.unit.changed')) AS events,
      (SELECT count(*)::int FROM idempotency_keys WHERE company_id=${companyId} AND scope LIKE 'master.%' AND response_code IS NOT NULL) AS keys`.execute(
      db,
    );
    expect(evidence.rows[0]?.audits).toBeGreaterThan(0);
    expect(evidence.rows[0]?.events).toBe(evidence.rows[0]?.audits);
    expect(evidence.rows[0]?.keys).toBeGreaterThanOrEqual(evidence.rows[0]?.audits ?? 0);
  });

  it('rolls back the canonical write, audit, and idempotency claim when outbox append fails', async () => {
    const failing = new ReferenceMasterService(
      db,
      new AuditService(),
      new IdempotencyService(),
      new FailingOutboxService(),
    );
    await expect(
      failing.create('brand', actor, 'brand-rollback', {
        code: 'ROLLBACK',
        name: 'Rollback evidence',
      }),
    ).rejects.toThrow('injected outbox failure');
    const evidence = await sql<{ brands: number; audits: number; keys: number }>`SELECT
      (SELECT count(*)::int FROM brands WHERE company_id=${companyId} AND code='ROLLBACK') AS brands,
      (SELECT count(*)::int FROM audit_logs WHERE company_id=${companyId} AND action='master.brand.created' AND after_json->>'code'='ROLLBACK') AS audits,
      (SELECT count(*)::int FROM idempotency_keys WHERE company_id=${companyId} AND key_value='brand-rollback') AS keys`.execute(
      db,
    );
    expect(evidence.rows[0]).toEqual({ brands: 0, audits: 0, keys: 0 });
  });

  it('rejects malformed input, unknown fields, invalid cursors, and conflicting idempotency bodies', async () => {
    expect(categoryCreateSchema.safeParse({ code: '', name: 'Name' }).success).toBe(false);
    expect(categoryCreateSchema.safeParse({ code: 'X', name: 'Name', symbol: 'bad' }).success).toBe(
      false,
    );
    expect(referencePageSchema.safeParse({ page_size: 0 }).success).toBe(false);
    expect(() =>
      service.list('category', companyId, { pageSize: 25, cursor: 'not-a-cursor' }),
    ).toThrowError(expect.objectContaining({ code: 'VALIDATION_FAILED' }));
    await expect(
      service.create('brand', actor, 'brand-create', { code: 'DIFFERENT', name: 'Different' }),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
  });
});
