'use client';

import Link from 'next/link';
import type { Route } from 'next';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Notice } from '@tbpsr/ui';
import { ApiError, apiRequest } from '../../lib/api';
import { useLocale } from '../../lib/i18n';
import { useSession } from '../../providers';
import { HeaderActions, PageHelp } from '../../components/tidy';
import { Icon } from '../../components/icons';

// IMP-01 (Owner 2026-12-08): the store's old data comes in from a CSV template. Upload and check,
// the Pemeriksa approves, then save and match. Nothing is saved before the Pemeriksa approves.
type Batch = {
  id: string;
  status: string;
  version_no: number;
  import_type: string;
  created_by: string;
  approval_request_id: string | null;
  summary: Record<string, unknown>;
};
type Row = {
  row_ref: string;
  normalized: Record<string, string | null>;
  validation_status: string;
  issues: string[];
};
type Prices = { total: number; pending: number; approved: number };
type Preview = Batch & { rows: Row[]; prices?: Prices };
type Kind =
  | 'CUSTOMER'
  | 'PRODUCT'
  | 'OPENING_STOCK'
  | 'OPENING_DEPOSIT'
  | 'OPENING_RECEIVABLE'
  | 'SUPPLIER'
  | 'OPENING_PAYABLE';
// IMP-02: barang.csv rows are SKUs; their code/name/group columns differ from pelanggan.csv.
const COLUMNS: Record<Kind, { code: string; name: string; group: string; file: string }> = {
  CUSTOMER: {
    code: 'customer_no',
    name: 'name',
    group: 'customer_type_code',
    file: 'pelanggan.csv',
  },
  PRODUCT: { code: 'sku', name: 'name', group: 'category', file: 'barang.csv' },
  // IMP-03: stok-awal.csv rows are a SKU at a warehouse location with a quantity.
  OPENING_STOCK: { code: 'sku', name: 'location', group: 'quantity', file: 'stok-awal.csv' },
  // IMP-04: deposit-awal.csv rows are a customer code with its deposit balance.
  OPENING_DEPOSIT: {
    code: 'customer_no',
    name: 'customer_no',
    group: 'amount',
    file: 'deposit-awal.csv',
  },
  // IMP-05: piutang-awal.csv rows are an old unpaid invoice of a customer.
  OPENING_RECEIVABLE: {
    code: 'document_no',
    name: 'customer_no',
    group: 'amount',
    file: 'piutang-awal.csv',
  },
  // IMP-06: pemasok.csv rows are suppliers; utang-awal.csv rows are old unpaid supplier invoices.
  SUPPLIER: { code: 'supplier_no', name: 'name', group: 'term_days', file: 'pemasok.csv' },
  OPENING_PAYABLE: {
    code: 'invoice_no',
    name: 'supplier_no',
    group: 'amount',
    file: 'utang-awal.csv',
  },
};

