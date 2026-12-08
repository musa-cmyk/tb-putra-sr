import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { ActorContext } from '../../common/contracts.js';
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
import { parseCost } from './opening-stock.handler.js';

// IMP-05 (Owner 2026-12-08): opening receivables from piutang-awal.csv = the store's old unpaid invoices.
// Each row becomes a POSTED invoice without a sales order (not new revenue) plus one INVOICE receivable
// entry, so the cashier collects it with the existing payment flow (by invoice number), and it counts in
// receivable aging and credit exposure. The database accepts such an invoice only as evidence of a row of
// an approved TEMPLATE batch (migration 000110).

/** "31/12/2026", "1-2-2026", "2026-12-31" -> "YYYY-MM-DD" for a real calendar date; else null. */
export function parseDate(value: string | null): string | null {
  if (value === null) return null;
  const v = value.trim();
  let y: number, m: number, d: number;
  const dmy = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/u.exec(v),
    ymd = /^(\d{4})-(\d{1,2})-(\d{1,2})$/u.exec(v);
  if (dmy) [d, m, y] = [Number(dmy[1]), Number(dmy[2]), Number(dmy[3])];
  else if (ymd) [y, m, d] = [Number(ymd[1]), Number(ymd[2]), Number(ymd[3])];
  else return null;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (
    date.getUTCFullYear() !== y ||
    date.getUTCMonth() !== m - 1 ||
    date.getUTCDate() !== d ||
    y < 2000
  )
    return null;
  return date.toISOString().slice(0, 10);
}

type Ref = { id: string; version_no: number };
const DERIVED = new Set(['customer_id', 'branch_id']);
type Cells = Record<
  | 'customer_no'
  | 'document_no'
  | 'invoice_date'
  | 'due_date'
  | 'amount'
  | 'branch'
  | 'invoice_date_value'
  | 'due_date_value'
  | 'amount_value',
  string | null
>;

export class OpeningReceivableImportHandler implements ImportHandler {
  readonly entityType = 'opening_receivable';
  readonly targetTable = 'sales_invoices';

