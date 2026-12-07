'use client';
import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Field, Notice, PageShell, StatusBadge } from '@tbpsr/ui';
import type { components } from '@tbpsr/api-client';
import { AppHeader } from '../../components/app-header';
import { Protected } from '../../components/protected';
import { useSession } from '../../providers';
import { useLocale } from '../../lib/i18n';
import { ApiError, apiRequest, type ApiEnvelope } from '../../lib/api';
import { withErrorTrace } from '../../lib/error-feedback';
import styles from './pricing-workspace.module.css';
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
    item: 'Tambah item harga',
    edit: 'Ubah konsep',
    replacement: 'Buat versi pengganti',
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
    state: 'Konfigurasi atau state tidak mengizinkan aksi ini.',
    expired: 'Sesi berubah atau kedaluwarsa. Silakan masuk kembali.',
    retry: 'Muat ulang',
    draft: 'Belum aktif',
    active: 'Aktif',
    scheduled: 'Disetujui; di luar periode efektif',
    notice:
      'Harga jual dan harga minimum diaktifkan bersama lewat pengajuan dan persetujuan. Tanpa aturan persetujuan yang sah, aktivasi ditahan.',
    submit: 'Ajukan approval',
    reason: 'Alasan perubahan',
    pending: 'Pengajuan tersimpan; harga belum aktif.',
    code: 'Kode',
    name: 'Nama',
    branch: 'Cabang',
    type: 'Tipe pelanggan',
    customer: 'Pelanggan kontrak (opsional)',
    contract: 'Kontrak pelanggan',
    contractRef: 'Referensi kontrak',
    source: 'Sumber harga',
    standard: 'Daftar harga / segmen',
    global: 'Semua / global',
    from: 'Berlaku mulai',
    to: 'Berlaku sampai (opsional)',
    priority: 'Priority konfigurasi (tidak memilih harga secara otomatis)',
    selling: 'Harga jual (decimal 2 digit)',
    minimum: 'Harga minimum (decimal 2 digit)',
    product: 'Produk',
    sku: 'SKU',
    unit: 'Satuan penjualan',
    choose: 'Pilih',
    access: 'Pemilihan master memerlukan izin baca terkait.',
    back: 'Kembali ke daftar',
    details: 'Lihat item',
    editList: 'Ubah daftar kosong',
    history:
      'Versi aktif immutable. Versi pengganti mengakhiri periode lama hanya setelah approval akhir; SKU dan satuan tetap sama.',
  },
  'en-US': {
    title: 'Price Lists',
    create: 'Create price list',
    item: 'Add price item',
    edit: 'Edit draft',
    replacement: 'Create successor version',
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
    state: 'Configuration or state does not permit this action.',
    expired: 'Session changed or expired. Please sign in again.',
    retry: 'Reload',
    draft: 'Inactive draft',
    active: 'Active',
    scheduled: 'Approved; outside effective period',
    notice:
      'Selling and minimum prices activate together through F0-B maker-checker. Missing policy blocks activation.',
    submit: 'Request approval',
    reason: 'Change reason',
    pending: 'Proposal recorded; price remains inactive.',
    code: 'Code',
    name: 'Name',
    branch: 'Branch',
    type: 'Customer type',
    customer: 'Contract customer (optional)',
    contract: 'Customer contract',
    contractRef: 'Contract reference',
    source: 'Price source',
    standard: 'Price list / segment',
    global: 'All / global',
    from: 'Effective from',
    to: 'Effective until (optional)',
    priority: 'Configured priority (does not automatically resolve prices)',
    selling: 'Selling price (2 decimal digits)',
    minimum: 'Minimum price (2 decimal digits)',
    product: 'Product',
    sku: 'SKU',
    unit: 'Sales unit',
    choose: 'Select',
    access: 'Master selection requires the corresponding read permissions.',
    back: 'Back to lists',
    details: 'View items',
    editList: 'Edit empty list',
    history:
      'Active prices are immutable. Approved successors end-date the predecessor atomically and retain SKU/unit lineage.',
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
      body.selling_price = text('selling_price');
      body.minimum_price = text('minimum_price');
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
    if (!row?.[key] || (replacement && key === 'effective_from')) return '';
    const value = new Date(String(row[key]));
    return new Date(value.getTime() - value.getTimezoneOffset() * 60000).toISOString().slice(0, 19);
  };
  return (
    <section className={styles.stack}>
      <h2>{row ? m.edit : item ? m.item : m.create}</h2>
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
              <p>
                {row.sku_id} / {row.unit_id}
              </p>
            )}
            <Field
              id="price-selling"
              name="selling_price"
              label={m.selling}
              inputMode="decimal"
              pattern="(?:0|[1-9][0-9]{0,16})\.[0-9]{2}"
              required
              defaultValue={row?.selling_price}
            />
            <Field
              id="price-minimum"
              name="minimum_price"
              label={m.minimum}
              inputMode="decimal"
              pattern="(?:0|[1-9][0-9]{0,16})\.[0-9]{2}"
              required
              defaultValue={row?.minimum_price}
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
  return (
    <section className={styles.stack} key={context.scope}>
      <div className={styles.actions}>
        <Button onClick={onBack}>{m.back}</Button>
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
      </div>
      <h2>
        {list.code} — {list.name}
      </h2>
      <p>
        {list.effective_from} — {list.effective_to ?? '∞'} / {list.branch_id ?? m.global}
      </p>
      <p>
        {m.source}: {list.customer_id ? m.contract : m.standard}
      </p>
      {list.customer_id ? (
        <p>
          {m.customer}: {list.customer_id} / {m.contractRef}: {list.contract_reference}
        </p>
      ) : null}
      <Notice>{m.notice}</Notice>
      <ErrorNotice error={items.error ?? request.error} />
      {request.isSuccess ? (
        <Notice>
          {m.pending}{' '}
          <Link href={{ pathname: `/approvals/${request.data.data.id}` }}>Approval</Link>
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
      <label className="field">
        {m.reason}
        <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={1000} />
      </label>
      <div className={styles.cards}>
        {items.data?.map((row) => (
          <article className={styles.card} key={row.id}>
            <StatusBadge>
              {row.active ? (row.currently_effective ? m.active : m.scheduled) : m.draft}
            </StatusBadge>
            <dl>
              <dt>
                {m.sku} / {m.unit}
              </dt>
              <dd>
                {row.sku_id} / {row.unit_id}
              </dd>
              <dt>{m.selling}</dt>
              <dd>{row.selling_price}</dd>
              <dt>{m.minimum}</dt>
              <dd>{row.minimum_price}</dd>
              <dt>{m.from}</dt>
              <dd>
                {row.effective_from} — {row.effective_to ?? '∞'}
              </dd>
            </dl>
            <p>
              v{row.version_no} {row.approval_status ?? ''}
            </p>
            {row.supersedes_price_item_id ? (
              <p>
                {m.replacement}: {row.supersedes_price_item_id}
              </p>
            ) : null}
            {!row.active && context.can('master.price_list.update') ? (
              <div className={styles.actions}>
                <Button
                  disabled={
                    row.approval_status === 'PENDING' || row.approval_status === 'IN_REVIEW'
                  }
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
            ) : row.active ? (
              <div>
                <p>{m.history}</p>
                {context.can('master.price_list.create') ? (
                  <Button
                    onClick={() => {
                      setReplacement(true);
                      setEditing(row);
                    }}
                  >
                    {m.replacement}
                  </Button>
                ) : null}
              </div>
            ) : null}
          </article>
        ))}
      </div>
    </section>
  );
}
function Content() {
  const context = usePricing(),
    { locale } = useLocale(),
    m = messages[locale],
    [selected, setSelected] = useState<Row | null>(null),
    [editing, setEditing] = useState<Row | null | undefined>();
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
                      <p>
                        {row.code} / v{row.version_no}
                      </p>
                      <p>{row.branch_id ?? m.global}</p>
                      <p>
                        {m.source}: {row.customer_id ? m.contract : m.standard}
                      </p>
                      {row.customer_id ? (
                        <p>
                          {m.customer}: {row.customer_id} / {m.contractRef}:{' '}
                          {row.contract_reference}
                        </p>
                      ) : null}
                      <p>
                        {row.effective_from} — {row.effective_to ?? '∞'}
                      </p>
                      <div className={styles.actions}>
                        <Button onClick={() => setSelected(row)}>{m.details}</Button>
                        {context.can('master.price_list.update') ? (
                          <Button onClick={() => setEditing(row)}>{m.editList}</Button>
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
