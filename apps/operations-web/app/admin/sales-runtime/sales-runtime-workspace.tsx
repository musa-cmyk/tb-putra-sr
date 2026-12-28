'use client';

import { useRef, useState } from 'react';
import Link from 'next/link';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Notice } from '@tbpsr/ui';
import type { components } from '@tbpsr/api-client/src/generated.js';
import { ApiError, apiRequest } from '../../lib/api';
import { withErrorTrace } from '../../lib/error-feedback';
import { useSession } from '../../providers';
import { Fold } from '../../components/tidy';

export type SalesRuntimeItem = components['schemas']['SalesRuntimeActivationListItem'];
const PERMISSION = 'sales.runtime.configure';
const PREFIX = /^[A-Z]{2,6}$/;

/** Plain-language state of one activation (SIP-05). */
export function activationState(row: SalesRuntimeItem): string {
  if (row.pending_request)
    return row.pending_request.action_code === 'sales.runtime.deactivate'
      ? 'Menunggu persetujuan untuk dimatikan'
      : 'Menunggu persetujuan untuk dinyalakan';
  if (row.live) return 'Berlaku sekarang';
  if (row.active) return 'Disetujui, belum mulai berlaku';
  if (row.deactivation_request_id) return 'Sudah dimatikan (riwayat)';
  return 'Konsep, belum diajukan';
}

/** Local "YYYY-MM-DDTHH:mm" from an <input type="datetime-local"> to an ISO instant. */
export function localToIso(value: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null;
  const at = new Date(value);
  return Number.isNaN(at.getTime()) ? null : at.toISOString();
}

const when = (iso: string) =>
  new Date(iso).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' });

function useBoundary() {
  const { profile, accessToken } = useSession();
  const companyId = profile?.session.context?.company_id;
  const allowed = Boolean(accessToken && companyId && profile?.permissions.includes(PERMISSION));
  return { allowed, accessToken: accessToken!, companyId: companyId!, userId: profile?.user.id };
}

/** One idempotency key per unchanged intent, so a retry never creates a second record. */
function useIntent() {
  const intent = useRef<{ fingerprint: string; key: string } | null>(null);
  return (fingerprint: string) => {
    if (!intent.current || intent.current.fingerprint !== fingerprint)
      intent.current = { fingerprint, key: crypto.randomUUID() };
    return intent.current.key;
  };
}

function errorText(e: unknown, unknown: string) {
  return e instanceof ApiError ? withErrorTrace(e.message, e) : unknown;
}

export function SalesRuntimeWorkspace() {
  const b = useBoundary();
  const client = useQueryClient();
  const list = useQuery({
    queryKey: ['sales-runtime-activations', b.userId, b.companyId],
    enabled: b.allowed,
    retry: false,
    queryFn: async () =>
      (
        await apiRequest<SalesRuntimeItem[]>('/api/v1/sales-runtime-activations', {
          accessToken: b.accessToken,
          companyId: b.companyId,
        })
      ).data,
  });
  if (!b.allowed)
    return (
      <Notice>
        Halaman ini hanya untuk pengguna dengan izin pengaturan penjualan usaha
        (sales.runtime.configure).
      </Notice>
    );
  const refresh = () => {
    void client.invalidateQueries({
      queryKey: ['sales-runtime-activations', b.userId, b.companyId],
    });
  };
  const rows = list.data ?? [];
  const live = rows.find((r) => r.live);
  const busy = rows.some((r) => r.pending_request);
  const switchedOn = rows.some((r) => r.active);
  return (
    <div className="stack">
      <section className="card stack" aria-label="Status penjualan usaha">
        <h2>Status</h2>
        {live ? (
          <p role="status">
            Penjualan usaha <strong>menyala</strong>: tanpa pajak, total dibulatkan ke Rp100, nomor
            pesanan <strong>{live.order_prefix}</strong> dan faktur{' '}
            <strong>{live.invoice_prefix}</strong>.
          </p>
        ) : (
          <p role="status">
            Penjualan usaha <strong>belum menyala</strong>. Kasir, pembayaran dan kas belum bisa
            menyimpan transaksi toko sampai ada aktivasi yang disetujui orang kedua.
          </p>
        )}
        <p className="muted">
          Menyalakan dan mematikan selalu lewat persetujuan pemeriksa lain di menu{' '}
          <Link href={{ pathname: '/approvals' }}>Persetujuan</Link>. Pembuat pengajuan tidak bisa
          menyetujui sendiri.
        </p>
      </section>
      {list.isError ? (
        <Notice kind="error">{errorText(list.error, 'Daftar aktivasi gagal dimuat.')}</Notice>
      ) : null}
      {list.isSuccess ? (
        <section className="card stack" aria-label="Riwayat aktivasi">
          <h2>Aktivasi</h2>
          {rows.length ? (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Awalan pesanan / faktur</th>
                    <th>Mulai berlaku</th>
                    <th>Status</th>
                    <th>Tindakan</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr key={row.id}>
                      <td>
                        {row.order_prefix} / {row.invoice_prefix}
                      </td>
                      <td>{when(row.effective_from)}</td>
                      <td>
                        {activationState(row)}
                        {row.pending_request ? (
                          <>
                            {' '}
                            <Link href={`/approvals/${row.pending_request.id}`}>
                              Lihat pengajuan
                            </Link>
                          </>
                        ) : null}
                      </td>
                      <td>
                        <ProposeAction
                          row={row}
                          blocked={busy || (!row.active && switchedOn)}
                          onDone={refresh}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p>Belum ada aktivasi.</p>
          )}
        </section>
      ) : null}
      {list.isSuccess ? <CreateActivation onDone={refresh} /> : null}
    </div>
  );
}

