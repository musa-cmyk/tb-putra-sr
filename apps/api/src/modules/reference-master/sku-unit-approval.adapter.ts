import { randomUUID } from 'node:crypto';
import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { DatabaseSchema, JsonValue } from '@tbpsr/database';
import { sql, type Transaction } from 'kysely';
import { AppError, type ActorContext } from '../../common/contracts.js';
import type {
  ApprovalAdapterContext,
  ApprovalSubjectActivationResult,
  ApprovalSubjectAdapter,
  ApprovalSubjectState,
} from '../approvals/approval-subject-adapter.js';
import { ApprovalSubjectAdapterRegistry } from '../approvals/approval-subject-adapter.js';

export const SKU_UNIT_SUBJECT_TYPE = 'master.sku_unit';
export const SKU_UNIT_CREATE_ACTION = 'master.sku_unit.create_alternate';
export const SKU_UNIT_SUPERSEDE_ACTION = 'master.sku_unit.supersede';
export const SKU_UNIT_DEACTIVATE_ACTION = 'master.sku_unit.deactivate';
export const SKU_UNIT_PAYLOAD_SCHEMA_VERSION = 1;

type ChangeKind = 'CREATE_ALTERNATE' | 'SUPERSEDE' | 'DEACTIVATE';

interface SkuSubjectRow {
  id: string;
  company_id: string;
  sku: string;
  base_unit_id: string;
  version_no: number;
  active: boolean;
}

interface RevisionRow {
  id: string;
  company_id: string;
  sku_id: string;
  unit_id: string;
  conversion_to_base: string;
  allow_sales: boolean;
  allow_purchase: boolean;
  revision_no: number;
  effective_from: string | Date;
  effective_to: string | Date | null;
  supersedes_sku_unit_id: string | null;
  active: boolean;
  version_no: number;
}

interface Proposal {
  change_kind: ChangeKind;
  sku_id: string;
  unit_id: string;
  current_sku_unit_id: string | null;
  conversion_to_base: string;
  allow_sales: boolean;
  allow_purchase: boolean;
  effective_from: string;
  effective_to: string | null;
}

function objectValue(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw AppError.validation('proposal', 'OBJECT_REQUIRED', 'Proposal must be an object');
  }
  return value as Record<string, unknown>;
}

function decimal(value: unknown): string {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!/^\d{1,11}(?:\.\d{1,8})?$/.test(raw) || Number(raw) <= 0) {
    throw AppError.validation(
      'conversion_to_base',
      'POSITIVE_DECIMAL_REQUIRED',
      'Conversion factor must be a positive decimal with at most eight decimal places',
    );
  }
  const [whole = '0', fraction = ''] = raw.split('.');
  return `${whole}.${fraction.padEnd(8, '0')}`;
}

function timestamp(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw AppError.validation(field, 'TIMESTAMP_REQUIRED', `${field} must be an ISO timestamp`);
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw AppError.validation(field, 'INVALID_TIMESTAMP', `${field} must be an ISO timestamp`);
  }
  return date.toISOString();
}

function nullableTimestamp(value: unknown, field: string): string | null {
  return value === undefined || value === null ? null : timestamp(value, field);
}

function proposalValue(value: JsonValue): Proposal {
  const row = objectValue(value);
  if (
    !['CREATE_ALTERNATE', 'SUPERSEDE', 'DEACTIVATE'].includes(String(row.change_kind)) ||
    typeof row.sku_id !== 'string' ||
    typeof row.unit_id !== 'string' ||
    !(typeof row.current_sku_unit_id === 'string' || row.current_sku_unit_id === null) ||
    typeof row.conversion_to_base !== 'string' ||
    typeof row.allow_sales !== 'boolean' ||
    typeof row.allow_purchase !== 'boolean' ||
    typeof row.effective_from !== 'string' ||
    !(typeof row.effective_to === 'string' || row.effective_to === null)
  ) {
    throw new AppError(409, 'STATE_CONFLICT', 'SKU-unit proposal payload is invalid');
  }
  return row as unknown as Proposal;
}

@Injectable()
export class SkuUnitApprovalAdapter implements ApprovalSubjectAdapter, OnModuleInit {
  readonly subjectType = SKU_UNIT_SUBJECT_TYPE;
  readonly module = 'master';
  readonly supportedActionCodes = [
    SKU_UNIT_CREATE_ACTION,
    SKU_UNIT_SUPERSEDE_ACTION,
    SKU_UNIT_DEACTIVATE_ACTION,
  ] as const;
  readonly requiresSubjectVersion = true;

