import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { ActorContext } from '../../common/contracts.js';
import type { InventoryPostingService } from '../inventory/inventory-posting.service.js';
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

// IMP-03 (Owner 2026-12-08): opening stock from stok-awal.csv. One row = one SKU at one warehouse
// location. Each row posts one OPENING_BALANCE through the inventory ledger service (ledger, balance,
// weighted-average cost); the posting's lineage (TEMPLATE, external_id) makes a replay harmless.
// An opening balance is only for a SKU/location with no stock history; later corrections use
// Penyesuaian stok.

/** "120", "1.500" (thousands), "1,5" or "1.5" (decimal) -> canonical decimal text; else null. */
export function parseQuantity(value: string | null): string | null {
  if (value === null) return null;
  const v = value.replaceAll(/[\s\u00a0]/gu, '');
  let whole: string, fraction: string;
  if (/^\d{1,3}(\.\d{3})+(,\d{1,4})?$/u.test(v)) {
    const [w, f = ''] = v.split(',');
    whole = w!.replaceAll('.', '');
    fraction = f;
  } else if (/^\d+([.,]\d{1,4})?$/u.test(v)) {
    const [w, f = ''] = v.split(/[.,]/u);
    whole = w!;
    fraction = f;
  } else return null;
  whole = whole.replace(/^0+(?=\d)/u, '');
  if (whole.length > 14) return null;
  fraction = fraction.replace(/0+$/u, '');
  return fraction ? `${whole}.${fraction}` : whole;
}
/** Unit cost per base unit: "12500", "12.500", "Rp 12.500,75" -> scale-2 text; else null. */
export function parseCost(value: string | null): string | null {
  if (value === null) return null;
  const v = value.replace(/^rp\.?/iu, '');
  const q = parseQuantity(v);
  if (q === null || (q.split('.')[1] ?? '').length > 2) return null;
  return q;
}

type Cells = Record<'sku' | 'location' | 'quantity' | 'unit_cost', string | null>;
type Ref = { id: string; version_no: number };
const DERIVED = new Set(['sku_id', 'location_id', 'quantity_value', 'cost_value', 'lineage']);

export class OpeningStockImportHandler implements ImportHandler {
  readonly entityType = 'opening_stock';
  readonly targetTable = 'inventory_postings';
  constructor(private readonly inventory: InventoryPostingService) {}

