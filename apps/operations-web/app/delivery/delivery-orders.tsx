'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Button, Notice, PageShell } from '@tbpsr/ui';
import { useEffect, useRef, useState } from 'react';
import { AppHeader } from '../components/app-header';
import { Protected } from '../components/protected';
import { ApiError, apiRequest } from '../lib/api';
import { useLocale, type Locale } from '../lib/i18n';
import { useSession } from '../providers';
import { DeliveryDispatchSteps, type DispatchState } from './delivery-dispatch-steps';
import { DeliveryPod, type PodDoc } from './delivery-pod';
import { DeliveryReturnSteps, type ReturnState } from './delivery-return-steps';
import { HeaderActions, IconLink } from '../components/tidy';
import { Icon } from '../components/icons';

// DLV-02b: surat jalan from a posted delivery sale (partial allowed) and cancel while WAITING.
// The server checks permission, branch/warehouse scope, remaining quantity and the address.

export type DeliveryPlan = {
  sales_order: {
    id: string;
    document_no: string;
    invoice_no: string;
    customer_id: string;
    customer_name: string | null;
  };
  lines: {
    sales_order_item_id: string;
    line_no: number;
    sku: string;
    name: string;
    unit: string;
    sold_qty_base: string;
    planned_qty_base: string;
    remaining_qty_base: string;
  }[];
  addresses: {
    id: string;
    label: string;
    address_type: string;
    address_line: string;
    city: string | null;
    is_default: boolean;
  }[];
  recipient: { name: string; phone: string | null } | null;
  delivery_orders: {
    id: string;
    document_no: string;
    status: string;
    scheduled_date: string | null;
  }[];
  fully_planned: boolean;
};
export type DeliveryDocument = {
  id: string;
  document_no: string;
  status: string;
  version_no: number;
  warehouse_name: string;
  scheduled_date: string | null;
  notes: string | null;
  sales_order_id: string;
  sales_document_no: string;
  invoice_no: string;
  customer_name: string | null;
  recipient_name: string;
  recipient_phone: string;
  address_text: string;
  created_at: string;
  created_by: string;
  cancelled_at: string | null;
  cancel_reason: string | null;
  cancel_note: string | null;
  items: {
    id?: string;
    line_no: number;
    sku: string;
    name: string;
    unit: string;
    planned_qty_base: string;
    dispatched_qty_base: string;
    delivered_qty_base: string;
    returned_qty_base?: string;
  }[];
  cancel_reasons: { id: string; name: string; requires_note: boolean }[];
  assignment?: DispatchState['assignment'];
  dispatched_at?: string | null;
  drivers?: DispatchState['drivers'];
  proof_of_delivery?: PodDoc['proof_of_delivery'];
  failure?: ReturnState['failure'];
  returned_at?: string | null;
  closed_at?: string | null;
  fail_reasons?: ReturnState['fail_reasons'];
};

