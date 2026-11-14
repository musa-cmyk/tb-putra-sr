// Static source checks only. Do not import PGlite, a Pool, or an executable migration runner.
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { loadMigrationManifest, migrationFiles } from '../src/migrate.js';

const root = new URL('../../../', import.meta.url);
const migrations = new URL('../migrations/', import.meta.url);
const name = '000048_delivery_read_foundation.sql';
const raw = await readFile(new URL(name, migrations), 'utf8');
const sql = raw.replace(/--[^\r\n]*/g, '');
const dictionary = await readFile(
  new URL('04-database/05-Lock Database v0.1 TB Putra SR.md', root),
  'utf8',
);
const tables = [
  'delivery_orders',
  'delivery_order_items',
  'delivery_assignments',
  'delivery_attempts',
  'proof_of_delivery',
];
function table(source: string, name: string) {
  const match = new RegExp(`CREATE TABLE ${name} \\(([\\s\\S]*?)\\n\\);`, 'i').exec(source);
  if (!match?.[1]) throw new Error(`Missing source definition: ${name}`);
  return match[1];
}
function fields(block: string) {
  return new Map(
    [
      ...block.matchAll(
        /^\s{2}([a-z_]+) (uuid|integer|timestamptz|date|text|varchar\(\d+\)|numeric\(\d+,\d+\))(?=\s|,|$)(.*)$/gm,
      ),
    ].map((m) => [m[1]!, { type: m[2]!, required: /NOT NULL|PRIMARY KEY/.test(m[3]!) }]),
  );
}
function docFields(block: string) {
  return [...block.matchAll(/^\| ([a-z_]+) \| ([^|]+) \| (NO|YES) \|/gm)].map(
    (m) => [m[1]!, { type: m[2]!.trim(), required: m[3] === 'NO' }] as const,
  );
}
function section(start: string, end: string) {
  const from = dictionary.indexOf(start);
  if (from < 0) throw new Error(`Missing contract section ${start}`);
  const to = dictionary.indexOf(end, from + start.length);
  return dictionary.slice(from, to < 0 ? undefined : to);
}
const compact = (value: string) => value.replace(/\s+/g, '').toLowerCase();

