'use client';

import { useQuery } from '@tanstack/react-query';
import { Notice, PageShell, StatusBadge } from '@tbpsr/ui';
import Link from 'next/link';
import type { Route } from 'next';
import { useMemo, useState, type FormEvent } from 'react';
import { useLocale } from '../lib/i18n';
import { Quantity } from '../components/quantity';
import { useSession } from '../providers';
import {
  listInventoryReconciliation,
  listInventorySummary,
  listStockReservations,
  type InventoryContext,
  type StockReservation,
} from './inventory-api';
import { useInventoryErrorMessage } from './inventory-errors';

export function useWorkspaceText() {
  const { locale } = useLocale();
  const id = {
    overview: 'Ringkasan persediaan',
    reservations: 'Stok dicadangkan',
    reconciliation: 'Rekonsiliasi dokumen',
    loading: 'Memuat persediaan…',
    empty: 'Tidak ada bukti untuk akses atau filter ini.',
    failure: 'Persediaan tidak dapat dimuat.',
    retry: 'Coba lagi',
    search: 'Cari SKU atau dokumen',
    warehouse: 'ID gudang',
    sku: 'SKU',
    location: 'Lokasi',
    document: 'Dokumen sumber',
    reserved: 'Dicadangkan (satuan dasar)',
    consumed: 'Dikonsumsi',
    remaining: 'Cadangan aktif tersisa',
    status: 'Status',
    all: 'Semua status',
    apply: 'Terapkan filter',
    previous: 'Sebelumnya',
    next: 'Berikutnya',
    asOf: 'Data per',
    current: 'Terkini',
    stale: 'Data mungkin tidak terkini',
    onHand: 'Stok fisik',
    available: 'Tersedia',
    transit: 'Dalam perjalanan',
    anomaly: 'Peringatan: stok negatif',
    discrepancy: 'Selisih belum selesai',
    stock: 'Stok per lokasi',
    ledger: 'Buku stok',
    adjustments: 'Penyesuaian',
    opname: 'Opname',
    transfers: 'Transfer',
    custody:
      'Stok yang sedang dikirim antar gudang tidak dihitung di gudang asal maupun tujuan. Stok dicadangkan mengurangi stok tersedia, bukan stok fisik.',
    mutation:
      'Stok yang dicadangkan untuk transfer berubah lewat persetujuan, pengiriman, atau pembatalan yang diizinkan. Cadangan penjualan dibuat saat pengiriman dikonfirmasi dan dilepas bila pesanan dibatalkan.',
    freshness:
      'Saldo ini hanya informasi. Sistem memeriksa ulang stok saat tindakan dijalankan; muat ulang setelah pembukuan.',
  } as const;
  const en: Record<keyof typeof id, string> = {
    overview: 'Inventory overview',
    reservations: 'Stock reservations',
    reconciliation: 'Document reconciliation',
    loading: 'Loading inventory…',
    empty: 'No evidence in this scope or filter.',
    failure: 'Inventory could not be loaded.',
    retry: 'Retry',
    search: 'Search SKU or document',
    warehouse: 'Warehouse ID',
    sku: 'SKU',
    location: 'Location',
    document: 'Source document',
    reserved: 'Reserved (base UOM)',
    consumed: 'Consumed',
    remaining: 'Active reservation remaining',
    status: 'Status',
    all: 'All statuses',
    apply: 'Apply filters',
    previous: 'Previous',
    next: 'Next',
    asOf: 'Data as of',
    current: 'Current',
    stale: 'Data may be stale',
    onHand: 'On hand',
    available: 'Available',
    transit: 'In transit',
    anomaly: 'Warning: negative stock',
    discrepancy: 'Unresolved discrepancies',
    stock: 'Stock by location',
    ledger: 'Stock ledger',
    adjustments: 'Adjustments',
    opname: 'Opname',
    transfers: 'Transfers',
    custody:
      'In-transit/custody stock is unavailable at source and destination. Reserved reduces available, never on hand.',
    mutation:
      'Transfer reservations change through approval, dispatch or permitted cancellation. Sales reservations are created on delivery confirmation and released by the order cancellation command.',
    freshness:
      'Balances are informational. The server validates stock again on commands; reload after posting.',
  };
  return (key: keyof typeof id) => (locale === 'id-ID' ? id : en)[key];
}

