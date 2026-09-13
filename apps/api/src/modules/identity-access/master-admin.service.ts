import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Database, DatabaseSchema, JsonValue } from '@tbpsr/database';
import { sql, type Transaction } from 'kysely';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { DATABASE } from '../../infrastructure/tokens.js';
import { AuditService } from '../audit/audit.service.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';
import { OutboxService } from '../outbox/outbox.service.js';

interface PageInput {
  limit: number;
  cursor?: string | undefined;
}

@Injectable()
export class MasterAdminService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly audit: AuditService,
    private readonly idempotency: IdempotencyService,
    private readonly outbox: OutboxService,
  ) {}

  async users(
    companyId: string,
    page: PageInput,
  ): Promise<{ items: Record<string, JsonValue>[]; next: string | null }> {
    const result = await sql<{
      id: string;
      employee_id: string | null;
      username: string;
      email: string | null;
      account_status: string;
      last_login_at: Date | null;
      mfa_enabled: boolean;
      active: boolean;
      version_no: number;
      created_at: Date;
      updated_at: Date;
    }>`
      SELECT id, employee_id, username, email, account_status, last_login_at, mfa_enabled,
             active, version_no, created_at, updated_at
      FROM users
      WHERE company_id=${companyId} AND deleted_at IS NULL ${page.cursor ? sql`AND id > ${page.cursor}` : sql``}
      ORDER BY id LIMIT ${page.limit + 1}
    `.execute(this.db);
    return this.page(result.rows, page.limit);
  }

  async user(companyId: string, id: string): Promise<Record<string, JsonValue>> {
    const result = await sql<{
      id: string;
      employee_id: string | null;
      username: string;
      email: string | null;
      account_status: string;
      last_login_at: Date | null;
      mfa_enabled: boolean;
      active: boolean;
      version_no: number;
      created_at: Date;
      updated_at: Date;
    }>`
      SELECT id, employee_id, username, email, account_status, last_login_at, mfa_enabled,
             active, version_no, created_at, updated_at
      FROM users WHERE id=${id} AND company_id=${companyId} AND deleted_at IS NULL
    `.execute(this.db);
    const row = result.rows[0];
    if (!row) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Resource not found');
    return this.serializeDates(row);
  }

  async createUser(
    actor: ActorContext,
    key: string,
    input: {
      employee_id?: string | null | undefined;
      username: string;
      email?: string | null | undefined;
    },
  ): Promise<Record<string, JsonValue>> {
    const requestHash = this.idempotency.requestHash(input);
    return this.db.transaction().execute(async (trx) => {
      const claim = await this.claim(trx, actor, 'admin.user.create', key, requestHash);
      if (claim.replay) return claim.responseJson as Record<string, JsonValue>;
      const id = randomUUID();
      const inserted = await sql<Record<string, JsonValue>>`
        INSERT INTO users(id, company_id, employee_id, username, email, password_hash, account_status, active, created_by)
        VALUES (${id}, ${actor.companyId}, ${input.employee_id ?? null}, ${input.username}, ${input.email ?? null}, NULL, 'INVITED', true, ${actor.userId})
        RETURNING id, employee_id, username, email, account_status, mfa_enabled, active, version_no
      `.execute(trx);
      const response = inserted.rows[0]!;
      await this.record(
        trx,
        actor,
        claim.id,
        201,
        'admin.user.created',
        'user',
        id,
        null,
        response,
      );
      return response;
    });
  }

  async updateUser(
    actor: ActorContext,
    key: string,
    id: string,
    expectedVersion: number,
    input: {
      employee_id?: string | null | undefined;
      username?: string | undefined;
      email?: string | null | undefined;
    },
  ): Promise<Record<string, JsonValue>> {
    const requestHash = this.idempotency.requestHash({ id, expectedVersion, ...input });
    return this.db.transaction().execute(async (trx) => {
      const claim = await this.claim(trx, actor, 'admin.user.update', key, requestHash);
      if (claim.replay) return claim.responseJson as Record<string, JsonValue>;
      const before = await this.lockUser(trx, actor.companyId, id);
      if (Number(before.version_no) !== expectedVersion) this.versionConflict();
      const updated = await sql<Record<string, JsonValue>>`
        UPDATE users SET
          employee_id=CASE WHEN ${input.employee_id === undefined} THEN employee_id ELSE ${input.employee_id ?? null} END,
          username=COALESCE(${input.username ?? null}, username),
          email=CASE WHEN ${input.email === undefined} THEN email ELSE ${input.email ?? null} END,
          version_no=version_no+1, updated_at=now(), updated_by=${actor.userId}
        WHERE id=${id} AND company_id=${actor.companyId}
        RETURNING id, employee_id, username, email, account_status, mfa_enabled, active, version_no
      `.execute(trx);
      const response = updated.rows[0]!;
      await this.record(
        trx,
        actor,
        claim.id,
        200,
        'admin.user.updated',
        'user',
        id,
        before,
        response,
      );
      return response;
    });
  }

  async deactivateUser(
    actor: ActorContext,
    key: string,
    id: string,
    expectedVersion: number,
  ): Promise<Record<string, JsonValue>> {
    const requestHash = this.idempotency.requestHash({ id, expectedVersion });
    return this.db.transaction().execute(async (trx) => {
      const claim = await this.claim(trx, actor, 'admin.user.deactivate', key, requestHash);
      if (claim.replay) return claim.responseJson as Record<string, JsonValue>;
      const before = await this.lockUser(trx, actor.companyId, id);
      if (Number(before.version_no) !== expectedVersion) this.versionConflict();
      if (id === actor.userId)
        throw new AppError(409, 'STATE_CONFLICT', 'The current user cannot deactivate itself');
      const response =
        before.active === false
          ? before
          : (
              await sql<Record<string, JsonValue>>`
            UPDATE users SET active=false, account_status='INACTIVE', version_no=version_no+1,
              updated_at=now(), updated_by=${actor.userId}
            WHERE id=${id} AND company_id=${actor.companyId}
            RETURNING id, employee_id, username, email, account_status, mfa_enabled, active, version_no
          `.execute(trx)
            ).rows[0]!;
      if (before.active !== false)
        await this.revokeAllUserSessions(trx, actor, id, 'USER_DEACTIVATED');
      await this.record(
        trx,
        actor,
        claim.id,
        200,
        'admin.user.deactivated',
        'user',
        id,
        before,
        response,
      );
      return response;
    });
  }

  async roles(
    companyId: string,
    page: PageInput,
  ): Promise<{ items: Record<string, JsonValue>[]; next: string | null }> {
    const result = await sql<Record<string, JsonValue>>`
      SELECT id, code, name, system_role, active, version_no, created_at, updated_at
      FROM roles WHERE company_id=${companyId} AND deleted_at IS NULL ${page.cursor ? sql`AND id > ${page.cursor}` : sql``}
      ORDER BY id LIMIT ${page.limit + 1}
    `.execute(this.db);
    return this.page(result.rows, page.limit);
  }

  async role(companyId: string, id: string): Promise<Record<string, JsonValue>> {
    const result = await sql<Record<string, JsonValue>>`
      SELECT id, code, name, system_role, active, version_no, created_at, updated_at
      FROM roles WHERE id=${id} AND company_id=${companyId} AND deleted_at IS NULL
    `.execute(this.db);
    const row = result.rows[0];
    if (!row) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Resource not found');
    return this.serializeDates(row);
  }

  async createRole(
    actor: ActorContext,
    key: string,
    input: { code: string; name: string },
  ): Promise<Record<string, JsonValue>> {
    const requestHash = this.idempotency.requestHash(input);
    return this.db.transaction().execute(async (trx) => {
      const claim = await this.claim(trx, actor, 'admin.role.create', key, requestHash);
      if (claim.replay) return claim.responseJson as Record<string, JsonValue>;
      const id = randomUUID();
      const response = (
        await sql<Record<string, JsonValue>>`
        INSERT INTO roles(id, company_id, code, name, system_role, created_by)
        VALUES (${id}, ${actor.companyId}, ${input.code}, ${input.name}, false, ${actor.userId})
        RETURNING id, code, name, system_role, active, version_no
      `.execute(trx)
      ).rows[0]!;
      await this.record(
        trx,
        actor,
        claim.id,
        201,
        'admin.role.created',
        'role',
        id,
        null,
        response,
      );
      return response;
    });
  }

  async updateRole(
    actor: ActorContext,
    key: string,
    id: string,
    expectedVersion: number,
    input: { code?: string | undefined; name?: string | undefined },
  ): Promise<Record<string, JsonValue>> {
    const requestHash = this.idempotency.requestHash({ id, expectedVersion, ...input });
    return this.db.transaction().execute(async (trx) => {
      const claim = await this.claim(trx, actor, 'admin.role.update', key, requestHash);
      if (claim.replay) return claim.responseJson as Record<string, JsonValue>;
      const before = await this.lockRole(trx, actor.companyId, id);
      if (Number(before.version_no) !== expectedVersion) this.versionConflict();
      if (before.system_role === true && input.code && input.code !== before.code) {
        throw new AppError(409, 'STATE_CONFLICT', 'System role code is immutable');
      }
      const response = (
        await sql<Record<string, JsonValue>>`
        UPDATE roles SET code=COALESCE(${input.code ?? null}, code), name=COALESCE(${input.name ?? null}, name),
          version_no=version_no+1, updated_at=now(), updated_by=${actor.userId}
        WHERE id=${id} AND company_id=${actor.companyId}
        RETURNING id, code, name, system_role, active, version_no
      `.execute(trx)
      ).rows[0]!;
      await this.record(
        trx,
        actor,
        claim.id,
        200,
        'admin.role.updated',
        'role',
        id,
        before,
        response,
      );
      return response;
    });
  }

  async deactivateRole(
    actor: ActorContext,
    key: string,
    id: string,
    expectedVersion: number,
  ): Promise<Record<string, JsonValue>> {
    const requestHash = this.idempotency.requestHash({ id, expectedVersion });
    return this.db.transaction().execute(async (trx) => {
      const claim = await this.claim(trx, actor, 'admin.role.deactivate', key, requestHash);
      if (claim.replay) return claim.responseJson as Record<string, JsonValue>;
      const before = await this.lockRole(trx, actor.companyId, id);
      if (Number(before.version_no) !== expectedVersion) this.versionConflict();
      if (before.system_role === true)
        throw new AppError(409, 'STATE_CONFLICT', 'System role cannot be deactivated');
      const activeUse = await sql<{ used: boolean }>`
        SELECT EXISTS(SELECT 1 FROM user_roles WHERE company_id=${actor.companyId} AND role_id=${id}
          AND effective_from<=now() AND (effective_to IS NULL OR effective_to>now())) AS used
      `.execute(trx);
      if (activeUse.rows[0]?.used)
        throw new AppError(409, 'STATE_CONFLICT', 'Role is still assigned');
      const response =
        before.active === false
          ? before
          : (
              await sql<Record<string, JsonValue>>`
        UPDATE roles SET active=false, version_no=version_no+1, updated_at=now(), updated_by=${actor.userId}
        WHERE id=${id} AND company_id=${actor.companyId}
        RETURNING id, code, name, system_role, active, version_no
      `.execute(trx)
            ).rows[0]!;
      await this.record(
        trx,
        actor,
        claim.id,
        200,
        'admin.role.deactivated',
        'role',
        id,
        before,
        response,
      );
      return response;
    });
  }

  async approvalPolicies(
    companyId: string,
    page: PageInput,
  ): Promise<{ items: Record<string, JsonValue>[]; next: string | null }> {
    const result = await sql<Record<string, JsonValue>>`
      SELECT id, module, action_code, scope_type, scope_id, condition_json, effective_from, effective_to,
             active, version_no, created_at, updated_at
      FROM approval_policies WHERE company_id=${companyId} AND deleted_at IS NULL
        ${page.cursor ? sql`AND id > ${page.cursor}` : sql``}
      ORDER BY id LIMIT ${page.limit + 1}
    `.execute(this.db);
    return this.page(result.rows, page.limit);
  }

  async approvalPolicy(companyId: string, id: string): Promise<Record<string, JsonValue>> {
    const result = await sql<Record<string, JsonValue>>`
      SELECT id, module, action_code, scope_type, scope_id, condition_json, effective_from, effective_to,
             active, version_no, created_at, updated_at
      FROM approval_policies WHERE id=${id} AND company_id=${companyId} AND deleted_at IS NULL
    `.execute(this.db);
    const row = result.rows[0];
    if (!row) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Resource not found');
    return this.serializeDates(row);
  }

  async createApprovalPolicy(
    actor: ActorContext,
    key: string,
    input: ApprovalInput,
  ): Promise<Record<string, JsonValue>> {
    const requestHash = this.idempotency.requestHash(input);
    return this.db.transaction().execute(async (trx) => {
      const claim = await this.claim(trx, actor, 'admin.approval_policy.create', key, requestHash);
      if (claim.replay) return claim.responseJson as Record<string, JsonValue>;
      await this.assertPolicyScope(trx, actor.companyId, input.scope_type, input.scope_id ?? null);
      const id = randomUUID();
      const response = this.serializeDates(
        (
          await sql<Record<string, JsonValue>>`
        INSERT INTO approval_policies(id, company_id, module, action_code, scope_type, scope_id,
          condition_json, effective_from, effective_to, created_by)
        VALUES (${id}, ${actor.companyId}, ${input.module}, ${input.action_code}, ${input.scope_type},
          ${input.scope_id ?? null}, ${JSON.stringify(input.condition_json)}::jsonb, ${input.effective_from},
          ${input.effective_to ?? null}, ${actor.userId})
        RETURNING id, module, action_code, scope_type, scope_id, condition_json, effective_from, effective_to, active, version_no
      `.execute(trx)
        ).rows[0]!,
      );
      await this.record(
        trx,
        actor,
        claim.id,
        201,
        'admin.approval_policy.created',
        'approval_policy',
        id,
        null,
        response,
      );
      return response;
    });
  }

  async updateApprovalPolicy(
    actor: ActorContext,
    key: string,
    id: string,
    expectedVersion: number,
    input: ApprovalUpdateInput,
  ): Promise<Record<string, JsonValue>> {
    const requestHash = this.idempotency.requestHash({ id, expectedVersion, ...input });
    return this.db.transaction().execute(async (trx) => {
      const claim = await this.claim(trx, actor, 'admin.approval_policy.update', key, requestHash);
      if (claim.replay) return claim.responseJson as Record<string, JsonValue>;
      const before = await this.lockPolicy(trx, actor.companyId, id);
      if (Number(before.version_no) !== expectedVersion) this.versionConflict();
      const scopeType = (input.scope_type ?? before.scope_type) as ApprovalInput['scope_type'];
      const scopeId =
        input.scope_id === undefined ? (before.scope_id as string | null) : input.scope_id;
      await this.assertPolicyScope(trx, actor.companyId, scopeType, scopeId ?? null);
      const response = this.serializeDates(
        (
          await sql<Record<string, JsonValue>>`
        UPDATE approval_policies SET module=COALESCE(${input.module ?? null}, module),
          action_code=COALESCE(${input.action_code ?? null}, action_code), scope_type=${scopeType}, scope_id=${scopeId ?? null},
          condition_json=CASE WHEN ${input.condition_json === undefined} THEN condition_json ELSE ${JSON.stringify(input.condition_json ?? {})}::jsonb END,
          effective_from=COALESCE(${input.effective_from ?? null}, effective_from),
          effective_to=CASE WHEN ${input.effective_to === undefined} THEN effective_to ELSE ${input.effective_to ?? null} END,
          version_no=version_no+1, updated_at=now(), updated_by=${actor.userId}
        WHERE id=${id} AND company_id=${actor.companyId}
        RETURNING id, module, action_code, scope_type, scope_id, condition_json, effective_from, effective_to, active, version_no
      `.execute(trx)
        ).rows[0]!,
      );
      await this.record(
        trx,
        actor,
        claim.id,
        200,
        'admin.approval_policy.updated',
        'approval_policy',
        id,
        before,
        response,
      );
      return response;
    });
  }

  async deactivateApprovalPolicy(
    actor: ActorContext,
    key: string,
    id: string,
    expectedVersion: number,
  ): Promise<Record<string, JsonValue>> {
    return this.deactivateSimple(
      actor,
      key,
      id,
      expectedVersion,
      'approval_policies',
      'approval_policy',
      'admin.approval_policy.deactivated',
    );
  }

  async approvalSteps(companyId: string, policyId: string): Promise<Record<string, JsonValue>[]> {
    const result = await sql<Record<string, JsonValue>>`
      SELECT id, approval_policy_id, step_no, approver_role_id, min_approvals, allow_self_approval,
             sla_minutes, active, version_no, created_at, updated_at
      FROM approval_policy_steps WHERE company_id=${companyId} AND approval_policy_id=${policyId} AND deleted_at IS NULL
      ORDER BY step_no
    `.execute(this.db);
    return result.rows.map((row) => this.serializeDates(row));
  }

  async createApprovalStep(
    actor: ActorContext,
    key: string,
    policyId: string,
    input: ApprovalStepInput,
  ): Promise<Record<string, JsonValue>> {
    const requestHash = this.idempotency.requestHash({ policyId, ...input });
    return this.db.transaction().execute(async (trx) => {
      const claim = await this.claim(
        trx,
        actor,
        'admin.approval_policy_step.create',
        key,
        requestHash,
      );
      if (claim.replay) return claim.responseJson as Record<string, JsonValue>;
      await this.lockPolicy(trx, actor.companyId, policyId);
      if (input.approver_role_id) await this.lockRole(trx, actor.companyId, input.approver_role_id);
      const id = randomUUID();
      const response = (
        await sql<Record<string, JsonValue>>`
        INSERT INTO approval_policy_steps(id, company_id, approval_policy_id, step_no, approver_role_id,
          min_approvals, allow_self_approval, sla_minutes, created_by)
        VALUES (${id}, ${actor.companyId}, ${policyId}, ${input.step_no}, ${input.approver_role_id ?? null},
          ${input.min_approvals}, ${input.allow_self_approval}, ${input.sla_minutes ?? null}, ${actor.userId})
        RETURNING id, approval_policy_id, step_no, approver_role_id, min_approvals, allow_self_approval, sla_minutes, active, version_no
      `.execute(trx)
      ).rows[0]!;
      await this.record(
        trx,
        actor,
        claim.id,
        201,
        'admin.approval_policy_step.created',
        'approval_policy_step',
        id,
        null,
        response,
      );
      return response;
    });
  }

  async updateApprovalStep(
    actor: ActorContext,
    key: string,
    policyId: string,
    stepId: string,
    expectedVersion: number,
    input: ApprovalStepUpdateInput,
  ): Promise<Record<string, JsonValue>> {
    const requestHash = this.idempotency.requestHash({
      policyId,
      stepId,
      expectedVersion,
      ...input,
    });
    return this.db.transaction().execute(async (trx) => {
      const claim = await this.claim(
        trx,
        actor,
        'admin.approval_policy_step.update',
        key,
        requestHash,
      );
      if (claim.replay) return claim.responseJson as Record<string, JsonValue>;
      const before = await this.lockStep(trx, actor.companyId, policyId, stepId);
      if (Number(before.version_no) !== expectedVersion) this.versionConflict();
      if (input.approver_role_id) await this.lockRole(trx, actor.companyId, input.approver_role_id);
      const response = (
        await sql<Record<string, JsonValue>>`
        UPDATE approval_policy_steps SET step_no=COALESCE(${input.step_no ?? null}, step_no),
          approver_role_id=CASE WHEN ${input.approver_role_id === undefined} THEN approver_role_id ELSE ${input.approver_role_id ?? null} END,
          min_approvals=COALESCE(${input.min_approvals ?? null}, min_approvals),
          allow_self_approval=COALESCE(${input.allow_self_approval ?? null}, allow_self_approval),
          sla_minutes=CASE WHEN ${input.sla_minutes === undefined} THEN sla_minutes ELSE ${input.sla_minutes ?? null} END,
          version_no=version_no+1, updated_at=now(), updated_by=${actor.userId}
        WHERE id=${stepId} AND company_id=${actor.companyId} AND approval_policy_id=${policyId}
        RETURNING id, approval_policy_id, step_no, approver_role_id, min_approvals, allow_self_approval, sla_minutes, active, version_no
      `.execute(trx)
      ).rows[0]!;
      await this.record(
        trx,
        actor,
        claim.id,
        200,
        'admin.approval_policy_step.updated',
        'approval_policy_step',
        stepId,
        before,
        response,
      );
      return response;
    });
  }

  async deactivateApprovalStep(
    actor: ActorContext,
    key: string,
    policyId: string,
    stepId: string,
    expectedVersion: number,
  ): Promise<Record<string, JsonValue>> {
    const requestHash = this.idempotency.requestHash({ policyId, stepId, expectedVersion });
    return this.db.transaction().execute(async (trx) => {
      const claim = await this.claim(
        trx,
        actor,
        'admin.approval_policy_step.deactivate',
        key,
        requestHash,
      );
      if (claim.replay) return claim.responseJson as Record<string, JsonValue>;
      const before = await this.lockStep(trx, actor.companyId, policyId, stepId);
      if (Number(before.version_no) !== expectedVersion) this.versionConflict();
      const response =
        before.active === false
          ? before
          : (
              await sql<Record<string, JsonValue>>`
        UPDATE approval_policy_steps SET active=false, version_no=version_no+1, updated_at=now(), updated_by=${actor.userId}
        WHERE id=${stepId} AND company_id=${actor.companyId} AND approval_policy_id=${policyId}
        RETURNING id, approval_policy_id, step_no, approver_role_id, min_approvals, allow_self_approval, sla_minutes, active, version_no
      `.execute(trx)
            ).rows[0]!;
      await this.record(
        trx,
        actor,
        claim.id,
        200,
        'admin.approval_policy_step.deactivated',
        'approval_policy_step',
        stepId,
        before,
        response,
      );
      return response;
    });
  }

  private page(rows: Record<string, unknown>[], limit: number) {
    const hasMore = rows.length > limit;
    const visible = hasMore ? rows.slice(0, limit) : rows;
    const items = visible.map((row) => this.serializeDates(row as Record<string, JsonValue>));
    return { items, next: hasMore ? String(visible.at(-1)?.id) : null };
  }

  private serializeDates(row: Record<string, unknown>): Record<string, JsonValue> {
    return Object.fromEntries(
      Object.entries(row).map(([key, value]) => [
        key,
        value instanceof Date ? value.toISOString() : value,
      ]),
    ) as Record<string, JsonValue>;
  }

  private claim(
    trx: Transaction<DatabaseSchema>,
    actor: ActorContext,
    scope: string,
    key: string,
    requestHash: string,
  ) {
    return this.idempotency.claim(trx, {
      companyId: actor.companyId,
      actorId: actor.userId,
      scope,
      key,
      requestHash,
    });
  }

  private async lockUser(
    trx: Transaction<DatabaseSchema>,
    companyId: string,
    id: string,
  ): Promise<Record<string, JsonValue>> {
    const result = await sql<Record<string, JsonValue>>`
      SELECT id, employee_id, username, email, account_status, mfa_enabled, active, version_no
      FROM users WHERE id=${id} AND company_id=${companyId} AND deleted_at IS NULL FOR UPDATE
    `.execute(trx);
    if (!result.rows[0]) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Resource not found');
    return result.rows[0];
  }

  private async lockRole(
    trx: Transaction<DatabaseSchema>,
    companyId: string,
    id: string,
  ): Promise<Record<string, JsonValue>> {
    const result = await sql<Record<string, JsonValue>>`
      SELECT id, code, name, system_role, active, version_no
      FROM roles WHERE id=${id} AND company_id=${companyId} AND deleted_at IS NULL FOR UPDATE
    `.execute(trx);
    if (!result.rows[0]) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Resource not found');
    return result.rows[0];
  }

  private async lockPolicy(
    trx: Transaction<DatabaseSchema>,
    companyId: string,
    id: string,
  ): Promise<Record<string, JsonValue>> {
    const result = await sql<Record<string, JsonValue>>`
      SELECT id, module, action_code, scope_type, scope_id, condition_json, effective_from, effective_to, active, version_no
      FROM approval_policies WHERE id=${id} AND company_id=${companyId} AND deleted_at IS NULL FOR UPDATE
    `.execute(trx);
    if (!result.rows[0]) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Resource not found');
    return this.serializeDates(result.rows[0]);
  }

  private async lockStep(
    trx: Transaction<DatabaseSchema>,
    companyId: string,
    policyId: string,
    stepId: string,
  ): Promise<Record<string, JsonValue>> {
    const result = await sql<Record<string, JsonValue>>`
      SELECT id, approval_policy_id, step_no, approver_role_id, min_approvals, allow_self_approval, sla_minutes, active, version_no
      FROM approval_policy_steps WHERE id=${stepId} AND company_id=${companyId} AND approval_policy_id=${policyId} AND deleted_at IS NULL FOR UPDATE
    `.execute(trx);
    if (!result.rows[0]) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Resource not found');
    return result.rows[0];
  }

  private async assertPolicyScope(
    trx: Transaction<DatabaseSchema>,
    companyId: string,
    type: ApprovalInput['scope_type'],
    id: string | null,
  ): Promise<void> {
    if (type === 'COMPANY') {
      if (id !== null && id !== companyId)
        throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Resource not found');
      return;
    }
    if (!id)
      throw AppError.validation('scope_id', 'REQUIRED', 'scope_id is required for this scope type');
    const table = type === 'BRANCH' ? 'branches' : type === 'WAREHOUSE' ? 'warehouses' : 'counters';
    const result = await sql<{
      valid: boolean;
    }>`SELECT EXISTS(SELECT 1 FROM ${sql.table(table)} WHERE id=${id} AND company_id=${companyId} AND active=true AND deleted_at IS NULL) AS valid`.execute(
      trx,
    );
    if (!result.rows[0]?.valid) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Resource not found');
  }

  private async deactivateSimple(
    actor: ActorContext,
    key: string,
    id: string,
    expectedVersion: number,
    table: 'approval_policies',
    entityType: string,
    action: string,
  ): Promise<Record<string, JsonValue>> {
    const requestHash = this.idempotency.requestHash({ id, expectedVersion });
    return this.db.transaction().execute(async (trx) => {
      const claim = await this.claim(trx, actor, action, key, requestHash);
      if (claim.replay) return claim.responseJson as Record<string, JsonValue>;
      const before = await this.lockPolicy(trx, actor.companyId, id);
      if (Number(before.version_no) !== expectedVersion) this.versionConflict();
      const response =
        before.active === false
          ? before
          : this.serializeDates(
              (
                await sql<Record<string, JsonValue>>`
        UPDATE ${sql.table(table)} SET active=false, version_no=version_no+1, updated_at=now(), updated_by=${actor.userId}
        WHERE id=${id} AND company_id=${actor.companyId}
        RETURNING id, module, action_code, scope_type, scope_id, condition_json, effective_from, effective_to, active, version_no
      `.execute(trx)
              ).rows[0]!,
            );
      await this.record(trx, actor, claim.id, 200, action, entityType, id, before, response);
      return response;
    });
  }

  private versionConflict(): never {
    throw new AppError(409, 'VERSION_CONFLICT', 'Resource version is stale');
  }

  private async revokeAllUserSessions(
    trx: Transaction<DatabaseSchema>,
    actor: ActorContext,
    userId: string,
    reason: string,
  ): Promise<void> {
    const sessions = await sql<{
      id: string;
    }>`SELECT id FROM user_sessions WHERE company_id=${actor.companyId} AND user_id=${userId} AND status='ACTIVE' FOR UPDATE`.execute(
      trx,
    );
    for (const session of sessions.rows) {
      await sql`UPDATE user_sessions SET status='REVOKED', revoked_at=now(), revoked_by=${actor.userId}, revocation_reason=${reason}, security_epoch=security_epoch+1, version_no=version_no+1, updated_at=now(), updated_by=${actor.userId} WHERE id=${session.id}`.execute(
        trx,
      );
      await sql`UPDATE refresh_token_families SET status='REVOKED', revoked_at=now(), revoked_by=${actor.userId}, revocation_reason=${reason}, version_no=version_no+1, updated_at=now(), updated_by=${actor.userId} WHERE user_session_id=${session.id} AND status='ACTIVE'`.execute(
        trx,
      );
      await sql`UPDATE refresh_tokens SET revoked_at=COALESCE(revoked_at, now()), revocation_reason=COALESCE(revocation_reason, ${reason}), retry_token_ciphertext=NULL, retry_encryption_key_id=NULL, retry_recoverable_until=NULL, version_no=version_no+CASE WHEN revoked_at IS NULL THEN 1 ELSE 0 END, updated_at=now() WHERE refresh_token_family_id IN (SELECT id FROM refresh_token_families WHERE user_session_id=${session.id})`.execute(
        trx,
      );
    }
  }

  private async record(
    trx: Transaction<DatabaseSchema>,
    actor: ActorContext,
    claimId: string,
    responseCode: number,
    action: string,
    entityType: string,
    entityId: string,
    before: unknown,
    response: Record<string, JsonValue>,
  ): Promise<void> {
    await this.audit.append(trx, {
      companyId: actor.companyId,
      actorUserId: actor.userId,
      actorType: 'USER',
      action,
      entityType,
      entityId,
      requestId: actor.requestId,
      before,
      after: response,
    });
    await this.outbox.append(trx, {
      companyId: actor.companyId,
      aggregateType: entityType,
      aggregateId: entityId,
      eventType: action,
      requestId: actor.requestId,
      payload: response,
    });
    await this.idempotency.complete(trx, {
      id: claimId,
      actorId: actor.userId,
      responseCode,
      responseJson: response,
      resourceType: entityType,
      resourceId: entityId,
    });
  }
}

export interface ApprovalInput {
  module: string;
  action_code: string;
  scope_type: 'COMPANY' | 'BRANCH' | 'WAREHOUSE' | 'COUNTER';
  scope_id?: string | null | undefined;
  condition_json: Record<string, JsonValue>;
  effective_from: string;
  effective_to?: string | null | undefined;
}

export interface ApprovalStepInput {
  step_no: number;
  approver_role_id?: string | null | undefined;
  min_approvals: number;
  allow_self_approval: boolean;
  sla_minutes?: number | null | undefined;
}

interface ApprovalUpdateInput {
  module?: string | undefined;
  action_code?: string | undefined;
  scope_type?: ApprovalInput['scope_type'] | undefined;
  scope_id?: string | null | undefined;
  condition_json?: Record<string, JsonValue> | undefined;
  effective_from?: string | undefined;
  effective_to?: string | null | undefined;
}

interface ApprovalStepUpdateInput {
  step_no?: number | undefined;
  approver_role_id?: string | null | undefined;
  min_approvals?: number | undefined;
  allow_self_approval?: boolean | undefined;
  sla_minutes?: number | null | undefined;
}
