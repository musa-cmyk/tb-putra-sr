import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { ActorContext } from '../../common/contracts.js';
import type { ApprovalRequestService } from '../approvals/approval-request.service.js';
import type { ProductSkuService } from '../reference-master/product-sku.service.js';
import type { PricingService } from '../pricing/pricing.service.js';
import { PRICE_ACTION, PRICE_SUBJECT } from '../pricing/pricing-approval.adapter.js';
import {
  cells,
  digest,
  stableJson,
  stagingKey,
  type ImportHandler,
  type ParsedCsv,
  type TemplateRow,
  type Trx,
} from './handler.js';
import { parseQuantity } from './opening-stock.handler.js';

// IMP-02 (Owner 2026-12-08): products, SKUs (base unit) and selling prices from barang.csv.
// One row = one SKU; rows with the same kode_barang share one product. Prices never bypass the
// pricing engine: each becomes a draft price version with its own F0-B request, which the
// Pemeriksa approves for the whole import at once ("Setujui semua harga").

/** "65000", "65.000", "65.000,50", "Rp 65.000" -> "65000.00"; null when not a money amount. */
export function parseMoney(value: string | null): string | null {
  if (value === null) return null;
  const v = value.replace(/^rp\.?/iu, '').replaceAll(/[\s\u00a0]/gu, '');
  let whole: string, cents: string;
  if (/^\d{1,3}(\.\d{3})+(,\d{1,2})?$/u.test(v) || /^\d+,\d{1,2}$/u.test(v)) {
    const [w, c = ''] = v.split(',');
    whole = w!.replaceAll('.', '');
    cents = c;
  } else if (/^\d+(\.\d{1,2})?$/u.test(v)) {
    const [w, c = ''] = v.split('.');
    whole = w!;
    cents = c;
  } else return null;
  whole = whole.replace(/^0+(?=\d)/u, '');
  if (whole.length > 17) return null;
  return `${whole}.${cents.padEnd(2, '0')}`;
}
const cents = (v: string) => BigInt(v.replace('.', ''));
const YES = new Set(['ya', 'y', '1', 'true']),
  NO = new Set(['tidak', 't', 'n', '0', 'false']);

/** Prices start at the next midnight (Asia/Jakarta) that is at least 12 hours away, so the
 * Pemeriksa has time to approve them (the pricing engine never backdates a price). */
export async function plannedPriceStart(trx: Trx): Promise<string> {
  const row = (
    await sql<{
      start: Date;
    }>`SELECT (date_trunc('day',(clock_timestamp()+interval '12 hours') AT TIME ZONE 'Asia/Jakarta')
        + interval '1 day') AT TIME ZONE 'Asia/Jakarta' AS start`.execute(trx)
  ).rows[0]!;
  return row.start.toISOString();
}

type Ref = { id: string; version_no: number };
/** Values resolved during a check (ids, flags, exact amounts), recomputed on every check. */
type Cells = Record<
  | 'product_code'
  | 'name'
  | 'category'
  | 'brand'
  | 'alias'
  | 'returnable'
  | 'sku'
  | 'unit'
  | 'selling_price'
  | 'minimum_price'
  | 'price_list'
  | 'min_stock',
  string | null
>;
const DERIVED = new Set([
  'category_id',
  'brand_id',
  'unit_id',
  'product_id',
  'returnable_flag',
  'selling_amount',
  'minimum_amount',
  'price_list_id',
  'min_stock_amount',
]);

export class ProductImportHandler implements ImportHandler {
  readonly entityType = 'sku';
  readonly targetTable = 'product_skus';
  constructor(
    private readonly products: ProductSkuService,
    private readonly pricing: PricingService,
    private readonly requests: ApprovalRequestService,
  ) {}

  rows(parsed: ParsedCsv): TemplateRow[] {
    const key = stagingKey();
    return parsed.rows.map((line, i) => {
      const { raw, get } = cells(parsed, line);
      const normalized: Record<string, string | null> = {
        product_code: get('kode_barang')?.toUpperCase() ?? null,
        name: get('nama_barang'),
        category: get('kategori'),
        brand: get('merek'),
        alias: get('alias'),
        returnable: get('bisa_diretur')?.toLowerCase() ?? null,
        sku: get('sku')?.toUpperCase() ?? null,
        unit: get('satuan'),
        selling_price: get('harga_jual'),
        minimum_price: get('harga_minimum'),
        price_list: get('daftar_harga')?.toUpperCase() ?? null,
        min_stock: get('stok_minimum'),
      };
      return {
        id: randomUUID(),
        row_ref: `baris ${i + 2}`,
        entity_type: 'sku',
        source_record_id: key(normalized.sku, i + 2),
        source_hash: digest(stableJson(raw)),
        raw_json: raw,
        normalized_json: normalized,
        validation_status: 'VALID',
        issues_json: [],
        target_table: null,
        target_id: null,
      };
    });
  }

