import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { JsonValue } from '@tbpsr/database';
import { sql } from 'kysely';
import { AppError } from '../../common/contracts.js';
import {
  ApprovalSubjectAdapterRegistry,
  type ApprovalAdapterContext,
  type ApprovalSubjectActivationResult,
  type ApprovalSubjectAdapter,
  type ApprovalSubjectState,
} from '../approvals/approval-subject-adapter.js';
import {
  INVOICE_POST,
  INVOICE_SUBJECT,
  SupplierInvoiceService,
} from './supplier-invoice.service.js';

// AP-01 (BR-08.07, CMD-09): a supplier invoice that does not match its PO/goods receipt is posted
// only after an independent Pemeriksa approves the variance. The maker (payable.invoice.post)
// requests by posting; activation posts the payable (never stock).
type Row = Awaited<ReturnType<SupplierInvoiceService['invoiceRow']>>;
@Injectable()
export class SupplierInvoiceApprovalAdapter implements ApprovalSubjectAdapter, OnModuleInit {
  readonly subjectType = INVOICE_SUBJECT;
  readonly module = 'purchasing';
  readonly supportedActionCodes = [INVOICE_POST];
  readonly requiresSubjectVersion = true;
  readonly requiresIndependentChecker = true;
  constructor(
    readonly registry: ApprovalSubjectAdapterRegistry,
    readonly service: SupplierInvoiceService,
  ) {}
  onModuleInit() {
    this.registry.register(this);
  }
  makerPermission() {
    return INVOICE_POST;
  }
  supportsPayloadSchemaVersion(_action: string, version: number) {
    return version === 1;
  }
  private row(context: ApprovalAdapterContext) {
    return context.subject.data as Row;
  }
  async readSubject(
    trx: ApprovalAdapterContext['transaction'],
    input: { actor: ApprovalAdapterContext['actor']; subjectId: string },
  ): Promise<ApprovalSubjectState | null> {
    try {
      const row = await this.service.invoiceRow(trx, input.actor.companyId, input.subjectId);
      return {
        companyId: row.company_id,
        versionNo: row.version_no,
        scope: { scopeType: 'BRANCH', scopeId: row.branch_id, branchId: row.branch_id },
        data: JSON.parse(JSON.stringify(row)) as JsonValue,
      };
    } catch (error) {
      if (error instanceof AppError && error.status === 404) return null;
      throw error;
    }
  }
  // The requester sees their own invoice; a checker needs invoice read access in the branch.
  async authorizeSubjectRead(context: ApprovalAdapterContext) {
    const row = this.row(context),
      access = this.service.kernel.access;
    if (context.actor.userId === row.created_by) return true;
    // The Pemeriksa named by the request's policy step may read it without invoice access.
    const roles = (await access.roles(context.actor, context.transaction)).flatMap((role) =>
      typeof role.id === 'string' ? [role.id] : [],
    );
    const assigned =
      roles.length > 0 &&
      (
        await sql`SELECT r.id FROM approval_requests r,LATERAL jsonb_array_elements(r.policy_snapshot_json->'steps') step
          WHERE r.company_id=${context.actor.companyId} AND r.subject_type=${INVOICE_SUBJECT}
            AND r.subject_id=${context.subjectId} AND step->>'approver_role_id' IN (${sql.join(roles)}) LIMIT 1`.execute(
          context.transaction,
        )
      ).rows.length > 0;
    if (
      !assigned &&
      !(await access.hasPermission(context.actor, 'payable.invoice.read', context.transaction))
    )
      return false;
    return access.isContextAllowed(
      await access.scopes(context.actor, context.transaction),
      context.actor.companyId,
      row.branch_id,
    );
  }
  async canonicalizeProposal(context: ApprovalAdapterContext, proposal: unknown) {
    void proposal;
    return this.service.canonical(context.transaction, this.row(context)) as Promise<JsonValue>;
  }
  async validateProposal(context: ApprovalAdapterContext, proposal: JsonValue, version: number) {
    const hash = this.service.kernel.idempotency.requestHash.bind(this.service.kernel.idempotency);
    if (
      version !== 1 ||
      hash(proposal) !== hash(await this.canonicalizeProposal(context, proposal))
    )
      throw new AppError(
        409,
        'STATE_CONFLICT',
        'Tagihan supplier berubah sejak diajukan; ajukan ulang.',
      );
  }
  matchesPolicyCondition(
    _context: ApprovalAdapterContext,
    _proposal: JsonValue,
    condition: JsonValue,
  ): Promise<boolean> {
    return Promise.resolve(
      condition !== null &&
        typeof condition === 'object' &&
        !Array.isArray(condition) &&
        Object.keys(condition).length === 0,
    );
  }
  safeSubjectSummary(context: ApprovalAdapterContext): Promise<JsonValue> {
    return this.service.describe(context.transaction, this.row(context));
  }
  renderSafeProposedChange(context: ApprovalAdapterContext, proposal: JsonValue) {
    void proposal;
    return this.service.describe(context.transaction, this.row(context)) as Promise<JsonValue>;
  }
  async acquireSubjectLock(context: ApprovalAdapterContext) {
    await this.service.lock(context.transaction, context.actor.companyId, context.subjectId);
  }
  async activateApprovedProposal(
    context: ApprovalAdapterContext,
    proposal: JsonValue,
    version: number,
  ): Promise<ApprovalSubjectActivationResult> {
    await this.validateProposal(context, proposal, version);
    const result = await this.service.activate(
      context.transaction,
      context.actor,
      context.subjectId,
    );
    const subject = (await this.readSubject(context.transaction, {
      actor: context.actor,
      subjectId: context.subjectId,
    }))!;
    const safe = JSON.parse(JSON.stringify(result)) as Record<string, JsonValue>;
    return {
      subject,
      safeResult: safe,
      audit: {
        action: 'supplier.invoice.approved',
        before: { status: 'PENDING_APPROVAL' },
        after: safe,
      },
      event: {
        aggregateType: 'supplier_invoice',
        aggregateId: context.subjectId,
        eventType: 'supplier.invoice.approved',
        payload: safe,
      },
    };
  }
}
