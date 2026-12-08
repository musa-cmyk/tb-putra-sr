import { createHash } from 'node:crypto';
import type { Transaction } from 'kysely';
import type { DatabaseSchema } from '@tbpsr/database';
import type { ActorContext } from '../../common/contracts.js';

// IMP-01/02: one handler per template; the pipeline (states, approval, evidence) is shared.
export type Trx = Transaction<DatabaseSchema>;
export type TemplateRow = {
  id: string;
  row_ref: string;
  entity_type: string;
  source_record_id: string;
  source_hash: string;
  raw_json: Record<string, string>;
  normalized_json: Record<string, string | null>;
  validation_status: string;
  issues_json: string[];
  target_table: string | null;
  target_id: string | null;
};
export type ParsedCsv = { header: string[]; rows: string[][] };

export interface ImportHandler {
  /** migration_rows/external_identifiers entity of a row, and the table it lands in. */
  readonly entityType: string;
  readonly targetTable: string;
  /** Rows of the CSV (raw kept as typed; normalized for checking and writing). */
  rows(parsed: ParsedCsv): TemplateRow[];
  /** Every check before (and again at) approval and commit. Sets status/issues/target in memory. */
  check(trx: Trx, companyId: string, rows: TemplateRow[]): Promise<void>;
  /** Versions of referenced master data, frozen into what the Pemeriksa approves. */
  dependencies(trx: Trx, companyId: string, rows: TemplateRow[]): Promise<unknown>;
  /** Writes one new row through the domain services; returns the target id. */
  write(
    trx: Trx,
    actor: ActorContext,
    batchId: string,
    row: TemplateRow,
    context: Map<string, string>,
  ): Promise<string>;
  /** Null when the saved data matches the row, otherwise the difference (Bahasa Indonesia). */
  reconcile(trx: Trx, companyId: string, row: TemplateRow): Promise<string | null>;
}

export const json = (v: unknown) => JSON.stringify(v);
export const digest = (v: string | Uint8Array) => createHash('sha256').update(v).digest('hex');
export const stableJson = (v: unknown): string => {
  const norm = (x: unknown): unknown =>
    Array.isArray(x)
      ? x.map(norm)
      : x && typeof x === 'object'
        ? Object.fromEntries(
            Object.entries(x)
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([k, y]) => [k, norm(y)]),
          )
        : x;
  return JSON.stringify(norm(v));
};
/** Cells of one CSV line by header name, trimmed with spaces collapsed; empty cells are null. */
export const cells = (parsed: ParsedCsv, line: string[]) => {
  const raw: Record<string, string> = {};
  parsed.header.forEach((h, j) => (raw[h] = line[j] ?? ''));
  const get = (k: string) => {
    const v = (raw[k] ?? '').normalize('NFC').trim().replaceAll(/\s+/gu, ' ');
    return v === '' ? null : v;
  };
  return { raw, get };
};
/** A repeated key keeps its own staging id (that row is an error and is never saved). */
export const stagingKey = () => {
  const seen = new Set<string>();
  return (code: string | null | undefined, line: number) => {
    const ref = code && !seen.has(code) ? code : `${code ?? 'TANPA-KODE'}#baris-${line}`;
    if (code) seen.add(code);
    return ref.slice(0, 72);
  };
};
