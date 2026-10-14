'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Notice, PageShell } from '@tbpsr/ui';
import { Protected } from '../components/protected';
import { AppHeader } from '../components/app-header';
import { useSession, type SessionProfile } from '../providers';
import { SalesDraftWorkspace, type DraftReceipt, type DraftPort } from './draft-workspace';
import {
  cartContextSchema,
  cartOptionSchema,
  type CartContext,
  type CartOption,
} from './cart-state';
import { apiRequest, ApiError } from '../lib/api';
import type { PosContextControl, RegisterPosContextControl } from './pos-context-control';

// Guard tampilan memakai proyeksi sesi existing. Otoritas perintah tetap di server.
export function hasPosContext(profile: SessionProfile | null): boolean {
  const context = profile?.session.context;
  if (!profile || !context?.branch_id || !context.warehouse_id || !context.counter_id) return false;
  const path = [
    ['COMPANY', context.company_id],
    ['BRANCH', context.branch_id],
    ['WAREHOUSE', context.warehouse_id],
    ['COUNTER', context.counter_id],
  ];
  const matches = profile.effective_scopes.filter((scope) =>
    path.some(
      ([type, id]) =>
        type === scope.scope_type && id?.toLowerCase() === scope.scope_id.toLowerCase(),
    ),
  );
  return (
    !matches.some((scope) => scope.effect === 'DENY') &&
    matches.some((scope) => scope.effect === 'ALLOW')
  );
}

