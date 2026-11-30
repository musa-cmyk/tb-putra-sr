'use client';

import { Button, Notice } from '@tbpsr/ui';
import { useEffect, useRef, useState } from 'react';
import { PhotoUnreadableError, shrinkPhoto } from '../components/product-photo-shrink';
import { ApiError, apiRequest } from '../lib/api';
import type { Locale } from '../lib/i18n';
import { useSession } from '../providers';

// DLV-09 (Owner decision DLV-01): proof of delivery = recipient name + server time + one photo.
// The photo is shrunk on the device (at most 512 KB), uploaded, then the delivery is completed with
// the delivered quantity per line. Partial delivery leaves the rest "in transit" (DLV-03).
export type PodLine = {
  id: string;
  line_no: number;
  name: string;
  unit: string;
  dispatched_qty_base: string;
};
export type PodDoc = {
  id: string;
  status: string;
  version_no: number;
  recipient_name: string;
  items: PodLine[];
  proof_of_delivery: {
    recipient_name: string;
    received_at: string;
    notes: string | null;
    result_status: string;
  } | null;
};

const text = {
  'id-ID': {
    title: 'Bukti terima',
    recipient: 'Nama penerima',
    photo: 'Foto barang diterima',
    photoHint: 'Ambil satu foto barang di lokasi. Foto dikecilkan otomatis sebelum dikirim.',
    received: 'Diterima',
    qty: (name: string) => `Jumlah diterima ${name}`,
    of: (sent: string, unit: string) => `dari ${sent} ${unit}`,
    notes: 'Catatan (boleh kosong)',
    submit: 'Simpan bukti terima',
    saving: 'Menyimpan…',
    needPhoto: 'Ambil foto bukti terima dulu.',
    unreadable: 'Foto tidak bisa dibaca. Coba ambil foto lagi.',
    full: 'Semua barang diterima.',
    partial: 'Sebagian diterima; sisanya masih dalam perjalanan sampai dikembalikan ke gudang.',
    at: 'Jam terima (server)',
    by: 'Penerima',
    noteLabel: 'Catatan',
    photoAlt: 'Foto bukti terima',
    unknown: 'Belum bisa disimpan. Coba lagi; data yang sama tidak tersimpan dua kali.',
  },
  'en-US': {
    title: 'Proof of delivery',
    recipient: 'Recipient name',
    photo: 'Photo of the delivered goods',
    photoHint: 'Take one photo at the site. It is shrunk automatically before upload.',
    received: 'Received',
    qty: (name: string) => `Quantity received ${name}`,
    of: (sent: string, unit: string) => `of ${sent} ${unit}`,
    notes: 'Notes (optional)',
    submit: 'Save proof of delivery',
    saving: 'Saving…',
    needPhoto: 'Take the delivery photo first.',
    unreadable: 'The photo cannot be read. Take it again.',
    full: 'All goods received.',
    partial: 'Partly received; the rest stays in transit until returned to the warehouse.',
    at: 'Received at (server time)',
    by: 'Recipient',
    noteLabel: 'Notes',
    photoAlt: 'Proof of delivery photo',
    unknown: 'Could not be saved. Try again; the same data is not saved twice.',
  },
} as const;
const trim = (v: string) => (v.includes('.') ? v.replace(/\.?0+$/u, '') : v);

