import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { DatabaseSchema, JsonValue } from '@tbpsr/database';
import { sql, type Transaction } from 'kysely';
import { z } from 'zod';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { AccessPolicyService } from '../identity-access/access-policy.service.js';
import {
  ApprovalSubjectAdapterRegistry,
  type ApprovalSubjectAdapter,
  type ApprovalAdapterContext,
  type ApprovalSubjectState,
  type ApprovalSubjectActivationResult,
} from '../approvals/approval-subject-adapter.js';
import { renderDocumentNumber } from '../purchasing/document-number.service.js';
import {
  configProposalSchema,
  configurationCode,
  proposedDocumentType,
  type ConfigurationKind,
} from './payment-configuration-contract.js';
import { uuid } from './cash-payment-contract.js';
const anchor = z
  .object({
    id: uuid,
    kind: z.enum(['METHOD_CONTEXT', 'RECEIPT_SEQUENCE']),
    branch_id: uuid,
    counter_id: uuid.nullable(),
    payment_method_id: uuid.nullable(),
  })
  .strict();
type Anchor = z.output<typeof anchor>;
type State = { anchor: Anchor; existing: boolean };
const conflict = (message: string) => new AppError(409, 'STATE_CONFLICT', message, false);
// Prospective anchors have no operating effect. Only the existing F0-B final-approval
// callback inserts configuration. This module is not registered in AppModule.
/** Methods a counter may take directly (credit is a separate approved policy, CR-01/CR-02). */
export const COUNTER_METHOD_TYPES: readonly string[] = ['CASH', 'BANK_TRANSFER', 'QRIS'];
abstract class ConfigurationAdapter implements ApprovalSubjectAdapter, OnModuleInit {
  readonly requiresSubjectVersion = false;
  readonly subjectType: string;
  readonly module: string;
  readonly supportedActionCodes: readonly string[];
  readonly requiresIndependentChecker: boolean;
  constructor(
    readonly kind: ConfigurationKind,
    private readonly registry: ApprovalSubjectAdapterRegistry,
    private readonly access: AccessPolicyService,
  ) {
    const code = configurationCode(kind);
    this.subjectType = code.subject;
    this.module = code.module;
    this.supportedActionCodes = [code.action];
    // BR02.04 mandates maker-checker for numbering. Context follows its captured policy.
    this.requiresIndependentChecker = kind === 'RECEIPT_SEQUENCE';
  }
  onModuleInit() {
    this.registry.register(this);
  }
  makerPermission(action: string) {
    if (!this.supportedActionCodes.includes(action))
      throw conflict('Configuration action unsupported');
    return action;
  }
  supportsPayloadSchemaVersion(action: string, version: number) {
    return this.supportedActionCodes.includes(action) && version === 1;
  }
  async readSubject(
    transaction: Transaction<DatabaseSchema>,
    input: { actor: ActorContext; subjectId: string; actionCode: string },
  ): Promise<ApprovalSubjectState | null> {
    this.makerPermission(input.actionCode);
    const id = uuid.parse(input.subjectId);
    const result =
      await sql<unknown>`SELECT id,kind,branch_id,counter_id,payment_method_id FROM payment_configuration_subjects WHERE company_id=${input.actor.companyId} AND id=${id}::uuid`.execute(
        transaction,
      );
    if (!result.rows.length) return null;
    const a = anchor.parse(result.rows[0]);
    if (a.kind !== this.kind) throw conflict('Configuration subject kind differs');
    const table = this.kind === 'METHOD_CONTEXT' ? 'payment_method_contexts' : 'document_sequences';
    const rows = await sql<{
      version_no: number;
    }>`SELECT version_no FROM ${sql.table(table)} WHERE company_id=${input.actor.companyId} AND id=${id}::uuid`.execute(
      transaction,
    );
    const version = rows.rows[0]?.version_no ?? null;
    if (version !== null && (!Number.isSafeInteger(version) || version < 1))
      throw conflict('Configuration version unavailable');
    return {
      companyId: input.actor.companyId,
      versionNo: version,
      scope:
        a.kind === 'METHOD_CONTEXT'
          ? {
              scopeType: 'COUNTER',
              scopeId: a.counter_id!,
              branchId: a.branch_id,
              counterId: a.counter_id,
            }
          : { scopeType: 'BRANCH', scopeId: a.branch_id, branchId: a.branch_id },
      data: { anchor: a, existing: version !== null } satisfies State,
    };
  }
  async authorizeSubjectRead(c: ApprovalAdapterContext) {
    const a = (c.subject.data as State).anchor;
    return (
      c.subject.companyId === c.actor.companyId &&
      a.id === c.subjectId &&
      a.kind === this.kind &&
      this.access.isContextAllowed(
        await this.access.scopes(c.actor, c.transaction),
        c.actor.companyId,
        a.branch_id,
        null,
        a.counter_id,
      )
    );
  }
  canonicalizeProposal(c: ApprovalAdapterContext, value: unknown): Promise<JsonValue> {
    const p = configProposalSchema.parse(value),
      a = (c.subject.data as State).anchor;
    if (
      p.kind !== this.kind ||
      p.configuration_id !== c.subjectId ||
      p.branch_id !== a.branch_id ||
      (p.kind === 'METHOD_CONTEXT' &&
        (p.counter_id !== a.counter_id || p.payment_method_id !== a.payment_method_id))
    )
      throw conflict('Configuration proposal binding differs');
    if (p.kind === 'RECEIPT_SEQUENCE' && p.document_type === 'PAYMENT_RECEIPT')
      throw conflict('Receipt numbering is proposed without an explicit document type');
    return Promise.resolve(p as JsonValue);
  }
  async validateProposal(c: ApprovalAdapterContext, value: JsonValue, version: number) {
    if (
      !this.supportsPayloadSchemaVersion(c.actionCode, version) ||
      !(await this.authorizeSubjectRead(c))
    )
      throw conflict('Configuration authority or version unavailable');
    const p = configProposalSchema.parse(await this.canonicalizeProposal(c, value));
    if (c.subject.versionNo !== null || (c.subject.data as State).existing)
      throw conflict('Configuration already exists');
    if (p.effective_to !== null && p.effective_to <= p.effective_from)
      throw conflict('Configuration effective range invalid');
    const b = (
      await sql<{
        code: string;
        current_time: Date;
      }>`SELECT code,clock_timestamp() AS current_time FROM branches WHERE company_id=${c.actor.companyId} AND id=${p.branch_id}::uuid AND active AND deleted_at IS NULL FOR SHARE NOWAIT`.execute(
        c.transaction,
      )
    ).rows[0];
    if (
      !b ||
      !(b.current_time instanceof Date) ||
      !Number.isFinite(b.current_time.getTime()) ||
      (p.effective_to !== null && Date.parse(p.effective_to) <= b.current_time.getTime())
    )
      throw conflict('Configuration branch or effective range unavailable');
    if (p.kind === 'METHOD_CONTEXT') {
      const counter = (
        await sql<{
          id: string;
        }>`SELECT id FROM counters WHERE company_id=${c.actor.companyId} AND id=${p.counter_id}::uuid AND branch_id=${p.branch_id}::uuid AND active AND deleted_at IS NULL FOR SHARE NOWAIT`.execute(
          c.transaction,
        )
      ).rows[0];
      const m = (
        await sql<{
          version_no: number;
          method_type: string;
          creates_deposit: boolean;
          creates_receivable: boolean;
        }>`SELECT version_no,method_type,creates_deposit,creates_receivable FROM payment_methods WHERE company_id=${c.actor.companyId} AND id=${p.payment_method_id}::uuid AND active AND deleted_at IS NULL FOR SHARE NOWAIT`.execute(
          c.transaction,
        )
      ).rows[0];
      if (
        !counter ||
        !m ||
        m.version_no !== p.expected_method_version ||
        // PAY-NC-01a (NC-01): transfer bank and static QRIS are enabled per counter the same way.
        !COUNTER_METHOD_TYPES.includes(m.method_type) ||
        m.creates_deposit !== false ||
        m.creates_receivable !== false
      )
        throw conflict('Canonical counter payment method/counter unavailable or changed');
      const used = (
        await sql<{
          used: boolean;
        }>`SELECT EXISTS(SELECT 1 FROM payment_method_contexts WHERE company_id=${c.actor.companyId} AND (id=${p.configuration_id}::uuid OR (payment_method_id=${p.payment_method_id}::uuid AND branch_id=${p.branch_id}::uuid AND counter_id=${p.counter_id}::uuid AND active AND tstzrange(effective_from,effective_to,'[)') && tstzrange(${p.effective_from}::timestamptz,${p.effective_to}::timestamptz,'[)')))) AS used`.execute(
          c.transaction,
        )
      ).rows[0];
      if (used?.used !== false)
        throw conflict('Cash context identity or effective range unavailable');
    } else {
      if (p.period_pattern !== 'NONE' && !p.prefix_template.includes('{PERIOD}'))
        throw conflict('Resetting number format requires explicit period');
      const preview = renderDocumentNumber(
        p.prefix_template,
        '9223372036854775807',
        b.code,
        p.period_pattern === 'NONE' ? 'NONE' : p.period_pattern === 'YYYY' ? '9999' : '999912',
      );
      if (preview.length > 64) throw conflict('Document number exceeds canonical length');
      const used = (
        await sql<{
          used: boolean;
        }>`SELECT EXISTS(SELECT 1 FROM document_sequences WHERE company_id=${c.actor.companyId} AND (id=${p.configuration_id}::uuid OR (branch_id=${p.branch_id}::uuid AND document_type=${proposedDocumentType(p)} AND active AND deleted_at IS NULL AND tstzrange(effective_from,effective_to,'[)') && tstzrange(${p.effective_from}::timestamptz,${p.effective_to}::timestamptz,'[)')))) AS used`.execute(
          c.transaction,
        )
      ).rows[0];
      if (used?.used !== false)
        throw conflict('Document sequence identity or effective range unavailable');
    }
  }
  matchesPolicyCondition(_c: ApprovalAdapterContext, _p: JsonValue, condition: JsonValue) {
    if (
      !condition ||
      typeof condition !== 'object' ||
      Array.isArray(condition) ||
      Object.keys(condition).length
    )
      throw conflict('Configuration policy condition unsupported');
    return Promise.resolve(true);
  }
  safeSubjectSummary(c: ApprovalAdapterContext): Promise<JsonValue> {
    return Promise.resolve({
      ...(c.subject.data as State).anchor,
      created: (c.subject.data as State).existing,
    });
  }
  renderSafeProposedChange(c: ApprovalAdapterContext, p: JsonValue) {
    return this.canonicalizeProposal(c, p);
  }
  async acquireSubjectLock(c: ApprovalAdapterContext) {
    const a = (c.subject.data as State).anchor;
    if (this.kind === 'METHOD_CONTEXT')
      await sql`SELECT id FROM payment_methods WHERE company_id=${c.actor.companyId} AND id=${a.payment_method_id}::uuid FOR UPDATE NOWAIT`.execute(
        c.transaction,
      );
    else
      await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`f4-number:${c.actor.companyId}:PAYMENT_RECEIPT`},0))`.execute(
        c.transaction,
      );
  }
  async activateApprovedProposal(
    c: ApprovalAdapterContext,
    value: JsonValue,
    version: number,
  ): Promise<ApprovalSubjectActivationResult> {
    await this.validateProposal(c, value, version);
    const p = configProposalSchema.parse(value);
    // Request row is already held by F0-B. Deferred DB constraint observes APPROVED
    // only after the engine records its decision; no direct public activation route.
    const requests = await sql<{
      id: string;
    }>`SELECT id FROM approval_requests WHERE company_id=${c.actor.companyId} AND subject_type=${this.subjectType} AND subject_id=${c.subjectId}::uuid AND action_code=${c.actionCode} AND status IN ('PENDING','IN_REVIEW') AND payload_schema_version=1 AND proposed_payload_json=${JSON.stringify(p)}::jsonb FOR SHARE NOWAIT`.execute(
      c.transaction,
    );
    if (requests.rows.length !== 1) throw conflict('Matching live approval request unavailable');
    const requestId = uuid.parse(requests.rows[0]!.id);
    let rows: unknown[];
    if (p.kind === 'METHOD_CONTEXT')
      rows = (
        await sql`INSERT INTO payment_method_contexts(id,company_id,payment_method_id,branch_id,counter_id,version_no,active,direct_post_enabled,effective_from,effective_to,approval_request_id) VALUES(${p.configuration_id},${c.actor.companyId},${p.payment_method_id},${p.branch_id},${p.counter_id},1,true,true,${p.effective_from}::timestamptz,${p.effective_to}::timestamptz,${requestId}) RETURNING id,version_no`.execute(
          c.transaction,
        )
      ).rows;
    else {
      // Same canonical key as DocumentNumberService for this document type.
      await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`f4-number:${c.actor.companyId}:${proposedDocumentType(p)}`},0))`.execute(
        c.transaction,
      );
      rows = (
        await sql`INSERT INTO document_sequences(id,company_id,branch_id,document_type,prefix_template,period_pattern,reset_policy,effective_from,effective_to,last_value,active,created_by,updated_by,approval_request_id) VALUES(${p.configuration_id},${c.actor.companyId},${p.branch_id},${proposedDocumentType(p)},${p.prefix_template},${p.period_pattern},${p.period_pattern === 'NONE' ? 'NONE' : p.period_pattern === 'YYYY' ? 'YEARLY' : 'MONTHLY'},${p.effective_from}::timestamptz,${p.effective_to}::timestamptz,0,true,${c.actor.userId},${c.actor.userId},${requestId}) RETURNING id,version_no`.execute(
          c.transaction,
        )
      ).rows;
    }
    const inserted = z
      .object({ id: uuid, version_no: z.literal(1) })
      .strict()
      .parse(rows[0]);
    if (rows.length !== 1 || inserted.id !== c.subjectId)
      throw conflict('Activated configuration receipt unavailable');
    const receipt = {
      configuration_id: inserted.id,
      approval_request_id: requestId,
      version_no: 1,
      kind: this.kind,
    };
    const event =
      this.kind === 'METHOD_CONTEXT'
        ? 'master.payment_method.context_created'
        : 'admin.document_sequence.created';
    return {
      subject: {
        ...c.subject,
        versionNo: 1,
        data: { ...(c.subject.data as State), existing: true },
      },
      safeResult: receipt,
      audit: { action: event, after: { ...receipt, ...p } as JsonValue },
      event: {
        aggregateType:
          this.kind === 'METHOD_CONTEXT' ? 'payment_method_context' : 'document_sequence',
        aggregateId: c.subjectId,
        eventType: event,
        payload: receipt,
      },
    };
  }
}
@Injectable()
export class CashContextConfigurationAdapter extends ConfigurationAdapter {
  constructor(registry: ApprovalSubjectAdapterRegistry, access: AccessPolicyService) {
    super('METHOD_CONTEXT', registry, access);
  }
}
@Injectable()
export class ReceiptSequenceConfigurationAdapter extends ConfigurationAdapter {
  constructor(registry: ApprovalSubjectAdapterRegistry, access: AccessPolicyService) {
    super('RECEIPT_SEQUENCE', registry, access);
  }
}
