import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../app/lib/api';
import { purchasingError } from '../app/purchasing/purchasing-api';

const knownFields = [
  [
    'expected_version',
    'CURRENT_VERSION_REQUIRED',
    'Versi terkini wajib disertakan.',
    'Current version is required.',
  ],
  [
    'notes',
    'REASON_NOTE_REQUIRED',
    'Alasan ini memerlukan catatan.',
    'This reason requires a note.',
  ],
  [
    'evidence_reference',
    'REASON_ATTACHMENT_REQUIRED',
    'Alasan ini memerlukan lampiran terverifikasi.',
    'This reason requires a verified attachment.',
  ],
  [
    'qty',
    'DECIMAL_SCALE_EXCEEDED',
    'Kuantitas melampaui presisi satuan pembelian.',
    'Quantity exceeds purchase unit precision.',
  ],
  [
    'received_qty',
    'DECIMAL_SCALE_EXCEEDED',
    'Kuantitas melampaui presisi satuan kanonis.',
    'Quantity exceeds canonical unit precision.',
  ],
  [
    'accepted_qty_base',
    'DECIMAL_SCALE_EXCEEDED',
    'Kuantitas melampaui presisi satuan kanonis.',
    'Quantity exceeds canonical unit precision.',
  ],
  [
    'rejected_qty_base',
    'DECIMAL_SCALE_EXCEEDED',
    'Kuantitas melampaui presisi satuan kanonis.',
    'Quantity exceeds canonical unit precision.',
  ],
  [
    'batch_no',
    'BATCH_REQUIRED',
    'Policy SKU efektif mewajibkan batch.',
    'Effective SKU policy requires batch.',
  ],
  [
    'expiry_date',
    'EXPIRY_REQUIRED',
    'Policy SKU efektif mewajibkan kedaluwarsa.',
    'Effective SKU policy requires expiry.',
  ],
  [
    'quantity',
    'DECIMAL_REQUIRED',
    'String desimal exact wajib diisi.',
    'An exact decimal string is required.',
  ],
  [
    'quantity',
    'PRECISION_EXCEEDED',
    'Presisi desimal kanonis terlampaui.',
    'Canonical decimal precision exceeded.',
  ],
  [
    'quantity',
    'INVALID_SIGN',
    'Tanda kuantitas/nilai tidak sesuai.',
    'Quantity/value has an invalid sign.',
  ],
  [
    'effective_to',
    'INVALID_PERIOD',
    'Akhir masa berlaku aturan harus setelah awalnya.',
    'Policy end must be after start.',
  ],
  [
    'receiving_queue',
    'INVALID_RESOURCE',
    'Antrean penerimaan hanya berlaku untuk purchase order.',
    'Receiving queue applies to purchase orders.',
  ],
  ['request', 'INVALID_VALUE', 'Nilai yang dikirim tidak valid.', 'A supplied value is invalid.'],
] as const;
beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn());
});
afterEach(() => {
  expect(fetch).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});

describe('BR-14 / Purchasing structured error display', () => {
  it.each(knownFields)(
    'maps the proven field/code pair %s/%s without mutating canonical errors',
    (field, code, id, en) => {
      const detail = { field, code, message: 'SYNTHETIC_RAW_FIELD_DETAIL' };
      const error = new ApiError(
        'VALIDATION_FAILED',
        'SYNTHETIC_RAW_TOP_DETAIL',
        'TRACE-SYNTHETIC',
        422,
        [detail],
      );
      Object.freeze(detail);
      Object.freeze(error.fieldErrors);
      Object.freeze(error);
      expect(purchasingError(error)).toBe(
        `Periksa isian dan kuantitas dokumen. ${field}: ${id} Referensi: TRACE-SYNTHETIC`,
      );
      expect(purchasingError(error, 'en-US')).toBe(
        `Check the document fields and quantities. ${field}: ${en} Reference: TRACE-SYNTHETIC`,
      );
      expect(purchasingError(error, 'en-US')).not.toContain('SYNTHETIC_RAW');
      expect(error.message).toBe('SYNTHETIC_RAW_TOP_DETAIL');
      expect(error.fieldErrors).toEqual([{ field, code, message: 'SYNTHETIC_RAW_FIELD_DETAIL' }]);
      expect(error.status).toBe(422);
    },
  );
  it('keeps ambiguous Zod codes as existing canonical field guidance instead of inventing bounds or formats', () => {
    for (const code of ['INVALID_TYPE', 'INVALID_FORMAT', 'TOO_SMALL', 'TOO_BIG', 'CUSTOM']) {
      const error = new ApiError('VALIDATION_FAILED', 'unused', undefined, 422, [
        { field: 'lines.0.qty', code, message: 'SERVER_GUIDANCE' },
      ]);
      expect(purchasingError(error, 'en-US')).toBe(
        'Check the document fields and quantities. lines.0.qty: SERVER_GUIDANCE',
      );
    }
  });
  it('does not guess missing codes, indexed paths or a different field carrying a known code', () => {
    for (const detail of [
      { field: 'supplier_no', code: 'REQUIRED', message: 'SERVER_GUIDANCE' },
      { field: 'batch_no', message: 'SERVER_GUIDANCE' },
      { field: 'email', code: 'BATCH_REQUIRED', message: 'SERVER_GUIDANCE' },
      { field: 'lines.0.qty', code: 'DECIMAL_SCALE_EXCEEDED', message: 'SERVER_GUIDANCE' },
      { field: 'constructor', code: 'toString', message: 'SERVER_GUIDANCE' },
    ]) {
      const error = new ApiError('VALIDATION_FAILED', 'unused', undefined, 422, [detail]);
      expect(purchasingError(error, 'en-US')).toBe(
        `Check the document fields and quantities. ${detail.field}: SERVER_GUIDANCE`,
      );
    }
  });
  it('maps field guidance only under VALIDATION_FAILED and preserves field order/reference', () => {
    const error = new ApiError('FORBIDDEN', 'unused', 'TRACE-ORDER', 403, [
      { field: 'batch_no', code: 'BATCH_REQUIRED', message: 'FIRST_SERVER_GUIDANCE' },
      { field: 'notes', code: 'REASON_NOTE_REQUIRED', message: 'SECOND_SERVER_GUIDANCE' },
    ]);
    expect(purchasingError(error, 'en-US')).toBe(
      'You do not have permission for this action. batch_no: FIRST_SERVER_GUIDANCE; notes: SECOND_SERVER_GUIDANCE Reference: TRACE-ORDER',
    );
  });
  it.each(['constructor', 'toString', '__proto__'])(
    'uses the safe unknown-code fallback for prototype-like codes: %s',
    (code) => {
      const error = new ApiError(code, 'SYNTHETIC_INTERNAL_DETAIL', 'TRACE-UNKNOWN', 500);
      expect(purchasingError(error)).toBe(
        'Permintaan belum dapat diselesaikan. Referensi: TRACE-UNKNOWN',
      );
      expect(purchasingError(error, 'en-US')).toBe(
        'The request could not be completed. Reference: TRACE-UNKNOWN',
      );
    },
  );
  it('does not expose arbitrary top-level error text or assume that a non-ApiError was committed', () => {
    expect(
      purchasingError(new ApiError('UNKNOWN_CODE', 'SYNTHETIC_INTERNAL_DETAIL'), 'en-US'),
    ).toBe('The request could not be completed.');
    expect(purchasingError(new Error('SYNTHETIC_INTERNAL_DETAIL'), 'en-US')).toBe(
      'The request could not be completed. Please try again.',
    );
  });
});
