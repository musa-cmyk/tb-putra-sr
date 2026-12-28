'use client';
import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Field, Notice, PageShell, StatusBadge, toneOf } from '@tbpsr/ui';
import type { components } from '@tbpsr/api-client';
import { AppHeader } from '../../components/app-header';
import { Protected } from '../../components/protected';
import { useSession } from '../../providers';
import { useLocale } from '../../lib/i18n';
import { ApiError, apiRequest, type ApiEnvelope } from '../../lib/api';
import { withErrorTrace } from '../../lib/error-feedback';
import { useApprovalNames } from '../../approvals/approval-data';
import { statusMessageKeys } from '../../approvals/approval-ui';
import { usePlaceNames } from '../../lib/place-names';
import { shownPrice, tomorrowMorning, typedPrice } from './price-input';
import styles from './pricing-workspace.module.css';
import { HeaderActions, IconButton } from '../../components/tidy';
type Row = Pick<
  components['schemas']['PriceList'],
  'id' | 'company_id' | 'active' | 'version_no' | 'effective_from' | 'effective_to'
> &
  Partial<components['schemas']['PriceList'] & components['schemas']['PriceListItem']>;
type Reference = {
  id: string;
  name?: string;
  code?: string;
  sku?: string;
  unit_id?: string;
  unit_code?: string;
  allow_sales?: boolean;
  currently_effective?: boolean;
};
const messages = {
  'id-ID': {
    title: 'Daftar Harga',
    create: 'Buat daftar harga',
    item: 'Tambah harga barang',
    edit: 'Ubah konsep',
    replacement: 'Ubah harga',
    save: 'Simpan',
    cancel: 'Batal',
    loading: 'Memuat…',
    empty: 'Belum ada daftar harga.',
    emptyItems: 'Belum ada item harga.',
    forbidden: 'Anda tidak memiliki izin Pricing.',
    error: 'Data tidak tersedia. Muat ulang.',
    validation: 'Periksa kembali isian yang ditandai.',
    duplicate: 'Kode atau identitas bisnis tersebut sudah digunakan. Periksa isian terkait.',
    conflict: 'Versi berubah. Muat ulang dan bandingkan sebelum mengirim kembali.',
    state: 'Harga ini belum bisa diproses. Muat ulang lalu periksa isiannya.',
    expired: 'Sesi berubah atau kedaluwarsa. Silakan masuk kembali.',
    retry: 'Muat ulang',
    draft: 'Belum aktif',
    active: 'Aktif',
    scheduled: 'Disetujui, belum mulai',
    notice:
      'Harga baru berlaku setelah disetujui Pemeriksa dan waktunya tiba. Sampai saat itu harga lama tetap dipakai.',
    submit: 'Ajukan persetujuan',
    reason: 'Alasan perubahan',
    pending: 'Pengajuan tersimpan; harga belum aktif.',
    ended: 'Sudah berakhir',
    since: 'Berlaku sejak',
    replaces: 'Menggantikan harga',
    starts: 'Mulai',
    until: 'sampai',
    search: 'Cari barang',
    noMatch: 'Tidak ada barang yang cocok.',
    drafts: 'Harga baru yang belum berlaku',
    current: 'Harga barang',
    showEnded: 'Tampilkan harga lama yang sudah berakhir',
    priceHint: 'Tulis tanpa sen, misalnya 72.000',
    badPrice: 'Tulis harga dengan angka, misalnya 72.000.',
    startHint:
      'Beri waktu untuk Pemeriksa. Bila waktu ini lewat sebelum disetujui, harga baru harus diajukan ulang.',
    reasonHint: 'Isi alasan ini dulu, lalu tekan Ajukan persetujuan pada barangnya.',
    openApproval: 'Lihat permintaan',
    code: 'Kode',
    name: 'Nama',
    branch: 'Cabang',
    type: 'Tipe pelanggan',
    customer: 'Pelanggan kontrak (opsional)',
    contract: 'Kontrak pelanggan',
    contractRef: 'Referensi kontrak',
    source: 'Sumber harga',
    standard: 'Harga umum toko',
    global: 'Semua',
    from: 'Berlaku mulai',
    to: 'Berlaku sampai (opsional)',
    priority: 'Urutan (angka)',
    selling: 'Harga jual',
    minimum: 'Harga minimum',
    product: 'Produk',
    sku: 'SKU',
    unit: 'Satuan penjualan',
    choose: 'Pilih',
    access: 'Pemilihan master memerlukan izin baca terkait.',
    back: 'Kembali ke daftar',
    details: 'Lihat harga barang',
    editList: 'Ubah pengaturan daftar',
  },
  'en-US': {
    title: 'Price Lists',
    create: 'Create price list',
    item: 'Add price item',
    edit: 'Edit draft',
    replacement: 'Change price',
    save: 'Save',
    cancel: 'Cancel',
    loading: 'Loading…',
    empty: 'No price lists.',
    emptyItems: 'No price items.',
    forbidden: 'Pricing permission is required.',
    error: 'Data unavailable. Reload.',
    validation: 'Review the marked fields.',
    duplicate: 'This code or business identifier is already in use. Review the related input.',
    conflict: 'Version changed. Reload and compare before resubmitting.',
    state: 'This price cannot be processed yet. Reload and check the entry.',
    expired: 'Session changed or expired. Please sign in again.',
    retry: 'Reload',
    draft: 'Inactive draft',
    active: 'Active',
    scheduled: 'Approved, not started yet',
    notice:
      'A new price applies after the checker approves it and its start time arrives. Until then the old price stays.',
    submit: 'Request approval',
    reason: 'Change reason',
    pending: 'Proposal recorded; price remains inactive.',
    ended: 'Ended',
    since: 'Since',
    replaces: 'Replaces price',
    starts: 'Starts',
    until: 'until',
    search: 'Search goods',
    noMatch: 'No goods match.',
    drafts: 'New prices not in use yet',
    current: 'Item prices',
    showEnded: 'Show prices that ended',
    priceHint: 'For example 72.000',
    badPrice: 'Enter the price in digits, for example 72.000.',
    startHint:
      'Leave time for the checker. If this time passes before approval, the price must be submitted again.',
    reasonHint: 'Fill this in first, then request approval on the item.',
    openApproval: 'View request',
    code: 'Code',
    name: 'Name',
    branch: 'Branch',
    type: 'Customer type',
    customer: 'Contract customer (optional)',
    contract: 'Customer contract',
    contractRef: 'Contract reference',
    source: 'Price source',
    standard: 'General store price',
    global: 'All',
    from: 'Effective from',
    to: 'Effective until (optional)',
    priority: 'Order (number)',
    selling: 'Selling price',
    minimum: 'Minimum price',
    product: 'Product',
    sku: 'SKU',
    unit: 'Sales unit',
    choose: 'Select',
    access: 'Master selection requires the corresponding read permissions.',
    back: 'Back to lists',
    details: 'View item prices',
    editList: 'Edit list settings',
  },
};
function usePricing() {
  const { accessToken, profile } = useSession();
  return {
    ...(accessToken ? { accessToken } : {}),
    ...(profile ? { companyId: profile.session.context.company_id } : {}),
    scope: JSON.stringify([
      profile?.session.id,
      profile?.session.version_no,
      profile?.session.context,
      profile?.permissions,
    ]),
    can: (p: string) => Boolean(profile?.permissions.includes(p)),
  };
}
function ErrorNotice({ error }: { error: unknown }) {
  const { locale } = useLocale(),
    m = messages[locale];
  if (!error) return null;
  const message =
    error instanceof ApiError
      ? error.code === 'VERSION_CONFLICT'
        ? m.conflict
        : error.code === 'STATE_CONFLICT'
          ? m.state
          : error.status === 401 || error.code === 'AUTH_SESSION_CHANGED'
            ? m.expired
            : error.status === 403
              ? m.forbidden
              : error.code === 'DUPLICATE_BUSINESS_KEY'
                ? m.duplicate
                : error.status === 422 || error.code === 'VALIDATION_FAILED'
                  ? m.validation
                  : m.error
      : m.error;
  const fieldLabels: Record<string, string> = {
    code: m.code,
    name: m.name,
    priority: m.priority,
    branch_id: m.branch,
    customer_type_id: m.type,
    customer_id: m.customer,
    contract_reference: m.contractRef,
    effective_from: m.from,
    effective_to: m.to,
    sku_id: m.sku,
    unit_id: m.unit,
    selling_price: m.selling,
    minimum_price: m.minimum,
    reason: m.reason,
  };
  const fields =
    error instanceof ApiError && (error.status === 422 || error.code === 'VALIDATION_FAILED')
      ? [...new Set(error.fieldErrors.map((field) => field.field))].filter((field) =>
          Object.hasOwn(fieldLabels, field),
        )
      : [];
  return (
    <Notice kind="error">
      {error instanceof ApiError ? withErrorTrace(message, error) : message}
      {fields.map((field) => (
        <p key={field}>
          {fieldLabels[field]}: {m.validation}
        </p>
      ))}
    </Notice>
  );
}
async function all<T>(path: string, context: ReturnType<typeof usePricing>) {
  const rows: T[] = [];
  let cursor: string | null = null;
  do {
    const r: ApiEnvelope<T[]> = await apiRequest<T[]>(
      `${path}${path.includes('?') ? '&' : '?'}page_size=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
      context,
    );
    rows.push(...r.data);
    cursor = r.meta.next_cursor ?? null;
  } while (cursor);
  return rows;
}
type Names = ReturnType<typeof useApprovalNames>;
/** Goods and unit of a price; the ID only when the name is not available to this account. */
function PriceItemName({ row, names }: { row: Row; names: Names }) {
  const item = row.sku_id ? names.item(row.sku_id) : undefined;
  const unit = row.unit_id ? (names.name('unit', row.unit_id) ?? row.unit_id) : '';
  return (
    <div className={styles.name}>
      <strong>{item?.name ?? row.sku_id}</strong>
      <span>
        {item ? `${item.sku}, ` : ''}
        {unit}
      </span>
    </div>
  );
}
function PriceEditor({
  list,
  row,
  item,
  replacement = false,
  onDone,
}: {
  list?: Row | undefined;
  row?: Row | undefined;
  item: boolean;
  replacement?: boolean;
  onDone: () => void;
}) {
  const context = usePricing(),
    { locale } = useLocale(),
    m = messages[locale];
  const names = useApprovalNames(row?.sku_id ? [{ sku_id: row.sku_id, unit_id: row.unit_id }] : []);
  const [badPrice, setBadPrice] = useState(false);
  const [product, setProduct] = useState(''),
    [customer, setCustomer] = useState(row?.customer_id ?? ''),
    [sku, setSku] = useState(row?.sku_id ?? ''),
    [unit, setUnit] = useState(row?.unit_id ?? '');
  const products = useQuery({
    queryKey: ['pricing-products', context.scope],
    enabled: item && !row && context.can('master.product.read'),
    queryFn: () => all<Reference>('/api/v1/master/products?active=true', context),
  });
  const skus = useQuery({
    queryKey: ['pricing-skus', context.scope, product],
    enabled: item && !row && Boolean(product) && context.can('master.sku.read'),
    queryFn: () => all<Reference>(`/api/v1/master/products/${product}/skus?active=true`, context),
  });
  const units = useQuery({
    queryKey: ['pricing-units', context.scope, sku],
    enabled: item && !row && Boolean(sku) && context.can('master.sku_unit.read'),
    queryFn: async () =>
      (
        await apiRequest<{ revisions: Reference[] }>(`/api/v1/master/skus/${sku}/units`, context)
      ).data.revisions.filter((u) => u.allow_sales && u.currently_effective),
  });
  const contexts = useQuery({
    queryKey: ['pricing-contexts', context.scope],
    enabled: !item,
    queryFn: async () =>
      (await apiRequest<{ branches: Reference[] }>('/api/v1/me/contexts', context)).data,
  });
  const types = useQuery({
    queryKey: ['pricing-types', context.scope],
    enabled: !item && context.can('master.customer_type.read'),
    queryFn: () => all<Reference>('/api/v1/customer-types?active=true', context),
  });
  const customers = useQuery({
    queryKey: ['pricing-customers', context.scope],
    enabled: !item && context.can('master.customer.read'),
    queryFn: () => all<Reference>('/api/v1/customers?active=true', context),
  });
  const mutation = useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      apiRequest<Row>(
        item
          ? `/api/v1/price-lists/${list!.id}/items${row && !replacement ? `/${row.id}` : ''}`
          : `/api/v1/price-lists${row ? `/${row.id}` : ''}`,
        {
          ...context,
          method: row && !replacement ? 'PATCH' : 'POST',
          idempotent: true,
          ...(row && !replacement ? { expectedVersion: row.version_no } : {}),
          body,
        },
      ),
    onSuccess: onDone,
  });
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget),
      text = (key: string) => {
        const value = form.get(key);
        return typeof value === 'string' ? value.trim() : '';
      };
    const body: Record<string, unknown> = {
      effective_from: new Date(text('effective_from')).toISOString(),
      effective_to: text('effective_to') ? new Date(text('effective_to')).toISOString() : null,
    };
    if (item) {
      const selling = typedPrice(text('selling_price')),
        minimum = typedPrice(text('minimum_price'));
      setBadPrice(!selling || !minimum);
      if (!selling || !minimum) return;
      body.selling_price = selling;
      body.minimum_price = minimum;
      if (!row || replacement) {
        if (replacement) {
          body.supersedes_price_item_id = row!.id;
          body.supersedes_price_item_version_no = row!.version_no;
        }
        body.sku_id = sku;
        body.unit_id = unit;
      }
    } else {
      body.code = text('code');
      body.name = text('name');
      body.priority = Number(text('priority'));
      body.branch_id = text('branch_id') || null;
      body.customer_type_id = customer ? null : text('customer_type_id') || null;
      body.customer_id = customer || null;
      body.contract_reference = customer ? text('contract_reference') : null;
    }
    mutation.mutate(body);
  }
  const date = (key: 'effective_from' | 'effective_to') => {
    if (replacement && key === 'effective_from') return tomorrowMorning();
    if (!row?.[key]) return '';
    const value = new Date(String(row[key]));
    return new Date(value.getTime() - value.getTimezoneOffset() * 60000).toISOString().slice(0, 19);
  };
  return (
    <section className={styles.stack}>
      <h2>
        {replacement
          ? m.replacement
          : row
            ? item
              ? m.edit
              : m.editList
            : item
              ? m.item
              : m.create}
      </h2>
      {badPrice ? <Notice kind="error">{m.badPrice}</Notice> : null}
      <ErrorNotice
        error={
          mutation.error ??
          products.error ??
          skus.error ??
          units.error ??
          contexts.error ??
          types.error ??
          customers.error
        }
      />
      <form className={styles.form} onSubmit={submit}>
        {!item ? (
          <>
            <Field
              id="price-code"
              name="code"
              label={m.code}
              required
              maxLength={48}
              defaultValue={row?.code}
            />
            <Field
              id="price-name"
              name="name"
              label={m.name}
              required
              maxLength={120}
              defaultValue={row?.name}
            />
            <Field
              id="price-priority"
              name="priority"
              label={m.priority}
              type="number"
              step="1"
              required
              defaultValue={row?.priority}
            />
            <label className="field">
              {m.branch}
              <select
                name="branch_id"
                defaultValue={row?.branch_id ?? ''}
                disabled={!contexts.isSuccess}
              >
                <option value="">{m.global}</option>
                {contexts.data?.branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.code} — {b.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              {m.customer}
              <select
                name="customer_id"
                value={customer}
                disabled={!customers.isSuccess || !context.can('master.customer.read')}
                onChange={(e) => setCustomer(e.target.value)}
              >
                <option value="">{m.standard}</option>
                {customers.data?.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
            {customer ? (
              <Field
                id="price-contract-reference"
                name="contract_reference"
                label={m.contractRef}
                required
                maxLength={120}
                defaultValue={row?.contract_reference ?? ''}
              />
            ) : null}
            <label className="field">
              {m.type}
              <select
                name="customer_type_id"
                defaultValue={row?.customer_type_id ?? ''}
                disabled={Boolean(customer) || !types.isSuccess}
              >
                <option value="">{m.global}</option>
                {types.data?.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            </label>
          </>
        ) : (
          <>
            {!row ? (
              <>
                <label className="field">
                  {m.product}
                  <select
                    required
                    value={product}
                    onChange={(e) => {
                      setProduct(e.target.value);
                      setSku('');
                      setUnit('');
                    }}
                  >
                    <option value="">{m.choose}</option>
                    {products.data?.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  {m.sku}
                  <select
                    required
                    value={sku}
                    onChange={(e) => {
                      setSku(e.target.value);
                      setUnit('');
                    }}
                  >
                    <option value="">{m.choose}</option>
                    {skus.data?.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.sku}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  {m.unit}
                  <select required value={unit} onChange={(e) => setUnit(e.target.value)}>
                    <option value="">{m.choose}</option>
                    {units.data?.map((u) => (
                      <option key={u.id} value={u.unit_id}>
                        {u.unit_code}
                      </option>
                    ))}
                  </select>
                </label>
              </>
            ) : (
              <PriceItemName row={row} names={names} />
            )}
            <Field
              id="price-selling"
              name="selling_price"
              label={m.selling}
              inputMode="decimal"
              required
              defaultValue={shownPrice(row?.selling_price)}
            />
            <Field
              id="price-minimum"
              name="minimum_price"
              label={m.minimum}
              inputMode="decimal"
              required
              defaultValue={shownPrice(row?.minimum_price)}
            />
          </>
        )}
        <Field
          id="price-from"
          name="effective_from"
          label={m.from}
          type="datetime-local"
          step="1"
          required
          defaultValue={date('effective_from')}
        />
        <Field
          id="price-to"
          name="effective_to"
          label={m.to}
          type="datetime-local"
          step="1"
          defaultValue={date('effective_to')}
        />
        {item ? (
          <p className={`field-hint ${styles.wide}`}>
            {m.priceHint}. {m.startHint}
          </p>
        ) : null}
        <div className={styles.actions}>
          <Button disabled={mutation.isPending || (!item && !contexts.isSuccess)}>{m.save}</Button>
          <Button type="button" onClick={onDone}>
            {m.cancel}
          </Button>
        </div>
      </form>
      {item &&
      !row &&
      (!context.can('master.product.read') ||
        !context.can('master.sku.read') ||
        !context.can('master.sku_unit.read')) ? (
        <Notice>{m.access}</Notice>
      ) : null}
    </section>
  );
}
function Prices({ list, onBack }: { list: Row; onBack: () => void }) {
  const context = usePricing(),
    { locale } = useLocale(),
    m = messages[locale],
    client = useQueryClient();
  const [editing, setEditing] = useState<Row | null | undefined>(),
    [reason, setReason] = useState(''),
    [replacement, setReplacement] = useState(false);
  const items = useQuery({
    queryKey: ['price-items', context.scope, list.id],
    queryFn: () => all<Row>(`/api/v1/price-lists/${list.id}/items`, context),
  });
  const request = useMutation({
    mutationFn: (row: Row) =>
      apiRequest<{ id: string }>(`/api/v1/price-lists/${list.id}/items/${row.id}/requests`, {
        ...context,
        method: 'POST',
        idempotent: true,
        expectedVersion: row.version_no,
        body: {
          reason,
          ...(row.approval_request_id &&
          (row.approval_status === 'RETURNED' || row.approval_status === 'REJECTED')
            ? { supersedes_approval_request_id: row.approval_request_id }
            : {}),
        },
      }),
    onSuccess: () =>
      void client.invalidateQueries({ queryKey: ['price-items', context.scope, list.id] }),
  });
  const { t, formatDateTime } = useLocale();
  const place = usePlaceNames(Boolean(list.branch_id));
  const [search, setSearch] = useState(''),
    [showEnded, setShowEnded] = useState(false);
  const names = useApprovalNames(
    (items.data ?? []).map(({ sku_id, unit_id }) => ({ sku_id, unit_id })),
  );
  const ended = (row: Row) =>
    Boolean(row.effective_to && new Date(row.effective_to).getTime() <= Date.now());
  const label = (row: Row) => {
    const item = row.sku_id ? names.item(row.sku_id) : undefined;
    return item ? `${item.name} ${item.sku}` : (row.sku_id ?? '');
  };
  const found = (items.data ?? [])
    .filter((row) => label(row).toLowerCase().includes(search.trim().toLowerCase()))
    .sort((left, right) => label(left).localeCompare(label(right), locale));
  const drafts = found.filter((row) => !row.active);
  const listed = found.filter((row) => row.active && (showEnded || !ended(row)));
  const hasEnded = items.data?.some((row) => row.active && ended(row));
  const replaced = (id: string) => {
    const prior = items.data?.find((row) => row.id === id);
    return prior ? `Rp ${shownPrice(prior.selling_price)}` : id;
  };
  const card = (row: Row) => (
    <article className={styles.item} key={row.id}>
      <PriceItemName row={row} names={names} />
      <dl>
        <div>
          <dt>{m.selling}</dt>
          <dd>Rp {shownPrice(row.selling_price)}</dd>
        </div>
        <div>
          <dt>{m.minimum}</dt>
          <dd>Rp {shownPrice(row.minimum_price)}</dd>
        </div>
      </dl>
      <div className={styles.name}>
        <StatusBadge
          tone={
            row.active
              ? row.currently_effective
                ? 'good'
                : ended(row)
                  ? 'off'
                  : 'wait'
              : toneOf(row.approval_status)
          }
        >
          {row.active
            ? row.currently_effective
              ? m.active
              : ended(row)
                ? m.ended
                : m.scheduled
            : row.approval_status && row.approval_status in statusMessageKeys
              ? `${m.draft}: ${t(statusMessageKeys[row.approval_status])}`
              : m.draft}
        </StatusBadge>
        <span>
          {row.currently_effective || ended(row) ? m.since : m.starts}{' '}
          {formatDateTime(row.effective_from)}
          {row.effective_to ? ` ${m.until} ${formatDateTime(row.effective_to)}` : ''}
          {!row.active && row.supersedes_price_item_id
            ? `. ${m.replaces} ${replaced(row.supersedes_price_item_id)}`
            : ''}
        </span>
      </div>
      {!row.active && context.can('master.price_list.update') ? (
        <div className={styles.actions}>
          <Button
            type="button"
            className="secondary"
            disabled={row.approval_status === 'PENDING' || row.approval_status === 'IN_REVIEW'}
            onClick={() => {
              setReplacement(false);
              setEditing(row);
            }}
          >
            {m.edit}
          </Button>
          <Button
            disabled={
              !reason.trim() ||
              request.isPending ||
              row.approval_status === 'PENDING' ||
              row.approval_status === 'IN_REVIEW'
            }
            onClick={() => request.mutate(row)}
          >
            {m.submit}
          </Button>
        </div>
      ) : row.active && !ended(row) && context.can('master.price_list.create') ? (
        <div className={styles.actions}>
          <IconButton
            icon="edit"
            label={`${m.replacement}: ${label(row)}`}
            onClick={() => {
              setReplacement(true);
              setEditing(row);
              scrollTo({ top: 0 });
            }}
          />
        </div>
      ) : (
        <div />
      )}
    </article>
  );
  return (
    <section className={styles.stack} key={context.scope}>
      <HeaderActions>
        <IconButton icon="back" label={m.back} onClick={onBack} />
        {context.can('master.price_list.create') ? (
          <Button
            onClick={() => {
              setReplacement(false);
              setEditing(null);
            }}
          >
            {m.item}
          </Button>
        ) : null}
      </HeaderActions>
      <h2>{list.name}</h2>
      <p className="tip-text">
        {m.notice} {m.branch}:{' '}
        {list.branch_id ? (place.branch(list.branch_id) ?? list.branch_id) : m.global}. {m.source}:{' '}
        {list.customer_id ? m.contract : m.standard}.
      </p>
      {list.customer_id ? (
        <p>
          {m.contractRef}: {list.contract_reference}
        </p>
      ) : null}
      <ErrorNotice error={items.error ?? request.error} />
      {request.isSuccess ? (
        <Notice>
          {m.pending}{' '}
          <Link href={{ pathname: `/approvals/${request.data.data.id}` }}>{m.openApproval}</Link>
        </Notice>
      ) : null}
      {editing !== undefined ? (
        <PriceEditor
          key={editing?.id ?? 'new'}
          list={list}
          row={editing ?? undefined}
          item
          replacement={replacement}
          onDone={() => {
            setEditing(undefined);
            void items.refetch();
          }}
        />
      ) : null}
      {items.isPending ? (
        <Notice>{m.loading}</Notice>
      ) : items.data?.length === 0 ? (
        <Notice>{m.emptyItems}</Notice>
      ) : null}
      {items.isError ? <Button onClick={() => void items.refetch()}>{m.retry}</Button> : null}
      {drafts.length ? (
        <section className={styles.stack}>
          <h3>{m.drafts}</h3>
          {context.can('master.price_list.update') ? (
            <label className="field">
              {m.reason}
              <input
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                maxLength={1000}
                aria-describedby="price-reason-hint"
              />
              <span id="price-reason-hint" className="tip-text">
                {m.reasonHint}
              </span>
            </label>
          ) : null}
          <div className={styles.list}>{drafts.map(card)}</div>
        </section>
      ) : null}
      {items.data?.some((row) => row.active) ? (
        <section className={styles.stack}>
          <h3>{m.current}</h3>
          <label className="field card">
            {m.search}
            <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} />
          </label>
          {hasEnded ? (
            <label>
              <input
                type="checkbox"
                checked={showEnded}
                onChange={(e) => setShowEnded(e.target.checked)}
              />{' '}
              {m.showEnded}
            </label>
          ) : null}
          {listed.length ? (
            <div className={styles.list}>{listed.map(card)}</div>
          ) : (
            <Notice>{m.noMatch}</Notice>
          )}
        </section>
      ) : null}
    </section>
  );
}
function Content() {
  const context = usePricing(),
    { locale } = useLocale(),
    m = messages[locale],
    [selected, setSelected] = useState<Row | null>(null),
    [editing, setEditing] = useState<Row | null | undefined>();
  const { formatDateTime } = useLocale();
  const place = usePlaceNames();
  const rows = useQuery({
    queryKey: ['price-lists', context.scope],
    enabled: context.can('master.price_list.read'),
    queryFn: () => all<Row>('/api/v1/price-lists', context),
  });
  return (
    <>
      <AppHeader />
      <PageShell
        title={m.title}
        eyebrow="MST-04"
        actions={
          !selected && context.can('master.price_list.create') ? (
            <Button onClick={() => setEditing(null)}>{m.create}</Button>
          ) : null
        }
      >
        <div className={styles.stack}>
          {selected ? (
            <Prices list={selected} onBack={() => setSelected(null)} />
          ) : (
            <>
              <ErrorNotice error={rows.error} />
              {editing !== undefined ? (
                <PriceEditor
                  key={editing?.id ?? 'new'}
                  row={editing ?? undefined}
                  item={false}
                  onDone={() => {
                    setEditing(undefined);
                    void rows.refetch();
                  }}
                />
              ) : null}
              {rows.isPending ? (
                <Notice>{m.loading}</Notice>
              ) : rows.data?.length === 0 ? (
                <Notice>{m.empty}</Notice>
              ) : null}
              {rows.isError ? <Button onClick={() => void rows.refetch()}>{m.retry}</Button> : null}
              <div className={styles.cards}>
                {rows.data
                  ?.filter((row) => !row.customer_id || context.can('master.customer.read'))
                  .map((row) => (
                    <article className={styles.card} key={row.id}>
                      <h2>{row.name}</h2>
                      <dl>
                        <div>
                          <dt>{m.code}</dt>
                          <dd>{row.code}</dd>
                        </div>
                        <div>
                          <dt>{m.branch}</dt>
                          <dd>
                            {row.branch_id
                              ? (place.branch(row.branch_id) ?? row.branch_id)
                              : m.global}
                          </dd>
                        </div>
                        <div>
                          <dt>{m.source}</dt>
                          <dd>{row.customer_id ? m.contract : m.standard}</dd>
                        </div>
                        {row.customer_id ? (
                          <div>
                            <dt>{m.contractRef}</dt>
                            <dd data-tip={`${m.customer}: ${row.customer_id}`}>
                              {row.contract_reference}
                            </dd>
                          </div>
                        ) : null}
                        <div>
                          <dt>{m.since}</dt>
                          <dd>
                            {formatDateTime(row.effective_from)}
                            {row.effective_to
                              ? ` ${m.until} ${formatDateTime(row.effective_to)}`
                              : ''}
                          </dd>
                        </div>
                      </dl>
                      <div className={styles.actions}>
                        <Button onClick={() => setSelected(row)}>{m.details}</Button>
                        {context.can('master.price_list.update') ? (
                          <Button className="secondary" onClick={() => setEditing(row)}>
                            {m.editList}
                          </Button>
                        ) : null}
                      </div>
                    </article>
                  ))}
              </div>
            </>
          )}
        </div>
      </PageShell>
    </>
  );
}
export function PricingWorkspace() {
  const context = usePricing(),
    { locale } = useLocale(),
    m = messages[locale];
  return (
    <Protected>
      {context.can('master.price_list.read') ? (
        <Content key={context.scope} />
      ) : (
        <>
          <AppHeader />
          <PageShell eyebrow="MST-04" title={m.title}>
            <Notice kind="error">{m.forbidden}</Notice>
          </PageShell>
        </>
      )}
    </Protected>
  );
}