const text = {
  'id-ID': {
    intro:
      'Pindahkan data dari catatan atau aplikasi lama. Isi template di Excel, simpan sebagai "CSV UTF-8", lalu unggah. Aplikasi memeriksa setiap baris; data baru tersimpan sesudah Pemeriksa menyetujui.',
    kind: 'Jenis data',
    kinds: {
      CUSTOMER: 'Pelanggan',
      PRODUCT: 'Barang, satuan, harga jual',
      OPENING_STOCK: 'Stok awal',
      OPENING_DEPOSIT: 'Deposit pelanggan awal',
      OPENING_RECEIVABLE: 'Piutang awal (nota lama belum lunas)',
      SUPPLIER: 'Pemasok',
      OPENING_PAYABLE: 'Utang awal ke pemasok (faktur lama belum lunas)',
    } as Record<Kind, string>,
    template: 'Unduh template',
    file: 'File CSV',
    upload: 'Unggah dan periksa',
    batch: 'Riwayat impor',
    choose: 'Pilih impor',
    rows: 'Isi file',
    row: 'Baris',
    code: 'Kode / SKU',
    name: 'Nama / lokasi',
    type: 'Jenis / kategori / jumlah',
    result: 'Hasil',
    note: 'Catatan',
    ok: 'Siap',
    fix: 'Perlu diperbaiki',
    saved: 'Tersimpan',
    replayed: 'Sudah ada',
    recheck: 'Periksa ulang',
    commit: 'Simpan ke aplikasi',
    match: 'Cocokkan hasil',
    cancel: 'Batalkan impor',
    review: 'Buka persetujuan',
    waiting:
      'Semua baris siap. Minta Pemeriksa membuka menu Persetujuan dan menyetujui impor ini. Pengunggah tidak bisa menyetujui sendiri.',
    hasErrors:
      'Ada baris yang perlu diperbaiki. Perbaiki di Excel lalu unggah lagi file yang sudah dibetulkan. Jika jenis pelanggan, kategori, merek, satuan, daftar harga, atau lokasi gudang belum ada, buat dulu di menu Master, lalu tekan Periksa ulang.',
    prices: (p: Prices) =>
      `Harga jual: ${p.approved} dari ${p.total} sudah disetujui. Harga baru berlaku mulai pukul 00.00 berikutnya (paling cepat 12 jam lagi) dan harus disetujui Pemeriksa sebelum jam itu.`,
    approvePrices: 'Setujui semua harga',
    pricesDone: (p: Prices) => `${p.approved} dari ${p.total} harga sudah disetujui.`,
    pricesFailed: (count: number) =>
      `${count} harga belum bisa disetujui (mungkin sudah lewat jam berlakunya). Muat ulang halaman; harga yang belum disetujui bisa diisi lewat menu Daftar harga.`,
    approved: 'Pemeriksa sudah menyetujui. Tekan Simpan ke aplikasi.',
    done: 'Selesai. Semua baris sudah masuk dan sudah dicocokkan.',
    payableDone:
      'Faktur lama sudah tercatat sebagai utang ke pemasok. Pembayarannya lewat menu Pembelian → Hutang & bayar pemasok.',
    receivableDone:
      'Nota lama sudah tercatat sebagai piutang. Kasir menerima pelunasannya di menu Kas & pembayaran (Pembayaran atau Bayar transfer / QRIS) dengan nomor nota lama; sisanya tampil di Umur piutang.',
    summary: (s: Record<string, unknown>) =>
      `${n(s.total)} baris: ${n(s.valid)} siap, ${n(s.error)} perlu diperbaiki${n(s.replay) ? `, ${n(s.replay)} sudah pernah masuk` : ''}.`,
    status: {
      DRAFT: 'Belum ada file',
      FILE_UPLOADED: 'File diunggah',
      MAPPED: 'File diunggah',
      VALIDATING: 'Sedang diperiksa',
      VALIDATED: 'Perlu diperbaiki',
      NEEDS_REVIEW: 'Menunggu Pemeriksa',
      APPROVED: 'Disetujui, belum disimpan',
      COMMITTING: 'Sedang disimpan',
      COMMITTED: 'Tersimpan, belum dicocokkan',
      RECONCILING: 'Sedang dicocokkan',
      RECONCILED: 'Selesai',
      FAILED: 'Gagal diperiksa',
      CANCELLED: 'Dibatalkan',
      SUPERSEDED: 'Diganti',
    } as Record<string, string>,
    tooBig: 'Pilih file .csv paling besar 700 KB. File besar bisa dibagi menjadi beberapa file.',
    failed: 'Belum berhasil. Coba lagi; langkah yang sama tidak dijalankan dua kali.',
  },
  'en-US': {
    intro:
      'Move data from old records or another app. Fill in the template in Excel, save it as "CSV UTF-8" and upload it. Every row is checked; new data is saved only after the Pemeriksa approves.',
    kind: 'Data type',
    kinds: {
      CUSTOMER: 'Customers',
      PRODUCT: 'Products, units, selling prices',
      OPENING_STOCK: 'Opening stock',
      OPENING_DEPOSIT: 'Opening customer deposits',
      OPENING_RECEIVABLE: 'Opening receivables (unpaid old invoices)',
      SUPPLIER: 'Suppliers',
      OPENING_PAYABLE: 'Opening payables (unpaid old supplier invoices)',
    } as Record<Kind, string>,
    template: 'Download template',
    file: 'CSV file',
    upload: 'Upload and check',
    batch: 'Import history',
    choose: 'Choose an import',
    rows: 'File content',
    row: 'Row',
    code: 'Code / SKU',
    name: 'Name / location',
    type: 'Type / category / quantity',
    result: 'Result',
    note: 'Note',
    ok: 'Ready',
    fix: 'Needs a fix',
    saved: 'Saved',
    replayed: 'Already there',
    recheck: 'Check again',
    commit: 'Save to the app',
    match: 'Match the result',
    cancel: 'Cancel import',
    review: 'Open approval',
    waiting:
      'Every row is ready. Ask the Pemeriksa to open Approvals and approve this import. The uploader cannot approve it.',
    hasErrors:
      'Some rows need a fix. Fix them in Excel and upload the corrected file. If a customer type, category, brand, unit, price list or warehouse location is missing, create it in Master, then press Check again.',
    prices: (p: Prices) =>
      `Selling prices: ${p.approved} of ${p.total} approved. New prices start at the next midnight (at least 12 hours away) and must be approved by the Pemeriksa before then.`,
    approvePrices: 'Approve all prices',
    pricesDone: (p: Prices) => `${p.approved} of ${p.total} prices approved.`,
    pricesFailed: (count: number) =>
      `${count} prices could not be approved (their start time may have passed). Reload the page; prices still missing can be entered in Price lists.`,
    approved: 'The Pemeriksa approved it. Press Save to the app.',
    done: 'Done. Every row is saved and matched.',
    payableDone:
      'The old supplier invoices are now payables. Pay them in Purchasing → Payables & supplier payments.',
    receivableDone:
      'The old invoices are now receivables. The cashier collects them in Cash & payments (Payments or Transfer / QRIS) with the old invoice number; balances show in Receivable aging.',
    summary: (s: Record<string, unknown>) =>
      `${n(s.total)} rows: ${n(s.valid)} ready, ${n(s.error)} need a fix${n(s.replay) ? `, ${n(s.replay)} imported before` : ''}.`,
    status: {
      DRAFT: 'No file yet',
      FILE_UPLOADED: 'File uploaded',
      MAPPED: 'File uploaded',
      VALIDATING: 'Checking',
      VALIDATED: 'Needs a fix',
      NEEDS_REVIEW: 'Waiting for the Pemeriksa',
      APPROVED: 'Approved, not saved',
      COMMITTING: 'Saving',
      COMMITTED: 'Saved, not matched',
      RECONCILING: 'Matching',
      RECONCILED: 'Done',
      FAILED: 'Check failed',
      CANCELLED: 'Cancelled',
      SUPERSEDED: 'Replaced',
    } as Record<string, string>,
    tooBig: 'Choose a .csv file of at most 700 KB. Split a large file into several files.',
    failed: 'Not done yet. Try again; the same step never runs twice.',
  },
} as const;
const n = (v: unknown) => (typeof v === 'number' ? v : 0);
const MAX_BYTES = 700_000;
/** A message written for the user (shown as is). */
class UserMessage extends Error {}

