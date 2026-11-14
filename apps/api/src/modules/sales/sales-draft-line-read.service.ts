import { sql, type Transaction } from 'kysely';
import type { DatabaseSchema } from '@tbpsr/database';
import { z } from 'zod';
import { AppError, type ActorContext } from '../../common/contracts.js';
import type { AccessPolicyService } from '../identity-access/access-policy.service.js';
import { freezeManualSnapshot, manualProposalHash } from '../pricing/manual-price.contract.js';
import {
  authorizeSalesDraftGrant,
  parseSalesPosContext,
  type SalesPosContext,
} from './sales-draft-authority.js';
import { SalesDraftRuntime } from './sales-draft-runtime.js';

import type { SalesPendingReadPermit } from './sales-pending-read-permit.js';

const uuid = z
  .string()
  .uuid()
  .transform((value) => value.toLowerCase());
export const salesDraftLineReadInput = z
  .object({
    order_id: uuid,
    line_id: uuid,
    expected_order_version: z.number().int().positive(),
  })
  .strict();
type Input = z.infer<typeof salesDraftLineReadInput>;
type Trx = Transaction<DatabaseSchema>;
type Row = {
  order_id: string;
  line_id: string;
  observed_order_version: number;
  order_at: Date;
  branch_id: string;
  counter_id: string;
  warehouse_id: string;
  sku_id: string;
  unit_id: string;
  stock_location_id: string;
  qty: string;
  conversion_to_base: string;
  qty_base: string;
  list_price: string;
  selling_price: string;
  discount_amount: string;
  tax_amount: string;
  line_total: string;
};
export type SalesDraftLineReadToken = Readonly<object>;

// Prasyarat binding LOCAL023/025, bukan proposal/otoritas harga manual.
// Tidak diregistrasikan sebagai endpoint/provider produksi. Semua nilai adalah
// fakta DRAFT tersimpan; diskon, versi line dan harga final belum disahkan.
export class SalesDraftLineReadService {
  private readonly tokens = new WeakMap<
    object,
    {
      actor: Readonly<ActorContext>;
      trx: Trx;
      input: Readonly<Input>;
      context: Readonly<SalesPosContext>;
      fingerprint: string;
      pendingRead: SalesPendingReadPermit | undefined;
    }
  >();

  constructor(
    private readonly access: AccessPolicyService,
    private readonly runtime = new SalesDraftRuntime(),
  ) {}

  private sameIdentity(a: ActorContext, b: ActorContext) {
    return (
      a.companyId === b.companyId &&
      a.userId === b.userId &&
      a.sessionId === b.sessionId &&
      a.securityEpoch === b.securityEpoch
    );
  }

  private async current(
    actor: ActorContext,
    input: Input,
    context: SalesPosContext,
    trx: Trx,
    pendingRead?: SalesPendingReadPermit,
  ) {
    await authorizeSalesDraftGrant(
      trx,
      actor,
      this.access,
      this.runtime,
      context,
      input.order_id,
      true,
      undefined,
      pendingRead,
    );
    const row = (
      await sql<Row>`SELECT o.id order_id,l.id line_id,o.version_no observed_order_version,
      o.order_at,o.branch_id,o.counter_id,sl.warehouse_id,l.sku_id,l.unit_id,l.stock_location_id,
      l.qty,l.conversion_to_base,l.qty_base,l.list_price,l.selling_price,l.discount_amount,l.tax_amount,l.line_total
      FROM sales_orders o JOIN sales_order_items l ON l.company_id=o.company_id AND l.sales_order_id=o.id
      JOIN stock_locations sl ON sl.company_id=l.company_id AND sl.id=l.stock_location_id
      WHERE o.company_id=${actor.companyId} AND o.id=${input.order_id}::uuid AND l.id=${input.line_id}::uuid
      AND sl.warehouse_id=${context.warehouse_id}::uuid FOR SHARE OF o,l,sl`.execute(trx)
    ).rows[0];
    if (!row) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Baris tidak tersedia pada DRAFT ini.');
    if (row.observed_order_version !== input.expected_order_version)
      throw new AppError(409, 'VERSION_CONFLICT', 'Versi order berubah; baca kembali DRAFT.');
    const facts = freezeManualSnapshot({
      ...row,
      order_at: row.order_at.toISOString(),
      company_id: actor.companyId,
      usable_for_sale: false as const,
      final_authorized_price: null,
      can_apply_override: false as const,
      manual_authority_available: false as const,
      discounts_verified: false as const,
      line_version_mapping: 'UNRESOLVED' as const,
    });
    // Hanya kesamaan pembacaan. Hash ini tidak pernah memberi izin transaksi.
    const read_fingerprint = manualProposalHash({
      facts,
      context,
      identity: {
        companyId: actor.companyId,
        userId: actor.userId,
        sessionId: actor.sessionId,
        securityEpoch: actor.securityEpoch,
      },
    });
    return freezeManualSnapshot({ facts, read_fingerprint });
  }

  async bindWithinTransaction(
    actor: ActorContext,
    raw: unknown,
    rawContext: SalesPosContext,
    trx: Trx,
    pendingRead?: SalesPendingReadPermit,
  ) {
    const input = Object.freeze(salesDraftLineReadInput.parse(raw));
    const context = Object.freeze(parseSalesPosContext(rawContext));
    const snapshot = await this.current(actor, input, context, trx, pendingRead);
    const token = Object.freeze({});
    this.tokens.set(token, {
      actor: Object.freeze({ ...actor }),
      trx,
      input,
      context,
      fingerprint: snapshot.read_fingerprint,
      pendingRead,
    });
    return Object.freeze({ token, snapshot });
  }

  async readWithinTransaction(actor: ActorContext, token: SalesDraftLineReadToken, trx: Trx) {
    const state = this.tokens.get(token);
    if (!state || state.trx !== trx || !this.sameIdentity(actor, state.actor))
      throw new AppError(
        403,
        'FORBIDDEN',
        'Bukti pembacaan Sales tidak sah untuk transaksi dan sesi ini.',
      );
    const current = await this.current(actor, state.input, state.context, trx, state.pendingRead);
    if (current.read_fingerprint !== state.fingerprint)
      throw new AppError(409, 'VERSION_CONFLICT', 'Fakta baris berubah; baca kembali DRAFT.');
    return current;
  }
}
