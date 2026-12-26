import { Injectable } from '@nestjs/common';
import type { ApprovalScopeType, DatabaseSchema, JsonValue } from '@tbpsr/database';
import type { Transaction } from 'kysely';
import type { ActorContext } from '../../common/contracts.js';
import { AppError } from '../../common/contracts.js';

export interface ApprovalSubjectScope {
  scopeType: ApprovalScopeType;
  scopeId: string;
  branchId?: string | null;
  warehouseId?: string | null;
  counterId?: string | null;
}

export interface ApprovalSubjectState {
  companyId: string;
  versionNo: number | null;
  scope: ApprovalSubjectScope;
  data: unknown;
}

export interface ApprovalAdapterContext {
  transaction: Transaction<DatabaseSchema>;
  actor: ActorContext;
  actionCode: string;
  subjectId: string;
  subject: ApprovalSubjectState;
  /**
   * OWNER-DIRECT-01: set only by the approval engine, after it checked that the maker holds
   * `approval.owner.direct`. Domain adapters refuse a maker as checker unless this is true.
   */
  ownerDirect?: boolean;
}

/** OWNER-DIRECT-01: the store Owner may put their own request into effect, with a reason. */
export const OWNER_DIRECT_PERMISSION = 'approval.owner.direct';

export interface ApprovalSubjectDomainEvent {
  aggregateType: string;
  aggregateId: string;
  eventType: string;
  payload: Record<string, JsonValue>;
}

export interface ApprovalSubjectActivationResult {
  subject: ApprovalSubjectState;
  safeResult: JsonValue;
  audit: {
    action: string;
    before?: JsonValue;
    after?: JsonValue;
  };
  event: ApprovalSubjectDomainEvent;
}

export interface ApprovalSubjectAdapter {
  readonly subjectType: string;
  readonly module: string;
  readonly supportedActionCodes: readonly string[];
  readonly requiresSubjectVersion: boolean;
  readonly requiresIndependentChecker?: boolean;
  readonly domainCancellationPermission?: string;
  // Owner-approved additive capability. Only registered domain adapters can opt in;
  // APPROVE and CANCEL always retain the expected subject-version guard.
  readonly staleSubjectOutcomes?: readonly ('RETURN' | 'REJECT')[];

  // Optional registered domain outcome port. RETURN never activates a proposal.
  projectReturnedOutcome?(
    context: ApprovalAdapterContext,
    input: { approvalRequestId: string; comment: string },
  ): Promise<ApprovalSubjectActivationResult>;

  makerPermission(actionCode: string): string;
  supportsPayloadSchemaVersion(actionCode: string, schemaVersion: number): boolean;
  readSubject(
    transaction: Transaction<DatabaseSchema>,
    input: { actor: ActorContext; subjectId: string; actionCode: string },
  ): Promise<ApprovalSubjectState | null>;
  authorizeSubjectRead(context: ApprovalAdapterContext): Promise<boolean>;
  canonicalizeProposal(context: ApprovalAdapterContext, proposal: unknown): Promise<JsonValue>;
  validateProposal(
    context: ApprovalAdapterContext,
    proposal: JsonValue,
    schemaVersion: number,
  ): Promise<void>;
  matchesPolicyCondition(
    context: ApprovalAdapterContext,
    proposal: JsonValue,
    condition: JsonValue,
  ): Promise<boolean>;
  safeSubjectSummary(context: ApprovalAdapterContext): Promise<JsonValue>;
  renderSafeProposedChange(
    context: ApprovalAdapterContext,
    proposal: JsonValue,
  ): Promise<JsonValue>;
  acquireSubjectLock(context: ApprovalAdapterContext): Promise<void>;
  activateApprovedProposal(
    context: ApprovalAdapterContext,
    proposal: JsonValue,
    schemaVersion: number,
  ): Promise<ApprovalSubjectActivationResult>;
}

const codePattern = /^[a-z][a-z0-9_.-]{0,63}$/;

@Injectable()
export class ApprovalSubjectAdapterRegistry {
  private readonly adapters = new Map<string, ApprovalSubjectAdapter>();

  register(adapter: ApprovalSubjectAdapter): void {
    if (
      adapter.staleSubjectOutcomes?.length &&
      (adapter.subjectType !== 'public_site' ||
        adapter.module !== 'public' ||
        !adapter.requiresSubjectVersion ||
        !adapter.requiresIndependentChecker ||
        typeof adapter.projectReturnedOutcome === 'function' ||
        adapter.supportedActionCodes.some(
          (code) => code !== 'public.site.publish' && code !== 'public.site.unpublish',
        ) ||
        adapter.staleSubjectOutcomes.some(
          (outcome) => outcome !== 'RETURN' && outcome !== 'REJECT',
        ))
    )
      throw new Error(
        'Stale non-activating outcomes require the approved public_site adapter contract',
      );
    if (!codePattern.test(adapter.subjectType) || !codePattern.test(adapter.module)) {
      throw new Error('Approval adapter subject type and module must be canonical codes');
    }
    if (
      adapter.supportedActionCodes.length === 0 ||
      adapter.supportedActionCodes.some((code) => !codePattern.test(code))
    ) {
      throw new Error('Approval adapter must declare canonical action codes');
    }
    if (this.adapters.has(adapter.subjectType)) {
      throw new Error(`Approval adapter already registered for ${adapter.subjectType}`);
    }
    this.adapters.set(adapter.subjectType, adapter);
  }

  resolve(subjectType: string, actionCode: string): ApprovalSubjectAdapter {
    const adapter = this.adapters.get(subjectType);
    if (!adapter || !adapter.supportedActionCodes.includes(actionCode)) {
      throw new AppError(409, 'STATE_CONFLICT', 'Approval subject adapter is unavailable');
    }
    return adapter;
  }
}
