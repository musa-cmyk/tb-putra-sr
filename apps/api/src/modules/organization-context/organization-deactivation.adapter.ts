import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { DatabaseSchema, JsonValue } from '@tbpsr/database';
import { sql, type Transaction } from 'kysely';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { AccessPolicyService } from '../identity-access/access-policy.service.js';
import {
  ApprovalSubjectAdapterRegistry,
  type ApprovalSubjectAdapter,
  type ApprovalSubjectState,
  type ApprovalAdapterContext,
  type ApprovalSubjectActivationResult,
} from '../approvals/approval-subject-adapter.js';
import { organizationTables } from './organization-creation.js';
import type { OrganizationKind } from './organization-read.service.js';
import {
  deactivationSubject,
  deactivationAction,
  deactivationRecordSchema,
  deactivationProposalSchema,
  type DeactivationRecord,
} from './organization-deactivation.js';
import { OrganizationDependenciesService } from './organization-dependencies.service.js';

export class OrganizationDeactivationAdapter implements ApprovalSubjectAdapter, OnModuleInit {
  readonly subjectType: string;
  readonly module: string;
  readonly supportedActionCodes: readonly string[];
  readonly requiresSubjectVersion = true;
  readonly requiresIndependentChecker = true;
  constructor(
    readonly kind: OrganizationKind,
    private readonly registry: ApprovalSubjectAdapterRegistry,
    private readonly access: AccessPolicyService,
    private readonly dependencies: OrganizationDependenciesService,
  ) {
    this.subjectType = deactivationSubject(kind);
    this.module = `admin.${kind}`;
    this.supportedActionCodes = [deactivationAction(kind)];
  }
  onModuleInit() {
    this.registry.register(this);
  }
  makerPermission(action: string) {
    if (action !== this.supportedActionCodes[0])
      throw new AppError(409, 'STATE_CONFLICT', 'Unsupported organization action');
    return action;
  }
  supportsPayloadSchemaVersion(action: string, version: number) {
    return action === this.supportedActionCodes[0] && version === 1;
  }
  async readSubject(
    trx: Transaction<DatabaseSchema>,
    input: { actor: ActorContext; subjectId: string; actionCode: string },
  ): Promise<ApprovalSubjectState | null> {
    this.makerPermission(input.actionCode);
    const row = (
      await sql`SELECT id,code,name,version_no,active,
      ${this.kind === 'branch' ? sql`NULL::uuid AS branch_id` : sql`branch_id`},
      ${this.kind === 'counter' ? sql`default_warehouse_id` : sql`NULL::uuid AS default_warehouse_id`},
      ${this.kind === 'branch' ? sql`public_enabled` : sql`NULL::boolean AS public_enabled`}
      FROM ${sql.table(organizationTables[this.kind])} WHERE company_id=${input.actor.companyId} AND id=${input.subjectId}::uuid AND deleted_at IS NULL`.execute(
        trx,
      )
    ).rows[0];
    if (!row) return null;
    const record = deactivationRecordSchema.parse(row);
    return {
      companyId: input.actor.companyId,
      versionNo: record.version_no,
      scope:
        this.kind === 'branch'
          ? { scopeType: 'BRANCH', scopeId: record.id, branchId: record.id }
          : this.kind === 'warehouse'
            ? {
                scopeType: 'WAREHOUSE',
                scopeId: record.id,
                branchId: record.branch_id,
                warehouseId: record.id,
              }
            : {
                scopeType: 'COUNTER',
                scopeId: record.id,
                branchId: record.branch_id,
                warehouseId: record.default_warehouse_id,
                counterId: record.id,
              },
      data: record,
    };
  }
  async authorizeSubjectRead(context: ApprovalAdapterContext) {
    const r = deactivationRecordSchema.parse(context.subject.data);
    return (
      context.subject.companyId === context.actor.companyId &&
      r.id === context.subjectId &&
      this.access.isContextAllowed(
        await this.access.scopes(context.actor, context.transaction),
        context.actor.companyId,
        this.kind === 'branch' ? r.id : r.branch_id,
        this.kind === 'warehouse' ? r.id : r.default_warehouse_id,
        this.kind === 'counter' ? r.id : null,
      )
    );
  }
  canonicalizeProposal(context: ApprovalAdapterContext, value: unknown): Promise<JsonValue> {
    const p = deactivationProposalSchema.parse(value);
    if (p.organization_id !== context.subjectId)
      throw new AppError(409, 'STATE_CONFLICT', 'Deactivation identity differs');
    return Promise.resolve(p);
  }
  async acquireSubjectLock(context: ApprovalAdapterContext) {
    // Shared inventory barrier first, then organization row: avoid the inverse
    // of posting -> warehouse barrier -> branch/warehouse FK evidence.
    await this.dependencies.lockInventory(
      context.transaction,
      context.actor.companyId,
      this.kind,
      context.subjectId,
    );
    await sql`SELECT id FROM ${sql.table(organizationTables[this.kind])} WHERE company_id=${context.actor.companyId}
      AND id=${context.subjectId}::uuid FOR UPDATE`.execute(context.transaction);
  }
  async validateProposal(context: ApprovalAdapterContext, value: JsonValue, version: number) {
    if (!this.supportsPayloadSchemaVersion(context.actionCode, version))
      throw new AppError(409, 'STATE_CONFLICT', 'Unsupported proposal version');
    const p = deactivationProposalSchema.parse(await this.canonicalizeProposal(context, value));
    if (!(await this.authorizeSubjectRead(context)))
      throw new AppError(403, 'SCOPE_FORBIDDEN', 'Operation is not permitted');
    const r = deactivationRecordSchema.parse(context.subject.data);
    if (r.version_no !== p.expected_version)
      throw new AppError(409, 'VERSION_CONFLICT', 'Current organization version is required');
    if (!r.active) throw new AppError(409, 'STATE_CONFLICT', 'Organization is already inactive');
    if (this.kind === 'branch' && r.public_enabled !== false)
      throw new AppError(
        409,
        'STATE_CONFLICT',
        'Use the controlled branch unpublication workflow first',
      );
    await this.dependencies.assertClear(
      context.transaction,
      context.actor.companyId,
      this.kind,
      r.id,
    );
  }
  matchesPolicyCondition(_c: ApprovalAdapterContext, _p: JsonValue, condition: JsonValue) {
    if (
      !condition ||
      typeof condition !== 'object' ||
      Array.isArray(condition) ||
      Object.keys(condition).length
    )
      throw new AppError(409, 'STATE_CONFLICT', 'Unsupported organization policy condition');
    return Promise.resolve(true);
  }
  safeSubjectSummary(context: ApprovalAdapterContext): Promise<JsonValue> {
    return Promise.resolve(deactivationRecordSchema.parse(context.subject.data));
  }
  renderSafeProposedChange(context: ApprovalAdapterContext, p: JsonValue) {
    return this.canonicalizeProposal(context, p);
  }
  async activateApprovedProposal(
    context: ApprovalAdapterContext,
    value: JsonValue,
    version: number,
  ): Promise<ApprovalSubjectActivationResult> {
    // Row is locked by core -> adapter; reread in this transaction before the last guard.
    const subject = await this.readSubject(context.transaction, {
      actor: context.actor,
      subjectId: context.subjectId,
      actionCode: context.actionCode,
    });
    if (!subject) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Organization was not found');
    const fresh = { ...context, subject };
    await this.validateProposal(fresh, value, version);
    const before = deactivationRecordSchema.parse(subject.data),
      p = deactivationProposalSchema.parse(value);
    const updated = (
      await sql<{
        id: string;
        version_no: number;
        active: boolean;
      }>`UPDATE ${sql.table(organizationTables[this.kind])}
      SET active=false,version_no=version_no+1,updated_at=now(),updated_by=${context.actor.userId}
      WHERE company_id=${context.actor.companyId} AND id=${context.subjectId}::uuid AND version_no=${p.expected_version} AND active=true
      RETURNING id,version_no,active`.execute(context.transaction)
    ).rows[0];
    if (
      !updated ||
      updated.id !== before.id ||
      updated.active !== false ||
      updated.version_no !== before.version_no + 1
    )
      throw new AppError(409, 'VERSION_CONFLICT', 'Organization changed during deactivation');
    const record: DeactivationRecord = { ...before, ...updated };
    return {
      subject: { ...subject, versionNo: record.version_no, data: record },
      safeResult: { id: record.id, version_no: record.version_no, active: false },
      audit: {
        action: `admin.${this.kind}.deactivated`,
        before: { active: true, version_no: before.version_no },
        after: { active: false, version_no: record.version_no, comment: p.comment },
      },
      event: {
        aggregateType: this.kind,
        aggregateId: record.id,
        eventType: `admin.${this.kind}.deactivated`,
        payload: { resource_id: record.id, version_no: record.version_no, active: false },
      },
    };
  }
}
@Injectable()
export class BranchDeactivationAdapter extends OrganizationDeactivationAdapter {
  constructor(
    r: ApprovalSubjectAdapterRegistry,
    a: AccessPolicyService,
    d: OrganizationDependenciesService,
  ) {
    super('branch', r, a, d);
  }
}
@Injectable()
export class WarehouseDeactivationAdapter extends OrganizationDeactivationAdapter {
  constructor(
    r: ApprovalSubjectAdapterRegistry,
    a: AccessPolicyService,
    d: OrganizationDependenciesService,
  ) {
    super('warehouse', r, a, d);
  }
}
@Injectable()
export class CounterDeactivationAdapter extends OrganizationDeactivationAdapter {
  constructor(
    r: ApprovalSubjectAdapterRegistry,
    a: AccessPolicyService,
    d: OrganizationDependenciesService,
  ) {
    super('counter', r, a, d);
  }
}