describe('DLV-01/03 additive schema source (NO SQL execution)', () => {
  it('is discoverable/checksummed as a new migration after 000047 without running it', async () => {
    const directory = fileURLToPath(migrations);
    const files = await migrationFiles(directory);
    expect(files.indexOf(name)).toBeGreaterThan(
      files.indexOf('000047_sales_approved_delivery_reservation.sql'),
    );
    expect(new Set(files.map((f) => f.slice(0, 6))).size).toBe(files.length);
    // Check only its manifest literal; importing this historical test would execute a database.
    const historicalTest = await readFile(new URL('./migrations.test.ts', import.meta.url), 'utf8');
    const literal = /expect\(files\)\.toEqual\(\[([\s\S]*?)\]\)/.exec(historicalTest)![1]!;
    expect([...literal.matchAll(/'(\d{6}_[a-z0-9_]+\.sql)'/g)].map((m) => m[1])).toEqual(files);
    const entry = (await loadMigrationManifest(directory)).find((e) => e.name === name);
    expect(entry).toMatchObject({
      version: '000048',
      checksum: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
  });

  it('matches all five dictionary column/profile types and nullability without invented fields', () => {
    expect([...sql.matchAll(/CREATE TABLE ([a-z_]+)/g)].map((m) => m[1])).toEqual(tables);
    for (const name of tables) {
      const entry = section(`## \`${name}\``, '\n## ');
      const profile = /\*\*Common profile:\*\* `([A-Z_]+)`/.exec(entry)?.[1];
      expect(profile).toBeTruthy();
      const expected = new Map([
        ...docFields(section(`### Profile ${profile}`, '\n##')),
        ...docFields(entry),
      ]);
      expect(fields(table(sql, name))).toEqual(expected);
    }
    expect(table(sql, 'delivery_orders')).not.toContain('deleted_at');
  });

  it('uses canonical status values, exact decimal types/defaults and no invented outcome enum', () => {
    const expected = /^\| delivery_orders \| ([^|]+)/m
      .exec(dictionary)![1]!
      .split(',')
      .map((s) => s.trim());
    const stateCheck = /delivery_orders_status_ck CHECK \(status IN \(([\s\S]*?)\)\)/.exec(
      sql,
    )![1]!;
    expect([...stateCheck.matchAll(/'([A-Z_]+)'/g)].map((m) => m[1])).toEqual(expected);
    const items = table(sql, 'delivery_order_items');
    for (const field of [
      'planned_qty_base',
      'dispatched_qty_base',
      'delivered_qty_base',
      'returned_qty_base',
    ]) {
      expect(items).toMatch(new RegExp(`${field} numeric\\(19,4\\) NOT NULL`));
      expect(items).toContain(`${field} >= 0`);
    }
    for (const field of ['dispatched_qty_base', 'delivered_qty_base', 'returned_qty_base'])
      expect(items).toContain(`${field} numeric(19,4) NOT NULL DEFAULT 0`);
    for (const field of ['delivery_fee', 'cod_amount'])
      expect(table(sql, 'delivery_orders')).toContain(`${field} numeric(19,2) NOT NULL DEFAULT 0`);
    expect(table(sql, 'delivery_attempts')).not.toMatch(
      /CHECK\s*\(\s*outcome|outcome[^\n]*DEFAULT/,
    );
  });

  it('binds all references to same-company unique keys including warehouse branch and private attachments', async () => {
    const dependencies = [
      '000001_organization_context.sql',
      '000002_identity_access_policy.sql',
      '000009_f1a_product_master_foundation.sql',
      '000024_customer_master_basic.sql',
      '000025_customer_contacts_addresses.sql',
      '000031_sales_read_foundation.sql',
      '000032_file_report_foundation.sql',
    ];
    const existing = (
      await Promise.all(dependencies.map((f) => readFile(new URL(f, migrations), 'utf8')))
    ).join('\n');
    for (const name of tables) {
      const block = table(sql, name);
      expect(block).toMatch(
        /company_id uuid NOT NULL REFERENCES companies\(id\) ON DELETE RESTRICT/,
      );
      const refs = [
        ...block.matchAll(
          /FOREIGN KEY \(([^)]+)\)\s+REFERENCES ([a-z_]+)\(([^)]+)\) ON DELETE RESTRICT/g,
        ),
      ];
      expect(refs.length).toBeGreaterThan(0);
      for (const ref of refs) {
        expect(compact(ref[1]!).split(',')[0]).toBe('company_id');
        expect(compact(ref[3]!).split(',')[0]).toBe('company_id');
        const target = table(tables.includes(ref[2]!) ? sql : existing, ref[2]!);
        expect(compact(target)).toContain(`unique(${compact(ref[3]!)})`);
      }
    }
    expect(compact(table(sql, 'delivery_orders'))).toContain(
      'foreignkey(company_id,branch_id,source_warehouse_id)referenceswarehouses(company_id,branch_id,id)',
    );
    for (const field of ['signature_attachment_id', 'photo_attachment_id'])
      expect(compact(table(sql, 'proof_of_delivery'))).toContain(
        `foreignkey(company_id,${field})referencesattachments(company_id,id)`,
      );
  });

  it('indexes read paths and uniqueness without blocking splits, granting access, or mutating old domains', () => {
    const text = compact(sql);
    for (const clause of [
      'unique(company_id,branch_id,document_no)',
      'unique(delivery_order_id,line_no)',
      'unique(delivery_order_id,attempt_no)',
      'unique(delivery_attempt_id)',
      'ondelivery_assignments(delivery_order_id)whereunassigned_atisnull',
      'ondelivery_orders(company_id,document_no,id)',
      'ondelivery_orders(scheduled_date,status)',
      'ondelivery_orders(customer_id)',
      'ondelivery_orders(sales_order_id)',
      'ondelivery_order_items(sales_order_item_id)',
      'ondelivery_assignments(driver_employee_id,occurred_at)',
      'ondelivery_assignments(company_id,delivery_order_id,occurred_at,id)',
      'ondelivery_attempts(outcome)',
      'onproof_of_delivery(received_at)',
    ])
      expect(text).toContain(clause);
    expect(table(sql, 'delivery_orders')).not.toMatch(
      /UNIQUE\s*\(\s*(?:company_id,\s*)?sales_order_id\s*\)/,
    );
    expect(sql).not.toMatch(
      /\b(?:GRANT|REVOKE|TRUNCATE|DROP|ALTER TABLE|CREATE ROLE|CREATE FUNCTION|CREATE TRIGGER|INSERT INTO|DELETE FROM|UPDATE\s+\w+\s+SET|IF NOT EXISTS)\b/i,
    );
  });
});
