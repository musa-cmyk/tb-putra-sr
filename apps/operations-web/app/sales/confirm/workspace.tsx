'use client';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Button, Notice, PageShell, StatusBadge } from '@tbpsr/ui';
import { Protected } from '../../components/protected';
import { AppHeader } from '../../components/app-header';
import { useSession } from '../../providers';
import { apiRequest, ApiError } from '../../lib/api';
import { ApprovalRecoveryPanel } from './approval-recovery-panel';
import { SalesPostPanel, salesPostedMessage, type SalesPostReceipt } from './post-panel';
import { PostedNextSteps } from './posted-next-steps';
import { formatSalesDecimal } from '../orders/sales-decimal';
import { salesStateName } from '../orders/sales-i18n';
import { HeaderActions, IconButton, IconLink, PageHelp } from '../../components/tidy';

export interface Order {
  id: string;
  document_no: string;
  status: string;
  version_no: number;
  grand_total: string;
  fee_total?: string;
  delivery_zone_id?: string | null;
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
/** Stored fee "15000.00" -> "15000" for the input; "0.00" -> "". */
const feeInput = (v: string | undefined) =>
  !v || /^0+(\.0+)?$/u.test(v) ? '' : v.replace(/\.00$/u, '');
/** Typed fee (whole rupiah, digits only) -> API value; empty = Rp0. */
const feeValue = (v: string) => v.replace(/^0+(?=\d)/u, '') || '0';
export function ConfirmWorkspace() {
  const { profile } = useSession();
  return (
    <Protected permission="sales.order.read">
      <AppHeader />
      <PageShell title="Konfirmasi dan bukukan pesanan" eyebrow="Penjualan">
        <PageHelp>
          Urutannya: pilih pelanggan, cara pelunasan, dan penyerahan; simpan pilihan; konfirmasi;
          lalu bukukan. Faktur, stok keluar, dan piutang baru dibuat saat dibukukan.
        </PageHelp>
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
/** POS-GUIDE-01: an order opened from a link is loaded at once, without pressing Muat pesanan. */
function RunOnce({ run }: { run: () => void }) {
  const first = useRef(run);
  useEffect(() => first.current(), []);
  return null;
}
function ConfirmSession() {
  const { profile, accessToken } = useSession(),
    context = profile!.session.context;
  const [linked, setLinked] = useState(false),
    [posted, setPosted] = useState<SalesPostReceipt | null>(null);
  const [id, setId] = useState(''),
    [order, setOrder] = useState<Order | null>(null),
    [busy, setBusy] = useState(false),
    [selectedIntent, setSelectedIntent] = useState<'' | 'CASH' | 'CREDIT'>(''),
    [selectedFulfillment, setSelectedFulfillment] = useState(''),
    // DLV-02: delivery fee in whole rupiah as typed (DELIVERY only; empty = Rp0).
    [selectedFee, setSelectedFee] = useState(''),
    // ZONE-01: chosen delivery zone; choosing one fills the fee with its tariff.
    [selectedZone, setSelectedZone] = useState(''),
    [zones, setZones] = useState<{ id: string; name: string; fee: string }[]>([]),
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
    if (query && /^[0-9a-f-]{36}$/i.test(query)) {
      setId(query);
      setLinked(true);
    }
  }, []);
  const canZones = profile?.permissions.includes('master.delivery_zone.read') ?? false;
  useEffect(() => {
    if (!canZones || !accessToken) return;
    let live = true;
    apiRequest<{ id: string; name: string; fee: string }[]>('/api/v1/delivery-zones', {
      accessToken,
      companyId: context.company_id,
    })
      .then((r) => {
        if (live) setZones(r.data);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [canZones, accessToken, context.company_id]);
  if (!context.branch_id || !context.warehouse_id || !context.counter_id)
    return (
      <Notice kind="error">
        Pilih cabang, gudang, dan loket.{' '}
        <Link className="button-link secondary-link" href="/select-context">
          Pilih tempat kerja
        </Link>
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
      setMessage('Isi kode pesanan dari konsep tersimpan.');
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
      setSelectedFee(feeInput(saved.fee_total));
      setSelectedZone(saved.delivery_zone_id ?? '');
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
        selectedIntent +
          ':' +
          selectedFulfillment +
          ':' +
          selectedCustomer +
          ':' +
          selectedFee +
          ':' +
          selectedZone
    )
      intentChange.current = {
        id: order.id,
        version: order.version_no,
        value:
          selectedIntent +
          ':' +
          selectedFulfillment +
          ':' +
          selectedCustomer +
          ':' +
          selectedFee +
          ':' +
          selectedZone,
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
          ...(selectedFulfillment === 'DELIVERY'
            ? {
                delivery_fee: feeValue(selectedFee),
                ...(canZones || order.delivery_zone_id
                  ? { delivery_zone_id: selectedZone || null }
                  : {}),
              }
            : {}),
        },
        expectedVersion: order.version_no,
        idempotencyKey: intentChange.current.key,
      });
      const saved = (await request<Order>('/api/v1/sales-orders/' + order.id)).data;
      setOrder(saved);
      setSelectedIntent(saved.settlement_intent ?? '');
      setSelectedFulfillment(saved.fulfillment_type);
      setSelectedFee(feeInput(saved.fee_total));
      setSelectedZone(saved.delivery_zone_id ?? '');
      setSelectedCustomer(saved.customer_id ?? '');
      intent.current = null;
      setMessage(
        'Pilihan tersimpan dan konsep dihitung ulang. Tinjau total terbaru; ajukan ulang harga manual bila diperlukan. Belum ada pembayaran.',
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
            : 'Pesanan dikonfirmasi. Lanjutkan dengan pembukuan untuk menerbitkan faktur dan mengeluarkan stok.',
      );
    } catch (error) {
      failure(error);
    } finally {
      setBusy(false);
    }
  };
  const feeChanged =
    order !== null &&
    selectedFulfillment === 'DELIVERY' &&
    (feeValue(selectedFee) !== feeValue(feeInput(order.fee_total)) ||
      selectedZone !== (order.delivery_zone_id ?? ''));
  const eligible =
    order &&
    profile?.permissions.includes('sales.order.confirm') &&
    ['DRAFT', 'RETURNED'].includes(order.status) &&
    selectedCustomer === (order.customer_id ?? '') &&
    // DLV-02a: credit is allowed for pickup and delivery (registered customer only).
    (order.settlement_intent === 'CASH' ||
      (order.settlement_intent === 'CREDIT' && Boolean(order.customer_id))) &&
    selectedIntent === order.settlement_intent &&
    selectedFulfillment === order.fulfillment_type &&
    !feeChanged &&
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
    <section className="stack" aria-label="Konfirmasi pesanan" aria-busy={busy}>
      <HeaderActions>
        <IconLink icon="back" label="Daftar penjualan" href="/sales/orders" />
        <IconLink icon="cashier" label="Kembali ke kasir" href={{ pathname: '/pos' }} />
      </HeaderActions>
      {linked && accessToken ? <RunOnce run={() => void load()} /> : null}
      {linked ? null : (
        <div className="card filter-form">
          <div className="field">
            <label htmlFor="confirm-order-id">Kode pesanan</label>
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
            />
          </div>
          <div className="filter-actions">
            <Button disabled={busy || !accessToken} onClick={() => void load()}>
              Muat pesanan
            </Button>
          </div>
        </div>
      )}
      <div role="status" aria-live="polite">
        {message}
      </div>
      {order && (
        <>
          <section className="card stack" aria-label="Ringkasan pesanan">
            <div className="section-head">
              <h2>{order.document_no}</h2>
              <StatusBadge status={order.status}>{salesStateName(order.status)}</StatusBadge>
            </div>
            <dl>
              <div>
                <dt>Pelanggan</dt>
                <dd>
                  {order.customer_name ?? (order.customer_id ? 'Pelanggan terdaftar' : 'Walk-in')}
                </dd>
              </div>
              <div>
                <dt>Penyerahan</dt>
                <dd>{order.fulfillment_type === 'DELIVERY' ? 'Diantar' : 'Diambil'}</dd>
              </div>
              {order.fulfillment_type === 'DELIVERY' && (
                <div>
                  <dt>Ongkir (termasuk total)</dt>
                  <dd>Rp {formatSalesDecimal(feeInput(order.fee_total) || '0', 'id-ID')}</dd>
                </div>
              )}
              <div data-tip="Pilihan ini belum berarti uang diterima.">
                <dt>Cara pelunasan</dt>
                <dd>
                  {order.settlement_intent === 'CASH'
                    ? 'Tunai'
                    : order.settlement_intent === 'CREDIT'
                      ? 'Kredit'
                      : 'Belum dipilih'}
                </dd>
              </div>
              <div>
                <dt>Total</dt>
                <dd>
                  <strong>Rp {formatSalesDecimal(order.grand_total, 'id-ID')}</strong>
                </dd>
              </div>
            </dl>
            <ul className="row-list">
              {order.items.map((l) => (
                <li key={l.id}>
                  <span className="row-title">
                    <strong>{l.product_name}</strong>
                    <span className="muted">{l.sku}</span>
                  </span>
                  <span className="num">
                    {formatSalesDecimal(l.qty, 'id-ID')} {l.unit_code}
                  </span>
                </li>
              ))}
            </ul>
          </section>
          {['DRAFT', 'RETURNED'].includes(order.status) &&
            profile?.permissions.includes('sales.order.update') && (
              <fieldset className="card form-grid" disabled={busy}>
                <legend>Pilihan pelunasan dan penyerahan</legend>
                <div className="filter-form wide">
                  <div className="field">
                    <label htmlFor="confirm-customer-search">Cari pelanggan</label>{' '}
                    <input
                      id="confirm-customer-search"
                      value={customerSearch}
                      maxLength={100}
                      onChange={(e) => setCustomerSearch(e.target.value)}
                    />
                  </div>{' '}
                  <IconButton
                    icon="search"
                    label="Cari pelanggan aktif"
                    disabled={customerSearch.trim().length < 2}
                    onClick={() => void searchCustomers()}
                  />
                </div>
                <div className="field">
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
                </div>
                <div className="field">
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
                </div>
                <div className="field">
                  <label htmlFor="confirm-fulfillment">Penyerahan pesanan</label>{' '}
                  <select
                    id="confirm-fulfillment"
                    value={selectedFulfillment}
                    onChange={(e) => setSelectedFulfillment(e.target.value)}
                  >
                    <option value="PICKUP">Diambil</option>
                    <option value="DELIVERY">Diantar</option>
                  </select>
                </div>
                {selectedFulfillment === 'DELIVERY' && zones.length > 0 && (
                  <div className="field">
                    <label htmlFor="confirm-delivery-zone">Zona ongkir</label>{' '}
                    <select
                      id="confirm-delivery-zone"
                      value={selectedZone}
                      onChange={(e) => {
                        setSelectedZone(e.target.value);
                        const zone = zones.find((z) => z.id === e.target.value);
                        if (zone) setSelectedFee(feeInput(zone.fee));
                      }}
                    >
                      <option value="">Tanpa zona (ketik ongkir)</option>
                      {zones.map((z) => (
                        <option key={z.id} value={z.id}>
                          {z.name} - Rp {feeInput(z.fee) || '0'}
                        </option>
                      ))}
                    </select>
                    <small className="tip-text">
                      Ongkir boleh dinaikkan; di bawah tarif zona perlu Pemeriksa.
                    </small>
                  </div>
                )}
                {selectedFulfillment === 'DELIVERY' && (
                  <div className="field">
                    <label htmlFor="confirm-delivery-fee">Ongkir (Rp, kosongkan bila gratis)</label>{' '}
                    <input
                      id="confirm-delivery-fee"
                      inputMode="numeric"
                      maxLength={16}
                      value={selectedFee}
                      onChange={(e) => setSelectedFee(e.target.value.replace(/\D/gu, ''))}
                    />
                  </div>
                )}
                <Button
                  disabled={!selectedIntent}
                  data-tip="Menyimpan pilihan menghitung ulang konsep memakai harga standar sesuai waktu konsep. Pengajuan harga manual versi lama harus ditinjau dan diajukan ulang."
                  onClick={() => void saveIntent()}
                >
                  Hitung ulang konsep dan simpan pilihan
                </Button>
              </fieldset>
            )}
          {['DRAFT', 'CONFIRMED', 'APPROVED'].includes(order.status) &&
            profile?.permissions.includes('sales.order.cancel') && (
              <fieldset className="card form-grid" disabled={busy}>
                <legend>Pembatalan pesanan</legend>
                <p className="muted">
                  Pembatalan melepas stok yang dicadangkan pesanan ini. Hanya tersedia sebelum
                  pembayaran, pembukuan, dan pemenuhan.
                </p>
                <div className="field">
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
                </div>
                {!cancelReasons.length && <p>Belum ada alasan pembatalan aktif yang tersedia.</p>}
                <div className="field">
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
                </div>
                {cancelReview ? (
                  <>
                    <Notice>
                      Pesanan {order.document_no} akan dibatalkan dengan alasan yang dipilih.
                      Cadangan stoknya akan dilepas.
                    </Notice>
                    <Button onClick={() => void cancel()}>Ya, batalkan pesanan ini</Button>{' '}
                    <Button className="secondary" onClick={() => setCancelReview(false)}>
                      Kembali
                    </Button>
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
              setSelectedFee(feeInput(saved.fee_total));
              setSelectedZone(saved.delivery_zone_id ?? '');
              setSelectedCustomer(saved.customer_id ?? '');
              setMessage('Pemulihan tercatat. Status pesanan terkini: ' + saved.status + '.');
            }}
          />
          {order.settlement_intent === 'CREDIT' &&
            ['DRAFT', 'RETURNED'].includes(order.status) &&
            (!order.customer_id ? (
              <Notice kind="error">
                Penjualan kredit hanya untuk pelanggan terdaftar. Pilih pelanggan (bukan walk-in),
                lalu simpan pilihan.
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
              selectedCustomer !== (order.customer_id ?? '') ||
              feeChanged) && (
              <Notice>
                Simpan pilihan pelanggan, pelunasan, penyerahan dan ongkir sebelum mengonfirmasi
                pesanan.
              </Notice>
            )}
          {eligible && !order.customer_id && (
            <Notice>
              Pesanan tanpa pelanggan tidak dapat dibukukan menjadi faktur. Untuk pembeli tanpa
              nama, pilih pelanggan &quot;Umum&quot; dan simpan pilihan sebelum konfirmasi.
            </Notice>
          )}
          {eligible ? (
            <p className="page-actions">
              <Button disabled={busy} onClick={() => void confirm()}>
                Konfirmasi pesanan
              </Button>
            </p>
          ) : ['CONFIRMED', 'APPROVED'].includes(order.status) ? (
            <SalesPostPanel
              key={order.id + ':' + order.version_no}
              order={order}
              request={request}
              onPosted={(receipt) => {
                setPosted(receipt);
                setMessage(salesPostedMessage(receipt));
                void request<Order>('/api/v1/sales-orders/' + order.id)
                  .then((r) => setOrder(r.data))
                  .catch(() => undefined);
              }}
            />
          ) : order.status === 'POSTED' ? (
            <PostedNextSteps
              orderId={order.id}
              delivery={order.fulfillment_type === 'DELIVERY'}
              credit={order.settlement_intent === 'CREDIT'}
              receipt={posted?.id === order.id ? posted : null}
              permissions={profile?.permissions ?? []}
            />
          ) : (
            <Notice>
              Order ini tidak dapat dikonfirmasi dari bagian ini. Status tersimpan dapat ditinjau
              melalui daftar penjualan.
            </Notice>
          )}
        </>
      )}
    </section>
  );
}
