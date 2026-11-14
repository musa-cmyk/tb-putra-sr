import { createHash } from 'node:crypto';
import { describe, it, expect } from 'vitest';
import {
  inspectSalesPriceAttachment,
  type SalesPriceAttachmentRow,
} from '../../src/modules/sales/sales-manual-evidence-read.service.js';
import {
  UnavailableAttachmentEvidence,
  type AttachmentEvidencePort,
} from '../../src/modules/files-reporting/attachment-evidence.js';

const company = '10000000-0000-4000-8000-000000000001',
  order = '20000000-0000-4000-8000-000000000001';
const bytes = new TextEncoder().encode('bukti sintetis');
const row: SalesPriceAttachmentRow = {
  id: '30000000-0000-4000-8000-000000000001',
  version_no: 1,
  company_id: company,
  owning_type: 'sales_order',
  owning_id: order,
  deleted_at: null,
  storage_key: 'synthetic-private',
  file_name: 'bukti.txt',
  mime_type: 'text/plain',
  byte_size: String(bytes.length),
  sha256: createHash('sha256').update(bytes).digest('hex'),
  classification: 'DEMO_INTERNAL',
};
const port: AttachmentEvidencePort = {
  policy: () =>
    Promise.resolve({
      maxBytes: 1000n,
      mimeTypes: ['text/plain'],
      classifications: ['DEMO_INTERNAL'],
    }),
  inspect: () =>
    Promise.resolve({ bytes, detectedMime: 'text/plain', accepted: true, scan: 'CLEAN' }),
};
describe('SB-04: bukti file server milik company/order yang sama', () => {
  it('snapshot hanya referensi/version/hash, tanpa storage key/nama/bytes', async () => {
    const r = await inspectSalesPriceAttachment(row, company, order, port);
    expect(r).toMatchObject({
      attachment_id: row.id,
      attachment_version: 1,
      sha256: row.sha256,
      owning_id: order,
    });
    expect(Object.isFrozen(r)).toBe(true);
    expect(JSON.stringify(r)).not.toMatch(/synthetic-private|bukti.txt|bytes/);
  });
  it.each([
    { company_id: 'foreign' },
    { owning_id: 'foreign' },
    { owning_type: 'migration_batch' },
    { deleted_at: new Date() },
  ])('owner/deleted salah ditolak %j', async (patch) => {
    await expect(
      inspectSalesPriceAttachment({ ...row, ...patch }, company, order, port),
    ).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
  });
  it('provider default unavailable tidak menganggap metadata sudah bersih', async () => {
    await expect(
      inspectSalesPriceAttachment(row, company, order, new UnavailableAttachmentEvidence()),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
  });
  it.each(['REJECTED', 'UNAVAILABLE'] as const)('hasil scan %s ditolak', async (scan) => {
    await expect(
      inspectSalesPriceAttachment(row, company, order, {
        ...port,
        inspect: () => Promise.resolve({ bytes, detectedMime: 'text/plain', accepted: true, scan }),
      }),
    ).rejects.toThrow();
  });
  it('byte berubah sesudah metadata hash dibuat ditolak', async () => {
    await expect(
      inspectSalesPriceAttachment(row, company, order, {
        ...port,
        inspect: () =>
          Promise.resolve({
            bytes: new Uint8Array(bytes.length),
            detectedMime: 'text/plain',
            accepted: true,
            scan: 'CLEAN',
          }),
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });
});
