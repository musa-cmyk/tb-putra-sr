import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { DatabaseSchema, JsonValue } from '@tbpsr/database';
import { sql, type Transaction } from 'kysely';
import { z } from 'zod';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { AccessPolicyService } from '../identity-access/access-policy.service.js';
import {
  ApprovalSubjectAdapterRegistry,
  type ApprovalAdapterContext,
  type ApprovalSubjectAdapter,
  type ApprovalSubjectState,
  type ApprovalSubjectActivationResult,
} from '../approvals/approval-subject-adapter.js';
import { uuid } from './cash-payment-contract.js';
import { paymentMethodRecord } from './payment-method-read.service.js';
import { paymentMethodNameInput, paymentMethodNameReceipt } from './payment-method-name.service.js';
export const PAYMENT_METHOD_NAME_SUBJECT = 'payment_method';
export const PAYMENT_METHOD_NAME_ACTION = 'master.payment_method.update';
export const paymentMethodNameProposal = paymentMethodNameInput
  .extend({
    method_id: uuid,
    previous_name: z.string().min(1).max(96),
    expected_version: z.number().int().positive().max(2147483646),
  })
  .strict();
const contextSchema = z
  .object({
    selected_branch_id: uuid.nullable(),
    selected_warehouse_id: uuid.nullable(),
    selected_counter_id: uuid.nullable(),
  })
  .strict();