const text = {
  'id-ID': {
    title: 'Buat surat jalan',
    pickSale: 'Surat jalan dibuat dari penjualan antar yang sudah dibukukan.',
    openSales: 'Pilih penjualan',

    intro:
      'Surat jalan dibuat dari faktur penjualan antar. Boleh kirim sebagian: isi jumlah yang berangkat kali ini, sisanya bisa dibuat surat jalan lagi nanti. Stok tetap ditahan di gudang sampai barang diberangkatkan.',
    sale: 'Penjualan',
    invoice: 'Faktur',
    customer: 'Pelanggan',
    item: 'Barang',
    sold: 'Terjual',
    planned: 'Sudah dibuat surat jalan',
    remaining: 'Belum dikirim',
    send: 'Kirim kali ini',
    address: 'Alamat kirim',
    noAddress:
      'Pelanggan ini belum punya alamat aktif. Tambahkan alamat di menu Pelanggan, lalu muat ulang halaman ini.',
    date: 'Tanggal kirim',
    recipient: 'Nama penerima',
    phone: 'Telepon penerima',
    notes: 'Catatan untuk sopir (boleh kosong)',
    save: 'Buat surat jalan',
    saving: 'Menyimpan…',
    done: 'Semua barang penjualan ini sudah dibuatkan surat jalan.',
    existing: 'Surat jalan penjualan ini',
    loading: 'Memuat data penjualan…',
    nothing: 'Isi jumlah kirim minimal satu barang.',
    unknown:
      'Hasil belum diketahui. Muat ulang halaman sebelum mencoba lagi; surat jalan yang sama tidak akan tercatat dua kali.',
    back: 'Kembali ke penjualan',
    // Document panel
    doc: 'Surat jalan',
    status: 'Keadaan',
    warehouse: 'Gudang asal',
    by: 'Dibuat oleh',
    cancelTitle: 'Batalkan surat jalan',
    cancelIntro:
      'Hanya surat jalan yang belum disiapkan atau berangkat yang bisa dibatalkan. Jumlahnya kembali menjadi "belum dikirim" dan bisa dibuat surat jalan baru.',
    reason: 'Alasan',
    reasonNote: 'Catatan (wajib bila alasannya meminta)',
    cancel: 'Batalkan surat jalan',
    confirmCancel: 'Ya, batalkan',
    keep: 'Kembali',
    cancelled: 'Dibatalkan',
    noReasons: 'Belum ada alasan pembatalan surat jalan. Minta Pemilik menambahkannya.',
    printLink: 'Cetak surat jalan',
  },
  'en-US': {
    title: 'Create delivery note',
    pickSale: 'A delivery note is made from a posted delivery sale.',
    openSales: 'Choose a sale',

    intro:
      'A delivery note is cut from a delivery sale invoice. Partial deliveries are allowed: enter what leaves this time; the rest can get another delivery note later. Stock stays reserved until the goods leave.',
    sale: 'Sale',
    invoice: 'Invoice',
    customer: 'Customer',
    item: 'Item',
    sold: 'Sold',
    planned: 'On delivery notes',
    remaining: 'Not yet sent',
    send: 'Send this time',
    address: 'Delivery address',
    noAddress: 'This customer has no active address. Add one in Customers, then reload this page.',
    date: 'Delivery date',
    recipient: 'Recipient name',
    phone: 'Recipient phone',
    notes: 'Notes for the driver (optional)',
    save: 'Create delivery note',
    saving: 'Saving…',
    done: 'Every item of this sale already has a delivery note.',
    existing: 'Delivery notes of this sale',
    loading: 'Loading the sale…',
    nothing: 'Enter a quantity for at least one item.',
    unknown:
      'The result is unknown. Reload this page before trying again; the same delivery note will not be recorded twice.',
    back: 'Back to the sale',
    doc: 'Delivery note',
    status: 'Status',
    warehouse: 'From warehouse',
    by: 'Created by',
    cancelTitle: 'Cancel delivery note',
    cancelIntro:
      'Only a delivery note that is not prepared or dispatched can be cancelled. Its quantities become "not yet sent" again.',
    reason: 'Reason',
    reasonNote: 'Note (required if the reason asks for it)',
    cancel: 'Cancel delivery note',
    confirmCancel: 'Yes, cancel',
    keep: 'Back',
    cancelled: 'Cancelled',
    noReasons: 'No delivery cancellation reasons yet. Ask the owner to add them.',
    printLink: 'Print delivery note',
  },
} as const;
const messages = (locale: Locale) => (locale === 'en-US' ? text['en-US'] : text['id-ID']);
/** 4-decimal quantity shown without trailing zeros (3.5000 -> 3.5). */
export const qtyText = (v: string) => v.replace(/\.?0+$/u, '') || '0';
const jakartaToday = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date());

