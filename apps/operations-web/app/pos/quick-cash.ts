// POS-QUICK-01 (Owner 2026-12-09): "Bayar cepat" — one cashier action for a walk-in cash sale.
// It only chains the existing server commands, each with its own idempotency key, and re-reads the
// order between steps; it never computes an authoritative amount and never skips an approval:
//   order → customer UMUM, CASH, PICKUP (SAL-04) → confirm (SAL-06) → post (SAL-07)
//   → cash payment draft (payment receipt create) → post the payment.
// A step that needs a Pemeriksa or fails stops the run with a plain message; a retry repeats only
// the steps the server has not recorded yet (same keys, server replays).
import { ApiError } from '../lib/api';
import { tenderInput } from '../payments/receipts/cash-payment-api';

export const WALK_IN_CUSTOMER_CODE = 'UMUM';
export const CASH_METHOD_CODE = 'CASH';

export interface QuickOrder {
  id: string;
  document_no: string;
  status: string;
  version_no: number;
  grand_total: string;
  customer_id: string | null;
  fulfillment_type: string;
  settlement_intent: 'CASH' | 'CREDIT' | null;
}
export interface QuickPosted {
  grand_total: string;
  invoice: { id: string; document_no: string };
}
export interface QuickCashDraft {
  id: string;
  total_amount: string;
  draft_post_intent: unknown;
}
export interface QuickCashPort {
  readOrder(id: string): Promise<QuickOrder>;
  findCustomer(orderId: string, code: string): Promise<{ id: string; customer_no: string }[]>;
  openCashSessions(): Promise<number>;
  patchOrder(order: QuickOrder, body: Record<string, unknown>, key: string): Promise<void>;
  confirm(order: QuickOrder, key: string): Promise<void>;
  post(order: QuickOrder, key: string): Promise<QuickPosted>;
  createCashDraft(body: Record<string, unknown>, key: string): Promise<QuickCashDraft>;
  postCashDraft(draft: QuickCashDraft, key: string): Promise<void>;
}
export interface QuickKeys {
  orderId: string;
  patch: string;
  confirm: string;
  post: string;
  cashDraft: string;
  cashPost: string;
  posted?: QuickPosted;
  draft?: QuickCashDraft;
}
export function newQuickKeys(orderId: string): QuickKeys {
  const k = () => crypto.randomUUID();
  return { orderId, patch: k(), confirm: k(), post: k(), cashDraft: k(), cashPost: k() };
}
export interface QuickResult {
  documentNo: string;
  invoiceNo: string;
  total: string;
  tendered: string;
  change: string;
}
export type QuickStep = 'check' | 'customer' | 'confirm' | 'post' | 'pay';
/** CASH-OPEN-01: shown when the counter has no open cash drawer; the UI adds a "Buka kas" link. */
export const CASH_CLOSED_MESSAGE =
  'Kas belum dibuka. Tekan "Buka kas", isi uang awal di laci, lalu kembali ke sini dan tekan Bayar lagi.';

const stepFailed: Record<QuickStep, string> = {
  check: 'Pemeriksaan sebelum bayar gagal',
  customer: 'Mengisi pelanggan Umum gagal',
  confirm: 'Konfirmasi penjualan gagal',
  post: 'Pembukuan penjualan gagal',
  pay: 'Pencatatan pembayaran gagal',
};

/**
 * POS-QUICK-02 (Owner 2026-12-16): a server refusal must say which step failed and why. The
 * server's own field messages (often Indonesian) are shown after its summary.
 */
export function quickCashErrorText(error: unknown, step: QuickStep | null): string {
  if (error instanceof QuickCashStop) return error.message;
  if (!(error instanceof Error)) return 'Pembayaran belum selesai.';
  const details =
    error instanceof ApiError && error.fieldErrors.length
      ? ' (' +
        error.fieldErrors
          .slice(0, 3)
          .map((f) => f.field + ': ' + f.message)
          .join('; ') +
        ')'
      : '';
  const code = error instanceof ApiError ? ' [' + error.code + ']' : '';
  return (step ? stepFailed[step] + ': ' : '') + error.message + details + code;
}

export class QuickCashStop extends Error {
  constructor(
    message: string,
    readonly step: QuickStep,
    readonly saleRecorded = false,
  ) {
    super(message);
  }
}

