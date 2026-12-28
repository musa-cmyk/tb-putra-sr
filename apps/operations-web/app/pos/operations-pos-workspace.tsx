'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Notice, PageShell } from '@tbpsr/ui';
import { Protected } from '../components/protected';
import { AppHeader } from '../components/app-header';
import { useSession, type SessionProfile } from '../providers';
import {
  assertDraftReceiptIdentity,
  SalesDraftWorkspace,
  type DraftReceipt,
  type DraftPort,
} from './draft-workspace';
import {
  cartContextSchema,
  cartOptionSchema,
  type CartContext,
  type CartOption,
} from './cart-state';
import { apiRequest, ApiError } from '../lib/api';
import {
  createCashDraft,
  postCashDraft,
  validateDetail,
  validPost,
  type CashDraftBody,
  type CashDraftReceipt,
} from '../payments/receipts/cash-payment-api';
import type { QuickCashPort, QuickOrder, QuickPosted } from './quick-cash';
import type { PosContextControl, RegisterPosContextControl } from './pos-context-control';
import { PosLookupCatalog } from './pos-lookup-catalog';
import { FastCashier } from './fast-cashier';
import { FullModeGuide } from './full-mode-guide';
import styles from './operations-pos.module.css';
import fastStyles from './fast-cashier.module.css';
import { HeaderActions, IconButton } from '../components/tidy';