async function toBase64(file: File) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

export function ImportWorkspace() {
  const { profile, accessToken } = useSession();
  const { locale } = useLocale();
  const t = locale === 'en-US' ? text['en-US'] : text['id-ID'];
  const client = useQueryClient();
  const companyId = profile?.session.context.company_id;
  const context = {
    ...(accessToken ? { accessToken } : {}),
    ...(companyId ? { companyId } : {}),
  };
  const can = (code: string) => Boolean(profile?.permissions.includes(code));
  const [kind, setKind] = useState<Kind>('CUSTOMER');
  const [selected, setSelected] = useState<string | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const list = useQuery({
    queryKey: ['template-import', companyId],
    queryFn: async () =>
      (await apiRequest<Batch[]>('/api/v1/migration-batches?source_system=TEMPLATE', context)).data,
  });
  const preview = useQuery({
    queryKey: ['template-import', companyId, selected],
    enabled: Boolean(selected),
    queryFn: async () =>
      (await apiRequest<Preview>(`/api/v1/migration-batches/${selected}/preview`, context)).data,
  });
  const batch = preview.data;
  const post = async (path: string, body: unknown) =>
    (
      await apiRequest<Batch>(path, {
        ...context,
        method: 'POST',
        body,
        // Each step carries the batch version, so a retried step is refused, never run twice.
        idempotencyKey: crypto.randomUUID(),
      })
    ).data;
  const step = (b: Batch, name: string) =>
    post(`/api/v1/migration-batches/${b.id}/${name}`, { expected_version: b.version_no });

  async function run(work: () => Promise<string | null>) {
    if (busy) return;
    setBusy(true);
    setMessage(null);
    try {
      const done = await work();
      if (done) setMessage({ kind: 'success', text: done });
    } catch (e) {
      const detail =
        e instanceof ApiError
          ? (e.fieldErrors[0]?.message ?? e.message)
          : e instanceof UserMessage
            ? e.message
            : null;
      setMessage({ kind: 'error', text: detail ?? t.failed });
    } finally {
      setBusy(false);
      await client.invalidateQueries({ queryKey: ['template-import'] });
    }
  }

  async function uploadAndCheck() {
    if (!file) return null;
    if (!/\.csv$/iu.test(file.name) || file.size < 1 || file.size > MAX_BYTES)
      throw new UserMessage(t.tooBig);
    let b: Batch =
      batch &&
      batch.import_type === kind &&
      !['COMMITTING', 'COMMITTED', 'RECONCILING', 'RECONCILED', 'CANCELLED'].includes(batch.status)
        ? batch
        : await post('/api/v1/migration-batches', {
            source_system: 'TEMPLATE',
            source_version: '1',
            import_type: kind,
          });
    setSelected(b.id);
    b = await post(`/api/v1/migration-batches/${b.id}/files`, {
      expected_version: b.version_no,
      file_name: file.name,
      content_base64: await toBase64(file),
    });
    b = await step(b, 'map');
    b = await step(b, 'validate');
    setFile(null);
    return t.summary(b.summary);
  }

  async function saveAndMatch(b: Batch) {
    let current = await step(b, 'commit');
    if (can('reconciliation.run')) current = await step(current, 'reconcile');
    return current.status === 'RECONCILED' ? t.done : null;
  }

  async function downloadTemplate() {
    const result = await apiRequest<Blob>(`/api/v1/migration-templates/${kind}`, {
      ...context,
      responseType: 'blob',
    });
    const url = URL.createObjectURL(result.data),
      link = document.createElement('a');
    link.href = url;
    link.download = COLUMNS[kind].file;
    link.click();
    URL.revokeObjectURL(url);
    return null;
  }

  async function approvePrices(b: Batch) {
    const result = (
      await apiRequest<Prices & { failed: number; reason?: string }>(
        `/api/v1/migration-batches/${b.id}/price-approvals`,
        { ...context, method: 'POST', body: {}, idempotencyKey: crypto.randomUUID() },
      )
    ).data;
    if (result.failed) throw new UserMessage(t.pricesFailed(result.failed));
    return t.pricesDone(result);
  }

  const statusText = (s: string) => t.status[s] ?? s;
  const columns = COLUMNS[(batch?.import_type as Kind | undefined) ?? kind] ?? COLUMNS.CUSTOMER;
  const result = (r: Row) =>
    r.validation_status === 'VALID'
      ? t.ok
      : r.validation_status === 'COMMITTED'
        ? t.saved
        : r.validation_status === 'REPLAYED'
          ? t.replayed
          : t.fix;
  const editable =
    !batch ||
    ['DRAFT', 'FILE_UPLOADED', 'MAPPED', 'VALIDATED', 'FAILED', 'APPROVED'].includes(batch.status);

  return (
    <div className="stack">
      <PageHelp>{t.intro}</PageHelp>
      <HeaderActions>
        <Button className="secondary" disabled={busy} onClick={() => void run(downloadTemplate)}>
          <Icon name="download" size={18} />
          {t.template} {COLUMNS[kind].file}
        </Button>
      </HeaderActions>
      {message ? <Notice kind={message.kind}>{message.text}</Notice> : null}
      <div className="card form-grid">
        <div className="field">
          <label htmlFor="import-kind">{t.kind}</label>
          <select
            id="import-kind"
            value={kind}
            disabled={busy}
            onChange={(e) => {
              setKind(e.target.value as Kind);
              setSelected(null);
              setMessage(null);
            }}
          >
            {(Object.keys(t.kinds) as Kind[]).map((k) => (
              <option key={k} value={k}>
                {t.kinds[k]}
              </option>
            ))}
          </select>
        </div>
        {can('migration.manage') && can('migration.validate') && editable ? (
          <>
            <div className="field">
              <label htmlFor="import-file">{t.file}</label>
              <input
                id="import-file"
                type="file"
                accept=".csv,text/csv"
                disabled={busy}
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              />
            </div>
            <Button disabled={busy || !file} onClick={() => void run(uploadAndCheck)}>
              {t.upload}
            </Button>
          </>
        ) : null}
      </div>

      <div className="card">
        <div className="field">
          <label htmlFor="import-batch">{t.batch}</label>
          <select
            id="import-batch"
            value={selected ?? ''}
            disabled={busy}
            onChange={(e) => {
              setSelected(e.target.value || null);
              setMessage(null);
            }}
          >
            <option value="">{t.choose}</option>
            {list.data
              ?.filter((b) => b.import_type === kind)
              .map((b) => (
                <option key={b.id} value={b.id}>
                  {b.id.slice(0, 8)} - {statusText(b.status)} ({n(b.summary.total)})
                </option>
              ))}
          </select>
        </div>
      </div>

      {batch ? (
        <section className="card stack" aria-label={t.rows}>
          <h2>{statusText(batch.status)}</h2>
          {batch.summary.total !== undefined ? <p>{t.summary(batch.summary)}</p> : null}
          {batch.status === 'VALIDATED' ? <Notice kind="error">{t.hasErrors}</Notice> : null}
          {batch.status === 'NEEDS_REVIEW' ? <Notice>{t.waiting}</Notice> : null}
          {batch.status === 'APPROVED' ? <Notice>{t.approved}</Notice> : null}
          {batch.status === 'RECONCILED' ? <Notice kind="success">{t.done}</Notice> : null}
          {batch.import_type === 'OPENING_RECEIVABLE' &&
          ['COMMITTED', 'RECONCILED'].includes(batch.status) ? (
            <Notice>{t.receivableDone}</Notice>
          ) : null}
          {batch.import_type === 'OPENING_PAYABLE' &&
          ['COMMITTED', 'RECONCILED'].includes(batch.status) ? (
            <Notice>{t.payableDone}</Notice>
          ) : null}
          {batch.prices && batch.prices.total > 0 ? (
            <Notice>{t.prices(batch.prices)}</Notice>
          ) : null}
          <div className="page-actions">
            {batch.approval_request_id && batch.status === 'NEEDS_REVIEW' ? (
              <Link
                className="button-link secondary-link"
                href={`/approvals/${batch.approval_request_id}` as Route}
              >
                {t.review}
              </Link>
            ) : null}
            {can('migration.validate') && batch.status === 'VALIDATED' ? (
              <Button
                disabled={busy}
                onClick={() =>
                  void run(async () => t.summary((await step(batch, 'validate')).summary))
                }
              >
                {t.recheck}
              </Button>
            ) : null}
            {can('migration.approve') && batch.prices && batch.prices.pending > 0 ? (
              <Button disabled={busy} onClick={() => void run(() => approvePrices(batch))}>
                {t.approvePrices} ({batch.prices.pending})
              </Button>
            ) : null}
            {can('migration.commit') && batch.status === 'APPROVED' ? (
              <Button disabled={busy} onClick={() => void run(() => saveAndMatch(batch))}>
                {t.commit}
              </Button>
            ) : null}
            {can('reconciliation.run') && batch.status === 'COMMITTED' ? (
              <Button
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await step(batch, 'reconcile');
                    return t.done;
                  })
                }
              >
                {t.match}
              </Button>
            ) : null}
            {can('migration.manage') &&
            ['DRAFT', 'FILE_UPLOADED', 'MAPPED', 'VALIDATED', 'FAILED', 'APPROVED'].includes(
              batch.status,
            ) ? (
              <Button
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await step(batch, 'cancel');
                    return null;
                  })
                }
              >
                {t.cancel}
              </Button>
            ) : null}
          </div>
          <div className="table-scroll" role="region" aria-label={t.rows} tabIndex={0}>
            <table>
              <thead>
                <tr>
                  <th>{t.row}</th>
                  <th>{t.code}</th>
                  <th>{t.name}</th>
                  <th>{t.type}</th>
                  <th>{t.result}</th>
                  <th>{t.note}</th>
                </tr>
              </thead>
              <tbody>
                {batch.rows.map((r) => (
                  <tr key={r.row_ref}>
                    <td>{r.row_ref}</td>
                    <td>{r.normalized[columns.code] ?? '—'}</td>
                    <td>{r.normalized[columns.name] ?? '—'}</td>
                    <td>{r.normalized[columns.group] ?? '—'}</td>
                    <td>{result(r)}</td>
                    <td>{r.issues.join('; ') || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
    </div>
  );
}
