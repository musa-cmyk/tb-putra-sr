import { createHash, randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { sql, type Transaction } from 'kysely';
import { z } from 'zod';
import type { Database, DatabaseSchema, JsonValue } from '@tbpsr/database';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { DATABASE } from '../../infrastructure/tokens.js';
import { AccessPolicyService } from '../identity-access/access-policy.service.js';
import { AuditService } from '../audit/audit.service.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';
import { OutboxService } from '../outbox/outbox.service.js';
import { PricingResolverService } from '../pricing/pricing-resolver.service.js';
import { DocumentNumberService } from '../purchasing/document-number.service.js';
import { exactProduct, scaled } from '../purchasing/purchasing-quantity.js';
import { parsePosDraftCreateInput, salesDraftCreateSyntax } from './sales-draft-input.js';
import {
  calculateSalesDraft,
  deliveryFee,
  resolveDeliveryFee,
  type SalesDraftTotals,
} from './sales-draft-calculation.js';
import { allocateSalesNumber } from './sales-live-numbering.js';
import { SalesDraftRuntime } from './sales-draft-runtime.js';
import {
  authorizeSalesDraftGrant,
  readSalesDraftGrant,
  type SalesDraftGrant,
} from './sales-draft-authority.js';

type Trx = Transaction<DatabaseSchema>;
const uuid = z
  .string()
  .uuid()
  .transform((v) => v.toLowerCase());
const patchInput = z
  .object({
    customer_id: uuid.nullable().optional(),
    fulfillment_type: z.enum(['PICKUP', 'DELIVERY']).optional(),
    settlement_intent: z.enum(['CASH', 'CREDIT']).optional(),
    delivery_fee: deliveryFee.optional(),
    delivery_zone_id: uuid.nullable().optional(),
    items: z
      .array(salesDraftCreateSyntax.shape.items.element.extend({ id: uuid.optional() }).strict())
      .min(1)
      .optional(),
    adjustments: z.array(z.unknown()).optional(),
    client_reference: z.string().nullable().optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0);
type Context = { branch_id: string; counter_id: string; warehouse_id: string };
type Existing = {
  id: string;
  branch_id: string;
  counter_id: string | null;
  customer_id: string | null;
  fulfillment_type: 'PICKUP' | 'DELIVERY';
  settlement_intent: 'CASH' | 'CREDIT' | null;
  fee_total: string;
  delivery_zone_id: string | null;
  delivery_zone_fee: string | null;
  order_at: Date;
  status: string;
  version_no: number;
  document_no: string;
};
type LineInput = {
  id?: string | undefined;
  sku_id: string;
  unit_id: string;
  qty: string;
  price_override?: string | undefined;
};
const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as JsonValue;
const conflict = (message: string) => new AppError(409, 'STATE_CONFLICT', message);

@Injectable()
export class SalesDraftWriteService {
  constructor(
    @Inject(DATABASE) readonly db: Database,
    readonly access: AccessPolicyService,
    readonly audit: AuditService,
    readonly idempotency: IdempotencyService,
    readonly outbox: OutboxService,
    readonly pricing: PricingResolverService,
    readonly numbers: DocumentNumberService,
    readonly runtime: SalesDraftRuntime,
  ) {}
  private async transaction<T>(work: (trx: Trx) => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.db.transaction().setIsolationLevel('serializable').execute(work);
      } catch (error) {
        const e = error as { code?: string; constraint?: string };
        if (
          attempt < 2 &&
          (e.code === '40001' ||
            e.code === '40P01' ||
            (e.code === '23505' && e.constraint === 'idempotency_keys_scope_key_uq'))
        )
          continue;
        if (e.code === '40001' || e.code === '40P01')
          throw new AppError(
            409,
            'STATE_CONFLICT',
            'Sumber berubah bersamaan. Muat ulang lalu coba kembali.',
            true,
          );
        throw error;
      }
    }
  }
  private async authorize(trx: Trx, actor: ActorContext, permission: string, context: Context) {
    await this.runtime.mode(trx, actor.companyId);
    const identity =
      await sql`SELECT u.id FROM users u JOIN user_sessions s ON s.company_id=u.company_id AND s.user_id=u.id
      WHERE u.company_id=${actor.companyId} AND u.id=${actor.userId} AND u.active AND u.account_status='ACTIVE' AND u.deleted_at IS NULL
      AND s.id=${actor.sessionId} AND s.security_epoch=${actor.securityEpoch}
      AND s.status='ACTIVE' AND s.revoked_at IS NULL AND s.absolute_expires_at>now() AND s.idle_expires_at>now()
      AND s.selected_branch_id=${context.branch_id}::uuid AND s.selected_counter_id=${context.counter_id}::uuid AND s.selected_warehouse_id=${context.warehouse_id}::uuid FOR SHARE OF u,s`.execute(
        trx,
      );
    if (!identity.rows.length)
      throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Sesi dan konteks POS aktif diperlukan.');
    if (!(await this.access.hasPermission(actor, permission, trx)))
      throw new AppError(403, 'FORBIDDEN', 'Izin perintah draf diperlukan.');
    const scopes = await this.access.scopes(actor, trx);
    if (
      !this.access.isContextAllowed(
        scopes,
        actor.companyId,
        context.branch_id,
        context.warehouse_id,
        context.counter_id,
      )
    )
      throw new AppError(403, 'SCOPE_FORBIDDEN', 'Konteks draf berada di luar izin.');
    const counter =
      await sql`SELECT c.id FROM counters c JOIN branches b ON b.company_id=c.company_id AND b.id=c.branch_id
      JOIN warehouses w ON w.company_id=c.company_id AND w.branch_id=c.branch_id AND w.id=${context.warehouse_id}::uuid
      WHERE c.company_id=${actor.companyId} AND c.id=${context.counter_id}::uuid AND c.branch_id=${context.branch_id}::uuid
      AND c.active AND c.deleted_at IS NULL AND b.active AND b.deleted_at IS NULL AND w.active AND w.deleted_at IS NULL FOR SHARE OF c,b,w`.execute(
        trx,
      );
    if (!counter.rows.length)
      throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Konteks POS tidak tersedia.');
    return scopes;
  }
  private context(raw: Context): Context {
    return {
      branch_id: uuid.parse(raw.branch_id),
      counter_id: uuid.parse(raw.counter_id),
      warehouse_id: uuid.parse(raw.warehouse_id),
    };
  }
  private async authorizeReplay(
    trx: Trx,
    actor: ActorContext,
    id: string | undefined,
    context: Context,
  ) {
    if (!id) throw conflict('Resource receipt tidak tersedia.');
    const rows = (
      await sql<{
        branch_id: string;
        counter_id: string | null;
        warehouse_id: string | null;
      }>`SELECT o.branch_id,o.counter_id,sl.warehouse_id FROM sales_orders o LEFT JOIN sales_order_items l ON l.company_id=o.company_id AND l.sales_order_id=o.id LEFT JOIN stock_locations sl ON sl.company_id=l.company_id AND sl.id=l.stock_location_id WHERE o.company_id=${actor.companyId} AND o.id=${id}::uuid`.execute(
        trx,
      )
    ).rows;
    const scopes = await this.access.scopes(actor, trx);
    if (
      !rows.length ||
      rows.some(
        (row) =>
          row.branch_id !== context.branch_id ||
          row.counter_id !== context.counter_id ||
          !this.access.isContextAllowed(
            scopes,
            actor.companyId,
            row.branch_id,
            row.warehouse_id,
            row.counter_id,
          ),
      )
    )
      throw new AppError(
        404,
        'RESOURCE_NOT_FOUND',
        'Draf receipt tidak tersedia dalam scope lengkap.',
      );
  }

  /**
   * ZONE-01 (Owner 2026-12-07, provisional): a DELIVERY sale may name a delivery zone. A new or
   * changed zone fills the fee when none is typed, and its fee is kept as a snapshot. A fee below
   * the zone fee needs sales.delivery_fee.below_zone (Pemeriksa); checked only when the fee or the
   * zone changes, so later item edits do not undo an allowed lower fee.
   */
  private async deliveryZone(
    trx: Trx,
    actor: ActorContext,
    fulfillment: 'PICKUP' | 'DELIVERY',
    requested: string | null | undefined,
    existing: { id: string; fee: string } | null,
    typedFee: string | undefined,
    fee: string,
  ): Promise<{ zoneId: string | null; zoneFee: string | null; fee: string }> {
    if (fulfillment === 'PICKUP') {
      if (requested)
        throw AppError.validation(
          'delivery_zone_id',
          'ZONE_REQUIRES_DELIVERY',
          'Zona ongkir hanya untuk penjualan antar.',
        );
      return { zoneId: null, zoneFee: null, fee };
    }
    const zoneId = requested === undefined ? (existing?.id ?? null) : requested;
    if (!zoneId) return { zoneId: null, zoneFee: null, fee };
    const changed = zoneId !== existing?.id;
    let zoneFee = existing?.fee ?? '0.00';
    if (changed) {
      const zone = (
        await sql<{
          fee: string;
        }>`SELECT fee::text FROM delivery_zones WHERE company_id=${actor.companyId}
          AND id=${zoneId}::uuid AND active`.execute(trx)
      ).rows[0];
      if (!zone)
        throw AppError.validation(
          'delivery_zone_id',
          'ZONE_UNKNOWN',
          'Zona ongkir tidak ditemukan.',
        );
      zoneFee = zone.fee;
    }
    const finalFee = typedFee === undefined && changed ? zoneFee : fee;
    if (
      (changed || typedFee !== undefined) &&
      scaled(finalFee, 2) < scaled(zoneFee, 2) &&
      !(await this.access.hasPermission(actor, 'sales.delivery_fee.below_zone', trx))
    )
      throw new AppError(
        403,
        'FEE_BELOW_ZONE',
        'Ongkir di bawah tarif zona perlu Pemeriksa. Minta Pemeriksa menyimpan ongkir ini.',
      );
    return { zoneId, zoneFee, fee: finalFee };
  }
  private async lines(
    trx: Trx,
    actor: ActorContext,
    context: Context,
    input: LineInput[],
    customerId: string | null,
    at: Date,
    grant?: SalesDraftGrant,
  ) {
    const locations = await sql<{
      id: string;
    }>`SELECT id FROM stock_locations WHERE company_id=${actor.companyId} AND branch_id=${context.branch_id}::uuid
      AND warehouse_id=${context.warehouse_id}::uuid AND location_type='WAREHOUSE' AND active AND deleted_at IS NULL AND sellable ORDER BY id FOR SHARE`.execute(
      trx,
    );
    if (locations.rows.length !== 1)
      throw conflict('Lokasi sumber penjualan tidak tunggal atau tidak tersedia.');
    if (grant && (readSalesDraftGrant(grant, trx).customer?.id ?? null) !== customerId)
      throw conflict('Binding pelanggan tidak sesuai dengan perhitungan draf.');
    if (customerId && !grant) {
      if (!(await this.access.hasPermission(actor, 'master.customer.read', trx)))
        throw new AppError(403, 'FORBIDDEN', 'Izin baca pelanggan diperlukan.');
      const customer =
        await sql`SELECT id FROM customers WHERE company_id=${actor.companyId} AND id=${customerId}::uuid AND active AND deleted_at IS NULL FOR SHARE`.execute(
          trx,
        );
      if (!customer.rows.length)
        throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Pelanggan tidak tersedia.');
    }
    const result = [];
    for (const line of input) {
      if (line.price_override !== undefined)
        throw conflict('Binding harga manual Sales belum tersedia.');
      if (!grant && !(await this.access.hasPermission(actor, 'master.sku.read', trx)))
        throw new AppError(403, 'FORBIDDEN', 'Izin baca SKU diperlukan.');
      const units = await sql<{
        id: string;
        version_no: number;
        revision_no: number;
        conversion_to_base: string;
        decimal_scale: number;
        effective_from: Date;
        effective_to: Date | null;
      }>`SELECT su.id,su.version_no,su.revision_no,su.conversion_to_base::text,u.decimal_scale,su.effective_from,su.effective_to
        FROM sku_units su JOIN product_skus s ON s.company_id=su.company_id AND s.id=su.sku_id JOIN products p ON p.company_id=s.company_id AND p.id=s.product_id
        JOIN units u ON u.company_id=su.company_id AND u.id=su.unit_id
        WHERE su.company_id=${actor.companyId} AND su.sku_id=${line.sku_id}::uuid AND su.unit_id=${line.unit_id}::uuid
        AND s.active AND s.deleted_at IS NULL AND s.sales_enabled AND p.active AND p.deleted_at IS NULL AND u.active AND u.deleted_at IS NULL
        AND su.active AND su.deleted_at IS NULL AND su.allow_sales AND su.effective_from<=${at} AND (su.effective_to IS NULL OR su.effective_to>${at}) FOR SHARE OF su,s,p,u`.execute(
        trx,
      );
      if (units.rows.length !== 1)
        throw new AppError(404, 'RESOURCE_NOT_FOUND', 'SKU atau satuan penjualan tidak tersedia.');
      const unit = units.rows[0]!;
      const q = scaled(line.qty, 4);
      if (q <= 0n || q % 10n ** BigInt(4 - unit.decimal_scale) !== 0n)
        throw AppError.validation(
          'qty',
          'UNIT_SCALE_INVALID',
          'Jumlah tidak sesuai ketelitian satuan.',
        );
      const quote = grant
        ? await this.pricing.resolveSalesDraftWithinTransaction(
            grant,
            line.sku_id,
            line.unit_id,
            trx,
          )
        : await this.pricing.resolveWithinTransaction(
            actor,
            {
              sku_id: line.sku_id,
              unit_id: line.unit_id,
              branch_id: context.branch_id,
              customer_id: customerId,
              customer_type_id: null,
              as_of: at.toISOString(),
            },
            trx,
          );
      await sql`SELECT i.id FROM price_list_items i JOIN price_lists p ON p.company_id=i.company_id AND p.id=i.price_list_id WHERE i.company_id=${actor.companyId} AND i.id=${quote.source.item_id} AND p.id=${quote.source.price_list_id} FOR SHARE OF i,p`.execute(
        trx,
      );
      this.pricing.validateUndiscountedFloor(quote, quote.selling_price);
      result.push({
        id: line.id ?? randomUUID(),
        sku_id: line.sku_id,
        unit_id: line.unit_id,
        qty: line.qty,
        qty_base: exactProduct(line.qty, 4, unit.conversion_to_base, 8, 4),
        conversion_to_base: unit.conversion_to_base,
        stock_location_id: locations.rows[0]!.id,
        list_price: quote.selling_price,
        selling_price: quote.selling_price,
        minimum_price_snapshot: quote.minimum_price,
        lineage: { unit, quote, binding: 'DRAFT_REFERENCE' },
      });
    }
    return result;
  }
  private async receipt(trx: Trx, actor: ActorContext, id: string) {
    const header = (
      await sql<{
        id: string;
        document_no: string;
        version_no: number;
        status: 'DRAFT' | 'RETURNED';
        subtotal: string;
        discount_total: string;
        tax_total: string;
        fee_total: string;
        rounding_adjustment: string;
        grand_total: string;
        payment_status: 'NOT_STARTED';
        settlement_intent: 'CASH' | 'CREDIT' | null;
      }>`SELECT id,document_no,version_no,status,subtotal::text,discount_total::text,tax_total::text,fee_total::text,rounding_adjustment::text,grand_total::text,payment_status,settlement_intent FROM sales_orders WHERE company_id=${actor.companyId} AND id=${id}::uuid`.execute(
        trx,
      )
    ).rows[0]!;
    const items = (
      await sql<{
        id: string;
        sku_id: string;
        unit_id: string;
        qty: string;
        line_total: string;
      }>`SELECT id,sku_id,unit_id,qty::text,line_total::text FROM sales_order_items WHERE company_id=${actor.companyId} AND sales_order_id=${id}::uuid ORDER BY line_no`.execute(
        trx,
      )
    ).rows;
    return {
      ...header,
      items,
      draft_only: true as const,
      approval_requirements: [],
      financial_integration: 'UNAVAILABLE' as const,
    };
  }
  async create(actor: ActorContext, key: string, raw: unknown, rawContext: Context) {
    const context = this.context(rawContext),
      input = parsePosDraftCreateInput(raw, context);
    return this.transaction(async (trx) => {
      await this.authorize(trx, actor, 'sales.order.create', context);
      // Scope varchar(64): base64url menyimpan seluruh SHA-256 (43 karakter), tanpa truncation.
      const scope = `sales.order.create:${Buffer.from(this.idempotency.requestHash({ actor: actor.userId, context }), 'hex').toString('base64url')}`;
      const hash = this.idempotency.requestHash({ input, context });
      const claim = await this.idempotency.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope,
        key,
        requestHash: hash,
      });
      if (claim.replay) {
        await this.authorizeReplay(trx, actor, claim.resourceId, context);
        return claim.responseJson as unknown as Awaited<
          ReturnType<SalesDraftWriteService['receipt']>
        >;
      }
      const digest = createHash('sha256')
        .update(JSON.stringify([actor.companyId, scope, key]))
        .digest('hex');
      const expired = (
        await sql<{
          id: string;
          input_hash: string | null;
        }>`SELECT o.id,a.after_json->>'input_hash' input_hash FROM sales_orders o LEFT JOIN audit_logs a ON a.company_id=o.company_id AND a.entity_id=o.id AND a.action='sales.order.created' WHERE o.company_id=${actor.companyId} AND o.idempotency_key=${digest}`.execute(
          trx,
        )
      ).rows[0];
      if (expired) {
        await this.authorizeReplay(trx, actor, expired.id, context);
        if (expired.input_hash !== hash)
          throw new AppError(
            409,
            'IDEMPOTENCY_CONFLICT',
            'Kunci sudah terikat pada permintaan draf yang berbeda.',
          );
        throw conflict('Receipt lama sudah berakhir; baca draf yang ada, jangan membuat salinan.');
      }
      const grant = await authorizeSalesDraftGrant(
        trx,
        actor,
        this.access,
        this.runtime,
        context,
        undefined,
        true,
        input.customer_id ?? null,
      );
      const at = grant ? new Date(readSalesDraftGrant(grant, trx).asOf) : new Date(),
        id = randomUUID();
      const lines = await this.lines(
        trx,
        actor,
        context,
        input.items,
        input.customer_id ?? null,
        at,
        grant,
      );
      const mode = await this.runtime.mode(trx, actor.companyId);
      const zone = await this.deliveryZone(
        trx,
        actor,
        input.fulfillment_type,
        input.delivery_zone_id,
        null,
        input.delivery_fee,
        resolveDeliveryFee(input.fulfillment_type, input.delivery_fee, '0.00'),
      );
      const fee = zone.fee;
      const totals = calculateSalesDraft(lines, mode, fee);
      const no = await allocateSalesNumber(
        trx,
        actor,
        this.numbers,
        mode,
        context.branch_id,
        'SALES_ORDER',
        id,
        { sequenceScope: 'COMPANY', template: 'DEMO-SAL-{SEQ}', period: 'NONE', minimumDigits: 6 },
      );
      await sql`INSERT INTO sales_orders(id,company_id,branch_id,counter_id,customer_id,cashier_id,document_no,status,order_at,fulfillment_type,subtotal,discount_total,tax_total,fee_total,rounding_adjustment,grand_total,payment_status,settlement_intent,idempotency_key,created_by,delivery_zone_id,delivery_zone_fee)
        VALUES(${id},${actor.companyId},${context.branch_id},${context.counter_id},${input.customer_id ?? null},${actor.userId},${no},'DRAFT',${at},${input.fulfillment_type},${totals.subtotal}::numeric,0,${totals.tax_total}::numeric,${totals.fee_total}::numeric,${totals.rounding_adjustment}::numeric,${totals.grand_total}::numeric,'NOT_STARTED',${input.settlement_intent ?? null},${digest},${actor.userId},${zone.zoneId}::uuid,${zone.zoneFee}::numeric)`.execute(
        trx,
      );
      await this.persistLines(trx, actor, id, lines, totals);
      const receipt = await this.receipt(trx, actor, id);
      await this.audit.append(trx, {
        companyId: actor.companyId,
        actorUserId: actor.userId,
        actorType: 'USER',
        action: 'sales.order.created',
        entityType: 'sales_order',
        entityId: id,
        requestId: actor.requestId,
        branchId: context.branch_id,
        after: {
          draft_profile: mode.profile,
          context,
          input_hash: hash,
          profile: totals.profile,
          lines: lines.map((l) => ({ id: l.id, lineage: l.lineage })),
          receipt,
          client_reference: input.client_reference ?? null,
        },
      });
      await this.outbox.append(trx, {
        companyId: actor.companyId,
        aggregateType: 'sales_order',
        aggregateId: id,
        eventType: 'sales.order.created',
        requestId: actor.requestId,
        payload: { document_no: no, status: 'DRAFT', draft_only: true },
      });
      await this.idempotency.complete(trx, {
        id: claim.id,
        actorId: actor.userId,
        responseCode: 201,
        responseJson: json(receipt),
        resourceType: 'sales_order',
        resourceId: id,
      });
      return receipt;
    });
  }
  private async persistLines(
    trx: Trx,
    actor: ActorContext,
    id: string,
    lines: Awaited<ReturnType<SalesDraftWriteService['lines']>>,
    totals: SalesDraftTotals,
  ) {
    // Gunakan UUID existing; hapus hanya line DRAFT yang tidak lagi diminta.
    const retained = lines.map((l) => l.id);
    await sql`DELETE FROM sales_order_items WHERE company_id=${actor.companyId} AND sales_order_id=${id}::uuid AND id<>ALL(${retained}::uuid[])`.execute(
      trx,
    );
    // Nomor urut dipindah sementara agar reorder tidak melanggar unique(parent,line_no).
    await sql`UPDATE sales_order_items SET line_no=line_no+(SELECT coalesce(max(line_no),0) FROM sales_order_items WHERE company_id=${actor.companyId} AND sales_order_id=${id}::uuid) WHERE company_id=${actor.companyId} AND sales_order_id=${id}::uuid`.execute(
      trx,
    );
    for (let index = 0; index < lines.length; index++) {
      const line = lines[index]!,
        money = totals.lines[index]!;
      await sql`INSERT INTO sales_order_items(id,company_id,sales_order_id,line_no,sku_id,stock_location_id,unit_id,qty,conversion_to_base,qty_base,list_price,selling_price,minimum_price_snapshot,discount_amount,tax_amount,line_total)
      VALUES(${line.id},${actor.companyId},${id},${index + 1},${line.sku_id},${line.stock_location_id},${line.unit_id},${line.qty}::numeric,${line.conversion_to_base}::numeric,${line.qty_base}::numeric,${line.list_price}::numeric,${line.selling_price}::numeric,${line.minimum_price_snapshot}::numeric,0,${money.tax_amount}::numeric,${money.line_total}::numeric)
      ON CONFLICT(id) DO UPDATE SET line_no=excluded.line_no,sku_id=excluded.sku_id,stock_location_id=excluded.stock_location_id,unit_id=excluded.unit_id,qty=excluded.qty,conversion_to_base=excluded.conversion_to_base,qty_base=excluded.qty_base,list_price=excluded.list_price,selling_price=excluded.selling_price,minimum_price_snapshot=excluded.minimum_price_snapshot,discount_amount=excluded.discount_amount,tax_amount=excluded.tax_amount,line_total=excluded.line_total`.execute(
        trx,
      );
    }
  }
  async update(
    actor: ActorContext,
    key: string,
    rawId: string,
    expected: number,
    raw: unknown,
    rawContext: Context,
  ) {
    const id = uuid.parse(rawId),
      context = this.context(rawContext),
      input = patchInput.parse(raw);
    if (input.adjustments?.length) throw conflict('Adjustment Sales belum tersedia.');
    return this.transaction(async (trx) => {
      const scopes = await this.authorize(trx, actor, 'sales.order.update', context);
      const row = (
        await sql<Existing>`SELECT id,branch_id,counter_id,customer_id,fulfillment_type,settlement_intent,fee_total::text,delivery_zone_id,delivery_zone_fee::text,order_at,status,version_no,document_no FROM sales_orders WHERE company_id=${actor.companyId} AND id=${id}::uuid FOR UPDATE`.execute(
          trx,
        )
      ).rows[0];
      if (!row || row.branch_id !== context.branch_id || row.counter_id !== context.counter_id)
        throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Draf tidak tersedia pada konteks ini.');
      const old = (
        await sql<{
          id: string;
          sku_id: string;
          unit_id: string;
          qty: string;
          warehouse_id: string;
        }>`SELECT l.id,l.sku_id,l.unit_id,l.qty::text,sl.warehouse_id FROM sales_order_items l JOIN stock_locations sl ON sl.company_id=l.company_id AND sl.id=l.stock_location_id WHERE l.company_id=${actor.companyId} AND l.sales_order_id=${id}::uuid ORDER BY l.line_no FOR SHARE OF l,sl`.execute(
          trx,
        )
      ).rows;
      if (
        old.some(
          (line) =>
            !this.access.isContextAllowed(
              scopes,
              actor.companyId,
              row.branch_id,
              line.warehouse_id,
              row.counter_id,
            ),
        )
      )
        throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Draf tidak tersedia dalam scope lengkap.');
      const mode = await this.runtime.mode(trx, actor.companyId);
      const marker = (
        await sql`SELECT id FROM audit_logs WHERE company_id=${actor.companyId} AND entity_id=${id}::uuid AND action='sales.order.created' AND after_json->>'draft_profile'=${mode.profile}`.execute(
          trx,
        )
      ).rows;
      if (!['DRAFT', 'RETURNED'].includes(row.status) || !marker.length)
        throw conflict('Hanya draf/revisi dengan profil penjualan yang sama dapat diubah.');
      const scope = `sales.order.update:${Buffer.from(this.idempotency.requestHash({ actor: actor.userId, id, context }), 'hex').toString('base64url')}`;
      const claim = await this.idempotency.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope,
        key,
        requestHash: this.idempotency.requestHash({ input, context, expected }),
      });
      if (claim.replay)
        return claim.responseJson as unknown as Awaited<
          ReturnType<SalesDraftWriteService['receipt']>
        >;
      if (!Number.isSafeInteger(expected) || expected !== row.version_no)
        throw new AppError(409, 'VERSION_CONFLICT', 'Draf berubah. Muat ulang versi terbaru.');
      const requested = input.items ?? old;
      const ids = requested.flatMap((line) => (line.id ? [line.id] : []));
      if (
        new Set(ids).size !== ids.length ||
        ids.some((lineId) => !old.some((line) => line.id === lineId))
      )
        throw AppError.validation(
          'items.id',
          'INVALID_LINE_ID',
          'Identitas baris harus milik draf yang sama dan tidak duplikat.',
        );
      const customer = input.customer_id === undefined ? row.customer_id : input.customer_id;
      const grant = await authorizeSalesDraftGrant(
        trx,
        actor,
        this.access,
        this.runtime,
        context,
        id,
        false,
        customer,
      );
      const fulfillment = input.fulfillment_type ?? row.fulfillment_type;
      const zone = await this.deliveryZone(
        trx,
        actor,
        fulfillment,
        input.delivery_zone_id,
        row.delivery_zone_id ? { id: row.delivery_zone_id, fee: row.delivery_zone_fee! } : null,
        input.delivery_fee,
        resolveDeliveryFee(fulfillment, input.delivery_fee, row.fee_total),
      );
      const fee = zone.fee;
      const lines = await this.lines(trx, actor, context, requested, customer, row.order_at, grant),
        totals = calculateSalesDraft(lines, mode, fee);
      const before = await this.receipt(trx, actor, id);
      await sql`UPDATE sales_orders SET customer_id=${customer},fulfillment_type=${fulfillment},settlement_intent=${input.settlement_intent ?? row.settlement_intent},subtotal=${totals.subtotal}::numeric,discount_total=0,tax_total=${totals.tax_total}::numeric,fee_total=${totals.fee_total}::numeric,delivery_zone_id=${zone.zoneId}::uuid,delivery_zone_fee=${zone.zoneFee}::numeric,rounding_adjustment=${totals.rounding_adjustment}::numeric,grand_total=${totals.grand_total}::numeric,version_no=version_no+1,updated_at=now(),updated_by=${actor.userId} WHERE company_id=${actor.companyId} AND id=${id}::uuid AND version_no=${expected}`.execute(
        trx,
      );
      await this.persistLines(trx, actor, id, lines, totals);
      const receipt = await this.receipt(trx, actor, id);
      await this.audit.append(trx, {
        companyId: actor.companyId,
        actorUserId: actor.userId,
        actorType: 'USER',
        action: 'sales.order.updated',
        entityType: 'sales_order',
        entityId: id,
        requestId: actor.requestId,
        branchId: row.branch_id,
        before,
        after: {
          context,
          profile: totals.profile,
          lines: lines.map((l) => ({ id: l.id, lineage: l.lineage })),
          receipt,
          client_reference: input.client_reference ?? null,
        },
      });
      await this.outbox.append(trx, {
        companyId: actor.companyId,
        aggregateType: 'sales_order',
        aggregateId: id,
        eventType: 'sales.order.updated',
        requestId: actor.requestId,
        payload: { document_no: row.document_no, version_no: receipt.version_no, draft_only: true },
      });
      await this.idempotency.complete(trx, {
        id: claim.id,
        actorId: actor.userId,
        responseCode: 200,
        responseJson: json(receipt),
        resourceType: 'sales_order',
        resourceId: id,
      });
      return receipt;
    });
  }
}