// POS-FAST-01: the cashier's last choice between Kasir cepat and Mode lengkap, per browser.
export const POS_MODE_KEY = 'tbpsr-pos-mode-v1';
function readMode(): 'fast' | 'full' | null {
  try {
    const value = window.localStorage.getItem(POS_MODE_KEY);
    return value === 'fast' || value === 'full' ? value : null;
  } catch {
    return null;
  }
}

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
        <>
          <AppHeader />
          <PageShell title="Kasir" eyebrow="Penjualan di toko">
            <Notice kind="error">Halaman tidak diizinkan</Notice>
          </PageShell>
        </>
      ) : (
        <>
          <AppHeader />
          <PageShell title="Kasir" eyebrow="Penjualan di toko">
            {!contextAvailable ? (
              <section aria-label="Konteks kasir">
                <Notice kind="error">
                  Pilih cabang, gudang, dan loket Anda sebelum membuka keranjang.
                </Notice>
                <Link className="button-link secondary-link" href="/select-context">
                  Pilih konteks kerja
                </Link>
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
                <Link className="button-link secondary-link" href={{ pathname: '/sales/orders' }}>
                  Lihat konsep dan penjualan tersimpan
                </Link>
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
    category_id?: string | null;
    category_name?: string | null;
    product_id?: string;
    product_image_sha256?: string | null;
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
  const optionPicker = useRef<((optionId: string) => void) | null>(null);
  const registerOptionPicker = useCallback((pick: ((optionId: string) => void) | null) => {
    optionPicker.current = pick;
  }, []);
  const [activeOrderId, setActiveOrderId] = useState(orderId);
  const lookupRequest = useRef(0);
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
    isCurrent: () => boolean = () => true,
  ) =>
    apiRequest<T>(path, {
      ...options,
      accessToken: accessToken!,
      companyId: context.company_id,
      posContext,
    }).catch((e: unknown) => {
      if (isCurrent() || isAccessBoundaryError(e)) handleError(e);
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
  async function load(term: string, existingId = activeOrderId, isCurrent = () => true) {
    const params = new URLSearchParams({ page_size: '100' });
    if (term) params.set('search', term);
    if (existingId) params.set('order_id', existingId);
    const rows: CartOption[] = [];
    const visible: Lookup['items'] = [];
    let response: Lookup;
    do {
      response = (await request<Lookup>('/api/v1/pos/items?' + params.toString(), {}, isCurrent))
        .data;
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
    const requestId = ++lookupRequest.current;
    const isCurrent = () => requestId === lookupRequest.current;
    void load('', activeOrderId, isCurrent)
      .then((data) => {
        if (isCurrent()) setProjection(data);
      })
      .catch((e) => {
        if (isCurrent()) handleError(e);
      });
    return () => {
      ++lookupRequest.current;
    };
  }, []); // Sesi/konteks berubah → component key baru dan response lama dibuang.
  function isAccessBoundaryError(e: unknown) {
    return e instanceof ApiError && [401, 403, 404].includes(e.status ?? 0);
  }
  function handleError(e: unknown) {
    if (isAccessBoundaryError(e)) {
      // Penolakan akses juga membatalkan respons sukses lain yang masih tertunda.
      ++lookupRequest.current;
      setProjection(null);
      setHistory(null);
    }
    setError(e instanceof Error ? e.message : 'Permintaan gagal.');
  }
  // POS-QUICK-01: "Bayar cepat" only for an account that may run every step it chains.
  const quickAllowed = [
    'sales.order.create',
    'sales.order.update',
    'sales.order.confirm',
    'sales.order.post',
    'payment.receipt.create',
    'payment.receipt.post',
  ].every((permission) => profile?.permissions.includes(permission));
  const boundary = { accessToken: accessToken!, companyId: context.company_id };
  const quickCash: QuickCashPort | undefined = quickAllowed
    ? {
        readOrder: async (id) =>
          (await request<QuickOrder>('/api/v1/sales-orders/' + encodeURIComponent(id))).data,
        findCustomer: async (id, code) =>
          (
            await request<{ id: string; customer_no: string }[]>(
              '/api/v1/sales-orders/' +
                encodeURIComponent(id) +
                '/customer-options?q=' +
                encodeURIComponent(code),
            )
          ).data,
        openCashSessions: async () => {
          let found = 0;
          for (const status of ['OPEN', 'REOPENED']) {
            const params = new URLSearchParams({
              status,
              counter_id: context.counter_id!,
              page_size: '1',
            });
            const rows = (
              await apiRequest<unknown[]>('/api/v1/cash-sessions?' + params.toString(), boundary)
            ).data;
            found += Array.isArray(rows) ? rows.length : 0;
          }
          return found;
        },
        patchOrder: async (order, body, key) => {
          await request('/api/v1/sales-orders/' + order.id, {
            method: 'PATCH',
            body,
            idempotencyKey: key,
            expectedVersion: order.version_no,
          });
        },
        confirm: async (order, key) => {
          await request('/api/v1/sales-orders/' + order.id + '/confirm', {
            method: 'POST',
            body: { expected_version: order.version_no },
            idempotencyKey: key,
          });
        },
        post: async (order, key) =>
          (
            await request<QuickPosted>('/api/v1/sales-orders/' + order.id + '/post', {
              method: 'POST',
              body: { expected_version: order.version_no },
              idempotencyKey: key,
            })
          ).data,
        createCashDraft: async (body, key) => {
          const result = await createCashDraft(boundary, {
            key,
            body: body as unknown as CashDraftBody,
          });
          const draft = validateDetail(result.data);
          if (!draft) throw new Error('Jawaban server untuk pembayaran tidak sah.');
          return { ...draft, draft_post_intent: draft.draft_post_intent };
        },
        postCashDraft: async (draft, key) => {
          const full = draft as unknown as CashDraftReceipt;
          const result = await postCashDraft(boundary, full.id, {
            key,
            body: full.draft_post_intent,
          });
          if (!validPost(result.data, full))
            throw new Error('Jawaban server untuk pembukuan pembayaran tidak sah.');
        },
      }
    : undefined;
  // POS-GUIDE-01: the next page needs these; without them the saved order waits for a colleague.
  const canContinue = ['sales.order.read', 'sales.order.confirm'].every((code) =>
    profile?.permissions.includes(code),
  );
  // Kasir cepat needs every quick-cash permission; an order opened by URL stays in Mode lengkap.
  const [mode, setMode] = useState<'fast' | 'full'>(() =>
    quickCash && !orderId ? (readMode() ?? 'fast') : 'full',
  );
  const chooseMode = (next: 'fast' | 'full') => {
    setMode(next);
    setActiveOrderId(orderId);
    setHistory(null);
    setStale(false);
    try {
      window.localStorage.setItem(POS_MODE_KEY, next);
    } catch {
      // Storage may be unavailable; the choice then lasts for this page only.
    }
  };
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
      assertDraftReceiptIdentity(result, id);
      setHistory(result);
      const sources: CartOption[] = [];
      for (const line of result.items) sources.push(...(await load(line.sku, id)).options);
      return { ...result, options: sources };
    },
  };
  const scanLookup = async (barcode: string, id?: string) => {
    const params = new URLSearchParams({ barcode: barcode.trim(), page_size: '100' });
    if (id ?? orderId) params.set('order_id', (id ?? orderId)!);
    return (await request<Lookup>('/api/v1/pos/items?' + params.toString())).data.items.map(
      mapOption,
    );
  };
  const modeBar = quickCash ? (
    <HeaderActions>
      <div className={fastStyles.modeBar} role="group" aria-label="Tampilan kasir">
        <button
          type="button"
          className={mode === 'fast' ? undefined : 'secondary'}
          aria-pressed={mode === 'fast'}
          onClick={() => chooseMode('fast')}
        >
          Kasir cepat
        </button>
        <button
          type="button"
          className={mode === 'full' ? undefined : 'secondary'}
          aria-pressed={mode === 'full'}
          onClick={() => chooseMode('full')}
        >
          Mode lengkap
        </button>
      </div>
    </HeaderActions>
  ) : null;
  if (mode === 'fast' && quickCash)
    return (
      <>
        {modeBar}
        {error ? <Notice kind="error">{error}</Notice> : null}
        {!projection ? (
          <Notice>Memuat daftar barang…</Notice>
        ) : (
          <FastCashier
            context={projection.context}
            options={projection.options}
            items={projection.visible}
            port={port}
            quickCash={quickCash}
            canCreate={canCreate}
            registerContextControl={registerContextControl}
            onSwitchContext={onSwitchContext}
            onOrderIdChange={(id) => setActiveOrderId(id ?? undefined)}
            scanLookup={scanLookup}
            searchLookup={async (term) => {
              const found = await load(term, activeOrderId);
              setProjection((previous) => {
                if (!previous) return found;
                const known = new Set(previous.options.map((o) => o.option_id));
                return {
                  ...previous,
                  options: [
                    ...previous.options,
                    ...found.options.filter((o) => !known.has(o.option_id)),
                  ],
                  visible: [
                    ...previous.visible,
                    ...found.visible.filter((o) => !known.has(o.option_id)),
                  ],
                };
              });
              return found.visible.map((row) => row.option_id);
            }}
          />
        )}
      </>
    );
  return (
    <>
      {modeBar}
      <FullModeGuide />
      <form
        className="card filter-form"
        onSubmit={(e) => {
          e.preventDefault();
          const requestId = ++lookupRequest.current;
          const isCurrent = () => requestId === lookupRequest.current;
          void load(search, activeOrderId, isCurrent)
            .then((data) => {
              if (!isCurrent()) return;
              setError(null);
              if (projection && projection.fingerprint !== data.fingerprint) setStale(true);
              setProjection(data);
            })
            .catch((error: unknown) => {
              if (isCurrent()) handleError(error);
            });
        }}
      >
        <div className="field">
          <label htmlFor="pos-search">Cari nama, SKU atau alias produk</label>
          <input id="pos-search" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <div className="filter-actions">
          <IconButton icon="search" tone="primary" type="submit" label="Cari barang" />
        </div>
      </form>
      {error ? <Notice kind="error">{error}</Notice> : null}
      {history ? (
        <section aria-label="Histori konsep tersimpan">
          <h2>
            Histori {history.document_no} — versi {history.version_no}
          </h2>
          <p>
            Isi saat terakhir dibuka. Barang/satuan yang tidak tersedia tetap menjadi histori dan
            tidak dialihkan ke pilihan baru.
          </p>
          <table>
            <caption>Isi konsep tersimpan</caption>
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
        <div className={styles.layout}>
          <PosLookupCatalog
            items={projection.visible}
            onChoose={(id) => optionPicker.current?.(id)}
          />
          <div className={styles.cartPanel} data-testid="pos-cart-panel">
            <SalesDraftWorkspace
              registerOptionPicker={registerOptionPicker}
              enabled
              embedded
              context={projection.context}
              options={projection.options}
              port={port}
              quickCash={quickCash}
              initialOrderId={orderId}
              canCreate={canCreate}
              canContinue={canContinue}
              registerContextControl={registerContextControl}
              onSwitchContext={onSwitchContext}
              onOrderIdChange={(id) => {
                setActiveOrderId(id ?? undefined);
                if (!id) {
                  setHistory(null);
                  setStale(false);
                }
              }}
              scanLookup={scanLookup}
            />
          </div>
        </div>
      )}
    </>
  );
}