  constructor(private readonly registry: ApprovalSubjectAdapterRegistry) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  makerPermission(actionCode: string): string {
    if (actionCode === SKU_UNIT_CREATE_ACTION) return 'master.sku_unit.create';
    if (actionCode === SKU_UNIT_SUPERSEDE_ACTION) return 'master.sku_unit.update';
    if (actionCode === SKU_UNIT_DEACTIVATE_ACTION) return 'master.sku_unit.deactivate';
    throw new AppError(409, 'STATE_CONFLICT', 'SKU-unit action is unsupported');
  }

  supportsPayloadSchemaVersion(_actionCode: string, schemaVersion: number): boolean {
    return schemaVersion === SKU_UNIT_PAYLOAD_SCHEMA_VERSION;
  }

  async readSubject(
    transaction: Transaction<DatabaseSchema>,
    input: { actor: ActorContext; subjectId: string; actionCode: string },
  ): Promise<ApprovalSubjectState | null> {
    const result = await sql<SkuSubjectRow>`SELECT id,company_id,sku,base_unit_id,version_no,active
      FROM product_skus
      WHERE company_id=${input.actor.companyId} AND id=${input.subjectId} AND deleted_at IS NULL`.execute(
      transaction,
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      companyId: row.company_id,
      versionNo: row.version_no,
      scope: { scopeType: 'COMPANY', scopeId: row.company_id },
      data: row,
    };
  }

  authorizeSubjectRead(context: ApprovalAdapterContext): Promise<boolean> {
    const subject = context.subject.data as SkuSubjectRow;
    return Promise.resolve(subject.active && subject.company_id === context.actor.companyId);
  }

  canonicalizeProposal(context: ApprovalAdapterContext, proposal: unknown): Promise<JsonValue> {
    const row = objectValue(proposal);
    const kind = this.kind(context.actionCode);
    const effectiveFrom = timestamp(row.effective_from, 'effective_from');
    const effectiveTo = nullableTimestamp(row.effective_to, 'effective_to');
    const canonical: Proposal = {
      change_kind: kind,
      sku_id: context.subjectId,
      unit_id: typeof row.unit_id === 'string' ? row.unit_id : '',
      current_sku_unit_id:
        typeof row.current_sku_unit_id === 'string' ? row.current_sku_unit_id : null,
      conversion_to_base: decimal(row.conversion_to_base),
      allow_sales: typeof row.allow_sales === 'boolean' ? row.allow_sales : false,
      allow_purchase: typeof row.allow_purchase === 'boolean' ? row.allow_purchase : false,
      effective_from: effectiveFrom,
      effective_to: effectiveTo,
    };
    return Promise.resolve(canonical as unknown as JsonValue);
  }

  async validateProposal(
    context: ApprovalAdapterContext,
    proposal: JsonValue,
    schemaVersion: number,
  ): Promise<void> {
    if (!this.supportsPayloadSchemaVersion(context.actionCode, schemaVersion)) {
      throw new AppError(409, 'STATE_CONFLICT', 'SKU-unit proposal schema is unsupported');
    }
    const value = proposalValue(proposal);
    if (value.sku_id !== context.subjectId || value.change_kind !== this.kind(context.actionCode)) {
      throw new AppError(409, 'STATE_CONFLICT', 'SKU-unit proposal identity is invalid');
    }
    const subject = context.subject.data as SkuSubjectRow;
    if (!subject.active || value.unit_id === subject.base_unit_id) {
      throw new AppError(409, 'STATE_CONFLICT', 'Base SKU unit cannot be changed by approval');
    }
    if (value.conversion_to_base === '1.00000000') {
      throw AppError.validation(
        'conversion_to_base',
        'ALTERNATE_FACTOR_REQUIRED',
        'Only the base unit may use conversion factor 1.00000000',
      );
    }
    const validationTime = await this.databaseTime(context.transaction);
    if (new Date(value.effective_from).getTime() < validationTime.getTime()) {
      throw AppError.validation(
        'effective_from',
        'PAST_EFFECTIVE_DATE',
        'A conversion revision cannot become effective in the past',
      );
    }
    if (
      value.effective_to !== null &&
      new Date(value.effective_to).getTime() <= new Date(value.effective_from).getTime()
    ) {
      throw AppError.validation(
        'effective_to',
        'INVALID_EFFECTIVE_RANGE',
        'effective_to must be later than effective_from',
      );
    }
    const unit = await sql<{ id: string }>`SELECT id FROM units
      WHERE company_id=${context.actor.companyId} AND id=${value.unit_id}
        AND active=true AND deleted_at IS NULL`.execute(context.transaction);
    if (!unit.rows[0]) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Resource not found');

    const current = await this.currentRevision(
      context.transaction,
      context.actor.companyId,
      value.sku_id,
      value.unit_id,
    );
    if (value.change_kind === 'CREATE_ALTERNATE') {
      if (value.current_sku_unit_id !== null || current) {
        throw new AppError(409, 'STATE_CONFLICT', 'SKU-unit lineage already exists');
      }
      return;
    }
    if (!current || value.current_sku_unit_id !== current.id) {
      throw new AppError(409, 'VERSION_CONFLICT', 'SKU-unit lineage revision is stale');
    }
    if (value.change_kind === 'DEACTIVATE') {
      if (value.conversion_to_base !== current.conversion_to_base) {
        throw new AppError(409, 'STATE_CONFLICT', 'Deactivation cannot change conversion factor');
      }
      if (
        value.allow_sales !== current.allow_sales ||
        value.allow_purchase !== current.allow_purchase ||
        value.effective_to !== null
      ) {
        throw new AppError(
          409,
          'STATE_CONFLICT',
          'Deactivation proposal contains unsupported changes',
        );
      }
    }
  }

