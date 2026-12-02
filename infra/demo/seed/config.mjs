// Stage B3 of the online demo seed: cashier counter, cash payment method and context, document
// numbering and the LIVE business-sales activation (DEMO-ONLINE-1, SIP-05/06).
// The product has no API yet to create a payment method or the CASH_SESSION sequence (findings
// DEMO-B3a/b); the seed inserts those two rows in SQL with an audit entry. Everything else goes
// through the canonical maker-checker API. `ensureBranchCash` is reused for every branch.
import { stepKey } from './http.mjs';
import { pages } from './catalog.mjs';

const soon = (seconds) => new Date(Date.now() + seconds * 1000).toISOString();

// SETUP-01 (DEMO-B3b): numbering for cash sessions and purchasing documents per branch.
export const DOCUMENT_NUMBERING = [
  ['CASH_SESSION', 'KAS/{BR}/{PERIOD}/{SEQ:4}'],
  ['PURCHASE_ORDER', 'PO/{BR}/{PERIOD}/{SEQ:4}'],
  ['GOODS_RECEIPT', 'GR/{BR}/{PERIOD}/{SEQ:4}'],
  ['GOODS_RECEIPT_REVERSAL', 'GRB/{BR}/{PERIOD}/{SEQ:4}'],
];

export async function ensureDocumentSequence(
  { api, sql, db, maker, approve, company },
  { branch, documentType, template, tag },
) {
  const exists = await sql`SELECT id FROM document_sequences WHERE company_id=${company}::uuid
    AND branch_id=${branch}::uuid AND document_type=${documentType} AND active`.execute(db);
  if (exists.rows.length) return false;
  const request = await api.post(
    maker(),
    '/api/v1/document-sequences/creation-requests',
    {
      branch_id: branch,
      document_type: documentType,
      prefix_template: template,
      period_pattern: 'YYYYMM',
      effective_from: soon(30),
      effective_to: null,
    },
    { key: stepKey('document-sequence', documentType, ...tag) },
  );
  await approve(request.approval_request_id, ['document-sequence', documentType, ...tag].join('-'));
  return true;
}

// PAY-NC-01a sample non-cash methods; the Owner adds the store's real bank accounts in the menu.
export const NONCASH_METHODS = [
  ['TRANSFER', 'Transfer bank', 'BANK_TRANSFER'],
  ['QRIS', 'QRIS statis', 'QRIS'],
];
export const COUNTER_METHODS = ['CASH', ...NONCASH_METHODS.map(([code]) => code)];
// Clearly sample data: not a real account (only the last four digits are ever stored).
export const SAMPLE_BANK = {
  code: 'BCA-CONTOH',
  name: 'BCA (contoh)',
  account_name: 'TB Putra SR (contoh)',
  account_no: '0000000000',
};

/**
 * Cash setup for one branch and its counter: Tunai method (company), cash-session and purchasing
 * numbering for the branch (SETUP-01, through the Pemeriksa), cash receipt numbering for the branch and the counter's cash context
 * (both through the Pemeriksa). `tag` keeps the original idempotency keys for Toko Pusat.
 */