/** Draft → ask to switch on; switched on → ask to switch off. History rows have no action. */
export function ProposeAction({
  row,
  blocked,
  onDone,
}: {
  row: SalesRuntimeItem;
  blocked: boolean;
  onDone: () => void;
}) {
  const b = useBoundary();
  const keyFor = useIntent();
  const [open, setOpen] = useState(false),
    [reason, setReason] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const target = !row.active;
  if (row.pending_request || (!row.active && row.deactivation_request_id) || blocked) return null;
  const label = target ? 'Ajukan nyalakan' : 'Ajukan matikan';
  if (!open)
    return (
      <button type="button" onClick={() => setOpen(true)}>
        {label}
      </button>
    );
  async function submit() {
    if (busy || !reason.trim()) return;
    const body = { target_active: target, reason: reason.trim() };
    setBusy(true);
    setError('');
    try {
      await apiRequest('/api/v1/sales-runtime-activations/' + row.id + '/activation-requests', {
        accessToken: b.accessToken,
        companyId: b.companyId,
        method: 'POST',
        idempotent: true,
        idempotencyKey: keyFor(JSON.stringify([row.id, row.version_no, body])),
        expectedVersion: row.version_no,
        body,
      });
      onDone();
    } catch (e) {
      setError(
        errorText(
          e,
          'Hasil pengajuan belum diketahui. Muat ulang halaman sebelum mencoba lagi; pengajuan yang sama tidak tercatat dua kali.',
        ),
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <form
      className="stack"
      aria-label={label}
      aria-busy={busy}
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <label>
        Alasan pengajuan
        <textarea value={reason} disabled={busy} onChange={(e) => setReason(e.target.value)} />
      </label>
      {error ? <Notice kind="error">{error}</Notice> : null}
      <button type="submit" disabled={busy || !reason.trim()}>
        {label}
      </button>
    </form>
  );
}

export function CreateActivation({ onDone }: { onDone: () => void }) {
  const b = useBoundary();
  const keyFor = useIntent();
  const [order, setOrder] = useState('SO'),
    [invoice, setInvoice] = useState('INV'),
    [from, setFrom] = useState(''),
    [reason, setReason] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [saved, setSaved] = useState(false);
  const at = localToIso(from);
  const problems = [
    !PREFIX.test(order) ? 'Awalan pesanan harus 2–6 huruf kapital.' : null,
    !PREFIX.test(invoice) ? 'Awalan faktur harus 2–6 huruf kapital.' : null,
    PREFIX.test(order) && order === invoice ? 'Awalan pesanan dan faktur harus berbeda.' : null,
    from && !at ? 'Waktu mulai tidak valid.' : null,
    at && at < new Date().toISOString() ? 'Waktu mulai tidak boleh di masa lalu.' : null,
  ].filter((p): p is string => p !== null);
  const ready = !problems.length && at !== null && reason.trim().length > 0;
  async function submit() {
    if (busy || !ready || at === null) return;
    const body = {
      mode: 'LIVE' as const,
      calculation_profile: 'NO_TAX_ROUND_100' as const,
      order_prefix: order,
      invoice_prefix: invoice,
      effective_from: at,
      reason: reason.trim(),
    };
    setBusy(true);
    setError('');
    try {
      await apiRequest('/api/v1/sales-runtime-activations', {
        accessToken: b.accessToken,
        companyId: b.companyId,
        method: 'POST',
        idempotent: true,
        idempotencyKey: keyFor(JSON.stringify(body)),
        body,
      });
      setSaved(true);
      setReason('');
      onDone();
    } catch (e) {
      setError(
        errorText(
          e,
          'Hasil penyimpanan belum diketahui. Muat ulang halaman sebelum mencoba lagi; konsep yang sama tidak tercatat dua kali.',
        ),
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <Fold title="Buat konsep aktivasi">
      <form
        className="form-grid"
        aria-label="Buat konsep aktivasi"
        aria-busy={busy}
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <p className="muted">
          Aturan hitung tetap: tanpa pajak, total dibulatkan ke Rp100. Nomor dokumen berbentuk
          AWALAN/KODE_CABANG/TAHUNBULAN/0001. Konsep belum mengubah apa pun sampai diajukan dan
          disetujui.
        </p>
        <label>
          Awalan nomor pesanan
          <input
            value={order}
            disabled={busy}
            maxLength={6}
            onChange={(e) => {
              setOrder(e.target.value.toUpperCase());
              setSaved(false);
            }}
          />
        </label>
        <label>
          Awalan nomor faktur
          <input
            value={invoice}
            disabled={busy}
            maxLength={6}
            onChange={(e) => {
              setInvoice(e.target.value.toUpperCase());
              setSaved(false);
            }}
          />
        </label>
        <label>
          Mulai berlaku
          <input
            type="datetime-local"
            value={from}
            disabled={busy}
            onChange={(e) => {
              setFrom(e.target.value);
              setSaved(false);
            }}
          />
        </label>
        <label>
          Alasan
          <textarea
            value={reason}
            disabled={busy}
            onChange={(e) => {
              setReason(e.target.value);
              setSaved(false);
            }}
          />
        </label>
        {problems.length ? (
          <Notice kind="error">
            <ul>
              {problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          </Notice>
        ) : null}
        {error ? <Notice kind="error">{error}</Notice> : null}
        {saved ? (
          <p role="status">Konsep tersimpan. Ajukan &quot;nyalakan&quot; dari daftar.</p>
        ) : null}
        <button type="submit" disabled={busy || !ready}>
          Simpan konsep
        </button>
      </form>
    </Fold>
  );
}
