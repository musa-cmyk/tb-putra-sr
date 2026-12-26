import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { z } from 'zod';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { PricingService, type PricingTransaction } from './pricing.service.js';
import { priceMoney } from './pricing.schemas.js';
import { readSalesDraftGrant, type SalesDraftGrant } from '../sales/sales-draft-authority.js';
import { readSalesConfirmGrant, type SalesConfirmGrant } from '../sales/sales-confirm-authority.js';
import {
  readSalesCustomerBinding,
  type SalesCustomerBinding,
} from '../sales/sales-customer-context.js';

export const pricingResolutionInput = z
  .object({
    sku_id: z.string().uuid(),
    unit_id: z.string().uuid(),
    branch_id: z.string().uuid().nullable(),
    customer_id: z.string().uuid().nullable(),
    customer_type_id: z.string().uuid().nullable(),
    as_of: z
      .string()
      .datetime({ offset: true })
      .transform((v) => new Date(v).toISOString()),
  })
  .strict();
type Candidate = {
  id: string;
  price_list_id: string;
  version_no: number;
  list_version_no: number;
  selling_price: string;
  minimum_price: string;
  priority: number;
  branch_id: string | null;
  customer_type_id: string | null;
  customer_id: string | null;
  contract_reference: string | null;
  effective_from: Date;
  effective_to: Date | null;
  approval_request_id: string | null;
  approval_policy_id: string | null;
  approval_policy_version_no: number | null;
  approval_valid: boolean;
  approver_ids: string[];
};
export interface ConfiguredPriceSnapshot {
  customer_binding?: SalesCustomerBinding | null;
  context: {
    company_id: string;
    branch_id: string | null;
    customer_id: string | null;
    customer_type_id: string | null;
    sku_id: string;
    unit_id: string;
  };
  selling_price: string;
  minimum_price: string;
  source: {
    price_list_id: string;
    item_id: string;
    item_version_no: number;
    list_version_no: number;
    configured_priority: number;
    contract_reference: string | null;
  };
  tier: 'CONTRACT' | 'CUSTOMER_SEGMENT' | 'BRANCH_OVERRIDE' | 'GLOBAL_STANDARD';
  effective_from: string;
  effective_to: string | null;
  data_as_of: string;
  approval: {
    request_id: string;
    policy_id: string;
    policy_version_no: number;
    approver_ids: string[];
  };
  resolution_complete: true;
  usable_for_sale: false;
  unavailable_tiers: [];
  incomplete_reasons: ['SALES_TRANSACTION_BOUNDARY_UNAVAILABLE'];
  discount_limit: '0';
}

