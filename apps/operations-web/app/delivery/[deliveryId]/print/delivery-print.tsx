'use client';

import { Button, Notice, PageShell } from '@tbpsr/ui';
import { useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { AppHeader } from '../../../components/app-header';
import { Protected } from '../../../components/protected';
import { ApiError, apiRequest } from '../../../lib/api';
import { useLocale, type Locale } from '../../../lib/i18n';
import { printDocument } from '../../../lib/print-document';
import { useSession } from '../../../providers';
import styles from './delivery-print.module.css';
import { HeaderActions, IconLink } from '../../../components/tidy';

// DLV-02c (workflow 03-E §13, DLV-BR-14): the warehouse presses "Cetak surat jalan"; the server
// records the copy (asli/salinan) and returns the content from the delivery order and its
// creation snapshot; the browser then opens the print dialog on A5. Reloading this page never
// prints by itself, so no copy is counted without a press.

export type DeliveryPrint = {
  print_id: string;
  copy_no: number;
  reprint: boolean;
  layout: 'A5';
  printed_at: string;
  printed_by: string;
  store: {
    company_name: string;
    branch_name: string;
    address_lines: string[];
    phone: string | null;
  };
  delivery: {
    id: string;
    document_no: string;
    status: string;
    scheduled_date: string | null;
    warehouse_name: string;
    notes: string | null;
    sales_document_no: string;
    invoice_no: string;
    customer_name: string | null;
    recipient_name: string;
    recipient_phone: string;
    address_text: string;
    created_by: string;
  };
  items: { line_no: number; sku: string; name: string; unit: string; qty: string }[];
};

const text = {
  'id-ID': {
    title: 'Cetak surat jalan',
    intro:
      'Tekan Cetak surat jalan untuk mencetak di kertas A5. Setiap cetakan dicatat; cetakan kedua dan seterusnya bertanda SALINAN.',
    reason: 'Alasan cetak ulang (boleh kosong)',
    print: 'Cetak surat jalan',
    printing: 'Menyiapkan surat jalan…',
    back: 'Kembali ke surat jalan',
    doc: 'SURAT JALAN',
    original: 'ASLI',
    copy: (n: number) => `SALINAN KE-${n}`,
    invoice: 'No. faktur',
    sale: 'No. penjualan',
    date: 'Tanggal kirim',
    warehouse: 'Gudang asal',
    customer: 'Pelanggan',
    recipient: 'Penerima',
    address: 'Alamat kirim',
    notes: 'Catatan',
    item: 'Nama barang',
    qty: 'Jumlah',
    unit: 'Satuan',
    check: 'Cek',
    sender: 'Gudang / pengirim',
    driver: 'Sopir',
    receiver: 'Penerima',
    signHint: 'Nama, tanda tangan, tanggal',
    receiverHint: 'Barang diterima lengkap dan baik',
    printedBy: (name: string, at: string) => `Dicetak ${at} oleh ${name}`,
    cancelled: 'Surat jalan yang dibatalkan tidak bisa dicetak.',
    forbidden: 'Anda belum punya izin mencetak surat jalan.',
    missing: 'Surat jalan ini tidak ditemukan atau di luar akses Anda.',
    unknown:
      'Surat jalan belum bisa disiapkan. Tekan Cetak surat jalan lagi; cetakan yang sama tidak dihitung dua kali.',
  },
  'en-US': {
    title: 'Print delivery note',
    intro:
      'Press Print delivery note to print on A5 paper. Every print is recorded; the second and later prints are marked COPY.',
    reason: 'Reprint reason (optional)',
    print: 'Print delivery note',
    printing: 'Preparing delivery note…',
    back: 'Back to the delivery note',
    doc: 'DELIVERY NOTE',
    original: 'ORIGINAL',
    copy: (n: number) => `COPY ${n}`,
    invoice: 'Invoice no.',
    sale: 'Sale no.',
    date: 'Delivery date',
    warehouse: 'From warehouse',
    customer: 'Customer',
    recipient: 'Recipient',
    address: 'Delivery address',
    notes: 'Notes',
    item: 'Item',
    qty: 'Qty',
    unit: 'Unit',
    check: 'Check',
    sender: 'Warehouse / sender',
    driver: 'Driver',
    receiver: 'Recipient',
    signHint: 'Name, signature, date',
    receiverHint: 'Goods received complete and in good order',
    printedBy: (name: string, at: string) => `Printed ${at} by ${name}`,
    cancelled: 'A cancelled delivery note cannot be printed.',
    forbidden: 'You do not have permission to print delivery notes.',
    missing: 'This delivery note was not found or is outside your access.',
    unknown:
      'The delivery note could not be prepared. Press Print delivery note again; the same print is not counted twice.',
  },
} as const;
type Problem = 'cancelled' | 'forbidden' | 'missing' | 'unknown';
const messages = (locale: Locale) => (locale === 'en-US' ? text['en-US'] : text['id-ID']);

export function DeliveryPrintBody({ print, locale }: { print: DeliveryPrint; locale: Locale }) {
  const t = messages(locale);
  const d = print.delivery;
  const when = (iso: string) =>
    new Intl.DateTimeFormat(locale, {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: 'Asia/Jakarta',
    }).format(new Date(iso));
  const day = (date: string) =>
    new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeZone: 'UTC' }).format(
      new Date(`${date}T00:00:00Z`),
    );
  return (
    <article className={styles.sheet} aria-label={t.doc} data-testid="delivery-note-a5">
      <header className={styles.head}>
        <div>
          <div className={styles.store}>{print.store.company_name}</div>
          <div>{print.store.branch_name}</div>
          {print.store.address_lines.map((line) => (
            <div key={line}>{line}</div>
          ))}
          {print.store.phone ? <div>{print.store.phone}</div> : null}
        </div>
        <div className={styles.title}>
          <h2>{t.doc}</h2>
          <div className={styles.number}>{d.document_no}</div>
          <div className={styles.copy}>{print.reprint ? t.copy(print.copy_no) : t.original}</div>
        </div>
      </header>
      <dl className={styles.info}>
        <div>
          <dt>{t.invoice}</dt>
          <dd>{d.invoice_no}</dd>
        </div>
        <div>
          <dt>{t.sale}</dt>
          <dd>{d.sales_document_no}</dd>
        </div>
        <div>
          <dt>{t.date}</dt>
          <dd>{d.scheduled_date ? day(d.scheduled_date) : '—'}</dd>
        </div>
        <div>
          <dt>{t.warehouse}</dt>
          <dd>{d.warehouse_name}</dd>
        </div>
        <div>
          <dt>{t.customer}</dt>
          <dd>{d.customer_name ?? '—'}</dd>
        </div>
        <div>
          <dt>{t.recipient}</dt>
          <dd>
            {d.recipient_name}, {d.recipient_phone}
          </dd>
        </div>
        <div className={styles.wide}>
          <dt>{t.address}</dt>
          <dd>{d.address_text}</dd>
        </div>
      </dl>
      <table className={styles.items}>
        <colgroup>
          <col className={styles.colNo} />
          <col />
          <col className={styles.colQty} />
          <col className={styles.colUnit} />
          <col className={styles.check} />
        </colgroup>
        <thead>
          <tr>
            <th scope="col">#</th>
            <th scope="col">{t.item}</th>
            <th scope="col" className={styles.num}>
              {t.qty}
            </th>
            <th scope="col">{t.unit}</th>
            <th scope="col" className={styles.check}>
              {t.check}
            </th>
          </tr>
        </thead>
        <tbody>
          {print.items.map((item) => (
            <tr key={item.line_no}>
              <td>{item.line_no}</td>
              <td>
                {item.name}
                <span className={styles.sku}>{item.sku}</span>
              </td>
              <td className={styles.num}>{item.qty}</td>
              <td>{item.unit}</td>
              <td />
            </tr>
          ))}
        </tbody>
      </table>
      {d.notes ? (
        <p className={styles.notes}>
          <strong>{t.notes}:</strong> {d.notes}
        </p>
      ) : null}
      <div className={styles.signs}>
        <div>
          {t.sender}
          <div className={styles.line}>{t.signHint}</div>
        </div>
        <div>
          {t.driver}
          <div className={styles.line}>{t.signHint}</div>
        </div>
        <div>
          {t.receiver}
          <div className={styles.line}>{t.receiverHint}</div>
        </div>
      </div>
      <div className={styles.foot}>{t.printedBy(print.printed_by, when(print.printed_at))}</div>
    </article>
  );
}