function useInventoryContext() {
  const { profile, accessToken } = useSession();
  const companyId = profile?.session.context.company_id;
  const context = useMemo<InventoryContext | null>(
    () => (accessToken && companyId ? { accessToken, companyId } : null),
    [accessToken, companyId],
  );
  return { profile, companyId, context };
}

function Pagination({
  next,
  previous,
  onNext,
  onPrevious,
}: {
  next: boolean;
  previous: boolean;
  onNext: () => void;
  onPrevious: () => void;
}) {
  const t = useWorkspaceText();
  return (
    <nav className="inventory-pagination" aria-label={t('next')}>
      <button type="button" className="secondary" disabled={!previous} onClick={onPrevious}>
        {t('previous')}
      </button>
      <button type="button" className="secondary" disabled={!next} onClick={onNext}>
        {t('next')}
      </button>
    </nav>
  );
}

function usePagination() {
  const [cursor, setCursor] = useState<string>();
  const [history, setHistory] = useState<string[]>([]);
  return {
    cursor,
    previous: Boolean(history.length),
    reset: () => {
      setCursor(undefined);
      setHistory([]);
    },
    next: (value?: string | null) => {
      if (value) {
        setHistory([...history, cursor ?? '']);
        setCursor(value);
      }
    },
    back: () => {
      setCursor(history.at(-1) || undefined);
      setHistory(history.slice(0, -1));
    },
  };
}

