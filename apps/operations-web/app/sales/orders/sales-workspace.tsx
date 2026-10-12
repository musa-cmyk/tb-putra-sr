'use client';
import { useState, type ReactNode } from 'react';
import Link from 'next/link';
import type { Route } from 'next';
import { useQuery } from '@tanstack/react-query';
import type { components } from '@tbpsr/api-client';
import { Button, Field, Notice, PageShell } from '@tbpsr/ui';
import { Protected } from '../../components/protected';
import { AppHeader } from '../../components/app-header';
import { useSession } from '../../providers';
import { apiRequest, ApiError } from '../../lib/api';
type Detail = components['schemas']['SalesReadDetail'];
type Listing = components['schemas']['SalesReadList'];
const labels: Record<string, string> = {
  DRAFT: 'Draf',
  RETURNED: 'Dikembalikan',
  PENDING_APPROVAL: 'Menunggu persetujuan',
  CONFIRMED: 'Dikonfirmasi',
  APPROVED: 'Disetujui',
  POSTED: 'Diposting',
  LOCKED: 'Dikunci',
  CANCELLED: 'Dibatalkan',
  VOID: 'Void',
};
function useContext() {
  const { profile, accessToken } = useSession();
  return {
    accessToken,
    companyId: profile?.session.context.company_id,
    key: JSON.stringify([profile?.session, profile?.permissions]),
  };
}
function error(value: unknown) {
  return value instanceof ApiError && value.code === 'RESOURCE_NOT_FOUND'
    ? 'Dokumen tidak tersedia dalam cakupan Anda.'
    : 'Data belum berhasil dimuat. Muat ulang untuk mencoba kembali.';
}
function Boundary({ children }: { children: ReactNode }) {
  return (
    <Protected permission="sales.order.read">
      <AppHeader />
      <PageShell eyebrow="Penjualan" title="Draf penjualan">
        <Notice>
          Fondasi baca lokal. Membuat, mengonfirmasi, membayar dan memposting penjualan belum
          tersedia. Nilai berasal dari dokumen tersimpan; integrasi uang dan persetujuan belum
          diterima.
        </Notice>
        {children}
      </PageShell>
    </Protected>
  );
}
export function SalesList() {
  const context = useContext(),
    [draftSearch, setDraftSearch] = useState(''),
    [search, setSearch] = useState(''),
    [status, setStatus] = useState(''),
    [cursor, setCursor] = useState<string | null>(null);
  const query = useQuery({
    queryKey: ['sales-read-list', context.key, search, status, cursor],
    enabled: Boolean(context.accessToken && context.companyId),
    queryFn: async () => {
      const params = new URLSearchParams({ page_size: '25' });
      if (search) params.set('search', search);
      if (status) params.set('status', status);
      if (cursor) params.set('cursor', cursor);
      return (
        await apiRequest<Listing>('/api/v1/sales-orders?' + params.toString(), {
          ...(context.accessToken ? { accessToken: context.accessToken } : {}),
          ...(context.companyId ? { companyId: context.companyId } : {}),
        })
      ).data;
    },
  });
  return (
    <Boundary>
      <section className="card">
        <h2>Dokumen penjualan</h2>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            setSearch(draftSearch.trim());
            setCursor(null);
          }}
        >
          <Field
            id="sales-search"
            label="Cari nomor atau pelanggan"
            maxLength={160}
            value={draftSearch}
            onChange={(event) => setDraftSearch(event.target.value)}
          />
          <label htmlFor="sales-status">Status</label>
          <select
            id="sales-status"
            value={status}
            onChange={(event) => {
              setStatus(event.target.value);
              setCursor(null);
            }}
          >
            <option value="">Semua status</option>
            {Object.entries(labels).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
          <Button type="submit">Cari</Button>
        </form>
        <Button
          className="secondary"
          disabled={query.isFetching}
          onClick={() => {
            void query.refetch();
          }}
        >
          Muat ulang
        </Button>
        {query.isPending && <p role="status">Memuat dokumen...</p>}
        {query.isError && <Notice kind="error">{error(query.error)}</Notice>}
        {query.data && !query.data.items.length && (
          <p role="status">Tidak ada dokumen yang cocok dalam cakupan Anda.</p>
        )}
        {query.data?.items.length ? (
          <div
            role="region"
            aria-label="Daftar penjualan dapat digeser"
            tabIndex={0}
            style={{ overflowX: 'auto' }}
          >
            <table aria-label="Daftar penjualan">
              <thead>
                <tr>
                  <th>Nomor</th>
                  <th>Pelanggan</th>
                  <th>Cabang</th>
                  <th>Status</th>
                  <th>Total tersimpan</th>
                </tr>
              </thead>
              <tbody>
                {query.data.items.map((row) => (
                  <tr key={row.id}>
                    <td>
                      <Link href={('/sales/orders/' + row.id) as Route}>{row.document_no}</Link>
                    </td>
                    <td>{row.customer_name ?? 'Pelanggan umum'}</td>
                    <td>{row.branch_name}</td>
                    <td>{labels[row.status]}</td>
                    <td>
                      {row.currency_code} {row.grand_total}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
        <div className="page-actions">
          {cursor && <Button onClick={() => setCursor(null)}>Kembali ke awal</Button>}
          {query.data?.next_cursor && (
            <Button onClick={() => setCursor(query.data.next_cursor)}>Dokumen berikutnya</Button>
          )}
        </div>
      </section>
    </Boundary>
  );
}
export function SalesDetail({ id }: { id: string }) {
  const context = useContext();
  const query = useQuery({
    queryKey: ['sales-read-detail', context.key, id],
    enabled: Boolean(context.accessToken && context.companyId),
    queryFn: async () =>
      (
        await apiRequest<Detail>('/api/v1/sales-orders/' + encodeURIComponent(id), {
          ...(context.accessToken ? { accessToken: context.accessToken } : {}),
          ...(context.companyId ? { companyId: context.companyId } : {}),
        })
      ).data,
  });
  const data = query.data;
  return (
    <Boundary>
      <p>
        <Link href={{ pathname: '/sales/orders' }}>Kembali ke daftar</Link>
      </p>
      <Button
        className="secondary"
        disabled={query.isFetching}
        onClick={() => {
          void query.refetch();
        }}
      >
        Muat ulang
      </Button>
      {query.isPending && <p role="status">Memuat dokumen...</p>}
      {query.isError && <Notice kind="error">{error(query.error)}</Notice>}
      {data && (
        <section className="card">
          <h2>{data.document_no}</h2>
          <p>
            Status: {labels[data.status]} · Versi {data.version_no}
          </p>
          <p>Cabang: {data.branch_name}</p>
          <p>Pelanggan: {data.customer_name ?? 'Pelanggan umum'}</p>
          <p>Penyerahan: {data.fulfillment_type === 'PICKUP' ? 'Ambil sendiri' : 'Dikirim'}</p>
          <p>Waktu dokumen: {data.order_at}</p>
          <div
            role="region"
            aria-label="Baris penjualan dapat digeser"
            tabIndex={0}
            style={{ overflowX: 'auto' }}
          >
            <table aria-label="Baris penjualan">
              <thead>
                <tr>
                  <th>Produk / SKU</th>
                  <th>Lokasi</th>
                  <th>Kuantitas</th>
                  <th>Harga tersimpan</th>
                  <th>Total baris</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((row) => (
                  <tr key={row.id}>
                    <td>
                      {row.product_name} / {row.sku}
                    </td>
                    <td>{row.location_name}</td>
                    <td>
                      {row.qty} {row.unit_code}
                    </td>
                    <td>{row.selling_price}</td>
                    <td>{row.line_total}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p>
            Total tersimpan: {data.currency_code} {data.grand_total}
          </p>
          <Notice>
            Ringkasan pembayaran, delivery dan persetujuan belum terintegrasi. Tidak ada perintah
            transaksi yang diaktifkan pada tahap baca ini.
          </Notice>
        </section>
      )}
    </Boundary>
  );
}
