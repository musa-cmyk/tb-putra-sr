import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { z } from 'zod';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { PricingService, type PricingTransaction } from './pricing.service.js';
import { PricingResolverService, pricingResolutionInput } from './pricing-resolver.service.js';
import { priceMoney } from './pricing.schemas.js';
import {
  assertCurrentManualProposal,
  freezeManualSnapshot,
  manualAuthoritySnapshot,
  manualDiscountSnapshot,
  manualNetAmounts,
  manualProposalHash,
  manualQuantity,
  moneyCents,
  type ManualPriceAuthority,
  type ManualPriceDiscount,
} from './manual-price.contract.js';
export type { ManualPriceAuthority, ManualPriceDiscount } from './manual-price.contract.js';

export const manualPriceInput = pricingResolutionInput
  .extend({
    sales_line_id: z.string().uuid(),
    expected_line_version: z.number().int().positive(),
    expected_price_item_id: z.string().uuid(),
    expected_price_version: z.number().int().positive(),
    expected_price_list_version: z.number().int().positive(),
    quantity: manualQuantity,
    price_override: priceMoney,
    reason_code_id: z.string().uuid(),
    note: z.string().trim().max(1000).nullable(),
    idempotency_key: z.string().min(8).max(200),
    approval_request_id: z.string().uuid().nullable().default(null),
  })
  .strict();
export type ManualPriceInput = z.infer<typeof manualPriceInput>;

// No live configuration workflow/limit shape/manual permission mapping exists.
// Absent configuration gives ZERO authority. Ports never accept request limits.
// Synthetic providers exercise only the internal boundary in disposable tests.
@Injectable()
export class ManualPriceAuthorityProvider {
  resolve(
    _trx: PricingTransaction,
    _actor: ActorContext,
    _input: ManualPriceInput,
  ): Promise<ManualPriceAuthority | null> {
    void _trx;
    void _actor;
    void _input;
    return Promise.resolve(null);
  }
}
@Injectable()
export class ManualPriceDiscountProvider {
  resolve(
    _trx: PricingTransaction,
    _actor: ActorContext,
    _input: ManualPriceInput,
  ): Promise<ManualPriceDiscount | null> {
    void _trx;
    void _actor;
    void _input;
    return Promise.resolve(null);
  }
}

@Injectable()
export class ManualPriceService {
  constructor(
    readonly pricing: PricingService,
    readonly resolver: PricingResolverService,
    readonly authority: ManualPriceAuthorityProvider,
    readonly discounts: ManualPriceDiscountProvider,
  ) {}

  async evaluate(actor: ActorContext, raw: unknown) {
    return this.pricing.db
      .transaction()
      .setIsolationLevel('repeatable read')
      .execute((trx) => this.evaluateWithinTransaction(actor, raw, trx));
  }

  async evaluateWithinTransaction(actor: ActorContext, raw: unknown, trx: PricingTransaction) {
    const result = await this.prepareWithinTransaction(actor, raw, trx);
    if (result.approval_requirement === 'BELOW_MINIMUM')
      throw new AppError(
        409,
        'APPROVAL_REQUIRED',
        'Net price below minimum requires special F0-B Sales approval; canonical Sales subject is unavailable',
      );
    return result;
  }

