'use client';
import { useRef, useState } from 'react';
import { Button, Notice } from '@tbpsr/ui';
import { useSession } from '../../providers';
import { ApiError, type apiRequest } from '../../lib/api';
import { formatSalesDecimal } from '../orders/sales-decimal';
import type { Order } from './workspace';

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
  invoice: {
    id: string;
    document_no: string;
    invoice_date: string;
    original_amount: string;
    remaining_amount: string;
    payment_status: 'UNPAID';
  };
  cost_of_goods_sold: string | null;
}

/** SAL-07 pickup posting (SIP-A): invoice, stock out and receivable in one server command. */
export const salesPostedMessage = (receipt: SalesPostReceipt) =>
  'Faktur ' +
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
  const { profile } = useSession(),
    [review, setReview] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  // One key per order version, so a retry after a lost response cannot post twice.
  const intent = useRef<{ fingerprint: string; key: string } | null>(null);
  if (
    !['CONFIRMED', 'APPROVED'].includes(order.status) ||
    !profile?.permissions.includes('sales.order.post')
  )
    return null;
  if (order.fulfillment_type !== 'PICKUP' || order.settlement_intent !== 'CASH')
    return (
      <Notice>
        Posting dari kasir baru tersedia untuk pesanan tunai yang diambil sendiri. Pesanan antar dan
        kredit diposting lewat alurnya masing-masing.
      </Notice>
    );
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
      setError(
        e instanceof ApiError
          ? e.message
          : 'Hasil posting belum diketahui. Muat ulang pesanan sebelum mencoba lagi; posting yang sama tidak akan tercatat dua kali.',
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <fieldset disabled={busy} aria-busy={busy}>
      <legend>Posting penjualan</legend>
      <p>
        Posting menerbitkan faktur, mengeluarkan stok dari gudang, dan mencatat piutang sebesar
        total pesanan. Setelah diposting, pesanan tidak dapat diubah atau dibatalkan dari sini.
      </p>
      {error && <Notice kind="error">{error}</Notice>}
      {review ? (
        <>
          <Notice>
            Pesanan {order.document_no} sebesar {formatSalesDecimal(order.grand_total, 'id-ID')}{' '}
            akan diposting menjadi faktur.
          </Notice>
          <Button onClick={() => void submit()}>Ya, posting dan terbitkan faktur</Button>{' '}
          <Button onClick={() => setReview(false)}>Kembali</Button>
        </>
      ) : (
        <Button onClick={() => setReview(true)}>Tinjau posting penjualan</Button>
      )}
    </fieldset>
  );
}