export function DeliveryPlanForm({
  plan,
  locale,
  busy,
  onSubmit,
}: {
  plan: DeliveryPlan;
  locale: Locale;
  busy: boolean;
  onSubmit: (body: Record<string, unknown>) => void;
}) {
  const t = messages(locale);
  const open = plan.lines.filter((l) => l.remaining_qty_base !== '0.0000');
  const [qty, setQty] = useState<Record<string, string>>(() =>
    Object.fromEntries(open.map((l) => [l.sales_order_item_id, qtyText(l.remaining_qty_base)])),
  );
  const [address, setAddress] = useState(plan.addresses[0]?.id ?? '');
  const [date, setDate] = useState(jakartaToday());
  const [name, setName] = useState(plan.recipient?.name ?? plan.sales_order.customer_name ?? '');
  const [phone, setPhone] = useState(plan.recipient?.phone ?? '');
  const [notes, setNotes] = useState('');
  const [problem, setProblem] = useState('');
  if (!open.length) return <Notice>{t.done}</Notice>;
  if (!plan.addresses.length) return <Notice kind="error">{t.noAddress}</Notice>;
  return (
    <form
      className="stack"
      aria-label={t.title}
      onSubmit={(event) => {
        event.preventDefault();
        const items = open
          .map((l) => ({
            sales_order_item_id: l.sales_order_item_id,
            qty: (qty[l.sales_order_item_id] ?? '').trim(),
          }))
          .filter((i) => i.qty && Number(i.qty) > 0);
        if (!items.length) {
          setProblem(t.nothing);
          return;
        }
        setProblem('');
        onSubmit({
          sales_order_id: plan.sales_order.id,
          delivery_address_id: address,
          scheduled_date: date,
          recipient_name: name.trim(),
          recipient_phone: phone.trim(),
          ...(notes.trim() ? { notes: notes.trim() } : {}),
          items,
        });
      }}
    >
      <div className="table-wrap" tabIndex={0}>
        <table aria-label={t.item}>
          <thead>
            <tr>
              <th scope="col">{t.item}</th>
              <th scope="col">{t.sold}</th>
              <th scope="col">{t.planned}</th>
              <th scope="col">{t.remaining}</th>
              <th scope="col">{t.send}</th>
            </tr>
          </thead>
          <tbody>
            {open.map((l) => (
              <tr key={l.sales_order_item_id}>
                <td>
                  {l.name}
                  <span className="inventory-secondary">{l.sku}</span>
                </td>
                <td>
                  {qtyText(l.sold_qty_base)} {l.unit}
                </td>
                <td>{qtyText(l.planned_qty_base)}</td>
                <td>
                  <strong>{qtyText(l.remaining_qty_base)}</strong>
                </td>
                <td>
                  <div className="field">
                    <label className="sr-only" htmlFor={`qty-${l.sales_order_item_id}`}>
                      {t.send} {l.name}
                    </label>
                    <input
                      id={`qty-${l.sales_order_item_id}`}
                      inputMode="decimal"
                      value={qty[l.sales_order_item_id] ?? ''}
                      onChange={(e) => setQty({ ...qty, [l.sales_order_item_id]: e.target.value })}
                    />
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <label className="field">
        <span>{t.address}</span>
        <select required value={address} onChange={(e) => setAddress(e.target.value)}>
          {plan.addresses.map((a) => (
            <option key={a.id} value={a.id}>
              {a.label}: {a.address_line}
              {a.city ? `, ${a.city}` : ''}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        <span>{t.date}</span>
        <input
          type="date"
          required
          min={jakartaToday()}
          value={date}
          onChange={(e) => setDate(e.target.value)}
        />
      </label>
      <label className="field">
        <span>{t.recipient}</span>
        <input required maxLength={160} value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <label className="field">
        <span>{t.phone}</span>
        <input
          required
          type="tel"
          inputMode="tel"
          pattern="\+?[0-9][0-9 \-]{5,30}"
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
        />
      </label>
      <label className="field">
        <span>{t.notes}</span>
        <textarea maxLength={500} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </label>
      {problem ? <Notice kind="error">{problem}</Notice> : null}
      <div>
        <Button type="submit" disabled={busy}>
          {busy ? t.saving : t.save}
        </Button>
      </div>
    </form>
  );
}

export function DeliveryCreateView({ orderId }: { orderId: string }) {
  const { locale } = useLocale();
  const t = messages(locale);
  const router = useRouter();
  const { accessToken, profile } = useSession();
  const companyId = profile?.session.context?.company_id;
  const [plan, setPlan] = useState<DeliveryPlan | null>(null);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const intent = useRef<{ body: string; key: string } | null>(null);
  useEffect(() => {
    if (!accessToken || !companyId || !orderId) return;
    let live = true;
    apiRequest<DeliveryPlan>(`/api/v1/sales-orders/${encodeURIComponent(orderId)}/delivery-plan`, {
      accessToken,
      companyId,
    })
      .then((r) => {
        if (live) setPlan(r.data);
      })
      .catch((e: unknown) => {
        if (live) setProblem(e instanceof ApiError ? e.message : t.unknown);
      });
    return () => {
      live = false;
    };
  }, [accessToken, companyId, orderId, t.unknown]);
  async function submit(body: Record<string, unknown>) {
    if (!accessToken || !companyId || busy) return;
    // One key per identical request, so a retry after a lost response cannot create twice.
    const text = JSON.stringify(body);
    if (!intent.current || intent.current.body !== text)
      intent.current = { body: text, key: crypto.randomUUID() };
    setBusy(true);
    setProblem('');
    try {
      const created = await apiRequest<{ id: string }>('/api/v1/delivery-orders', {
        method: 'POST',
        accessToken,
        companyId,
        body,
        idempotencyKey: intent.current.key,
      });
      router.push(`/delivery/${created.data.id}`);
    } catch (e) {
      setProblem(e instanceof ApiError ? e.message : t.unknown);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Protected permission="delivery.order.create">
      <AppHeader />
      <PageShell eyebrow="DLV-02" title={t.title} help={t.intro}>
        <HeaderActions>
          <IconLink
            icon="back"
            label={t.back}
            href={{ pathname: orderId ? `/sales/orders/${orderId}` : '/sales/orders' }}
          />
        </HeaderActions>
        {!orderId ? (
          <Notice>
            {t.pickSale} <Link href={{ pathname: '/sales/orders' }}>{t.openSales}</Link>
          </Notice>
        ) : !plan && !problem ? (
          <p role="status" className="loading-text">
            {t.loading}
          </p>
        ) : null}
        {problem ? <Notice kind="error">{problem}</Notice> : null}
        {plan ? (
          <>
            <dl className="card fact-row">
              <div>
                <dt>{t.sale}</dt>
                <dd className="mono">{plan.sales_order.document_no}</dd>
              </div>
              <div>
                <dt>{t.invoice}</dt>
                <dd className="mono">{plan.sales_order.invoice_no}</dd>
              </div>
              <div>
                <dt>{t.customer}</dt>
                <dd>{plan.sales_order.customer_name ?? '—'}</dd>
              </div>
            </dl>
            <DeliveryPlanForm
              plan={plan}
              locale={locale}
              busy={busy}
              onSubmit={(body) => void submit(body)}
            />
            {plan.delivery_orders.length ? (
              <section>
                <h2 className="section-title">{t.existing}</h2>
                <ul>
                  {plan.delivery_orders.map((d) => (
                    <li key={d.id}>
                      <Link href={{ pathname: `/delivery/${d.id}` }}>{d.document_no}</Link> (
                      {d.status === 'CANCELLED' ? t.cancelled : d.status})
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
          </>
        ) : null}
      </PageShell>
    </Protected>
  );
}

export function DeliveryDocumentPanel({
  id,
  onDocument,
}: {
  id: string;
  /** Hands the loaded document to the page, e.g. for the driver names. A stable function. */
  onDocument?: (doc: DeliveryDocument) => void;
}) {
  const { locale, formatDateTime } = useLocale();
  const t = messages(locale);
  const { accessToken, profile } = useSession();
  const companyId = profile?.session.context?.company_id;
  const canCancel = Boolean(profile?.permissions.includes('delivery.order.update'));
  const canPrint = Boolean(profile?.permissions.includes('delivery.order.print'));
  const [doc, setDoc] = useState<DeliveryDocument | null>(null);
  const [problem, setProblem] = useState('');
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [review, setReview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [tick, setTick] = useState(0);
  const intent = useRef<{ version: number; key: string } | null>(null);
  useEffect(() => {
    if (!accessToken || !companyId) return;
    let live = true;
    apiRequest<DeliveryDocument>(`/api/v1/delivery-orders/${encodeURIComponent(id)}/document`, {
      accessToken,
      companyId,
    })
      .then((r) => {
        if (!live) return;
        setDoc(r.data);
        onDocument?.(r.data);
      })
      .catch((e: unknown) => {
        if (live) setProblem(e instanceof ApiError ? e.message : t.unknown);
      });
    return () => {
      live = false;
    };
  }, [accessToken, companyId, id, onDocument, tick, t.unknown]);
  async function cancel() {
    if (!doc || !accessToken || !companyId || busy || !reason) return;
    if (!intent.current || intent.current.version !== doc.version_no)
      intent.current = { version: doc.version_no, key: crypto.randomUUID() };
    setBusy(true);
    setProblem('');
    try {
      await apiRequest(`/api/v1/delivery-orders/${encodeURIComponent(id)}/cancel`, {
        method: 'POST',
        accessToken,
        companyId,
        body: {
          expected_version: doc.version_no,
          reason_code_id: reason,
          ...(note.trim() ? { note: note.trim() } : {}),
        },
        idempotencyKey: intent.current.key,
      });
      setReview(false);
      setTick((n) => n + 1);
    } catch (e) {
      setProblem(e instanceof ApiError ? e.message : t.unknown);
    } finally {
      setBusy(false);
    }
  }
  if (problem && !doc) return <Notice kind="error">{problem}</Notice>;
  if (!doc) return null;
  return (
    <section className="card stack" aria-label={t.doc}>
      <dl className="master-definition-grid">
        <div>
          <dt>{t.invoice}</dt>
          <dd className="mono">
            <Link href={{ pathname: `/sales/orders/${doc.sales_order_id}` }}>{doc.invoice_no}</Link>
          </dd>
        </div>
        <div>
          <dt>{t.customer}</dt>
          <dd>{doc.customer_name ?? '—'}</dd>
        </div>
        <div>
          <dt>{t.recipient}</dt>
          <dd>
            {doc.recipient_name}
            <span className="inventory-secondary">{doc.recipient_phone}</span>
          </dd>
        </div>
        <div>
          <dt>{t.address}</dt>
          <dd>{doc.address_text}</dd>
        </div>
        <div>
          <dt>{t.date}</dt>
          <dd>{doc.scheduled_date ?? '—'}</dd>
        </div>
        <div>
          <dt>{t.warehouse}</dt>
          <dd>{doc.warehouse_name}</dd>
        </div>
        <div>
          <dt>{t.by}</dt>
          <dd>
            {doc.created_by}
            <span className="inventory-secondary">{formatDateTime(doc.created_at, 'medium')}</span>
          </dd>
        </div>
        {doc.notes ? (
          <div>
            <dt>{t.notes}</dt>
            <dd>{doc.notes}</dd>
          </div>
        ) : null}
        {doc.cancelled_at ? (
          <div>
            <dt>{t.cancelled}</dt>
            <dd>
              {formatDateTime(doc.cancelled_at, 'medium')}: {doc.cancel_reason}
              {doc.cancel_note ? ` (${doc.cancel_note})` : ''}
            </dd>
          </div>
        ) : null}
      </dl>
      <div className="table-wrap" tabIndex={0}>
        <table aria-label={t.doc}>
          <thead>
            <tr>
              <th scope="col">#</th>
              <th scope="col">{t.item}</th>
              <th scope="col">{t.send}</th>
            </tr>
          </thead>
          <tbody>
            {doc.items.map((i) => (
              <tr key={i.line_no}>
                <td>{i.line_no}</td>
                <td>
                  {i.name}
                  <span className="inventory-secondary">{i.sku}</span>
                </td>
                <td>
                  {qtyText(i.planned_qty_base)} {i.unit}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {problem ? <Notice kind="error">{problem}</Notice> : null}
      <DeliveryDispatchSteps
        key={`${doc.id}:${doc.version_no}:${doc.assignment?.driver_employee_id ?? ''}`}
        doc={{
          id: doc.id,
          status: doc.status,
          version_no: doc.version_no,
          assignment: doc.assignment ?? null,
          dispatched_at: doc.dispatched_at ?? null,
          drivers: doc.drivers ?? [],
        }}
        locale={locale}
        formatDateTime={formatDateTime}
        onDone={() => setTick((n) => n + 1)}
      />
      <DeliveryPod
        key={`pod:${doc.id}:${doc.version_no}`}
        doc={{
          id: doc.id,
          status: doc.status,
          version_no: doc.version_no,
          recipient_name: doc.recipient_name,
          items: doc.items
            .filter((i): i is typeof i & { id: string } => Boolean(i.id))
            .map((i) => ({
              id: i.id,
              line_no: i.line_no,
              name: i.name,
              unit: i.unit,
              dispatched_qty_base: i.dispatched_qty_base,
            })),
          proof_of_delivery: doc.proof_of_delivery ?? null,
        }}
        locale={locale}
        formatDateTime={formatDateTime}
        onDone={() => setTick((n) => n + 1)}
      />
      <DeliveryReturnSteps
        key={`return:${doc.id}:${doc.version_no}`}
        doc={{
          id: doc.id,
          status: doc.status,
          version_no: doc.version_no,
          items: doc.items.map((i) => ({
            line_no: i.line_no,
            name: i.name,
            unit: i.unit,
            dispatched_qty_base: i.dispatched_qty_base,
            delivered_qty_base: i.delivered_qty_base,
            returned_qty_base: i.returned_qty_base ?? '0',
          })),
          failure: doc.failure ?? null,
          returned_at: doc.returned_at ?? null,
          closed_at: doc.closed_at ?? null,
          fail_reasons: doc.fail_reasons ?? [],
        }}
        locale={locale}
        formatDateTime={formatDateTime}
        onDone={() => setTick((n) => n + 1)}
      />
      {doc.status !== 'CANCELLED' && canPrint ? (
        <HeaderActions>
          <Link className="button-link" href={{ pathname: `/delivery/${doc.id}/print` }}>
            <Icon name="print" size={18} />
            {t.printLink}
          </Link>
        </HeaderActions>
      ) : null}
      {doc.status === 'WAITING' && canCancel ? (
        review ? (
          <fieldset className="form-grid" disabled={busy} aria-busy={busy}>
            <legend>{t.cancelTitle}</legend>
            <p className="tip-text">{t.cancelIntro}</p>
            {!doc.cancel_reasons.length ? <Notice kind="error">{t.noReasons}</Notice> : null}
            <label className="field">
              <span>{t.reason}</span>
              <select value={reason} onChange={(e) => setReason(e.target.value)}>
                <option value="">—</option>
                {doc.cancel_reasons.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>{t.reasonNote}</span>
              <textarea maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
            </label>
            <Button disabled={!reason} onClick={() => void cancel()}>
              {t.confirmCancel}
            </Button>{' '}
            <Button className="secondary" onClick={() => setReview(false)}>
              {t.keep}
            </Button>
          </fieldset>
        ) : (
          <div>
            <Button className="secondary" onClick={() => setReview(true)}>
              {t.cancel}
            </Button>
          </div>
        )
      ) : null}
    </section>
  );
}
