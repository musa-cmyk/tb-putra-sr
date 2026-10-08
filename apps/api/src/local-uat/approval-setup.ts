import { randomUUID } from 'node:crypto';
import type { Database, JsonValue } from '@tbpsr/database';
import { sql } from 'kysely';
import { z } from 'zod';
import type { ActorContext } from '../common/contracts.js';
import { AuditService } from '../modules/audit/audit.service.js';
import { IdempotencyService } from '../modules/idempotency/idempotency.service.js';
import { AccessPolicyService } from '../modules/identity-access/access-policy.service.js';
import { MasterAdminService } from '../modules/identity-access/master-admin.service.js';
import { OutboxService } from '../modules/outbox/outbox.service.js';

export const UAT_CONVERSION_ACTIONS = [
  'master.sku_unit.create_alternate',
  'master.sku_unit.supersede',
  'master.sku_unit.deactivate',
] as const;
export const UAT_INVENTORY_ACTIONS = [
  'inventory.adjustment.post',
  'inventory.opname.post',
  'inventory.transfer.approve',
  'inventory.transfer.discrepancy.resolve',
] as const;
export const UAT_PURCHASING_ACTIONS = [
  'purchase.order.approve',
  'purchase.receipt.non_po',
  'purchase.receipt.over_receive',
  'purchase.receipt.reverse',
] as const;
const storedSchema = z.object({
  company_id: z.uuid(),
  checker_user_id: z.uuid(),
  checker_role_id: z.uuid(),
  policy_ids: z.array(z.uuid()).min(1),
  custody_location_ids: z.array(z.uuid()).length(2).optional(),
  fingerprint: z.string(),
});

