'use client';

import { useQuery } from '@tanstack/react-query';
import { Button, Notice } from '@tbpsr/ui';
import { useRef, useState } from 'react';
import { ApiError, apiRequest } from '../../lib/api';
import type { Locale } from '../../lib/i18n';

// RET-06 (Owner decisions 2026-11-26 RET-04 and 2026-12-03): once all goods are back, the cashier
// settles the return. The value first reduces what the customer still owes on the invoice; the
// rest is paid back in cash from the cashier's own open drawer. No second approval.
// RFD-01 (Owner 2026-11-26): an invoice paid by transfer/QRIS is paid back by transfer: the
// cashier asks, the Pemeriksa approves, then the Owner/Finance records the transfer (bank +
// reference) and the return is settled. No money leaves the drawer.
// DEP-04 (Owner 2026-12-06): instead, the customer may keep the money as deposit: the cashier
// settles it at once, nothing leaves the drawer or the bank.
export type SettlementPreview = {
  id: string;
  document_no: string;
  status: string;
  version_no: number;
  invoice_no: string;
  return_value: string;
  // FEE-01: restocking fee kept by the store (0 when not set).
  restocking_fee?: string;
  restock_sellable_pct?: string;
  restock_damaged_pct?: string;
  // PICKUP-01: pickup fee fixed on the request.
  pickup_fee?: string;
  invoice_owed: string;
  offset_amount: string;
  refund_amount: string;
  drawer: { id: string; document_no: string } | null;
  refund_route: 'NONE' | 'CASH' | 'TRANSFER';
  transfer: {
    id: string;
    status: 'REQUESTED' | 'APPROVED' | 'PAID' | 'REJECTED' | 'CANCELLED';
    approval_status: string | null;
    approval_no: string | null;
  } | null;
  can_pay_transfer: boolean;
  problem: string | null;
  deposit_problem?: string | null;
};
type Bank = { id: string; name: string; active: boolean };

const text = {
  'id-ID': {
    title: (no: string) => `Selesaikan retur ${no}`,
    loading: 'Memuat retur…',
    value: 'Nilai retur',
    fee: (s: string, d: string) =>
      `Biaya restocking (layak jual ${s}%, rusak ${d}%) - ditahan toko`,
    pickupFee: 'Ongkir jemput - ditahan toko',
    owed: (no: string) => `Sisa utang pelanggan di faktur ${no}`,
    offset: 'Memotong utang pelanggan',
    refund: 'Uang tunai dikembalikan',
    drawer: 'Dari laci kas',
    noRefund: 'Tidak ada uang yang keluar; seluruh nilai retur memotong utang pelanggan.',
    giveCash: (amount: string) => `Serahkan ${amount} tunai kepada pelanggan setelah menyimpan.`,
    submit: 'Selesaikan retur',
    saving: 'Menyimpan…',
    close: 'Tutup',
    done: (no: string) => `Retur ${no} selesai.`,
    transferRefund: 'Dikembalikan lewat transfer balik',
    transferIntro:
      'Faktur ini dibayar transfer/QRIS, jadi uangnya tidak diambil dari laci. Kasir mengajukan transfer balik, Pemeriksa menyetujui, lalu Pemilik/Keuangan mentransfer dan mencatat nomor referensinya.',
    ask: 'Ajukan transfer balik',
    asked: (no: string) => `Transfer balik retur ${no} diajukan; menunggu Pemeriksa.`,
    waiting: (no: string | null) => `Menunggu persetujuan Pemeriksa${no ? ` (${no})` : ''}.`,
    approvedWait: 'Sudah disetujui Pemeriksa. Pemilik/Keuangan yang mentransfer dan mencatatnya.',
    rejected: 'Pengajuan sebelumnya tidak disetujui; boleh diajukan lagi.',
    noAsk: 'Kasir yang boleh menyelesaikan retur yang mengajukan transfer balik.',
    bank: 'Dari rekening toko',
    chooseBank: 'Pilih rekening',
    reference: 'Nomor referensi transfer',
    pay: 'Catat transfer balik',
    paid: (no: string) => `Transfer balik dicatat; retur ${no} selesai.`,
    depositChoice: (amount: string) =>
      `Atau, bila pelanggan mau, ${amount} disimpan sebagai deposit pelanggan (bisa dipakai belanja atau ditarik nanti).`,
    toDeposit: 'Simpan sebagai deposit',
    deposited: (no: string) => `Retur ${no} selesai; uangnya masuk deposit pelanggan.`,
    unknown: 'Belum bisa diproses. Coba lagi; data yang sama tidak tersimpan dua kali.',
  },
  'en-US': {
    title: (no: string) => `Settle return ${no}`,
    loading: 'Loading return…',
    value: 'Return value',
    fee: (s: string, d: string) =>
      `Restocking fee (sellable ${s}%, damaged ${d}%) - kept by the store`,
    pickupFee: 'Pickup fee - kept by the store',
    owed: (no: string) => `Customer still owes on invoice ${no}`,
    offset: 'Reduces what the customer owes',
    refund: 'Cash paid back',
    drawer: 'From cash drawer',
    noRefund: 'No cash goes out; the whole return value reduces what the customer owes.',
    giveCash: (amount: string) => `Hand ${amount} in cash to the customer after saving.`,
    submit: 'Settle return',
    saving: 'Saving…',
    close: 'Close',
    done: (no: string) => `Return ${no} settled.`,
    transferRefund: 'Paid back by transfer',
    transferIntro:
      'This invoice was paid by transfer/QRIS, so the money does not come from the drawer. The cashier asks for a transfer back, the checker approves, then the Owner/Finance transfers it and records the reference.',
    ask: 'Ask for a transfer back',
    asked: (no: string) => `Transfer back for return ${no} requested; waiting for the checker.`,
    waiting: (no: string | null) => `Waiting for the checker's approval${no ? ` (${no})` : ''}.`,
    approvedWait: 'Approved by the checker. The Owner/Finance transfers it and records it.',
    rejected: 'The previous request was not approved; you can ask again.',
    noAsk: 'A cashier who can settle returns asks for the transfer back.',
    bank: 'From store account',
    chooseBank: 'Choose account',
    reference: 'Transfer reference number',
    pay: 'Record transfer back',
    paid: (no: string) => `Transfer back recorded; return ${no} settled.`,
    depositChoice: (amount: string) =>
      `Or, if the customer wants, keep ${amount} as the customer's deposit (to spend or withdraw later).`,
    toDeposit: 'Keep as deposit',
    deposited: (no: string) => `Return ${no} settled; the money went to the customer's deposit.`,
    unknown: 'Could not be processed. Try again; the same data is not saved twice.',
  },
} as const;
const rupiah = (locale: Locale, v: string) =>
  'Rp ' + new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(Number(v));

