'use client';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Button, Notice, PageShell } from '@tbpsr/ui';
import { Protected } from '../../components/protected';
import { AppHeader } from '../../components/app-header';
import { useSession } from '../../providers';
import { apiRequest, ApiError } from '../../lib/api';
import { ApprovalRecoveryPanel } from './approval-recovery-panel';
import { SalesPostPanel, salesPostedMessage } from './post-panel';
import { formatSalesDecimal } from '../orders/sales-decimal';

export interface Order {
  id: string;
  document_no: string;
  status: string;
  version_no: number;
  grand_total: string;
  customer_id: string | null;
  customer_name: string | null;
  fulfillment_type: string;
  settlement_intent: 'CASH' | 'CREDIT' | null;
  approval?: {
    attempt_id: string;
    request_id: string;
    status: string;
    request_version_no: number;
    pending_version: number;
  } | null;
  items: {
    id: string;
    line_no: number;
    sku: string;
    product_name: string;
    qty: string;
    unit_code: string;
    line_total: string;
  }[];
}
export function ConfirmWorkspace() {
  const { profile } = useSession();
  return (
    <Protected permission="sales.order.read">
      <AppHeader />
      <PageShell title="Konfirmasi dan posting pesanan" eyebrow="Penjualan">
        <Notice>
          Konfirmasi belum membuat faktur, memproses pembayaran atau mengeluarkan stok. Faktur, stok
          keluar dan piutang dibuat saat pesanan ambil sendiri diposting; ketersediaan stok
          diperiksa lagi saat itu.
        </Notice>
        <ConfirmSession
          key={JSON.stringify([
            profile?.session.id,
            profile?.session.context,
            profile?.permissions,
            profile?.effective_scopes,
          ])}
        />
      </PageShell>
    </Protected>
  );
}
function ConfirmSession() {
  const { profile, accessToken } = useSession(),
    context = profile!.session.context;
  const [id, setId] = useState(''),
    [order, setOrder] = useState<Order | null>(null),
    [busy, setBusy] = useState(false),
    [selectedIntent, setSelectedIntent] = useState<'' | 'CASH' | 'CREDIT'>(''),
    [selectedFulfillment, setSelectedFulfillment] = useState(''),
    [selectedCustomer, setSelectedCustomer] = useState(''),
    [customerSearch, setCustomerSearch] = useState(''),
    [customerOptions, setCustomerOptions] = useState<
      { id: string; customer_no: string; name: string }[]
    >([]),
    [cancelReasons, setCancelReasons] = useState<
      { id: string; name: string; requires_note: boolean; requires_attachment: boolean }[]
    >([]),
    [cancelReason, setCancelReason] = useState(''),
    [cancelNote, setCancelNote] = useState(''),
    [cancelReview, setCancelReview] = useState(false),
    [message, setMessage] = useState('');
  const intent = useRef<{ id: string; version: number; key: string } | null>(null);
  const intentChange = useRef<{ id: string; version: number; value: string; key: string } | null>(
    null,
  );
  const cancelIntent = useRef<{ id: string; version: number; value: string; key: string } | null>(
    null,
  );
  useEffect(() => {
    const query = new URL(window.location.href).searchParams.get('order');
    if (query && /^[0-9a-f-]{36}$/i.test(query)) setId(query);
  }, []);
  if (!context.branch_id || !context.warehouse_id || !context.counter_id)
    return (
      <Notice kind="error">
        Pilih cabang, gudang, dan loket. <Link href="/select-context">Pilih tempat kerja</Link>
      </Notice>
    );
  const request = <T,>(
    path: string,
    options: {
      method?: 'POST' | 'PATCH';
      body?: unknown;
      idempotencyKey?: string;
      expectedVersion?: number;
    } = {},
  ) =>
    apiRequest<T>(path, {
      ...options,
      accessToken: accessToken!,
      companyId: context.company_id,
      posContext: {
        branch_id: context.branch_id!,
        warehouse_id: context.warehouse_id!,
        counter_id: context.counter_id!,
      },
    });
  const failure = (error: unknown) =>
    setMessage(
      error instanceof ApiError
        ? error.message
        : 'Permintaan belum diketahui hasilnya. Muat ulang order atau ulangi dengan data yang sama.',
    );
  const load = async () => {
    if (!/^[0-9a-f-]{36}$/i.test(id)) {
      setMessage('Isi kode pesanan dari draf tersimpan.');
      return;
    }
    setBusy(true);
    setMessage('');
    setOrder(null);
    intent.current = null;
    intentChange.current = null;
    setCancelReasons([]);
    setCancelReview(false);
    setCancelReason('');
    setCancelNote('');
    cancelIntent.current = null;
    try {
      const saved = (await request<Order>('/api/v1/sales-orders/' + id)).data;
      setOrder(saved);
      setSelectedIntent(saved.settlement_intent ?? '');
      setSelectedFulfillment(saved.fulfillment_type);
      setSelectedCustomer(saved.customer_id ?? '');
      setCustomerOptions([]);
      setCustomerSearch('');
      if (profile?.permissions.includes('sales.order.cancel')) {
        const reasons = (
          await request<typeof cancelReasons>(
            '/api/v1/sales-orders/' + saved.id + '/cancellation-context',
          )
        ).data;
        setCancelReasons(reasons);
      }
    } catch (error) {
      failure(error);
    } finally {
      setBusy(false);
    }
  };
  const saveIntent = async () => {
    if (!order || !selectedIntent || busy) return;
    if (
      !intentChange.current ||
      intentChange.current.id !== order.id ||
      intentChange.current.version !== order.version_no ||
      intentChange.current.value !==
        selectedIntent + ':' + selectedFulfillment + ':' + selectedCustomer
    )
      intentChange.current = {
        id: order.id,
        version: order.version_no,
        value: selectedIntent + ':' + selectedFulfillment + ':' + selectedCustomer,
        key: crypto.randomUUID(),
      };
    setBusy(true);
    setMessage('');
    try {
      await request('/api/v1/sales-orders/' + order.id, {
        method: 'PATCH',
        body: {
          settlement_intent: selectedIntent,
          fulfillment_type: selectedFulfillment,
          customer_id: selectedCustomer || null,
        },
        expectedVersion: order.version_no,
        idempotencyKey: intentChange.current.key,
      });
      const saved = (await request<Order>('/api/v1/sales-orders/' + order.id)).data;
      setOrder(saved);
      setSelectedIntent(saved.settlement_intent ?? '');
      setSelectedFulfillment(saved.fulfillment_type);
      setSelectedCustomer(saved.customer_id ?? '');
      intent.current = null;
      setMessage(
        'Pilihan tersimpan dan draf dihitung ulang. Tinjau total terbaru; ajukan ulang harga manual bila diperlukan. Belum ada pembayaran.',
      );
    } catch (error) {
      failure(error);
    } finally {
      setBusy(false);
    }
  };
  const confirm = async () => {
    if (!order || busy) return;
    if (
      !intent.current ||
      intent.current.id !== order.id ||
      intent.current.version !== order.version_no
    )
      intent.current = { id: order.id, version: order.version_no, key: crypto.randomUUID() };
    setBusy(true);
    setMessage('');
    try {
      const receipt = (
        await request<{ status: string; version_no: number }>(
          '/api/v1/sales-orders/' + order.id + '/confirm',
          {
            method: 'POST',
            body: { expected_version: order.version_no },
            idempotencyKey: intent.current.key,
          },
        )
      ).data;
      const current = (await request<Order>('/api/v1/sales-orders/' + order.id)).data;
      setOrder(current);
      setMessage(
        current.status !== receipt.status
          ? 'Konfirmasi sudah tercatat. Status pesanan terkini: ' + current.status + '.'
          : order.fulfillment_type === 'DELIVERY'
            ? 'Pesanan dikonfirmasi dan stok dicadangkan. Pembayaran dan pengeluaran stok belum diproses. Stok ditahan sampai pembatalan resmi.'
            : 'Pesanan dikonfirmasi. Lanjutkan dengan posting untuk menerbitkan faktur dan mengeluarkan stok.',
      );
    } catch (error) {
      failure(error);
    } finally {
      setBusy(false);
    }
  };
  const eligible =
    order &&
    profile?.permissions.includes('sales.order.confirm') &&
    ['DRAFT', 'RETURNED'].includes(order.status) &&
    selectedCustomer === (order.customer_id ?? '') &&
    (order.settlement_intent === 'CASH' ||
      (order.settlement_intent === 'CREDIT' &&
        Boolean(order.customer_id) &&
        order.fulfillment_type === 'PICKUP')) &&
    selectedIntent === order.settlement_intent &&
    selectedFulfillment === order.fulfillment_type &&
    ['PICKUP', 'DELIVERY'].includes(order.fulfillment_type);
  const searchCustomers = async () => {
    if (!order || busy || customerSearch.trim().length < 2) return;
    setBusy(true);
    setMessage('');
    try {
      const found = (
        await request<typeof customerOptions>(
          '/api/v1/sales-orders/' +
            order.id +
            '/customer-options?q=' +
            encodeURIComponent(customerSearch.trim()),
        )
      ).data;
      setCustomerOptions((previous) => {
        const selected = previous.find((customer) => customer.id === selectedCustomer);
        return selected && !found.some((customer) => customer.id === selected.id)
          ? [selected, ...found]
          : found;
      });
    } catch (error) {
      failure(error);
    } finally {
      setBusy(false);
    }
  };
  const cancel = async () => {
    if (!order || busy || !cancelReason || !cancelReview) return;
    const value = JSON.stringify([cancelReason, cancelNote]);
    if (
      !cancelIntent.current ||
      cancelIntent.current.id !== order.id ||
      cancelIntent.current.version !== order.version_no ||
      cancelIntent.current.value !== value
    )
      cancelIntent.current = {
        id: order.id,
        version: order.version_no,
        value,
        key: crypto.randomUUID(),
      };
    setBusy(true);
    setMessage('');
    try {
      const receipt = (
        await request<{ status: string; version_no: number }>(
          '/api/v1/sales-orders/' + order.id + '/cancel',
          {
            method: 'POST',
            body: {
              expected_version: order.version_no,
              reason_code_id: cancelReason,
              note: cancelNote,
            },
            idempotencyKey: cancelIntent.current.key,
          },
        )
      ).data;
      const current = (await request<Order>('/api/v1/sales-orders/' + order.id)).data;
      setOrder(current);
      setCancelReview(false);
      setMessage(
        current.status === receipt.status
          ? 'Pesanan dibatalkan. Cadangan stok milik pesanan ini telah dilepas; stok fisik tetap.'
          : 'Pembatalan sudah tercatat. Status pesanan terkini: ' + current.status + '.',
      );
    } catch (error) {
      failure(error);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section aria-label="Konfirmasi order contoh" aria-busy={busy}>
      <p>
        Bagian ini menerima pickup atau delivery tunai, untuk walk-in maupun pelanggan terdaftar,
        dengan harga standar atau harga manual yang sudah diterapkan. Server memeriksa ulang harga,
        potongan dan persetujuannya. Konfirmasi manual memakai pembuat pengajuan dan sesi yang sama.
        Delivery membutuhkan konfigurasi reservasi yang efektif dan disetujui. Konfirmasi kredit
        belum tersedia.
      </p>
      <label htmlFor="confirm-order-id">UUID order</label>{' '}
      <input
        id="confirm-order-id"
        value={id}
        disabled={busy}
        onChange={(e) => {
          setId(e.target.value.trim());
          setOrder(null);
          setMessage('');
          intent.current = null;
        }}
        style={{ maxWidth: '100%', width: '24rem' }}
      />{' '}
      <Button disabled={busy || !accessToken} onClick={() => void load()}>
        Muat order
      </Button>
      <div role="status" aria-live="polite">
        {message}
      </div>
      {order && (
        <>
          <h2>{order.document_no}</h2>
          <p>
            Pelanggan tersimpan:{' '}
            <strong>
              {order.customer_name ?? (order.customer_id ? 'Pelanggan terdaftar' : 'Walk-in')}
            </strong>
            .
          </p>
          <p>
            Penyerahan tersimpan:{' '}
            <strong>{order.fulfillment_type === 'DELIVERY' ? 'Diantar' : 'Diambil'}</strong>.
          </p>
          <p>
            Status: <strong>{order.status}</strong> · Versi {order.version_no} · Total{' '}
            {formatSalesDecimal(order.grand_total, 'id-ID')}
          </p>
          <ul>
            {order.items.map((l) => (
              <li key={l.id}>
                {l.product_name} ({l.sku}): {formatSalesDecimal(l.qty, 'id-ID')} {l.unit_code}
              </li>
            ))}
          </ul>
          <p>
            Cara pelunasan tersimpan:{' '}
            <strong>
              {order.settlement_intent === 'CASH'
                ? 'Tunai'
                : order.settlement_intent === 'CREDIT'
                  ? 'Kredit'
                  : 'Belum dipilih'}
            </strong>
            . Pilihan ini belum berarti uang diterima.
          </p>
          {['DRAFT', 'RETURNED'].includes(order.status) &&
            profile?.permissions.includes('sales.order.update') && (
              <fieldset disabled={busy}>
                <legend>Pilihan pelunasan dan penyerahan</legend>
                <p>
                  <label htmlFor="confirm-customer-search">Cari pelanggan</label>{' '}
                  <input
                    id="confirm-customer-search"
                    value={customerSearch}
                    maxLength={100}
                    onChange={(e) => setCustomerSearch(e.target.value)}
                  />{' '}
                  <Button
                    disabled={customerSearch.trim().length < 2}
                    onClick={() => void searchCustomers()}
                  >
                    Cari pelanggan aktif
                  </Button>
                </p>
                <p>
                  <label htmlFor="confirm-customer">Pelanggan pesanan</label>{' '}
                  <select
                    id="confirm-customer"
                    value={selectedCustomer}
                    onChange={(e) => setSelectedCustomer(e.target.value)}
                  >
                    <option value="">Walk-in</option>
                    {order.customer_id &&
                      !customerOptions.some((c) => c.id === order.customer_id) && (
                        <option value={order.customer_id}>
                          {order.customer_name ?? 'Pelanggan tersimpan'}
                        </option>
                      )}
                    {customerOptions.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.customer_no} — {c.name}
                      </option>
                    ))}
                  </select>
                </p>
                <label htmlFor="confirm-settlement-intent">Cara pelunasan pesanan</label>{' '}
                <select
                  id="confirm-settlement-intent"
                  value={selectedIntent}
                  onChange={(e) => setSelectedIntent(e.target.value as '' | 'CASH' | 'CREDIT')}
                >
                  <option value="">Pilih cara pelunasan</option>
                  <option value="CASH">Tunai</option>
                  <option value="CREDIT">Kredit / tempo (bayar nanti)</option>
                </select>
                <p>
                  <label htmlFor="confirm-fulfillment">Penyerahan pesanan</label>{' '}
                  <select
                    id="confirm-fulfillment"
                    value={selectedFulfillment}
                    onChange={(e) => setSelectedFulfillment(e.target.value)}
                  >
                    <option value="PICKUP">Diambil</option>
                    <option value="DELIVERY">Diantar</option>
                  </select>
                </p>
                <p>
                  Menyimpan pilihan menghitung ulang draf memakai harga standar sesuai waktu draf.
                  Pengajuan harga manual versi lama harus ditinjau dan diajukan ulang.
                </p>
                <Button disabled={!selectedIntent} onClick={() => void saveIntent()}>
                  Hitung ulang draf dan simpan pilihan
                </Button>
              </fieldset>
            )}
          {['DRAFT', 'CONFIRMED', 'APPROVED'].includes(order.status) &&
            profile?.permissions.includes('sales.order.cancel') && (
              <fieldset disabled={busy}>
                <legend>Pembatalan pesanan</legend>
                <p>
                  Pembatalan melepas stok yang dicadangkan pesanan ini. Hanya tersedia sebelum
                  pembayaran, posting, dan pemenuhan.
                </p>
                <label htmlFor="confirm-cancel-reason">Alasan pembatalan</label>{' '}
                <select
                  id="confirm-cancel-reason"
                  value={cancelReason}
                  onChange={(e) => {
                    setCancelReason(e.target.value);
                    setCancelReview(false);
                  }}
                >
                  <option value="">Pilih alasan</option>
                  {cancelReasons.map((r) => (
                    <option key={r.id} value={r.id} disabled={r.requires_attachment}>
                      {r.name}
                      {r.requires_attachment ? ' (memerlukan lampiran)' : ''}
                    </option>
                  ))}
                </select>
                {!cancelReasons.length && <p>Belum ada alasan pembatalan aktif yang tersedia.</p>}
                <p>
                  <label htmlFor="confirm-cancel-note">Catatan pembatalan</label>{' '}
                  <input
                    id="confirm-cancel-note"
                    value={cancelNote}
                    maxLength={2000}
                    onChange={(e) => {
                      setCancelNote(e.target.value);
                      setCancelReview(false);
                    }}
                  />
                </p>
                {cancelReview ? (
                  <>
                    <Notice>
                      Pesanan {order.document_no} akan dibatalkan dengan alasan yang dipilih.
                      Cadangan stoknya akan dilepas.
                    </Notice>
                    <Button onClick={() => void cancel()}>Ya, batalkan pesanan ini</Button>{' '}
                    <Button onClick={() => setCancelReview(false)}>Kembali</Button>
                  </>
                ) : (
                  <Button
                    disabled={
                      !cancelReason ||
                      (Boolean(cancelReasons.find((r) => r.id === cancelReason)?.requires_note) &&
                        !cancelNote.trim())
                    }
                    onClick={() => setCancelReview(true)}
                  >
                    Tinjau pembatalan pesanan
                  </Button>
                )}
              </fieldset>
            )}
          <ApprovalRecoveryPanel
            key={order.id + ':' + order.version_no + ':' + order.approval?.status}
            order={order}
            reasons={cancelReasons}
            request={request}
            onChanged={(saved) => {
              setOrder(saved);
              setSelectedIntent(saved.settlement_intent ?? '');
              setSelectedFulfillment(saved.fulfillment_type);
              setSelectedCustomer(saved.customer_id ?? '');
              setMessage('Pemulihan tercatat. Status pesanan terkini: ' + saved.status + '.');
            }}
          />
          {order.settlement_intent === 'CREDIT' &&
            ['DRAFT', 'RETURNED'].includes(order.status) &&
            (!order.customer_id || order.fulfillment_type !== 'PICKUP' ? (
              <Notice kind="error">
                Penjualan kredit hanya untuk pelanggan terdaftar yang mengambil sendiri barangnya.
                Pilih pelanggan (bukan walk-in) dan penyerahan ambil sendiri, lalu simpan pilihan.
              </Notice>
            ) : (
              <Notice>
                Penjualan kredit: pelanggan membayar nanti sesuai tempo yang diatur Pemilik.{' '}
                <Link href={{ pathname: '/sales/orders/' + order.id + '/credit' }}>
                  Lihat batas kredit pelanggan
                </Link>
                .
              </Notice>
            ))}
          {['DRAFT', 'RETURNED'].includes(order.status) &&
            (selectedIntent !== order.settlement_intent ||
              selectedFulfillment !== order.fulfillment_type ||
              selectedCustomer !== (order.customer_id ?? '')) && (
              <Notice>
                Simpan pilihan pelanggan, pelunasan dan penyerahan sebelum mengonfirmasi pesanan.
              </Notice>
            )}
          {eligible && !order.customer_id && order.fulfillment_type === 'PICKUP' && (
            <Notice>
              Pesanan tanpa pelanggan tidak dapat diposting menjadi faktur. Untuk pembeli tanpa
              nama, pilih pelanggan &quot;Umum&quot; dan simpan pilihan sebelum konfirmasi.
            </Notice>
          )}
          {eligible ? (
            <Button disabled={busy} onClick={() => void confirm()}>
              Konfirmasi order contoh
            </Button>
          ) : ['CONFIRMED', 'APPROVED'].includes(order.status) ? (
            <SalesPostPanel
              key={order.id + ':' + order.version_no}
              order={order}
              request={request}
              onPosted={(receipt) => {
                setMessage(salesPostedMessage(receipt));
                void request<Order>('/api/v1/sales-orders/' + order.id)
                  .then((r) => setOrder(r.data))
                  .catch(() => undefined);
              }}
            />
          ) : order.status === 'POSTED' ? (
            <Notice>Pesanan sudah diposting menjadi faktur.</Notice>
          ) : (
            <Notice>
              Order ini tidak dapat dikonfirmasi dari bagian ini. Status tersimpan dapat ditinjau
              melalui daftar penjualan.
            </Notice>
          )}
        </>
      )}
      <p>
        <Link href="/sales/orders">Daftar penjualan</Link> ·{' '}
        <Link href={{ pathname: '/pos' }}>Kembali ke kasir</Link>
      </p>
    </section>
  );
}
