import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { ActorContext } from '../../common/contracts.js';
import type { CustomerMasterService } from '../customer-master/customer.service.js';
import { customerCreate, matchPhone, matchText } from '../customer-master/customer.schemas.js';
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

// IMP-01: customers (with one optional main delivery address) from pelanggan.csv.
export class CustomerImportHandler implements ImportHandler {
  readonly entityType = 'customer';
  readonly targetTable = 'customers';
  constructor(private readonly customers: CustomerMasterService) {}

  rows(parsed: ParsedCsv): TemplateRow[] {
    const key = stagingKey();
    return parsed.rows.map((line, i) => {
      const { raw, get } = cells(parsed, line);
      const normalized: Record<string, string | null> = {
        customer_no: get('kode_pelanggan'),
        name: get('nama'),
        customer_type_code: get('jenis_pelanggan')?.toUpperCase() ?? null,
        alias: get('alias'),
        phone: get('telepon'),
        email: get('email')?.toLowerCase() ?? null,
        address_line: get('alamat'),
        city: get('kota'),
        province: get('provinsi'),
        postal_code: get('kode_pos'),
      };
      return {
        id: randomUUID(),
        row_ref: `baris ${i + 2}`,
        entity_type: 'customer',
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
    const codes = new Map<string, number>(),
      names = new Map<string, number>(),
      phones = new Map<string, number>();
    for (const r of rows) {
      const n = r.normalized_json;
      const bump = (m: Map<string, number>, k: unknown) =>
        typeof k === 'string' && m.set(k, (m.get(k) ?? 0) + 1);
      bump(codes, n.customer_no);
      bump(names, matchText(n.name as string | null));
      bump(phones, matchPhone(n.phone as string | null));
    }
    for (const r of rows) {
      const n = r.normalized_json;
      const issues: string[] = [];
      r.target_id = null;
      r.target_table = null;
      const parsed = customerCreate
        .omit({ customer_type_id: true, tax_number: true, identity_number: true })
        .safeParse({
          customer_no: n.customer_no ?? '',
          name: n.name ?? '',
          alias: n.alias,
          phone: n.phone,
          email: n.email,
        });
      if (!n.customer_no) issues.push('kode_pelanggan wajib diisi');
      if (!n.name) issues.push('nama wajib diisi');
      if (!parsed.success && n.customer_no && n.name)
        for (const e of parsed.error.issues)
          issues.push(
            e.path[0] === 'phone'
              ? 'telepon tidak valid'
              : e.path[0] === 'email'
                ? 'email tidak valid'
                : `${String(e.path[0])} tidak valid`,
          );
      if (n.postal_code && String(n.postal_code).length > 16)
        issues.push('kode_pos terlalu panjang');
      for (const [field, max] of [
        ['city', 96],
        ['province', 96],
      ] as const)
        if (n[field] && String(n[field]).length > max) issues.push(`${field} terlalu panjang`);
      const type = n.customer_type_code
        ? (
            await sql<{ id: string }>`SELECT id FROM customer_types WHERE company_id=${companyId}
              AND upper(code)=${n.customer_type_code} AND active AND deleted_at IS NULL`.execute(
              trx,
            )
          ).rows[0]
        : undefined;
      if (!n.customer_type_code) issues.push('jenis_pelanggan wajib diisi');
      else if (!type) issues.push(`jenis_pelanggan "${String(n.customer_type_code)}" belum ada`);
      if ((codes.get(String(n.customer_no)) ?? 0) > 1)
        issues.push('kode_pelanggan berulang di file');
      const nm = matchText(n.name as string | null),
        ph = matchPhone(n.phone as string | null);
      if (nm && (names.get(nm) ?? 0) > 1) issues.push('nama sama dengan baris lain di file');
      if (ph && (phones.get(ph) ?? 0) > 1) issues.push('telepon sama dengan baris lain di file');
      // Same legacy key imported before -> replay to that customer, never a second one.
      const known = n.customer_no
        ? (
            await sql<{ target_id: string }>`SELECT target_id FROM external_identifiers
              WHERE company_id=${companyId} AND source_system='TEMPLATE' AND entity_type='customer'
                AND source_record_id=${r.source_record_id} AND active`.execute(trx)
          ).rows[0]
        : undefined;
      if (known) {
        r.target_id = known.target_id;
        r.target_table = 'customers';
      } else if (n.customer_no) {
        const used = (
          await sql`SELECT 1 FROM customers WHERE company_id=${companyId}
            AND customer_no=${String(n.customer_no)}`.execute(trx)
        ).rows;
        if (used.length) issues.push('kode_pelanggan sudah dipakai pelanggan lain di aplikasi');
        const email = matchText(n.email as string | null),
          alias = matchText(n.alias as string | null);
        const similar = (
          await sql<{
            customer_no: string;
          }>`SELECT customer_no FROM customers WHERE company_id=${companyId}
            AND deleted_at IS NULL AND (name_match=${nm} OR alias_match=${nm}
              OR (${alias}::text IS NOT NULL AND (name_match=${alias} OR alias_match=${alias}))
              OR (${ph}::text IS NOT NULL AND phone_match=${ph})
              OR (${email}::text IS NOT NULL AND email_match=${email})) LIMIT 1`.execute(trx)
        ).rows[0];
        if (similar)
          issues.push(
            `mirip pelanggan ${similar.customer_no} yang sudah ada (nama/telepon/email); periksa dulu, tidak digabung otomatis`,
          );
      }
      r.normalized_json = { ...n, customer_type_id: type?.id ?? null };
      r.issues_json = issues;
      r.validation_status = issues.length ? 'ERROR' : 'VALID';
    }
  }

  async dependencies(trx: Trx, companyId: string, rows: TemplateRow[]) {
    const ids = [
      ...new Set(rows.map((r) => r.normalized_json.customer_type_id).filter(Boolean)),
    ] as string[];
    return ids.length
      ? (
          await sql<{ id: string; version_no: number }>`SELECT id,version_no FROM customer_types
            WHERE company_id=${companyId} AND id IN (${sql.join(ids.map((t) => sql`${t}::uuid`))})
            ORDER BY id FOR SHARE`.execute(trx)
        ).rows
      : [];
  }

  async write(trx: Trx, actor: ActorContext, id: string, r: TemplateRow): Promise<string> {
    const n = r.normalized_json;
    const customer = (await this.customers.saveCustomer(
      actor,
      'imp-' + digest(id + '|' + r.source_record_id),
      {
        customer_no: String(n.customer_no),
        customer_type_id: String(n.customer_type_id),
        name: String(n.name),
        ...(n.alias ? { alias: String(n.alias) } : {}),
        ...(n.phone ? { phone: String(n.phone) } : {}),
        ...(n.email ? { email: String(n.email) } : {}),
      },
      undefined,
      undefined,
      trx,
    )) as { id: string };
    if (n.address_line)
      await this.customers.saveChild(
        actor,
        'customer_address',
        'imp-addr-' + digest(id + '|' + r.source_record_id),
        {
          customer_id: customer.id,
          address_type: 'DELIVERY',
          label: 'Alamat utama',
          address_line: String(n.address_line),
          ...(n.city ? { city: String(n.city) } : {}),
          ...(n.province ? { province: String(n.province) } : {}),
          ...(n.postal_code ? { postal_code: String(n.postal_code) } : {}),
          is_default: true,
        },
        undefined,
        undefined,
        customer.id,
        trx,
      );
    await sql`INSERT INTO external_identifiers(id,company_id,source_system,source_version,entity_type,source_record_id,
            source_hash,target_table,target_id,migration_batch_id,created_by)
          VALUES(${randomUUID()},${actor.companyId},'TEMPLATE','1','customer',${r.source_record_id},${r.source_hash},
            'customers',${customer.id}::uuid,${id}::uuid,${actor.userId})`.execute(trx);
    return customer.id;
  }

  async reconcile(trx: Trx, companyId: string, r: TemplateRow): Promise<string | null> {
    const n = r.normalized_json;
    const c = (
      await sql<{ customer_no: string; name: string }>`SELECT c.customer_no,c.name FROM customers c
        JOIN external_identifiers e ON e.company_id=c.company_id AND e.target_id=c.id AND e.active
          AND e.source_system='TEMPLATE' AND e.entity_type='customer' AND e.source_record_id=${r.source_record_id}
        WHERE c.company_id=${companyId} AND c.id=${r.target_id}::uuid`.execute(trx)
    ).rows[0];
    if (!['COMMITTED', 'REPLAYED'].includes(r.validation_status) || !c)
      return 'pelanggan tidak ditemukan';
    if (
      r.validation_status === 'COMMITTED' &&
      (c.customer_no !== n.customer_no || c.name !== n.name)
    )
      return 'data pelanggan berbeda dari file';
    return null;
  }
}
