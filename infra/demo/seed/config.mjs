// Stage B3 of the online demo seed: cashier counter, cash payment method and context, document
// numbering and the LIVE business-sales activation (DEMO-ONLINE-1, SIP-05/06).
// The product has no API yet to create a payment method or the CASH_SESSION sequence (findings
// DEMO-B3a/b); the seed inserts those two rows in SQL with an audit entry. Everything else goes
// through the canonical maker-checker API. `ensureBranchCash` is reused for every branch.
import { randomUUID } from 'node:crypto';
import { stepKey } from './http.mjs';
import { pages } from './catalog.mjs';

const soon = (seconds) => new Date(Date.now() + seconds * 1000).toISOString();

async function auditedInsert({ db, sql, company, env, security }, action, entity, run) {
  return db.transaction().execute(async (trx) => {
    const row = await run(trx);
    if (row)
      await security.appendAuditLog(trx, {
        companyId: company,
        actorUserId: env.adminUserId,
        actorType: 'USER',
        action,
        entityType: entity,
        entityId: row.id,
        requestId: randomUUID(),
        after: { ...row, seed: 'DEMO_ONLINE' },
      });
    return row;
  });
}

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

/**
 * Cash setup for one branch and its counter: Tunai method (company), cash-session and purchasing
 * numbering for the branch (SETUP-01, through the Pemeriksa), cash receipt numbering for the branch and the counter's cash context
 * (both through the Pemeriksa). `tag` keeps the original idempotency keys for Toko Pusat.
 */
export async function ensureBranchCash(
  { api, db, sql, maker, approve, company, env, security },
  { branch, counter, tag },
) {
  const context = { db, sql, company, env, security };
  await auditedInsert(context, 'demo.payment_method.created', 'payment_method', async (trx) => {
    const exists = await sql`SELECT id FROM payment_methods
      WHERE company_id=${company}::uuid AND code='CASH'`.execute(trx);
    if (exists.rows.length) return null;
    return (
      await sql`INSERT INTO payment_methods(id,company_id,code,name,method_type,created_by)
        VALUES (${randomUUID()}::uuid,${company}::uuid,'CASH','Tunai','CASH',${env.adminUserId}::uuid)
        RETURNING id,code,name,method_type`.execute(trx)
    ).rows[0];
  });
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
  const methods = await pages(api, maker(), '/api/v1/payment-methods');
  const cash = methods.find((m) => m.code === 'CASH');
  if (!cash) throw new Error('metode Tunai tidak terbaca lewat API');
  const contexts = (
    await sql`SELECT id FROM payment_method_contexts WHERE company_id=${company}::uuid
      AND counter_id=${counter.id}::uuid AND payment_method_id=${cash.id}::uuid AND active`.execute(
      db,
    )
  ).rows;
  if (!contexts.length) {
    const request = await api.post(
      maker(),
      `/api/v1/payment-methods/${cash.id}/contexts/creation-requests`,
      {
        counter_id: counter.id,
        expected_method_version: cash.version_no,
        effective_from: soon(30),
        effective_to: null,
      },
      { key: stepKey('cash-context', counter.id) },
    );
    await approve(request.approval_request_id, `cash-context-${counter.code}`);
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
  return { counter, cash };
}
