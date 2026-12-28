'use client';

import { useQuery } from '@tanstack/react-query';
import { Notice, PageShell, StatusBadge } from '@tbpsr/ui';
import Link from 'next/link';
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
import { DocumentNumber, HeaderActions, IconButton, PageHelp } from '../components/tidy';
import { WarehouseSelect } from './stock-lookup';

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
    warehouse: 'Gudang',
    otherPlace: 'Tempat lain',
    matched: 'Cocok',
    waiting: 'Menunggu',
    notMatched: 'Belum cocok',
    reservation_ACTIVE: 'Aktif',
    reservation_PARTIAL: 'Sebagian keluar',
    reservation_CONSUMED: 'Sudah keluar',
    reservation_RELEASED: 'Dilepas',
    reservation_CANCELLED: 'Dibatalkan',
    reservation_EXPIRED: 'Kedaluwarsa',
    sku: 'SKU',
    location: 'Lokasi',
    document: 'Dokumen sumber',
    reserved: 'Dicadangkan',
    consumed: 'Sudah keluar',
    remaining: 'Sisa cadangan',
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
    discrepancy: 'Selisih',
    goods: 'Barang',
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
    warehouse: 'Warehouse',
    otherPlace: 'Other place',
    matched: 'Matched',
    waiting: 'Waiting',
    notMatched: 'Not matched',
    reservation_ACTIVE: 'Active',
    reservation_PARTIAL: 'Partly out',
    reservation_CONSUMED: 'Out',
    reservation_RELEASED: 'Released',
    reservation_CANCELLED: 'Cancelled',
    reservation_EXPIRED: 'Expired',
    sku: 'SKU',
    location: 'Location',
    document: 'Source document',
    reserved: 'Reserved',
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
    discrepancy: 'Differences',
    goods: 'Goods',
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
  label,
  next,
  previous,
  onNext,
  onPrevious,
}: {
  label: string;
  next: boolean;
  previous: boolean;
  onNext: () => void;
  onPrevious: () => void;
}) {
  const t = useWorkspaceText();
  return (
    <nav className="inventory-pagination" aria-label={label}>
      <IconButton icon="back" label={t('previous')} disabled={!previous} onClick={onPrevious} />
      <IconButton icon="next" label={t('next')} disabled={!next} onClick={onNext} />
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
  return (
    <PageShell eyebrow="F2-A / INV-01" title={t('overview')}>
      <PageHelp>{`${t('custody')} ${t('freshness')}`}</PageHelp>
      <HeaderActions>
        <Link className="button-link secondary-link" href="/inventory/stock">
          {t('stock')}
        </Link>
      </HeaderActions>
      <form
        className="card inventory-filters filter-form"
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
          <WarehouseSelect
            any
            label={t('warehouse')}
            value={draft.warehouseId}
            onChange={(warehouseId) => setDraft((current) => ({ ...current, warehouseId }))}
          />
        </div>
        <div className="filter-actions">
          <IconButton icon="search" tone="primary" label={t('apply')} type="submit" />
        </div>
      </form>
      {summary.isLoading ? (
        <p role="status" className="loading-text">
          {t('loading')}
        </p>
      ) : null}
      {summary.isError ? (
        <Notice kind="error">
          {message(summary.error, t('failure'))}{' '}
          <button onClick={() => void summary.refetch()}>{t('retry')}</button>
        </Notice>
      ) : null}
      {summary.isSuccess ? (
        <>
          <p className="as-of">
            {t('asOf')} {formatDateTime(summary.data.dataAsOf, 'medium')} ·{' '}
            {summary.data.freshnessStatus === 'CURRENT' ? t('current') : t('stale')}
          </p>
          {summary.data.items.length === 0 ? (
            <Notice>{t('empty')}</Notice>
          ) : (
            <div className="table-wrap" tabIndex={0}>
              <table aria-label={t('overview')}>
                <thead>
                  <tr>
                    <th scope="col">{t('goods')}</th>
                    <th scope="col">{t('warehouse')}</th>
                    <th scope="col" className="num">
                      {t('onHand')}
                    </th>
                    <th scope="col" className="num">
                      {t('reserved')}
                    </th>
                    <th scope="col" className="num">
                      {t('available')}
                    </th>
                    <th scope="col" className="num">
                      {t('transit')}
                    </th>
                    <th scope="col" className="num">
                      {t('discrepancy')}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {summary.data.items.map((item) => (
                    <tr key={`${item.sku_id}:${item.warehouse_id ?? item.location_type}`}>
                      <td>
                        <strong>{item.product_name}</strong>
                        <span className="inventory-secondary">
                          {item.sku} · {item.base_unit_code}
                        </span>
                        {item.negative_stock_anomaly ? (
                          <span className="stock-anomaly" role="status">
                            {t('anomaly')}
                          </span>
                        ) : null}
                      </td>
                      <td>
                        {item.warehouse_name ??
                          t(item.location_type === 'IN_TRANSIT' ? 'transit' : 'otherPlace')}
                      </td>
                      <td className="num">
                        <Quantity value={item.on_hand} />
                      </td>
                      <td className="num">
                        <Quantity value={item.reserved} />
                      </td>
                      <td className="num">
                        {item.location_type === 'WAREHOUSE' ? (
                          <Quantity value={item.available} />
                        ) : (
                          '—'
                        )}
                      </td>
                      <td className="num">
                        <Quantity value={item.in_transit} />
                      </td>
                      <td className="num">{item.open_discrepancy_count}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <Pagination
            label={t('overview')}
            next={Boolean(summary.data.nextCursor)}
            previous={pages.previous}
            onNext={() => pages.next(summary.data.nextCursor)}
            onPrevious={pages.back}
          />
        </>
      ) : null}
      {canReadEvidence ? (
        <section className="card stack">
          <h2>{t('reconciliation')}</h2>
          {evidence.isLoading ? (
            <p role="status" className="loading-text">
              {t('loading')}
            </p>
          ) : null}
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
                <ul className="row-list">
                  {evidence.data.items.map((item) => (
                    <li key={`${item.source_type}:${item.source_id}`}>
                      <div className="row-title">
                        <strong>
                          <DocumentNumber value={item.document_no} />
                        </strong>
                        <StatusBadge status={item.reconciliation_status}>
                          {t(
                            item.reconciliation_status === 'RECONCILED'
                              ? 'matched'
                              : item.reconciliation_status === 'PENDING'
                                ? 'waiting'
                                : 'notMatched',
                          )}
                        </StatusBadge>
                      </div>
                      <span className="muted">{formatDateTime(item.updated_at, 'medium')}</span>
                    </li>
                  ))}
                </ul>
              )}
              <Pagination
                label={t('reconciliation')}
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
    <PageShell eyebrow="F2-A / INV-03" title={t('reservations')} help={t('mutation')}>
      <form
        className="card inventory-filters filter-form"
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
          <WarehouseSelect
            any
            label={t('warehouse')}
            value={draft.warehouseId}
            onChange={(warehouseId) => setDraft((current) => ({ ...current, warehouseId }))}
          />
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
                  <option key={status} value={status}>
                    {t(`reservation_${status}`)}
                  </option>
                ),
              )}
            </select>
          </label>
        </div>
        <div className="filter-actions">
          <IconButton icon="search" tone="primary" label={t('apply')} type="submit" />
        </div>
      </form>
      {reservations.isLoading ? (
        <p role="status" className="loading-text">
          {t('loading')}
        </p>
      ) : null}
      {reservations.isError ? (
        <Notice kind="error">
          {message(reservations.error, t('failure'))}
          <button onClick={() => void reservations.refetch()}>{t('retry')}</button>
        </Notice>
      ) : null}
      {reservations.isSuccess ? (
        <>
          <p className="as-of">
            {t('asOf')} {formatDateTime(reservations.data.dataAsOf, 'medium')} ·{' '}
            {reservations.data.freshnessStatus === 'CURRENT' ? t('current') : t('stale')}
          </p>
          {reservations.data.items.length === 0 ? (
            <Notice>{t('empty')}</Notice>
          ) : (
            <div className="table-wrap" tabIndex={0}>
              <table aria-label={t('reservations')}>
                <thead>
                  <tr>
                    <th scope="col">{t('sku')}</th>
                    <th scope="col">{t('document')}</th>
                    <th scope="col">{t('status')}</th>
                    <th scope="col">{t('location')}</th>
                    <th scope="col" className="num">
                      {t('reserved')}
                    </th>
                    <th scope="col" className="num">
                      {t('consumed')}
                    </th>
                    <th scope="col" className="num">
                      {t('remaining')}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {reservations.data.items.map((item) => (
                    <tr key={item.id}>
                      <td>
                        {item.sku} · {item.base_unit_code}
                      </td>
                      <td className="nowrap">
                        {item.stock_transfer_id &&
                        profile?.permissions.includes('transfer.read') ? (
                          <Link href={`/inventory/transfers/${item.stock_transfer_id}`}>
                            <DocumentNumber value={item.document_no} />
                          </Link>
                        ) : item.sales_order_id &&
                          profile?.permissions.includes('sales.order.read') ? (
                          <Link href={`/sales/orders/${item.sales_order_id}`}>
                            <DocumentNumber value={item.document_no} />
                          </Link>
                        ) : (
                          <DocumentNumber value={item.document_no} />
                        )}
                      </td>
                      <td>
                        <StatusBadge status={item.status}>
                          {t(`reservation_${item.status}`)}
                        </StatusBadge>
                      </td>
                      <td>{item.location_code}</td>
                      <td className="num">
                        <Quantity value={item.quantity_reserved_base} />
                      </td>
                      <td className="num">
                        <Quantity value={item.quantity_consumed_base} />
                      </td>
                      <td className="num">
                        <Quantity value={item.quantity_remaining_base} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <Pagination
            label={t('reservations')}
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