export function assertLocalApprovalSetup(
  appEnv: string | undefined,
  databaseUrl: string,
  nodeEnv?: string,
) {
  const url = new URL(databaseUrl);
  if (
    appEnv !== 'development' ||
    nodeEnv === 'production' ||
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    !['postgres', 'localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  )
    throw new Error('Approval setup requires explicit local development PostgreSQL');
}

export async function setupUatApprovalPolicies(
  db: Database,
  config: { appEnv: string; databaseUrl: string; nodeEnv?: string },
  actor: ActorContext,
  checkerUsername: string,
  services = {
    audit: new AuditService(),
    idempotency: new IdempotencyService(),
    outbox: new OutboxService(),
  },
  slice: 'F1A' | 'F2A' | 'F4' = 'F1A',
) {
  assertLocalApprovalSetup(config.appEnv, config.databaseUrl, config.nodeEnv);
  const actions: readonly string[] =
    slice === 'F4'
      ? UAT_PURCHASING_ACTIONS
      : slice === 'F1A'
        ? UAT_CONVERSION_ACTIONS
        : UAT_INVENTORY_ACTIONS;
  const module = slice === 'F4' ? 'purchasing' : slice === 'F1A' ? 'master' : 'inventory';
  const scope =
    slice === 'F4'
      ? 'LOCAL_UAT_PURCHASING_APPROVAL_SETUP'
      : slice === 'F1A'
        ? 'LOCAL_UAT_APPROVAL_SETUP'
        : 'LOCAL_UAT_INVENTORY_APPROVAL_SETUP';
  const key =
    slice === 'F4'
      ? 'f4-purchasing-policies-v1'
      : slice === 'F1A'
        ? 'f1a-conversion-policies-v1'
        : 'f2a-inventory-policies-v1';
  const eventType =
    slice === 'F4'
      ? 'uat.purchasing_approval_setup.completed'
      : slice === 'F1A'
        ? 'uat.approval_setup.completed'
        : 'uat.inventory_approval_setup.completed';
  return db.transaction().execute(async (trx) => {
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`system-admin-continuity:${actor.companyId}`},0))`.execute(
      trx,
    );
    const company =
      await sql`SELECT id FROM companies WHERE id=${actor.companyId} AND active=true FOR UPDATE`.execute(
        trx,
      );
    if (!company.rows.length) throw new Error('Active approved company is required');
    const access = new AccessPolicyService(db);
    const identity =
      await sql`SELECT 1 FROM users u JOIN user_sessions s ON s.user_id=u.id AND s.company_id=u.company_id
      WHERE u.id=${actor.userId} AND u.company_id=${actor.companyId} AND u.active=true AND u.account_status='ACTIVE' AND u.deleted_at IS NULL
      AND s.id=${actor.sessionId} AND s.status='ACTIVE' AND s.security_epoch=${actor.securityEpoch}
      AND s.idle_expires_at>statement_timestamp() AND s.absolute_expires_at>statement_timestamp()
      AND EXISTS(SELECT 1 FROM user_roles ur JOIN roles r ON r.id=ur.role_id AND r.company_id=ur.company_id
        WHERE ur.user_id=u.id AND ur.company_id=u.company_id AND ur.effective_from<=statement_timestamp() AND (ur.effective_to IS NULL OR ur.effective_to>statement_timestamp())
        AND r.code='SYSTEM_ADMIN' AND r.system_role=true AND r.active=true AND r.deleted_at IS NULL)`.execute(
        trx,
      );
    if (
      !identity.rows.length ||
      !(await access.hasCompanyScope(actor, trx)) ||
      !(await access.hasPermission(actor, 'admin.approval_policy.create', trx)) ||
      !(await access.hasPermission(actor, 'admin.approval_policy.read', trx))
    )
      throw new Error(
        'Current administrative identity, session, permission and company scope are required',
      );
    const checker = await sql<{
      user_id: string;
      role_id: string;
    }>`SELECT u.id AS user_id,r.id AS role_id FROM users u
      JOIN user_roles ur ON ur.user_id=u.id AND ur.company_id=u.company_id JOIN roles r ON r.id=ur.role_id AND r.company_id=ur.company_id
      WHERE u.company_id=${actor.companyId} AND u.username=${checkerUsername} AND u.id<>${actor.userId}
      AND u.active=true AND u.account_status='ACTIVE' AND u.password_hash IS NOT NULL AND u.deleted_at IS NULL
      AND ur.effective_from<=statement_timestamp() AND ur.effective_to IS NULL AND r.code='CONVERSION_CHECKER' AND r.name='Conversion Checker'
      AND r.active=true AND r.system_role=false AND r.deleted_at IS NULL FOR SHARE OF u,r,ur`.execute(
      trx,
    );
    const target = checker.rows[0];
    if (!target || checker.rows.length !== 1)
      throw new Error('Independent active CONVERSION_CHECKER is required');
    const otherAuthority = await sql`SELECT 1 FROM user_roles WHERE company_id=${actor.companyId}
      AND (effective_to IS NULL OR effective_to>statement_timestamp())
      AND ((user_id=${target.user_id} AND role_id<>${target.role_id}) OR (role_id=${target.role_id} AND user_id<>${target.user_id}))`.execute(
      trx,
    );
    const checkerScopes = await sql<{
      user_id: string | null;
      role_id: string | null;
      scope_type: string;
      scope_id: string;
      effect: string;
    }>`
      SELECT user_id,role_id,scope_type,scope_id,effect FROM user_scopes WHERE company_id=${actor.companyId}
      AND (user_id=${target.user_id} OR role_id=${target.role_id}) FOR SHARE`.execute(trx);
    if (
      otherAuthority.rows.length ||
      checkerScopes.rows.length !== 1 ||
      checkerScopes.rows.some(
        (s) =>
          s.user_id !== target.user_id ||
          s.role_id !== null ||
          s.scope_type !== 'COMPANY' ||
          s.scope_id !== actor.companyId ||
          s.effect !== 'ALLOW',
      )
    )
      throw new Error('Checker identity, role or scope drift');
    const checkerActor = { ...actor, userId: target.user_id };
    const permissions = await sql<{
      code: string;
      effect: string;
    }>`SELECT p.code,rp.effect FROM role_permissions rp JOIN permissions p ON p.id=rp.permission_id
      WHERE rp.company_id=${actor.companyId} AND rp.role_id=${target.role_id}`.execute(trx);
    if (
      permissions.rows.length !== 2 ||
      permissions.rows.some(
        (p) =>
          p.effect !== 'ALLOW' ||
          !['approval.request.read', 'approval.action.create'].includes(p.code),
      ) ||
      !(await access.hasCompanyScope(checkerActor, trx)) ||
      !(await access.hasPermission(checkerActor, 'approval.request.read', trx)) ||
      !(await access.hasPermission(checkerActor, 'approval.action.create', trx))
    )
      throw new Error('Checker authority conflicts with approved configuration');
    type Policy = {
      id: string;
      module: string;
      action_code: string;
      scope_type: string;
      scope_id: string | null;
      condition_json: JsonValue;
      active: boolean;
      deleted_at: Date | null;
      effective_from: Date;
      effective_to: Date | null;
      expires_after_minutes: number | null;
      version_no: number;
    };
    const candidates =
      await sql<Policy>`SELECT id,module,action_code,scope_type,scope_id,condition_json,active,deleted_at,effective_from,effective_to,expires_after_minutes,version_no
      FROM approval_policies WHERE company_id=${actor.companyId} AND action_code=ANY(${[...actions]}::text[]) ORDER BY action_code FOR UPDATE`.execute(
        trx,
      );
    const now = (await sql<{ now: Date }>`SELECT clock_timestamp() AS now`.execute(trx)).rows[0]!
      .now;
    const policies = new Map<string, Policy>();
    for (const p of candidates.rows) {
      if (
        policies.has(p.action_code) ||
        p.module !== module ||
        p.scope_type !== 'COMPANY' ||
        p.scope_id !== actor.companyId ||
        !p.active ||
        p.deleted_at ||
        p.effective_from > now ||
        p.effective_to !== null ||
        p.expires_after_minutes !== null ||
        JSON.stringify(p.condition_json) !== '{}'
      )
        throw new Error(
          slice === 'F1A'
            ? 'Incompatible existing conversion approval policy'
            : 'Incompatible existing inventory approval policy',
        );
      policies.set(p.action_code, p);
    }
    // These company custody locations are required by the locked transfer posting
    // adapter. They contain no opening stock and cannot be selected as a warehouse.
    type Custody = {
      id: string;
      location_type: string;
      code: string;
      name: string;
      active: boolean;
      sellable: boolean;
      branch_id: string | null;
      warehouse_id: string | null;
      deleted_at: Date | null;
    };
    const custody: Custody[] =
      slice === 'F2A'
        ? (
            await sql<Custody>`SELECT id,location_type,code,name,active,sellable,branch_id,warehouse_id,deleted_at
      FROM stock_locations WHERE company_id=${actor.companyId} AND (location_type IN ('IN_TRANSIT','QUARANTINE') OR code IN ('UAT-IN-TRANSIT','UAT-QUARANTINE')) ORDER BY location_type,id FOR UPDATE`.execute(
              trx,
            )
          ).rows
        : [];
    for (const type of ['IN_TRANSIT', 'QUARANTINE']) {
      const own = custody.filter((location) => location.location_type === type);
      if (
        own.length > 1 ||
        own.some(
          (location) =>
            !location.active ||
            location.sellable ||
            location.branch_id ||
            location.warehouse_id ||
            location.deleted_at,
        ) ||
        custody.some((location) => !['IN_TRANSIT', 'QUARANTINE'].includes(location.location_type))
      )
        throw new Error('Incompatible existing inventory custody configuration');
    }
    type Step = {
      id: string;
      approval_policy_id: string;
      step_no: number;
      approver_role_id: string | null;
      min_approvals: number;
      allow_self_approval: boolean;
      sla_minutes: number | null;
      active: boolean;
      deleted_at: Date | null;
      version_no: number;
    };
    const steps = (
      await sql<Step>`SELECT id,approval_policy_id,step_no,approver_role_id,min_approvals,allow_self_approval,sla_minutes,active,deleted_at,version_no
      FROM approval_policy_steps WHERE company_id=${actor.companyId} AND approval_policy_id=ANY(${candidates.rows.map((p) => p.id)}::uuid[]) ORDER BY approval_policy_id,step_no FOR UPDATE`.execute(
        trx,
      )
    ).rows;
    for (const p of candidates.rows) {
      const own = steps.filter((s) => s.approval_policy_id === p.id);
      if (
        own.length > 1 ||
        own.some(
          (s) =>
            !s.active ||
            s.deleted_at ||
            s.step_no !== 1 ||
            s.approver_role_id !== target.role_id ||
            s.min_approvals !== 1 ||
            s.allow_self_approval ||
            s.sla_minutes !== null,
        )
      )
        throw new Error(
          slice === 'F1A'
            ? 'Incompatible existing conversion approval step'
            : 'Incompatible existing inventory approval step',
        );
    }
    const prior = (
      await sql<{
        request_hash: string;
        response_json: JsonValue;
      }>`SELECT request_hash,response_json FROM idempotency_keys
      WHERE company_id=${actor.companyId} AND scope=${scope} AND key_value=${key} FOR UPDATE`.execute(
        trx,
      )
    ).rows[0];
    const requestHash = services.idempotency.requestHash({
      administrator: actor.userId,
      checker: target,
      actions,
    });
    const fingerprint = () =>
      services.idempotency.requestHash(
        JSON.parse(
          JSON.stringify({
            policies: [...policies.values()].sort((a, b) =>
              a.action_code.localeCompare(b.action_code),
            ),
            steps: [...steps].sort((a, b) =>
              a.approval_policy_id.localeCompare(b.approval_policy_id),
            ),
            ...(slice === 'F2A'
              ? {
                  custody: [...custody].sort((a, b) =>
                    a.location_type.localeCompare(b.location_type),
                  ),
                }
              : {}),
          }),
        ),
      );
    if (prior) {
      const stored = storedSchema.parse(prior.response_json);
      if (
        prior.request_hash !== requestHash ||
        policies.size !== actions.length ||
        steps.length !== actions.length ||
        stored.policy_ids.length !== actions.length ||
        (slice === 'F2A' && (custody.length !== 2 || stored.custody_location_ids?.length !== 2)) ||
        stored.fingerprint !== fingerprint()
      )
        throw new Error('Approval configuration replay drift');
      return { ...stored, replayed: true };
    }
    if (slice === 'F2A') {
      for (const type of ['IN_TRANSIT', 'QUARANTINE']) {
        if (!custody.some((location) => location.location_type === type)) {
          const location = (
            await sql<Custody>`INSERT INTO stock_locations(id,company_id,location_type,code,name,sellable,created_by,updated_by)
            VALUES (${randomUUID()},${actor.companyId},${type},${type === 'IN_TRANSIT' ? 'UAT-IN-TRANSIT' : 'UAT-QUARANTINE'},${type === 'IN_TRANSIT' ? 'Local UAT In Transit' : 'Local UAT Quarantine'},false,${actor.userId},${actor.userId})
            RETURNING id,location_type,code,name,active,sellable,branch_id,warehouse_id,deleted_at`.execute(
              trx,
            )
          ).rows[0]!;
          custody.push(location);
          const locationEvidence = {
            id: location.id,
            location_type: type,
            sellable: false,
            seed_class: 'BUSINESS_UAT_SEED',
            environment: 'LOCAL_PRE_UAT',
          };
          await services.audit.append(trx, {
            companyId: actor.companyId,
            actorUserId: actor.userId,
            actorType: 'USER',
            action: 'uat.inventory_custody.created',
            entityType: 'stock_location',
            entityId: location.id,
            requestId: actor.requestId,
            after: locationEvidence,
          });
          await services.outbox.append(trx, {
            companyId: actor.companyId,
            aggregateType: 'stock_location',
            aggregateId: location.id,
            eventType: 'uat.inventory_custody.created',
            requestId: actor.requestId,
            payload: locationEvidence,
          });
        }
      }
    }
    const admin = new MasterAdminService(db, services.audit, services.idempotency, services.outbox);
    for (const action of actions) {
      let p = policies.get(action);
      if (!p) {
        const created = await admin.createApprovalPolicy(
          actor,
          `local-uat-policy:${action}`,
          {
            module,
            action_code: action,
            scope_type: 'COMPANY',
            scope_id: actor.companyId,
            condition_json: {},
            effective_from: now.toISOString(),
            effective_to: null,
          },
          trx,
        );
        const id = z.uuid().parse(created.id);
        p = (
          await sql<Policy>`SELECT id,module,action_code,scope_type,scope_id,condition_json,active,deleted_at,effective_from,effective_to,expires_after_minutes,version_no
          FROM approval_policies WHERE id=${id} AND company_id=${actor.companyId}`.execute(trx)
        ).rows[0]!;
        policies.set(action, p);
      }
      if (!steps.some((s) => s.approval_policy_id === p.id)) {
        await admin.createApprovalStep(
          actor,
          `local-uat-step:${action}`,
          p.id,
          {
            step_no: 1,
            approver_role_id: target.role_id,
            min_approvals: 1,
            allow_self_approval: false,
            sla_minutes: null,
          },
          trx,
        );
        steps.push(
          (
            await sql<Step>`SELECT id,approval_policy_id,step_no,approver_role_id,min_approvals,allow_self_approval,sla_minutes,active,deleted_at,version_no
          FROM approval_policy_steps WHERE company_id=${actor.companyId} AND approval_policy_id=${p.id}`.execute(
              trx,
            )
          ).rows[0]!,
        );
      }
    }
    const result = {
      company_id: actor.companyId,
      checker_user_id: target.user_id,
      checker_role_id: target.role_id,
      policy_ids: actions.map((a) => policies.get(a)!.id),
      ...(slice === 'F2A'
        ? {
            custody_location_ids: [...custody]
              .sort((a, b) => a.location_type.localeCompare(b.location_type))
              .map((location) => location.id),
          }
        : {}),
      fingerprint: fingerprint(),
    };
    const evidence = {
      ...result,
      seed_class: 'BUSINESS_UAT_SEED',
      environment: 'LOCAL_PRE_UAT',
      ...(slice === 'F2A' ? { module } : {}),
      actions: [...actions],
    };
    await services.audit.append(trx, {
      companyId: actor.companyId,
      actorUserId: actor.userId,
      actorType: 'USER',
      action: eventType,
      entityType: 'uat_approval_setup',
      entityId: actor.companyId,
      requestId: actor.requestId,
      after: evidence,
    });
    await services.outbox.append(trx, {
      companyId: actor.companyId,
      aggregateType: 'uat_approval_setup',
      aggregateId: actor.companyId,
      eventType,
      requestId: actor.requestId,
      payload: evidence,
    });
    await sql`INSERT INTO idempotency_keys(id,company_id,scope,key_value,request_hash,response_code,response_json,expires_at,created_by)
      VALUES (${randomUUID()},${actor.companyId},${scope},${key},${requestHash},200,${JSON.stringify(result)}::jsonb,TIMESTAMPTZ 'infinity',${actor.userId})`.execute(
      trx,
    );
    return { ...result, replayed: false };
  });
}
