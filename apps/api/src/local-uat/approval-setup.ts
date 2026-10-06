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
const scope = 'LOCAL_UAT_APPROVAL_SETUP';
const key = 'f1a-conversion-policies-v1';
const storedSchema = z.object({
  company_id: z.uuid(),
  checker_user_id: z.uuid(),
  checker_role_id: z.uuid(),
  policy_ids: z.array(z.uuid()).length(3),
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
) {
  assertLocalApprovalSetup(config.appEnv, config.databaseUrl, config.nodeEnv);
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
      FROM approval_policies WHERE company_id=${actor.companyId} AND action_code=ANY(${[...UAT_CONVERSION_ACTIONS]}::text[]) ORDER BY action_code FOR UPDATE`.execute(
        trx,
      );
    const now = (await sql<{ now: Date }>`SELECT clock_timestamp() AS now`.execute(trx)).rows[0]!
      .now;
    const policies = new Map<string, Policy>();
    for (const p of candidates.rows) {
      if (
        policies.has(p.action_code) ||
        p.module !== 'master' ||
        p.scope_type !== 'COMPANY' ||
        p.scope_id !== actor.companyId ||
        !p.active ||
        p.deleted_at ||
        p.effective_from > now ||
        p.effective_to !== null ||
        p.expires_after_minutes !== null ||
        JSON.stringify(p.condition_json) !== '{}'
      )
        throw new Error('Incompatible existing conversion approval policy');
      policies.set(p.action_code, p);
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
        throw new Error('Incompatible existing conversion approval step');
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
      actions: UAT_CONVERSION_ACTIONS,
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
          }),
        ),
      );
    if (prior) {
      const stored = storedSchema.parse(prior.response_json);
      if (
        prior.request_hash !== requestHash ||
        policies.size !== 3 ||
        steps.length !== 3 ||
        stored.fingerprint !== fingerprint()
      )
        throw new Error('Approval configuration replay drift');
      return { ...stored, replayed: true };
    }
    const admin = new MasterAdminService(db, services.audit, services.idempotency, services.outbox);
    for (const action of UAT_CONVERSION_ACTIONS) {
      let p = policies.get(action);
      if (!p) {
        const created = await admin.createApprovalPolicy(
          actor,
          `local-uat-policy:${action}`,
          {
            module: 'master',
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
      policy_ids: UAT_CONVERSION_ACTIONS.map((a) => policies.get(a)!.id),
      fingerprint: fingerprint(),
    };
    const evidence = {
      ...result,
      seed_class: 'BUSINESS_UAT_SEED',
      environment: 'LOCAL_PRE_UAT',
      actions: [...UAT_CONVERSION_ACTIONS],
    };
    await services.audit.append(trx, {
      companyId: actor.companyId,
      actorUserId: actor.userId,
      actorType: 'USER',
      action: 'uat.approval_setup.completed',
      entityType: 'uat_approval_setup',
      entityId: actor.companyId,
      requestId: actor.requestId,
      after: evidence,
    });
    await services.outbox.append(trx, {
      companyId: actor.companyId,
      aggregateType: 'uat_approval_setup',
      aggregateId: actor.companyId,
      eventType: 'uat.approval_setup.completed',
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