export async function ensureBranchCash(
  { api, db, sql, maker, approve, company },
  { branch, counter, tag },
) {
  // SETUP-02 (DEMO-B3a): the Tunai method is created through the API (no SQL).
  const existingCash = await sql`SELECT id FROM payment_methods
    WHERE company_id=${company}::uuid AND code='CASH'`.execute(db);
  if (!existingCash.rows.length)
    await api.post(
      maker(),
      '/api/v1/payment-methods',
      { code: 'CASH', name: 'Tunai', method_type: 'CASH' },
      { key: stepKey('payment-method', 'CASH') },
    );
  // SETUP-01: numbering goes through the maker-checker API (no SQL). A branch seeded before
  // SETUP-01 keeps its existing CASH_SESSION row; missing PO/GR numbering is added.
  for (const [documentType, template] of DOCUMENT_NUMBERING)
    await ensureDocumentSequence(
      { api, sql, db, maker, approve, company },
      { branch, documentType, template, tag },
    );

  const receiptSequence = (
    await sql`SELECT id FROM document_sequences WHERE company_id=${company}::uuid
      AND branch_id=${branch}::uuid AND document_type='PAYMENT_RECEIPT' AND active`.execute(db)
  ).rows[0];
  if (!receiptSequence) {
    const request = await api.post(
      maker(),
      '/api/v1/document-sequences/creation-requests',
      {
        branch_id: branch,
        prefix_template: 'KW/{BR}/{PERIOD}/{SEQ:4}',
        period_pattern: 'YYYYMM',
        effective_from: soon(30),
        effective_to: null,
      },
      { key: stepKey('receipt-sequence', ...tag) },
    );
    await approve(request.approval_request_id, ['receipt-sequence', ...tag].join('-'));
  }
  // PAY-NC-01a (NC-01/NC-02): bank transfer and static QRIS methods plus one sample bank account.
  for (const [code, name, type] of NONCASH_METHODS) {
    const existing = await sql`SELECT id FROM payment_methods
      WHERE company_id=${company}::uuid AND code=${code}`.execute(db);
    if (!existing.rows.length)
      await api.post(
        maker(),
        '/api/v1/payment-methods',
        { code, name, method_type: type },
        { key: stepKey('payment-method', code) },
      );
  }
  const bank = await sql`SELECT id FROM banks WHERE company_id=${company}::uuid
    AND code=${SAMPLE_BANK.code}`.execute(db);
  if (!bank.rows.length)
    await api.post(maker(), '/api/v1/banks', SAMPLE_BANK, {
      key: stepKey('bank', SAMPLE_BANK.code),
    });
  const methods = await pages(api, maker(), '/api/v1/payment-methods');
  const cash = methods.find((m) => m.code === 'CASH');
  if (!cash) throw new Error('metode Tunai tidak terbaca lewat API');
  // Every counter method goes live at the counter through the Pemeriksa (approved context).
  for (const method of methods.filter((m) => COUNTER_METHODS.includes(m.code))) {
    const contexts = (
      await sql`SELECT id FROM payment_method_contexts WHERE company_id=${company}::uuid
        AND counter_id=${counter.id}::uuid AND payment_method_id=${method.id}::uuid AND active`.execute(
        db,
      )
    ).rows;
    if (contexts.length) continue;
    // The Tunai context keeps its original idempotency key.
    const label = method.code === 'CASH' ? 'cash-context' : `context-${method.code}`;
    const request = await api.post(
      maker(),
      `/api/v1/payment-methods/${method.id}/contexts/creation-requests`,
      {
        counter_id: counter.id,
        expected_method_version: method.version_no,
        effective_from: soon(30),
        effective_to: null,
      },
      { key: stepKey(label, counter.id) },
    );
    await approve(request.approval_request_id, `${label}-${counter.code}`);
  }
  return cash;
}

export async function seedConfiguration({
  api,
  db,
  sql,
  maker,
  approve,
  company,
  env,
  security,
  log,
}) {
  const place = (
    await sql`SELECT b.id AS branch, w.id AS warehouse FROM branches b
      JOIN warehouses w ON w.company_id=b.company_id AND w.branch_id=b.id
      WHERE b.company_id=${company}::uuid AND b.active AND w.active
      ORDER BY b.created_at, w.created_at LIMIT 1`.execute(db)
  ).rows[0];
  if (!place) throw new Error('cabang/gudang hasil bootstrap tidak ditemukan');

  // Counter KSR-01 through the F0-B organization creation request.
  let counter = (await pages(api, maker(), '/api/v1/counters')).find((c) => c.code === 'KSR-01');
  if (!counter) {
    const request = await api.post(
      maker(),
      '/api/v1/counters',
      {
        code: 'KSR-01',
        name: 'Kasir 1',
        branch_id: place.branch,
        default_warehouse_id: place.warehouse,
      },
      { key: stepKey('counter', 'KSR-01') },
    );
    await approve(request.approval_request_id ?? request.id, 'counter-KSR-01');
    counter = (await pages(api, maker(), '/api/v1/counters')).find((c) => c.code === 'KSR-01');
  }
  if (!counter) throw new Error('loket KSR-01 belum aktif setelah disetujui');
  log('loket KSR-01 (Kasir 1)');

  const cash = await ensureBranchCash(
    { api, db, sql, maker, approve, company, env, security, log },
    { branch: place.branch, counter, tag: [] },
  );
  log('penomoran sesi kas & struk KW, metode Tunai, konteks kas KSR-01 (disetujui Pemeriksa)');

  // LIVE business sales (SIP-05): no tax, rounded to Rp100, SO/INV numbering.
  const activations = await api.get(maker(), '/api/v1/sales-runtime-activations');
  let activation = (activations ?? []).find((a) => a.active || a.pending_request) ?? null;
  if (!activation) {
    activation = await api.post(
      maker(),
      '/api/v1/sales-runtime-activations',
      {
        mode: 'LIVE',
        calculation_profile: 'NO_TAX_ROUND_100',
        order_prefix: 'SO',
        invoice_prefix: 'INV',
        effective_from: soon(60),
        reason: 'Demo online untuk client (DEMO-ONLINE-1)',
      },
      { key: stepKey('sales-activation') },
    );
  }
  if (!activation.active) {
    const request =
      activation.pending_request ??
      (await api.post(
        maker(),
        `/api/v1/sales-runtime-activations/${activation.id}/activation-requests`,
        { target_active: true, reason: 'Nyalakan penjualan untuk demo' },
        { key: stepKey('sales-activation-request', activation.id), version: activation.version_no },
      ));
    await approve(request.id ?? request.approval_request_id, 'sales-activation');
  }
  log('penjualan usaha: LIVE (tanpa pajak, Rp100, SO/INV), berlaku ±1 menit setelah penyiapan');
  await ensureDeliveryReservation({ api, db, sql, maker, approve, company, log });
  await ensureDemoDriver({ api, db, sql, maker, company, log }, { branch: place.branch });
  return { counter, cash };
}