export function OperationsPosWorkspace() {
  const router = useRouter();
  const contextControl = useRef<PosContextControl | null>(null);
  const registerContextControl = useCallback<RegisterPosContextControl>((control) => {
    contextControl.current = control;
    return () => {
      if (contextControl.current === control) contextControl.current = null;
    };
  }, []);
  const switchContext = useCallback(() => router.push('/select-context'), [router]);
  useEffect(() => {
    // Link keluar editor harus dilindungi agar Beranda bukan jalan memutar ke Konteks.
    const navigate = (event: MouseEvent) => {
      if (!contextControl.current || event.defaultPrevented || !(event.target instanceof Element))
        return;
      const anchor = event.target.closest('a[href]');
      if (!anchor) return;
      const url = new URL(anchor.getAttribute('href')!, window.location.href);
      if (
        url.origin !== window.location.origin ||
        url.href === window.location.href ||
        (url.protocol !== 'http:' && url.protocol !== 'https:')
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      const protocol = url.protocol;
      contextControl.current.requestSwitch(() =>
        router.push(`${protocol}//${url.host}${url.pathname}${url.search}${url.hash}`),
      );
    };
    document.addEventListener('click', navigate, true);
    document.addEventListener('auxclick', navigate, true);
    return () => {
      document.removeEventListener('click', navigate, true);
      document.removeEventListener('auxclick', navigate, true);
    };
  }, [router]);
  const { profile } = useSession();
  const orderId = useSearchParams().get('order_id') ?? undefined;
  const canCreate = profile?.permissions.includes('sales.order.create') ?? false;
  const allowed =
    canCreate ||
    Boolean(
      orderId &&
      profile?.permissions.includes('sales.order.read') &&
      profile.permissions.includes('sales.order.update'),
    );
  const contextAvailable = hasPosContext(profile);
  return (
    <Protected>
      {!allowed ? (
        <Notice kind="error">Halaman tidak diizinkan</Notice>
      ) : (
        <>
          <AppHeader />
          <PageShell title="Kasir" eyebrow="Draf penjualan">
            <Notice>
              Draf belum menjadi penjualan. Menyimpan atau menahan draf tidak menahan stok.
            </Notice>
            {!contextAvailable ? (
              <section aria-label="Konteks kasir">
                <Notice kind="error">
                  Pilih cabang, gudang dan counter yang tersedia untuk sesi Anda sebelum membuka
                  keranjang.
                </Notice>
                <Link href="/select-context">Pilih konteks kerja</Link>
              </section>
            ) : (
              <PosLookupSession
                key={JSON.stringify([
                  profile?.user.id,
                  profile?.session.id,
                  profile?.session.context,
                  profile?.permissions,
                  profile?.effective_scopes,
                  orderId,
                ])}
                orderId={orderId}
                canCreate={canCreate}
                registerContextControl={registerContextControl}
                onSwitchContext={switchContext}
              />
            )}
            {profile?.permissions.includes('sales.order.read') ? (
              <p>
                <Link href={{ pathname: '/sales/orders' }}>Lihat draf dan penjualan tersimpan</Link>
              </p>
            ) : null}
          </PageShell>
        </>
      )}
    </Protected>
  );
}

interface Lookup {
  items: (CartOption & {
    reference_price: string | null;
    price_available: boolean;
    unavailable_reason: string | null;
  })[];
  context: CartContext & { warehouse_id: string };
  next_cursor: string | null;
  source_fingerprint: string;
  data_as_of: string;
}
function PosLookupSession({
  orderId,
  canCreate,
  registerContextControl,
  onSwitchContext,
}: {
  orderId: string | undefined;
  canCreate: boolean;
  registerContextControl: RegisterPosContextControl;
  onSwitchContext: () => void;
}) {
  const { profile, accessToken } = useSession();
  const [activeOrderId, setActiveOrderId] = useState(orderId);
  const [projection, setProjection] = useState<{
    context: CartContext;
    options: CartOption[];
    fingerprint: string;
    visible: Lookup['items'];
  } | null>(null);
  const [error, setError] = useState<string | null>(null),
    [search, setSearch] = useState(''),
    [stale, setStale] = useState(false);
  const [history, setHistory] = useState<
    | (Omit<DraftReceipt, 'items'> & {
        items: (DraftReceipt['items'][number] & { product_name: string; unit_code: string })[];
      })
    | null
  >(null);
  const context = profile!.session.context;
  const posContext = {
    branch_id: context.branch_id!,
    warehouse_id: context.warehouse_id!,
    counter_id: context.counter_id!,
  };
  const request = <T,>(
    path: string,
    options: {
      method?: 'GET' | 'POST' | 'PATCH';
      body?: unknown;
      idempotencyKey?: string;
      expectedVersion?: number;
    } = {},
  ) =>
    apiRequest<T>(path, {
      ...options,
      accessToken: accessToken!,
      companyId: context.company_id,
      posContext,
    }).catch((e: unknown) => {
      handleError(e);
      throw e;
    });
  const mapOption = (row: Lookup['items'][number]): CartOption =>
    cartOptionSchema.parse({
      option_id: row.option_id,
      company_id: row.company_id,
      branch_id: row.branch_id,
      sku_id: row.sku_id,
      sku: row.sku,
      product_name: row.product_name,
      unit_id: row.unit_id,
      unit_code: row.unit_code,
      unit_scale: row.unit_scale,
      sku_unit_revision: row.sku_unit_revision,
      conversion_to_base: row.conversion_to_base,
      stock_location_id: row.stock_location_id,
      location_name: row.location_name,
      available_qty: row.available_qty,
      barcode: row.barcode,
      barcode_target: row.barcode_target,
      association_state: row.association_state,
      active: row.active,
      sales_enabled: row.sales_enabled,
    });
  async function load(term: string, existingId = activeOrderId) {
    const params = new URLSearchParams({ page_size: '100' });
    if (term) params.set('search', term);
    if (existingId) params.set('order_id', existingId);
    const rows: CartOption[] = [];
    const visible: Lookup['items'] = [];
    let response: Lookup;
    do {
      response = (await request<Lookup>('/api/v1/pos/items?' + params.toString())).data;
      rows.push(...response.items.map(mapOption));
      visible.push(...response.items);
      if (response.next_cursor) params.set('cursor', response.next_cursor);
    } while (response.next_cursor);
    const { warehouse_id: _warehouse, ...cartContext } = response.context;
    void _warehouse;
    return {
      context: cartContextSchema.parse(cartContext),
      options: rows,
      fingerprint: response.source_fingerprint,
      visible,
    };
  }
  useEffect(() => {
    let disposed = false;
    void load('')
      .then((data) => {
        if (!disposed) setProjection(data);
      })
      .catch((e) => {
        if (!disposed) setError(e instanceof Error ? e.message : 'Pilihan barang belum tersedia.');
      });
    return () => {
      disposed = true;
    };
  }, []); // Sesi/konteks berubah → component key baru dan response lama dibuang.
  function handleError(e: unknown) {
    if (e instanceof ApiError && [401, 403, 404].includes(e.status ?? 0)) {
      setProjection(null);
      setHistory(null);
    }
    setError(e instanceof Error ? e.message : 'Permintaan gagal.');
  }
  const port: DraftPort = {
    create: async (body, key) =>
      (
        await request<DraftReceipt>('/api/v1/sales-orders', {
          method: 'POST',
          body,
          idempotencyKey: key,
        })
      ).data,
    update: async (id, version, body, key) =>
      (
        await request<DraftReceipt>('/api/v1/sales-orders/' + id, {
          method: 'PATCH',
          body,
          idempotencyKey: key,
          expectedVersion: version,
        })
      ).data,
    read: async (id) => {
      const result = (
        await request<
          DraftReceipt & {
            items: (DraftReceipt['items'][number] & {
              sku: string;
              product_name: string;
              unit_code: string;
            })[];
          }
        >('/api/v1/sales-orders/' + id)
      ).data;
      setHistory(result);
      const sources: CartOption[] = [];
      for (const line of result.items) sources.push(...(await load(line.sku, id)).options);
      return { ...result, options: sources };
    },
  };
  return (
    <>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void load(search)
            .then((data) => {
              setError(null);
              if (projection && projection.fingerprint !== data.fingerprint) setStale(true);
              setProjection(data);
            })
            .catch(handleError);
        }}
      >
        <label htmlFor="pos-search">Cari nama, SKU atau alias produk</label>
        <input id="pos-search" value={search} onChange={(e) => setSearch(e.target.value)} />
        <button type="submit">Cari barang</button>
      </form>
      {error ? <Notice kind="error">{error}</Notice> : null}
      {history ? (
        <section aria-label="Histori draf tersimpan">
          <h2>
            Histori {history.document_no} — versi {history.version_no}
          </h2>
          <p>
            Isi dari server saat terakhir dibuka. Barang/satuan yang tidak tersedia tetap menjadi
            histori dan tidak dialihkan ke pilihan baru.
          </p>
          <table>
            <caption>Isi draf tersimpan</caption>
            <thead>
              <tr>
                <th scope="col">Barang</th>
                <th scope="col">Satuan</th>
                <th scope="col">Jumlah</th>
              </tr>
            </thead>
            <tbody>
              {history.items.map((line) => (
                <tr key={line.id}>
                  <td>{line.product_name}</td>
                  <td>{line.unit_code}</td>
                  <td>{line.qty}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ) : null}
      {stale ? (
        <Notice>
          Sumber pilihan berubah. Isi keranjang dipertahankan; harga dan satuan diperiksa kembali
          saat simpan.
        </Notice>
      ) : null}
      {!projection ? (
        <Notice>Pilihan barang belum tersedia untuk sesi ini.</Notice>
      ) : (
        <>
          <section aria-label="Harga dan stok pilihan barang">
            <table>
              <caption>Hasil lookup barang</caption>
              <thead>
                <tr>
                  <th scope="col">Barang dan satuan</th>
                  <th scope="col">Harga acuan</th>
                  <th scope="col">Stok tersedia</th>
                </tr>
              </thead>
              <tbody>
                {projection.visible.map((row) => (
                  <tr key={row.option_id}>
                    <td>
                      {row.product_name} — {row.unit_code}
                    </td>
                    <td>
                      {row.price_available && row.reference_price !== null
                        ? row.reference_price
                        : 'Harga belum tersedia'}
                    </td>
                    <td>{row.available_qty}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p>
              Harga dan stok diperiksa kembali saat simpan. Stok ditampilkan dalam satuan dasar.
            </p>
          </section>
          <SalesDraftWorkspace
            enabled
            embedded
            context={projection.context}
            options={projection.options}
            port={port}
            initialOrderId={orderId}
            canCreate={canCreate}
            registerContextControl={registerContextControl}
            onSwitchContext={onSwitchContext}
            onOrderIdChange={(id) => {
              setActiveOrderId(id ?? undefined);
              if (!id) {
                setHistory(null);
                setStale(false);
              }
            }}
            scanLookup={async (barcode, id) => {
              const params = new URLSearchParams({ barcode: barcode.trim(), page_size: '100' });
              if (id ?? orderId) params.set('order_id', (id ?? orderId)!);
              return (
                await request<Lookup>('/api/v1/pos/items?' + params.toString())
              ).data.items.map(mapOption);
            }}
          />
        </>
      )}
    </>
  );
}
