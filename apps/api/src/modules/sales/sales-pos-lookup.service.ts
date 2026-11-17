import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { z } from 'zod';
import type { Database } from '@tbpsr/database';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { DATABASE } from '../../infrastructure/tokens.js';
import { AccessPolicyService } from '../identity-access/access-policy.service.js';
import { PricingResolverService } from '../pricing/pricing-resolver.service.js';
import { SalesDraftRuntime } from './sales-draft-runtime.js';
import {
  authorizeSalesDraftGrant,
  parseSalesPosContext,
  readSalesDraftGrant,
  type SalesPosContext,
} from './sales-draft-authority.js';

export const salesPosQuery = z
  .object({
    search: z.string().trim().max(160).optional(),
    barcode: z.string().trim().min(1).max(64).optional(),
    page_size: z.coerce.number().int().min(1).max(100).default(25),
    cursor: z.string().uuid().optional(),
    order_id: z.string().uuid().optional(),
  })
  .strict()
  .refine((v) => !(v.search && v.barcode), { message: 'Pilih pencarian atau barcode.' });
interface OptionRow {
  option_id: string;
  sku_id: string;
  sku: string;
  product_name: string;
  product_id: string;
  product_image_sha256: string | null;
  category_id: string;
  category_name: string;
  unit_id: string;
  unit_code: string;
  unit_scale: number;
  sku_unit_revision: number;
  conversion_to_base: string;
  version_no: number;
  sku_version: number;
  product_version: number;
  barcode: string | null;
  barcode_target: 'SKU' | 'SKU_UNIT' | null;
  available_qty: string;
  balance_version: number | null;
  known_stock: boolean;
}

