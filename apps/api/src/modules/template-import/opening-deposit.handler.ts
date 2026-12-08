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

// IMP-04 (Owner 2026-12-08): opening customer deposits from deposit-awal.csv. One row = one customer's
// deposit balance. Each row adds one OPENING_BALANCE entry to customer_deposit_ledger (the deposit
// source of truth), only for a customer without deposit history and at most once (DB-guarded).
// Later changes use Setor/Tarik deposit.

type Ref = { id: string; version_no: number };
const DERIVED = new Set(['customer_id']);

export class OpeningDepositImportHandler implements ImportHandler {
  readonly entityType = 'opening_deposit';
  readonly targetTable = 'customer_deposit_ledger';

  rows(parsed: ParsedCsv): TemplateRow[] {
    const key = stagingKey();
    return parsed.rows.map((line, i) => {
      const { raw, get } = cells(parsed, line);
      const amount = get('saldo_deposit');
      // The amount is parsed when staged (pure text rule), so the database can check the evidence.
      const normalized: Record<string, string | null> = {
        customer_no: get('kode_pelanggan')?.toUpperCase() ?? null,
        amount,
        amount_value: parseCost(amount),
      };
      return {
        id: randomUUID(),
        row_ref: `baris ${i + 2}`,
        entity_type: 'opening_deposit',
        source_record_id: key(normalized.customer_no, i + 2),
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
    const seen = new Map<string, number>();
    for (const r of rows) {
      const c = r.normalized_json.customer_no;
      if (c) seen.set(c, (seen.get(c) ?? 0) + 1);
    }
    for (const r of rows) {
      const n = Object.fromEntries(
        Object.entries(r.normalized_json).filter(([k]) => !DERIVED.has(k)),
      ) as Record<'customer_no' | 'amount' | 'amount_value', string | null>;
      const issues: string[] = [];
      r.target_id = null;
      r.target_table = null;
      if (!n.customer_no) issues.push('kode_pelanggan wajib diisi');
      if (!n.amount) issues.push('saldo_deposit wajib diisi');
      else if (!n.amount_value)
        issues.push('saldo_deposit tidak valid (contoh: 250000 atau 250.000)');
      else if (/^0(\.0*)?$/u.test(n.amount_value)) issues.push('saldo_deposit harus lebih dari 0');
      if (n.customer_no && (seen.get(n.customer_no) ?? 0) > 1)
        issues.push('kode_pelanggan muncul lebih dari sekali di file');
      const customer = n.customer_no
        ? (
            await sql<Ref>`SELECT id,version_no FROM customers WHERE company_id=${companyId}
              AND upper(customer_no)=${n.customer_no} AND deleted_at IS NULL`.execute(trx)
          ).rows[0]
        : undefined;
      if (n.customer_no && !customer)
        issues.push(`pelanggan "${n.customer_no}" belum ada (impor pelanggan dulu)`);
      if (customer) {
        const history = (
          await sql<{
            id: string;
            entry_type: string;
            amount: string;
          }>`SELECT id,entry_type,amount_delta::text amount
            FROM customer_deposit_ledger WHERE company_id=${companyId} AND customer_id=${customer.id}::uuid
            ORDER BY (entry_type='OPENING_BALANCE') DESC,occurred_at LIMIT 1`.execute(trx)
        ).rows[0];
        if (history?.entry_type === 'OPENING_BALANCE') {
          // Imported before: the same amount is a replay; a different one is never a second opening.
          if (n.amount_value && Number(history.amount) === Number(n.amount_value)) {
            r.target_id = history.id;
            r.target_table = 'customer_deposit_ledger';
          } else
            issues.push(
              'deposit awal pelanggan ini sudah pernah diimpor dengan jumlah lain; ubah lewat Setor/Tarik deposit',
            );
        } else if (history)
          issues.push('pelanggan ini sudah punya riwayat deposit; tambah lewat Setor deposit');
      }
      r.normalized_json = { ...n, customer_id: customer?.id ?? null };
      r.issues_json = issues;
      r.validation_status = issues.length ? 'ERROR' : 'VALID';
    }
  }

  async dependencies(trx: Trx, companyId: string, rows: TemplateRow[]) {
    const ids = [
      ...new Set(rows.map((r) => r.normalized_json.customer_id).filter(Boolean)),
    ] as string[];
    return ids.length
      ? (
          await sql<Ref>`SELECT id,version_no FROM customers WHERE company_id=${companyId}
            AND id IN (${sql.join(ids.map((t) => sql`${t}::uuid`))}) ORDER BY id FOR SHARE`.execute(
            trx,
          )
        ).rows
      : [];
  }

  async write(trx: Trx, actor: ActorContext, _batchId: string, r: TemplateRow): Promise<string> {
    const n = r.normalized_json,
      id = randomUUID();
    await sql`INSERT INTO customer_deposit_ledger(id,company_id,posting_id,sequence_no,occurred_at,created_by,
        customer_id,payment_line_id,entry_type,amount_delta,reference_type,reference_id)
      VALUES(${id},${actor.companyId},${randomUUID()},1,clock_timestamp(),${actor.userId},${n.customer_id}::uuid,
        NULL,'OPENING_BALANCE',${n.amount_value}::numeric,'migration_row',${r.id}::uuid)`.execute(
      trx,
    );
    return id;
  }

  async reconcile(trx: Trx, companyId: string, r: TemplateRow): Promise<string | null> {
    const n = r.normalized_json;
    const row = (
      await sql<{
        customer_id: string;
        amount: string;
      }>`SELECT customer_id,amount_delta::text amount
        FROM customer_deposit_ledger WHERE company_id=${companyId} AND id=${r.target_id}::uuid
          AND entry_type='OPENING_BALANCE'`.execute(trx)
    ).rows[0];
    if (!['COMMITTED', 'REPLAYED'].includes(r.validation_status) || !row)
      return 'deposit awal tidak ditemukan';
    if (row.customer_id !== n.customer_id || Number(row.amount) !== Number(n.amount_value))
      return 'deposit awal berbeda dari file';
    return null;
  }
}