/** Rupiah typed by the cashier ("150.000", "150000") → "150000"; null when not a whole amount. */
export function tenderedRupiah(raw: string): string | null {
  const digits = raw.replace(/[.\s]/gu, '').replace(/^Rp/iu, '');
  return /^\d{1,13}$/u.test(digits) && !/^0+$/u.test(digits) ? digits.replace(/^0+/u, '') : null;
}

export async function runQuickCash(
  port: QuickCashPort,
  keys: QuickKeys,
  tenderedRaw: string,
  onStep: (step: QuickStep) => void = () => undefined,
): Promise<QuickResult> {
  const tendered = tenderedRupiah(tenderedRaw);
  if (!tendered) throw new QuickCashStop('Isi uang yang diterima dalam rupiah.', 'check');
  onStep('check');
  let order = await port.readOrder(keys.orderId);
  if (!keys.posted && !tenderInput(order.grand_total, tendered))
    throw new QuickCashStop(
      'Uang yang diterima kurang dari total belanja (Rp' + order.grand_total + ').',
      'check',
    );
  if (!keys.posted && (await port.openCashSessions()) < 1)
    throw new QuickCashStop(CASH_CLOSED_MESSAGE, 'check');

  if (order.status === 'DRAFT') {
    onStep('customer');
    const walkIn = (await port.findCustomer(order.id, WALK_IN_CUSTOMER_CODE)).find(
      (c) => c.customer_no.toUpperCase() === WALK_IN_CUSTOMER_CODE,
    );
    if (!walkIn)
      throw new QuickCashStop(
        'Pelanggan dengan kode UMUM belum ada. Buat dulu di Data induk → Pelanggan, atau pakai alur lengkap di Penjualan.',
        'customer',
      );
    const customerId = order.customer_id ?? walkIn.id;
    if (
      order.customer_id !== customerId ||
      order.settlement_intent !== 'CASH' ||
      order.fulfillment_type !== 'PICKUP'
    ) {
      await port.patchOrder(
        order,
        { settlement_intent: 'CASH', fulfillment_type: 'PICKUP', customer_id: customerId },
        keys.patch,
      );
      order = await port.readOrder(order.id);
    }
    if (!tenderInput(order.grand_total, tendered))
      throw new QuickCashStop(
        'Total berubah menjadi Rp' + order.grand_total + '; uang yang diterima kurang.',
        'customer',
      );
    onStep('confirm');
    await port.confirm(order, keys.confirm);
    order = await port.readOrder(order.id);
  }
  if (order.status !== 'CONFIRMED' && order.status !== 'POSTED')
    throw new QuickCashStop(
      order.status === 'PENDING_APPROVAL'
        ? 'Pesanan ini menunggu persetujuan Pemeriksa (misalnya harga di bawah minimum). Lanjutkan dari menu Penjualan setelah disetujui.'
        : 'Status pesanan ' +
            order.status +
            ' tidak bisa dibayar cepat. Lanjutkan dari menu Penjualan.',
      'confirm',
    );
  if (order.status === 'CONFIRMED') {
    onStep('post');
    keys.posted = await port.post(order, keys.post);
  }
  if (!keys.posted)
    throw new QuickCashStop(
      'Penjualan sudah dibukukan sebelumnya. Terima pembayarannya di menu Pembayaran.',
      'post',
      true,
    );
  onStep('pay');
  const amounts = tenderInput(keys.posted.grand_total, tendered);
  if (!amounts)
    throw new QuickCashStop(
      'Total faktur Rp' +
        keys.posted.grand_total +
        ' lebih besar dari uang diterima. Terima pembayarannya di menu Pembayaran.',
      'pay',
      true,
    );
  try {
    keys.draft ??= await port.createCashDraft(
      {
        invoice_document_no: keys.posted.invoice.document_no,
        payment_method_code: CASH_METHOD_CODE,
        ...amounts,
        reference_no: null,
      },
      keys.cashDraft,
    );
    await port.postCashDraft(keys.draft, keys.cashPost);
  } catch (error) {
    throw new QuickCashStop(
      'Penjualan ' +
        keys.posted.invoice.document_no +
        ' sudah dibukukan, tetapi pembayaran belum tercatat: ' +
        (error instanceof Error ? error.message : 'kesalahan tidak diketahui') +
        '. Tekan Bayar lagi, atau terima pembayaran di menu Pembayaran.',
      'pay',
      true,
    );
  }
  return {
    documentNo: order.document_no,
    invoiceNo: keys.posted.invoice.document_no,
    total: amounts.amount,
    tendered: amounts.tendered_amount,
    change: amounts.change_amount,
  };
}
