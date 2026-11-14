import { Injectable } from '@nestjs/common';
import type { Transaction } from 'kysely';
import type { DatabaseSchema, JsonValue } from '@tbpsr/database';
import type { ActorContext } from '../../common/contracts.js';
export type ReportFormat = 'CSV' | 'PDF' | 'XLSX';
export type ReportParameters = Record<string, JsonValue>;
export interface ReportParent {
  companyId: string;
  branchId?: string | null;
  warehouseId?: string | null;
  counterId?: string | null;
}
export interface ReportDefinition {
  code: string;
  name: string;
  formats: readonly ReportFormat[];
  sourcePermission: string;
  parse(parameters: unknown): ReportParameters;
  parent(
    parameters: ReportParameters,
    trx: Transaction<DatabaseSchema>,
  ): Promise<ReportParent | null>;
  configured(
    actor: ActorContext,
    parameters: ReportParameters | undefined,
    trx: Transaction<DatabaseSchema>,
  ): boolean | Promise<boolean>;
}
@Injectable()
export class ReportRegistry {
  private readonly definitions = new Map<string, ReportDefinition>();
  // Hanya composition root server. Registry produksi tidak diisi dengan definisi/config contoh.
  constructor(definitions: readonly ReportDefinition[] = []) {
    for (const definition of definitions) {
      if (
        !/^[A-Z][A-Z0-9_.-]{0,63}$/.test(definition.code) ||
        !definition.name ||
        this.definitions.has(definition.code)
      )
        throw new Error('Definisi laporan internal tidak valid');
      this.definitions.set(definition.code, definition);
    }
  }
  get(code: string) {
    return this.definitions.get(code);
  }
  list() {
    return [...this.definitions.values()];
  }
}
export function hasProtectedReportParameters(value: unknown, key = ''): boolean {
  if (
    /password|token|secret|authorization|cookie|identity_number|tax_number|account_number|storage_key|file_path/i.test(
      key,
    )
  )
    return true;
  if (Array.isArray(value)) return value.some((item) => hasProtectedReportParameters(item));
  if (value && typeof value === 'object')
    return Object.entries(value).some(([k, v]) => hasProtectedReportParameters(v, k));
  return false;
}
