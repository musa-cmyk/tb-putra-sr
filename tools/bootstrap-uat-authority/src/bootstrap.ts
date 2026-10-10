import { createHash, randomUUID } from 'node:crypto';
import type { Database, JsonValue } from '@tbpsr/database';
import {
  appendAuditLog,
  appendOutboxEvent,
  loadMigrationManifest,
  revokeAffectedUserSessions,
} from '@tbpsr/database';
import { sql } from 'kysely';
import { z } from 'zod';

export const F1A_UAT_PERMISSIONS = [
  'master.brand.create',
  'master.brand.deactivate',
  'master.brand.read',
  'master.brand.update',
  'master.category.create',
  'master.category.deactivate',
  'master.category.read',
  'master.category.update',
  'master.product.create',
  'master.product.deactivate',
  'master.product.read',
  'master.product.update',
  'master.sku.create',
  'master.sku.deactivate',
  'master.sku.read',
  'master.sku.update',
  'master.sku_unit.create',
  'master.sku_unit.deactivate',
  'master.sku_unit.read',
  'master.sku_unit.update',
  'master.unit.create',
  'master.unit.deactivate',
  'master.unit.read',
  'master.unit.update',
] as const;

export const F2A_UAT_PERMISSIONS = [
  'inventory.balance.read',
  'inventory.ledger.read',
  'inventory.reservation.read',
  'inventory.adjustment.read',
  'inventory.adjustment.create',
  'inventory.adjustment.post',
  'inventory.opname.read',
  'inventory.opname.create',
  'inventory.opname.count',
  'inventory.opname.review',
  'inventory.opname.post',
  'transfer.read',
  'transfer.create',
  'transfer.update',
  'transfer.request',
  'transfer.dispatch',
  'transfer.receive',
  'transfer.discrepancy.resolve',
  'transfer.complete',
  'transfer.cancel',
] as const;
export const F4_UAT_PERMISSIONS = [
  'master.supplier.read',
  'master.supplier.create',
  'master.supplier.update',
  'master.supplier.deactivate',
  'master.supplier_contact.read',
  'master.supplier_contact.create',
  'master.supplier_contact.update',
  'master.supplier_contact.deactivate',
  'master.product.read',
  'master.sku.read',
  'master.sku_unit.read',
  'master.unit.read',
  'purchase.order.read',
  'purchase.order.create',
  'purchase.order.update',
  'purchase.order.submit',
  'purchase.order.send',
  'purchase.order.close',
  'purchase.order.cancel',
  'purchase.receipt.read',
  'purchase.receipt.create',
  'purchase.receipt.post',
  'purchase.receipt.reverse',
  'purchase.receipt.non_po',
  'purchase.receipt.over_receive',
  'payable.invoice.read',
  'payable.invoice.create',
] as const;
// Owner-approved local-only provisioning boundary; never extend a locked role.
export const F4_RECEIPT_POLICY_UAT_PERMISSIONS = [
  'master.sku_receipt_policy.read',
  'master.sku_receipt_policy.create',
] as const;
export const CUSTOMER_REVIEWER_UAT_PERMISSIONS = [
  'master.customer.read',
  'master.customer_type.read',
] as const;
const resultSchema = z.object({
  company_id: z.uuid(),
  administrator_user_id: z.uuid(),
  role_id: z.uuid(),
  assignment_effective_from: z.string(),
  revoked_session_ids: z.array(z.uuid()),
  reauthentication_required: z.boolean(),
});

export interface UatAuthorityInput {
  companyCode: string;
  administratorUsername: string;
}

