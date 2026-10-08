'use client';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Notice } from '@tbpsr/ui';
import { useState, type FormEvent } from 'react';
import { useSession } from '../providers';
import {
  purchasingRead,
  purchasingText,
  purchasingError,
  type PurchasingContext,
  type PurchasingKind,
  type PurchasingRow,
} from './purchasing-api';

interface Field {
  key: string;
  label: string;
  type?: 'date' | 'datetime-local' | 'number' | 'email';
  optional?: boolean;
}
const fields: Record<PurchasingKind, Field[]> = {
  suppliers: [
    { key: 'supplier_no', label: 'Kode pemasok' },
    { key: 'name', label: 'Nama pemasok' },
    { key: 'phone', label: 'Telepon', optional: true },
    { key: 'email', label: 'Email', type: 'email', optional: true },
    { key: 'tax_number', label: 'Nomor pajak (kosong menghapus)', optional: true },
    { key: 'address', label: 'Alamat' },
    { key: 'default_payment_term_days', label: 'Termin pembayaran (hari)', type: 'number' },
  ],
  orders: [
    { key: 'order_date', label: 'Tanggal PO', type: 'date' },
    { key: 'expected_date', label: 'Tanggal harapan terima', type: 'date', optional: true },
    { key: 'currency_code', label: 'Mata uang' },
    { key: 'payment_term_days', label: 'Termin pembayaran (hari)', type: 'number' },
    { key: 'notes', label: 'Catatan', optional: true },
  ],
  receipts: [
    {
      key: 'purchase_order_id',
      label: 'PO asal (kosong hanya untuk non-PO berizin)',
      optional: true,
    },
    { key: 'received_at', label: 'Waktu penerimaan', type: 'datetime-local' },
    { key: 'supplier_document_no', label: 'Nomor dokumen pemasok' },
    { key: 'reason_code_id', label: 'Kode alasan Purchasing', optional: true },
    { key: 'reference', label: 'Referensi', optional: true },
    { key: 'notes', label: 'Catatan', optional: true },
  ],
  invoices: [
    { key: 'branch_id', label: 'Cabang' },
    { key: 'purchase_order_id', label: 'PO asal', optional: true },
    { key: 'supplier_invoice_no', label: 'Nomor invoice pemasok' },
    { key: 'invoice_date', label: 'Tanggal invoice', type: 'date' },
    { key: 'due_date', label: 'Jatuh tempo', type: 'date' },
  ],
};
const lineFields: Record<Exclude<PurchasingKind, 'suppliers'>, Field[]> = {
  orders: [
    { key: 'qty', label: 'Kuantitas' },
    { key: 'unit_price', label: 'Harga satuan' },
    { key: 'discount_amount', label: 'Diskon baris' },
    { key: 'tax_amount', label: 'Pajak baris' },
  ],
  receipts: [
    { key: 'purchase_order_item_id', label: 'Baris PO asal', optional: true },
    { key: 'received_qty', label: 'Diterima (satuan PO)' },
    { key: 'accepted_qty_base', label: 'Diterima baik/disetujui (satuan dasar)' },
    { key: 'rejected_qty_base', label: 'Ditolak di dok (satuan dasar)' },
    { key: 'stock_location_id', label: 'Lokasi stok tujuan' },
    { key: 'unit_cost', label: 'Nilai per satuan dasar' },
    { key: 'batch_no', label: 'Batch', optional: true },
    { key: 'expiry_date', label: 'Kedaluwarsa', type: 'date', optional: true },
    { key: 'reason_code_id', label: 'Alasan discrepancy', optional: true },
    { key: 'evidence_reference', label: 'Referensi bukti', optional: true },
  ],
  invoices: [
    { key: 'goods_receipt_item_id', label: 'Baris GR asal' },
    { key: 'qty_base', label: 'Kuantitas satuan dasar' },
    { key: 'unit_price', label: 'Harga satuan dasar' },
    { key: 'tax_amount', label: 'Pajak baris' },
    { key: 'description', label: 'Deskripsi' },
  ],
};
function initialValues(kind: PurchasingKind, record?: PurchasingRow): Record<string, string> {
  const values: Record<string, string> = {};
  for (const field of fields[kind]) {
    values[field.key] = record?.[field.key] == null ? '' : purchasingText(record[field.key]);
    if (field.type === 'date') values[field.key] = values[field.key]!.slice(0, 10);
  }
  if (kind === 'suppliers') {
    values.tax_number = '';
    values.address = purchasingText(
      (record?.address_json as { address?: string } | undefined)?.address ?? '',
    );
  }
  values.supplier_id = purchasingText(record?.supplier_id ?? '');
  values.warehouse_id = purchasingText(record?.warehouse_id ?? '');
  return values;
}
export function SkuUnitSelector({
  context,
  value,
  onChange,
  skuOnly = false,
  locked = false,
}: {
  context: PurchasingContext;
  value: Record<string, string>;
  onChange: (field: string, value: string) => void;
  skuOnly?: boolean;
  locked?: boolean;
}) {
  const { profile } = useSession();
  const can = (permission: string) => Boolean(profile?.permissions.includes(permission));
  const [productId, setProductId] = useState('');
  const products = useQuery({
    queryKey: ['purchase-products', context.cacheScope ?? context.companyId],
    enabled:
      Boolean(context.accessToken && context.companyId) && can('master.product.read') && !locked,
    queryFn: () =>
      purchasingRead<PurchasingRow[]>(context, '/api/v1/master/products?page_size=100&active=true'),
  });
  const skus = useQuery({
    queryKey: ['purchase-skus', context.cacheScope ?? context.companyId, productId],
    enabled: Boolean(productId) && can('master.sku.read') && !locked,
    queryFn: () =>
      purchasingRead<PurchasingRow[]>(
        context,
        `/api/v1/master/products/${productId}/skus?page_size=100&active=true`,
      ),
  });
  const units = useQuery({
    queryKey: ['purchase-units', context.cacheScope ?? context.companyId, value.sku_id],
    enabled: Boolean(value.sku_id) && !skuOnly && can('master.sku_unit.read'),
    queryFn: () =>
      purchasingRead<{
        revisions: Array<{
          id: string;
          unit_code: string;
          conversion_to_base: string;
          allow_purchase: boolean;
          currently_effective: boolean;
        }>;
      }>(context, `/api/v1/master/skus/${value.sku_id}/units`),
  });
  const productItems = products.isSuccess && can('master.product.read') ? products.data : [];
  const skuItems = skus.isSuccess && can('master.sku.read') ? skus.data : [];
  const unitItems = units.isSuccess && can('master.sku_unit.read') ? units.data.revisions : [];
  const [barcode, setBarcode] = useState('');
  const scan = useMutation({
    mutationFn: () =>
      purchasingRead<{ target_type: string; target_id: string; association_state: string }>(
        context,
        `/api/v1/master/barcodes/${encodeURIComponent(barcode.trim())}`,
      ),
    onSuccess: (result) => {
      if (result.association_state !== 'CURRENT') return;
      if (locked) return;
      if (result.target_type === 'SKU') {
        if (result.target_id !== value.sku_id) {
          onChange('sku_id', result.target_id);
          onChange('sku_unit_id', '');
        }
      } else if (
        unitItems.some(
          (unit) => unit.id === result.target_id && unit.allow_purchase && unit.currently_effective,
        )
      )
        onChange('sku_unit_id', result.target_id);
    },
  });
  return (
    <>
      <label className="field">
        Scan barcode
        <input
          value={barcode}
          onChange={(event) => setBarcode(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              if (barcode.trim() && can('master.sku.read')) scan.mutate();
            }
          }}
        />
      </label>
      <button
        type="button"
        disabled={!barcode.trim() || scan.isPending || !can('master.sku.read')}
        onClick={() => scan.mutate()}
      >
        Cari barcode
      </button>
      {scan.isError ? <Notice kind="error">{purchasingError(scan.error)}</Notice> : null}
      {scan.data?.association_state === 'HISTORICAL' ? (
        <Notice kind="error">Barcode historis tidak dapat dipakai untuk pembelian baru.</Notice>
      ) : null}
      {scan.data &&
      ((locked && scan.data.target_type === 'SKU' && scan.data.target_id !== value.sku_id) ||
        (scan.data.target_type === 'SKU_UNIT' && scan.data.target_id !== value.sku_unit_id)) ? (
        <Notice>
          Pilih SKU/satuan efektif yang sesuai barcode. Barcode tidak mengganti lineage PO.
        </Notice>
      ) : null}
      <label className="field">
        Produk
        <select
          disabled={locked}
          value={productId}
          onChange={(event) => {
            setProductId(event.target.value);
            onChange('sku_id', '');
            onChange('sku_unit_id', '');
          }}
        >
          <option value="">Pilih produk</option>
          {productItems.map((item) => (
            <option key={item.id} value={item.id}>
              {purchasingText(item.name)}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        SKU
        <select
          required
          disabled={locked}
          value={value.sku_id ?? ''}
          onChange={(event) => {
            onChange('sku_id', event.target.value);
            onChange('sku_unit_id', '');
          }}
        >
          <option value="">Pilih SKU</option>
          {value.sku_id && !skuItems.some((item) => item.id === value.sku_id) ? (
            <option value={value.sku_id}>{value.sku_id}</option>
          ) : null}
          {skuItems.map((item) => (
            <option key={item.id} value={item.id}>
              {purchasingText(item.sku)}
            </option>
          ))}
        </select>
      </label>
      {!skuOnly ? (
        <label className="field">
          Satuan pembelian
          <select
            required
            disabled={locked}
            value={value.sku_unit_id ?? ''}
            onChange={(event) => onChange('sku_unit_id', event.target.value)}
          >
            <option value="">Pilih satuan</option>
            {value.sku_unit_id &&
            !unitItems.some(
              (item) =>
                item.id === value.sku_unit_id && item.allow_purchase && item.currently_effective,
            ) ? (
              <option value={value.sku_unit_id}>
                {unitItems.find((unit) => unit.id === value.sku_unit_id)?.unit_code ??
                  'Satuan snapshot PO'}
              </option>
            ) : null}
            {unitItems
              .filter((unit) => unit.allow_purchase && unit.currently_effective)
              .map((unit) => (
                <option key={unit.id} value={unit.id}>
                  {unit.unit_code} · faktor {unit.conversion_to_base}
                </option>
              ))}
          </select>
        </label>
      ) : null}
      {!locked &&
      (!can('master.product.read') ||
        !can('master.sku.read') ||
        (!skuOnly && !can('master.sku_unit.read'))) ? (
        <Notice>Pemilihan SKU/satuan memerlukan permission baca master yang sesuai.</Notice>
      ) : null}
      {products.isError || skus.isError || (!skuOnly && units.isError) ? (
        <Notice kind="error">Pilihan SKU/satuan belum tersedia.</Notice>
      ) : null}
    </>
  );
}
export function PurchasingEditor({
  kind,
  context,
  initial,
  pending,
  onSubmit,
  onCancel,
}: {
  kind: PurchasingKind;
  context: PurchasingContext;
  initial?: PurchasingRow;
  pending: boolean;
  onSubmit: (input: Record<string, unknown>) => void;
  onCancel: () => void;
}) {
  const { profile } = useSession();
  const [values, setValues] = useState(() => initialValues(kind, initial));
  const [lines, setLines] = useState<Record<string, string>[]>(
    () =>
      initial?.lines?.map((line) => ({
        ...Object.fromEntries(
          Object.entries(line)
            .filter(([, value]) => typeof value === 'string')
            .map(([key, value]) => [key, purchasingText(value)]),
        ),
        _editorKey: crypto.randomUUID(),
      })) ?? [{ _editorKey: crypto.randomUUID() }],
  );
  const [replaceTax, setReplaceTax] = useState(false);
  const contexts = useQuery({
    queryKey: ['purchase-contexts', context.cacheScope ?? context.companyId],
    queryFn: () => purchasingRead<{ warehouses: PurchasingRow[] }>(context, '/api/v1/me/contexts'),
  });
  const suppliers = useQuery({
    queryKey: ['purchase-suppliers', context.cacheScope ?? context.companyId],
    enabled: kind !== 'suppliers' && Boolean(profile?.permissions.includes('master.supplier.read')),
    queryFn: () =>
      purchasingRead<{ items: PurchasingRow[] }>(context, '/api/v1/master/suppliers?page_size=100'),
  });
  const options = useQuery({
    queryKey: ['purchase-options', context.cacheScope ?? context.companyId, values.warehouse_id],
    enabled:
      kind === 'receipts' &&
      Boolean(values.warehouse_id) &&
      Boolean(profile?.permissions.includes('purchase.receipt.read')),
    queryFn: () =>
      purchasingRead<{ reasons: PurchasingRow[]; locations: PurchasingRow[] }>(
        context,
        `/api/v1/goods-receipts/options?warehouse_id=${values.warehouse_id}`,
      ),
  });
  const reasonOptions =
    options.isSuccess && profile?.permissions.includes('purchase.receipt.read')
      ? options.data.reasons
      : [];
  const locations =
    options.isSuccess && profile?.permissions.includes('purchase.receipt.read')
      ? options.data.locations
      : [];
  const supplierItems =
    suppliers.isSuccess && profile?.permissions.includes('master.supplier.read')
      ? suppliers.data.items
      : [];
  function selection(
    field: Field,
    value: string,
    onChange: (value: string) => void,
    line?: Record<string, string>,
  ) {
    const items =
      field.key === 'stock_location_id'
        ? locations.filter((location) =>
            line?.condition === 'DAMAGED'
              ? location.location_type !== 'WAREHOUSE'
              : location.location_type === 'WAREHOUSE',
          )
        : reasonOptions;
    return (
      <select
        required={!field.optional}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        <option value="">Pilih {field.label.toLowerCase()}</option>
        {items.map((item) => (
          <option key={item.id} value={item.id}>
            {purchasingText(item.code)} ? {item.name}
            {item.requires_note ? ' ? catatan wajib' : ''}
            {item.requires_attachment ? ' ? lampiran terverifikasi wajib' : ''}
          </option>
        ))}
      </select>
    );
  }
  function changeLine(index: number, field: string, value: string) {
    setLines((previous) =>
      previous.map((line, current) => (current === index ? { ...line, [field]: value } : line)),
    );
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    const input: Record<string, unknown> = {};
    for (const field of fields[kind]) input[field.key] = values[field.key] || null;
    if (kind === 'suppliers') {
      delete input.address;
      input.address_json = { address: values.address };
      input.default_payment_term_days = Number(values.default_payment_term_days);
      if (initial && !replaceTax) delete input.tax_number;
    } else {
      input.supplier_id = values.supplier_id;
      if (kind !== 'invoices') input.warehouse_id = values.warehouse_id;
      if (kind === 'orders') input.payment_term_days = Number(values.payment_term_days);
      if (kind === 'receipts') input.received_at = new Date(values.received_at!).toISOString();
      input.lines = lines.map((line) => {
        const result: Record<string, unknown> = {};
        for (const field of lineFields[kind]) result[field.key] = line[field.key] || null;
        if (kind !== 'invoices') {
          result.sku_id = line.sku_id;
          result.sku_unit_id = line.sku_unit_id;
        }
        if (kind === 'receipts') result.condition = line.condition ?? 'GOOD';
        return result;
      });
    }
    onSubmit(input);
  }
  return (
    <form onSubmit={submit} aria-label="Form Purchasing">
      <fieldset disabled={pending}>
        <div className="grid">
          {kind !== 'suppliers' ? (
            <>
              <label className="field">
                Pemasok
                <select
                  required
                  value={values.supplier_id}
                  onChange={(event) =>
                    setValues((previous) => ({ ...previous, supplier_id: event.target.value }))
                  }
                >
                  <option value="">Pilih pemasok</option>
                  {supplierItems
                    .filter((item) => item.active !== false)
                    .map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name}
                      </option>
                    ))}
                </select>
              </label>
              {kind !== 'invoices' ? (
                <label className="field">
                  Gudang tujuan
                  <select
                    required
                    value={values.warehouse_id}
                    onChange={(event) =>
                      setValues((previous) => ({ ...previous, warehouse_id: event.target.value }))
                    }
                  >
                    <option value="">Pilih gudang</option>
                    {contexts.data?.warehouses.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
            </>
          ) : null}
          {kind === 'suppliers' && initial ? (
            <label className="field">
              <input
                type="checkbox"
                checked={replaceTax}
                onChange={(event) => setReplaceTax(event.target.checked)}
              />
              Ganti atau hapus nomor pajak
            </label>
          ) : null}
          {fields[kind]
            .filter((field) => field.key !== 'tax_number' || !initial || replaceTax)
            .map((field) => (
              <label className="field" key={field.key}>
                {field.label}
                {kind === 'receipts' && field.key === 'reason_code_id' ? (
                  selection(field, values[field.key] ?? '', (value) =>
                    setValues((previous) => ({ ...previous, [field.key]: value })),
                  )
                ) : (
                  <input
                    type={field.type ?? 'text'}
                    required={!field.optional}
                    readOnly={
                      kind === 'receipts' &&
                      field.key === 'purchase_order_id' &&
                      Boolean(initial?.purchase_order_id)
                    }
                    min={field.type === 'number' ? 0 : undefined}
                    value={values[field.key] ?? ''}
                    onChange={(event) =>
                      setValues((previous) => ({ ...previous, [field.key]: event.target.value }))
                    }
                  />
                )}
              </label>
            ))}
        </div>
        {kind !== 'suppliers' ? (
          <section aria-label="Baris dokumen">
            {lines.map((line, index) => (
              <fieldset key={line._editorKey}>
                <legend>Baris {index + 1}</legend>
                {kind === 'receipts' && line.purchase_order_item_id ? (
                  <p>
                    Snapshot PO: {line.description_snapshot ?? line.sku_id} | Faktor ke dasar{' '}
                    {line.conversion_to_base ?? '-'} | Sisa dasar {line.remaining_qty_base ?? '-'}
                  </p>
                ) : null}
                <div className="grid">
                  {kind !== 'invoices' ? (
                    <SkuUnitSelector
                      context={context}
                      locked={kind === 'receipts' && Boolean(line.purchase_order_item_id)}
                      value={line}
                      onChange={(field, value) => changeLine(index, field, value)}
                    />
                  ) : null}
                  {lineFields[kind].map((field) => (
                    <label className="field" key={field.key}>
                      {field.label}
                      {kind === 'receipts' &&
                      ['stock_location_id', 'reason_code_id'].includes(field.key) ? (
                        selection(
                          field,
                          line[field.key] ?? '',
                          (value) => changeLine(index, field.key, value),
                          line,
                        )
                      ) : (
                        <input
                          type={field.type ?? 'text'}
                          inputMode={
                            [
                              'qty',
                              'unit_price',
                              'discount_amount',
                              'tax_amount',
                              'received_qty',
                              'accepted_qty_base',
                              'rejected_qty_base',
                              'unit_cost',
                              'qty_base',
                            ].includes(field.key)
                              ? 'decimal'
                              : undefined
                          }
                          required={!field.optional}
                          readOnly={
                            kind === 'receipts' &&
                            field.key === 'purchase_order_item_id' &&
                            Boolean(initial?.purchase_order_id)
                          }
                          value={line[field.key] ?? ''}
                          onChange={(event) => changeLine(index, field.key, event.target.value)}
                        />
                      )}
                    </label>
                  ))}
                  {kind === 'receipts' ? (
                    <label className="field">
                      Kondisi
                      <select
                        value={line.condition ?? 'GOOD'}
                        onChange={(event) => changeLine(index, 'condition', event.target.value)}
                      >
                        <option value="GOOD">Baik</option>
                        <option value="DAMAGED">Rusak / karantina</option>
                      </select>
                    </label>
                  ) : null}
                </div>
                <button
                  type="button"
                  disabled={lines.length === 1}
                  onClick={() =>
                    setLines((previous) => previous.filter((_, current) => current !== index))
                  }
                >
                  Hapus baris
                </button>
              </fieldset>
            ))}
            <button
              type="button"
              onClick={() =>
                setLines((previous) => [...previous, { _editorKey: crypto.randomUUID() }])
              }
            >
              Tambah baris
            </button>
          </section>
        ) : null}
        {options.isError ? <Notice kind="error">{purchasingError(options.error)}</Notice> : null}
        <div className="page-actions">
          <button type="submit">{pending ? 'Menyimpan…' : 'Simpan draft'}</button>
          <button type="button" className="secondary" onClick={onCancel}>
            Batal
          </button>
        </div>
      </fieldset>
    </form>
  );
}