@Injectable()
export class SalesPosLookupService {
  constructor(
    @Inject(DATABASE) readonly db: Database,
    readonly access: AccessPolicyService,
    readonly runtime: SalesDraftRuntime,
    readonly pricing: PricingResolverService,
  ) {}
  async lookup(actor: ActorContext, raw: unknown, rawContext: SalesPosContext) {
    const query = salesPosQuery.parse(raw),
      context = parseSalesPosContext(rawContext);
    return this.db
      .transaction()
      .setIsolationLevel('repeatable read')
      .execute(async (trx) => {
        const grant = await authorizeSalesDraftGrant(
          trx,
          actor,
          this.access,
          this.runtime,
          context,
          query.order_id,
        );
        const state = readSalesDraftGrant(grant, trx);
        const locations = (
          await sql<{
            id: string;
            name: string;
          }>`SELECT id,name FROM stock_locations WHERE company_id=${actor.companyId} AND branch_id=${context.branch_id}::uuid AND warehouse_id=${context.warehouse_id}::uuid AND location_type='WAREHOUSE' AND active AND deleted_at IS NULL AND sellable ORDER BY id FOR SHARE`.execute(
            trx,
          )
        ).rows;
        if (locations.length !== 1)
          throw new AppError(
            409,
            'STATE_CONFLICT',
            'Lokasi sumber penjualan tidak tunggal atau tidak tersedia.',
          );
        const location = locations[0]!;
        const search = query.search?.replace(/[\\%_]/g, '\\$&');
        const filter = search
          ? sql`AND (p.name ILIKE ${'%' + search + '%'} ESCAPE '\' OR s.sku ILIKE ${'%' + search + '%'} ESCAPE '\' OR p.alias ILIKE ${'%' + search + '%'} ESCAPE '\')`
          : sql``;
        const rows = (
          await sql<OptionRow>`SELECT su.id option_id,s.id sku_id,s.sku,p.name product_name,p.id product_id,trim(pi.sha256) product_image_sha256,p.category_id,c.name category_name,
        su.unit_id,u.code unit_code,u.decimal_scale unit_scale,su.revision_no sku_unit_revision,su.conversion_to_base::text,
        su.version_no,s.version_no sku_version,p.version_no product_version,bc.barcode,bc.target_type barcode_target,
        COALESCE(b.available_qty,0)::numeric(19,4)::text available_qty,b.version_no balance_version,
        (b.sku_id IS NOT NULL OR (NOT EXISTS(SELECT 1 FROM inventory_ledger il WHERE il.company_id=s.company_id AND il.sku_id=s.id AND il.stock_location_id=${location.id}::uuid)
        AND NOT EXISTS(SELECT 1 FROM stock_reservations sr WHERE sr.company_id=s.company_id AND sr.sku_id=s.id AND sr.stock_location_id=${location.id}::uuid AND sr.status IN ('ACTIVE','PARTIAL')))) known_stock
        FROM sku_units su JOIN product_skus s ON s.company_id=su.company_id AND s.id=su.sku_id
        JOIN products p ON p.company_id=s.company_id AND p.id=s.product_id JOIN categories c ON c.company_id=p.company_id AND c.id=p.category_id
        LEFT JOIN attachments pi ON pi.company_id=p.company_id AND pi.id=p.image_attachment_id AND pi.classification='PRODUCT_IMAGE'
        JOIN units u ON u.company_id=su.company_id AND u.id=su.unit_id
        LEFT JOIN stock_balances b ON b.company_id=s.company_id AND b.sku_id=s.id AND b.stock_location_id=${location.id}::uuid
        LEFT JOIN LATERAL(SELECT r.barcode,r.target_type FROM barcode_registry r WHERE r.company_id=s.company_id AND
          ((r.target_type='SKU' AND r.product_sku_id=s.id AND s.barcode=r.barcode)
          OR (r.target_type='SKU_UNIT' AND r.sku_unit_id=su.id AND su.barcode=r.barcode AND su.effective_from<=now() AND (su.effective_to IS NULL OR su.effective_to>now())))
          ${query.barcode ? sql`AND r.barcode=${query.barcode}` : sql``} ORDER BY (r.target_type='SKU_UNIT') DESC LIMIT 1) bc ON true
        WHERE su.company_id=${actor.companyId} AND su.active AND su.deleted_at IS NULL AND su.allow_sales
        AND su.effective_from<=${state.asOf}::timestamptz AND (su.effective_to IS NULL OR su.effective_to>${state.asOf}::timestamptz)
        AND s.active AND s.deleted_at IS NULL AND s.sales_enabled AND p.active AND p.deleted_at IS NULL AND u.active AND u.deleted_at IS NULL
        ${query.cursor ? sql`AND su.id>${query.cursor}::uuid` : sql``} ${query.barcode ? sql`AND bc.barcode IS NOT NULL` : sql``} ${filter}
        ORDER BY su.id LIMIT ${query.page_size + 1}`.execute(trx)
        ).rows;
        const items = [],
          fingerprints = [];
        for (const row of rows.slice(0, query.page_size)) {
          if (!row.known_stock)
            throw new AppError(409, 'DEPENDENCY_UNAVAILABLE', 'Proyeksi stok belum tersedia.');
          let reference_price: string | null = null,
            price_available = false;
          let pricingFingerprint: unknown = 'UNAVAILABLE';
          try {
            const quote = await this.pricing.resolveSalesDraftWithinTransaction(
              grant,
              row.sku_id,
              row.unit_id,
              trx,
            );
            this.pricing.validateUndiscountedFloor(quote, quote.selling_price);
            reference_price = quote.selling_price;
            price_available = true;
            pricingFingerprint = {
              source: quote.source,
              approval: quote.approval,
              effective_from: quote.effective_from,
              effective_to: quote.effective_to,
            };
          } catch (error) {
            if (
              !(error instanceof AppError) ||
              !['STATE_CONFLICT', 'APPROVAL_REQUIRED', 'VALIDATION_FAILED'].includes(error.code)
            )
              throw error;
          }
          const {
            version_no,
            sku_version,
            product_version,
            balance_version,
            known_stock,
            ...visible
          } = row;
          void known_stock;
          fingerprints.push({
            id: row.option_id,
            version_no,
            sku_version,
            product_version,
            balance_version,
            pricing: pricingFingerprint,
            available: row.available_qty,
          });
          items.push({
            ...visible,
            company_id: actor.companyId,
            branch_id: context.branch_id,
            stock_location_id: location.id,
            location_name: location.name,
            association_state: 'CURRENT' as const,
            active: true,
            sales_enabled: true,
            reference_price,
            price_available,
            unavailable_reason: price_available ? null : 'PRICE_UNAVAILABLE',
          });
        }
        const scopes = (await this.access.scopes(actor, trx))
          .map((s) => ({ type: s.scope_type, id: s.scope_id, effect: s.effect }))
          .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
        const projection_key = createHash('sha256')
          .update(
            JSON.stringify({
              actor: actor.userId,
              session: actor.sessionId,
              epoch: actor.securityEpoch,
              context,
              scopes,
            }),
          )
          .digest('hex');
        return {
          items,
          next_cursor: rows.length > query.page_size ? items.at(-1)!.option_id : null,
          context: {
            company_id: actor.companyId,
            ...context,
            actor_id: actor.userId,
            session_id: actor.sessionId,
            session_epoch: actor.securityEpoch,
            stock_location_ids: [location.id],
            projection_key,
          },
          source_fingerprint: createHash('sha256')
            .update(JSON.stringify(fingerprints))
            .digest('hex'),
          data_as_of: state.asOf,
          draft_only: true,
        };
      });
  }
}