  rows(parsed: ParsedCsv): TemplateRow[] {
    const key = stagingKey();
    return parsed.rows.map((line, i) => {
      const { raw, get } = cells(parsed, line);
      const invoiceDate = parseDate(get('tanggal_nota'));
      const amount = get('sisa_piutang');
      // Dates and amount are parsed when staged (pure text rules) so the database can check the evidence.
      const normalized: Record<string, string | null> = {
        customer_no: get('kode_pelanggan')?.toUpperCase() ?? null,
        document_no: get('no_nota')?.toUpperCase() ?? null,
        invoice_date: get('tanggal_nota'),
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
        entity_type: 'opening_receivable',
        source_record_id: key(
          normalized.document_no
            ? `${normalized.document_no}@${(normalized.branch ?? '').toUpperCase()}`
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
    const resolved = rows.map((r) => {
      const n = Object.fromEntries(
        Object.entries(r.normalized_json).filter(([k]) => !DERIVED.has(k)),
      ) as Cells;
      const b = n.branch;
      const branch = b
        ? (branches.find((x) => x.code.toUpperCase() === b.toUpperCase()) ??
          branches.find((x) => x.name.toLowerCase() === b.toLowerCase()))
        : branches.length === 1
          ? branches[0]
          : undefined;
      return { r, n, branch };
    });
    const numbers = new Map<string, number>();
    for (const { n, branch } of resolved)
      if (branch && n.document_no)
        numbers.set(branch.id + n.document_no, (numbers.get(branch.id + n.document_no) ?? 0) + 1);
    for (const { r, n, branch } of resolved) {
      const issues: string[] = [];
      r.target_id = null;
      r.target_table = null;
      if (!n.customer_no) issues.push('kode_pelanggan wajib diisi');
      if (!n.document_no) issues.push('no_nota wajib diisi');
      else if (n.document_no.length > 64) issues.push('no_nota terlalu panjang');
      if (!n.invoice_date) issues.push('tanggal_nota wajib diisi');
      else if (!n.invoice_date_value) issues.push('tanggal_nota tidak valid (contoh: 31/12/2026)');
      else if (n.invoice_date_value > today) issues.push('tanggal_nota tidak boleh di masa depan');
      if (n.due_date && !n.due_date_value)
        issues.push('jatuh_tempo tidak valid (contoh: 31/01/2027)');
      else if (n.invoice_date_value && n.due_date_value && n.due_date_value < n.invoice_date_value)
        issues.push('jatuh_tempo tidak boleh sebelum tanggal_nota');
      if (!n.amount) issues.push('sisa_piutang wajib diisi');
      else if (!n.amount_value)
        issues.push('sisa_piutang tidak valid (contoh: 1500000 atau 1.500.000)');
      else if (/^0(\.0*)?$/u.test(n.amount_value)) issues.push('sisa_piutang harus lebih dari 0');
      if (!branch)
        issues.push(
          n.branch
            ? `cabang "${n.branch}" belum ada atau tidak aktif`
            : 'cabang wajib diisi (toko punya lebih dari satu cabang)',
        );
      if (branch && n.document_no && (numbers.get(branch.id + n.document_no) ?? 0) > 1)
        issues.push('no_nota yang sama muncul lebih dari sekali di file');
      const customer = n.customer_no
        ? (
            await sql<Ref>`SELECT id,version_no FROM customers WHERE company_id=${companyId}
              AND upper(customer_no)=${n.customer_no} AND deleted_at IS NULL`.execute(trx)
          ).rows[0]
        : undefined;
      if (n.customer_no && !customer)
        issues.push(`pelanggan "${n.customer_no}" belum ada (impor pelanggan dulu)`);
      if (branch && n.document_no) {
        const existing = (
          await sql<{
            id: string;
            customer_id: string | null;
            original_amount: string;
            opening_import_row_id: string | null;
          }>`SELECT id,customer_id,original_amount::text,opening_import_row_id FROM sales_invoices
            WHERE company_id=${companyId} AND branch_id=${branch.id}::uuid
              AND upper(document_no)=${n.document_no}`.execute(trx)
        ).rows[0];
        if (existing) {
          // Imported before with the same customer and amount -> replay; anything else is a clash.
          if (
            existing.opening_import_row_id &&
            customer &&
            existing.customer_id === customer.id &&
            n.amount_value &&
            Number(existing.original_amount) === Number(n.amount_value)
          ) {
            r.target_id = existing.id;
            r.target_table = 'sales_invoices';
          } else if (existing.opening_import_row_id)
            issues.push('nota lama ini sudah pernah diimpor dengan pelanggan/jumlah lain');
          else issues.push('no_nota sudah dipakai nota lain di cabang ini');
        }
      }
      r.normalized_json = {
        ...n,
        customer_id: customer?.id ?? null,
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
      customers: await versions('customers', ids('customer_id')),
      branches: await versions('branches', ids('branch_id')),
    };
  }

  async write(trx: Trx, actor: ActorContext, _batchId: string, r: TemplateRow): Promise<string> {
    const n = r.normalized_json,
      id = randomUUID();
    await sql`INSERT INTO sales_invoices(id,company_id,branch_id,document_no,status,created_by,updated_by,posted_at,
        posted_by,sales_order_id,opening_import_row_id,customer_id,invoice_date,due_date,original_amount,
        paid_amount_cache,remaining_amount_cache,payment_status)
      VALUES(${id},${actor.companyId},${n.branch_id}::uuid,${n.document_no},'POSTED',${actor.userId},${actor.userId},
        clock_timestamp(),${actor.userId},NULL,${r.id}::uuid,${n.customer_id}::uuid,${n.invoice_date_value}::date,
        ${n.due_date_value}::date,${n.amount_value}::numeric,0,${n.amount_value}::numeric,'UNPAID')`.execute(
      trx,
    );
    await sql`INSERT INTO receivable_ledger(id,company_id,posting_id,sequence_no,occurred_at,created_by,
        customer_id,sales_invoice_id,entry_type,amount_delta,due_date,reference_type,reference_id)
      VALUES(${randomUUID()},${actor.companyId},${randomUUID()},1,clock_timestamp(),${actor.userId},
        ${n.customer_id}::uuid,${id},'INVOICE',${n.amount_value}::numeric,${n.due_date_value}::date,
        'sales_invoice',${id})`.execute(trx);
    return id;
  }

  async reconcile(trx: Trx, companyId: string, r: TemplateRow): Promise<string | null> {
    const n = r.normalized_json;
    const row = (
      await sql<{
        customer_id: string;
        branch_id: string;
        document_no: string;
        amount: string;
        origin: string;
      }>`SELECT i.customer_id,i.branch_id,i.document_no,i.original_amount::text amount,
          (SELECT coalesce(sum(amount_delta),0)::text FROM receivable_ledger l WHERE l.company_id=i.company_id
            AND l.sales_invoice_id=i.id AND l.entry_type='INVOICE') origin
        FROM sales_invoices i WHERE i.company_id=${companyId} AND i.id=${r.target_id}::uuid
          AND i.sales_order_id IS NULL AND i.opening_import_row_id IS NOT NULL`.execute(trx)
    ).rows[0];
    if (!['COMMITTED', 'REPLAYED'].includes(r.validation_status) || !row)
      return 'nota lama tidak ditemukan';
    if (
      row.customer_id !== n.customer_id ||
      row.branch_id !== n.branch_id ||
      row.document_no !== n.document_no ||
      Number(row.amount) !== Number(n.amount_value) ||
      Number(row.origin) !== Number(n.amount_value)
    )
      return 'nota lama berbeda dari file';
    return null;
  }
}