  /** Master data by code, or by name when the store writes the name (case-insensitive). */
  private async ref(
    trx: Trx,
    table: 'categories' | 'brands' | 'units',
    companyId: string,
    v: string,
  ) {
    return (
      await sql<Ref>`SELECT id,version_no FROM ${sql.table(table)} WHERE company_id=${companyId}
        AND active AND deleted_at IS NULL AND (upper(code)=upper(${v}) OR lower(name)=lower(${v}))
        ORDER BY (upper(code)=upper(${v})) DESC LIMIT 1`.execute(trx)
    ).rows[0];
  }

  async check(trx: Trx, companyId: string, rows: TemplateRow[]) {
    const start = await plannedPriceStart(trx);
    const skus = new Map<string, number>(),
      products = new Map<string, string>();
    for (const r of rows) {
      const n = r.normalized_json;
      if (n.sku) skus.set(n.sku, (skus.get(n.sku) ?? 0) + 1);
    }
    for (const r of rows) {
      // The original cells (as staged); resolved ids are recomputed on every check.
      const n = Object.fromEntries(
        Object.entries(r.normalized_json).filter(([k]) => !DERIVED.has(k)),
      ) as Cells;
      const issues: string[] = [];
      r.target_id = null;
      r.target_table = null;
      for (const [field, label, max] of [
        ['product_code', 'kode_barang', 48],
        ['name', 'nama_barang', 200],
        ['category', 'kategori', 160],
        ['sku', 'sku', 64],
        ['unit', 'satuan', 160],
      ] as const) {
        if (!n[field]) issues.push(`${label} wajib diisi`);
        else if (n[field].length > max) issues.push(`${label} terlalu panjang`);
      }
      if (n.alias && n.alias.length > 200) issues.push('alias terlalu panjang');
      const returnable =
        n.returnable === null || YES.has(n.returnable)
          ? 'true'
          : NO.has(n.returnable)
            ? 'false'
            : null;
      if (!returnable) issues.push('bisa_diretur harus "ya" atau "tidak"');
      const category = n.category
        ? await this.ref(trx, 'categories', companyId, n.category)
        : undefined;
      if (n.category && !category) issues.push(`kategori "${n.category}" belum ada`);
      const brand = n.brand ? await this.ref(trx, 'brands', companyId, n.brand) : undefined;
      if (n.brand && !brand) issues.push(`merek "${n.brand}" belum ada`);
      const unit = n.unit ? await this.ref(trx, 'units', companyId, n.unit) : undefined;
      if (n.unit && !unit) issues.push(`satuan "${n.unit}" belum ada`);
      if (n.sku && (skus.get(n.sku) ?? 0) > 1) issues.push('sku berulang di file');
      // Every SKU of one product must describe that product the same way.
      if (n.product_code) {
        const shape = stableJson([n.name, n.category, n.brand, n.alias, returnable]);
        const first = products.get(n.product_code);
        if (first === undefined) products.set(n.product_code, shape);
        else if (first !== shape)
          issues.push(
            'nama/kategori/merek/alias/bisa_diretur berbeda dengan baris lain untuk kode_barang yang sama',
          );
      }
      // Selling price (optional); the minimum defaults to the selling price (Owner 2026-12-08).
      const selling = parseMoney(n.selling_price),
        minimum = n.minimum_price === null ? selling : parseMoney(n.minimum_price);
      let list: (Ref & { effective_to: Date | null }) | undefined;
      if (n.selling_price === null) {
        if (n.minimum_price !== null || n.price_list !== null)
          issues.push('harga_minimum/daftar_harga diisi tanpa harga_jual');
      } else {
        if (!selling) issues.push('harga_jual tidak valid (contoh: 65000 atau 65.000)');
        if (n.minimum_price !== null && !minimum) issues.push('harga_minimum tidak valid');
        if (selling && minimum && cents(minimum) > cents(selling))
          issues.push('harga_minimum lebih besar dari harga_jual');
        if (!n.price_list) issues.push('daftar_harga wajib diisi bila ada harga_jual');
        else {
          list = (
            await sql<
              Ref & { effective_to: Date | null }
            >`SELECT id,version_no,effective_to FROM price_lists
              WHERE company_id=${companyId} AND upper(code)=${n.price_list} AND active AND deleted_at IS NULL
                AND customer_id IS NULL AND effective_from<=${start}::timestamptz
                AND (effective_to IS NULL OR effective_to>${start}::timestamptz)
              ORDER BY effective_from DESC LIMIT 1`.execute(trx)
          ).rows[0];
          if (!list)
            issues.push(`daftar_harga "${n.price_list}" belum ada atau tidak berlaku mulai besok`);
        }
      }
      // Batches staged before STOK-MIN-01 have no such cell.
      const minStock = parseQuantity(n.min_stock ?? null);
      if (n.min_stock && minStock === null)
        issues.push('stok_minimum tidak valid (contoh: 20 atau 2,5)');
      // Same legacy SKU imported before -> replay (nothing new, not even a price).
      const known = n.sku
        ? (
            await sql<{ target_id: string }>`SELECT target_id FROM external_identifiers
              WHERE company_id=${companyId} AND source_system='TEMPLATE' AND entity_type='sku'
                AND source_record_id=${r.source_record_id} AND active`.execute(trx)
          ).rows[0]
        : undefined;
      let productId: string | null = null;
      if (known) {
        r.target_id = known.target_id;
        r.target_table = 'product_skus';
      } else {
        if (
          n.sku &&
          (
            await sql`SELECT 1 FROM product_skus WHERE company_id=${companyId} AND upper(sku)=${n.sku}`.execute(
              trx,
            )
          ).rows.length
        )
          issues.push('sku sudah dipakai barang lain di aplikasi');
        if (n.product_code) {
          const imported = (
            await sql<{ target_id: string }>`SELECT target_id FROM external_identifiers
              WHERE company_id=${companyId} AND source_system='TEMPLATE' AND entity_type='product'
                AND source_record_id=${n.product_code} AND active`.execute(trx)
          ).rows[0];
          if (imported) productId = imported.target_id;
          else if (
            (
              await sql`SELECT 1 FROM products WHERE company_id=${companyId}
                AND upper(code)=${n.product_code}`.execute(trx)
            ).rows.length
          )
            issues.push('kode_barang sudah dipakai barang lain di aplikasi');
        }
      }
      r.normalized_json = {
        ...n,
        category_id: category?.id ?? null,
        brand_id: brand?.id ?? null,
        unit_id: unit?.id ?? null,
        product_id: productId,
        returnable_flag: returnable,
        selling_amount: selling,
        minimum_amount: minimum,
        price_list_id: list?.id ?? null,
        min_stock_amount: minStock,
      };
      r.issues_json = issues;
      r.validation_status = issues.length ? 'ERROR' : 'VALID';
    }
  }