// Internal configuration read model only. No public resolver endpoint or POS caller.
// Manual prices are explicit per-line evaluations, never implicit list candidates.
@Injectable()
export class PricingResolverService {
  constructor(readonly pricing: PricingService) {}
  async resolveConfiguredLists(
    actor: ActorContext,
    raw: unknown,
  ): Promise<ConfiguredPriceSnapshot> {
    return this.pricing.db
      .transaction()
      .setIsolationLevel('repeatable read')
      .execute((trx) => this.resolveWithinTransaction(actor, raw, trx));
  }
  async resolveWithinTransaction(
    actor: ActorContext,
    raw: unknown,
    trx: PricingTransaction,
  ): Promise<ConfiguredPriceSnapshot> {
    const input = pricingResolutionInput.parse(raw);
    const scopes = await this.pricing.authorize(trx, actor, 'master.price_list.read');
    if (!this.pricing.access.isContextAllowed(scopes, actor.companyId, input.branch_id))
      throw new AppError(403, 'SCOPE_FORBIDDEN', 'Pricing branch is outside the effective scope');
    if (
      input.branch_id &&
      !(
        await sql`SELECT id FROM branches WHERE company_id=${actor.companyId} AND id=${input.branch_id} AND active AND deleted_at IS NULL`.execute(
          trx,
        )
      ).rows[0]
    )
      throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Pricing context was not found');
    let type = input.customer_type_id;
    if (input.customer_id) {
      if (!(await this.pricing.access.hasPermission(actor, 'master.customer.read', trx)))
        throw new AppError(
          403,
          'FORBIDDEN',
          'Customer read authority is required for identified customer pricing',
        );
      const customer = (
        await sql<{
          customer_type_id: string;
        }>`SELECT customer_type_id FROM customers WHERE company_id=${actor.companyId} AND id=${input.customer_id} AND active AND deleted_at IS NULL`.execute(
          trx,
        )
      ).rows[0];
      if (!customer || (type !== null && type !== customer.customer_type_id))
        throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Pricing customer context was not found');
      type = customer.customer_type_id;
    }
    if (
      input.customer_type_id &&
      !(await this.pricing.access.hasPermission(actor, 'master.customer_type.read', trx))
    )
      throw new AppError(
        403,
        'FORBIDDEN',
        'Customer type read authority is required for segment pricing',
      );
    if (
      type &&
      !(
        await sql`SELECT id FROM customer_types WHERE company_id=${actor.companyId} AND id=${type} AND active AND deleted_at IS NULL`.execute(
          trx,
        )
      ).rows[0]
    )
      throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Pricing customer context was not found');
    return this.selectConfigured(actor, input, trx, type);
  }
  // L024-LKP-02: selector yang sama, hanya grant Sales transaksi yang telah diverifikasi.
  async resolveSalesDraftWithinTransaction(
    grant: SalesDraftGrant,
    skuId: string,
    unitId: string,
    trx: PricingTransaction,
  ) {
    const state = readSalesDraftGrant(grant, trx);
    const input = pricingResolutionInput.parse({
      sku_id: skuId,
      unit_id: unitId,
      branch_id: state.context.branch_id,
      customer_id: state.customer?.id ?? null,
      customer_type_id: state.customer?.customer_type_id ?? null,
      as_of: state.asOf,
    });
    return {
      ...(await this.selectConfigured(
        state.actor,
        input,
        trx,
        state.customer?.customer_type_id ?? null,
      )),
      customer_binding: state.customer,
    };
  }
  async resolveSalesConfirmWithinTransaction(
    grant: SalesConfirmGrant,
    skuId: string,
    unitId: string,
    trx: PricingTransaction,
  ) {
    const state = readSalesConfirmGrant(grant, trx);
    const customer = await readSalesCustomerBinding(trx, state.actor.companyId, state.customerId);
    return {
      ...(await this.selectConfigured(
        state.actor,
        pricingResolutionInput.parse({
          sku_id: skuId,
          unit_id: unitId,
          branch_id: state.context.branch_id,
          customer_id: customer?.id ?? null,
          customer_type_id: customer?.customer_type_id ?? null,
          as_of: state.asOf,
        }),
        trx,
        customer?.customer_type_id ?? null,
      )),
      customer_binding: customer,
    };
  }
  private async selectConfigured(
    actor: ActorContext,
    input: z.infer<typeof pricingResolutionInput>,
    trx: PricingTransaction,
    type: string | null,
  ): Promise<ConfiguredPriceSnapshot> {
    const valid = (
      await sql`SELECT s.id FROM product_skus s JOIN products p ON p.company_id=s.company_id AND p.id=s.product_id JOIN units u ON u.company_id=s.company_id AND u.id=${input.unit_id}
        WHERE s.company_id=${actor.companyId} AND s.id=${input.sku_id} AND s.active AND s.sales_enabled AND s.deleted_at IS NULL AND p.active AND p.deleted_at IS NULL AND u.active AND u.deleted_at IS NULL
        AND EXISTS(SELECT 1 FROM sku_units su WHERE su.company_id=s.company_id AND su.sku_id=s.id AND su.unit_id=u.id AND su.active AND su.deleted_at IS NULL AND su.allow_sales AND su.effective_from<=${input.as_of}::timestamptz AND (su.effective_to IS NULL OR su.effective_to>${input.as_of}::timestamptz))`.execute(
        trx,
      )
    ).rows[0];
    if (!valid)
      throw AppError.validation(
        'unit_id',
        'INVALID_SALES_UNIT',
        'Active SKU and canonical effective sales unit are required',
      );
    const rows = (
      await sql<Candidate>`SELECT i.id,i.price_list_id,i.version_no,l.version_no list_version_no,i.selling_price,i.minimum_price,l.priority,l.branch_id,l.customer_type_id,l.customer_id,l.contract_reference,
        greatest(i.effective_from,l.effective_from) effective_from,least(i.effective_to,l.effective_to) effective_to,
        r.id approval_request_id,r.approval_policy_id,r.approval_policy_version_no,
        COALESCE(r.requested_by<>ALL(ARRAY(SELECT a.actor_id FROM approval_actions a WHERE a.company_id=r.company_id AND a.approval_request_id=r.id AND a.action='APPROVE' AND NOT a.owner_direct))
          AND (l.customer_id IS NULL OR (r.payload_schema_version=2
            AND (r.proposed_payload_json->>'contract_customer_id')::uuid=l.customer_id
            AND r.proposed_payload_json->>'contract_reference'=l.contract_reference
            AND (r.proposed_payload_json->>'contract_branch_id')::uuid IS NOT DISTINCT FROM l.branch_id))
          AND r.decision_at<=${input.as_of}::timestamptz
          AND (r.proposed_payload_json->>'selling_price')::numeric=i.selling_price
          AND (r.proposed_payload_json->>'minimum_price')::numeric=i.minimum_price
          AND (r.proposed_payload_json->>'price_list_id')::uuid=l.id
          AND (r.proposed_payload_json->>'sku_id')::uuid=i.sku_id AND (r.proposed_payload_json->>'unit_id')::uuid=i.unit_id
          AND (r.proposed_payload_json->>'effective_from')::timestamptz=i.effective_from
          AND ((r.proposed_payload_json->>'effective_to') IS NULL OR (i.effective_to IS NOT NULL AND (r.proposed_payload_json->>'effective_to')::timestamptz>=i.effective_to))
          AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(r.policy_snapshot_json->'steps') step WHERE (step->>'allow_self_approval')::boolean OR
            (SELECT count(*) FROM approval_actions a WHERE a.company_id=r.company_id AND a.approval_request_id=r.id AND a.action='APPROVE' AND a.step_no=(step->>'step_no')::integer AND a.actor_role_id=(step->>'approver_role_id')::uuid)<(step->>'min_approvals')::integer),false) approval_valid,
        ARRAY(SELECT a.actor_id FROM approval_actions a WHERE a.company_id=r.company_id AND a.approval_request_id=r.id AND a.action='APPROVE' ORDER BY a.step_no,a.actor_id) approver_ids
        FROM price_list_items i JOIN price_lists l ON l.company_id=i.company_id AND l.id=i.price_list_id
        LEFT JOIN approval_requests r ON r.company_id=i.company_id AND r.subject_id=i.id AND r.subject_type='master.price_list_item' AND r.action_code='master.price_list.activate_item' AND r.status='APPROVED'
        WHERE i.company_id=${actor.companyId} AND i.sku_id=${input.sku_id} AND i.unit_id=${input.unit_id} AND i.active AND i.deleted_at IS NULL AND l.active AND l.deleted_at IS NULL
        AND (l.branch_id IS NULL OR l.branch_id=${input.branch_id}) AND (l.customer_type_id IS NULL OR l.customer_type_id=${type})
        AND (l.customer_id IS NULL OR l.customer_id=${input.customer_id})
        AND i.effective_from<=${input.as_of}::timestamptz AND (i.effective_to IS NULL OR i.effective_to>${input.as_of}::timestamptz)
        AND l.effective_from<=${input.as_of}::timestamptz AND (l.effective_to IS NULL OR l.effective_to>${input.as_of}::timestamptz)`.execute(
        trx,
      )
    ).rows;
    if (!rows.length)
      throw new AppError(409, 'STATE_CONFLICT', 'No effective approved price is configured');
    if (rows.some((r) => !r.approval_valid))
      throw new AppError(409, 'STATE_CONFLICT', 'Effective price approval evidence is invalid');
    const tier = (r: Candidate) =>
      r.customer_id ? 1 : r.customer_type_id ? 2 : r.branch_id ? 3 : 4;
    const bestTier = Math.min(...rows.map(tier)),
      tierRows = rows.filter((r) => tier(r) === bestTier);
    const specificity = Math.max(...tierRows.map((r) => (r.branch_id ? 1 : 0)));
    const best = tierRows.filter((r) => (r.branch_id ? 1 : 0) === specificity);
    // Numeric priority ordering has not been approved. Never invent a tie-breaker.
    if (best.length !== 1)
      throw new AppError(
        409,
        'STATE_CONFLICT',
        'Pricing configuration remains ambiguous after locked tier and specificity',
      );
    const r = best[0]!;
    return {
      context: {
        company_id: actor.companyId,
        branch_id: input.branch_id,
        customer_id: input.customer_id,
        customer_type_id: type,
        sku_id: input.sku_id,
        unit_id: input.unit_id,
      },
      selling_price: r.selling_price,
      minimum_price: r.minimum_price,
      source: {
        price_list_id: r.price_list_id,
        item_id: r.id,
        item_version_no: r.version_no,
        list_version_no: r.list_version_no,
        configured_priority: r.priority,
        contract_reference: r.contract_reference,
      },
      tier:
        bestTier === 1
          ? 'CONTRACT'
          : bestTier === 2
            ? 'CUSTOMER_SEGMENT'
            : bestTier === 3
              ? 'BRANCH_OVERRIDE'
              : 'GLOBAL_STANDARD',
      effective_from: r.effective_from.toISOString(),
      effective_to: r.effective_to?.toISOString() ?? null,
      data_as_of: input.as_of,
      approval: {
        request_id: r.approval_request_id!,
        policy_id: r.approval_policy_id!,
        policy_version_no: r.approval_policy_version_no!,
        approver_ids: r.approver_ids,
      },
      resolution_complete: true,
      usable_for_sale: false,
      unavailable_tiers: [],
      incomplete_reasons: ['SALES_TRANSACTION_BOUNDARY_UNAVAILABLE'],
      discount_limit: '0',
    };
  }
  requireCompleteResolution(_snapshot: ConfiguredPriceSnapshot): never {
    if (!_snapshot.resolution_complete || _snapshot.usable_for_sale)
      throw new AppError(409, 'STATE_CONFLICT', 'Unexpected complete Pricing source');
    throw new AppError(
      409,
      'STATE_CONFLICT',
      'Canonical Sales transaction prerequisites are unavailable',
    );
  }
  validateUndiscountedFloor(snapshot: ConfiguredPriceSnapshot, raw: unknown) {
    const value = priceMoney.parse(raw),
      cents = (s: string) => BigInt(s.replace('.', ''));
    if (cents(value) < cents(snapshot.minimum_price))
      throw new AppError(
        409,
        'APPROVAL_REQUIRED',
        'Below-minimum price requires a separately configured approval',
      );
    if (cents(value) < cents(snapshot.selling_price))
      throw new AppError(403, 'FORBIDDEN', 'Unconfigured discount authority has a zero limit');
    if (value !== snapshot.selling_price)
      throw new AppError(409, 'STATE_CONFLICT', 'Price override authority is unavailable');
    return value;
  }
}