export function DeliveryPod({
  doc,
  locale,
  formatDateTime,
  onDone,
}: {
  doc: PodDoc;
  locale: Locale;
  formatDateTime: (iso: string, style: 'medium') => string;
  onDone: () => void;
}) {
  const t = locale === 'en-US' ? text['en-US'] : text['id-ID'];
  const { accessToken, profile } = useSession();
  const companyId = profile?.session.context?.company_id;
  const canComplete = Boolean(profile?.permissions.includes('delivery.complete'));
  const canSee = canComplete || Boolean(profile?.permissions.includes('delivery.order.read'));
  const [recipient, setRecipient] = useState(doc.recipient_name);
  const [qty, setQty] = useState<Record<string, string>>(() =>
    Object.fromEntries(doc.items.map((i) => [i.id, trim(i.dispatched_qty_base)])),
  );
  const [notes, setNotes] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [photoUrl, setPhotoUrl] = useState('');
  // The upload and the completion each keep one key until they succeed (safe retries).
  const upload = useRef<{ key: string; bytes: ArrayBuffer; attachment?: string } | null>(null);
  const finish = useRef<string | null>(null);

  useEffect(() => {
    if (!doc.proof_of_delivery || !canSee || !accessToken || !companyId) return;
    let live = true;
    let url = '';
    apiRequest<Blob>(`/api/v1/delivery-orders/${encodeURIComponent(doc.id)}/pod-photo`, {
      accessToken,
      companyId,
      responseType: 'blob',
    })
      .then((r) => {
        if (!live) return;
        url = URL.createObjectURL(r.data);
        setPhotoUrl(url);
      })
      .catch(() => undefined);
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [doc.id, doc.proof_of_delivery, canSee, accessToken, companyId]);

  if (doc.proof_of_delivery) {
    const pod = doc.proof_of_delivery;
    return (
      <section className="stack" aria-label={t.title}>
        <h2>{t.title}</h2>
        <p>{pod.result_status === 'DELIVERED' ? t.full : t.partial}</p>
        <dl className="master-definition-grid">
          <div>
            <dt>{t.by}</dt>
            <dd>{pod.recipient_name}</dd>
          </div>
          <div>
            <dt>{t.at}</dt>
            <dd>{formatDateTime(pod.received_at, 'medium')}</dd>
          </div>
          {pod.notes ? (
            <div>
              <dt>{t.noteLabel}</dt>
              <dd>{pod.notes}</dd>
            </div>
          ) : null}
        </dl>
        {photoUrl ? <img className="delivery-pod-photo" src={photoUrl} alt={t.photoAlt} /> : null}
      </section>
    );
  }
  if (doc.status !== 'OUT_FOR_DELIVERY' || !canComplete) return null;

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy || !accessToken || !companyId) return;
    if (!file && !upload.current) {
      setProblem(t.needPhoto);
      return;
    }
    setBusy(true);
    setProblem('');
    try {
      if (file && (!upload.current || !upload.current.attachment)) {
        if (!upload.current)
          upload.current = { key: crypto.randomUUID(), bytes: await shrinkPhoto(file) };
        const r = await apiRequest<{ attachment_id: string }>(
          `/api/v1/delivery-orders/${encodeURIComponent(doc.id)}/pod-photo`,
          {
            method: 'POST',
            accessToken,
            companyId,
            idempotencyKey: upload.current.key,
            rawBody: upload.current.bytes,
          },
        );
        upload.current.attachment = r.data.attachment_id;
      }
      finish.current ??= crypto.randomUUID();
      await apiRequest(`/api/v1/delivery-orders/${encodeURIComponent(doc.id)}/complete`, {
        method: 'POST',
        accessToken,
        companyId,
        idempotencyKey: finish.current,
        body: {
          expected_version: doc.version_no,
          recipient_name: recipient,
          photo_attachment_id: upload.current!.attachment,
          ...(notes.trim() ? { notes: notes.trim() } : {}),
          items: doc.items.map((i) => ({
            delivery_order_item_id: i.id,
            delivered_qty: qty[i.id] || '0',
          })),
        },
      });
      finish.current = null;
      onDone();
    } catch (e) {
      if (e instanceof PhotoUnreadableError) {
        upload.current = null;
        setProblem(t.unreadable);
      } else {
        if (e instanceof ApiError && (e.status ?? 500) < 500) finish.current = null;
        setProblem(e instanceof ApiError ? e.message : t.unknown);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="stack" aria-label={t.title} onSubmit={(e) => void submit(e)}>
      <h2>{t.title}</h2>
      {problem ? <Notice kind="error">{problem}</Notice> : null}
      <fieldset disabled={busy} aria-busy={busy} className="stack">
        <label className="field">
          <span>{t.recipient}</span>
          <input
            required
            maxLength={160}
            value={recipient}
            onChange={(e) => setRecipient(e.target.value)}
          />
        </label>
        <div className="field">
          <label htmlFor={`pod-photo-${doc.id}`}>{t.photo}</label>
          <input
            id={`pod-photo-${doc.id}`}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            capture="environment"
            aria-describedby={`pod-photo-hint-${doc.id}`}
            onChange={(e) => {
              upload.current = null;
              setFile(e.target.files?.[0] ?? null);
            }}
          />
          <small id={`pod-photo-hint-${doc.id}`}>{t.photoHint}</small>
        </div>
        {doc.items.map((i) => (
          <label className="field" key={i.id}>
            <span>
              {t.received} {i.name} ({t.of(trim(i.dispatched_qty_base), i.unit)})
            </span>
            <input
              inputMode="decimal"
              aria-label={t.qty(i.name)}
              value={qty[i.id] ?? ''}
              onChange={(e) =>
                setQty((q) => ({ ...q, [i.id]: e.target.value.replace(/[^\d.]/gu, '') }))
              }
            />
          </label>
        ))}
        <label className="field">
          <span>{t.notes}</span>
          <textarea maxLength={500} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </label>
        <div>
          <Button type="submit">{busy ? t.saving : t.submit}</Button>
        </div>
      </fieldset>
    </form>
  );
}