  async dependencies(trx: Trx, companyId: string, rows: TemplateRow[]) {
    const ids = (k: string) =>
      [...new Set(rows.map((r) => r.normalized_json[k]).filter(Boolean))] as string[];
    const versions = async (table: string, list: string[]) =>
      list.length
        ? (
            await sql<Ref>`SELECT id,version_no FROM ${sql.table(table)} WHERE company_id=${companyId}
              AND id IN (${sql.join(list.map((t) => sql`${t}::uuid`))}) ORDER BY id FOR SHARE`.execute(
              trx,
            )
          ).rows
        : [];
    return {
      categories: await versions('categories', ids('category_id')),
      brands: await versions('brands', ids('brand_id')),
      units: await versions('units', ids('unit_id')),
      products: await versions('products', ids('product_id')),
      price_lists: await versions('price_lists', ids('price_list_id')),
    };
  }

  private async identity(
    trx: Trx,
    actor: ActorContext,
    batchId: string,
    entity: 'product' | 'sku',
    source: string,
    hash: string,
    target: string,
  ) {
    await sql`INSERT INTO external_identifiers(id,company_id,source_system,source_version,entity_type,source_record_id,
        source_hash,target_table,target_id,migration_batch_id,created_by)
      VALUES(${randomUUID()},${actor.companyId},'TEMPLATE','1',${entity},${source},${hash},
        ${entity === 'product' ? 'products' : 'product_skus'},${target}::uuid,${batchId}::uuid,${actor.userId})`.execute(
      trx,
    );
  }

