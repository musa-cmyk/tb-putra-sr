import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { DatabaseSchema, JsonValue } from '@tbpsr/database';
import { sql, type Transaction } from 'kysely';
import { z } from 'zod';
import { AppError, type ActorContext } from '../../common/contracts.js';
import {
  ApprovalSubjectAdapterRegistry,
  type ApprovalAdapterContext,
  type ApprovalSubjectAdapter,
  type ApprovalSubjectState,
  type ApprovalSubjectActivationResult,
} from '../approvals/approval-subject-adapter.js';
import { reasonCreateSchema, receiptSchema } from './reason-code-creation.js';

export const REASON_CREATION_SUBJECT = 'admin.reason_code_creation';
export const REASON_CREATION_ACTION = 'admin.reason_code.create';
export const reasonProposalSchema = reasonCreateSchema
  .extend({
    reason_code_id: z
      .string()
      .uuid()
      .transform((v) => v.toLowerCase()),
  })
  .strict();
const currentSchema = z
  .object({
    id: z.string().uuid(),
    module: z.string(),
    code: z.string(),
    version_no: z.number().int().positive(),
  })
  .strict();
type State = { existing: z.output<typeof currentSchema> | null };

@Injectable()
export class ReasonCodeApprovalAdapter implements ApprovalSubjectAdapter, OnModuleInit {
  readonly subjectType = REASON_CREATION_SUBJECT;
  readonly module = 'admin.reason_code';
  readonly supportedActionCodes = [REASON_CREATION_ACTION] as const;
  readonly requiresSubjectVersion = false; // Prospective UUID: no effective master row exists yet.
  readonly requiresIndependentChecker = true;
  constructor(private readonly registry: ApprovalSubjectAdapterRegistry) {}
  onModuleInit() {
    this.registry.register(this);
  }
  makerPermission(actionCode: string) {
    if (actionCode !== REASON_CREATION_ACTION)
      throw new AppError(409, 'STATE_CONFLICT', 'Reason creation action is unsupported');
    return REASON_CREATION_ACTION;
  }
  supportsPayloadSchemaVersion(actionCode: string, version: number) {
    return actionCode === REASON_CREATION_ACTION && version === 1;
  }
  async readSubject(
    transaction: Transaction<DatabaseSchema>,
    input: { actor: ActorContext; subjectId: string; actionCode: string },
  ): Promise<ApprovalSubjectState | null> {
    this.makerPermission(input.actionCode);
    const subjectId = z.string().uuid().parse(input.subjectId).toLowerCase();
    const company = await sql<{
      id: string;
    }>`SELECT id FROM companies WHERE id=${input.actor.companyId} AND active=true`.execute(
      transaction,
    );
    if (!company.rows[0]) return null;
    const row = (
      await sql<z.output<typeof currentSchema>>`SELECT id,module,code,version_no FROM reason_codes
      WHERE company_id=${input.actor.companyId} AND id=${subjectId}::uuid`.execute(transaction)
    ).rows[0];
    const existing = row ? currentSchema.safeParse(row) : null;
    if (existing && !existing.success)
      throw new AppError(503, 'DEPENDENCY_UNAVAILABLE', 'Reason creation subject is unavailable');
    const record = existing?.success ? existing.data : null;
    return {
      companyId: input.actor.companyId,
      versionNo: record?.version_no ?? null,
      scope: { scopeType: 'COMPANY', scopeId: input.actor.companyId },
      data: { existing: record } satisfies State,
    };
  }
  authorizeSubjectRead(context: ApprovalAdapterContext) {
    return Promise.resolve(
      context.subject.companyId === context.actor.companyId &&
        context.subject.scope.scopeType === 'COMPANY' &&
        context.subject.scope.scopeId === context.actor.companyId,
    );
  }
  canonicalizeProposal(context: ApprovalAdapterContext, proposal: unknown): Promise<JsonValue> {
    const parsed = reasonProposalSchema.parse(proposal);
    if (parsed.reason_code_id !== context.subjectId.toLowerCase())
      throw new AppError(409, 'STATE_CONFLICT', 'Reason proposal identity differs');
    return Promise.resolve(parsed);
  }
  async validateProposal(context: ApprovalAdapterContext, proposal: JsonValue, version: number) {
    if (!this.supportsPayloadSchemaVersion(context.actionCode, version))
      throw new AppError(409, 'STATE_CONFLICT', 'Reason proposal version is unsupported');
    const input = reasonProposalSchema.parse(proposal);
    if (
      input.reason_code_id !== context.subjectId.toLowerCase() ||
      !(await this.authorizeSubjectRead(context))
    )
      throw new AppError(409, 'STATE_CONFLICT', 'Reason proposal binding differs');
    const used = await sql<{ used: boolean }>`SELECT EXISTS(SELECT 1 FROM reason_codes
      WHERE company_id=${context.actor.companyId} AND (id=${input.reason_code_id}::uuid OR (module=${input.module} AND code=${input.code}))) AS used`.execute(
      context.transaction,
    );
    if (used.rows[0]?.used !== false)
      throw new AppError(409, 'STATE_CONFLICT', 'Reason module/code or identity is unavailable');
  }
  matchesPolicyCondition(
    _context: ApprovalAdapterContext,
    _proposal: JsonValue,
    condition: JsonValue,
  ) {
    // Existing unconditional-policy convention; never interpret unknown conditions as true/false.
    if (
      !condition ||
      typeof condition !== 'object' ||
      Array.isArray(condition) ||
      Object.keys(condition).length
    )
      throw new AppError(409, 'STATE_CONFLICT', 'Reason policy condition is unsupported');
    return Promise.resolve(true);
  }
  safeSubjectSummary(context: ApprovalAdapterContext): Promise<JsonValue> {
    const existing = (context.subject.data as State).existing;
    return Promise.resolve({
      reason_code_id: context.subjectId,
      created: existing !== null,
      ...(existing
        ? { module: existing.module, code: existing.code, version_no: existing.version_no }
        : {}),
    });
  }
  renderSafeProposedChange(
    context: ApprovalAdapterContext,
    proposal: JsonValue,
  ): Promise<JsonValue> {
    return this.canonicalizeProposal(context, proposal);
  }
  async acquireSubjectLock(context: ApprovalAdapterContext) {
    // F0-B request row -> canonical subject lock -> company reason creation lock -> uniqueness/insert.
    const key = `reason-code-creation:${context.actor.companyId}`;
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${key},0))`.execute(
      context.transaction,
    );
  }
  async activateApprovedProposal(
    context: ApprovalAdapterContext,
    proposal: JsonValue,
    version: number,
  ): Promise<ApprovalSubjectActivationResult> {
    await this.validateProposal(context, proposal, version);
    const input = reasonProposalSchema.parse(proposal);
    try {
      const row = (
        await sql`INSERT INTO reason_codes(id,company_id,module,code,name,requires_note,requires_attachment,created_by,updated_by)
        VALUES (${input.reason_code_id},${context.actor.companyId},${input.module},${input.code},${input.name},${input.requires_note},${input.requires_attachment},${context.actor.userId},${context.actor.userId})
        RETURNING id,module,code,version_no`.execute(context.transaction)
      ).rows[0];
      const parsed = receiptSchema.safeParse(row);
      if (
        !parsed.success ||
        parsed.data.id !== input.reason_code_id ||
        parsed.data.module !== input.module ||
        parsed.data.code !== input.code
      )
        throw new AppError(
          503,
          'DEPENDENCY_UNAVAILABLE',
          'Activated reason receipt is unavailable',
        );
      const receipt = parsed.data;
      return {
        subject: {
          companyId: context.actor.companyId,
          versionNo: 1,
          scope: context.subject.scope,
          data: { existing: receipt } satisfies State,
        },
        safeResult: receipt,
        audit: {
          action: 'admin.reason_code.created',
          after: {
            ...receipt,
            requires_note: input.requires_note,
            requires_attachment: input.requires_attachment,
          },
        },
        event: {
          aggregateType: 'reason_code',
          aggregateId: receipt.id,
          eventType: 'admin.reason_code.created',
          payload: {
            resource_id: receipt.id,
            version_no: 1,
            module: receipt.module,
            code: receipt.code,
          },
        },
      };
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === '23505')
        throw new AppError(409, 'STATE_CONFLICT', 'Reason module/code or identity is unavailable');
      throw error;
    }
  }
}
