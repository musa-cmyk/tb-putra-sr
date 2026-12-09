'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Notice, PageShell, StatusBadge } from '@tbpsr/ui';
import Link from 'next/link';
import type { Route } from 'next';
import { useMemo, useRef, useState } from 'react';
import { AppHeader } from '../components/app-header';
import { Protected } from '../components/protected';
import { useSession } from '../providers';
import { PurchaseReturnRequest } from './returns/purchase-returns';
import { PurchasingEditor } from './purchasing-editor';
import { SupplierContacts } from './supplier-contacts';
import { ApiError } from '../lib/api';
import { useLocale, type Locale } from '../lib/i18n';
import { supplierMessages } from './supplier-messages';
import {
  PurchasingNavigation,
  PurchasingMetrics,
  purchasingWorkspaces,
} from './purchasing-workspace';
import styles from './purchasing-workspace.module.css';
import {
  purchasingCommand,
  purchasingRead,
  purchasingText,
  purchasingError,
  purchasingPaths,
  purchasingPermissions,
  type PurchasingKind,
  type PurchasingRow,
} from './purchasing-api';
const routes = {
  suppliers: '/purchasing/suppliers',
  orders: '/purchasing/orders',
  receipts: '/purchasing/goods-receipts',
  invoices: '/purchasing/invoices',
} as const;
function usePurchasingContext() {
  const { accessToken, profile } = useSession();
  const companyId = profile?.session.context.company_id;
  const context = useMemo(
    () =>
      accessToken && companyId
        ? { accessToken, companyId, cacheScope: JSON.stringify(profile?.session) }
        : null,
    [accessToken, companyId, profile?.session],
  );
  return { context, profile };
}
export function PurchasingOverview() {
  const { profile } = useSession();
  const { locale } = useLocale();
  const text = supplierMessages(locale);
  const overview = text.overviewPage;
  return (
    <Protected>
      <AppHeader />
      <PageShell eyebrow={overview.eyebrow} title={overview.title}>
        <div className={styles.workspace}>
          <Notice>{overview.notice}</Notice>
          <nav className={styles.cards} aria-label={overview.title}>
            {purchasingWorkspaces
              .filter((item) => profile?.permissions.includes(item.permission))
              .map((item) => (
                <Link
                  key={item.href}
                  className="card"
                  href={item.href as Route}
                  aria-label={text.navigationTitles[item.href]}
                >
                  <strong>{text.navigationTitles[item.href]}</strong>
                  <p>{overview.descriptions[item.href]}</p>
                </Link>
              ))}
          </nav>
          {!purchasingWorkspaces.some((item) => profile?.permissions.includes(item.permission)) ? (
            <Notice>{overview.noAccess}</Notice>
          ) : null}
          <section className="card">
            <h2>{overview.workflow}</h2>
            <ol>
              <li>{overview.steps[0]}</li>
              <li>{overview.steps[1]}</li>
              <li>{overview.steps[2]}</li>
              <li>{overview.steps[3]}</li>
            </ol>
            <p>{overview.immutableNotice}</p>
          </section>
        </div>
      </PageShell>
    </Protected>
  );
}
function PurchasingListContent({ kind, queue = false }: { kind: PurchasingKind; queue?: boolean }) {
  const { context, profile } = usePurchasingContext();
  const { locale } = useLocale();
  const pageLocale = locale;
  const text = supplierMessages(pageLocale);
  const purchase = text.purchase;
  const statusLabels: Record<string, string> = purchase.statuses;
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('');
  const [cursor, setCursor] = useState<string>();
  const [previousCursors, setPreviousCursors] = useState<Array<string | undefined>>([]);
  const canRead = Boolean(profile?.permissions.includes(`${purchasingPermissions[kind]}.read`));
  const canCreate = Boolean(profile?.permissions.includes(`${purchasingPermissions[kind]}.create`));
  const [creating, setCreating] = useState(false);
  const keys = useRef(new Map<string, string>());
  const getKey = (body: unknown) => {
    const hash = JSON.stringify(body);
    if (!keys.current.has(hash)) keys.current.set(hash, crypto.randomUUID());
    return keys.current.get(hash)!;
  };
  const list = useQuery({
    queryKey: [
      'purchasing',
      context?.cacheScope,
      context?.companyId,
      kind,
      queue,
      search,
      filter,
      cursor,
    ],
    enabled: Boolean(context) && canRead,
    queryFn: () =>
      purchasingRead<{ items: PurchasingRow[]; next_cursor: string | null }>(
        context!,
        `${purchasingPaths[kind]}?${new URLSearchParams({ page_size: '25', ...(queue ? { receiving_queue: 'true' } : {}), ...(search ? { search } : {}), ...(filter ? { status: filter } : {}), ...(cursor ? { cursor } : {}) })}`,
      ),
  });
  const create = useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      purchasingCommand(context!, purchasingPaths[kind], body, getKey(body)),
    onSuccess: () => {
      keys.current.clear();
      setCreating(false);
      void list.refetch();
    },
  });
  const items = !list.isSuccess
    ? undefined
    : queue
      ? list.data.items.filter((row) => ['APPROVED', 'PARTIAL_RECEIVED'].includes(row.status ?? ''))
      : list.data.items;
  const availableStatuses =
    kind === 'orders'
      ? queue
        ? ['APPROVED', 'PARTIAL_RECEIVED']
        : [
            'DRAFT',
            'REQUESTED',
            'RETURNED',
            'APPROVED',
            'PARTIAL_RECEIVED',
            'RECEIVED',
            'CLOSED',
            'CANCELLED',
          ]
      : kind === 'receipts'
        ? ['DRAFT', 'PENDING_APPROVAL', 'POSTED', 'CANCELLED']
        : kind === 'invoices'
          ? ['DRAFT', 'PENDING_APPROVAL', 'POSTED']
          : ['DRAFT'];
  return (
    <Protected permission={`${purchasingPermissions[kind]}.read`}>
      <AppHeader />
      <PageShell
        eyebrow="Purchasing"
        title={queue ? purchase.queue : purchase.titles[kind]}
        actions={
          !queue && canCreate ? (
            <button onClick={() => setCreating(true)}>{text.create}</button>
          ) : undefined
        }
      >
        <div className={styles.workspace}>
          <PurchasingNavigation locale={pageLocale} />
          <Notice>
            {queue
              ? purchase.queueNotice
              : kind === 'invoices'
                ? text.invoice.listNotice
                : kind === 'receipts'
                  ? purchase.receiptNotice
                  : text.scopeNotice}
          </Notice>
          {items ? (
            <PurchasingMetrics
              items={[
                {
                  label: text.pageCount,
                  value: items.length,
                  hint: text.pageCountHint,
                },
                {
                  label: text.statusFilter,
                  value: filter ? (statusLabels[filter] ?? filter) : text.accessible,
                },
              ]}
            />
          ) : null}
          <form
            className={`card ${styles.toolbar}`}
            onSubmit={(event) => {
              event.preventDefault();
              setCursor(undefined);
              setPreviousCursors([]);
              void list.refetch();
            }}
          >
            <label className="field">
              {text.search}
              <input
                value={search}
                onChange={(event) => {
                  setSearch(event.target.value);
                  setCursor(undefined);
                  setPreviousCursors([]);
                }}
              />
            </label>
            {kind !== 'suppliers' ? (
              <label className="field">
                {purchase.statusLabel}
                <select
                  value={filter}
                  onChange={(event) => {
                    setFilter(event.target.value);
                    setCursor(undefined);
                    setPreviousCursors([]);
                  }}
                >
                  <option value="">{purchase.allStatuses}</option>
                  {availableStatuses.map((key) => (
                    <option key={key} value={key}>
                      {statusLabels[key]}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            <button type="submit" className="secondary">
              {text.reload}
            </button>
          </form>
          {list.isLoading ? <p role="status">{text.loading}</p> : null}
          {list.isError ? (
            <Notice kind="error">{purchasingError(list.error, pageLocale)}</Notice>
          ) : null}
          {create.isError ? (
            <Notice kind="error">{purchasingError(create.error, pageLocale)}</Notice>
          ) : null}
          {creating && context && canCreate && !queue ? (
            <section className="card">
              <h2>
                {kind === 'suppliers'
                  ? text.draftTitle
                  : kind === 'invoices'
                    ? text.invoice.draftTitle
                    : `${purchase.draft} ${purchase.titles[kind]}`}
              </h2>
              <PurchasingEditor
                kind={kind}
                context={context}
                pending={create.isPending}
                onCancel={() => setCreating(false)}
                onSubmit={(body) => create.mutate(body)}
              />
            </section>
          ) : null}
          {list.isSuccess && !items?.length ? <Notice>{text.empty}</Notice> : null}
          <ul className={styles.records}>
            {items?.map((row) => (
              <li className="card" key={row.id}>
                <Link href={`${routes[kind]}/${row.id}` as Route}>
                  {row.document_no ?? row.name ?? purchasingText(row.supplier_invoice_no ?? row.id)}
                </Link>
                <StatusBadge>
                  {statusLabels[row.status ?? ''] ??
                    (row.active === false ? text.inactive : text.active)}
                </StatusBadge>
                {row.status === 'PARTIAL_RECEIVED' ? <p>{purchase.remainingNotice}</p> : null}
              </li>
            ))}
          </ul>
          {previousCursors.length ? (
            <button
              className="secondary"
              onClick={() => {
                setCursor(previousCursors.at(-1));
                setPreviousCursors((previous) => previous.slice(0, -1));
              }}
            >
              {text.previous}
            </button>
          ) : null}
          {list.isSuccess && list.data.next_cursor ? (
            <button
              className="secondary"
              onClick={() => {
                setPreviousCursors((previous) => [...previous, cursor]);
                setCursor(list.data.next_cursor!);
              }}
            >
              {text.next}
            </button>
          ) : null}
        </div>
      </PageShell>
    </Protected>
  );
}
const purchasingLabels: Record<string, string> = {
  supplier_snapshot_json: 'Snapshot pemasok',
  supplier_no: 'Kode pemasok',
  phone: 'Telepon',
  email: 'Email',
  address_json: 'Alamat',
  tax_number: 'Nomor pajak',
  default_payment_term_days: 'Termin pembayaran (hari)',
  purchase_order_id: 'PO asal',
  purchase_order_item_id: 'Baris PO asal',
  goods_receipt_item_id: '{purchase.grLine} asal',
  sku_unit_id: 'Revisi satuan pembelian',
  warehouse_id: 'Gudang',
  branch_id: 'Cabang',
  currency_code: 'Mata uang',
  payment_term_days: 'Termin (hari)',
  subtotal: 'Subtotal',
  discount_total: 'Total diskon',
  tax_total: 'Total pajak',
  grand_total: 'Total dokumen',
  original_amount: 'Nilai invoice',
  match_status: 'Hasil matching',
  inventory_posting_id: 'Referensi pembukuan stok',
  posted_at: 'Waktu pembukuan',
  description_snapshot: 'Deskripsi snapshot',
  sku_id: 'SKU',
  qty: 'Kuantitas satuan PO',
  unit_id: 'Satuan',
  conversion_to_base: 'Faktor ke dasar',
  qty_base: 'Kuantitas dasar',
  unit_price: 'Harga satuan',
  discount_amount: 'Diskon baris',
  tax_amount: 'Pajak baris',
  line_total: 'Total baris',
  received_qty_base: 'Diterima fisik (dasar)',
  received_qty_base_cache: 'Net diterima (dasar)',
  remaining_qty_base: 'Sisa PO (dasar)',
  accepted_qty_base: 'Disetujui masuk (dasar)',
  rejected_qty_base: 'Ditolak (dasar)',
  remaining_reversible_qty: 'Sisa reversible (dasar)',
  stock_location_id: 'Lokasi stok',
  condition: 'Kondisi',
  batch_no: 'Batch',
  expiry_date: 'Kedaluwarsa',
};
function CommercialEvidence({ row, locale = 'id-ID' }: { row: PurchasingRow; locale?: Locale }) {
  const text = supplierMessages(locale);
  const purchase = text.purchase;
  const supplierFields: Record<string, string> = {
    ...text.profileFields,
    ...text.purchase.evidenceFields,
    ...text.invoice.evidenceFields,
  };
  const fields = [
    'supplier_no',
    'phone',
    'email',
    'address_json',
    'tax_number',
    'default_payment_term_days',
    'supplier_snapshot_json',
    'purchase_order_id',
    'warehouse_id',
    'branch_id',
    'currency_code',
    'payment_term_days',
    'subtotal',
    'discount_total',
    'tax_total',
    'grand_total',
    'original_amount',
    'match_status',
    'inventory_posting_id',
    'posted_at',
  ];
  return (
    <section className="card" aria-label={text.evidence}>
      <h2>{text.evidenceTitle}</h2>
      <dl>
        {fields
          .filter((field) => row[field] != null)
          .map((field) => (
            <div key={field}>
              <dt>{supplierFields[field] ?? purchasingLabels[field] ?? field}</dt>
              <dd>
                {typeof row[field] === 'object'
                  ? JSON.stringify(row[field])
                  : purchasingText(row[field])}
              </dd>
            </div>
          ))}
      </dl>
      {Array.isArray(row.match_facts_json) ? (
        <>
          <h3>{text.invoice.facts}</h3>
          <ul>
            {(row.match_facts_json as Array<Record<string, unknown>>).map((fact) => (
              <li key={purchasingText(fact.goods_receipt_item_id)}>
                {purchase.grLine} {purchasingText(fact.goods_receipt_item_id)} |{' '}
                {text.invoice.remainingBillable} {purchasingText(fact.net_receivable_qty_base)} |{' '}
                {text.invoice.priorInvoiced} {purchasingText(fact.prior_invoiced_qty_base)} |{' '}
                {text.invoice.commercialVerification}{' '}
                {fact.commercial_verified ? text.invoice.verified : text.invoice.unverified} |{' '}
                {text.invoice.variance} {purchasingText(fact.match_variance_amount)}
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {Array.isArray(row.invoice_history) ? (
        <>
          <h3>{purchase.invoiceProgress}</h3>
          <ul>
            {(row.invoice_history as PurchasingRow[]).map((invoice) => (
              <li key={invoice.id}>
                <Link href={`/purchasing/invoices/${invoice.id}` as Route}>
                  {purchasingText(invoice.supplier_invoice_no)}
                </Link>{' '}
                | {purchasingText(invoice.match_status)} | {purchasingText(invoice.original_amount)}
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </section>
  );
}
function EvidenceTable({ rows, locale = 'id-ID' }: { rows: PurchasingRow[]; locale?: Locale }) {
  const purchase = supplierMessages(locale).purchase;
  const labels: Record<string, string> = { ...purchasingLabels, ...purchase.evidenceFields };
  const fields = [
    'purchase_order_item_id',
    'goods_receipt_item_id',
    'sku_unit_id',
    'description_snapshot',
    'sku_id',
    'qty',
    'unit_id',
    'conversion_to_base',
    'qty_base',
    'unit_price',
    'discount_amount',
    'tax_amount',
    'line_total',
    'received_qty_base',
    'received_qty_base_cache',
    'remaining_qty_base',
    'accepted_qty_base',
    'rejected_qty_base',
    'remaining_reversible_qty',
    'stock_location_id',
    'condition',
    'batch_no',
    'expiry_date',
  ].filter((field) => rows.some((row) => row[field] != null));
  return (
    <div className={styles.table} role="region" aria-label={purchase.lines} tabIndex={0}>
      <table>
        <caption>{purchase.lineCaption}</caption>
        <thead>
          <tr>
            {fields.map((field) => (
              <th key={field}>{labels[field] ?? field}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id}>
              {fields.map((field) => (
                <td key={field}>{purchasingText(row[field] ?? '-')}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
function PurchasingDetailContent({ kind, id }: { kind: PurchasingKind; id: string }) {
  const { context, profile } = usePurchasingContext();
  const { locale } = useLocale();
  const pageLocale = locale;
  const text = supplierMessages(pageLocale);
  const purchase = text.purchase;
  const statusLabels: Record<string, string> = purchase.statuses;
  const client = useQueryClient();
  const canRead = Boolean(profile?.permissions.includes(`${purchasingPermissions[kind]}.read`));
  const [editing, setEditing] = useState(false);
  const [receiving, setReceiving] = useState(false);
  const [reason, setReason] = useState('');
  const [reference, setReference] = useState('');
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [keys] = useState(() => new Map<string, string>());
  const detail = useQuery({
    queryKey: ['purchase-detail', context?.cacheScope, context?.companyId, kind, id],
    enabled: Boolean(context) && canRead,
    queryFn: () => purchasingRead<PurchasingRow>(context!, `${purchasingPaths[kind]}/${id}`),
  });
  const command = useMutation({
    mutationFn: ({
      path,
      body,
      method = 'POST',
    }: {
      path: string;
      body: Record<string, unknown>;
      method?: 'POST' | 'PATCH';
    }) => {
      const fingerprint = JSON.stringify({ path, body, method });
      if (!keys.has(fingerprint)) keys.set(fingerprint, crypto.randomUUID());
      return purchasingCommand(
        context!,
        path,
        body,
        keys.get(fingerprint)!,
        typeof body.expected_version === 'number' ? body.expected_version : undefined,
        method,
      );
    },
    onSuccess: () => {
      keys.clear();
      setEditing(false);
      setReceiving(false);
      setQuantities({});
      void detail.refetch();
      void client.invalidateQueries({ queryKey: ['purchasing'], refetchType: 'all' });
    },
    onError: (error) => {
      if (
        error instanceof ApiError &&
        [
          'VERSION_CONFLICT',
          'STATE_CONFLICT',
          'FORBIDDEN',
          'SCOPE_FORBIDDEN',
          'SCOPE_VIOLATION',
        ].includes(error.code)
      ) {
        setEditing(false);
        setReceiving(false);
        setQuantities({});
        void detail.refetch();
      }
    },
  });
  const row = detail.isSuccess && canRead ? detail.data : undefined;
  const options = useQuery({
    queryKey: ['purchase-options', context?.cacheScope, row?.warehouse_id],
    enabled: Boolean(context && kind === 'receipts' && row?.warehouse_id),
    queryFn: () =>
      purchasingRead<{ reasons: PurchasingRow[] }>(
        context!,
        `/api/v1/goods-receipts/options?warehouse_id=${purchasingText(row!.warehouse_id)}`,
      ),
  });
  const can = (permission: string) => Boolean(profile?.permissions.includes(permission));
  const act = (action: string, extra: Record<string, unknown> = {}) =>
    command.mutate({
      path: `${purchasingPaths[kind]}/${id}/${action}`,
      body: { expected_version: row!.version_no, ...extra },
    });
  const canEdit =
    kind === 'suppliers'
      ? can('master.supplier.update')
      : kind === 'orders' &&
        ['DRAFT', 'RETURNED'].includes(row?.status ?? '') &&
        can('purchase.order.update');
  const receiptInitial: PurchasingRow | undefined = row
    ? {
        id: '',
        version_no: 1,
        warehouse_id: row.warehouse_id,
        supplier_id: row.supplier_id,
        purchase_order_id: row.id,
        lines: (row.lines ?? []).map((line) => ({
          id: '',
          version_no: 1,
          purchase_order_item_id: line.id,
          sku_id: line.sku_id,
          sku_unit_id: line.sku_unit_id,
          conversion_to_base: line.conversion_to_base,
          description_snapshot: line.description_snapshot,
          remaining_qty_base: line.remaining_qty_base,
        })),
      }
    : undefined;
  return (
    <Protected permission={`${purchasingPermissions[kind]}.read`}>
      <AppHeader />
      <PageShell
        eyebrow="Purchasing"
        title={row?.document_no ?? row?.name ?? purchase.titles[kind]}
      >
        <div className={styles.workspace}>
          <PurchasingNavigation locale={pageLocale} />
          <Link className="button-link secondary-link" href={routes[kind]}>
            {text.back}
          </Link>
          {detail.isLoading ? <p role="status">{text.loading}</p> : null}
          {detail.isError ? (
            <Notice kind="error">{purchasingError(detail.error, pageLocale)}</Notice>
          ) : null}
          {command.isError ? (
            <Notice kind="error">{purchasingError(command.error, pageLocale)}</Notice>
          ) : null}
          {command.isSuccess ? <Notice>{text.saved}</Notice> : null}
          <button
            className="secondary"
            disabled={command.isPending}
            onClick={() => void detail.refetch()}
          >
            {text.reloadVersion}
          </button>
          {row ? (
            <>
              <div className="card">
                <StatusBadge>
                  {(row.status === 'REQUESTED' || row.status === 'PENDING_APPROVAL') &&
                  row.approval_status === 'EXPIRED'
                    ? purchase.expired
                    : (row.status === 'REQUESTED' || row.status === 'PENDING_APPROVAL') &&
                        row.approval_status === 'CANCELLED'
                      ? purchase.approvalCancelled
                      : (statusLabels[row.status ?? ''] ??
                        (row.active === false ? text.inactive : text.active))}
                </StatusBadge>
                <p>
                  {text.version} {row.version_no}
                </p>
                {row.approval_request_id ? (
                  <p>
                    {purchase.approval}:{' '}
                    <Link href={`/approvals/${purchasingText(row.approval_request_id)}` as Route}>
                      {purchasingText(row.approval_request_id)}
                    </Link>
                  </p>
                ) : null}
                {row.reversal_condition ? (
                  <p>{statusLabels[purchasingText(row.reversal_condition)]}</p>
                ) : null}
                {row.status === 'RETURNED' ? <Notice>{purchase.returnedNotice}</Notice> : null}
                {row.status === 'REQUESTED' || row.status === 'PENDING_APPROVAL' ? (
                  <Notice>
                    {row.approval_status === 'REJECTED'
                      ? purchase.rejectedNotice
                      : row.approval_status === 'RETURNED'
                        ? purchase.approvalReturnedNotice
                        : row.approval_status === 'APPROVED'
                          ? purchase.approvedNotice
                          : row.approval_status === 'EXPIRED'
                            ? purchase.expiredNotice
                            : row.approval_status === 'CANCELLED'
                              ? purchase.cancelledNotice
                              : purchase.waitingNotice}
                  </Notice>
                ) : null}
                {kind === 'invoices' ? (
                  <Notice>
                    {row.status === 'POSTED'
                      ? text.invoice.postedNotice(purchasingText(row.remaining_amount_cache))
                      : row.match_status === 'MISMATCH' && row.status === 'DRAFT'
                        ? text.invoice.mismatchNotice
                        : text.invoice.detailNotice}
                  </Notice>
                ) : null}
              </div>
              {row ? <CommercialEvidence row={row} locale={pageLocale} /> : null}
              {row.lines ? <EvidenceTable rows={row.lines} locale={pageLocale} /> : null}
              {Array.isArray(row.receipt_policy_evidence) && row.receipt_policy_evidence.length ? (
                <section className="card">
                  <h2>{purchase.postingPolicy}</h2>
                  <p>{purchase.policySnapshot}</p>
                  <ul>
                    {(row.receipt_policy_evidence as PurchasingRow[]).map((evidence) => (
                      <li key={evidence.id}>
                        {purchase.grLine} {purchasingText(evidence.goods_receipt_item_id)} ·{' '}
                        {purchase.policy} {purchasingText(evidence.policy_id)} v
                        {purchasingText(evidence.policy_version_no)} · {purchase.batchRequired}{' '}
                        {purchasingText(evidence.batch_required)} · {purchase.expiryRequired}{' '}
                        {purchasingText(evidence.expiry_required)} · {purchase.evaluated}{' '}
                        {purchasingText(evidence.evaluated_at)}
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}
              {kind === 'suppliers' &&
              can('master.supplier_contact.read') &&
              Array.isArray(row.contacts) ? (
                <SupplierContacts
                  key={JSON.stringify(row.contacts)}
                  rows={row.contacts as PurchasingRow[]}
                  permissions={profile?.permissions ?? []}
                  pending={command.isPending}
                  onSave={(body, contact) =>
                    command.mutate({
                      path: `${purchasingPaths.suppliers}/${id}/contacts${contact ? `/${contact.id}` : ''}`,
                      body: {
                        ...body,
                        ...(contact ? { expected_version: contact.version_no } : {}),
                      },
                      method: contact ? 'PATCH' : 'POST',
                    })
                  }
                  onDeactivate={(contact) =>
                    command.mutate({
                      path: `${purchasingPaths.suppliers}/${id}/contacts/${contact.id}/deactivate`,
                      body: { expected_version: contact.version_no },
                    })
                  }
                />
              ) : null}
              {canEdit ? (
                <button disabled={command.isPending} onClick={() => setEditing(true)}>
                  {text.edit}
                </button>
              ) : null}
              {editing && context && canEdit ? (
                <PurchasingEditor
                  key={`${id}:${row.version_no}`}
                  kind={kind}
                  context={context}
                  initial={row}
                  pending={command.isPending}
                  onCancel={() => setEditing(false)}
                  onSubmit={(body) =>
                    command.mutate({
                      path: `${purchasingPaths[kind]}/${id}`,
                      method: 'PATCH',
                      body: { ...body, expected_version: row.version_no },
                    })
                  }
                />
              ) : null}
              <fieldset disabled={command.isPending}>
                <legend>{text.actions}</legend>
                {kind === 'orders' &&
                ['DRAFT', 'RETURNED'].includes(row.status ?? '') &&
                can('purchase.order.submit') ? (
                  <button onClick={() => act('submit')}>
                    {row.status === 'RETURNED' ? purchase.resubmit : purchase.submitApproval}
                  </button>
                ) : null}
                {kind === 'orders' && row.status === 'APPROVED' && can('purchase.order.send') ? (
                  <>
                    <label className="field">
                      {purchase.sendReference}
                      <input
                        value={reference}
                        onChange={(event) => setReference(event.target.value)}
                      />
                    </label>
                    <button
                      onClick={() => act('mark-sent', { reference: reference || null, note: null })}
                    >
                      {purchase.markSent}
                    </button>
                  </>
                ) : null}
                {kind === 'orders' &&
                ['APPROVED', 'PARTIAL_RECEIVED'].includes(row.status ?? '') &&
                can('purchase.receipt.create') ? (
                  <button onClick={() => setReceiving(true)}>{purchase.createReceipt}</button>
                ) : null}
                {kind === 'receipts' &&
                (row.status === 'DRAFT' ||
                  (row.status === 'PENDING_APPROVAL' && row.approval_status === 'APPROVED')) &&
                can('purchase.receipt.post') ? (
                  <button onClick={() => act('post')}>{purchase.postReceipt}</button>
                ) : null}
                {kind === 'invoices' &&
                (row.status === 'DRAFT' ||
                  (row.status === 'PENDING_APPROVAL' &&
                    ['REJECTED', 'RETURNED', 'CANCELLED', 'EXPIRED'].includes(
                      purchasingText(row.approval_status),
                    ))) &&
                can('payable.invoice.post') ? (
                  <button onClick={() => act('post')}>
                    {row.match_status === 'MISMATCH'
                      ? text.invoice.postMismatch
                      : text.invoice.post}
                  </button>
                ) : null}
                {kind === 'suppliers' &&
                row.active !== false &&
                can('master.supplier.deactivate') ? (
                  <button onClick={() => act('deactivate')}>{text.deactivate}</button>
                ) : null}
                {kind === 'orders' &&
                ((['DRAFT', 'REQUESTED', 'RETURNED', 'APPROVED'].includes(row.status ?? '') &&
                  can('purchase.order.cancel')) ||
                  (['PARTIAL_RECEIVED', 'RECEIVED'].includes(row.status ?? '') &&
                    can('purchase.order.close'))) ? (
                  <>
                    <label className="field">
                      {purchase.reasonRequired}
                      <input value={reason} onChange={(event) => setReason(event.target.value)} />
                    </label>
                    {['DRAFT', 'REQUESTED', 'RETURNED', 'APPROVED'].includes(row.status ?? '') &&
                    can('purchase.order.cancel') ? (
                      <button disabled={!reason.trim()} onClick={() => act('cancel', { reason })}>
                        {purchase.cancelPO}
                      </button>
                    ) : null}
                    {['PARTIAL_RECEIVED', 'RECEIVED'].includes(row.status ?? '') &&
                    can('purchase.order.close') ? (
                      <button disabled={!reason.trim()} onClick={() => act('close', { reason })}>
                        {purchase.closePO}
                      </button>
                    ) : null}
                  </>
                ) : null}
              </fieldset>
              {receiving &&
              context &&
              kind === 'orders' &&
              ['APPROVED', 'PARTIAL_RECEIVED'].includes(row.status ?? '') &&
              can('purchase.receipt.create') ? (
                <section className="card">
                  <h2>{purchase.receiptForPO}</h2>
                  <PurchasingEditor
                    kind="receipts"
                    context={context}
                    initial={receiptInitial!}
                    pending={command.isPending}
                    onCancel={() => setReceiving(false)}
                    onSubmit={(body) => command.mutate({ path: purchasingPaths.receipts, body })}
                  />
                </section>
              ) : null}
              {kind === 'receipts' && row.status === 'POSTED' && can('purchase.return.create') ? (
                <PurchaseReturnRequest
                  locale={pageLocale}
                  receiptId={id}
                  lines={(row.lines ?? []).map((line) => ({
                    id: line.id,
                    sku_id: purchasingText(line.sku_id),
                    accepted_qty_base: purchasingText(line.accepted_qty_base),
                    line_no: Number(line.line_no) || undefined,
                  }))}
                  reasons={(options.data?.reasons ?? []).map((reason) => ({
                    id: reason.id,
                    name: purchasingText(reason.name),
                  }))}
                />
              ) : null}
              {kind === 'receipts' && row.status === 'POSTED' && can('purchase.receipt.reverse') ? (
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    act('reverse', {
                      reason,
                      reason_code_id: reference,
                      lines: Object.entries(quantities)
                        .filter(([, quantity]) => quantity.trim())
                        .map(([goods_receipt_item_id, quantity_base]) => ({
                          goods_receipt_item_id,
                          quantity_base,
                        })),
                    });
                  }}
                >
                  <fieldset disabled={command.isPending}>
                    <legend>{purchase.partialReversal}</legend>
                    <p>{purchase.reversalNotice}</p>
                    <label className="field">
                      {purchase.reasonRequired}
                      <input
                        required
                        value={reason}
                        onChange={(event) => setReason(event.target.value)}
                      />
                    </label>
                    <label className="field">
                      {purchase.reasonCode}
                      <select
                        required
                        value={reference}
                        onChange={(event) => setReference(event.target.value)}
                      >
                        <option value="">{purchase.chooseReason}</option>
                        {options.data?.reasons.map((reason) => (
                          <option key={reason.id} value={reason.id}>
                            {reason.name}
                            {reason.requires_note ? ` | ${purchase.noteRequired}` : ''}
                            {reason.requires_attachment ? ` | ${purchase.attachmentRequired}` : ''}
                          </option>
                        ))}
                      </select>
                    </label>
                    {row.lines
                      ?.filter((line) => purchasingText(line.remaining_reversible_qty) !== '0.0000')
                      .map((line) => (
                        <label className="field" key={line.id}>
                          {purchase.reverseQty} · {purchasingText(line.sku_id)} ·{' '}
                          {purchase.remaining} {purchasingText(line.remaining_reversible_qty)}
                          <input
                            inputMode="decimal"
                            value={quantities[line.id] ?? ''}
                            onChange={(event) =>
                              setQuantities((previous) => ({
                                ...previous,
                                [line.id]: event.target.value,
                              }))
                            }
                          />
                        </label>
                      ))}
                    <button
                      type="submit"
                      disabled={!Object.values(quantities).some((value) => value.trim())}
                    >
                      {purchase.submitReversal}
                    </button>
                  </fieldset>
                </form>
              ) : null}
              {Array.isArray(row.sent_evidence) ? (
                <section className="card">
                  <h2>{purchase.sentHistory}</h2>
                  <ul>
                    {(row.sent_evidence as PurchasingRow[]).map((item) => (
                      <li key={item.id}>
                        {purchasingText(item.sent_at)} · {purchasingText(item.reference ?? '—')} ·{' '}
                        {purchasingText(item.sent_by)}
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}
              {Array.isArray(row.discrepancies) ? (
                <section className="card">
                  <h2>{purchase.discrepancy}</h2>
                  <ul>
                    {(row.discrepancies as PurchasingRow[]).map((item) => (
                      <li key={item.id}>
                        {purchasingText(item.category)} · {purchasingText(item.quantity_base)} ·{' '}
                        {purchasingText(item.evidence_reference ?? '—')}
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}
              {Array.isArray(row.receipt_history) ? (
                <section className="card">
                  <h2>{purchase.receiptHistory}</h2>
                  <ul>
                    {(row.receipt_history as PurchasingRow[]).map((item) => (
                      <li key={item.id}>
                        <Link href={`/purchasing/goods-receipts/${item.id}` as Route}>
                          {item.document_no}
                        </Link>{' '}
                        · {statusLabels[item.status ?? ''] ?? item.status}
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}
              {Array.isArray(row.reversal_history) ? (
                <section className="card">
                  <h2>{purchase.reversalHistory}</h2>
                  <ul>
                    {(row.reversal_history as PurchasingRow[]).map((item) => (
                      <li key={item.id}>
                        {item.document_no} · {statusLabels[item.status ?? ''] ?? item.status} ·{' '}
                        {purchasingText(item.approval_status ?? '—')} ·{' '}
                        {purchasingText(item.reason)}
                        {item.approval_request_id ? (
                          <Link
                            className="button-link secondary-link"
                            href={`/approvals/${purchasingText(item.approval_request_id)}` as Route}
                          >
                            {purchase.viewReversalApproval}
                          </Link>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}
            </>
          ) : null}
        </div>
      </PageShell>
    </Protected>
  );
}

export function PurchasingList(props: { kind: PurchasingKind; queue?: boolean }) {
  const { profile } = useSession();
  return <PurchasingListContent key={JSON.stringify(profile?.session)} {...props} />;
}
export function PurchasingDetail(props: { kind: PurchasingKind; id: string }) {
  const { profile } = useSession();
  return (
    <PurchasingDetailContent
      key={`${JSON.stringify(profile?.session)}:${props.kind}:${props.id}`}
      {...props}
    />
  );
}
