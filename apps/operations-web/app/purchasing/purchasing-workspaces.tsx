'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Notice, PageShell, StatusBadge } from '@tbpsr/ui';
import Link from 'next/link';
import type { Route } from 'next';
import { useMemo, useRef, useState } from 'react';
import { AppHeader } from '../components/app-header';
import { Protected } from '../components/protected';
import { useSession } from '../providers';
import { PurchasingEditor } from './purchasing-editor';
import { SupplierContacts } from './supplier-contacts';
import { ApiError } from '../lib/api';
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
const titles = {
  suppliers: 'Pemasok',
  orders: 'Purchase Order',
  receipts: 'Goods Receipt',
  invoices: 'Invoice pemasok',
};
const routes = {
  suppliers: '/purchasing/suppliers',
  orders: '/purchasing/orders',
  receipts: '/purchasing/goods-receipts',
  invoices: '/purchasing/invoices',
} as const;
const statusLabels: Record<string, string> = {
  DRAFT: 'Draft',
  REQUESTED: 'Menunggu approval',
  RETURNED: 'Dikembalikan untuk revisi',
  APPROVED: 'Disetujui',
  PARTIAL_RECEIVED: 'Diterima sebagian',
  RECEIVED: 'Diterima penuh',
  CLOSED: 'Ditutup',
  CANCELLED: 'Dibatalkan',
  PENDING_APPROVAL: 'Menunggu approval',
  POSTED: 'Posted',
  NONE: 'Belum dibalik',
  PARTIALLY_REVERSED: 'Dibalik sebagian',
  FULLY_REVERSED: 'Dibalik seluruhnya',
};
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
  return (
    <Protected>
      <AppHeader />
      <PageShell eyebrow="Operasional" title="Purchasing">
        <div className={styles.workspace}>
          <Notice>
            Approval dan posting adalah langkah terpisah. Semua status dan kuantitas berasal dari
            server.
          </Notice>
          <nav className={styles.cards} aria-label="Purchasing">
            {purchasingWorkspaces
              .filter((item) => profile?.permissions.includes(item.permission))
              .map((item) => (
                <Link
                  key={item.href}
                  className="card"
                  href={item.href as Route}
                  aria-label={item.title}
                >
                  <strong>{item.title}</strong>
                  <p>{item.description}</p>
                </Link>
              ))}
          </nav>
          {!purchasingWorkspaces.some((item) => profile?.permissions.includes(item.permission)) ? (
            <Notice>
              Tidak ada workspace Purchasing yang dapat diakses dengan permission saat ini.
            </Notice>
          ) : null}
          <section className="card">
            <h2>Alur Purchasing</h2>
            <ol>
              <li>Lengkapi pemasok dan draft PO.</li>
              <li>Ajukan PO untuk keputusan checker independen.</li>
              <li>Buat GR dari antrean PO, lalu posting sesuai policy efektif.</li>
              <li>Periksa matching invoice draft dan histori penerimaan.</li>
            </ol>
            <p>
              GR posted immutable. Koreksi memakai pembalikan tertaut; stok berubah melalui command
              Inventory kanonis.
            </p>
          </section>
        </div>
      </PageShell>
    </Protected>
  );
}
function PurchasingListContent({ kind, queue = false }: { kind: PurchasingKind; queue?: boolean }) {
  const { context, profile } = usePurchasingContext();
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
        : ['DRAFT'];
  return (
    <Protected permission={`${purchasingPermissions[kind]}.read`}>
      <AppHeader />
      <PageShell
        eyebrow="Purchasing"
        title={queue ? 'Antrean penerimaan' : titles[kind]}
        actions={
          !queue && canCreate ? (
            <button onClick={() => setCreating(true)}>Buat draft</button>
          ) : undefined
        }
      >
        <div className={styles.workspace}>
          <PurchasingNavigation />
          <Notice>
            {queue
              ? 'Hanya PO APPROVED / PARTIAL_RECEIVED. Buka PO untuk membuat draft penerimaan.'
              : kind === 'invoices'
                ? 'Invoice F4 terbatas pada DRAFT dan matching; tanpa posting AP.'
                : kind === 'receipts'
                  ? 'Draft belum mengubah stok. Posting dan pembalikan mengikuti validasi server.'
                  : 'Status, snapshot dan scope mengikuti dokumen kanonis.'}
          </Notice>
          {items ? (
            <PurchasingMetrics
              items={[
                {
                  label: 'Dokumen di halaman ini',
                  value: items.length,
                  hint: 'Bukan total seluruh perusahaan',
                },
                {
                  label: 'Filter status',
                  value: filter ? (statusLabels[filter] ?? filter) : 'Semua yang dapat diakses',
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
              Cari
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
                Status
                <select
                  value={filter}
                  onChange={(event) => {
                    setFilter(event.target.value);
                    setCursor(undefined);
                    setPreviousCursors([]);
                  }}
                >
                  <option value="">Semua status</option>
                  {availableStatuses.map((key) => (
                    <option key={key} value={key}>
                      {statusLabels[key]}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            <button type="submit" className="secondary">
              Muat ulang
            </button>
          </form>
          {list.isLoading ? <p role="status">Memuat…</p> : null}
          {list.isError ? <Notice kind="error">{purchasingError(list.error)}</Notice> : null}
          {create.isError ? <Notice kind="error">{purchasingError(create.error)}</Notice> : null}
          {creating && context && canCreate && !queue ? (
            <section className="card">
              <h2>Draft {titles[kind]}</h2>
              <PurchasingEditor
                kind={kind}
                context={context}
                pending={create.isPending}
                onCancel={() => setCreating(false)}
                onSubmit={(body) => create.mutate(body)}
              />
            </section>
          ) : null}
          {list.isSuccess && !items?.length ? (
            <Notice>Belum ada dokumen yang sesuai.</Notice>
          ) : null}
          <ul className={styles.records}>
            {items?.map((row) => (
              <li className="card" key={row.id}>
                <Link href={`${routes[kind]}/${row.id}` as Route}>
                  {row.document_no ?? row.name ?? purchasingText(row.supplier_invoice_no ?? row.id)}
                </Link>
                <StatusBadge>
                  {statusLabels[row.status ?? ''] ?? (row.active === false ? 'Nonaktif' : 'Aktif')}
                </StatusBadge>
                {row.status === 'PARTIAL_RECEIVED' ? (
                  <p>Sisa kuantitas masih terbuka untuk penerimaan.</p>
                ) : null}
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
              Halaman sebelumnya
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
              Halaman berikutnya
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
  goods_receipt_item_id: 'Baris GR asal',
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
  inventory_posting_id: 'Referensi posting stok',
  posted_at: 'Waktu posting',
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
function CommercialEvidence({ row }: { row: PurchasingRow }) {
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
    <section className="card" aria-label="Snapshot dan dampak dokumen">
      <h2>Snapshot komersial dan dampak</h2>
      <dl>
        {fields
          .filter((field) => row[field] != null)
          .map((field) => (
            <div key={field}>
              <dt>{purchasingLabels[field] ?? field}</dt>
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
          <h3>Fakta matching</h3>
          <ul>
            {(row.match_facts_json as Array<Record<string, unknown>>).map((fact) => (
              <li key={purchasingText(fact.goods_receipt_item_id)}>
                Baris GR {purchasingText(fact.goods_receipt_item_id)} | Sisa dapat ditagih{' '}
                {purchasingText(fact.net_receivable_qty_base)} | Sudah ditagih{' '}
                {purchasingText(fact.prior_invoiced_qty_base)} | Verifikasi komersial{' '}
                {fact.commercial_verified ? 'sesuai' : 'belum sesuai / konfigurasi belum lengkap'} |
                Selisih nilai {purchasingText(fact.match_variance_amount)}
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {Array.isArray(row.invoice_history) ? (
        <>
          <h3>Progress invoice</h3>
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
function EvidenceTable({ rows }: { rows: PurchasingRow[] }) {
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
    <div className={styles.table} role="region" aria-label="Baris dokumen" tabIndex={0}>
      <table>
        <caption>Baris, snapshot komersial dan rekonsiliasi kuantitas</caption>
        <thead>
          <tr>
            {fields.map((field) => (
              <th key={field}>{purchasingLabels[field] ?? field}</th>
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
      <PageShell eyebrow="Purchasing" title={row?.document_no ?? row?.name ?? titles[kind]}>
        <div className={styles.workspace}>
          <PurchasingNavigation />
          <Link href={routes[kind]}>Kembali ke daftar</Link>
          {detail.isLoading ? <p role="status">Memuat…</p> : null}
          {detail.isError ? <Notice kind="error">{purchasingError(detail.error)}</Notice> : null}
          {command.isError ? <Notice kind="error">{purchasingError(command.error)}</Notice> : null}
          {command.isSuccess ? <Notice>Tindakan tersimpan.</Notice> : null}
          <button
            className="secondary"
            disabled={command.isPending}
            onClick={() => void detail.refetch()}
          >
            Muat ulang versi terbaru
          </button>
          {row ? (
            <>
              <div className="card">
                <StatusBadge>
                  {(row.status === 'REQUESTED' || row.status === 'PENDING_APPROVAL') &&
                  row.approval_status === 'EXPIRED'
                    ? 'Diajukan — persetujuan kedaluwarsa'
                    : (row.status === 'REQUESTED' || row.status === 'PENDING_APPROVAL') &&
                        row.approval_status === 'CANCELLED'
                      ? 'Diajukan — persetujuan dibatalkan'
                      : (statusLabels[row.status ?? ''] ??
                        (row.active === false ? 'Nonaktif' : 'Aktif'))}
                </StatusBadge>
                <p>Versi {row.version_no}</p>
                {row.approval_request_id ? (
                  <p>
                    Approval:{' '}
                    <Link href={`/approvals/${purchasingText(row.approval_request_id)}` as Route}>
                      {purchasingText(row.approval_request_id)}
                    </Link>
                  </p>
                ) : null}
                {row.reversal_condition ? (
                  <p>{statusLabels[purchasingText(row.reversal_condition)]}</p>
                ) : null}
                {row.status === 'RETURNED' ? (
                  <Notice>
                    PO dapat direvisi. Kirim ulang untuk membuat snapshot approval baru.
                  </Notice>
                ) : null}
                {row.status === 'REQUESTED' || row.status === 'PENDING_APPROVAL' ? (
                  <Notice>
                    {row.approval_status === 'REJECTED'
                      ? 'Approval ditolak. Dokumen belum diaktifkan.'
                      : row.approval_status === 'RETURNED'
                        ? 'Approval dikembalikan. Dokumen belum diaktifkan.'
                        : row.approval_status === 'APPROVED'
                          ? 'Approval selesai. Penerimaan dapat diposting.'
                          : row.approval_status === 'EXPIRED'
                            ? 'Permintaan persetujuan kedaluwarsa. Dokumen belum diaktifkan.'
                            : row.approval_status === 'CANCELLED'
                              ? 'Permintaan persetujuan dibatalkan. Dokumen belum diaktifkan.'
                              : 'Menunggu keputusan checker independen.'}
                  </Notice>
                ) : null}
                {kind === 'invoices' ? (
                  <Notice>
                    Draft dan hasil matching tersedia. Posting payable menunggu layanan Finance
                    kanonis.
                  </Notice>
                ) : null}
              </div>
              {row ? <CommercialEvidence row={row} /> : null}
              {row.lines ? <EvidenceTable rows={row.lines} /> : null}
              {Array.isArray(row.receipt_policy_evidence) && row.receipt_policy_evidence.length ? (
                <section className="card">
                  <h2>Policy saat posting</h2>
                  <p>Snapshot historis; perubahan policy sekarang tidak mengubah penerimaan ini.</p>
                  <ul>
                    {(row.receipt_policy_evidence as PurchasingRow[]).map((evidence) => (
                      <li key={evidence.id}>
                        Baris GR {purchasingText(evidence.goods_receipt_item_id)} · Policy{' '}
                        {purchasingText(evidence.policy_id)} v
                        {purchasingText(evidence.policy_version_no)} · Batch wajib{' '}
                        {purchasingText(evidence.batch_required)} · Kedaluwarsa wajib{' '}
                        {purchasingText(evidence.expiry_required)} · Dievaluasi{' '}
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
                  Edit draft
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
                <legend>Tindakan dokumen</legend>
                {kind === 'orders' &&
                ['DRAFT', 'RETURNED'].includes(row.status ?? '') &&
                can('purchase.order.submit') ? (
                  <button onClick={() => act('submit')}>
                    {row.status === 'RETURNED' ? 'Kirim ulang' : 'Ajukan approval'}
                  </button>
                ) : null}
                {kind === 'orders' && row.status === 'APPROVED' && can('purchase.order.send') ? (
                  <>
                    <label className="field">
                      Referensi pengiriman
                      <input
                        value={reference}
                        onChange={(event) => setReference(event.target.value)}
                      />
                    </label>
                    <button
                      onClick={() => act('mark-sent', { reference: reference || null, note: null })}
                    >
                      Catat dikirim ke pemasok
                    </button>
                  </>
                ) : null}
                {kind === 'orders' &&
                ['APPROVED', 'PARTIAL_RECEIVED'].includes(row.status ?? '') &&
                can('purchase.receipt.create') ? (
                  <button onClick={() => setReceiving(true)}>Buat penerimaan</button>
                ) : null}
                {kind === 'receipts' &&
                (row.status === 'DRAFT' ||
                  (row.status === 'PENDING_APPROVAL' && row.approval_status === 'APPROVED')) &&
                can('purchase.receipt.post') ? (
                  <button onClick={() => act('post')}>Posting penerimaan / ajukan exception</button>
                ) : null}
                {kind === 'suppliers' &&
                row.active !== false &&
                can('master.supplier.deactivate') ? (
                  <button onClick={() => act('deactivate')}>Nonaktifkan pemasok</button>
                ) : null}
                {kind === 'orders' &&
                ((['DRAFT', 'REQUESTED', 'RETURNED', 'APPROVED'].includes(row.status ?? '') &&
                  can('purchase.order.cancel')) ||
                  (['PARTIAL_RECEIVED', 'RECEIVED'].includes(row.status ?? '') &&
                    can('purchase.order.close'))) ? (
                  <>
                    <label className="field">
                      Alasan wajib
                      <input value={reason} onChange={(event) => setReason(event.target.value)} />
                    </label>
                    {['DRAFT', 'REQUESTED', 'RETURNED', 'APPROVED'].includes(row.status ?? '') &&
                    can('purchase.order.cancel') ? (
                      <button disabled={!reason.trim()} onClick={() => act('cancel', { reason })}>
                        Batalkan PO
                      </button>
                    ) : null}
                    {['PARTIAL_RECEIVED', 'RECEIVED'].includes(row.status ?? '') &&
                    can('purchase.order.close') ? (
                      <button disabled={!reason.trim()} onClick={() => act('close', { reason })}>
                        Tutup PO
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
                  <h2>Penerimaan untuk PO ini</h2>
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
                    <legend>Ajukan pembalikan parsial</legend>
                    <p>GR asli tetap tersimpan. Stok baru berkurang setelah persetujuan checker.</p>
                    <label className="field">
                      Alasan wajib
                      <input
                        required
                        value={reason}
                        onChange={(event) => setReason(event.target.value)}
                      />
                    </label>
                    <label className="field">
                      Kode alasan Purchasing
                      <select
                        required
                        value={reference}
                        onChange={(event) => setReference(event.target.value)}
                      >
                        <option value="">Pilih alasan</option>
                        {options.data?.reasons.map((reason) => (
                          <option key={reason.id} value={reason.id}>
                            {reason.name}
                            {reason.requires_note ? ' | catatan wajib' : ''}
                            {reason.requires_attachment ? ' | lampiran terverifikasi wajib' : ''}
                          </option>
                        ))}
                      </select>
                    </label>
                    {row.lines
                      ?.filter((line) => purchasingText(line.remaining_reversible_qty) !== '0.0000')
                      .map((line) => (
                        <label className="field" key={line.id}>
                          Qty dasar dibalik · {purchasingText(line.sku_id)} · sisa{' '}
                          {purchasingText(line.remaining_reversible_qty)}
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
                      Ajukan reversal
                    </button>
                  </fieldset>
                </form>
              ) : null}
              {Array.isArray(row.sent_evidence) ? (
                <section className="card">
                  <h2>Riwayat dikirim</h2>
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
                  <h2>Discrepancy</h2>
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
                  <h2>Riwayat penerimaan</h2>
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
                  <h2>Riwayat pembalikan</h2>
                  <ul>
                    {(row.reversal_history as PurchasingRow[]).map((item) => (
                      <li key={item.id}>
                        {item.document_no} · {statusLabels[item.status ?? ''] ?? item.status} ·{' '}
                        {purchasingText(item.approval_status ?? '—')} ·{' '}
                        {purchasingText(item.reason)}
                        {item.approval_request_id ? (
                          <Link
                            href={`/approvals/${purchasingText(item.approval_request_id)}` as Route}
                          >
                            Lihat approval reversal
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
