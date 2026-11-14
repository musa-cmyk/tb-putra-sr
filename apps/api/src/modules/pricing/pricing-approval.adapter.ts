import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { JsonValue } from '@tbpsr/database';
import { sql } from 'kysely';
import { z } from 'zod';
import { AppError } from '../../common/contracts.js';
import {
  ApprovalSubjectAdapterRegistry,
  type ApprovalSubjectAdapter,
  type ApprovalAdapterContext,
  type ApprovalSubjectActivationResult,
} from '../approvals/approval-subject-adapter.js';
import { PricingService, pricingParent, type PricingRow } from './pricing.service.js';
import { priceItemCreate, priceItemFields } from './pricing.schemas.js';
export const PRICE_SUBJECT = 'master.price_list_item',
  PRICE_ACTION = 'master.price_list.activate_item';
const proposalSchema = priceItemFields
  .extend({
    price_list_id: z.string().uuid(),
    price_list_version_no: z.number().int().positive(),
    reason: z.string().trim().min(1).max(1000),
  })
  .strict();
const contractProposalSchema = proposalSchema
  .extend({
    contract_customer_id: z.string().uuid(),
    contract_reference: z.string().trim().min(1).max(120),
    contract_branch_id: z.string().uuid().nullable(),
  })
  .strict();
