'use client';
import Link from 'next/link';
import { useId, useRef, useState } from 'react';
import { formatSalesDecimal } from '../sales/orders/sales-decimal';
import {
  CASH_CLOSED_MESSAGE,
  newQuickKeys,
  QuickCashStop,
  quickCashErrorText,
  runQuickCash,
  type QuickCashPort,
  type QuickKeys,
  type QuickResult,
  type QuickStep,
} from './quick-cash';

const stepLabel: Record<QuickStep, string> = {
  check: 'Memeriksa total dan kas…',
  customer: 'Mengisi pelanggan Umum, tunai, ambil di toko…',
  confirm: 'Mengonfirmasi pesanan…',
  post: 'Membukukan penjualan…',
  pay: 'Mencatat pembayaran tunai…',
};
const rp = (value: string) => 'Rp' + formatSalesDecimal(value, 'id-ID');

/** POS-QUICK-01: cash in → total, change and receipt, with the cart saved first when needed. */
export function QuickCashPanel({
  port,
  disabled,
  estimate,
  prepare,
  onNewSale,
}: {
  port: QuickCashPort;
  disabled: boolean;
  /** Server total of the saved draft, when the screen has no unsaved change. */
  estimate: string | null;
  /** Saves the cart when needed and returns the saved draft's id, or null when saving failed. */
  prepare: () => Promise<string | null>;
  onNewSale: () => void;
}) {
  const id = useId();
  const [tendered, setTendered] = useState('');
  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState<QuickStep | null>(null);
  const [error, setError] = useState<{ text: string; saleRecorded: boolean } | null>(null);
  const [result, setResult] = useState<(QuickResult & { orderId: string }) | null>(null);
  const keys = useRef<QuickKeys | null>(null);

  async function pay() {
    if (busy) return;
    setBusy(true);
    setError(null);
    let lastStep: QuickStep | null = null;
    try {
      const orderId = await prepare();
      if (!orderId) return;
      if (keys.current?.orderId !== orderId) keys.current = newQuickKeys(orderId);
      const done = await runQuickCash(port, keys.current, tendered, (next) => {
        lastStep = next;
        setStep(next);
      });
      setResult({ ...done, orderId });
    } catch (e) {
      setError({
        text: quickCashErrorText(e, e instanceof QuickCashStop ? e.step : lastStep),
        saleRecorded: e instanceof QuickCashStop && e.saleRecorded,
      });
    } finally {
      setBusy(false);
      setStep(null);
    }
  }

  if (result)
    return (
      <section aria-labelledby={id + '-done'} className="quick-cash quick-cash-done">
        <h3 id={id + '-done'}>Pembayaran selesai</h3>
        <dl aria-live="polite">
          <div>
            <dt>Nota</dt>
            <dd>{result.invoiceNo}</dd>
          </div>
          <div>
            <dt>Total</dt>
            <dd>{rp(result.total)}</dd>
          </div>
          <div>
            <dt>Uang diterima</dt>
            <dd>{rp(result.tendered)}</dd>
          </div>
          <div className="quick-cash-change">
            <dt>Kembalian</dt>
            <dd>{rp(result.change)}</dd>
          </div>
        </dl>
        <div className="quick-cash-actions">
          <Link
            className="button-link"
            href={{ pathname: `/sales/orders/${result.orderId}/print` }}
          >
            Cetak struk
          </Link>
          <button
            type="button"
            className="secondary"
            onClick={() => {
              setResult(null);
              setTendered('');
              keys.current = null;
              onNewSale();
            }}
          >
            Transaksi baru
          </button>
        </div>
      </section>
    );

  return (
    <section aria-labelledby={id + '-title'} className="quick-cash">
      <h3 id={id + '-title'}>Bayar cepat (tunai)</h3>
      <p className="quick-cash-note">
        Pelanggan Umum, barang diambil di toko. Untuk pelanggan lain, diantar, atau kredit, simpan
        konsep lalu lanjutkan di menu Penjualan.
      </p>
      {estimate ? (
        <p className="quick-cash-total">
          Total: <strong>{rp(estimate)}</strong>
        </p>
      ) : (
        <p className="quick-cash-note">Total dihitung server saat Bayar ditekan.</p>
      )}
      <label htmlFor={id + '-cash'}>Uang diterima (Rp)</label>
      <input
        id={id + '-cash'}
        inputMode="numeric"
        autoComplete="off"
        value={tendered}
        disabled={busy}
        onChange={(event) => setTendered(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') void pay();
        }}
      />
      <button
        type="button"
        disabled={disabled || busy || !tendered.trim()}
        onClick={() => void pay()}
      >
        {busy ? 'Memproses…' : 'Bayar'}
      </button>
      <p aria-live="polite" className="quick-cash-note">
        {step ? stepLabel[step] : ''}
      </p>
      {error ? (
        <p role="alert" className="quick-cash-error">
          {error.text}{' '}
          {error.saleRecorded ? <Link href="/payments/receipts">Buka Pembayaran</Link> : null}
          {error.text === CASH_CLOSED_MESSAGE ? (
            <Link href={{ pathname: '/cash/sessions/new' }} target="_blank">
              Buka kas
            </Link>
          ) : null}
        </p>
      ) : null}
    </section>
  );
}