  async write(
    trx: Trx,
    actor: ActorContext,
    batchId: string,
    r: TemplateRow,
    context: Map<string, string>,
  ): Promise<string> {
    const n = r.normalized_json,
      code = n.product_code!;
    let productId = n.product_id ?? context.get(code);
    if (!productId) {
      const shape = {
        code,
        name: n.name!,
        alias: n.alias,
        category_id: n.category_id!,
        brand_id: n.brand_id,
        returnable: n.returnable_flag === 'true',
      };
      productId = (
        await this.products.createProduct(
          actor,
          'imp-p-' + digest(batchId + '|' + code),
          shape,
          trx,
        )
      ).id;
      await this.identity(
        trx,
        actor,
        batchId,
        'product',
        code,
        digest(stableJson(shape)),
        productId,
      );
    }
    context.set(code, productId);
    const sku = await this.products.createSku(
      actor,
      'imp-s-' + digest(batchId + '|' + r.source_record_id),
      productId,
      {
        sku: n.sku!,
        base_unit_id: n.unit_id!,
        ...(n.min_stock_amount ? { min_stock_default: n.min_stock_amount } : {}),
      },
      trx,
    );
    await this.identity(trx, actor, batchId, 'sku', r.source_record_id, r.source_hash, sku.id);
    if (n.selling_amount && n.price_list_id) {
      const list = await this.pricing.row(trx, actor, n.price_list_id);
      const item = await this.pricing.save(
        actor,
        'imp-price-' + digest(batchId + '|' + r.source_record_id),
        {
          sku_id: sku.id,
          unit_id: n.unit_id,
          selling_price: n.selling_amount,
          minimum_price: n.minimum_amount,
          supersedes_price_item_id: null,
          supersedes_price_item_version_no: null,
          effective_from: await plannedPriceStart(trx),
          effective_to:
            list.effective_to === null ? null : new Date(String(list.effective_to)).toISOString(),
        },
        undefined,
        undefined,
        n.price_list_id,
        trx,
      );
      await this.requests.createWithinTransaction(
        trx,
        actor,
        'imp-price-req-' + digest(batchId + '|' + r.source_record_id),
        {
          subjectType: PRICE_SUBJECT,
          subjectId: String(item.id),
          actionCode: PRICE_ACTION,
          payloadSchemaVersion: 1,
          expectedSubjectVersion: Number(item.version_no),
          proposedPayload: this.pricing.activationProposal(
            item,
            list,
            `Impor data lama (batch ${batchId.slice(0, 8)}, ${r.row_ref})`,
          ),
        },
      );
    }
    return sku.id;
  }

  async reconcile(trx: Trx, companyId: string, r: TemplateRow): Promise<string | null> {
    const n = r.normalized_json;
    const s = (
      await sql<{
        sku: string;
        code: string;
        minimum_ok: boolean;
      }>`SELECT s.sku,p.code,s.min_stock_default=${n.min_stock_amount ?? '0'}::numeric minimum_ok FROM product_skus s
        JOIN products p ON p.company_id=s.company_id AND p.id=s.product_id
        JOIN external_identifiers e ON e.company_id=s.company_id AND e.target_id=s.id AND e.active
          AND e.source_system='TEMPLATE' AND e.entity_type='sku' AND e.source_record_id=${r.source_record_id}
        WHERE s.company_id=${companyId} AND s.id=${r.target_id}::uuid`.execute(trx)
    ).rows[0];
    if (!['COMMITTED', 'REPLAYED'].includes(r.validation_status) || !s)
      return 'barang tidak ditemukan';
    if (r.validation_status !== 'COMMITTED') return null;
    if (s.sku !== n.sku || s.code !== n.product_code) return 'kode barang/SKU berbeda dari file';
    if (!s.minimum_ok) return 'stok minimum berbeda dari file';
    if (n.selling_amount) {
      const price = (
        await sql`SELECT 1 FROM price_list_items WHERE company_id=${companyId} AND sku_id=${r.target_id}::uuid
          AND price_list_id=${n.price_list_id}::uuid AND selling_price=${n.selling_amount}::numeric
          AND minimum_price=${n.minimum_amount}::numeric AND deleted_at IS NULL`.execute(trx)
      ).rows;
      if (!price.length) return 'harga jual tidak tersimpan';
    }
    return null;
  }
}
