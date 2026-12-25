'use client';

import { useStockStatus } from '../inventory/stock-lookup-i18n';
import { useLocale } from '../lib/i18n';

// APPROVAL-NAME-01: words for the codes on an approval request. Presentation only; an unknown code
// is shown as the server sent it, and the technical details keep the original data.

type Pair = readonly [id: string, en: string];

const actions: Record<string, Pair> = {
  'inventory.opname.post': ['Selisih stok opname', 'Stock count difference'],
  'inventory.adjustment.post': ['Penyesuaian stok', 'Stock adjustment'],
  'inventory.transfer.approve': ['Transfer stok antar gudang', 'Stock transfer'],
  'inventory.transfer.discrepancy.resolve': ['Selisih transfer stok', 'Transfer discrepancy'],
  'sales.order.approve': [
    'Penjualan dengan harga di bawah minimum',
    'Sale below the minimum price',
  ],
  'sales.manual_price.apply': ['Harga khusus penjualan', 'Special sale price'],
  'sales.order.credit_override': ['Penjualan melewati batas utang', 'Sale over the credit limit'],
  'sales.order.void': ['Pembatalan penjualan', 'Sale cancellation'],
  'return.sales.create': ['Retur dari pelanggan', 'Customer return'],
  'return.sales.refund_transfer': ['Pengembalian uang lewat transfer', 'Refund by transfer'],
  'finance.deposit.withdraw': ['Penarikan deposit pelanggan', 'Customer deposit withdrawal'],
  'cash.session.close_variance': ['Selisih uang saat tutup kas', 'Cash closing difference'],
  'purchase.order.approve': ['Pesanan pembelian', 'Purchase order'],
  'purchase.receipt.non_po': ['Barang datang tanpa pesanan', 'Goods received without an order'],
  'purchase.receipt.over_receive': [
    'Barang datang melebihi pesanan',
    'Goods received over the order',
  ],
  'purchase.receipt.reverse': ['Pembatalan barang datang', 'Goods receipt reversal'],
  'purchase.return.create': ['Retur ke pemasok', 'Return to supplier'],
  'payable.invoice.post': ['Tagihan pemasok yang tidak cocok', 'Supplier invoice mismatch'],
  'master.price_list.activate_item': ['Harga barang', 'Item price'],
  'master.sku_unit.create_alternate': ['Satuan jual baru', 'New selling unit'],
  'master.sku_unit.supersede': ['Perubahan isi satuan', 'Unit conversion change'],
  'master.sku_unit.deactivate': ['Satuan dinonaktifkan', 'Unit deactivation'],
  'master.payment_method.update': ['Pengaturan cara bayar', 'Payment method setup'],
  'pricing.manual_limit.activate': ['Batas potongan harga dinyalakan', 'Discount limit activation'],
  'pricing.manual_limit.deactivate': [
    'Batas potongan harga dimatikan',
    'Discount limit deactivation',
  ],
  'sales.runtime.activate': ['Penjualan dinyalakan', 'Sales activation'],
  'sales.runtime.deactivate': ['Penjualan dimatikan', 'Sales deactivation'],
  'sales.reservation_policy.activate': [
    'Aturan tahan stok dinyalakan',
    'Stock reservation activation',
  ],
  'sales.reservation_policy.deactivate': [
    'Aturan tahan stok dimatikan',
    'Stock reservation deactivation',
  ],
  'admin.document_sequence.create': ['Nomor dokumen baru', 'New document numbering'],
  'admin.reason_code.create': ['Alasan baru', 'New reason'],
  'admin.branch.create': ['Cabang baru', 'New branch'],
  'admin.branch.deactivate': ['Cabang dinonaktifkan', 'Branch deactivation'],
  'admin.warehouse.create': ['Gudang baru', 'New warehouse'],
  'admin.warehouse.deactivate': ['Gudang dinonaktifkan', 'Warehouse deactivation'],
  'admin.counter.create': ['Meja kasir baru', 'New counter'],
  'admin.counter.deactivate': ['Meja kasir dinonaktifkan', 'Counter deactivation'],
  'migration.batch.approve': ['Impor data awal', 'Initial data import'],
  'migration.template.approve': ['Impor data dari file', 'Data import from a file'],
  'public.site.publish': ['Tayangan katalog publik', 'Public catalogue publication'],
};