@Injectable()
export class PricingApprovalAdapter implements ApprovalSubjectAdapter, OnModuleInit {
  readonly subjectType = PRICE_SUBJECT;
  readonly module = 'master';
  readonly supportedActionCodes = [PRICE_ACTION];
  readonly requiresSubjectVersion = true;
  readonly requiresIndependentChecker = true;
  constructor(
    readonly registry: ApprovalSubjectAdapterRegistry,
    readonly service: PricingService,
  ) {}
  onModuleInit() {
    this.registry.register(this);
  }
  makerPermission() {
    return 'master.price_list.update';
  }
  supportsPayloadSchemaVersion(_action: string, version: number) {
    return version === 1 || version === 2;
  }
  async readSubject(
    trx: ApprovalAdapterContext['transaction'],
    input: { actor: ApprovalAdapterContext['actor']; subjectId: string },
  ) {
    let row: PricingRow;
    try {
      row = await this.service.row(trx, input.actor, input.subjectId, true);
    } catch (error) {
      if (error instanceof AppError && error.status === 404) return null;
      throw error;
    }
    return {
      companyId: row.company_id,
      versionNo: row.version_no,
      scope: row.branch_id
        ? { scopeType: 'BRANCH' as const, scopeId: row.branch_id, branchId: row.branch_id }
        : { scopeType: 'COMPANY' as const, scopeId: row.company_id },
      data: row,
    };
  }
  async authorizeSubjectRead(context: ApprovalAdapterContext) {
    if ((context.subject.data as PricingRow).company_id !== context.actor.companyId) return false;
    const permissions = await this.service.access.permissions(context.actor, context.transaction);
    if (
      permissions.includes('master.price_list.read') ||
      permissions.includes('master.price_list.update')
    )
      return true;
    const roles = await this.service.access.roles(context.actor, context.transaction);
    const ids = roles.flatMap((r) => (typeof r.id === 'string' ? [r.id] : []));
    if (!ids.length) return false;
    return Boolean(
      (
        await sql`SELECT r.id FROM approval_requests r,
      LATERAL jsonb_array_elements(r.policy_snapshot_json->'steps') step
      WHERE r.company_id=${context.actor.companyId} AND r.subject_type=${PRICE_SUBJECT} AND r.subject_id=${context.subjectId}
      AND step->>'approver_role_id' IN (${sql.join(ids)}) LIMIT 1`.execute(context.transaction)
      ).rows[0],
    );
  }
  canonicalizeProposal(_context: ApprovalAdapterContext, input: unknown): Promise<JsonValue> {
    return Promise.resolve(z.union([proposalSchema, contractProposalSchema]).parse(input));
  }
  async validateProposal(context: ApprovalAdapterContext, input: JsonValue, version: number) {
    if (version !== 1 && version !== 2)
      throw new AppError(409, 'STATE_CONFLICT', 'Pricing payload version is unsupported');
    const proposal = (version === 2 ? contractProposalSchema : proposalSchema).parse(input),
      item = context.subject.data as PricingRow;
    const parent = await this.service.row(context.transaction, context.actor, pricingParent(item));
    if (parent.customer_id) {
      const contract = contractProposalSchema.parse(input);
      if (
        version !== 2 ||
        contract.contract_customer_id !== parent.customer_id ||
        contract.contract_reference !== parent.contract_reference ||
        contract.contract_branch_id !== parent.branch_id
      )
        throw new AppError(409, 'STATE_CONFLICT', 'Contract applicability differs from approval');
    } else if (version === 2) {
      throw new AppError(409, 'STATE_CONFLICT', 'Contract proposal requires a contract parent');
    }
    if (
      item.active ||
      parent.version_no !== proposal.price_list_version_no ||
      proposal.price_list_id !== parent.id
    )
      throw new AppError(409, 'STATE_CONFLICT', 'Price proposal lineage or list version changed');
    for (const key of Object.keys(priceItemFields.shape))
      if (item[key] !== proposal[key as keyof typeof proposal])
        throw new AppError(
          409,
          'VERSION_CONFLICT',
          'Price draft differs from the approval snapshot',
        );
    const validatedItem = priceItemCreate.parse(
      Object.fromEntries(
        Object.keys(priceItemFields.shape).map((k) => [k, proposal[k as keyof typeof proposal]]),
      ),
    );
    await this.service.validatePredecessor(
      context.transaction,
      context.actor,
      parent,
      validatedItem,
    );
    await this.service.validateItem(
      context.transaction,
      context.actor,
      parent,
      priceItemCreate.parse(
        Object.fromEntries(
          Object.keys(priceItemFields.shape).map((k) => [k, proposal[k as keyof typeof proposal]]),
        ),
      ),
    );
  }
  matchesPolicyCondition(
    _context: ApprovalAdapterContext,
    _proposal: JsonValue,
    condition: JsonValue,
  ) {
    if (
      condition === null ||
      Array.isArray(condition) ||
      typeof condition !== 'object' ||
      Object.keys(condition).length !== 0
    )
      throw new AppError(409, 'STATE_CONFLICT', 'Pricing policy condition is unsupported');
    return Promise.resolve(true);
  }
  safeSubjectSummary(context: ApprovalAdapterContext): Promise<JsonValue> {
    const row = context.subject.data as PricingRow;
    return Promise.resolve({
      price_list_id: row.price_list_id ?? null,
      sku_id: row.sku_id ?? null,
      unit_id: row.unit_id ?? null,
    });
  }
  async renderSafeProposedChange(context: ApprovalAdapterContext, proposal: JsonValue) {
    const permissions = await this.service.access.permissions(context.actor, context.transaction);
    if (
      permissions.includes('master.price_list.read') ||
      permissions.includes('master.price_list.update')
    )
      return proposal;
    const roles = await this.service.access.roles(context.actor, context.transaction);
    const ids = roles.flatMap((r) => (typeof r.id === 'string' ? [r.id] : []));
    // Subject-level historical visibility never grants exposure to a different
    // price proposal captured under another checker role.
    const authorized =
      ids.length &&
      (
        await sql`SELECT r.id FROM approval_requests r,
      LATERAL jsonb_array_elements(r.policy_snapshot_json->'steps') step
      WHERE r.company_id=${context.actor.companyId} AND r.subject_type=${PRICE_SUBJECT} AND r.subject_id=${context.subjectId}
      AND r.proposed_payload_json=${JSON.stringify(proposal)}::jsonb
      AND step->>'approver_role_id' IN (${sql.join(ids)}) LIMIT 1`.execute(context.transaction)
      ).rows[0];
    if (!authorized)
      throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Approval request was not found');
    return proposal;
  }
  async acquireSubjectLock(context: ApprovalAdapterContext) {
    const row = context.subject.data as PricingRow;
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`pricing-list:${context.actor.companyId}:${pricingParent(row)}`},0))`.execute(
      context.transaction,
    );
    await this.service.row(context.transaction, context.actor, pricingParent(row), false, true);
    await this.service.row(context.transaction, context.actor, context.subjectId, true, true);
  }
  async activateApprovedProposal(
    context: ApprovalAdapterContext,
    proposal: JsonValue,
    version: number,
  ): Promise<ApprovalSubjectActivationResult> {
    await this.validateProposal(context, proposal, version);
    const frozen = (version === 2 ? contractProposalSchema : proposalSchema).parse(proposal);
    const prior = frozen.supersedes_price_item_id
      ? await this.service.row(
          context.transaction,
          context.actor,
          frozen.supersedes_price_item_id,
          true,
          true,
        )
      : null;
    if (prior)
      await sql`UPDATE price_list_items SET effective_to=${frozen.effective_from}::timestamptz,version_no=version_no+1,updated_at=now(),updated_by=${context.actor.userId} WHERE company_id=${context.actor.companyId} AND id=${prior.id}`.execute(
        context.transaction,
      );
    await sql`UPDATE price_list_items SET active=true,version_no=version_no+1,updated_at=now(),updated_by=${context.actor.userId} WHERE company_id=${context.actor.companyId} AND id=${context.subjectId}`.execute(
      context.transaction,
    );
    const row = await this.service.row(context.transaction, context.actor, context.subjectId, true);
    return {
      subject: { ...context.subject, versionNo: row.version_no, data: row },
      safeResult: row,
      audit: {
        action: PRICE_ACTION,
        before: { id: row.id, version_no: context.subject.versionNo, active: false },
        after: {
          id: row.id,
          version_no: row.version_no,
          active: true,
          reason: frozen.reason,
          superseded: prior
            ? {
                id: prior.id,
                version_no: prior.version_no,
                prior_effective_to: prior.effective_to,
                effective_to: frozen.effective_from,
              }
            : null,
        },
      },
      event: {
        aggregateType: PRICE_SUBJECT,
        aggregateId: row.id,
        eventType: 'master.price.changed',
        payload: {
          active: true,
          version_no: row.version_no,
          reason: frozen.reason,
          superseded_item_id: prior?.id ?? null,
          effective_from: frozen.effective_from,
        },
      },
    };
  }
}