export async function bootstrapUatAuthority(
  db: Database,
  config: { appEnv: string; databaseUrl?: string; nodeEnv?: string },
  input: UatAuthorityInput,
  slice: 'F1A' | 'F2A' | 'F4' | 'F4_RECEIPT_POLICY' | 'CUSTOMER_REVIEWER' = 'F1A',
): Promise<z.infer<typeof resultSchema> & { replayed: boolean }> {
  if (config.appEnv !== 'development') {
    throw new Error('Local pre-UAT authority bootstrap requires APP_ENV=development');
  }
  if (slice !== 'F1A') {
    const target = new URL(config.databaseUrl ?? '');
    if (
      config.nodeEnv === 'production' ||
      !['postgres:', 'postgresql:'].includes(target.protocol) ||
      !['postgres', 'localhost', '127.0.0.1', '[::1]'].includes(target.hostname)
    )
      throw new Error('Explicit local development PostgreSQL is required');
    if (slice === 'CUSTOMER_REVIEWER' && target.pathname !== '/tbpsr')
      throw new Error('Customer reviewer authority requires the local tbpsr database');
  }
  // Closed profiles only: never accept arbitrary role/permission input from the CLI.
  const receiptPolicy = slice === 'F4_RECEIPT_POLICY';
  const customerReviewer = slice === 'CUSTOMER_REVIEWER';
  const restrictedRecipient = slice === 'F4' || receiptPolicy || customerReviewer;
  const ROLE_CODE = customerReviewer
    ? 'LOCAL_UAT_CUSTOMER_REVIEWER'
    : receiptPolicy
      ? 'LOCAL_UAT_F4_RECEIPT_POLICY'
      : slice === 'F4'
        ? 'PURCHASING_OPERATOR'
        : slice === 'F1A'
          ? 'MASTER_DATA_ADMIN'
          : 'INVENTORY_OPERATOR';
  const ROLE_NAME = customerReviewer
    ? 'Local UAT Customer Reviewer'
    : receiptPolicy
      ? 'Local UAT F4 receipt policy configuration'
      : slice === 'F4'
        ? 'Purchasing Operator'
        : slice === 'F1A'
          ? 'Master Data Administrator'
          : 'Inventory Operator';
  const SCOPE = customerReviewer
    ? 'BOOTSTRAP_UAT_CUSTOMER_REVIEWER'
    : receiptPolicy
      ? 'BOOTSTRAP_UAT_RECEIPT_POLICY_AUTHORITY'
      : slice === 'F4'
        ? 'BOOTSTRAP_UAT_PURCHASING_AUTHORITY'
        : slice === 'F1A'
          ? 'BOOTSTRAP_UAT_AUTHORITY'
          : 'BOOTSTRAP_UAT_INVENTORY_AUTHORITY';
  const KEY = customerReviewer
    ? 'customer-reviewer-authority-v1'
    : receiptPolicy
      ? 'f4-receipt-policy-authority-v1'
      : slice === 'F4'
        ? 'f4-purchasing-operator-v1'
        : slice === 'F1A'
          ? 'f1a-master-data-admin-v1'
          : 'f2a-inventory-operator-v1';
  const ACTION = customerReviewer
    ? 'bootstrap.uat_customer_reviewer.reconciled'
    : receiptPolicy
      ? 'bootstrap.uat_receipt_policy_authority.reconciled'
      : slice === 'F4'
        ? 'bootstrap.uat_purchasing_authority.reconciled'
        : slice === 'F1A'
          ? 'bootstrap.uat_authority.reconciled'
          : 'bootstrap.uat_inventory_authority.reconciled';
  const catalog: readonly string[] = customerReviewer
    ? CUSTOMER_REVIEWER_UAT_PERMISSIONS
    : receiptPolicy
      ? F4_RECEIPT_POLICY_UAT_PERMISSIONS
      : slice === 'F4'
        ? F4_UAT_PERMISSIONS
        : slice === 'F1A'
          ? F1A_UAT_PERMISSIONS
          : F2A_UAT_PERMISSIONS;
  const permissionSet = new Set(catalog);
  const requestHash = createHash('sha256')
    .update(
      JSON.stringify({
        version: 1,
        company: input.companyCode,
        administrator: input.administratorUsername,
        role: ROLE_CODE,
        name: ROLE_NAME,
        permissions: catalog,
      }),
    )
    .digest('hex');
  const manifest = customerReviewer ? await loadMigrationManifest() : [];
  if (customerReviewer && !manifest.some((migration) => migration.version === '000024'))
    throw new Error('Customer reviewer requires the canonical migration 000024 manifest');

  return db.transaction().execute(async (trx) => {
    if (customerReviewer) {
      const target = await sql<{ name: string }>`SELECT current_database() AS name`.execute(trx);
      if (target.rows[0]?.name !== 'tbpsr')
        throw new Error('Customer reviewer authority requires the local tbpsr database');
      const migrations = await sql<{ version: string; name: string; checksum: string }>`
        SELECT version,name,checksum FROM schema_migrations
        WHERE version=ANY(${manifest.map((migration) => migration.version)}::text[]) FOR SHARE
      `.execute(trx);
      if (
        manifest.some(
          (migration) =>
            !migrations.rows.some(
              (row) =>
                row.version === migration.version &&
                row.name === migration.name &&
                row.checksum === migration.checksum,
            ),
        )
      )
        throw new Error('Customer reviewer migration verification failed');
      const requiredCatalog = ['master.customer', 'master.customer_type'].flatMap((resource) =>
        ['read', 'create', 'update'].map((action) => `${resource}.${action}`),
      );
      const customerPermissions = await sql<{ id: string }>`
        SELECT id FROM permissions WHERE code=ANY(${requiredCatalog}::text[]) FOR SHARE
      `.execute(trx);
      if (customerPermissions.rows.length !== requiredCatalog.length)
        throw new Error('The six canonical Customer permissions are required');
    }
    const company = await sql<{ id: string }>`
      SELECT id FROM companies WHERE code=${input.companyCode} AND active=true
    `.execute(trx);
    const companyId = company.rows[0]?.id;
    if (!companyId) throw new Error('Approved local company was not found or is inactive');
    // Share the runtime IAM continuity lock; also serialize this one-shot job per company.
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`system-admin-continuity:${companyId}`},0))`.execute(
      trx,
    );
    const lockedCompany = await sql<{
      id: string;
    }>`SELECT id FROM companies WHERE id=${companyId} AND active=true FOR UPDATE`.execute(trx);
    if (!lockedCompany.rows[0]) throw new Error('Approved local company is inactive');
    const administrator = await sql<{ id: string }>`
      SELECT u.id FROM users u
      WHERE u.company_id=${companyId} AND u.username=${input.administratorUsername}
        AND u.active=true AND u.account_status='ACTIVE' AND u.deleted_at IS NULL
        AND EXISTS (
          SELECT 1 FROM user_roles ur JOIN roles r ON r.company_id=ur.company_id AND r.id=ur.role_id
          WHERE ur.company_id=u.company_id AND ur.user_id=u.id
            AND ur.effective_from<=statement_timestamp()
            AND (ur.effective_to IS NULL OR ur.effective_to>statement_timestamp())
            AND r.code='SYSTEM_ADMIN' AND r.system_role=true AND r.active=true AND r.deleted_at IS NULL
        )
        AND EXISTS (
          SELECT 1 FROM user_scopes s WHERE s.company_id=u.company_id
            AND s.scope_type='COMPANY' AND s.scope_id=u.company_id AND s.effect='ALLOW'
            AND (s.user_id=u.id OR s.role_id IN (
              SELECT ur.role_id FROM user_roles ur JOIN roles r ON r.company_id=ur.company_id AND r.id=ur.role_id
              WHERE ur.company_id=u.company_id AND ur.user_id=u.id
                AND ur.effective_from<=statement_timestamp()
                AND (ur.effective_to IS NULL OR ur.effective_to>statement_timestamp())
                AND r.active=true AND r.deleted_at IS NULL
            ))
        )
        AND NOT EXISTS (
          SELECT 1 FROM user_scopes s WHERE s.company_id=u.company_id AND s.scope_type='COMPANY'
            AND s.scope_id=u.company_id AND s.effect='DENY'
            AND (s.user_id=u.id OR s.role_id IN (
              SELECT ur.role_id FROM user_roles ur JOIN roles r ON r.company_id=ur.company_id AND r.id=ur.role_id
              WHERE ur.company_id=u.company_id AND ur.user_id=u.id
                AND ur.effective_from<=statement_timestamp()
                AND (ur.effective_to IS NULL OR ur.effective_to>statement_timestamp())
                AND r.active=true AND r.deleted_at IS NULL
            ))
        )
      FOR UPDATE OF u
    `.execute(trx);
    const userId = administrator.rows[0]?.id;
    if (!userId)
      throw new Error(
        'Approved local administrator requires active SYSTEM_ADMIN and existing COMPANY ALLOW without DENY',
      );
    const permissions = await sql<{ id: string }>`
      SELECT id FROM permissions WHERE code=ANY(${[...catalog]}::text[]) FOR SHARE
    `.execute(trx);
    if (permissions.rows.length !== catalog.length) {
      throw new Error('The canonical local UAT permission catalog is incomplete');
    }
    const roles = await sql<{
      id: string;
      code: string;
      name: string;
      system_role: boolean;
      active: boolean;
      deleted_at: Date | null;
    }>`
      SELECT id,code,name,system_role,active,deleted_at FROM roles
      WHERE company_id=${companyId} AND (lower(code)=lower(${ROLE_CODE}) OR lower(name)=lower(${ROLE_NAME}))
      FOR UPDATE
    `.execute(trx);
    const existingRole = roles.rows[0];
    if (
      roles.rows.length > 1 ||
      (existingRole &&
        (existingRole.code !== ROLE_CODE ||
          existingRole.name !== ROLE_NAME ||
          existingRole.system_role ||
          !existingRole.active ||
          existingRole.deleted_at))
    ) {
      throw new Error(`Conflicting ${ROLE_CODE} role identity or state`);
    }
    const roleId = existingRole?.id ?? randomUUID();
    if (restrictedRecipient) {
      const others =
        await sql`SELECT user_id FROM user_roles WHERE company_id=${companyId} AND role_id=${roleId} AND user_id<>${userId} AND (effective_to IS NULL OR effective_to>statement_timestamp())`.execute(
          trx,
        );
      if (others.rows.length)
        throw new Error(
          customerReviewer
            ? 'Customer reviewer local fixture role is assigned to another identity'
            : 'Purchasing local fixture role is assigned to another identity',
        );
    }
    const roleScopes = await sql<{
      role_id: string;
    }>`SELECT role_id FROM user_scopes WHERE company_id=${companyId} AND role_id=${roleId}`.execute(
      trx,
    );
    if (roleScopes.rows.length) throw new Error(`${ROLE_CODE} must rely on existing user scope`);
    const beforePermissions = await sql<{ code: string; effect: string }>`
      SELECT p.code,rp.effect FROM role_permissions rp JOIN permissions p ON p.id=rp.permission_id
      WHERE rp.company_id=${companyId} AND rp.role_id=${roleId} ORDER BY p.code
    `.execute(trx);
    if (
      restrictedRecipient &&
      beforePermissions.rows.some((row) => row.effect !== 'ALLOW' || !permissionSet.has(row.code))
    )
      throw new Error(
        customerReviewer
          ? 'Conflicting Customer reviewer permissions'
          : 'Conflicting Purchasing Operator permissions',
      );
    const exactPermissions =
      beforePermissions.rows.length === catalog.length &&
      beforePermissions.rows.every((row) => permissionSet.has(row.code) && row.effect === 'ALLOW');
    if (customerReviewer && existingRole && !exactPermissions)
      throw new Error('Conflicting Customer reviewer permission drift');
    const assignments = await sql<{
      effective_from: Date;
      effective_to: Date | null;
      current: boolean;
    }>`
      SELECT effective_from,effective_to,effective_from<=statement_timestamp() AS current FROM user_roles
      WHERE company_id=${companyId} AND user_id=${userId} AND role_id=${roleId}
        AND (effective_to IS NULL OR effective_to>statement_timestamp())
      FOR UPDATE
    `.execute(trx);
    if (
      assignments.rows.length > 1 ||
      assignments.rows.some((row) => !row.current || row.effective_to !== null)
    ) {
      throw new Error(`Conflicting current or future ${ROLE_CODE} assignment`);
    }
    const denied = await sql<{ code: string }>`
      SELECT p.code FROM user_roles ur JOIN roles r ON r.company_id=ur.company_id AND r.id=ur.role_id
      JOIN role_permissions rp ON rp.company_id=r.company_id AND rp.role_id=r.id
      JOIN permissions p ON p.id=rp.permission_id
      WHERE ur.company_id=${companyId} AND ur.user_id=${userId} AND ur.role_id<>${roleId}
        AND ur.effective_from<=statement_timestamp() AND (ur.effective_to IS NULL OR ur.effective_to>statement_timestamp())
        AND r.active=true AND r.deleted_at IS NULL AND rp.effect='DENY'
        AND p.code=ANY(${[...catalog]}::text[])
    `.execute(trx);
    if (denied.rows.length)
      throw new Error(
        `Existing effective ${slice === 'F1A' ? 'F1-A' : 'F2-A'} DENY conflicts with local UAT authority`,
      );
    const prior = await sql<{ request_hash: string; response_json: JsonValue | null }>`
      SELECT request_hash,response_json FROM idempotency_keys
      WHERE company_id=${companyId} AND scope=${SCOPE} AND key_value=${KEY} FOR UPDATE
    `.execute(trx);
    if (prior.rows[0]) {
      const stored = resultSchema.parse(prior.rows[0].response_json);
      if (
        prior.rows[0].request_hash !== requestHash ||
        stored.company_id !== companyId ||
        stored.administrator_user_id !== userId ||
        stored.role_id !== roleId ||
        !exactPermissions ||
        assignments.rows[0]?.effective_from.toISOString() !== stored.assignment_effective_from
      ) {
        throw new Error(
          'Local UAT authority replay conflicts with approved input or persisted authority',
        );
      }
      return { ...stored, replayed: true };
    }
    const claimId = randomUUID();
    await sql`
      INSERT INTO idempotency_keys(id,company_id,scope,key_value,request_hash,expires_at,created_by)
      VALUES (${claimId},${companyId},${SCOPE},${KEY},${requestHash},TIMESTAMPTZ 'infinity',${userId})
    `.execute(trx);
    if (!existingRole) {
      await sql`INSERT INTO roles(id,company_id,code,name,system_role,created_by,updated_by) VALUES (${roleId},${companyId},${ROLE_CODE},${ROLE_NAME},false,${userId},${userId})`.execute(
        trx,
      );
    }
    if (!exactPermissions) {
      await sql`DELETE FROM role_permissions WHERE company_id=${companyId} AND role_id=${roleId}`.execute(
        trx,
      );
      await sql`
        INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
        SELECT ${companyId},${roleId},id,'ALLOW',${userId} FROM permissions WHERE code=ANY(${[...catalog]}::text[])
      `.execute(trx);
      if (existingRole) {
        await sql`UPDATE roles SET version_no=version_no+1,updated_at=now(),updated_by=${userId} WHERE company_id=${companyId} AND id=${roleId}`.execute(
          trx,
        );
      }
    }
    let assignment = assignments.rows[0];
    if (!assignment) {
      const inserted = await sql<{
        effective_from: Date;
        effective_to: Date | null;
        current: boolean;
      }>`
        INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by)
        VALUES (${companyId},${userId},${roleId},statement_timestamp(),${userId})
        RETURNING effective_from,effective_to,true AS current
      `.execute(trx);
      assignment = inserted.rows[0]!;
    }
    const changed = !exactPermissions || !assignments.rows.length;
    const affected = await sql<{ user_id: string }>`
      SELECT DISTINCT user_id FROM user_roles WHERE company_id=${companyId} AND role_id=${roleId}
        AND effective_from<=statement_timestamp() AND (effective_to IS NULL OR effective_to>statement_timestamp())
        AND (${!exactPermissions} OR user_id=${userId}) ORDER BY user_id
    `.execute(trx);
    const revoked: string[] = [];
    const requestId = customerReviewer
      ? `bootstrap:uat-customer-reviewer:${companyId}`
      : receiptPolicy
        ? `bootstrap:uat-receipt-policy:${companyId}`
        : slice === 'F1A'
          ? `bootstrap:uat-authority:${companyId}`
          : `bootstrap:uat-inventory-authority:${companyId}`;
    if (changed) {
      // A newly assigned recipient is known to have changed authority in this
      // transaction. Revocation must not depend on a second effective-time lookup.
      const affectedUserIds = new Set(affected.rows.map((user) => user.user_id));
      if (!assignments.rows.length) affectedUserIds.add(userId);
      for (const affectedUserId of [...affectedUserIds].sort()) {
        revoked.push(
          ...(await revokeAffectedUserSessions(
            trx,
            { append: appendAuditLog },
            { append: appendOutboxEvent },
            {
              actor: { companyId, userId, requestId },
              userId: affectedUserId,
              reason: `LOCAL_PRE_UAT_${slice}_AUTHORITY_CHANGED`,
            },
          )),
        );
      }
    }
    const result = {
      company_id: companyId,
      administrator_user_id: userId,
      role_id: roleId,
      assignment_effective_from: assignment.effective_from.toISOString(),
      revoked_session_ids: revoked.sort(),
      reauthentication_required: changed,
    };
    const evidence = {
      seed_class: 'BUSINESS_UAT_SEED',
      environment: 'LOCAL_PRE_UAT',
      role_code: ROLE_CODE,
      role_name: ROLE_NAME,
      permissions: [...catalog],
      ...result,
    };
    await appendAuditLog(trx, {
      companyId,
      actorUserId: userId,
      actorType: 'USER',
      action: ACTION,
      entityType: 'uat_authority_bootstrap',
      entityId: roleId,
      requestId,
      before: {
        role_created: !existingRole,
        permissions: beforePermissions.rows,
        assignment_present: assignments.rows.length === 1,
      },
      after: evidence,
    });
    await appendOutboxEvent(trx, {
      companyId,
      aggregateType: 'uat_authority_bootstrap',
      aggregateId: roleId,
      eventType: ACTION,
      requestId,
      payload: evidence,
    });
    await sql`
      UPDATE idempotency_keys SET resource_type='uat_authority_bootstrap',resource_id=${roleId},response_code=200,
        response_json=${JSON.stringify(result)}::jsonb,version_no=version_no+1,updated_at=now(),updated_by=${userId}
      WHERE id=${claimId}
    `.execute(trx);
    return { ...result, replayed: false };
  });
}
