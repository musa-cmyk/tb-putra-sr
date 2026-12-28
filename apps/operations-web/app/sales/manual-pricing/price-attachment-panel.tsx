'use client';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button, Notice } from '@tbpsr/ui';
import type { apiRequest } from '../../lib/api';
import { useSession } from '../../providers';
import styles from './price-attachment-panel.module.css';

export type SalesFileRequest = <T>(
  path: string,
  options?: {
    method?: 'GET' | 'POST' | 'PUT';
    body?: unknown;
    rawBody?: ArrayBuffer;
    responseType?: 'blob';
    expectedVersion?: number;
  },
) => ReturnType<typeof apiRequest<T>>;
interface FileRow {
  id: string;
  file_name: string;
  status: string;
  attachment_id: string | null;
  order_version: number;
}
export async function downloadSalesEvidence(
  request: SalesFileRequest,
  id: string,
  approvalId?: string,
) {
  const instruction = await request<{ download_url: string }>(
    `/api/v1/sales-price-attachments/${id}/download${approvalId ? '?approval_id=' + approvalId : ''}`,
  );
  const result = await request<Blob>(instruction.data.download_url, { responseType: 'blob' });
  const url = URL.createObjectURL(result.data),
    anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = 'bukti-harga.png';
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export function PriceAttachmentPanel({
  orderId,
  version,
  request,
  onSelect,
}: {
  orderId: string;
  version: number;
  request: SalesFileRequest;
  onSelect: (id: string | null) => void;
}) {
  const { profile } = useSession();
  const [file, setFile] = useState<File | null>(null),
    [selected, setSelected] = useState(''),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const listing = useQuery({
    queryKey: [
      'sales-price-files',
      profile?.session.id,
      profile?.session.context,
      orderId,
      version,
    ],
    retry: false,
    queryFn: async () =>
      (await request<FileRow[]>(`/api/v1/sales-orders/${orderId}/price-files`)).data,
  });
  async function upload() {
    if (!file || busy) return;
    setBusy(true);
    setError('');
    try {
      if (
        file.type !== 'image/png' ||
        !file.name.toLowerCase().endsWith('.png') ||
        file.size < 1 ||
        file.size > 1048576
      )
        throw Error('Pilih satu PNG maksimal 1 MiB.');
      const bytes = await file.arrayBuffer(),
        hash = await crypto.subtle.digest('SHA-256', bytes),
        sha256 = Array.from(new Uint8Array(hash), (byte) =>
          byte.toString(16).padStart(2, '0'),
        ).join('');
      const intent = await request<{ id: string; upload_url: string }>(
        `/api/v1/sales-orders/${orderId}/price-files`,
        {
          method: 'POST',
          expectedVersion: version,
          body: { file_name: file.name, mime_type: 'image/png', byte_size: file.size, sha256 },
        },
      );
      await request(intent.data.upload_url, { method: 'PUT', rawBody: bytes });
      await request(`/api/v1/sales-price-files/${intent.data.id}/complete`, {
        method: 'POST',
        body: {},
      });
      await listing.refetch();
      setFile(null);
    } catch (value) {
      setError(value instanceof Error ? value.message : 'Unggah belum berhasil.');
    } finally {
      setBusy(false);
    }
  }
  async function cancel(id: string) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await request(`/api/v1/sales-price-files/${id}/cancel`, { method: 'POST', body: {} });
      await listing.refetch();
    } catch (value) {
      setError(value instanceof Error ? value.message : 'Pembatalan belum berhasil.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className={styles.panel} aria-label="Lampiran harga">
      <h3>Bukti untuk seluruh pengajuan</h3>
      <p>
        Satu PNG sintetis, maksimal 1 MiB. File disimpan privat dan baru bisa dipakai setelah
        pemeriksaan selesai.
      </p>
      <div className="field">
        <label htmlFor="price-proof">Berkas PNG</label>
        <input
          id="price-proof"
          type="file"
          accept="image/png,.png"
          disabled={busy}
          onChange={(event) => setFile(event.target.files?.[0] ?? null)}
        />
      </div>
      <Button type="button" disabled={!file || busy} onClick={() => void upload()}>
        Unggah dan ajukan pemeriksaan berkas
      </Button>
      <Button
        type="button"
        disabled={listing.isFetching || busy}
        onClick={() => void listing.refetch()}
      >
        Muat ulang status berkas
      </Button>
      {error ? <Notice kind="error">{error}</Notice> : null}
      {listing.isError ? (
        <Notice kind="error">Status berkas belum tersedia. Periksa izin dan muat ulang.</Notice>
      ) : null}
      {listing.data
        ?.filter((row) => row.status !== 'CANCELLED')
        .map((row) => (
          <p key={row.id}>
            {row.file_name}:{' '}
            {row.status === 'CLEAN'
              ? 'Lolos pemeriksaan'
              : row.status === 'QUEUED' || row.status === 'SCANNING'
                ? 'Menunggu pemeriksaan lokal; status dapat dibuka kembali'
                : row.status === 'UPLOADING' || row.status === 'QUARANTINED'
                  ? 'Unggahan belum selesai'
                  : 'Pemeriksaan belum berhasil'}
          </p>
        ))}
      {listing.data
        ?.filter((row) =>
          ['UPLOADING', 'QUARANTINED', 'QUEUED', 'FAILED', 'REJECTED'].includes(row.status),
        )
        .map((row) => (
          <Button
            key={'cancel-' + row.id}
            type="button"
            disabled={busy}
            onClick={() => void cancel(row.id)}
          >
            Batalkan pengiriman {row.file_name} (file tetap disimpan)
          </Button>
        ))}
      <div className="field">
        <label htmlFor="accepted-price-proof">Bukti yang sudah diperiksa</label>
        <select
          id="accepted-price-proof"
          value={selected}
          onChange={(event) => {
            setSelected(event.target.value);
            onSelect(event.target.value || null);
          }}
        >
          <option value="">Pilih bukti untuk pengajuan ini</option>
          {listing.data
            ?.filter((row) => row.status === 'CLEAN' && row.attachment_id)
            .map((row) => (
              <option key={row.id} value={row.attachment_id!}>
                {row.file_name}
              </option>
            ))}
        </select>
      </div>
      {selected ? (
        <Button
          type="button"
          onClick={() => {
            setError('');
            void downloadSalesEvidence(request, selected).catch((value) =>
              setError(value instanceof Error ? value.message : 'Unduhan belum berhasil.'),
            );
          }}
        >
          Unduh bukti terpilih
        </Button>
      ) : null}
    </section>
  );
}
