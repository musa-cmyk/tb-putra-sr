import { z } from 'zod';

// Editor sementara saja. Tidak menghasilkan sales_order, harga sah, atau efek stok.
const uuid = z.string().uuid();
const quantity = /^-?\d{1,15}(?:\.\d{1,4})?$/;
const conversion = /^\d{1,11}(?:\.\d{1,8})?$/;
export const cartContextSchema = z
  .object({
    company_id: uuid,
    branch_id: uuid,
    counter_id: uuid,
    actor_id: uuid,
    session_id: uuid,
    session_epoch: z.number().int().nonnegative(),
    stock_location_ids: z.array(uuid),
    projection_key: z.string().min(1),
  })
  .strict();
export const cartOptionSchema = z
  .object({
    option_id: uuid,
    company_id: uuid,
    branch_id: uuid,
    sku_id: uuid,
    sku: z.string().min(1),
    product_name: z.string().min(1),
    unit_id: uuid,
    unit_code: z.string().min(1),
    unit_scale: z.number().int().min(0).max(4),
    sku_unit_revision: z.number().int().positive(),
    conversion_to_base: z.string().regex(conversion),
    stock_location_id: uuid,
    location_name: z.string().min(1),
    available_qty: z.string().regex(quantity),
    barcode: z.string().trim().min(1).max(64).nullable(),
    barcode_target: z.enum(['SKU', 'SKU_UNIT']).nullable(),
    association_state: z.enum(['CURRENT', 'HISTORICAL']),
    active: z.boolean(),
    sales_enabled: z.boolean(),
  })
  .strict();
