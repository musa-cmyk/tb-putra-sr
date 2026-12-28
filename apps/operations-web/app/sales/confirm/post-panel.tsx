'use client';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Button, Notice } from '@tbpsr/ui';
import { useSession } from '../../providers';
import { ApiError, apiRequest } from '../../lib/api';
import { formatSalesDecimal } from '../orders/sales-decimal';
import type { Order } from './workspace';
import { CreditFacts, type CreditCheck } from '../orders/[orderId]/credit/sales-credit';

type Request = <T>(
  path: string,
  options?: {
    method?: 'POST' | 'PATCH';
    body?: unknown;
    idempotencyKey?: string;
    expectedVersion?: number;
  },
) => ReturnType<typeof apiRequest<T>>;

export interface SalesPostReceipt {
  id: string;
  status: 'POSTED';
  version_no: number;
  grand_total: string;
  settlement_intent?: 'CASH' | 'CREDIT';
  invoice: {
    id: string;
    document_no: string;
    invoice_date: string;
    due_date?: string;
    original_amount: string;
    remaining_amount: string;
    payment_status: 'UNPAID';
  };
  cost_of_goods_sold: string | null;
  fulfillment_type?: 'PICKUP' | 'DELIVERY';
}

/** SAL-07 posting (SIP-A; DLV-02a for delivery): invoice and receivable in one server command. */
export const salesPostedMessage = (receipt: SalesPostReceipt) =>
  receipt.fulfillment_type === 'DELIVERY'
    ? 'Faktur ' +
      (receipt.settlement_intent === 'CREDIT' ? 'kredit ' : '') +
      receipt.invoice.document_no +
      ' terbit sebesar ' +
      formatSalesDecimal(receipt.invoice.original_amount, 'id-ID') +
      (receipt.settlement_intent === 'CREDIT'
        ? ', jatuh tempo ' + (receipt.invoice.due_date ?? '-')
        : '') +
      '. Barang diantar: stok tetap ditahan di gudang dan baru keluar saat barang diberangkatkan.'
    : receipt.settlement_intent === 'CREDIT'
      ? 'Faktur kredit ' +
        receipt.invoice.document_no +
        ' terbit sebesar ' +
        formatSalesDecimal(receipt.invoice.original_amount, 'id-ID') +
        ', jatuh tempo ' +
        (receipt.invoice.due_date ?? '-') +
        '. Stok sudah keluar dan utang pelanggan tercatat. Pelanggan membayar nanti lewat menu Pembayaran.'
      : 'Faktur ' +
        receipt.invoice.document_no +
        ' terbit sebesar ' +
        formatSalesDecimal(receipt.invoice.original_amount, 'id-ID') +
        '. Stok sudah keluar dan piutang tercatat. Status pembayaran: belum dibayar — catat pembayaran tunai untuk melunasinya.';