const conflict = (message: string) => new AppError(409, 'STATE_CONFLICT', message, false);
@Injectable()
export class PaymentMethodNameApprovalAdapter implements ApprovalSubjectAdapter, OnModuleInit {
  readonly subjectType = PAYMENT_METHOD_NAME_SUBJECT;
  readonly module = 'master.payment_method';
  readonly supportedActionCodes = [PAYMENT_METHOD_NAME_ACTION];
  readonly requiresSubjectVersion = true;
  // Noncritical correction follows the captured policy's separation rules; no new
  // global self-approval/checker rule is imposed by this domain adapter.
  readonly requiresIndependentChecker = false;
  constructor(
    private readonly registry: ApprovalSubjectAdapterRegistry,
    private readonly access: AccessPolicyService,
  ) {}
  onModuleInit() {
    this.registry.register(this);
  }
  makerPermission(action: string) {
    if (action !== PAYMENT_METHOD_NAME_ACTION) throw conflict('Name correction action unsupported');
    return PAYMENT_METHOD_NAME_ACTION;
  }
  supportsPayloadSchemaVersion(action: string, version: number) {
    return action === PAYMENT_METHOD_NAME_ACTION && version === 1;
  }
  async readSubject(
    trx: Transaction<DatabaseSchema>,
    input: { actor: ActorContext; subjectId: string; actionCode: string },
  ): Promise<ApprovalSubjectState | null> {
    this.makerPermission(input.actionCode);
    const id = uuid.parse(input.subjectId),
      rows =
        await sql<unknown>`SELECT m.id,m.company_id,m.code,m.name,m.method_type,m.requires_reference,m.creates_receivable,m.creates_deposit,m.settlement_account_code,m.active,m.version_no FROM payment_methods m WHERE m.company_id=${input.actor.companyId}::uuid AND m.id=${id}::uuid AND m.deleted_at IS NULL`.execute(
          trx,
        );
    if (!rows.rows.length) return null;
    const parsed = z.array(paymentMethodRecord).length(1).safeParse(rows.rows);
    if (
      !parsed.success ||
      parsed.data[0]!.id !== id ||
      parsed.data[0]!.company_id !== input.actor.companyId
    )
      throw conflict('Name correction subject unavailable');
    const record = parsed.data[0]!;
    return {
      companyId: record.company_id,
      versionNo: record.version_no,
      scope: { scopeType: 'COMPANY', scopeId: record.company_id },
      data: record,
    };
  }
  async authorizeSubjectRead(c: ApprovalAdapterContext) {
    const record = paymentMethodRecord.safeParse(c.subject.data);
    if (
      c.actionCode !== PAYMENT_METHOD_NAME_ACTION ||
      !record.success ||
      c.actor.companyId !== c.subject.companyId ||
      record.data.company_id !== c.actor.companyId ||
      record.data.id !== c.subjectId ||
      c.subject.scope.scopeType !== 'COMPANY' ||
      c.subject.scope.scopeId !== c.actor.companyId ||
      c.subject.versionNo !== record.data.version_no
    )
      return false;
    // F0-B owns current identity/approval permission/step role checks. This port
    // additionally checks global master and current selected-context visibility,
    // without incorrectly requiring the checker's maker update permission.
    const session =
      await sql<unknown>`SELECT selected_branch_id,selected_warehouse_id,selected_counter_id FROM user_sessions WHERE company_id=${c.actor.companyId} AND id=${c.actor.sessionId} AND user_id=${c.actor.userId} AND security_epoch=${c.actor.securityEpoch} AND status='ACTIVE' AND revoked_at IS NULL AND idle_expires_at>now() AND absolute_expires_at>now() FOR SHARE NOWAIT`.execute(
        c.transaction,
      );
    if (session.rows.length !== 1) return false;
    const parsed = contextSchema.safeParse(session.rows[0]);
    if (!parsed.success) return false;
    const scopes = await this.access.scopes(c.actor, c.transaction),
      context = parsed.data;
    return (
      this.access.isContextAllowed(scopes, c.actor.companyId) &&
      this.access.isContextAllowed(
        scopes,
        c.actor.companyId,
        context.selected_branch_id,
        context.selected_warehouse_id,
        context.selected_counter_id,
      )
    );
  }
  canonicalizeProposal(c: ApprovalAdapterContext, value: unknown): Promise<JsonValue> {
    const p = paymentMethodNameProposal.parse(value),
      record = paymentMethodRecord.parse(c.subject.data);
    this.makerPermission(c.actionCode);
    if (
      p.method_id !== c.subjectId ||
      p.method_id !== record.id ||
      p.expected_version !== c.subject.versionNo ||
      p.expected_version !== record.version_no ||
      p.previous_name !== record.name ||
      record.company_id !== c.actor.companyId
    )
      throw new AppError(409, 'VERSION_CONFLICT', 'Name correction proposal binding changed');
    return Promise.resolve(p);
  }
  async validateProposal(c: ApprovalAdapterContext, value: JsonValue, version: number) {
    if (!this.supportsPayloadSchemaVersion(c.actionCode, version))
      throw conflict('Name correction payload version unsupported');
    if (!(await this.authorizeSubjectRead(c)))
      throw new AppError(
        403,
        'SCOPE_FORBIDDEN',
        'Name correction subject is outside current authority',
      );
    await this.canonicalizeProposal(c, value);
  }
  matchesPolicyCondition(_c: ApprovalAdapterContext, _value: JsonValue, condition: JsonValue) {
    if (
      !condition ||
      typeof condition !== 'object' ||
      Array.isArray(condition) ||
      Object.keys(condition).length
    )
      throw conflict('Name correction policy condition unsupported');
    return Promise.resolve(true); // Only the existing explicit unconditional condition is supported.
  }
  safeSubjectSummary(c: ApprovalAdapterContext): Promise<JsonValue> {
    const r = paymentMethodRecord.parse(c.subject.data);
    return Promise.resolve({
      id: r.id,
      code: r.code,
      name: r.name,
      method_type: r.method_type,
      version_no: r.version_no,
    });
  }
  renderSafeProposedChange(c: ApprovalAdapterContext, value: JsonValue): Promise<JsonValue> {
    const p = paymentMethodNameProposal.parse(value);
    if (p.method_id !== c.subjectId || c.subject.companyId !== c.actor.companyId)
      throw conflict('Name correction review binding differs');
    // Historical review uses the frozen proposal, not the now-updated method name/version.
    return Promise.resolve(p);
  }
  async acquireSubjectLock(c: ApprovalAdapterContext) {
    const rows = await sql<{
      id: string;
    }>`SELECT id FROM payment_methods WHERE company_id=${c.actor.companyId}::uuid AND id=${c.subjectId}::uuid AND deleted_at IS NULL FOR UPDATE NOWAIT`.execute(
      c.transaction,
    );
    if (rows.rows.length !== 1 || rows.rows[0]!.id !== c.subjectId)
      throw conflict('Name correction lock target unavailable');
  }
  async activateApprovedProposal(
    c: ApprovalAdapterContext,
    value: JsonValue,
    version: number,
  ): Promise<ApprovalSubjectActivationResult> {
    await this.validateProposal(c, value, version);
    const p = paymentMethodNameProposal.parse(value);
    // The core owns the request/action lock and invokes this callback only on
    // final approval. Bind to that exact live immutable proposal, never CASH context.
    const request = await sql<{
      id: string;
    }>`SELECT id FROM approval_requests WHERE company_id=${c.actor.companyId} AND subject_type=${this.subjectType} AND subject_id=${c.subjectId}::uuid AND action_code=${c.actionCode} AND scope_type='COMPANY' AND scope_id=${c.actor.companyId}::uuid AND subject_version_no=${p.expected_version} AND status IN ('PENDING','IN_REVIEW') AND (expires_at IS NULL OR expires_at>clock_timestamp()) AND payload_schema_version=1 AND proposed_payload_json=${JSON.stringify(p)}::jsonb FOR SHARE NOWAIT`.execute(
      c.transaction,
    );
    if (request.rows.length !== 1)
      throw conflict('Matching live name correction request unavailable');
    const approvalId = uuid.parse(request.rows[0]!.id);
    const rows =
      await sql<unknown>`UPDATE payment_methods SET name=${p.name},version_no=version_no+1,updated_at=now(),updated_by=${c.actor.userId} WHERE company_id=${c.actor.companyId}::uuid AND id=${p.method_id}::uuid AND version_no=${p.expected_version} AND name=${p.previous_name} AND deleted_at IS NULL RETURNING id,name,version_no`.execute(
        c.transaction,
      );
    const receipt = z.array(paymentMethodNameReceipt).length(1).safeParse(rows.rows);
    if (
      !receipt.success ||
      receipt.data[0]!.id !== c.subjectId ||
      receipt.data[0]!.name !== p.name ||
      receipt.data[0]!.version_no !== p.expected_version + 1
    )
      throw new AppError(409, 'VERSION_CONFLICT', 'Name correction result changed');
    const result = receipt.data[0]!,
      after = {
        ...result,
        approval_request_id: approvalId,
        changed_fields: ['name'],
        comment: p.comment,
        meaning_unchanged: true,
      };
    return {
      subject: {
        ...c.subject,
        versionNo: result.version_no,
        data: {
          ...paymentMethodRecord.parse(c.subject.data),
          name: result.name,
          version_no: result.version_no,
        },
      },
      safeResult: { ...result, approval_request_id: approvalId },
      audit: {
        action: 'master.payment_method.updated',
        before: { name: p.previous_name, version_no: p.expected_version },
        after,
      },
      event: {
        aggregateType: 'payment_method',
        aggregateId: c.subjectId,
        eventType: 'master.payment_method.updated',
        payload: { resource: result, approval_request_id: approvalId, changed_fields: ['name'] },
      },
    };
  }
}