export function SettleReturn({
  locale,
  returnId,
  accessToken,
  companyId,
  onDone,
  onClose,
  canSettle = true,
}: {
  locale: Locale;
  canSettle?: boolean;
  returnId: string;
  accessToken: string;
  companyId: string;
  onDone: (message: string) => void;
  onClose: () => void;
}) {
  const t = locale === 'en-US' ? text['en-US'] : text['id-ID'];
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [bank, setBank] = useState('');
  const [reference, setReference] = useState('');
  const key = useRef<string | null>(null);
  const sent = useRef<string | null>(null);
  const preview = useQuery({
    queryKey: ['sales-return-settlement', companyId, returnId, canSettle],
    retry: false,
    queryFn: () =>
      apiRequest<SettlementPreview>(
        `/api/v1/sales-returns/${encodeURIComponent(returnId)}/${canSettle ? 'settlement' : 'refund-transfer'}`,
        { accessToken, companyId },
      ),
  });
  const p = preview.data?.data;
  const paying =
    p?.refund_route === 'TRANSFER' && p.transfer?.status === 'APPROVED' && p.can_pay_transfer;
  const banks = useQuery({
    queryKey: ['sales-return-refund-banks', companyId],
    enabled: Boolean(paying),
    retry: false,
    queryFn: () =>
      apiRequest<Bank[]>('/api/v1/banks?page_size=100&active=true', { accessToken, companyId }),
  });

  async function send(path: string, body: Record<string, unknown>, done: (no: string) => string) {
    if (busy || !p) return;
    setBusy(true);
    setProblem('');
    // One retry key per request; a different choice (cash vs deposit) gets its own key.
    const signature = `${path}:${JSON.stringify(body)}`;
    if (sent.current !== signature) key.current = null;
    sent.current = signature;
    key.current ??= crypto.randomUUID();
    try {
      const r = await apiRequest<{ document_no: string }>(
        `/api/v1/sales-returns/${encodeURIComponent(p.id)}/${path}`,
        {
          method: 'POST',
          accessToken,
          companyId,
          idempotencyKey: key.current,
          body: { expected_version: p.version_no, ...body },
        },
      );
      key.current = null;
      onDone(done(r.data.document_no));
    } catch (e) {
      if (e instanceof ApiError && (e.status ?? 500) < 500) key.current = null;
      setProblem(e instanceof ApiError ? e.message : t.unknown);
    } finally {
      setBusy(false);
    }
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!p) return;
    if (p.refund_route === 'TRANSFER') {
      if (paying && bank && reference.trim())
        await send('refund-transfer', { bank_id: bank, reference_no: reference.trim() }, t.paid);
      else if (canSettle && asking) await send('refund-transfer-request', {}, t.asked);
      return;
    }
    if (!p.problem) await send('settle', {}, t.done);
  }

  if (preview.isError)
    return (
      <Notice kind="error">
        {preview.error instanceof ApiError ? preview.error.message : t.unknown}
      </Notice>
    );
  if (!p) return <p>{t.loading}</p>;
  const refunding = Number(p.refund_amount) > 0;
  const byTransfer = p.refund_route === 'TRANSFER';
  const ended = !p.transfer || ['REJECTED', 'CANCELLED'].includes(p.transfer.status);
  const asking = byTransfer && ended && p.status === 'RECEIVED';
  const transferNote = !byTransfer
    ? null
    : p.transfer?.status === 'REQUESTED'
      ? t.waiting(p.transfer.approval_no)
      : p.transfer?.status === 'APPROVED' && !p.can_pay_transfer
        ? t.approvedWait
        : asking && !canSettle
          ? t.noAsk
          : asking && p.transfer
            ? t.rejected
            : null;
  const depositOk = canSettle && refunding && p.deposit_problem === null;
  const canSubmit = byTransfer
    ? paying
      ? Boolean(bank && reference.trim())
      : asking && canSettle
    : !p.problem;
  return (
    <form
      className="card stack"
      aria-label={t.title(p.document_no)}
      onSubmit={(e) => void submit(e)}
    >
      <h3>{t.title(p.document_no)}</h3>
      {byTransfer ? (
        <Notice kind="info">{t.transferIntro}</Notice>
      ) : p.problem ? (
        <Notice kind="error">{p.problem}</Notice>
      ) : null}
      {transferNote ? <Notice kind="info">{transferNote}</Notice> : null}
      {problem ? <Notice kind="error">{problem}</Notice> : null}
      <dl className="master-definition-grid">
        <div>
          <dt>{t.value}</dt>
          <dd>{rupiah(locale, p.return_value)}</dd>
        </div>
        {p.restocking_fee && Number(p.restocking_fee) > 0 ? (
          <div>
            <dt>
              {t.fee(
                Number(p.restock_sellable_pct ?? 0).toString(),
                Number(p.restock_damaged_pct ?? 0).toString(),
              )}
            </dt>
            <dd>- {rupiah(locale, p.restocking_fee)}</dd>
          </div>
        ) : null}
        {p.pickup_fee && Number(p.pickup_fee) > 0 ? (
          <div>
            <dt>{t.pickupFee}</dt>
            <dd>- {rupiah(locale, p.pickup_fee)}</dd>
          </div>
        ) : null}
        <div>
          <dt>{t.owed(p.invoice_no)}</dt>
          <dd>{rupiah(locale, p.invoice_owed)}</dd>
        </div>
        <div>
          <dt>{t.offset}</dt>
          <dd>{rupiah(locale, p.offset_amount)}</dd>
        </div>
        <div>
          <dt>{byTransfer ? t.transferRefund : t.refund}</dt>
          <dd>
            <strong>{rupiah(locale, p.refund_amount)}</strong>
          </dd>
        </div>
        {refunding && p.drawer && !byTransfer ? (
          <div>
            <dt>{t.drawer}</dt>
            <dd>{p.drawer.document_no}</dd>
          </div>
        ) : null}
      </dl>
      {byTransfer ? null : (
        <p>{refunding ? t.giveCash(rupiah(locale, p.refund_amount)) : t.noRefund}</p>
      )}
      {depositOk ? <p>{t.depositChoice(rupiah(locale, p.refund_amount))}</p> : null}
      {paying ? (
        <>
          <div className="field">
            <label htmlFor="refund-bank">{t.bank}</label>
            <select
              id="refund-bank"
              required
              value={bank}
              onChange={(e) => setBank(e.target.value)}
            >
              <option value="">{t.chooseBank}</option>
              {(banks.data?.data ?? [])
                .filter((b) => b.active)
                .map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="refund-reference">{t.reference}</label>
            <input
              id="refund-reference"
              required
              maxLength={160}
              value={reference}
              onChange={(e) => setReference(e.target.value)}
            />
          </div>
        </>
      ) : null}
      <div className="compact-actions">
        {!byTransfer || paying || (asking && canSettle) ? (
          <Button type="submit" disabled={busy || !canSubmit}>
            {busy ? t.saving : byTransfer ? (paying ? t.pay : t.ask) : t.submit}
          </Button>
        ) : null}
        {depositOk ? (
          <Button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={() => void send('settle', { refund_to: 'DEPOSIT' }, t.deposited)}
          >
            {t.toDeposit}
          </Button>
        ) : null}
        <Button type="button" className="secondary" onClick={onClose}>
          {t.close}
        </Button>
      </div>
    </form>
  );
}
