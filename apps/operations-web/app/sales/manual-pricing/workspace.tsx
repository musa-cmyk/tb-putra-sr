'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { Button, Notice, PageShell } from '@tbpsr/ui';
import { Protected } from '../../components/protected';
import { AppHeader } from '../../components/app-header';
import { useSession } from '../../providers';
import { apiRequest, ApiError } from '../../lib/api';
import { formatSalesDecimal } from '../orders/sales-decimal';
import styles from './workspace.module.css';
import { PriceAttachmentPanel, type SalesFileRequest } from './price-attachment-panel';
import { HeaderActions, IconButton, IconLink, PageHelp } from '../../components/tidy';

interface ContextData {
  attachment_selection_available: boolean;
  id: string;
  document_no: string;
  version_no: number;
  invoice_discount_amount: string;
  lines: {
    id: string;
    line_no: number;
    sku: string;
    product_name: string;
    unit_code: string;
    qty: string;
    selling_price: string;
    line_discount_amount: string;
  }[];
  reasons: { id: string; name: string; requires_note: boolean; requires_attachment: boolean }[];
}
interface Proposal {
  id: string;
  order_version: number;
  approval_required: boolean;
  discount_total: string;
  lines: {
    line_id: string;
    original_price: string;
    proposed_price: string;
    net_before_tax: string;
  }[];
}
function money(raw: string) {
  const value = raw.trim().replace(',', '.');
  if (!/^(0|[1-9]\d{0,16})(?:\.\d{1,2})?$/.test(value))
    throw Error('Isi nominal tanpa pemisah ribuan, maksimal dua angka desimal.');
  const [whole, fraction = ''] = value.split('.');
  return whole + '.' + fraction.padEnd(2, '0');
}
function message(error: unknown) {
  if (error instanceof ApiError) {
    if (error.code === 'VERSION_CONFLICT')
      return 'Konsep atau sumber harga berubah. Muat ulang lalu buat proposal baru.';
    if (error.status === 403)
      return 'Perubahan tidak diizinkan atau melampaui batas kewenangan Anda.';
    return error.fieldErrors.length
      ? error.fieldErrors.map((field) => field.message).join(' ')
      : error.message;
  }
  return error instanceof Error
    ? error.message
    : 'Permintaan belum berhasil. Coba kembali dengan data yang sama.';
}
export function ManualPricingWorkspace() {
  const { profile } = useSession();
  return (
    <Protected permission="sales.price.override">
      <AppHeader />
      <PageShell title="Harga dan diskon konsep" eyebrow="Penjualan">
        <PageHelp>
          Perubahan disimpan pada konsep. Stok dan pembayaran belum diproses. Tulis angka tanpa
          pemisah ribuan; koma atau titik untuk desimal.
        </PageHelp>
        <ManualSession
          key={JSON.stringify([
            profile?.user.id,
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
function ManualSession() {
  const { profile, accessToken } = useSession(),
    context = profile!.session.context;
  const [orderId, setOrderId] = useState(''),
    [generation, setGeneration] = useState(0);
  const available = Boolean(
    accessToken && context.branch_id && context.warehouse_id && context.counter_id,
  );
  const request = <T,>(
    path: string,
    options: {
      method?: 'GET' | 'POST' | 'PUT';
      body?: unknown;
      rawBody?: ArrayBuffer;
      responseType?: 'blob';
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
      ...(options.method === 'POST' ? { idempotent: true } : {}),
    });
  const listing = useQuery({
    queryKey: ['manual-price-orders', profile!.session.id, context],
    enabled: available,
    retry: false,
    queryFn: async () => {
      const rows = await Promise.all(
        ['DRAFT', 'RETURNED'].map((status) =>
          request<{ items: { id: string; document_no: string; counter_id: string | null }[] }>(
            '/api/v1/sales-orders?status=' +
              status +
              '&page_size=100&branch_id=' +
              context.branch_id,
          ),
        ),
      );
      return { items: rows.flatMap((row) => row.data.items) };
    },
  });
  const detail = useQuery({
    queryKey: ['manual-price-context', profile!.session.id, context, orderId, generation],
    enabled: available && Boolean(orderId),
    retry: false,
    queryFn: async () =>
      (await request<ContextData>(`/api/v1/sales-orders/${orderId}/manual-price-context`)).data,
  });
  if (!available)
    return (
      <Notice kind="error">
        Pilih konteks kasir dahulu.{' '}
        <Link className="button-link secondary-link" href="/select-context">
          Pilih konteks kerja
        </Link>
      </Notice>
    );
  return (
    <section className="card stack">
      <HeaderActions>
        <IconLink
          icon="back"
          label="Kembali ke daftar penjualan"
          href={{ pathname: '/sales/orders' }}
        />
        {orderId ? (
          <IconButton
            icon="refresh"
            label="Muat ulang konsep"
            disabled={detail.isFetching}
            onClick={() => setGeneration((value) => value + 1)}
          />
        ) : null}
      </HeaderActions>
      <div className="field">
        <label htmlFor="manual-order">Nomor konsep</label>
        <select
          id="manual-order"
          disabled={listing.isFetching}
          value={orderId}
          onChange={(event) => setOrderId(event.target.value)}
        >
          <option value="">Pilih konsep</option>
          {listing.data?.items
            .filter((row) => row.counter_id === context.counter_id)
            .map((row) => (
              <option value={row.id} key={row.id}>
                {row.document_no}
              </option>
            ))}
        </select>
      </div>
      {listing.isError ? <Notice kind="error">{message(listing.error)}</Notice> : null}
      {listing.isSuccess && !listing.data.items.length ? (
        <p>Belum ada konsep pada cabang ini.</p>
      ) : null}
      {detail.isFetching ? (
        <p role="status" className="loading-text">
          Memuat harga konsep...
        </p>
      ) : detail.isError ? (
        <Notice kind="error">{message(detail.error)}</Notice>
      ) : detail.data ? (
        <ManualEditor
          key={`${orderId}:${detail.data.version_no}:${generation}`}
          data={detail.data}
          request={request}
          reload={() => setGeneration((value) => value + 1)}
        />
      ) : null}
    </section>
  );
}
type Request = SalesFileRequest;
function ManualEditor({
  data,
  request,
  reload,
}: {
  data: ContextData;
  request: Request;
  reload: () => void;
}) {
  const { profile } = useSession();
  const [lines, setLines] = useState(() =>
    data.lines.map((line) => ({
      line_id: line.id,
      price_override: line.selling_price,
      line_discount_amount: line.line_discount_amount,
      reason_code_id: '',
      note: '',
      attachment_ids: [] as string[],
    })),
  );
  const [invoice, setInvoice] = useState(data.invoice_discount_amount),
    [proposal, setProposal] = useState<Proposal | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [locked, setLocked] = useState(false);
  const [attachmentId, setAttachmentId] = useState<string | null>(null);
  const attachmentRequired = lines.some(
    (line) => data.reasons.find((reason) => reason.id === line.reason_code_id)?.requires_attachment,
  );
  function change(
    index: number,
    field: 'price_override' | 'line_discount_amount' | 'reason_code_id' | 'note',
    value: string,
  ) {
    setLines((previous) =>
      previous.map((line, i) => (i === index ? { ...line, [field]: value } : line)),
    );
    setProposal(null);
    setError('');
    setNotice('');
  }
  async function command(work: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await work();
    } catch (value) {
      setError(message(value));
      if (value instanceof ApiError && [401, 403, 409].includes(value.status ?? 0)) {
        setProposal(null);
        setLocked(true);
      }
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className={styles.editor}>
      <h2>{data.document_no}</h2>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void command(async () => {
            const body = {
              lines: lines.map((line) => ({
                ...line,
                attachment_ids: attachmentId && line.reason_code_id ? [attachmentId] : [],
                price_override: money(line.price_override),
                line_discount_amount: money(line.line_discount_amount),
                reason_code_id: line.reason_code_id || null,
                note: line.note.trim() || null,
              })),
              invoice_discount_amount: money(invoice),
            };
            const result = await request<Proposal>(
              `/api/v1/sales-orders/${data.id}/manual-price-proposals`,
              { method: 'POST', expectedVersion: data.version_no, body },
            );
            setProposal(result.data);
            setNotice('Proposal tersimpan. Periksa ringkasan sebelum melanjutkan.');
          });
        }}
      >
        <fieldset disabled={busy || locked}>
          <legend>Usulan harga per barang</legend>
          {data.lines.map((source, index) => {
            const line = lines[index]!,
              reason = data.reasons.find((row) => row.id === line.reason_code_id);
            return (
              <section className={styles.line} key={source.id} aria-label={`Baris ${index + 1}`}>
                <h3>
                  {source.product_name} · {source.sku}
                </h3>
                <p>
                  {formatSalesDecimal(source.qty, 'id-ID')} {source.unit_code} · Harga saat ini Rp
                  {formatSalesDecimal(source.selling_price, 'id-ID')}
                </p>
                <div className="field">
                  <label htmlFor={`price-${source.id}`}>Harga usulan baris {index + 1}</label>
                  <input
                    id={`price-${source.id}`}
                    inputMode="decimal"
                    required
                    value={line.price_override}
                    onChange={(event) => change(index, 'price_override', event.target.value)}
                  />
                </div>
                <div className="field">
                  <label htmlFor={`discount-${source.id}`}>Diskon nominal baris {index + 1}</label>
                  <input
                    id={`discount-${source.id}`}
                    inputMode="decimal"
                    required
                    value={line.line_discount_amount}
                    onChange={(event) => change(index, 'line_discount_amount', event.target.value)}
                  />
                </div>
                <div className="field">
                  <label htmlFor={`reason-${source.id}`}>Alasan baris {index + 1}</label>
                  <select
                    id={`reason-${source.id}`}
                    value={line.reason_code_id}
                    onChange={(event) => change(index, 'reason_code_id', event.target.value)}
                  >
                    <option value="">Pilih alasan jika mengubah harga/diskon</option>
                    {data.reasons.map((option) => (
                      <option key={option.id} value={option.id}>
                        {option.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor={`note-${source.id}`}>
                    Catatan baris {index + 1}
                    {reason?.requires_note ? ' (wajib)' : ''}
                  </label>
                  <textarea
                    id={`note-${source.id}`}
                    maxLength={1000}
                    required={reason?.requires_note}
                    value={line.note}
                    onChange={(event) => change(index, 'note', event.target.value)}
                  />
                </div>
              </section>
            );
          })}
          <div className="field">
            <label htmlFor="manual-invoice">Diskon nominal seluruh konsep</label>
            <input
              id="manual-invoice"
              inputMode="decimal"
              required
              value={invoice}
              onChange={(event) => {
                setInvoice(event.target.value);
                setProposal(null);
                setError('');
              }}
            />
            <small className="tip-text">
              Diskon seluruh konsep dibagi proporsional ke tiap barang.
            </small>
          </div>
          {data.attachment_selection_available ? (
            <PriceAttachmentPanel
              orderId={data.id}
              version={data.version_no}
              request={request}
              onSelect={(id) => {
                setAttachmentId(id);
                setProposal(null);
                setError('');
              }}
            />
          ) : null}
          {attachmentRequired && !attachmentId ? (
            <Notice kind="error">
              Alasan ini memerlukan lampiran terverifikasi. Pilih bukti yang sudah lolos pemeriksaan
              sebelum melanjutkan.
            </Notice>
          ) : null}
          <Button type="submit" disabled={attachmentRequired && !attachmentId}>
            Periksa dan simpan proposal
          </Button>
        </fieldset>
      </form>
      {error ? <Notice kind="error">{error}</Notice> : null}
      {notice ? <p role="status">{notice}</p> : null}
      {proposal ? (
        <section className={styles.preview} aria-label="Ringkasan proposal">
          <h3>Ringkasan proposal</h3>
          {proposal.lines.map((line, index) => (
            <p key={line.line_id}>
              Baris {index + 1}: harga Rp{formatSalesDecimal(line.proposed_price, 'id-ID')}, setelah
              diskon Rp{formatSalesDecimal(line.net_before_tax, 'id-ID')}.
            </p>
          ))}
          <p>Total diskon Rp{formatSalesDecimal(proposal.discount_total, 'id-ID')}.</p>
          <Notice>
            {proposal.approval_required
              ? 'Perlu pemeriksaan independen sebelum harga dapat diterapkan.'
              : 'Proposal dapat diterapkan pada konsep ini.'}
          </Notice>
          {proposal.approval_required && profile?.permissions.includes('sales.order.confirm') && (
            <Button
              type="button"
              disabled={busy || locked}
              onClick={() =>
                void command(async () => {
                  await request<{ status: string; approval_request_id: string }>(
                    `/api/v1/sales-orders/${data.id}/confirm`,
                    {
                      method: 'POST',
                      body: { expected_version: data.version_no, manual_proposal_id: proposal.id },
                    },
                  );
                  setLocked(true);
                  setProposal(null);
                  setNotice('Pesanan menunggu pemeriksaan. Harga dan reservasi belum diterapkan.');
                  window.location.assign('/sales/confirm?order=' + encodeURIComponent(data.id));
                })
              }
            >
              Konfirmasi dan ajukan pesanan
            </Button>
          )}
          <Button
            type="button"
            disabled={busy || locked}
            onClick={() =>
              void command(async () => {
                const action = proposal.approval_required ? 'approval-requests' : 'apply';
                await request(`/api/v1/sales-manual-price-proposals/${proposal.id}/${action}`, {
                  method: 'POST',
                  expectedVersion: proposal.order_version,
                  body: {},
                });
                setProposal(null);
                setLocked(true);
                setNotice(
                  proposal.approval_required
                    ? 'Permintaan pemeriksaan tersimpan. Tunggu keputusan pemeriksa.'
                    : 'Harga diterapkan pada konsep. Muat ulang untuk melihat nominal terbaru.',
                );
                if (!proposal.approval_required) reload();
              })
            }
          >
            {proposal.approval_required ? 'Ajukan pemeriksaan' : 'Terapkan ke konsep'}
          </Button>
        </section>
      ) : null}
    </div>
  );
}
