'use client';
import { useRef, useState } from 'react';
import Link from 'next/link';
import { Button, Notice } from '@tbpsr/ui';
import { useSession } from '../../providers';
import type { apiRequest } from '../../lib/api';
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
export function ApprovalRecoveryPanel({
  order,
  reasons,
  request,
  onChanged,
}: {
  order: Order;
  reasons: { id: string; name: string; requires_note: boolean; requires_attachment: boolean }[];
  request: Request;
  onChanged: (order: Order) => void;
}) {
  const { profile } = useSession(),
    [resolution, setResolution] = useState<'REVISE' | 'CANCEL'>('REVISE'),
    [reason, setReason] = useState(''),
    [note, setNote] = useState(''),
    [review, setReview] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const intent = useRef<{ fingerprint: string; key: string } | null>(null);
  const approval = order.approval,
    canRevise = profile?.permissions.includes('sales.order.update'),
    canCancel = profile?.permissions.includes('sales.order.cancel');
  if (!approval) return null;
  const terminal = ['REJECTED', 'CANCELLED', 'EXPIRED'].includes(approval.status),
    selected = canRevise ? resolution : 'CANCEL';
  const labels: Record<string, string> = {
    PENDING: 'Menunggu',
    IN_REVIEW: 'Sedang diperiksa',
    APPROVED: 'Disetujui',
    RETURNED: 'Dikembalikan',
    REJECTED: 'Ditolak',
    CANCELLED: 'Dibatalkan',
    EXPIRED: 'Kedaluwarsa',
  };
  async function submit() {
    if (!approval || busy || !review) return;
    const body = {
        expected_version: order.version_no,
        approval_request_id: approval.request_id,
        resolution: selected,
        note: note.trim(),
        ...(selected === 'CANCEL' ? { reason_code_id: reason } : {}),
      },
      fingerprint = JSON.stringify([order.id, body]);
    if (intent.current?.fingerprint !== fingerprint)
      intent.current = { fingerprint, key: crypto.randomUUID() };
    setBusy(true);
    setError('');
    try {
      await request('/api/v1/sales-orders/' + order.id + '/approval-recovery', {
        method: 'POST',
        body,
        idempotencyKey: intent.current.key,
      });
      const saved = (await request<Order>('/api/v1/sales-orders/' + order.id)).data;
      onChanged(saved);
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : 'Hasil belum diketahui. Ulangi dengan pilihan yang sama atau muat ulang pesanan.',
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="card stack" aria-label="Pemeriksaan dan pemulihan pesanan">
      <h3>Pemeriksaan pesanan</h3>
      <p>
        Keputusan pemeriksaan: <strong>{labels[approval.status] ?? approval.status}</strong>.
      </p>
      {profile?.permissions.includes('approval.request.read') && (
        <p>
          <Link
            className="button-link secondary-link"
            href={{
              pathname: `/approvals/${approval.request_id}`,
            }}
          >
            Lihat permintaan pemeriksaan
          </Link>
        </p>
      )}
      {order.status === 'PENDING_APPROVAL' && !terminal && (
        <Notice>
          Pesanan menunggu keputusan pemeriksa. Harga usulan dan cadangan stok belum diterapkan.
        </Notice>
      )}
      {order.status === 'PENDING_APPROVAL' && terminal && (canRevise || canCancel) && (
        <fieldset className="card stack" disabled={busy}>
          <legend>Pulihkan pesanan</legend>
          <p>
            Permintaan sebelumnya sudah berakhir. Riwayatnya tetap tersimpan. Pilih revisi atau
            pembatalan sebelum melanjutkan.
          </p>
          <div className="field">
            <label htmlFor="approval-recovery-resolution">Tindakan pemulihan</label>{' '}
            <select
              id="approval-recovery-resolution"
              value={selected}
              onChange={(e) => {
                setResolution(e.target.value as 'REVISE' | 'CANCEL');
                setReview(false);
              }}
            >
              {canRevise && <option value="REVISE">Kembalikan untuk revisi</option>}
              {canCancel && <option value="CANCEL">Batalkan pesanan</option>}
            </select>
          </div>
          {selected === 'CANCEL' && (
            <div className="field">
              <label htmlFor="approval-recovery-reason">Alasan pembatalan pemulihan</label>{' '}
              <select
                id="approval-recovery-reason"
                value={reason}
                onChange={(e) => {
                  setReason(e.target.value);
                  setReview(false);
                }}
              >
                <option value="">Pilih alasan</option>
                {reasons.map((r) => (
                  <option key={r.id} value={r.id} disabled={r.requires_attachment}>
                    {r.name}
                    {r.requires_attachment ? ' (memerlukan lampiran)' : ''}
                  </option>
                ))}
              </select>
            </div>
          )}
          <div className="field">
            <label htmlFor="approval-recovery-note">Catatan pemulihan</label>{' '}
            <textarea
              id="approval-recovery-note"
              required
              maxLength={2000}
              value={note}
              onChange={(e) => {
                setNote(e.target.value);
                setReview(false);
              }}
            />
          </div>
          {review ? (
            <>
              <Notice>
                {selected === 'REVISE'
                  ? 'Pesanan akan kembali ke tahap revisi. Harga belum berubah; tinjau dan ajukan ulang bila diperlukan.'
                  : 'Pesanan akan dibatalkan dengan alasan dan catatan ini. Cadangan milik pesanan dilepas bila ada.'}
              </Notice>
              <Button onClick={() => void submit()}>Ya, pulihkan pesanan</Button>{' '}
              <Button onClick={() => setReview(false)}>Kembali</Button>
            </>
          ) : (
            <Button
              disabled={!note.trim() || (selected === 'CANCEL' && !reason)}
              onClick={() => setReview(true)}
            >
              Tinjau pemulihan pesanan
            </Button>
          )}
        </fieldset>
      )}
      {order.status === 'RETURNED' && (
        <p>
          Pesanan dapat diperbaiki melalui pilihan di atas atau{' '}
          <Link href={{ pathname: '/sales/manual-pricing' }}>harga dan diskon konsep</Link>.
          Persetujuan lama tetap menjadi riwayat.
        </p>
      )}
      {error && <Notice kind="error">{error}</Notice>}
    </section>
  );
}