export function SalesPostPanel({
  order,
  request,
  onPosted,
}: {
  order: Order;
  request: Request;
  onPosted: (receipt: SalesPostReceipt) => void;
}) {
  const { profile, accessToken } = useSession(),
    [review, setReview] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [creditLimited, setCreditLimited] = useState(false),
    [credit, setCredit] = useState<CreditCheck | null>(null);
  const isCredit = order.settlement_intent === 'CREDIT';
  const context = profile?.session.context;
  // CRD-01b: limit, debt and due date of a credit sale, recomputed by the server.
  useEffect(() => {
    if (!isCredit || !['CONFIRMED', 'APPROVED'].includes(order.status)) return;
    if (!accessToken || !context?.branch_id || !context.warehouse_id || !context.counter_id) return;
    let live = true;
    apiRequest<CreditCheck>('/api/v1/sales-orders/' + order.id + '/credit-check', {
      accessToken,
      companyId: context.company_id,
      posContext: {
        branch_id: context.branch_id,
        warehouse_id: context.warehouse_id,
        counter_id: context.counter_id,
      },
    })
      .then((r) => {
        if (live) setCredit(r.data);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [isCredit, order.id, order.status, order.version_no, accessToken, context]);
  // One key per order version, so a retry after a lost response cannot post twice.
  const intent = useRef<{ fingerprint: string; key: string } | null>(null);
  if (
    !['CONFIRMED', 'APPROVED'].includes(order.status) ||
    !profile?.permissions.includes('sales.order.post')
  )
    return null;
  if (
    !['PICKUP', 'DELIVERY'].includes(order.fulfillment_type) ||
    (order.settlement_intent !== 'CASH' && order.settlement_intent !== 'CREDIT')
  )
    return <Notice>Cara penyerahan atau pelunasan pesanan ini belum dapat dibukukan.</Notice>;
  const delivery = order.fulfillment_type === 'DELIVERY';
  const creditPage = { pathname: '/sales/orders/' + order.id + '/credit' };
  const creditBlocked = isCredit && (creditLimited || Boolean(credit?.needs_override));
  if (!order.customer_id)
    return (
      <Notice kind="error">
        Pesanan ini belum memiliki pelanggan sehingga faktur tidak dapat diterbitkan. Batalkan lalu
        buat ulang dengan pelanggan &quot;Umum&quot; untuk pembeli tanpa nama.
      </Notice>
    );
  async function submit() {
    if (busy || !review) return;
    const fingerprint = order.id + ':' + order.version_no;
    if (!intent.current || intent.current.fingerprint !== fingerprint)
      intent.current = { fingerprint, key: crypto.randomUUID() };
    setBusy(true);
    setError('');
    try {
      const result = (
        await request<SalesPostReceipt>('/api/v1/sales-orders/' + order.id + '/post', {
          method: 'POST',
          body: { expected_version: order.version_no },
          idempotencyKey: intent.current.key,
        })
      ).data;
      setReview(false);
      onPosted(result);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'CREDIT_LIMIT_EXCEEDED') setCreditLimited(true);
      setError(
        e instanceof ApiError
          ? e.message
          : 'Hasil pembukuan belum diketahui. Muat ulang pesanan sebelum mencoba lagi; pembukuan yang sama tidak akan tercatat dua kali.',
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <fieldset className="card stack" disabled={busy} aria-busy={busy}>
      <legend>Bukukan penjualan</legend>
      {delivery ? (
        <p>
          Pembukuan menerbitkan faktur dan mencatat piutang sebesar total pesanan. Barang{' '}
          <strong>diantar</strong>: stok tetap ditahan di gudang dan baru keluar saat barang
          diberangkatkan. Setelah dibukukan, pesanan tidak dapat diubah atau dibatalkan dari sini.
        </p>
      ) : (
        <p>
          Pembukuan menerbitkan faktur, mengeluarkan stok dari gudang, dan mencatat piutang sebesar
          total pesanan. Setelah dibukukan, pesanan tidak dapat diubah atau dibatalkan dari sini.
        </p>
      )}
      {isCredit && (
        <>
          <p>
            Penjualan <strong>kredit / tempo</strong>: pelanggan membayar nanti. Batas kredit dan
            faktur yang telat dibayar diperiksa lagi saat pembukuan.
          </p>
          {credit && <CreditFacts data={credit} locale="id-ID" />}
        </>
      )}
      {error && <Notice kind="error">{error}</Notice>}
      {creditBlocked ? (
        <Notice kind="error">
          Penjualan kredit ini perlu persetujuan Pemeriksa sebelum bisa dibukukan.{' '}
          <Link href={creditPage}>Minta persetujuan Pemeriksa</Link>, atau batalkan pesanan lalu
          buat ulang dengan pembayaran tunai.
        </Notice>
      ) : review ? (
        <>
          <Notice>
            Pesanan {order.document_no} sebesar {formatSalesDecimal(order.grand_total, 'id-ID')}{' '}
            akan dibukukan menjadi faktur
            {isCredit && credit?.due_date_if_posted_today
              ? ' kredit dengan jatuh tempo ' + credit.due_date_if_posted_today
              : ''}
            .
          </Notice>
          <p className="page-actions">
            <Button onClick={() => void submit()}>Ya, bukukan dan terbitkan faktur</Button>
            <Button className="secondary" onClick={() => setReview(false)}>
              Kembali
            </Button>
          </p>
        </>
      ) : (
        <Button onClick={() => setReview(true)}>Tinjau pembukuan penjualan</Button>
      )}
    </fieldset>
  );
}