/**
 * DLV-00 (Owner decision 2026-11-29): a delivery sale holds its stock from confirmation until it
 * leaves or is cancelled (ON_CONFIRM, released by hand), in business (LIVE) mode too. The Owner
 * makes the rule and the independent Pemeriksa approves it (F0-B). The business activation above
 * becomes effective about a minute after approval, so the rule is created once it is live.
 */
export async function ensureDeliveryReservation({ api, db, sql, maker, approve, company, log }) {
  const existing = (
    await sql`SELECT id,version_no,active,approval_request_id FROM sales_reservation_policies
      WHERE company_id=${company}::uuid AND scope_type='COMPANY' AND timing='ON_CONFIRM'
        AND (effective_to IS NULL OR effective_to>now())
      ORDER BY active DESC,created_at DESC LIMIT 1`.execute(db)
  ).rows[0];
  if (existing?.active) return false;
  const deadline = Date.now() + 3 * 60 * 1000;
  for (;;) {
    const live = await sql`SELECT 1 FROM sales_runtime_activations WHERE company_id=${company}::uuid
      AND active AND effective_from<=now()`.execute(db);
    if (live.rows.length) break;
    if (Date.now() > deadline)
      throw new Error('Penjualan usaha belum aktif; ulangi penyiapan demo.');
    await new Promise((done) => setTimeout(done, 5000));
  }
  const policy =
    existing ??
    (await api.post(
      maker(),
      '/api/v1/sales-reservation-policies',
      {
        scope_type: 'COMPANY',
        scope_id: company,
        timing: 'ON_CONFIRM',
        expiry_mode: 'MANUAL_RELEASE',
        expiry_seconds: null,
        effective_from: soon(30),
        effective_to: null,
        reason: 'Tahan stok pesanan antar sejak konfirmasi (keputusan Owner 2026-11-29)',
      },
      { key: stepKey('delivery-reservation-policy') },
    ));
  const request = await api.post(
    maker(),
    `/api/v1/sales-reservation-policies/${policy.id}/activation-requests`,
    { target_active: true, reason: 'Aktifkan tahan stok pesanan antar' },
    { key: stepKey('delivery-reservation-request', policy.id), version: policy.version_no },
  );
  await approve(request.id ?? request.approval_request_id, 'delivery-reservation');
  log('tahan stok pesanan antar sejak konfirmasi: aktif (dibuat Pemilik, disetujui Pemeriksa)');
  return true;
}

/** DLV-05: one clearly sample driver for the Toko Pusat branch (demo only), through the API. */
export async function ensureDemoDriver({ api, db, sql, maker, company, log }, { branch }) {
  const exists = await sql`SELECT id FROM employees WHERE company_id=${company}::uuid
    AND employee_no='SOPIR-CONTOH'`.execute(db);
  if (exists.rows.length) return false;
  await api.post(
    maker(),
    '/api/v1/employees',
    {
      employee_no: 'SOPIR-CONTOH',
      full_name: 'Sopir (contoh)',
      employment_status: 'ACTIVE',
      branch_id: branch,
      job_title: 'Sopir',
    },
    { key: stepKey('employee', 'SOPIR-CONTOH') },
  );
  log('sopir contoh untuk surat jalan: Sopir (contoh)');
  return true;
}