export function InventoryOverviewContent() {
  const { profile, context, companyId } = useInventoryContext();
  const t = useWorkspaceText();
  const message = useInventoryErrorMessage();
  const { formatDateTime } = useLocale();
  const pages = usePagination();
  const evidencePages = usePagination();
  const [draft, setDraft] = useState({ search: '', warehouseId: '' });
  const [filters, setFilters] = useState(draft);
  const summary = useQuery({
    queryKey: ['inventory-summary', companyId, filters, pages.cursor],
    enabled: Boolean(context),
    queryFn: () =>
      listInventorySummary(context!, {
        ...filters,
        ...(pages.cursor ? { cursor: pages.cursor } : {}),
        includeZero: true,
      }),
  });
  const canReadEvidence = profile?.permissions.includes('inventory.ledger.read');
  const evidence = useQuery({
    queryKey: ['inventory-reconciliation', companyId, evidencePages.cursor],
    enabled: Boolean(context && canReadEvidence),
    queryFn: () => listInventoryReconciliation(context!, evidencePages.cursor),
  });
  const navigation = [
    ['inventory.balance.read', '/inventory/stock', 'stock'],
    ['inventory.ledger.read', '/inventory/ledger', 'ledger'],
    ['inventory.reservation.read', '/inventory/reservations', 'reservations'],
    ['inventory.adjustment.read', '/inventory/adjustments', 'adjustments'],
    ['inventory.opname.read', '/inventory/opname', 'opname'],
    ['transfer.read', '/inventory/transfers', 'transfers'],
  ] as const;
  return (
    <PageShell eyebrow="F2-A / INV-01" title={t('overview')}>
      <nav className="page-actions" aria-label={t('overview')}>
        {navigation
          .filter(([permission]) => profile?.permissions.includes(permission))
          .map(([, href, label]) => (
            <Link className="button-link secondary" key={href} href={href as Route}>
              {t(label)}
            </Link>
          ))}
      </nav>
      <Notice>{t('custody')}</Notice>
      <p>{t('freshness')}</p>
      <form
        className="card inventory-filters"
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          setFilters({ search: draft.search.trim(), warehouseId: draft.warehouseId.trim() });
          pages.reset();
        }}
      >
        <div className="grid">
          <label className="field">
            {t('search')}
            <input
              value={draft.search}
              onChange={(e) => setDraft({ ...draft, search: e.target.value })}
            />
          </label>
          <label className="field">
            {t('warehouse')}
            <input
              value={draft.warehouseId}
              onChange={(e) => setDraft({ ...draft, warehouseId: e.target.value })}
            />
          </label>
        </div>
        <button type="submit">{t('apply')}</button>
      </form>
      {summary.isLoading ? <p role="status">{t('loading')}</p> : null}
      {summary.isError ? (
        <Notice kind="error">
          {message(summary.error, t('failure'))}{' '}
          <button onClick={() => void summary.refetch()}>{t('retry')}</button>
        </Notice>
      ) : null}
      {summary.isSuccess ? (
        <>
          <p>
            {t('asOf')} {formatDateTime(summary.data.dataAsOf, 'medium')} ·{' '}
            {summary.data.freshnessStatus === 'CURRENT' ? t('current') : t('stale')}
          </p>
          {summary.data.items.length === 0 ? (
            <Notice>{t('empty')}</Notice>
          ) : (
            <ul className="adjustment-list">
              {summary.data.items.map((item) => (
                <li
                  className="card"
                  key={`${item.sku_id}:${item.warehouse_id ?? item.location_type}`}
                >
                  <h2>
                    {item.sku} — {item.product_name}
                  </h2>
                  <p>
                    {item.warehouse_name ?? item.location_type} · {item.base_unit_code}
                  </p>
                  <dl className="adjustment-metadata">
                    <div>
                      <dt>{t('onHand')}</dt>
                      <dd>
                        <Quantity value={item.on_hand} />
                      </dd>
                    </div>
                    <div>
                      <dt>{t('reserved')}</dt>
                      <dd>
                        <Quantity value={item.reserved} />
                      </dd>
                    </div>
                    <div>
                      <dt>{t('available')}</dt>
                      <dd>
                        {item.location_type === 'WAREHOUSE' ? (
                          <Quantity value={item.available} />
                        ) : (
                          '—'
                        )}
                      </dd>
                    </div>
                    <div>
                      <dt>{t('transit')}</dt>
                      <dd>
                        <Quantity value={item.in_transit} />
                      </dd>
                    </div>
                    <div>
                      <dt>{t('discrepancy')}</dt>
                      <dd>{item.open_discrepancy_count}</dd>
                    </div>
                  </dl>
                  {item.negative_stock_anomaly ? (
                    <Notice kind="error">{t('anomaly')}</Notice>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
          <Pagination
            next={Boolean(summary.data.nextCursor)}
            previous={pages.previous}
            onNext={() => pages.next(summary.data.nextCursor)}
            onPrevious={pages.back}
          />
        </>
      ) : null}
      {canReadEvidence ? (
        <section className="card">
          <h2>{t('reconciliation')}</h2>
          {evidence.isLoading ? <p role="status">{t('loading')}</p> : null}
          {evidence.isError ? (
            <Notice kind="error">
              {message(evidence.error, t('failure'))}
              <button onClick={() => void evidence.refetch()}>{t('retry')}</button>
            </Notice>
          ) : null}
          {evidence.isSuccess ? (
            <>
              {evidence.data.items.length === 0 ? (
                <Notice>{t('empty')}</Notice>
              ) : (
                <ul className="adjustment-list">
                  {evidence.data.items.map((item) => (
                    <li key={`${item.source_type}:${item.source_id}`}>
                      <strong>{item.document_no}</strong>{' '}
                      <StatusBadge>
                        {item.workflow_status} / {item.reconciliation_status}
                      </StatusBadge>
                      <p>
                        {item.source_type} · {formatDateTime(item.updated_at, 'medium')}
                      </p>
                      <p className="mono">{item.posting_ids.join(', ')}</p>
                    </li>
                  ))}
                </ul>
              )}
              <Pagination
                next={Boolean(evidence.data.nextCursor)}
                previous={evidencePages.previous}
                onNext={() => evidencePages.next(evidence.data.nextCursor)}
                onPrevious={evidencePages.back}
              />
            </>
          ) : null}
        </section>
      ) : null}
    </PageShell>
  );
}

export function StockReservationsContent() {
  const { context, companyId, profile } = useInventoryContext();
  const t = useWorkspaceText();
  const message = useInventoryErrorMessage();
  const { formatDateTime } = useLocale();
  const pages = usePagination();
  const [draft, setDraft] = useState({
    search: '',
    warehouseId: '',
    status: '' as StockReservation['status'] | '',
  });
  const [filters, setFilters] = useState(draft);
  const reservations = useQuery({
    queryKey: ['stock-reservations', companyId, filters, pages.cursor],
    enabled: Boolean(context),
    queryFn: () =>
      listStockReservations(context!, {
        search: filters.search,
        warehouseId: filters.warehouseId,
        ...(filters.status ? { status: filters.status } : {}),
        ...(pages.cursor ? { cursor: pages.cursor } : {}),
      }),
  });
  return (
    <PageShell eyebrow="F2-A / INV-03" title={t('reservations')}>
      <Notice>{t('mutation')}</Notice>
      <form
        className="card inventory-filters"
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          setFilters({
            ...draft,
            search: draft.search.trim(),
            warehouseId: draft.warehouseId.trim(),
          });
          pages.reset();
        }}
      >
        <div className="grid">
          <label className="field">
            {t('search')}
            <input
              value={draft.search}
              onChange={(e) => setDraft({ ...draft, search: e.target.value })}
            />
          </label>
          <label className="field">
            {t('warehouse')}
            <input
              value={draft.warehouseId}
              onChange={(e) => setDraft({ ...draft, warehouseId: e.target.value })}
            />
          </label>
          <label className="field">
            {t('status')}
            <select
              value={draft.status}
              onChange={(e) =>
                setDraft({ ...draft, status: e.target.value as typeof draft.status })
              }
            >
              <option value="">{t('all')}</option>
              {(['ACTIVE', 'PARTIAL', 'CONSUMED', 'RELEASED', 'CANCELLED'] as const).map(
                (status) => (
                  <option key={status}>{status}</option>
                ),
              )}
            </select>
          </label>
        </div>
        <button type="submit">{t('apply')}</button>
      </form>
      {reservations.isLoading ? <p role="status">{t('loading')}</p> : null}
      {reservations.isError ? (
        <Notice kind="error">
          {message(reservations.error, t('failure'))}
          <button onClick={() => void reservations.refetch()}>{t('retry')}</button>
        </Notice>
      ) : null}
      {reservations.isSuccess ? (
        <>
          <p>
            {t('asOf')} {formatDateTime(reservations.data.dataAsOf, 'medium')} ·{' '}
            {reservations.data.freshnessStatus === 'CURRENT' ? t('current') : t('stale')}
          </p>
          {reservations.data.items.length === 0 ? (
            <Notice>{t('empty')}</Notice>
          ) : (
            <ul className="adjustment-list">
              {reservations.data.items.map((item) => (
                <li className="card" key={item.id}>
                  <h2>
                    {item.sku} · {item.base_unit_code}
                  </h2>
                  <StatusBadge>{item.status}</StatusBadge>
                  <p>
                    {item.source_type === 'SALES_ORDER' ? 'Pesanan penjualan' : 'Transfer gudang'}
                  </p>
                  <dl className="adjustment-metadata">
                    <div>
                      <dt>{t('location')}</dt>
                      <dd>{item.location_code}</dd>
                    </div>
                    <div>
                      <dt>{t('reserved')}</dt>
                      <dd>
                        <Quantity value={item.quantity_reserved_base} />
                      </dd>
                    </div>
                    <div>
                      <dt>{t('consumed')}</dt>
                      <dd>
                        <Quantity value={item.quantity_consumed_base} />
                      </dd>
                    </div>
                    <div>
                      <dt>{t('remaining')}</dt>
                      <dd>
                        <Quantity value={item.quantity_remaining_base} />
                      </dd>
                    </div>
                    <div>
                      <dt>{t('document')}</dt>
                      <dd>
                        {item.stock_transfer_id &&
                        profile?.permissions.includes('transfer.read') ? (
                          <Link href={`/inventory/transfers/${item.stock_transfer_id}`}>
                            {item.document_no}
                          </Link>
                        ) : item.sales_order_id &&
                          profile?.permissions.includes('sales.order.read') ? (
                          <Link href={`/sales/orders/${item.sales_order_id}`}>
                            {item.document_no}
                          </Link>
                        ) : (
                          item.document_no
                        )}
                      </dd>
                    </div>
                    <div>
                      <dt>{t('asOf')}</dt>
                      <dd>
                        {formatDateTime(item.updated_at, 'medium')} · v{item.version_no}
                      </dd>
                    </div>
                  </dl>
                </li>
              ))}
            </ul>
          )}
          <Pagination
            next={Boolean(reservations.data.nextCursor)}
            previous={pages.previous}
            onNext={() => pages.next(reservations.data.nextCursor)}
            onPrevious={pages.back}
          />
        </>
      ) : null}
    </PageShell>
  );
}
