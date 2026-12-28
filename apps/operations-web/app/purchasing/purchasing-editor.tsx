'use client';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Notice } from '@tbpsr/ui';
import { useState, type FormEvent } from 'react';
import { useSession } from '../providers';
import { PurchasingLookup } from './purchasing-lookup';
import { useLocale } from '../lib/i18n';
import { supplierMessages } from './supplier-messages';
import {
  purchasingRead,
  purchasingText,
  purchasingError,
  type PurchasingContext,
  type PurchasingKind,
  type PurchasingRow,
} from './purchasing-api';
import { IconButton } from '../components/tidy';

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
  const { locale } = useLocale();
  const text = supplierMessages(locale).purchase;
  const can = (permission: string) => Boolean(profile?.permissions.includes(permission));
  const scope = `${context.companyId}:${context.cacheScope ?? ''}`;
  const [product, setProduct] = useState({ scope, id: '' });
  const productId = product.scope === scope ? product.id : '';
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
      <div className="lookup">
        <label className="field">
          {text.scanBarcode}
          <span className="lookup-search">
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
            <IconButton
              icon="search"
              label={text.findBarcode}
              disabled={!barcode.trim() || scan.isPending || !can('master.sku.read')}
              onClick={() => scan.mutate()}
            />
          </span>
        </label>
      </div>
      {scan.isError ? <Notice kind="error">{purchasingError(scan.error, locale)}</Notice> : null}
      {scan.data?.association_state === 'HISTORICAL' ? (
        <Notice kind="error">{text.historicalBarcode}</Notice>
      ) : null}
      {scan.data &&
      ((locked && scan.data.target_type === 'SKU' && scan.data.target_id !== value.sku_id) ||
        (scan.data.target_type === 'SKU_UNIT' && scan.data.target_id !== value.sku_unit_id)) ? (
        <Notice>{text.barcodeLineage}</Notice>
      ) : null}
      <PurchasingLookup
        context={context}
        path="/api/v1/master/products"
        label={text.product}
        locale={locale}
        enabled={can('master.product.read')}
        disabled={locked}
        value={productId}
        onChange={(id) => {
          setProduct({ scope, id });
          onChange('sku_id', '');
          onChange('sku_unit_id', '');
        }}
      />
      <PurchasingLookup
        context={context}
        path={`/api/v1/master/products/${productId}/skus`}
        label="SKU"
        locale={locale}
        labelField="sku"
        required
        disabled={locked}
        enabled={Boolean(productId) && can('master.sku.read')}
        value={value.sku_id ?? ''}
        onChange={(id) => {
          onChange('sku_id', id);
          onChange('sku_unit_id', '');
        }}
      />
      {!skuOnly ? (
        <label className="field">
          {text.purchaseUnit}
          <select
            required
            disabled={locked}
            value={value.sku_unit_id ?? ''}
            onChange={(event) => onChange('sku_unit_id', event.target.value)}
          >
            <option value="">{text.chooseUnit}</option>
            {value.sku_unit_id &&
            !unitItems.some(
              (item) =>
                item.id === value.sku_unit_id && item.allow_purchase && item.currently_effective,
            ) ? (
              <option value={value.sku_unit_id}>
                {unitItems.find((unit) => unit.id === value.sku_unit_id)?.unit_code ??
                  text.snapshotUnit}
              </option>
            ) : null}
            {unitItems
              .filter((unit) => unit.allow_purchase && unit.currently_effective)
              .map((unit) => (
                <option key={unit.id} value={unit.id}>
                  {unit.unit_code} · {text.factor} {unit.conversion_to_base}
                </option>
              ))}
          </select>
        </label>
      ) : null}
      {!locked &&
      (!can('master.product.read') ||
        !can('master.sku.read') ||
        (!skuOnly && !can('master.sku_unit.read'))) ? (
        <Notice>{text.masterPermission}</Notice>
      ) : null}
      {!skuOnly && units.isError ? <Notice kind="error">{text.unitsUnavailable}</Notice> : null}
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
  const { locale } = useLocale();
  const text = supplierMessages(locale);
  const purchase = text.purchase;
  const headerLabels: Record<string, string> =
    kind === 'suppliers'
      ? text.fields
      : kind === 'invoices'
        ? text.invoice.fields
        : purchase.headerFields;
  const lineLabels: Record<string, string> =
    kind === 'invoices' ? text.invoice.lineFields : purchase.lineFields;
  const fieldLabel = (field: Field) => headerLabels[field.key] ?? field.label;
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
        <option value="">
          {purchase.choose} {field.label.toLowerCase()}
        </option>
        {items.map((item) => (
          <option key={item.id} value={item.id}>
            {purchasingText(item.code)} ? {item.name}
            {item.requires_note ? ` ? ${purchase.noteRequired}` : ''}
            {item.requires_attachment ? ` ? ${purchase.attachmentRequired}` : ''}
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
    <form onSubmit={submit} aria-label={text.form}>
      <fieldset className="stack" disabled={pending}>
        <div className="form-grid">
          {kind !== 'suppliers' ? (
            <>
              <PurchasingLookup
                context={context}
                path="/api/v1/master/suppliers"
                label={purchase.supplier}
                locale={locale}
                shape="supplier"
                enabled={Boolean(profile?.permissions.includes('master.supplier.read'))}
                required
                value={values.supplier_id ?? ''}
                onChange={(id) => setValues((previous) => ({ ...previous, supplier_id: id }))}
              />
              {kind !== 'invoices' ? (
                <label className="field">
                  {purchase.warehouse}
                  <select
                    required
                    value={values.warehouse_id}
                    onChange={(event) =>
                      setValues((previous) => ({ ...previous, warehouse_id: event.target.value }))
                    }
                  >
                    <option value="">{purchase.chooseWarehouse}</option>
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
            <label className="inline-check">
              <input
                type="checkbox"
                checked={replaceTax}
                onChange={(event) => setReplaceTax(event.target.checked)}
              />
              {text.replaceTax}
            </label>
          ) : null}
          {fields[kind]
            .filter((field) => field.key !== 'tax_number' || !initial || replaceTax)
            .map((field) => (
              <label className="field" key={field.key}>
                {fieldLabel(field)}
                {kind === 'receipts' && field.key === 'reason_code_id' ? (
                  selection(
                    { ...field, label: fieldLabel(field) },
                    values[field.key] ?? '',
                    (value) => setValues((previous) => ({ ...previous, [field.key]: value })),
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
          <section className="stack" aria-label={purchase.lines}>
            {lines.map((line, index) => (
              <fieldset className="line-card" key={line._editorKey}>
                <legend>
                  {purchase.line} {index + 1}
                </legend>
                {kind === 'receipts' && line.purchase_order_item_id ? (
                  <p className="muted">
                    {purchase.snapshotPO}: {line.description_snapshot ?? line.sku_id} |{' '}
                    {purchase.baseFactor} {line.conversion_to_base ?? '-'} |{' '}
                    {purchase.baseRemaining} {line.remaining_qty_base ?? '-'}
                  </p>
                ) : null}
                <div className="form-grid">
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
                      {lineLabels[field.key] ?? field.label}
                      {kind === 'receipts' &&
                      ['stock_location_id', 'reason_code_id'].includes(field.key) ? (
                        selection(
                          { ...field, label: lineLabels[field.key] ?? field.label },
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
                      {purchase.condition}
                      <select
                        value={line.condition ?? 'GOOD'}
                        onChange={(event) => changeLine(index, 'condition', event.target.value)}
                      >
                        <option value="GOOD">{purchase.good}</option>
                        <option value="DAMAGED">{purchase.damaged}</option>
                      </select>
                    </label>
                  ) : null}
                </div>
                <IconButton
                  icon="trash"
                  label={purchase.removeLine}
                  disabled={lines.length === 1}
                  onClick={() =>
                    setLines((previous) => previous.filter((_, current) => current !== index))
                  }
                />
              </fieldset>
            ))}
            <button
              type="button"
              className="secondary"
              onClick={() =>
                setLines((previous) => [...previous, { _editorKey: crypto.randomUUID() }])
              }
            >
              {purchase.addLine}
            </button>
          </section>
        ) : null}
        {options.isError ? (
          <Notice kind="error">{purchasingError(options.error, locale)}</Notice>
        ) : null}
        <div className="page-actions">
          <button type="submit">{pending ? text.saving : text.save}</button>
          <button type="button" className="secondary" onClick={onCancel}>
            {text.cancel}
          </button>
        </div>
      </fieldset>
    </form>
  );
}
