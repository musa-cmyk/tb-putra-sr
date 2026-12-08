import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { ActorContext } from '../../common/contracts.js';
import type { SupplierService } from '../purchasing/supplier.service.js';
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

// IMP-06 (Owner 2026-12-08): suppliers from pemasok.csv, written by the supplier master service.
// Replays point at the supplier imported before; look-alikes (same name or phone) are flagged, never merged.

type Ref = { id: string; version_no: number };
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;
const digits = (v: string | null | undefined) => (v ? v.replaceAll(/\D/gu, '') : '');

export class SupplierImportHandler implements ImportHandler {
  readonly entityType = 'supplier';
  readonly targetTable = 'suppliers';
  constructor(private readonly suppliers: SupplierService) {}

  rows(parsed: ParsedCsv): TemplateRow[] {
    const key = stagingKey();
    return parsed.rows.map((line, i) => {
      const { raw, get } = cells(parsed, line);
      const normalized: Record<string, string | null> = {
        supplier_no: get('kode_pemasok')?.toUpperCase() ?? null,
        name: get('nama'),
        phone: get('telepon'),
        email: get('email')?.toLowerCase() ?? null,
        address_line: get('alamat'),
        city: get('kota'),
        term_days: get('tempo_bayar_hari'),
      };
      return {
        id: randomUUID(),
        row_ref: `baris ${i + 2}`,
        entity_type: 'supplier',
        source_record_id: key(normalized.supplier_no, i + 2),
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
    const count = (f: (n: Record<string, string | null | undefined>) => string) => {
      const m = new Map<string, number>();
      for (const r of rows) {
        const k = f(r.normalized_json);
        if (k) m.set(k, (m.get(k) ?? 0) + 1);
      }
      return m;
    };
    const codes = count((n) => n.supplier_no ?? ''),
      names = count((n) => (n.name ?? '').toLowerCase()),
      phones = count((n) => digits(n.phone));
    for (const r of rows) {
      const n = r.normalized_json;
      const issues: string[] = [];
      r.target_id = null;
      r.target_table = null;
      if (!n.supplier_no) issues.push('kode_pemasok wajib diisi');
      else if (n.supplier_no.length > 48) issues.push('kode_pemasok terlalu panjang');
      if (!n.name) issues.push('nama wajib diisi');
      else if (n.name.length > 200) issues.push('nama terlalu panjang');
      if (n.phone && (n.phone.length > 32 || digits(n.phone).length < 6))
        issues.push('telepon tidak valid');
      if (n.email && (n.email.length > 160 || !EMAIL.test(n.email)))
        issues.push('email tidak valid');
      if (n.address_line && n.address_line.length > 240) issues.push('alamat terlalu panjang');
      if (n.city && n.city.length > 96) issues.push('kota terlalu panjang');
      if (n.term_days !== null && n.term_days !== undefined && !/^\d{1,3}$/u.test(n.term_days))
        issues.push('tempo_bayar_hari harus angka hari (0–365)');
      else if (n.term_days && Number(n.term_days) > 365)
        issues.push('tempo_bayar_hari paling lama 365');
      if (n.supplier_no && (codes.get(n.supplier_no) ?? 0) > 1)
        issues.push('kode_pemasok berulang di file');
      if (n.name && (names.get(n.name.toLowerCase()) ?? 0) > 1)
        issues.push('nama sama dengan baris lain di file');
      if (digits(n.phone) && (phones.get(digits(n.phone)) ?? 0) > 1)
        issues.push('telepon sama dengan baris lain di file');
      const known = n.supplier_no
        ? (
            await sql<{ target_id: string }>`SELECT target_id FROM external_identifiers
              WHERE company_id=${companyId} AND source_system='TEMPLATE' AND entity_type='supplier'
                AND source_record_id=${r.source_record_id} AND active`.execute(trx)
          ).rows[0]
        : undefined;
      if (known) {
        r.target_id = known.target_id;
        r.target_table = 'suppliers';
      } else if (n.supplier_no) {
        if (
          (
            await sql`SELECT 1 FROM suppliers WHERE company_id=${companyId}
              AND upper(supplier_no)=${n.supplier_no}`.execute(trx)
          ).rows.length
        )
          issues.push('kode_pemasok sudah dipakai pemasok lain di aplikasi');
        const similar = (
          await sql<{
            supplier_no: string;
          }>`SELECT supplier_no FROM suppliers WHERE company_id=${companyId}
            AND deleted_at IS NULL AND (lower(name)=lower(${n.name ?? ''})
              OR (${digits(n.phone)}<>'' AND regexp_replace(coalesce(phone,''),'\\D','','g')=${digits(n.phone)}))
            LIMIT 1`.execute(trx)
        ).rows[0];
        if (similar)
          issues.push(
            `mirip pemasok ${similar.supplier_no} yang sudah ada (nama/telepon); periksa dulu, tidak digabung otomatis`,
          );
      }
      r.issues_json = issues;
      r.validation_status = issues.length ? 'ERROR' : 'VALID';
    }
  }

  dependencies() {
    return Promise.resolve([]);
  }

  async write(trx: Trx, actor: ActorContext, batchId: string, r: TemplateRow): Promise<string> {
    const n = r.normalized_json;
    const saved = await this.suppliers.save(
      actor,
      'imp-sup-' + digest(batchId + '|' + r.source_record_id),
      {
        supplier_no: n.supplier_no!,
        name: n.name!,
        phone: n.phone ?? null,
        email: n.email ?? null,
        address_json: {
          ...(n.address_line ? { line: n.address_line } : {}),
          ...(n.city ? { city: n.city } : {}),
        },
        default_payment_term_days: n.term_days ? Number(n.term_days) : 0,
      },
      undefined,
      undefined,
      trx,
    );
    const id = saved.id as string;
    await sql`INSERT INTO external_identifiers(id,company_id,source_system,source_version,entity_type,source_record_id,
        source_hash,target_table,target_id,migration_batch_id,created_by)
      VALUES(${randomUUID()},${actor.companyId},'TEMPLATE','1','supplier',${r.source_record_id},${r.source_hash},
        'suppliers',${id}::uuid,${batchId}::uuid,${actor.userId})`.execute(trx);
    return id;
  }

  async reconcile(trx: Trx, companyId: string, r: TemplateRow): Promise<string | null> {
    const n = r.normalized_json;
    const s = (
      await sql<
        Ref & { supplier_no: string; name: string }
      >`SELECT s.id,s.version_no,s.supplier_no,s.name
        FROM suppliers s JOIN external_identifiers e ON e.company_id=s.company_id AND e.target_id=s.id AND e.active
          AND e.source_system='TEMPLATE' AND e.entity_type='supplier' AND e.source_record_id=${r.source_record_id}
        WHERE s.company_id=${companyId} AND s.id=${r.target_id}::uuid`.execute(trx)
    ).rows[0];
    if (!['COMMITTED', 'REPLAYED'].includes(r.validation_status) || !s)
      return 'pemasok tidak ditemukan';
    if (
      r.validation_status === 'COMMITTED' &&
      (s.supplier_no !== n.supplier_no || s.name !== n.name)
    )
      return 'data pemasok berbeda dari file';
    return null;
  }
}