  matchesPolicyCondition(
    _context: ApprovalAdapterContext,
    _proposal: JsonValue,
    condition: JsonValue,
  ): Promise<boolean> {
    if (condition === null || typeof condition !== 'object' || Array.isArray(condition)) {
      throw new Error('invalid policy condition');
    }
    return Promise.resolve(true);
  }

  safeSubjectSummary(context: ApprovalAdapterContext): Promise<JsonValue> {
    const subject = context.subject.data as SkuSubjectRow;
    return Promise.resolve({ sku_id: subject.id, sku: subject.sku });
  }

  renderSafeProposedChange(
    _context: ApprovalAdapterContext,
    proposal: JsonValue,
  ): Promise<JsonValue> {
    const value = proposalValue(proposal);
    return Promise.resolve({
      change_kind: value.change_kind,
      unit_id: value.unit_id,
      conversion_to_base: value.conversion_to_base,
      allow_sales: value.allow_sales,
      allow_purchase: value.allow_purchase,
      effective_from: value.effective_from,
      effective_to: value.effective_to,
    });
  }

  async acquireSubjectLock(context: ApprovalAdapterContext): Promise<void> {
    const key = `sku-unit-conversion:${context.actor.companyId}:${context.subjectId}`;
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`.execute(
      context.transaction,
    );
  }

  async activateApprovedProposal(
    context: ApprovalAdapterContext,
    proposal: JsonValue,
    schemaVersion: number,
  ): Promise<ApprovalSubjectActivationResult> {
    await this.validateProposal(context, proposal, schemaVersion);
    const value = proposalValue(proposal);
    const now = await this.databaseTime(context.transaction);
    if (new Date(value.effective_from).getTime() < now.getTime()) {
      throw new AppError(409, 'STATE_CONFLICT', 'SKU-unit proposal effective time has passed');
    }

    const current = await this.lockCurrentRevision(
      context.transaction,
      context.actor.companyId,
      value.sku_id,
      value.unit_id,
    );
    const revisionId = randomUUID();
    let revisionNo = 1;
    if (value.change_kind === 'CREATE_ALTERNATE') {
      if (current) throw new AppError(409, 'STATE_CONFLICT', 'SKU-unit lineage already exists');
    } else {
      if (!current || current.id !== value.current_sku_unit_id) {
        throw new AppError(409, 'VERSION_CONFLICT', 'SKU-unit lineage revision is stale');
      }
      revisionNo = current.revision_no + 1;
      await sql`UPDATE sku_units SET effective_to=${value.effective_from},
        version_no=version_no+1,updated_at=${now.toISOString()},updated_by=${context.actor.userId}
        WHERE company_id=${context.actor.companyId} AND id=${current.id}`.execute(
        context.transaction,
      );
    }

    const active = value.change_kind !== 'DEACTIVATE';
    const inserted = await sql<RevisionRow>`INSERT INTO sku_units(
      id,company_id,active,created_by,updated_by,sku_id,unit_id,conversion_to_base,
      allow_sales,allow_purchase,revision_no,effective_from,effective_to,supersedes_sku_unit_id
    ) VALUES (
      ${revisionId},${context.actor.companyId},${active},${context.actor.userId},${context.actor.userId},
      ${value.sku_id},${value.unit_id},${value.conversion_to_base},${value.allow_sales},
      ${value.allow_purchase},${revisionNo},${value.effective_from},
      ${value.change_kind === 'DEACTIVATE' ? null : value.effective_to},${current?.id ?? null}
    ) RETURNING id,company_id,sku_id,unit_id,conversion_to_base,allow_sales,allow_purchase,
      revision_no,effective_from,effective_to,supersedes_sku_unit_id,active,version_no`.execute(
      context.transaction,
    );
    const revision = this.serialize(inserted.rows[0]!);
    const sku = await sql<SkuSubjectRow>`UPDATE product_skus SET version_no=version_no+1,
      updated_at=${now.toISOString()},updated_by=${context.actor.userId}
      WHERE company_id=${context.actor.companyId} AND id=${value.sku_id}
      RETURNING id,company_id,sku,base_unit_id,version_no,active`.execute(context.transaction);
    const updatedSubject = sku.rows[0];
    if (!updatedSubject) throw new AppError(409, 'STATE_CONFLICT', 'SKU subject is unavailable');

    return {
      subject: {
        companyId: updatedSubject.company_id,
        versionNo: updatedSubject.version_no,
        scope: { scopeType: 'COMPANY', scopeId: updatedSubject.company_id },
        data: updatedSubject,
      },
      safeResult: revision,
      audit: {
        action: `master.sku_unit.${value.change_kind.toLowerCase()}`,
        ...(current ? { before: this.serialize(current) } : {}),
        after: revision,
      },
      event: {
        aggregateType: 'sku_unit',
        aggregateId: revisionId,
        eventType: 'master.sku_unit.changed',
        payload: { change_kind: value.change_kind, revision },
      },
    };
  }

  private kind(actionCode: string): ChangeKind {
    if (actionCode === SKU_UNIT_CREATE_ACTION) return 'CREATE_ALTERNATE';
    if (actionCode === SKU_UNIT_SUPERSEDE_ACTION) return 'SUPERSEDE';
    if (actionCode === SKU_UNIT_DEACTIVATE_ACTION) return 'DEACTIVATE';
    throw new AppError(409, 'STATE_CONFLICT', 'SKU-unit action is unsupported');
  }

  private currentRevision(
    transaction: Transaction<DatabaseSchema>,
    companyId: string,
    skuId: string,
    unitId: string,
  ): Promise<RevisionRow | undefined> {
    return sql<RevisionRow>`SELECT id,company_id,sku_id,unit_id,conversion_to_base,
      allow_sales,allow_purchase,revision_no,effective_from,effective_to,
      supersedes_sku_unit_id,active,version_no
      FROM sku_units WHERE company_id=${companyId} AND sku_id=${skuId} AND unit_id=${unitId}
        AND effective_to IS NULL ORDER BY revision_no DESC LIMIT 1`
      .execute(transaction)
      .then((result) => result.rows[0]);
  }

  private async lockCurrentRevision(
    transaction: Transaction<DatabaseSchema>,
    companyId: string,
    skuId: string,
    unitId: string,
  ): Promise<RevisionRow | undefined> {
    const result = await sql<RevisionRow>`SELECT id,company_id,sku_id,unit_id,conversion_to_base,
      allow_sales,allow_purchase,revision_no,effective_from,effective_to,
      supersedes_sku_unit_id,active,version_no
      FROM sku_units WHERE company_id=${companyId} AND sku_id=${skuId} AND unit_id=${unitId}
        AND effective_to IS NULL ORDER BY revision_no DESC LIMIT 1 FOR UPDATE`.execute(transaction);
    return result.rows[0];
  }

  private async databaseTime(transaction: Transaction<DatabaseSchema>): Promise<Date> {
    const result = await sql<{ now: Date }>`SELECT clock_timestamp() AS now`.execute(transaction);
    if (!result.rows[0]) throw new Error('Database time was unavailable');
    return result.rows[0].now;
  }

  private serialize(row: RevisionRow): Record<string, JsonValue> {
    return Object.fromEntries(
      Object.entries(row).map(([key, value]) => [
        key,
        value instanceof Date ? value.toISOString() : value,
      ]),
    );
  }
}
