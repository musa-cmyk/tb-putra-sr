import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { DatabaseSchema, JsonValue } from '@tbpsr/database';
import { sql, type Transaction } from 'kysely';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { AccessPolicyService } from '../identity-access/access-policy.service.js';
import {
  ApprovalSubjectAdapterRegistry,
  type ApprovalAdapterContext,
  type ApprovalSubjectAdapter,
  type ApprovalSubjectState,
  type ApprovalSubjectActivationResult,
} from '../approvals/approval-subject-adapter.js';
import type { OrganizationKind } from './organization-read.service.js';
import {
  organizationAnchorSchema,
  organizationCreatedSchema,
  organizationCreationAction,
  organizationCreationSubject,
  organizationProposalSchema,
  organizationTables,
  reservationLockKey,
  type OrganizationAnchor,
} from './organization-creation.js';

type State = { anchor: OrganizationAnchor; created: boolean };
export class OrganizationCreationAdapter implements ApprovalSubjectAdapter, OnModuleInit {
  readonly subjectType: string;
  readonly module: string;
  readonly supportedActionCodes: readonly string[];
  readonly requiresSubjectVersion = false;
  readonly requiresIndependentChecker = true;
  constructor(
    readonly kind: OrganizationKind,
    private readonly registry: ApprovalSubjectAdapterRegistry,
    private readonly access: AccessPolicyService,
  ) {
    this.subjectType = organizationCreationSubject(kind);
    this.module = `admin.${kind}`;
    this.supportedActionCodes = [organizationCreationAction(kind)];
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
    transaction: Transaction<DatabaseSchema>,
    input: { actor: ActorContext; subjectId: string; actionCode: string },
  ): Promise<ApprovalSubjectState | null> {
    this.makerPermission(input.actionCode);
    const row = (
      await sql<OrganizationAnchor>`SELECT id,company_id,kind,code,branch_id,default_warehouse_id
      FROM organization_creation_subjects WHERE company_id=${input.actor.companyId} AND id=${input.subjectId}::uuid AND kind=${this.kind}`.execute(
        transaction,
      )
    ).rows[0];
    if (!row) return null;
    const a = organizationAnchorSchema.parse(row);
    const existing = (
      await sql<{
        version_no: number;
      }>`SELECT version_no FROM ${sql.table(organizationTables[this.kind])}
      WHERE company_id=${input.actor.companyId} AND id=${a.id}::uuid`.execute(transaction)
    ).rows[0];
    return {
      companyId: a.company_id,
      versionNo: existing?.version_no ?? null,
      scope:
        this.kind === 'branch'
          ? { scopeType: 'COMPANY', scopeId: a.company_id }
          : this.kind === 'warehouse'
            ? { scopeType: 'BRANCH', scopeId: a.branch_id!, branchId: a.branch_id }
            : {
                scopeType: 'WAREHOUSE',
                scopeId: a.default_warehouse_id!,
                branchId: a.branch_id,
                warehouseId: a.default_warehouse_id,
              },
      data: { anchor: a, created: existing !== undefined } satisfies State,
    };
  }
  async authorizeSubjectRead(context: ApprovalAdapterContext) {
    const a = (context.subject.data as State).anchor;
    return (
      a.company_id === context.actor.companyId &&
      a.kind === this.kind &&
      a.id === context.subjectId &&
      this.access.isContextAllowed(
        await this.access.scopes(context.actor, context.transaction),
        a.company_id,
        a.branch_id,
        a.default_warehouse_id,
      )
    );
  }
  canonicalizeProposal(context: ApprovalAdapterContext, value: unknown): Promise<JsonValue> {
    const p = organizationProposalSchema(this.kind).parse(value);
    const a = (context.subject.data as State).anchor;
    if (
      p.organization_id !== a.id ||
      p.code !== a.code ||
      ('branch_id' in p ? p.branch_id : null) !== a.branch_id ||
      ('default_warehouse_id' in p ? p.default_warehouse_id : null) !== a.default_warehouse_id
    )
      throw new AppError(409, 'STATE_CONFLICT', 'Organization proposal binding differs');
    return Promise.resolve(p);
  }
  async acquireSubjectLock(context: ApprovalAdapterContext) {
    const key = reservationLockKey((context.subject.data as State).anchor);
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${key},0))`.execute(
      context.transaction,
    );
  }
  async validateProposal(context: ApprovalAdapterContext, value: JsonValue, version: number) {
    if (!this.supportsPayloadSchemaVersion(context.actionCode, version))
      throw new AppError(409, 'STATE_CONFLICT', 'Organization proposal version is unsupported');
    if (!(await this.authorizeSubjectRead(context)))
      throw new AppError(403, 'SCOPE_FORBIDDEN', 'Organization proposal is not permitted');
    await this.canonicalizeProposal(context, value);
    const a = (context.subject.data as State).anchor;
    // Shared key at admission AND activation; core request-row locks remain unchanged.
    await this.acquireSubjectLock(context);
    if (this.kind !== 'branch') {
      const parent = await sql<{
        id: string;
      }>`SELECT id FROM branches WHERE company_id=${a.company_id}
        AND id=${a.branch_id}::uuid AND active=true AND deleted_at IS NULL FOR SHARE`.execute(
        context.transaction,
      );
      if (!parent.rows[0])
        throw new AppError(409, 'STATE_CONFLICT', 'Parent branch is unavailable');
    }
    if (this.kind === 'counter') {
      const parent = await sql<{
        id: string;
      }>`SELECT id FROM warehouses WHERE company_id=${a.company_id}
        AND branch_id=${a.branch_id}::uuid AND id=${a.default_warehouse_id}::uuid
        AND active=true AND deleted_at IS NULL FOR SHARE`.execute(context.transaction);
      if (!parent.rows[0])
        throw new AppError(409, 'STATE_CONFLICT', 'Parent warehouse is unavailable');
    }
    const used = await sql<{
      used: boolean;
    }>`SELECT EXISTS(SELECT 1 FROM ${sql.table(organizationTables[this.kind])}
      WHERE company_id=${a.company_id} AND (id=${a.id}::uuid OR (code=${a.code}
        ${this.kind === 'counter' ? sql`AND branch_id=${a.branch_id}::uuid` : sql``}))) AS used`.execute(
      context.transaction,
    );
    if (used.rows[0]?.used !== false)
      throw AppError.validation('code', 'NOT_AVAILABLE', 'Organization code is unavailable');
    // Reservation is a view of canonical immutable requests, not a mutable shadow status.
    // REJECTED/CANCELLED release immediately at commit. RETURNED is held for linked resubmission.
    // EXPIRED remains held: no unapproved expiry-release policy is invented.
    const reserved = await sql<{
      used: boolean;
    }>`SELECT EXISTS(SELECT 1 FROM organization_creation_subjects o
      JOIN approval_requests a ON a.company_id=o.company_id AND a.subject_id=o.id
        AND a.subject_type=${this.subjectType} AND a.action_code=${context.actionCode}
      WHERE o.company_id=${a.company_id} AND o.kind=${this.kind} AND o.code=${a.code} AND o.id<>${a.id}::uuid
        ${this.kind === 'counter' ? sql`AND o.branch_id=${a.branch_id}::uuid` : sql``}
        AND a.status NOT IN ('REJECTED','CANCELLED')
        AND NOT EXISTS(SELECT 1 FROM approval_requests successor WHERE successor.company_id=a.company_id
          AND successor.supersedes_approval_request_id=a.id)) AS used`.execute(context.transaction);
    if (reserved.rows[0]?.used !== false)
      throw AppError.validation('code', 'NOT_AVAILABLE', 'Organization code is reserved');
  }
  matchesPolicyCondition(_c: ApprovalAdapterContext, _p: JsonValue, condition: JsonValue) {
    if (
      !condition ||
      typeof condition !== 'object' ||
      Array.isArray(condition) ||
      Object.keys(condition).length
    )
      throw new AppError(409, 'STATE_CONFLICT', 'Organization policy condition is unsupported');
    return Promise.resolve(true);
  }
  safeSubjectSummary(context: ApprovalAdapterContext): Promise<JsonValue> {
    const { anchor: a, created } = context.subject.data as State;
    return Promise.resolve({
      organization_id: a.id,
      kind: a.kind,
      code: a.code,
      branch_id: a.branch_id,
      default_warehouse_id: a.default_warehouse_id,
      created,
    });
  }
  renderSafeProposedChange(context: ApprovalAdapterContext, proposal: JsonValue) {
    return this.canonicalizeProposal(context, proposal);
  }
  async activateApprovedProposal(
    context: ApprovalAdapterContext,
    value: JsonValue,
    version: number,
  ): Promise<ApprovalSubjectActivationResult> {
    await this.validateProposal(context, value, version);
    const p = organizationProposalSchema(this.kind).parse(value);
    const fields = ['id', 'company_id', 'code', 'name', 'created_by', 'updated_by'];
    const values = [
      sql`${p.organization_id}`,
      sql`${context.actor.companyId}`,
      sql`${p.code}`,
      sql`${p.name}`,
      sql`${context.actor.userId}`,
      sql`${context.actor.userId}`,
    ];
    if ('address_json' in p) {
      fields.push('address_json');
      values.push(sql`${JSON.stringify(p.address_json)}::jsonb`);
    }
    if ('branch_id' in p) {
      fields.push('branch_id');
      values.push(sql`${p.branch_id}::uuid`);
    }
    if ('allow_sales_issue' in p) {
      fields.push('allow_sales_issue');
      values.push(sql`${p.allow_sales_issue}`);
    }
    if ('default_warehouse_id' in p) {
      fields.push('default_warehouse_id');
      values.push(sql`${p.default_warehouse_id}::uuid`);
    }
    try {
      const row = (
        await sql`INSERT INTO ${sql.table(organizationTables[this.kind])} (${sql.join(fields.map((f) => sql.ref(f)))})
        VALUES (${sql.join(values)}) RETURNING id,code,name,version_no`.execute(context.transaction)
      ).rows[0];
      const receipt = organizationCreatedSchema.parse(row);
      if (receipt.id !== p.organization_id || receipt.code !== p.code || receipt.name !== p.name)
        throw new AppError(503, 'DEPENDENCY_UNAVAILABLE', 'Organization receipt differs');
      return {
        subject: {
          ...context.subject,
          versionNo: 1,
          data: { ...(context.subject.data as State), created: true },
        },
        safeResult: receipt,
        audit: {
          action: `admin.${this.kind}.created`,
          after: {
            ...receipt,
            changed_fields: fields.filter(
              (f) => !['created_by', 'updated_by', 'address_json'].includes(f),
            ),
          },
        },
        event: {
          aggregateType: this.kind,
          aggregateId: receipt.id,
          eventType: `admin.${this.kind}.created`,
          payload: { resource_id: receipt.id, version_no: 1 },
        },
      };
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === '23505')
        throw AppError.validation('code', 'NOT_AVAILABLE', 'Organization code is unavailable');
      throw error;
    }
  }
}
@Injectable()
export class BranchCreationAdapter extends OrganizationCreationAdapter {
  constructor(r: ApprovalSubjectAdapterRegistry, a: AccessPolicyService) {
    super('branch', r, a);
  }
}
@Injectable()
export class WarehouseCreationAdapter extends OrganizationCreationAdapter {
  constructor(r: ApprovalSubjectAdapterRegistry, a: AccessPolicyService) {
    super('warehouse', r, a);
  }
}
@Injectable()
export class CounterCreationAdapter extends OrganizationCreationAdapter {
  constructor(r: ApprovalSubjectAdapterRegistry, a: AccessPolicyService) {
    super('counter', r, a);
  }
}
