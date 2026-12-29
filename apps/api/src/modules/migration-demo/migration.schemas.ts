import { createHash } from 'node:crypto';
import { z } from 'zod';
import { AppError } from '../../common/contracts.js';
import {
  productCreateSchema,
  skuCreateSchema,
} from '../reference-master/product-sku.controller.js';

export const DEMO_PROFILE = 'DEMO_PRODUCT_SKU_JSON_v1';
export const DEMO_REPORT = 'MIGRATION_DEMO_PRODUCT_SKU_V1';
export const MAX_SOURCE_BYTES = 1_048_576;
export const sourceKey = z.string().regex(/^DEMO-[A-Za-z0-9_-]{1,64}$/);
export const sourceProduct = productCreateSchema.extend({ source_record_id: sourceKey }).strict();
export const sourceSku = skuCreateSchema
  .omit({ purchase_enabled: true, sales_enabled: true, min_stock_default: true })
  .extend({ source_record_id: sourceKey, product_source_record_id: sourceKey })
  .strict();
export const sourceSchema = z
  .object({
    schema_version: z.literal(1),
    source_system: z.literal('DEMO'),
    source_version: z.literal('1'),
    products: z.array(sourceProduct).max(100),
    skus: z.array(sourceSku).max(100),
  })
  .strict()
  .superRefine((value, ctx) => {
    const count = value.products.length + value.skus.length;
    if (count < 1 || count > 100)
      ctx.addIssue({ code: 'custom', message: 'Jumlah baris harus 1 sampai 100' });
  });
export const batchCreate = z
  .object({
    source_system: z.literal('DEMO'),
    source_version: z.literal('1'),
    import_type: z.literal('PRODUCT_SKU'),
  })
  .strict();
export const versionCommand = z.object({ expected_version: z.number().int().positive() }).strict();
export const mappingCommand = versionCommand
  .extend({ profile: z.literal(DEMO_PROFILE), mapping_version: z.literal(1) })
  .strict();
export const intakeCommand = z
  .object({
    parent_type: z.literal('migration_batch'),
    parent_id: z.string().uuid(),
    expected_version: z.number().int().positive(),
    file_name: z
      .string()
      .min(1)
      .max(255)
      .regex(/^[^\\/]+\.json$/i)
      .refine((name) =>
        [...name].every((char) => char.charCodeAt(0) >= 32 && char.charCodeAt(0) !== 127),
      ),
    mime_type: z.literal('application/json'),
    classification: z.literal('DEMO_INTERNAL'),
    byte_size: z.number().int().min(1).max(MAX_SOURCE_BYTES),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .strict();
export const completeCommand = z.object({ file_id: z.string().uuid() }).strict();
export const approveCommand = versionCommand
  .extend({
    expected_approval_version: z.number().int().positive(),
    comment: z.string().trim().max(4000).optional(),
  })
  .strict();
export const reportCommand = z
  .object({
    report_code: z.literal(DEMO_REPORT),
    format: z.literal('CSV'),
    parameters_json: z
      .object({
        batch_id: z.string().uuid(),
        expected_version: z.number().int().positive(),
        definition_version: z.literal(1),
      })
      .strict(),
  })
  .strict();
export function digest(value: Uint8Array | string): string {
  return createHash('sha256').update(value).digest('hex');
}
export function stableJson(value: unknown): string {
  const normalize = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(normalize)
      : v && typeof v === 'object'
        ? Object.fromEntries(
            Object.entries(v)
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([k, x]) => [k, normalize(x)]),
          )
        : v;
  return JSON.stringify(normalize(value));
}

// Hanya dipanggil setelah evidence scan bytes yang sama CLEAN. JSON.parse sendiri
// menghilangkan duplicate key; lexer ini menolaknya sebelum nilai dinormalisasi.
export function parseScannedSource(bytes: Uint8Array) {
  if (bytes.byteLength > MAX_SOURCE_BYTES || !bytes.byteLength)
    throw AppError.validation('file', 'SIZE_LIMIT', 'Ukuran sumber tidak sah');
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw AppError.validation('file', 'INVALID_UTF8', 'Sumber harus UTF-8');
  }
  if (text.charCodeAt(0) === 0xfeff)
    throw AppError.validation('file', 'BOM_NOT_ALLOWED', 'BOM tidak diizinkan');
  const stack: { object: boolean; key: boolean; keys: Set<string> }[] = [];
  try {
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (ch === '{' || ch === '[') {
        if (stack.length >= 4) throw new Error('depth');
        stack.push({ object: ch === '{', key: ch === '{', keys: new Set() });
      } else if (ch === '}' || ch === ']') stack.pop();
      else if (ch === ',') {
        const top = stack.at(-1);
        if (top?.object) top.key = true;
      } else if (ch === '"') {
        const start = i;
        i++;
        while (i < text.length) {
          if (text[i] === '\\') i += 2;
          else if (text[i] === '"') break;
          else i++;
        }
        const token = JSON.parse(text.slice(start, i + 1)) as string;
        const top = stack.at(-1);
        if (top?.object && top.key) {
          if (top.keys.has(token) || ['__proto__', 'constructor', 'prototype'].includes(token))
            throw new Error('key');
          top.keys.add(token);
          top.key = false;
        }
      }
    }
    const original: unknown = JSON.parse(text);
    sourceSchema.parse(original);
    // Validasi dapat trim field domain. Provenance tetap menyimpan nilai asli.
    return original as z.infer<typeof sourceSchema>;
  } catch {
    throw AppError.validation(
      'file',
      'INVALID_SOURCE',
      'Struktur sumber JSON tidak sah atau ambigu',
    );
  }
}

export function csvCell(value: unknown): string {
  if (
    value !== null &&
    value !== undefined &&
    !['string', 'number', 'boolean'].includes(typeof value)
  )
    throw AppError.validation('report', 'INVALID_CELL', 'Nilai laporan harus skalar');
  let text = String((value as string | number | boolean | null | undefined) ?? '');
  if (/^[\s]*[=+\-@]/.test(text)) text = "'" + text;
  return '"' + text.replaceAll('"', '""') + '"';
}

export function sourceText(value: unknown): string {
  if (typeof value !== 'string')
    throw AppError.validation('file', 'INVALID_SOURCE', 'Nilai sumber harus teks');
  return value;
}
