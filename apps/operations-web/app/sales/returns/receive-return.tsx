'use client';

import { useQuery } from '@tanstack/react-query';
import { Button, Notice } from '@tbpsr/ui';
import { useRef, useState } from 'react';
import { ApiError, apiRequest } from '../../lib/api';
import type { Locale } from '../../lib/i18n';

// RET-04/05 (Owner decision 2026-12-03): the warehouse or the counter cashier receives the goods
// of an approved return and sorts them at once: still sellable (back to stock) or damaged (to the
// branch's damaged-goods place, never sold). Part of a return may come later.
export type ReturnDetail = {
  id: string;
  document_no: string;
  status: string;
  version_no: number;
  invoice_no: string;
  customer_name: string | null;
  items: {
    id: string;
    line_no: number;
    description: string;
    unit: string;
    qty: string;
    received_qty: string;
    condition_code: string;
  }[];
};

const text = {
  'id-ID': {
    title: (no: string) => `Terima barang retur ${no}`,
    help: 'Pelanggan harus membawa semua barang retur. Hitung barangnya: yang masih bagus masuk "Layak jual" (kembali jadi stok), yang rusak masuk "Rusak" (disimpan terpisah, tidak dijual). Layak jual + rusak harus sama dengan jumlah retur.',
    loading: 'Memuat retur…',
    asked: 'Diretur',
    already: 'Sudah diterima',
    left: 'Belum diterima',
    sellable: (name: string) => `Layak jual ${name}`,
    damaged: (name: string) => `Rusak ${name}`,
    done: 'Sudah diterima semua',
    note: 'Catatan (boleh kosong)',
    nothing: 'Isi jumlah layak jual atau rusak pada minimal satu barang.',
    tooMuch: (name: string, left: string, unit: string) =>
      `${name}: paling banyak ${left} ${unit} lagi.`,
    incomplete: (name: string, left: string, got: string, unit: string) =>
      `Pelanggan harus membawa semua barang retur. ${name}: perlu ${left} ${unit}, tercatat ${got} ${unit}. Jika barang tidak dibawa semua, batalkan retur ini.`,
    submit: 'Simpan penerimaan',
    saving: 'Menyimpan…',
    close: 'Tutup',
    unknown: 'Belum bisa diproses. Coba lagi; data yang sama tidak tersimpan dua kali.',
  },
  'en-US': {
    title: (no: string) => `Receive return goods ${no}`,
    help: 'The customer must bring every returned item. Count them: good ones go to "Sellable" (back to stock), damaged ones to "Damaged" (kept apart, never sold). Sellable + damaged must equal the returned quantity.',
    loading: 'Loading return…',
    asked: 'Returned',
    already: 'Already received',
    left: 'Not yet received',
    sellable: (name: string) => `Sellable ${name}`,
    damaged: (name: string) => `Damaged ${name}`,
    done: 'All received',
    note: 'Notes (optional)',
    nothing: 'Enter a sellable or damaged quantity on at least one item.',
    tooMuch: (name: string, left: string, unit: string) => `${name}: at most ${left} ${unit} more.`,
    incomplete: (name: string, left: string, got: string, unit: string) =>
      `The customer must bring every returned item. ${name}: needs ${left} ${unit}, counted ${got} ${unit}. If not everything is brought, cancel this return.`,
    submit: 'Save receipt',
    saving: 'Saving…',
    close: 'Close',
    unknown: 'Could not be processed. Try again; the same data is not saved twice.',
  },
} as const;
const trim = (v: string) => (v.includes('.') ? v.replace(/\.?0+$/u, '') : v);
/** Exact 4-decimal arithmetic on quantity strings. */
const units = (v: string) => {
  const [i = '0', f = ''] = (v || '0').split('.');
  return BigInt(i || '0') * 10000n + BigInt((f + '0000').slice(0, 4));
};
const show = (n: bigint) => trim(`${n / 10000n}.${(n % 10000n).toString().padStart(4, '0')}`);
const clean = (v: string) => v.replace(/[^\d.]/gu, '');