export type CartContext = z.infer<typeof cartContextSchema>;
export type CartOption = z.infer<typeof cartOptionSchema>;
export interface CartLine {
  readonly line_ref: string;
  readonly option: CartOption;
  readonly qty: string;
  readonly qty_base: string;
}
export interface CartState {
  readonly context_key: string;
  readonly lines: readonly CartLine[];
}
export class CartInputError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'CartInputError';
  }
}
function reject(code: string, message: string): never {
  throw new CartInputError(code, message);
}
function atoms(raw: string, scale: number): bigint {
  const negative = raw.startsWith('-');
  const [integer, fraction = ''] = (negative ? raw.slice(1) : raw).split('.');
  const value = BigInt(integer!) * 10n ** BigInt(scale) + BigInt(fraction.padEnd(scale, '0'));
  return negative ? -value : value;
}
function quantityText(value: bigint): string {
  return `${value / 10000n}.${(value % 10000n).toString().padStart(4, '0')}`;
}
export function cartContextKey(raw: CartContext): string {
  const context = cartContextSchema.parse(raw);
  return JSON.stringify({
    ...context,
    stock_location_ids: [...new Set(context.stock_location_ids)].sort(),
  });
}
export function createTemporaryCart(context: CartContext): CartState {
  return { context_key: cartContextKey(context), lines: [] };
}
function checkContext(state: CartState, context: CartContext): void {
  if (state.context_key !== cartContextKey(context))
    reject('CONTEXT_CHANGED', 'Konteks berubah. Mulai keranjang sementara yang baru.');
}
function checkOption(raw: CartOption, context: CartContext): CartOption {
  const option = cartOptionSchema.parse(raw);
  if (
    option.company_id !== context.company_id ||
    option.branch_id !== context.branch_id ||
    !context.stock_location_ids.includes(option.stock_location_id)
  )
    reject('OPTION_UNAVAILABLE', 'Pilihan barang tidak tersedia pada konteks ini.');
  if (!option.active || !option.sales_enabled || option.association_state !== 'CURRENT')
    reject('OPTION_UNAVAILABLE', 'Barang atau satuan sudah tidak tersedia.');
  if (atoms(option.conversion_to_base, 8) <= 0n)
    reject('INVALID_CONVERSION', 'Konversi satuan belum sah.');
  return option;
}
// Pemeriksaan input lokal, bukan pengganti permission/scope pada API.
export function validateCartProjection(
  context: CartContext,
  options: readonly CartOption[],
): CartOption[] {
  cartContextSchema.parse(context);
  const seen = new Set<string>();
  return options.map((raw) => {
    const option = checkOption(raw, context);
    if (seen.has(option.option_id)) reject('DUPLICATE_OPTION', 'Pilihan barang ganda. Muat ulang.');
    seen.add(option.option_id);
    return option;
  });
}
export function normalizeCartQuantity(
  raw: string,
  unitScale: number,
  factor: string,
): { qty: string; qty_base: string } {
  const value = raw.trim().replace(',', '.');
  if (!/^\d{1,15}(?:\.\d{1,4})?$/.test(value))
    reject('INVALID_QUANTITY', 'Isi jumlah positif tanpa pemisah ribuan, maksimal empat desimal.');
  if (!Number.isInteger(unitScale) || unitScale < 0 || unitScale > 4 || !conversion.test(factor))
    reject('INVALID_UNIT', 'Satuan belum sah.');
  const qty = atoms(value, 4);
  if (qty <= 0n || qty % 10n ** BigInt(4 - unitScale) !== 0n)
    reject('INVALID_QUANTITY', 'Jumlah harus positif dan sesuai ketelitian satuan.');
  const conversionAtoms = atoms(factor, 8);
  if (conversionAtoms <= 0n) reject('INVALID_CONVERSION', 'Konversi satuan belum sah.');
  const product = qty * conversionAtoms;
  if (product % 100000000n !== 0n)
    reject('INEXACT_BASE_QUANTITY', 'Jumlah satuan dasar tidak dapat disimpan tepat. Ubah jumlah.');
  const base = product / 100000000n;
  if (base <= 0n || qty > 9999999999999999999n || base > 9999999999999999999n)
    reject('QUANTITY_OVERFLOW', 'Jumlah melebihi kapasitas satuan.');
  return { qty: quantityText(qty), qty_base: quantityText(base) };
}
export function appendCartLine(
  state: CartState,
  context: CartContext,
  rawOption: CartOption,
  rawQty: string,
  lineRef: string,
): CartState {
  checkContext(state, context);
  uuid.parse(lineRef);
  if (state.lines.some((line) => line.line_ref === lineRef))
    reject('DUPLICATE_LINE_REF', 'Identitas baris sementara sudah dipakai.');
  const option = checkOption(rawOption, context);
  const amount = normalizeCartQuantity(rawQty, option.unit_scale, option.conversion_to_base);
  return { ...state, lines: [...state.lines, { line_ref: lineRef, option, ...amount }] };
}
export function updateCartQuantity(
  state: CartState,
  context: CartContext,
  lineRef: string,
  rawQty: string,
): CartState {
  checkContext(state, context);
  const line = state.lines.find((candidate) => candidate.line_ref === lineRef);
  if (!line) reject('LINE_UNAVAILABLE', 'Baris sementara sudah tidak tersedia.');
  checkOption(line.option, context);
  const amount = normalizeCartQuantity(
    rawQty,
    line.option.unit_scale,
    line.option.conversion_to_base,
  );
  return {
    ...state,
    lines: state.lines.map((candidate) =>
      candidate.line_ref === lineRef ? { ...candidate, ...amount } : candidate,
    ),
  };
}
export function removeCartLine(state: CartState, context: CartContext, lineRef: string): CartState {
  checkContext(state, context);
  if (!state.lines.some((line) => line.line_ref === lineRef))
    reject('LINE_UNAVAILABLE', 'Baris sementara sudah tidak tersedia.');
  return { ...state, lines: state.lines.filter((line) => line.line_ref !== lineRef) };
}
export function resolveCartScan(
  context: CartContext,
  options: readonly CartOption[],
  rawBarcode: string,
): CartOption[] {
  const barcode = rawBarcode.trim();
  if (!barcode || barcode.length > 64) reject('INVALID_BARCODE', 'Isi kode barcode yang sah.');
  const candidates = validateCartProjection(context, options).filter(
    (option) => option.barcode === barcode && option.barcode_target !== null,
  );
  if (!candidates.length)
    reject('BARCODE_UNAVAILABLE', 'Barcode tidak tersedia pada pilihan saat ini.');
  return candidates;
}
export function scanCartOption(
  state: CartState,
  context: CartContext,
  option: CartOption,
  newLineRef: string,
  selectedLineRef?: string,
): CartState {
  checkContext(state, context);
  const current = checkOption(option, context);
  const matching = state.lines.filter((line) => line.option.option_id === current.option_id);
  const line = selectedLineRef
    ? matching.find((candidate) => candidate.line_ref === selectedLineRef)
    : matching.length === 1
      ? matching[0]
      : undefined;
  if (selectedLineRef && !line)
    reject('LINE_UNAVAILABLE', 'Pilih baris yang cocok dengan barcode.');
  if (!selectedLineRef && matching.length > 1)
    reject('LINE_CHOICE_REQUIRED', 'Beberapa baris cocok. Pilih baris sebelum memindai kembali.');
  if (!line) return appendCartLine(state, context, current, '1', newLineRef);
  if (JSON.stringify(line.option) !== JSON.stringify(current))
    reject('SOURCE_CHANGED', 'Pilihan barang berubah. Mulai ulang dari data terbaru.');
  const next = atoms(line.qty, 4) + 10000n;
  if (next > 9999999999999999999n) reject('QUANTITY_OVERFLOW', 'Jumlah melebihi kapasitas satuan.');
  return updateCartQuantity(state, context, line.line_ref, quantityText(next));
}
export function cartStockWarning(line: CartLine): string | null {
  return atoms(line.qty_base, 4) > atoms(line.option.available_qty, 4)
    ? 'Stok saat ini tidak cukup. Keranjang ini tidak memesan barang.'
    : null;
}
