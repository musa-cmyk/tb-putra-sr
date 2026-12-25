import Link from 'next/link';
import { Notice } from '@tbpsr/ui';
import type { SalesPostReceipt } from './post-panel';

/** POS-GUIDE-01: a posted sale says what to do next instead of ending on a closed page. */
export function PostedNextSteps({
  orderId,
  delivery,
  credit,
  receipt,
  permissions,
}: {
  orderId: string;
  delivery: boolean;
  credit: boolean;
  /** Only known right after posting; the payment pages are then filled in. */
  receipt: SalesPostReceipt | null;
  permissions: readonly string[];
}) {
  const can = (code: string) => permissions.includes(code);
  const invoice = receipt?.invoice.document_no;
  const amount = receipt?.invoice.original_amount;
  const query = invoice && amount ? { invoice, amount } : undefined;
  const pay = !credit && can('payment.receipt.create');
  return (
    <section aria-label="Langkah berikutnya">
      <Notice>
        Pesanan sudah dibukukan menjadi faktur{invoice ? ` ${invoice}` : ''}.{' '}
        {credit
          ? 'Pelanggan membayar nanti; pembayarannya dicatat di menu Pembayaran.'
          : 'Langkah berikutnya: terima pembayarannya.'}
        {delivery ? ' Buat surat jalan supaya barang bisa diantar.' : ''}
      </Notice>
      <p className="page-actions">
        {pay ? (
          <>
            <Link
              className="button-link"
              href={{ pathname: '/payments/receipts/new', ...(query ? { query } : {}) }}
            >
              Terima pembayaran tunai
            </Link>
            <Link
              className="button-link"
              href={{ pathname: '/payments/receipts/noncash', ...(query ? { query } : {}) }}
            >
              Bayar transfer / QRIS
            </Link>
          </>
        ) : null}
        {delivery && can('delivery.order.create') ? (
          <Link
            className="button-link"
            href={{ pathname: '/delivery/new', query: { order: orderId } }}
          >
            Buat surat jalan
          </Link>
        ) : null}
        {can('sales.invoice.print') ? (
          <Link
            className="button-link secondary-link"
            href={{ pathname: `/sales/orders/${orderId}/print` }}
          >
            Cetak struk
          </Link>
        ) : null}
      </p>
    </section>
  );
}