  rows(parsed: ParsedCsv): TemplateRow[] {
    const key = stagingKey();
    return parsed.rows.map((line, i) => {
      const { raw, get } = cells(parsed, line);
      const normalized: Record<string, string | null> = {
        sku: get('sku')?.toUpperCase() ?? null,
        location: get('lokasi'),
        quantity: get('jumlah'),
        unit_cost: get('harga_pokok'),
      };
      const pair =
        normalized.sku && normalized.location
          ? `${normalized.sku}@${normalized.location.toUpperCase()}`
          : null;
      return {
        id: randomUUID(),
        row_ref: `baris ${i + 2}`,
        entity_type: 'opening_stock',
        source_record_id: key(pair, i + 2),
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

  async check(trx: Trx, companyId: string, rows: TemplateRow[]) {
    // Pass 1: resolve every row's SKU and location, so duplicates are found by what they mean.
    const resolved = [];
    for (const r of rows) {
      const n = Object.fromEntries(
        Object.entries(r.normalized_json).filter(([k]) => !DERIVED.has(k)),
      ) as Cells;
      const sku = n.sku
        ? (
            await sql<
              Ref & { decimal_scale: number }
            >`SELECT s.id,s.version_no,u.decimal_scale FROM product_skus s
              JOIN units u ON u.company_id=s.company_id AND u.id=s.base_unit_id
              WHERE s.company_id=${companyId} AND upper(s.sku)=${n.sku} AND s.active AND s.deleted_at IS NULL`.execute(
              trx,
            )
          ).rows[0]
        : undefined;
      const location = n.location
        ? (
            await sql<
              Ref & { code: string }
            >`SELECT id,version_no,code FROM stock_locations WHERE company_id=${companyId}
              AND location_type='WAREHOUSE' AND active AND deleted_at IS NULL
              AND (upper(code)=upper(${n.location}) OR lower(name)=lower(${n.location}))
              ORDER BY (upper(code)=upper(${n.location})) DESC LIMIT 1`.execute(trx)
          ).rows[0]
        : undefined;
      resolved.push({ r, n, sku, location });
    }
    const pairs = new Map<string, number>();
    for (const { sku, location } of resolved)
      if (sku && location)
        pairs.set(sku.id + location.id, (pairs.get(sku.id + location.id) ?? 0) + 1);
    // Pass 2: every check on the resolved row.
    for (const { r, n, sku, location } of resolved) {
      const issues: string[] = [];
      r.target_id = null;
      r.target_table = null;
      if (!n.sku) issues.push('sku wajib diisi');
      if (!n.location) issues.push('lokasi wajib diisi');
      if (!n.quantity) issues.push('jumlah wajib diisi');
      if (n.sku && !sku) issues.push(`sku "${n.sku}" belum ada (impor barang dulu)`);
      if (n.location && !location)
        issues.push(`lokasi "${n.location}" belum ada atau bukan lokasi gudang`);
      const quantity = parseQuantity(n.quantity);
      if (n.quantity && quantity === null) issues.push('jumlah tidak valid (contoh: 120 atau 1,5)');
      else if (quantity !== null && /^0(\.0*)?$/u.test(quantity))
        issues.push('jumlah harus lebih dari 0');
      else if (
        quantity !== null &&
        sku &&
        (quantity.split('.')[1] ?? '').length > sku.decimal_scale
      )
        issues.push(
          sku.decimal_scale === 0
            ? 'jumlah harus bilangan bulat untuk satuan barang ini'
            : `jumlah paling banyak ${sku.decimal_scale} angka di belakang koma`,
        );
      const cost = parseCost(n.unit_cost);
      if (n.unit_cost && cost === null)
        issues.push('harga_pokok tidak valid (contoh: 12500 atau 12.500)');
      const lineage = sku && location ? `${n.sku}@${location.code.toUpperCase()}` : null;
      if (sku && location && (pairs.get(sku.id + location.id) ?? 0) > 1)
        issues.push('sku dan lokasi yang sama muncul lebih dari sekali di file');
      if (sku && location && lineage) {
        // The same row imported before -> replay; a different amount is an error, never a 2nd opening.
        const known = (
          await sql<{
            id: string;
            qty: string;
          }>`SELECT p.id,l.qty_delta_base::text qty FROM inventory_postings p
              JOIN inventory_ledger l ON l.company_id=p.company_id AND l.inventory_posting_id=p.id
              WHERE p.company_id=${companyId} AND p.source_system='TEMPLATE' AND p.external_id=${'OPENING|' + lineage}`.execute(
            trx,
          )
        ).rows[0];
        if (known) {
          if (quantity !== null && Number(known.qty) !== Number(quantity))
            issues.push(
              'stok awal barang ini sudah pernah diimpor dengan jumlah lain; koreksi lewat Penyesuaian stok',
            );
          else {
            r.target_id = known.id;
            r.target_table = 'inventory_postings';
          }
        } else if (
          (
            await sql`SELECT 1 FROM inventory_ledger WHERE company_id=${companyId} AND sku_id=${sku.id}::uuid
              AND stock_location_id=${location.id}::uuid LIMIT 1`.execute(trx)
          ).rows.length
        )
          issues.push(
            'barang ini sudah punya riwayat stok di lokasi itu; koreksi lewat Penyesuaian stok',
          );
      }
      r.normalized_json = {
        ...n,
        sku_id: sku?.id ?? null,
        location_id: location?.id ?? null,
        quantity_value: quantity,
        cost_value: cost,
        lineage,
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
      skus: await versions('product_skus', ids('sku_id')),
      locations: await versions('stock_locations', ids('location_id')),
    };
  }

  async write(trx: Trx, actor: ActorContext, batchId: string, r: TemplateRow): Promise<string> {
    const n = r.normalized_json;
    const posted = await this.inventory.postWithinTransaction(
      trx,
      actor,
      'imp-open-' + digest(batchId + '|' + r.source_record_id).slice(0, 80),
      {
        posting_type: 'OPENING_BALANCE',
        movement_type: 'OPENING_BALANCE',
        stock_location_id: n.location_id!,
        sku_id: n.sku_id!,
        quantity: n.quantity_value!,
        occurred_at: new Date().toISOString(),
        reference_type: 'MIGRATION_BATCH',
        reference_id: batchId,
        reference_line_id: r.id,
        unit_cost: n.cost_value,
        source_system: 'TEMPLATE',
        external_id: 'OPENING|' + n.lineage!,
      },
    );
    return posted.posting_id;
  }

  async reconcile(trx: Trx, companyId: string, r: TemplateRow): Promise<string | null> {
    const n = r.normalized_json;
    const row = (
      await sql<{
        sku_id: string;
        stock_location_id: string;
        qty: string;
      }>`SELECT l.sku_id,l.stock_location_id,
          l.qty_delta_base::text qty FROM inventory_postings p
        JOIN inventory_ledger l ON l.company_id=p.company_id AND l.inventory_posting_id=p.id
        WHERE p.company_id=${companyId} AND p.id=${r.target_id}::uuid AND p.posting_type='OPENING_BALANCE'
          AND p.source_system='TEMPLATE' AND p.external_id=${'OPENING|' + String(n.lineage)}`.execute(
        trx,
      )
    ).rows[0];
    if (!['COMMITTED', 'REPLAYED'].includes(r.validation_status) || !row)
      return 'stok awal tidak ditemukan';
    if (
      row.sku_id !== n.sku_id ||
      row.stock_location_id !== n.location_id ||
      Number(row.qty) !== Number(n.quantity_value)
    )
      return 'stok awal berbeda dari file';
    return null;
  }
}