  // Prepare decision evidence ONLY. Not an authorized sale or persisted approval.
  // Future CMD-01/02 and F0-B must supply their same locked transaction.
  async prepareWithinTransaction(actor: ActorContext, raw: unknown, trx: PricingTransaction) {
    const input = manualPriceInput.parse(raw);
    const scopes = await this.pricing.authorize(trx, actor, 'sales.order.create');
    if (!this.pricing.access.isContextAllowed(scopes, actor.companyId, input.branch_id))
      throw new AppError(403, 'SCOPE_FORBIDDEN', 'Manual price branch is outside effective scope');
    const sessionContext = (
      await sql<{
        branch_id: string | null;
        warehouse_id: string | null;
        counter_id: string | null;
      }>`SELECT selected_branch_id branch_id,selected_warehouse_id warehouse_id,
      selected_counter_id counter_id FROM user_sessions WHERE company_id=${actor.companyId}
      AND id=${actor.sessionId}`.execute(trx)
    ).rows[0]!;
    if (sessionContext.branch_id !== input.branch_id)
      throw new AppError(
        403,
        'SCOPE_FORBIDDEN',
        'Manual price must use the current selected branch',
      );
    const {
      sales_line_id,
      expected_line_version,
      expected_price_item_id,
      expected_price_version,
      expected_price_list_version,
      quantity,
      price_override,
      reason_code_id,
      note,
      idempotency_key,
      approval_request_id,
      ...context
    } = input;
    const original = await this.resolver.resolveWithinTransaction(actor, context, trx);
    if (
      original.source.item_id !== expected_price_item_id ||
      original.source.item_version_no !== expected_price_version ||
      original.source.list_version_no !== expected_price_list_version
    )
      throw new AppError(
        409,
        'VERSION_CONFLICT',
        'Original price changed; resolve and review again',
      );
    const unit = (
      await sql<{ decimal_scale: number }>`SELECT decimal_scale FROM units
      WHERE company_id=${actor.companyId} AND id=${input.unit_id} FOR SHARE`.execute(trx)
    ).rows[0];
    if (!unit || /[1-9]/.test(quantity.split('.')[1]!.slice(unit.decimal_scale)))
      throw AppError.validation(
        'quantity',
        'INVALID_UNIT_PRECISION',
        'Quantity exceeds canonical unit precision',
      );
    const reason = (
      await sql<{
        id: string;
        version_no: number;
        module: string;
        code: string;
        requires_note: boolean;
        requires_attachment: boolean;
      }>`SELECT id,version_no,module,code,requires_note,requires_attachment
      FROM reason_codes WHERE company_id=${actor.companyId} AND id=${reason_code_id} AND active
      AND deleted_at IS NULL FOR SHARE`.execute(trx)
    ).rows[0];
    if (!reason)
      throw AppError.validation(
        'reason_code_id',
        'INVALID_REASON',
        'Active company-owned reason is required',
      );
    if (reason.requires_note && !note)
      throw AppError.validation('note', 'REQUIRED', 'This reason requires a note');
    if (reason.requires_attachment)
      throw new AppError(
        409,
        'STATE_CONFLICT',
        'Canonical Sales attachment linkage is unavailable',
      );
    if (approval_request_id)
      throw new AppError(
        409,
        'STATE_CONFLICT',
        'Sales line approval adapter and lineage are unavailable',
      );
    const rawAuthority = await this.authority.resolve(trx, actor, input);
    if (!rawAuthority) {
      if (price_override !== original.selling_price)
        throw new AppError(
          403,
          'FORBIDDEN',
          'Unconfigured manual-price authority has a zero limit',
        );
      throw new AppError(
        409,
        'STATE_CONFLICT',
        'Manual authority and reason applicability are unconfigured; allowance is zero',
      );
    }
    const parsed = manualAuthoritySnapshot.safeParse(rawAuthority);
    if (!parsed.success)
      throw new AppError(
        409,
        'STATE_CONFLICT',
        'Manual-price authority configuration is invalid or ambiguous',
      );
    const authority = parsed.data;
    const now = (
      await sql<{ now: Date }>`SELECT clock_timestamp() now`.execute(trx)
    ).rows[0]!.now.toISOString();
    if (
      authority.company_id !== actor.companyId ||
      authority.user_id !== actor.userId ||
      (authority.branch_id !== null && authority.branch_id !== input.branch_id)
    )
      throw new AppError(
        403,
        'SCOPE_FORBIDDEN',
        'Manual authority is outside actor/company/branch scope',
      );
    if (
      authority.effective_from > now ||
      (authority.effective_to !== null && authority.effective_to <= now) ||
      (authority.effective_to !== null && authority.effective_to <= authority.effective_from) ||
      authority.reason_module !== reason.module
    )
      throw new AppError(
        409,
        'STATE_CONFLICT',
        'Applicable effective authority/reason configuration is unavailable',
      );
    await this.pricing.authorize(trx, actor, authority.permission_code);
    if (
      !(await this.pricing.access.roles(actor, trx)).some((r) => r.id === authority.role_id) ||
      !(
        await sql`SELECT rp.role_id FROM role_permissions rp JOIN permissions p ON p.id=rp.permission_id
        WHERE rp.company_id=${actor.companyId} AND rp.role_id=${authority.role_id}
        AND p.code=${authority.permission_code} AND rp.effect='ALLOW'`.execute(trx)
      ).rows[0]
    )
      throw new AppError(403, 'FORBIDDEN', 'Configured manual-price role is not effective');
    const reduction = moneyCents(original.selling_price) - moneyCents(price_override);
    if (
      reduction > moneyCents(authority.max_reduction) ||
      -reduction > moneyCents(authority.max_increase)
    )
      throw new AppError(403, 'FORBIDDEN', 'Manual price exceeds configured authority');
    const parsedDiscounts = manualDiscountSnapshot.safeParse(
      await this.discounts.resolve(trx, actor, input),
    );
    if (!parsedDiscounts.success)
      throw new AppError(
        409,
        'STATE_CONFLICT',
        'Canonical Sales discount calculation is unavailable',
      );
    const discounts = parsedDiscounts.data;
    if (
      discounts.company_id !== actor.companyId ||
      discounts.sales_line_id !== sales_line_id ||
      discounts.line_version !== expected_line_version ||
      discounts.quantity !== quantity ||
      discounts.proposed_price !== price_override ||
      discounts.policy_id !== authority.discount_policy_id ||
      discounts.policy_version !== authority.discount_policy_version
    )
      throw new AppError(409, 'VERSION_CONFLICT', 'Sales discount calculation or policy changed');
    const { total_discount_cents, ...amounts } = manualNetAmounts(
      price_override,
      original.minimum_price,
      quantity,
      discounts.line_discount_amount,
      discounts.invoice_discount_allocated_amount,
    );
    if (total_discount_cents > moneyCents(authority.max_discount_amount))
      throw new AppError(
        403,
        'FORBIDDEN',
        'Discount exceeds configured authority; below-floor approval does not replace this limit',
      );
    const identity = {
      schema_version: 1,
      actor_id: actor.userId,
      security_epoch: actor.securityEpoch,
      session_context: sessionContext,
      sales_line_id,
      expected_line_version,
      quantity,
      original,
      price_override,
      reason_code_id,
      reason_version: reason.version_no,
      reason_module: reason.module,
      reason_code: reason.code,
      note,
      authority,
      discounts,
      amounts,
      approval_requirement: amounts.below_floor ? ('BELOW_MINIMUM' as const) : ('NONE' as const),
    };
    const proposal_fingerprint = manualProposalHash(identity);
    return freezeManualSnapshot({
      state: 'PROPOSED' as const,
      usable_for_sale: false as const,
      final_authorized_price: null,
      sales_line_binding: 'UNVERIFIED' as const,
      approval: { request_id: null, action_id: null, policy_id: null, policy_version: null },
      incomplete_reasons: ['SALES_LINE_TRANSACTION_AND_APPROVAL_BOUNDARY_UNAVAILABLE'],
      ...identity,
      proposal_fingerprint,
      idempotency_key,
      idempotency_fingerprint: manualProposalHash({ proposal_fingerprint, idempotency_key }),
    });
  }

  async revalidateWithinTransaction(
    actor: ActorContext,
    raw: unknown,
    expectedFingerprint: string,
    trx: PricingTransaction,
  ) {
    const current = await this.prepareWithinTransaction(actor, raw, trx);
    assertCurrentManualProposal(expectedFingerprint, current.proposal_fingerprint);
    return current;
  }
}