export function ReceiveReturn({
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
  const [good, setGood] = useState<Record<string, string>>({});
  const [bad, setBad] = useState<Record<string, string>>({});
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const key = useRef<string | null>(null);

  const detail = useQuery({
    queryKey: ['sales-return', companyId, returnId],
    retry: false,
    queryFn: () =>
      apiRequest<ReturnDetail>(`/api/v1/sales-returns/${encodeURIComponent(returnId)}`, {
        accessToken,
        companyId,
      }),
  });
  const d = detail.data?.data;

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy || !d) return;
    const items = d.items.flatMap((item) => [
      ...(units(good[item.id] ?? '') > 0n
        ? [{ sales_return_item_id: item.id, condition: 'SELLABLE', qty: good[item.id]! }]
        : []),
      ...(units(bad[item.id] ?? '') > 0n
        ? [{ sales_return_item_id: item.id, condition: 'DAMAGED', qty: bad[item.id]! }]
        : []),
    ]);
    if (!items.length) {
      setProblem(t.nothing);
      return;
    }
    for (const item of d.items) {
      const left = units(item.qty) - units(item.received_qty);
      const got = units(good[item.id] ?? '') + units(bad[item.id] ?? '');
      if (got > left) {
        setProblem(t.tooMuch(item.description, show(left), item.unit));
        return;
      }
      // RET-07 (Owner 2026-12-04): every returned item comes back at once.
      if (got !== left) {
        setProblem(t.incomplete(item.description, show(left), show(got), item.unit));
        return;
      }
    }
    setBusy(true);
    setProblem('');
    key.current ??= crypto.randomUUID();
    try {
      const r = await apiRequest<{ document_no: string; status: string }>(
        `/api/v1/sales-returns/${encodeURIComponent(d.id)}/receive`,
        {
          method: 'POST',
          accessToken,
          companyId,
          idempotencyKey: key.current,
          body: {
            expected_version: d.version_no,
            ...(note.trim() ? { note: note.trim() } : {}),
            items,
          },
        },
      );
      key.current = null;
      onDone(
        locale === 'en-US'
          ? `Goods of return ${r.data.document_no} received.`
          : `Barang retur ${r.data.document_no} diterima.`,
      );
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
      <fieldset disabled={busy} aria-busy={busy} className="stack">
        {d.items.map((item) => {
          const left = units(item.qty) - units(item.received_qty);
          return (
            <div className="card stack" key={item.id}>
              <strong>{item.description}</strong>
              <dl className="master-definition-grid">
                <div>
                  <dt>{t.asked}</dt>
                  <dd>
                    {trim(item.qty)} {item.unit}
                  </dd>
                </div>
                <div>
                  <dt>{t.already}</dt>
                  <dd>
                    {trim(item.received_qty)} {item.unit}
                  </dd>
                </div>
                <div>
                  <dt>{t.left}</dt>
                  <dd>
                    {show(left)} {item.unit}
                  </dd>
                </div>
              </dl>
              {left > 0n ? (
                <div className="compact-actions">
                  <label className="field">
                    <span>{t.sellable(item.description)}</span>
                    <input
                      inputMode="decimal"
                      value={good[item.id] ?? ''}
                      onChange={(e) => setGood((g) => ({ ...g, [item.id]: clean(e.target.value) }))}
                    />
                  </label>
                  <label className="field">
                    <span>{t.damaged(item.description)}</span>
                    <input
                      inputMode="decimal"
                      value={bad[item.id] ?? ''}
                      onChange={(e) => setBad((b) => ({ ...b, [item.id]: clean(e.target.value) }))}
                    />
                  </label>
                </div>
              ) : (
                <p>{t.done}</p>
              )}
            </div>
          );
        })}
        <label className="field">
          <span>{t.note}</span>
          <textarea maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
        <div className="compact-actions">
          <Button type="submit">{busy ? t.saving : t.submit}</Button>
          <Button type="button" className="secondary" onClick={onClose}>
            {t.close}
          </Button>
        </div>
      </fieldset>
    </form>
  );
}