const fields: Record<string, Pair> = {
  sku_id: ['Barang', 'Goods'],
  warehouse_id: ['Gudang', 'Warehouse'],
  source_warehouse_id: ['Dari gudang', 'From warehouse'],
  destination_warehouse_id: ['Ke gudang', 'To warehouse'],
  default_warehouse_id: ['Gudang', 'Warehouse'],
  branch_id: ['Cabang', 'Branch'],
  counter_id: ['Meja kasir', 'Counter'],
  stock_location_id: ['Rak', 'Rack'],
  source_stock_location_id: ['Dari rak', 'From rack'],
  destination_stock_location_id: ['Ke rak', 'To rack'],
  reason_code_id: ['Alasan', 'Reason'],
  unit_id: ['Satuan', 'Unit'],
  price_list_id: ['Daftar harga', 'Price list'],
  payment_method_id: ['Cara bayar', 'Payment method'],
  supplier_id: ['Pemasok', 'Supplier'],
  document_no: ['Nomor dokumen', 'Document number'],
  status: ['Status', 'Status'],
  snapshot_at: ['Stok dicatat pada', 'Stock recorded at'],
  line_count: ['Jumlah barang', 'Number of goods'],
  lines: ['Daftar barang', 'Goods'],
  system_qty_base: ['Stok di sistem', 'System stock'],
  counted_qty_base: ['Hasil hitung', 'Counted'],
  variance_qty_base: ['Selisih', 'Difference'],
  qty_delta_base: ['Perubahan stok', 'Stock change'],
  requested_qty_base: ['Jumlah diminta', 'Requested quantity'],
  quantity_base: ['Jumlah', 'Quantity'],
  qty_base: ['Jumlah (satuan dasar)', 'Quantity (base unit)'],
  accepted_qty_base: ['Jumlah diterima', 'Accepted quantity'],
  qty: ['Jumlah', 'Quantity'],
  conversion_to_base: ['Isi per satuan', 'Content per unit'],
  expected_amount: ['Uang menurut sistem', 'Expected cash'],
  actual_amount: ['Uang yang dihitung', 'Counted cash'],
  variance_amount: ['Selisih uang', 'Cash difference'],
  selling_price: ['Harga jual', 'Selling price'],
  minimum_price: ['Harga minimum', 'Minimum price'],
  proposed_price: ['Harga diminta', 'Requested price'],
  unit_price: ['Harga satuan', 'Unit price'],
  unit_cost: ['Harga beli', 'Unit cost'],
  discount_amount: ['Potongan', 'Discount'],
  tax_amount: ['Pajak', 'Tax'],
  net_amount: ['Nilai setelah potongan', 'Net amount'],
  below_floor: ['Di bawah minimum', 'Below minimum'],
  line_total: ['Total', 'Total'],
  subtotal: ['Subtotal', 'Subtotal'],
  discount_total: ['Total potongan', 'Total discount'],
  grand_total: ['Total', 'Total'],
  effective_from: ['Berlaku mulai', 'Effective from'],
  effective_to: ['Berlaku sampai', 'Effective until'],
  description_snapshot: ['Keterangan barang', 'Goods description'],
  category: ['Jenis selisih', 'Discrepancy type'],
  resolution_code: ['Penanganan', 'Resolution'],
  reason: ['Alasan', 'Reason'],
  configuration_reason: ['Alasan pengaturan', 'Setup reason'],
  note: ['Catatan', 'Note'],
  notes: ['Catatan', 'Notes'],
  code: ['Kode', 'Code'],
  name: ['Nama', 'Name'],
  current_name: ['Nama sekarang', 'Current name'],
  proposed_name: ['Nama yang diusulkan', 'Proposed name'],
  sku: ['Kode barang', 'Goods code'],
  module: ['Dipakai untuk', 'Used for'],
  requires_note: ['Wajib isi catatan', 'Note required'],
  requires_attachment: ['Wajib lampiran', 'Attachment required'],
  allow_sales: ['Boleh dijual', 'Can be sold'],
  allow_purchase: ['Boleh dibeli', 'Can be purchased'],
  allow_sales_issue: ['Boleh dipakai penjualan', 'Can issue sales'],
  address_json: ['Alamat', 'Address'],
  line1: ['Jalan', 'Street'],
  village: ['Desa', 'Village'],
  district: ['Kecamatan', 'District'],
  city: ['Kabupaten/kota', 'City'],
  province: ['Provinsi', 'Province'],
  postal_code: ['Kode pos', 'Postal code'],
  plus_code: ['Kode lokasi peta', 'Map plus code'],
  prefix_template: ['Bentuk nomor', 'Number format'],
  order_prefix: ['Awalan nomor pesanan', 'Order number prefix'],
  invoice_prefix: ['Awalan nomor faktur', 'Invoice number prefix'],
  timing: ['Waktu menahan stok', 'Reserved'],
  expiry_mode: ['Cara melepas stok', 'Release method'],
  scope_type: ['Berlaku untuk', 'Applies to'],
  active: ['Sedang aktif', 'Active now'],
  target_active: ['Akan diaktifkan', 'Will be active'],
  total: ['Jumlah baris', 'Rows'],
  error: ['Baris bermasalah', 'Rows with errors'],
  enabled: ['Sedang tayang', 'Published now'],
};

const values: Record<string, Pair> = {
  COMPANY: ['Seluruh toko', 'Whole store'],
  ON_CONFIRM: ['Saat penjualan dikonfirmasi', 'When the sale is confirmed'],
  MANUAL_RELEASE: ['Dilepas manual', 'Released manually'],
  PUBLISH: ['Tayangkan', 'Publish'],
  UNPUBLISH: ['Turunkan', 'Unpublish'],
};
/** Only these fields hold codes; a name or note typed by a person is never translated. */
const codedFields = new Set([
  'status',
  'category',
  'resolution_code',
  'timing',
  'expiry_mode',
  'action',
  'scope_type',
]);

export const approvalActionCodes = Object.keys(actions);

/** "jika_disetujui" -> "Jika disetujui"; used for fields without their own label. */
function readableKey(key: string): string {
  const words = key.replaceAll('_', ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function useApprovalWords() {
  const { locale } = useLocale();
  const stockStatus = useStockStatus();
  const pick = (pair: Pair | undefined) => pair?.[locale === 'id-ID' ? 0 : 1];
  return {
    /** undefined for a code this screen does not know. */
    action: (code: string) => pick(actions[code]),
    field: (key: string) => pick(fields[key]) ?? readableKey(key),
    value: (key: string, value: string) =>
      codedFields.has(key) ? (pick(values[value]) ?? stockStatus(value)) : value,
    yesNo: (value: boolean) => pick(value ? ['Ya', 'Yes'] : ['Tidak', 'No'])!,
  };
}
