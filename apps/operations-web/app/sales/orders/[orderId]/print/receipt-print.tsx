'use client';

import Link from 'next/link';
import { Button, Notice, PageShell } from '@tbpsr/ui';
import { useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { AppHeader } from '../../../../components/app-header';
import { Protected } from '../../../../components/protected';
import { ApiError, apiRequest } from '../../../../lib/api';
import { useLocale, type Locale } from '../../../../lib/i18n';
import { printDocument } from '../../../../lib/print-document';
import { useSession } from '../../../../providers';
import { formatSalesDecimal } from '../../sales-decimal';
import styles from './receipt.module.css';

// PRINT-01 (Owner decisions 2026-11-19: NEXT-01, NEXT-03 thermal 80 mm). The cashier presses
// "Cetak struk"; the server records the copy (asli/salinan) and returns the receipt from the posted
// invoice; the browser then opens the print dialog. Reloading this page never prints by itself,
// so no copy is counted without a press.

type Line = {
  line_no: number;
  description: string;
  qty: string;
  unit: string;
  unit_price: string;
  discount_amount: string;
  line_total: string;
};
export type Receipt = {
  print_id: string;
  copy_no: number;
  reprint: boolean;
  printed_at: string;
  printed_by: string;
  store: {
    company_name: string;
    branch_name: string;
    address_lines: string[];
    phone: string | null;
  };
  invoice: {
    document_no: string;
    order_no: string;
    posted_at: string;
    cashier: string;
    customer_name: string | null;
    due_date?: string | null;
  };
  lines: Line[];
  totals: {
    lines_total: string;
    delivery_fee?: string;
    adjustment: string;
    tax: string;
    total: string;
    paid: string;
    remaining: string;
  };
  payments: {
    method_name: string;
    amount: string;
    tendered: string | null;
    change: string | null;
    reference_no: string | null;
  }[];
};

const text = {
  'id-ID': {
    title: 'Cetak struk',
    intro:
      'Tekan Cetak struk untuk mencetak di printer thermal 80 mm. Setiap cetakan dicatat; cetakan kedua dan seterusnya bertanda SALINAN.',
    reason: 'Alasan cetak ulang (boleh kosong)',
    print: 'Cetak struk',
    printing: 'Menyiapkan struk…',
    back: 'Kembali ke penjualan',
    copy: (n: number) => `SALINAN KE-${n}`,
    original: 'ASLI',
    invoice: 'No. faktur',
    order: 'No. pesanan',
    date: 'Tanggal',
    cashier: 'Kasir',
    customer: 'Pelanggan',
    walkIn: 'Umum',
    subtotal: 'Subtotal',
    fee: 'Ongkir',
    adjustment: 'Pembulatan',
    tax: 'Pajak',
    total: 'TOTAL',
    paid: 'Dibayar',
    tendered: 'Uang diterima',
    change: 'Kembali',
    remaining: 'Sisa tagihan',
    due: 'Jatuh tempo',
    reference: 'Ref.',
    thanks: 'Terima kasih atas kunjungan Anda',
    printedBy: (name: string, at: string) => `Dicetak ${at} oleh ${name}`,
    notPosted: 'Struk hanya bisa dicetak setelah penjualan dibukukan.',
    forbidden: 'Anda belum punya izin mencetak struk.',
    missing: 'Penjualan ini tidak ditemukan atau di luar akses Anda.',
    unknown: 'Struk belum bisa disiapkan. Coba tekan Cetak struk lagi.',
  },
  'en-US': {
    title: 'Print receipt',
    intro:
      'Press Print receipt to print on an 80 mm thermal printer. Every print is recorded; the second and later prints are marked COPY.',
    reason: 'Reprint reason (optional)',
    print: 'Print receipt',
    printing: 'Preparing receipt…',
    back: 'Back to the sale',
    copy: (n: number) => `COPY ${n}`,
    original: 'ORIGINAL',
    invoice: 'Invoice no.',
    order: 'Order no.',
    date: 'Date',
    cashier: 'Cashier',
    customer: 'Customer',
    walkIn: 'Walk-in',
    subtotal: 'Subtotal',
    fee: 'Delivery fee',
    adjustment: 'Rounding',
    tax: 'Tax',
    total: 'TOTAL',
    paid: 'Paid',
    tendered: 'Cash received',
    change: 'Change',
    remaining: 'Balance due',
    due: 'Due date',
    reference: 'Ref.',
    thanks: 'Thank you for your visit',
    printedBy: (name: string, at: string) => `Printed ${at} by ${name}`,
    notPosted: 'A receipt can only be printed after the sale is posted.',
    forbidden: 'You do not have permission to print receipts.',
    missing: 'This sale was not found or is outside your access.',
    unknown: 'The receipt could not be prepared. Press Print receipt again.',
  },
} as const;
type Problem = 'notPosted' | 'forbidden' | 'missing' | 'unknown';

// Whole rupiah on paper ("130.000"); cents are shown only when the invoice has them.
const rupiah = (value: string, locale: Locale) =>
  formatSalesDecimal(value.replace(/\.00$/u, ''), locale);
const isZero = (value: string) => /^-?0+(?:\.0+)?$/u.test(value);

export function ReceiptBody({ receipt, locale }: { receipt: Receipt; locale: Locale }) {
  const t = locale === 'en-US' ? text['en-US'] : text['id-ID'];
  const when = (iso: string) =>
    new Intl.DateTimeFormat(locale, {
      dateStyle: 'short',
      timeStyle: 'short',
      timeZone: 'Asia/Jakarta',
    }).format(new Date(iso));
  return (
    <article className={styles.receipt} aria-label={t.title} data-testid="receipt-80mm">
      <div className={styles.center}>
        {/* Logo hitam: printer struk thermal hanya mencetak satu warna. */}
        <img
          className={styles.logo}
          src="/brand/mark-putra-sr-black.png"
          alt=""
          width="64"
          height="56"
        />
        <div className={styles.store}>{receipt.store.company_name}</div>
        <div>{receipt.store.branch_name}</div>
        {receipt.store.address_lines.map((line) => (
          <div key={line} className={styles.muted}>
            {line}
          </div>
        ))}
        {receipt.store.phone ? <div className={styles.muted}>{receipt.store.phone}</div> : null}
      </div>
      <div className={styles.copy}>{receipt.reprint ? t.copy(receipt.copy_no) : t.original}</div>
      <div className={styles.row}>
        <span>{t.invoice}</span>
        <span>{receipt.invoice.document_no}</span>
      </div>
      <div className={styles.row}>
        <span>{t.order}</span>
        <span>{receipt.invoice.order_no}</span>
      </div>
      <div className={styles.row}>
        <span>{t.date}</span>
        <span>{when(receipt.invoice.posted_at)}</span>
      </div>
      <div className={styles.row}>
        <span>{t.cashier}</span>
        <span>{receipt.invoice.cashier}</span>
      </div>
      <div className={styles.row}>
        <span>{t.customer}</span>
        <span>{receipt.invoice.customer_name ?? t.walkIn}</span>
      </div>
      <hr className={styles.rule} />
      {receipt.lines.map((line) => (
        <div key={line.line_no} className={styles.item}>
          <div className={styles.name}>{line.description}</div>
          <div className={styles.row}>
            <span>
              {formatSalesDecimal(line.qty, locale)} {line.unit} × {rupiah(line.unit_price, locale)}
              {isZero(line.discount_amount) ? '' : ` − ${rupiah(line.discount_amount, locale)}`}
            </span>
            <span>{rupiah(line.line_total, locale)}</span>
          </div>
        </div>
      ))}
      <hr className={styles.rule} />
      <div className={styles.row}>
        <span>{t.subtotal}</span>
        <span>{rupiah(receipt.totals.lines_total, locale)}</span>
      </div>
      {!receipt.totals.delivery_fee || isZero(receipt.totals.delivery_fee) ? null : (
        <div className={styles.row}>
          <span>{t.fee}</span>
          <span>{rupiah(receipt.totals.delivery_fee, locale)}</span>
        </div>
      )}
      {isZero(receipt.totals.adjustment) ? null : (
        <div className={styles.row}>
          <span>{t.adjustment}</span>
          <span>{rupiah(receipt.totals.adjustment, locale)}</span>
        </div>
      )}
      {isZero(receipt.totals.tax) ? null : (
        <div className={styles.row}>
          <span>{t.tax}</span>
          <span>{rupiah(receipt.totals.tax, locale)}</span>
        </div>
      )}
      <div className={`${styles.row} ${styles.total}`}>
        <span>{t.total}</span>
        <span>Rp {rupiah(receipt.totals.total, locale)}</span>
      </div>
      {receipt.payments.map((payment, index) => (
        <div key={`${payment.method_name}-${index}`}>
          <div className={styles.row}>
            <span>{payment.method_name}</span>
            <span>{rupiah(payment.amount, locale)}</span>
          </div>
          {payment.tendered ? (
            <div className={styles.row}>
              <span>{t.tendered}</span>
              <span>{rupiah(payment.tendered, locale)}</span>
            </div>
          ) : null}
          {payment.change && !isZero(payment.change) ? (
            <div className={styles.row}>
              <span>{t.change}</span>
              <span>{rupiah(payment.change, locale)}</span>
            </div>
          ) : null}
          {payment.reference_no ? (
            <div className={styles.muted}>
              {t.reference} {payment.reference_no}
            </div>
          ) : null}
        </div>
      ))}
      {isZero(receipt.totals.remaining) ? null : (
        <div className={styles.row}>
          <span>{t.remaining}</span>
          <span>{rupiah(receipt.totals.remaining, locale)}</span>
        </div>
      )}
      {!isZero(receipt.totals.remaining) && receipt.invoice.due_date ? (
        <div className={styles.row}>
          <span>{t.due}</span>
          <span>{receipt.invoice.due_date}</span>
        </div>
      ) : null}
      <hr className={styles.rule} />
      <div className={styles.center}>{t.thanks}</div>
      <div className={`${styles.center} ${styles.muted}`}>
        {t.printedBy(receipt.printed_by, when(receipt.printed_at))}
      </div>
    </article>
  );
}

export function ReceiptPrint({ orderId }: { orderId: string }) {
  const { locale } = useLocale();
  const t = locale === 'en-US' ? text['en-US'] : text['id-ID'];
  const { accessToken, profile } = useSession();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  // One key per press; a retry after an uncertain result reuses it (no extra copy).
  const intent = useRef<string | null>(null);
  const paper = useRef<HTMLDivElement>(null);

  async function print() {
    if (busy) return;
    setProblem(null);
    setBusy(true);
    intent.current ??= crypto.randomUUID();
    try {
      const response = await apiRequest<Receipt>(
        `/api/v1/sales-orders/${encodeURIComponent(orderId)}/receipt-prints`,
        {
          accessToken: accessToken!,
          companyId: profile!.session.context.company_id,
          method: 'POST',
          idempotencyKey: intent.current,
          body: { layout: 'THERMAL_80', reason: reason.trim() || null },
        },
      );
      intent.current = null;
      // On the page before the dialog opens: a slow computer must never print without the receipt.
      flushSync(() => setReceipt(response.data));
      void printDocument(() => paper.current, { rollWidthMm: 80 });
    } catch (error) {
      if (error instanceof ApiError && (error.status ?? 500) < 500) {
        intent.current = null;
        setProblem(
          error.code === 'STATE_CONFLICT'
            ? 'notPosted'
            : error.status === 403
              ? 'forbidden'
              : error.status === 404
                ? 'missing'
                : 'unknown',
        );
      } else setProblem('unknown');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Protected permission="sales.invoice.print">
      <AppHeader />
      <PageShell eyebrow="PRINT-01" title={t.title}>
        <p>
          <Link
            className="button-link secondary-link"
            href={{ pathname: `/sales/orders/${orderId}` }}
          >
            {t.back}
          </Link>
        </p>
        <section className="card stack">
          <p>{t.intro}</p>
          {problem ? <Notice kind="error">{t[problem]}</Notice> : null}
          <div className="field">
            <label htmlFor="reprint-reason">{t.reason}</label>
            <input
              id="reprint-reason"
              maxLength={160}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
          </div>
          <div className="page-actions">
            <Button type="button" disabled={busy} onClick={() => void print()}>
              {busy ? t.printing : t.print}
            </Button>
          </div>
        </section>
        {receipt ? (
          <div ref={paper} className={styles.paper}>
            <ReceiptBody receipt={receipt} locale={locale} />
          </div>
        ) : null}
      </PageShell>
    </Protected>
  );
}
