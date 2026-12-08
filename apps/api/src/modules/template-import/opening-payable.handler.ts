import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { ActorContext } from '../../common/contracts.js';
import type { SupplierInvoiceService } from '../purchasing/supplier-invoice.service.js';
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
import { parseDate } from './opening-receivable.handler.js';
import { parseCost } from './opening-stock.handler.js';

// IMP-06 (Owner 2026-12-08): opening payables from utang-awal.csv = the store's old unpaid supplier
// invoices. Each row becomes a supplier invoice without purchase order or lines, posted through the supplier
// invoice service (one INVOICE payable entry), so the existing supplier payment flow pays it and it shows
// in open payables. The database accepts such an invoice only as evidence of a row of an approved TEMPLATE
// batch (migration 000111).

type Ref = { id: string; version_no: number };
const DERIVED = new Set(['supplier_id', 'branch_id']);
type Cells = Record<
  | 'supplier_no'
  | 'invoice_no'
  | 'invoice_date'
  | 'due_date'
  | 'amount'
  | 'branch'
  | 'invoice_date_value'
  | 'due_date_value'
  | 'amount_value',
  string | null
>;

export class OpeningPayableImportHandler implements ImportHandler {
  readonly entityType = 'opening_payable';
  readonly targetTable = 'supplier_invoices';
  constructor(private readonly invoices: SupplierInvoiceService) {}