export function DeliveryPrintView({ id }: { id: string }) {
  const { locale } = useLocale();
  const t = messages(locale);
  const { accessToken, profile } = useSession();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [print, setPrint] = useState<DeliveryPrint | null>(null);
  // One key per press; a retry after an uncertain result reuses it (no extra copy).
  const intent = useRef<string | null>(null);

  async function run() {
    if (busy || !accessToken || !profile) return;
    setProblem(null);
    setBusy(true);
    intent.current ??= crypto.randomUUID();
    try {
      const response = await apiRequest<DeliveryPrint>(
        `/api/v1/delivery-orders/${encodeURIComponent(id)}/prints`,
        {
          accessToken,
          companyId: profile.session.context.company_id,
          method: 'POST',
          idempotencyKey: intent.current,
          body: { layout: 'A5', reason: reason.trim() || null },
        },
      );
      intent.current = null;
      // On the page before the dialog opens: a slow computer must never print without the sheet.
      flushSync(() => setPrint(response.data));
      void printDocument(() => null);
    } catch (error) {
      if (error instanceof ApiError && (error.status ?? 500) < 500) {
        intent.current = null;
        setProblem(
          error.code === 'STATE_CONFLICT'
            ? 'cancelled'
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
    <Protected permission="delivery.order.print">
      <AppHeader />
      <PageShell eyebrow="DLV-02" title={t.title} help={t.intro}>
        <HeaderActions>
          <IconLink icon="back" label={t.back} href={{ pathname: `/delivery/${id}` }} />
        </HeaderActions>
        <section className="card stack">
          {problem ? <Notice kind="error">{t[problem]}</Notice> : null}
          <div className="field">
            <label htmlFor="delivery-reprint-reason">{t.reason}</label>
            <input
              id="delivery-reprint-reason"
              maxLength={160}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
          </div>
          <div className="page-actions">
            <Button type="button" disabled={busy} onClick={() => void run()}>
              {busy ? t.printing : t.print}
            </Button>
          </div>
        </section>
        {print ? <DeliveryPrintBody print={print} locale={locale} /> : null}
      </PageShell>
    </Protected>
  );
}
