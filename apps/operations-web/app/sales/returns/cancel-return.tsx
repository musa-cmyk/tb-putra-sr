'use client';

import { useQuery } from '@tanstack/react-query';
import { Button, Notice } from '@tbpsr/ui';
import { useRef, useState } from 'react';
import { ApiError, apiRequest } from '../../lib/api';
import type { Locale } from '../../lib/i18n';

// RET-07 (Owner decision 2026-12-04): the customer must bring every returned item. When they do
// not, the approved return is cancelled with a note; nothing was received, so no stock or money
// moves and the quantity is free for a new request.
const text = {
  'id-ID': {
    title: (no: string) => `Batalkan retur ${no}`,
    help: 'Pakai ini bila pelanggan tidak membawa semua barang retur. Belum ada barang yang diterima, jadi stok dan uang tidak berubah.',
    loading: 'Memuat retur…',
    note: 'Alasan pembatalan',
    submit: 'Batalkan retur',
    saving: 'Menyimpan…',
    close: 'Tutup',
    done: (no: string) => `Retur ${no} dibatalkan.`,
    unknown: 'Belum bisa diproses. Coba lagi; data yang sama tidak tersimpan dua kali.',
  },
  'en-US': {
    title: (no: string) => `Cancel return ${no}`,
    help: 'Use this when the customer did not bring every returned item. Nothing was received, so stock and money do not change.',
    loading: 'Loading return…',
    note: 'Reason for cancelling',
    submit: 'Cancel return',
    saving: 'Saving…',
    close: 'Close',
    done: (no: string) => `Return ${no} cancelled.`,
    unknown: 'Could not be processed. Try again; the same data is not saved twice.',
  },
} as const;

export function CancelReturn({
  locale,
  returnId,
  accessToken,
  companyId,
  onDone,
  onClose,
}: {
  locale: Locale;
  returnId: string;
  accessToken: string;
  companyId: string;
  onDone: (message: string) => void;
  onClose: () => void;
}) {
  const t = locale === 'en-US' ? text['en-US'] : text['id-ID'];
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const key = useRef<string | null>(null);
  const detail = useQuery({
    queryKey: ['sales-return', companyId, returnId],
    retry: false,
    queryFn: () =>
      apiRequest<{ id: string; document_no: string; version_no: number }>(
        `/api/v1/sales-returns/${encodeURIComponent(returnId)}`,
        { accessToken, companyId },
      ),
  });
  const d = detail.data?.data;

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy || !d || !note.trim()) return;
    setBusy(true);
    setProblem('');
    key.current ??= crypto.randomUUID();
    try {
      const r = await apiRequest<{ document_no: string }>(
        `/api/v1/sales-returns/${encodeURIComponent(d.id)}/cancel`,
        {
          method: 'POST',
          accessToken,
          companyId,
          idempotencyKey: key.current,
          body: { expected_version: d.version_no, note: note.trim() },
        },
      );
      key.current = null;
      onDone(t.done(r.data.document_no));
    } catch (e) {
      if (e instanceof ApiError && (e.status ?? 500) < 500) key.current = null;
      setProblem(e instanceof ApiError ? e.message : t.unknown);
    } finally {
      setBusy(false);
    }
  }

  if (detail.isError)
    return (
      <Notice kind="error">
        {detail.error instanceof ApiError ? detail.error.message : t.unknown}
      </Notice>
    );
  if (!d) return <p>{t.loading}</p>;
  return (
    <form
      className="card stack"
      aria-label={t.title(d.document_no)}
      onSubmit={(e) => void submit(e)}
    >
      <h3>{t.title(d.document_no)}</h3>
      <p className="tip-text">{t.help}</p>
      {problem ? <Notice kind="error">{problem}</Notice> : null}
      <label className="field">
        <span>{t.note}</span>
        <textarea required maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
      </label>
      <div className="compact-actions">
        <Button type="submit" disabled={busy || !note.trim()}>
          {busy ? t.saving : t.submit}
        </Button>
        <Button type="button" className="secondary" onClick={onClose}>
          {t.close}
        </Button>
      </div>
    </form>
  );
}
