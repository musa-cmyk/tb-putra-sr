import { z } from 'zod';
import { renderDocumentNumber } from '../purchasing/document-number.service.js';

// Prefix/padding DEMO sesuai Sentinel_5bf9c4d51b108191b9a41ae49e7f5923.
// Hanya formatting nilai counter canonical. Tidak allocate/reset/seed sequence,
// menerbitkan invoice, atau menggantikan row lock/idempotensi/audit existing.
const allocatedValue = z
  .string()
  .regex(/^[1-9]\d{0,18}$/)
  .refine((value) => BigInt(value) <= 9223372036854775807n, 'Counter melebihi bigint database');
export function renderApprovedDemoSalesOrderNumber(value: string): string {
  const canonicalValue = allocatedValue.parse(value);
  return renderDocumentNumber('DEMO-SAL-{SEQ}', canonicalValue.padStart(6, '0'), '', 'NONE');
}
