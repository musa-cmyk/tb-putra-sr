import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import {
  batchCreate,
  completeCommand,
  intakeCommand,
  mappingCommand,
  reportCommand,
} from '../../../apps/api/src/modules/migration-demo/migration.schemas.js';

const document = parse(
  readFileSync('packages/api-contract/openapi/v1/migration-demo.yaml', 'utf8'),
) as {
  paths: Record<
    string,
    Record<string, { security: unknown; 'x-required-permission': string; operationId: string }>
  >;
};
const id = '11111111-1111-4111-8111-111111111111';
describe('MIG-API dan CTL: batas kontrak DEMO privat', () => {
  it('setiap operasi mewajibkan autentikasi dan izin, jalur report mengikuti Lock API', () => {
    for (const item of Object.values(document.paths)) {
      for (const operation of Object.values(item)) {
        expect(operation.security).toEqual([{ bearerAuth: [] }]);
        expect(operation['x-required-permission']).toBeTruthy();
      }
    }
    expect(document.paths['/api/v1/report-jobs'].post.operationId).toBe('CTL-09');
    expect(document.paths['/api/v1/report-jobs/{jobId}'].get.operationId).toBe('CTL-10');
    expect(document.paths['/api/v1/reports/jobs']).toBeUndefined();
  });
  it('client tidak boleh menentukan scan, target, tenant atau persetujuan', () => {
    const cases = [
      [batchCreate, { source_system: 'DEMO', source_version: '1', import_type: 'PRODUCT_SKU' }],
      [completeCommand, { file_id: id }],
      [
        mappingCommand,
        { expected_version: 1, profile: 'DEMO_PRODUCT_SKU_JSON_v1', mapping_version: 1 },
      ],
      [
        intakeCommand,
        {
          parent_type: 'migration_batch',
          parent_id: id,
          expected_version: 1,
          file_name: 'contoh.json',
          mime_type: 'application/json',
          classification: 'DEMO_INTERNAL',
          byte_size: 50,
          sha256: 'a'.repeat(64),
        },
      ],
    ] as const;
    for (const [schema, input] of cases) {
      expect(schema.safeParse(input).success).toBe(true);
      for (const field of ['company_id', 'scan_status', 'approved_by', 'target_id', 'storage_key'])
        expect(schema.safeParse({ ...input, [field]: 'injected' }).success, field).toBe(false);
    }
  });
  it('laporan lain, format lain dan parameter tambahan tetap tertutup', () => {
    const input = {
      report_code: 'MIGRATION_DEMO_PRODUCT_SKU_V1',
      format: 'CSV',
      parameters_json: { batch_id: id, expected_version: 1, definition_version: 1 },
    };
    expect(reportCommand.safeParse(input).success).toBe(true);
    expect(reportCommand.safeParse({ ...input, report_code: 'SALES' }).success).toBe(false);
    expect(reportCommand.safeParse({ ...input, format: 'XLSX' }).success).toBe(false);
    expect(
      reportCommand.safeParse({
        ...input,
        parameters_json: { ...input.parameters_json, company_id: id },
      }).success,
    ).toBe(false);
  });
});
