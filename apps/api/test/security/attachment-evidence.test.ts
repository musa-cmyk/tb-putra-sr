import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  verifyAttachmentEvidence,
  UnavailableAttachmentEvidence,
  type AttachmentMetadata,
  type AttachmentEvidencePort,
} from '../../src/modules/files-reporting/attachment-evidence.js';
const bytes = Buffer.from('Data contoh: file lokal sintetis');
const metadata: AttachmentMetadata = {
  company_id: 'DATA_CONTOH',
  storage_key: 'private/data-contoh.txt',
  file_name: 'data-contoh.txt',
  mime_type: 'text/plain',
  byte_size: String(bytes.byteLength),
  sha256: createHash('sha256').update(bytes).digest('hex'),
  classification: 'DATA_CONTOH',
};
const port = (changes: Record<string, unknown> = {}): AttachmentEvidencePort => ({
  policy: () =>
    Promise.resolve({
      maxBytes: 1000n,
      mimeTypes: ['text/plain'],
      classifications: ['DATA_CONTOH'],
    }),
  inspect: () =>
    Promise.resolve({
      bytes,
      detectedMime: 'text/plain',
      accepted: true,
      scan: 'CLEAN',
      ...changes,
    }),
});
describe('AC-GEN-016/AC-GATE-10: bukti attachment server-only', () => {
  it('konfigurasi/scanner produksi tidak tersedia dan tidak membaca bytes', async () => {
    await expect(
      verifyAttachmentEvidence(metadata, new UnavailableAttachmentEvidence()),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
  });
  it('bukti cocok memberi hash/ukuran/MIME tanpa key, nama atau bytes', async () => {
    expect(await verifyAttachmentEvidence(metadata, port())).toEqual({
      sha256: metadata.sha256,
      byte_size: metadata.byte_size,
      mime_type: 'text/plain',
    });
  });
  it.each([
    { accepted: false },
    { scan: 'REJECTED' },
    { scan: 'UNAVAILABLE' },
    { bytes: Buffer.from('berbeda') },
    { detectedMime: 'application/x-executable' },
  ])('bukti tidak aman %j ditolak', async (changes) => {
    await expect(verifyAttachmentEvidence(metadata, port(changes))).rejects.toBeDefined();
  });
  it.each([
    { file_name: '../data.txt' },
    { file_name: 'a\\b.txt' },
    { file_name: 'a\u0000b.txt' },
    { byte_size: '-1' },
    { byte_size: '1001' },
    { sha256: 'invalid' },
    { sha256: '0'.repeat(64) },
    { mime_type: 'application/x-executable' },
    { classification: 'PUBLIC' },
  ])('metadata invalid %j ditolak', async (changes) => {
    await expect(
      verifyAttachmentEvidence({ ...metadata, ...changes }, port()),
    ).rejects.toBeDefined();
  });
  it('ukuran bigint exact dan limit nol tidak menyediakan allowance', async () => {
    await expect(
      verifyAttachmentEvidence({ ...metadata, byte_size: '9007199254740993' }, port()),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(
      verifyAttachmentEvidence(metadata, {
        ...port(),
        policy: () =>
          Promise.resolve({
            maxBytes: 0n,
            mimeTypes: ['text/plain'],
            classifications: ['DATA_CONTOH'],
          }),
      }),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
  });
});