  rows(parsed: ParsedCsv): TemplateRow[] {
    const key = stagingKey();
    return parsed.rows.map((line, i) => {
      const { raw, get } = cells(parsed, line);
      const invoiceDate = parseDate(get('tanggal_faktur'));
      const amount = get('sisa_utang');
      // Dates and amount are parsed when staged (pure text rules) so the database can check the evidence.
      const normalized: Record<string, string | null> = {
        supplier_no: get('kode_pemasok')?.toUpperCase() ?? null,
        invoice_no: get('no_faktur')?.toUpperCase() ?? null,
        invoice_date: get('tanggal_faktur'),
        due_date: get('jatuh_tempo'),
        amount,
        branch: get('cabang'),
        invoice_date_value: invoiceDate,
        due_date_value: get('jatuh_tempo') === null ? invoiceDate : parseDate(get('jatuh_tempo')),
        amount_value: parseCost(amount),
      };
      return {
        id: randomUUID(),
        row_ref: `baris ${i + 2}`,
        entity_type: 'opening_payable',
        source_record_id: key(
          normalized.invoice_no && normalized.supplier_no
            ? `${normalized.invoice_no}@${normalized.supplier_no}`
            : null,
          i + 2,
        ),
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
    const today = (
      await sql<{
        d: string;
      }>`SELECT (clock_timestamp() AT TIME ZONE 'Asia/Jakarta')::date::text d`.execute(trx)
    ).rows[0]!.d;
    const branches = (
      await sql<Ref & { code: string; name: string }>`SELECT id,version_no,code,name FROM branches
        WHERE company_id=${companyId} AND active ORDER BY code`.execute(trx)
    ).rows;
    const pairs = new Map<string, number>();
    for (const r of rows) {
      const n = r.normalized_json;
      if (n.supplier_no && n.invoice_no) {
        const k = `${n.supplier_no}|${n.invoice_no}`;
        pairs.set(k, (pairs.get(k) ?? 0) + 1);
      }
    }
    for (const r of rows) {
      const n = Object.fromEntries(
        Object.entries(r.normalized_json).filter(([k]) => !DERIVED.has(k)),
      ) as Cells;
      const issues: string[] = [];
      r.target_id = null;
      r.target_table = null;
      const b = n.branch;
      const branch = b
        ? (branches.find((x) => x.code.toUpperCase() === b.toUpperCase()) ??
          branches.find((x) => x.name.toLowerCase() === b.toLowerCase()))
        : branches.length === 1
          ? branches[0]
          : undefined;
      if (!n.supplier_no) issues.push('kode_pemasok wajib diisi');
      if (!n.invoice_no) issues.push('no_faktur wajib diisi');
      else if (n.invoice_no.length > 96) issues.push('no_faktur terlalu panjang');
      if (!n.invoice_date) issues.push('tanggal_faktur wajib diisi');
      else if (!n.invoice_date_value)
        issues.push('tanggal_faktur tidak valid (contoh: 31/12/2026)');
      else if (n.invoice_date_value > today)
        issues.push('tanggal_faktur tidak boleh di masa depan');
      if (n.due_date && !n.due_date_value)
        issues.push('jatuh_tempo tidak valid (contoh: 31/01/2027)');
      else if (n.invoice_date_value && n.due_date_value && n.due_date_value < n.invoice_date_value)
        issues.push('jatuh_tempo tidak boleh sebelum tanggal_faktur');
      if (!n.amount) issues.push('sisa_utang wajib diisi');
      else if (!n.amount_value)
        issues.push('sisa_utang tidak valid (contoh: 1500000 atau 1.500.000)');
      else if (/^0(\.0*)?$/u.test(n.amount_value)) issues.push('sisa_utang harus lebih dari 0');
      if (!branch)
        issues.push(
          b
            ? `cabang "${b}" belum ada atau tidak aktif`
            : 'cabang wajib diisi (toko punya lebih dari satu cabang)',
        );
      if (n.supplier_no && n.invoice_no && (pairs.get(`${n.supplier_no}|${n.invoice_no}`) ?? 0) > 1)
        issues.push('no_faktur pemasok yang sama muncul lebih dari sekali di file');
      const supplier = n.supplier_no
        ? (
            await sql<Ref>`SELECT id,version_no FROM suppliers WHERE company_id=${companyId}
              AND upper(supplier_no)=${n.supplier_no} AND deleted_at IS NULL`.execute(trx)
          ).rows[0]
        : undefined;
      if (n.supplier_no && !supplier)
        issues.push(`pemasok "${n.supplier_no}" belum ada (impor pemasok dulu)`);
      if (supplier && n.invoice_no) {
        const existing = (
          await sql<{
            id: string;
            original_amount: string;
            opening_import_row_id: string | null;
          }>`SELECT id,original_amount::text,opening_import_row_id FROM supplier_invoices
            WHERE company_id=${companyId} AND supplier_id=${supplier.id}::uuid
              AND upper(supplier_invoice_no)=${n.invoice_no}`.execute(trx)
        ).rows[0];
        if (existing) {
          // Imported before with the same amount -> replay; anything else is a clash.
          if (
            existing.opening_import_row_id &&
            n.amount_value &&
            Number(existing.original_amount) === Number(n.amount_value)
          ) {
            r.target_id = existing.id;
            r.target_table = 'supplier_invoices';
          } else if (existing.opening_import_row_id)
            issues.push('faktur lama ini sudah pernah diimpor dengan jumlah lain');
          else issues.push('no_faktur sudah dipakai tagihan lain dari pemasok ini');
        }
      }
      r.normalized_json = {
        ...n,
        supplier_id: supplier?.id ?? null,
        branch_id: branch?.id ?? null,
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
      suppliers: await versions('suppliers', ids('supplier_id')),
      branches: await versions('branches', ids('branch_id')),
    };
  }

  async write(trx: Trx, actor: ActorContext, _batchId: string, r: TemplateRow): Promise<string> {
    const n = r.normalized_json,
      id = randomUUID();
    await sql`INSERT INTO supplier_invoices(id,company_id,branch_id,supplier_id,purchase_order_id,supplier_invoice_no,
        invoice_date,due_date,match_status,original_amount,match_facts_json,created_by,opening_import_row_id)
      VALUES(${id},${actor.companyId},${n.branch_id}::uuid,${n.supplier_id}::uuid,NULL,${n.invoice_no},
        ${n.invoice_date_value}::date,${n.due_date_value}::date,'MATCHED',${n.amount_value}::numeric,'[]'::jsonb,
        ${actor.userId},${r.id}::uuid)`.execute(trx);
    await this.invoices.postPayable(
      trx,
      actor,
      await this.invoices.invoiceRow(trx, actor.companyId, id, true),
    );
    return id;
  }

  async reconcile(trx: Trx, companyId: string, r: TemplateRow): Promise<string | null> {
    const n = r.normalized_json;
    const row = (
      await sql<{
        supplier_id: string;
        branch_id: string;
        invoice_no: string;
        amount: string;
        origin: string;
        status: string;
      }>`SELECT i.supplier_id,i.branch_id,i.supplier_invoice_no invoice_no,i.original_amount::text amount,i.status,
          (SELECT coalesce(sum(amount_delta),0)::text FROM payable_ledger l WHERE l.company_id=i.company_id
            AND l.supplier_invoice_id=i.id AND l.entry_type='INVOICE') origin
        FROM supplier_invoices i WHERE i.company_id=${companyId} AND i.id=${r.target_id}::uuid
          AND i.opening_import_row_id IS NOT NULL`.execute(trx)
    ).rows[0];
    if (!['COMMITTED', 'REPLAYED'].includes(r.validation_status) || !row)
      return 'faktur lama tidak ditemukan';
    if (
      row.status !== 'POSTED' ||
      row.supplier_id !== n.supplier_id ||
      row.branch_id !== n.branch_id ||
      row.invoice_no !== n.invoice_no ||
      Number(row.amount) !== Number(n.amount_value) ||
      Number(row.origin) !== Number(n.amount_value)
    )
      return 'faktur lama berbeda dari file';
    return null;
  }
}
