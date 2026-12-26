#!/usr/bin/env node
// DEMO-CONTOH-10 (Owner request 2026-12-26): about ten sample records in every section of the online
// demo, so each screen has something to look at. Run inside the running demo container:
//   docker exec tbpsr-demo node infra/demo/seed/contoh-10.mjs
// Every record goes through the same API and approvals as the app; nothing is written to the
// database directly and no existing record is changed. A rerun continues where a stopped run ended.
// Passwords are read from the container's own environment and are never printed.
import { existsSync, readFileSync } from 'node:fs';
import { ApiFailure, client, stepKey } from './http.mjs';

const env = process.env;
/** Another series name makes a second set of samples; tests use it to start afresh. */
const SERIES = env.CONTOH_SERIES ?? 'contoh-10';
/** Keeps supplier document numbers and bank references unique when a second set is made. */
const TAG = SERIES === 'contoh-10' ? 'CTH' : `CTH-${SERIES}`;
const log = (message) => process.stdout.write(`Contoh 10: ${message}\n`);
const stop = (message) => {
  process.stderr.write(`Contoh 10: ${message}\n`);
  process.exit(1);
};
if ((env.APP_ENV ?? 'staging') !== 'staging') stop('hanya untuk demo (APP_ENV harus staging)');
const host = (env.DEMO_HOSTNAME ?? env.RENDER_EXTERNAL_HOSTNAME ?? '').toLowerCase();
if (!host) stop('DEMO_HOSTNAME belum diisi');

/** Password of a demo account: the fixed one, or the one the seed wrote for that account. */
function passwordOf(username) {
  if (username === 'admin') return env.BOOTSTRAP_ADMIN_PASSWORD;
  if (env.DEMO_ACCOUNT_PASSWORD) return env.DEMO_ACCOUNT_PASSWORD;
  const file = env.DEMO_SEED_OUTPUT ?? '/tmp/tbpsr-demo-akun.txt';
  if (!existsSync(file)) return undefined;
  const lines = readFileSync(file, 'utf8').split('\n').reverse();
  for (const line of lines) {
    const match = /username: (\S+)\s+password: (\S+)/.exec(line);
    if (match?.[1] === username) return match[2];
  }
  return undefined;
}

const api = client({ base: `http://127.0.0.1:${env.DEMO_API_PORT ?? '4000'}`, host });
const tokens = new Map();
async function token(username) {
  if (!tokens.has(username)) {
    const password = passwordOf(username);
    if (!password)
      stop(
        `kata sandi akun ${username} tidak ditemukan. Isi DEMO_ACCOUNT_PASSWORD di file env, lalu jalankan seed demo sekali.`,
      );
    const signedIn = await api.login(username, password, `contoh-${username}`);
    tokens.set(username, signedIn);
    // The cashier screens need a chosen store, warehouse and counter, like the app asks after login.
    const places = await api.get(signedIn, '/api/v1/me/contexts');
    api.useCompany(places.companies[0].id);
    if (username !== 'gudang' && username !== 'pemeriksa') {
      const { session } = await api.get(signedIn, '/api/v1/me');
      const counter = places.counters.find((row) => row.code === 'KSR-01') ?? places.counters[0];
      const { company_id, branch_id, warehouse_id, counter_id } = places.combinations.find(
        (row) => row.counter_id === counter.id,
      );
      const chosen = await api.post(
        signedIn,
        '/api/v1/me/context',
        { company_id, branch_id, warehouse_id, counter_id, expected_version: session.version_no },
        {
          key: stepKey(SERIES, 'tempat', String(Date.now()), String(Math.random())),
          version: session.version_no,
        },
      );
      if (chosen?.access_token) tokens.set(username, chosen.access_token);
    }
  }
  return tokens.get(username);
}
/** One call as a demo account; an expired session signs in once more. */
async function as(username, method, path, ...rest) {
  try {
    return await api[method](await token(username), path, ...rest);
  } catch (error) {
    if (!(error instanceof ApiFailure) || error.status !== 401) throw error;
    tokens.delete(username);
    return api[method](await token(username), path, ...rest);
  }
}
const read = (username, path) => as(username, 'get', `/api/v1${path}`);
async function all(username, path, param = 'page_size') {
  const rows = [];
  let cursor = null;
  for (let page = 0; page < 50; page += 1) {
    const body = await as(
      username,
      'page',
      `/api/v1${path}${path.includes('?') ? '&' : '?'}${param}=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
    );
    const data = body?.data;
    rows.push(...(Array.isArray(data) ? data : (data?.items ?? [])));
    cursor = body?.meta?.next_cursor ?? data?.next_cursor ?? null;
    if (!cursor) break;
  }
  return rows;
}
/** A command with a fixed key per step, so a rerun returns the first result instead of a copy. */
const send = (username, step, path, body, extra = {}) =>
  as(username, extra.method ?? 'post', `/api/v1${path}`, body, {
    key: stepKey(SERIES, ...step.map(String)),
    ...(extra.version !== undefined ? { version: extra.version } : {}),
    ...(extra.pos ? { headers: extra.pos } : {}),
    ...(extra.bytes ? { bytes: extra.bytes } : {}),
  });
async function decide(username, requestId, action = 'APPROVE', comment = null) {
  const request = await read(username, `/approval-requests/${requestId}`);
  if (request.status !== 'PENDING' && request.status !== 'IN_REVIEW') return;
  await send(username, ['putusan', requestId], `/approval-requests/${requestId}/actions`, {
    action,
    comment,
    expected_version: request.version_no,
  });
}

const ten = [...Array(10).keys()];
const two = (n) => String(n).padStart(2, '0');
const money = (n) => `${Math.round(n)}.00`;
const pick = (list, i) => list[i % list.length];
const failures = [];
/** A failing section is reported and the next one still runs. */
async function section(name, run) {
  const started = Date.now();
  try {
    const done = await run();
    log(`${name}: ${done} (${Math.round((Date.now() - started) / 1000)} detik)`);
  } catch (error) {
    failures.push(name);
    log(`${name}: GAGAL — ${error instanceof Error ? error.message : 'tidak diketahui'}`);
  }
}

const PEOPLE = [
  'Budi Santoso',
  'Siti Aminah',
  'Agus Prasetyo',
  'Dewi Lestari',
  'Joko Purnomo',
  'Rina Wulandari',
  'Slamet Riyadi',
  'Nur Hidayah',
  'Bambang Sutrisno',
  'Yuni Astuti',
];
const VILLAGES = [
  'Nogosari',
  'Simo',
  'Sambi',
  'Ngemplak',
  'Banyudono',
  'Teras',
  'Sawit',
  'Mojosongo',
  'Andong',
  'Klego',
];
const SUPPLIERS = [
  'Sumber Semen Jaya',
  'Baja Makmur',
  'Cat Warna Indah',
  'Pipa Sejahtera',
  'Kayu Lestari',
  'Genteng Mulia',
  'Listrik Terang',
  'Paku Kencana',
  'Pasir Merapi',
  'Keramik Abadi',
];
// code, name, category, unit, selling, minimum, cost
const GOODS = [
  ['CTH-KRM40', 'Keramik lantai 40x40 (dus)', 'MATERIAL', 'PCS', 58000, 55000, 47000],
  ['CTH-SMP-PTH', 'Semen putih 40 kg', 'SEMEN', 'SAK', 98000, 94000, 82000],
  ['CTH-BSI-H10', 'Besi hollow 4x4 (6 m)', 'BESI', 'BTG', 89000, 85000, 73000],
  ['CTH-SKRUP', 'Sekrup gypsum 1 inci (dus)', 'PAKU', 'PCS', 34000, 31000, 25000],
  ['CTH-CAT-GEN', 'Cat genteng 4 kg', 'CAT', 'KLG', 135000, 129000, 110000],
  ['CTH-PIP-4', 'Pipa PVC 4 inci (4 m)', 'PIPA', 'BTG', 142000, 136000, 118000],
  ['CTH-TRP-12', 'Triplek 12 mm 122x244', 'KAYU', 'LBR', 189000, 181000, 160000],
  ['CTH-SENG', 'Seng gelombang 1,8 m', 'ATAP', 'LBR', 67000, 64000, 54000],
  ['CTH-SPLIT', 'Batu split', 'MATERIAL', 'M3', 320000, 305000, 260000],
  ['CTH-LAMPU', 'Lampu LED 12 watt', 'LISTRIK', 'PCS', 32000, 29000, 21000],
];
// Goods of the demo seed used for sales and stock samples.
const STOCKED = [
  'SMN-PC50',
  'SMN-PC40',
  'MRT-BATA',
  'BSI-P08',
  'BSI-P10',
  'BSI-U12',
  'KWT-BDR',
  'PKU-05',
  'PKU-10',
  'PIP-PVC05',
];

try {
  const me = await as('kasir', 'get', '/api/v1/me/contexts');
  const company = me.companies?.[0]?.id;
  if (!company) stop('perusahaan demo tidak ditemukan');
  api.useCompany(company);
  const place = me.combinations[0];
  const pos = {
    'x-branch-id': place.branch_id,
    'x-warehouse-id': place.warehouse_id,
    'x-counter-id': place.counter_id,
  };
  const branch = me.branches.find((row) => row.id === place.branch_id);
  const store = await read('admin', '/me/contexts');
  const warehouse = place.warehouse_id;
  const secondWarehouse = store.warehouses.find((row) => row.id !== warehouse);
  const locations = await all('gudang', '/stock-locations', 'limit');
  const rack = (id) =>
    locations.find(
      (row) => row.warehouse_id === id && row.location_type === 'WAREHOUSE' && row.active,
    )?.id;
  const reasons = new Map(
    (await all('admin', '/reason-codes', 'limit')).map((r) => [`${r.module}/${r.code}`, r.id]),
  );
  const units = new Map((await all('admin', '/master/units')).map((u) => [u.code, u.id]));
  const categories = new Map((await all('admin', '/master/categories')).map((c) => [c.code, c.id]));
  const methods = await all('admin', '/payment-methods');
  const cash = methods.find((m) => m.method_type === 'CASH' && m.active);
  const transfer = methods.find((m) => m.method_type === 'BANK_TRANSFER' && m.active);
  const bank = (await all('admin', '/banks')).find((b) => b.active !== false);

  // ---- Master data ----
  const customers = [];
  await section('Pelanggan (dengan alamat, kontak, dan batas kredit)', async () => {
    const types = await all('admin', '/customer-types');
    const known = new Map((await all('admin', '/customers')).map((c) => [c.customer_no, c]));
    const credit = new Set(
      (await all('admin', '/customer-credit-profiles')).map((row) => row.customer_id),
    );
    for (const i of ten) {
      const no = `CTH-PLG-${two(i + 1)}`;
      const type = types.find((t) => t.code === (i % 2 ? 'KONTRAKTOR' : 'UMUM')) ?? types[0];
      const row =
        known.get(no) ??
        (await send('admin', ['pelanggan', no], '/customers', {
          customer_no: no,
          customer_type_id: type.id,
          name: `${PEOPLE[i]} (contoh)`,
          phone: `0800000001${two(i + 1)}`,
        }));
      customers.push(row);
      const addresses = await all('admin', `/customers/${row.id}/addresses`);
      let address = addresses[0];
      if (!address) {
        address = await send('admin', ['alamat', no], '/customer-addresses', {
          customer_id: row.id,
          address_type: 'DELIVERY',
          label: 'Rumah',
          address_line: `Dk. Contoh RT ${two(i + 1)}/RW 02, ${VILLAGES[i]}`,
          city: 'Boyolali',
          province: 'Jawa Tengah',
          is_default: true,
        });
        await send('admin', ['kontak', no], '/customer-contacts', {
          customer_id: row.id,
          name: PEOPLE[i],
          role_title: 'Pemilik',
          phone: `0800000001${two(i + 1)}`,
          is_primary: true,
        });
      }
      row.address = address;
      if (!credit.has(row.id))
        await send('admin', ['kredit', no], '/customer-credit-profiles', {
          customer_id: row.id,
          credit_limit: '25000000',
          payment_term_days: i % 2 ? 30 : 14,
        });
    }
    return `${customers.length} pelanggan`;
  });
  const suppliers = [];
  await section('Pemasok (dengan kontak)', async () => {
    const known = new Map(
      (await all('gudang', '/master/suppliers')).map((s) => [s.supplier_no, s]),
    );
    for (const i of ten) {
      const no = `CTH-SUP-${two(i + 1)}`;
      let row = known.get(no);
      if (!row) {
        row = await send('gudang', ['pemasok', no], '/master/suppliers', {
          supplier_no: no,
          name: `CV ${SUPPLIERS[i]} (contoh)`,
          phone: `0800000002${two(i + 1)}`,
          email: null,
          tax_number: null,
          address_json: { line1: `Jl. Contoh No. ${i + 1}`, city: 'Surakarta' },
          default_payment_term_days: 30,
        });
        await send('gudang', ['pemasok-kontak', no], `/master/suppliers/${row.id}/contacts`, {
          name: pick(PEOPLE, i + 3),
          role_title: 'Sales',
          phone: `0800000002${two(i + 1)}`,
          email: null,
          is_primary: true,
        });
      }
      suppliers.push(row);
    }
    return `${suppliers.length} pemasok`;
  });

  let drivers = [];
  await section('Karyawan dan sopir', async () => {
    const known = new Set((await all('admin', '/employees', 'limit')).map((e) => e.employee_no));
    for (const i of ten) {
      const no = `CTH-KRY-${two(i + 1)}`;
      if (known.has(no)) continue;
      await send('admin', ['karyawan', no], '/employees', {
        employee_no: no,
        full_name: `${pick(PEOPLE, i + 5)} (contoh)`,
        employment_status: 'ACTIVE',
        phone: `0800000003${two(i + 1)}`,
        job_title: i < 5 ? 'Sopir' : pick(['Kasir', 'Petugas gudang', 'Admin', 'Penagih'], i),
      });
    }
    const rows = await all('admin', '/employees', 'limit');
    drivers = rows.filter((e) => /^CTH-KRY-0[1-5]$/.test(e.employee_no));
    return `${rows.filter((e) => e.employee_no.startsWith('CTH-')).length} karyawan`;
  });

  let zones = [];
  await section('Zona ongkir', async () => {
    const known = new Set((await read('admin', '/delivery-zones')).map((z) => z.name));
    for (const i of ten) {
      const name = `Zona ${VILLAGES[i]} (contoh)`;
      if (!known.has(name))
        await send('admin', ['zona', i], '/delivery-zones', {
          name,
          areas: `Kecamatan ${VILLAGES[i]}`,
          fee: money(15_000 + i * 5_000),
          active: true,
        });
    }
    zones = (await read('admin', '/delivery-zones')).filter((z) => z.name.endsWith('(contoh)'));
    return `${zones.length} zona`;
  });

  const goods = [];
  await section('Barang dan harga (disetujui Pemeriksa)', async () => {
    const known = new Map((await all('admin', '/master/products')).map((p) => [p.code, p]));
    const list = (await all('admin', '/price-lists')).find((row) => row.code === 'HARGA-UMUM');
    const priced = new Set(
      (await all('admin', `/price-lists/${list.id}/items`)).map((r) => r.sku_id),
    );
    for (const [code, name, category, unit, sell, minimum, cost] of GOODS) {
      const product =
        known.get(code) ??
        (await send('gudang', ['barang', code], '/master/products', {
          code,
          name: `${name} (contoh)`,
          category_id: categories.get(category),
          brand_id: null,
        }));
      let sku = (await all('admin', `/master/products/${product.id}/skus`))[0];
      sku ??= await send('gudang', ['sku', code], `/master/products/${product.id}/skus`, {
        sku: code,
        base_unit_id: units.get(unit),
        purchase_enabled: true,
        sales_enabled: true,
      });
      sku = await read('admin', `/master/skus/${sku.id}`);
      goods.push({
        sku: sku.id,
        unit: sku.base_sku_unit.id,
        unitId: units.get(unit),
        sell,
        cost,
        name,
      });
      if (priced.has(sku.id)) continue;
      const item = await as(
        'admin',
        'post',
        `/api/v1/price-lists/${list.id}/items`,
        {
          sku_id: sku.id,
          unit_id: units.get(unit),
          selling_price: money(sell),
          minimum_price: money(minimum),
          effective_from: new Date(Date.now() + 20_000).toISOString(),
          effective_to: null,
        },
        { key: stepKey(SERIES, 'harga', code, String(Date.now())) },
      );
      const request = await send(
        'admin',
        ['harga-ajukan', item.id],
        `/price-lists/${list.id}/items/${item.id}/requests`,
        { reason: 'Harga barang contoh' },
        { version: item.version_no },
      );
      await decide('pemeriksa', request.id, 'APPROVE', 'Harga contoh');
    }
    return `${goods.length} barang`;
  });

  if (!goods.length) stop('barang contoh tidak bisa dibuat; bagian lain bergantung padanya');
  // Every date below counts from the first sample item, so a rerun sends exactly the same content.
  const base = new Date((await read('admin', `/master/skus/${goods[0].sku}`)).created_at);
  const day = (offset) => new Date(base.getTime() + offset * 86_400_000).toISOString().slice(0, 10);

  // ---- Purchasing ----
  await section('Alasan retur pembelian (disetujui Pemeriksa)', async () => {
    if (!reasons.has('PURCHASING/CTH_RUSAK')) {
      const proposal = await send('admin', ['alasan-beli'], '/reason-codes/creation-requests', {
        module: 'PURCHASING',
        code: 'CTH_RUSAK',
        name: 'Barang datang rusak (contoh)',
        requires_note: false,
        requires_attachment: false,
      });
      await decide('pemeriksa', proposal.approval_request_id ?? proposal.id);
      for (const r of await all('admin', '/reason-codes', 'limit'))
        reasons.set(`${r.module}/${r.code}`, r.id);
    }
    return reasons.has('PURCHASING/CTH_RUSAK') ? 'siap' : 'belum ada';
  });

  await section('Aturan terima barang (tanpa nomor batch)', async () => {
    for (const g of goods) {
      const rules = await all('gudang', `/master/skus/${g.sku}/receipt-policies`);
      if (!rules.length)
        await send('gudang', ['aturan-terima', g.sku], `/master/skus/${g.sku}/receipt-policies`, {
          batch_required: false,
          expiry_required: false,
          effective_from: new Date(base.getTime() - 3 * 86_400_000).toISOString(),
          effective_to: null,
        });
    }
    return `${goods.length} barang`;
  });

  const receipts = [];
  await section('Pesanan pembelian dan barang datang', async () => {
    let orders = 0;
    for (const i of [...ten, 10, 11]) {
      const supplier = pick(suppliers, i);
      const lines = [pick(goods, i), pick(goods, i + 1)];
      let order = await send('gudang', ['po', i], '/purchase-orders', {
        warehouse_id: warehouse,
        supplier_id: supplier.id,
        order_date: day(-20 + i),
        expected_date: day(-15 + i),
        currency_code: 'IDR',
        payment_term_days: 30,
        notes: 'Data contoh',
        lines: lines.map((g, n) => ({
          sku_id: g.sku,
          sku_unit_id: g.unit,
          qty: String(20 + i + n * 5),
          unit_price: money(g.cost),
          discount_amount: '0.00',
          tax_amount: '0.00',
        })),
      });
      orders += 1;
      const submitted = await send(
        'gudang',
        ['po-ajukan', i],
        `/purchase-orders/${order.id}/submit`,
        { expected_version: order.version_no },
        { version: order.version_no },
      );
      // The last two stay waiting, so the Pemeriksa has something to decide.
      if (i > 9) continue;
      await decide('pemeriksa', submitted.approval_request_id ?? submitted.approval.id);
      order = await read('gudang', `/purchase-orders/${order.id}`);
      if (order.status === 'APPROVED')
        await send(
          'gudang',
          ['po-kirim', i],
          `/purchase-orders/${order.id}/mark-sent`,
          { expected_version: order.version_no, reference: 'WhatsApp', note: null },
          { version: order.version_no },
        );
      const receipt = await send('gudang', ['terima', i], '/goods-receipts', {
        warehouse_id: warehouse,
        supplier_id: supplier.id,
        purchase_order_id: order.id,
        received_at: new Date(base.getTime() - (10 - i) * 3_600_000).toISOString(),
        supplier_document_no: `SJ-${TAG}-${two(i + 1)}`,
        reason_code_id: null,
        reference: null,
        notes: null,
        // Two orders arrive only partly.
        lines: order.lines.map((line) => {
          const qty = String(i > 7 ? Math.floor(Number(line.qty) / 2) : Number(line.qty));
          return {
            purchase_order_item_id: line.id,
            sku_id: line.sku_id,
            sku_unit_id: line.sku_unit_id,
            received_qty: qty,
            accepted_qty_base: qty,
            rejected_qty_base: '0',
            stock_location_id: rack(warehouse),
            condition: 'GOOD',
            unit_cost: line.unit_price,
            batch_no: null,
            expiry_date: null,
            reason_code_id: null,
            evidence_reference: null,
          };
        }),
      });
      const current = await read('gudang', `/goods-receipts/${receipt.id}`);
      if (current.status === 'DRAFT')
        await send(
          'gudang',
          ['terima-bukukan', i],
          `/goods-receipts/${receipt.id}/post`,
          { expected_version: current.version_no },
          { version: current.version_no },
        );
      receipts.push({ ...(await read('gudang', `/goods-receipts/${receipt.id}`)), supplier });
    }
    return `${orders} pesanan, ${receipts.length} penerimaan`;
  });

  const bills = [];
  await section('Tagihan pemasok (hutang)', async () => {
    for (const [i, receipt] of receipts.entries()) {
      const bill = await send('gudang', ['tagihan', i], '/supplier-invoices', {
        supplier_id: receipt.supplier.id,
        purchase_order_id: receipt.purchase_order_id,
        branch_id: branch.id,
        supplier_invoice_no: `INV-${TAG}-${two(i + 1)}`,
        invoice_date: day(-40 + i * 4),
        // Some are already past their due date.
        due_date: day(-10 + i * 4),
        lines: receipt.lines.map((line) => ({
          goods_receipt_item_id: line.id,
          qty_base: line.accepted_qty_base,
          unit_price: money(Number(line.unit_cost)),
          tax_amount: '0.00',
          description: 'Barang contoh',
        })),
      });
      const current = await read('gudang', `/supplier-invoices/${bill.id}`);
      if (current.status === 'DRAFT')
        await send(
          'gudang',
          ['tagihan-bukukan', i],
          `/supplier-invoices/${bill.id}/post`,
          { expected_version: current.version_no },
          { version: current.version_no },
        );
      bills.push(await read('gudang', `/supplier-invoices/${bill.id}`));
    }
    return `${bills.length} tagihan`;
  });

  await section('Pembayaran ke pemasok (transfer)', async () => {
    if (!transfer || !bank) return 'dilewati, belum ada rekening bank';
    let paid = 0;
    for (const [i, bill] of bills.entries()) {
      // Half of every bill; the first three are paid off with a second payment.
      const total = Number(bill.original_amount);
      const half = Math.floor(total / 2);
      const parts = i < 3 ? [half, total - half] : [half];
      for (const [n, amount] of parts.entries()) {
        const payment = await send('admin', ['bayar-pemasok', i, n], '/supplier-payments', {
          branch_id: branch.id,
          supplier_id: bill.supplier_id,
          payment_method_id: transfer.id,
          bank_id: bank.id,
          reference_no: `TRF-${TAG}-${two(i + 1)}${n + 1}`,
          notes: null,
          allocations: [{ supplier_invoice_id: bill.id, amount: money(amount) }],
        });
        const current = await read('admin', `/supplier-payments/${payment.id}`);
        if (current.status === 'DRAFT')
          await send(
            'admin',
            ['bayar-pemasok-bukukan', i, n],
            `/supplier-payments/${payment.id}/post`,
            { expected_version: current.version_no },
            { version: current.version_no },
          );
        paid += 1;
      }
    }
    return `${paid} pembayaran`;
  });

  await section('Retur ke pemasok', async () => {
    let made = 0;
    for (const [i, receipt] of receipts.entries()) {
      const row = await send('gudang', ['retur-beli', i], '/purchase-returns', {
        goods_receipt_id: receipt.id,
        reason_code_id: reasons.get('PURCHASING/CTH_RUSAK'),
        notes: 'Data contoh',
        lines: [{ goods_receipt_item_id: receipt.lines[0].id, qty_base: '1' }],
      });
      made += 1;
      if (i > 6) continue;
      const request = row.approval_request_id ?? row.approval?.id;
      if (request) await decide('pemeriksa', request);
      const current = await read('gudang', `/purchase-returns/${row.id}`);
      // The first three bills are paid off, and a paid bill cannot take goods back yet.
      if (i > 2 && current.status === 'APPROVED')
        await send(
          'gudang',
          ['retur-beli-kirim', i],
          `/purchase-returns/${row.id}/dispatch`,
          { expected_version: current.version_no },
          { version: current.version_no },
        );
    }
    return `${made} retur`;
  });

  // ---- Stock ----
  // Goods of the demo seed that already have stock; the samples below use small quantities of them.
  const stocked = [];
  const balances = await all('gudang', `/stock-balances?warehouse_id=${warehouse}`);
  for (const code of STOCKED) {
    const row = balances.find((r) => r.sku === code && r.location_type === 'WAREHOUSE');
    if (!row) continue;
    const sku = await read('gudang', `/master/skus/${row.sku_id}`);
    stocked.push({
      sku: row.sku_id,
      code,
      unit: sku.base_sku_unit.id,
      unitId: sku.base_unit_id,
      location: row.stock_location_id,
    });
  }
  if (stocked.length < 3) stop('stok awal demo belum ada; jalankan seed demo dulu');

  await section('Transfer antar gudang', async () => {
    if (!secondWarehouse || !rack(secondWarehouse.id)) return 'dilewati, hanya ada satu gudang';
    for (const i of ten) {
      const g = pick(stocked, i);
      const row = await send('gudang', ['transfer', i], '/stock-transfers', {
        source_warehouse_id: warehouse,
        destination_warehouse_id: secondWarehouse.id,
        reason_code_id: reasons.get('INVENTORY/KOREKSI'),
        notes: 'Isi ulang rak cabang (data contoh)',
        lines: [
          {
            sku_id: g.sku,
            sku_unit_id: g.unit,
            source_stock_location_id: g.location,
            destination_stock_location_id: rack(secondWarehouse.id),
            quantity: String(1 + (i % 3)),
          },
        ],
      });
      if (i > 8) continue;
      const asked = await send(
        'gudang',
        ['transfer-ajukan', i],
        `/stock-transfers/${row.id}/request`,
        { expected_version: row.version_no },
        { version: row.version_no },
      );
      if (i > 6) continue;
      if (asked.approval_request_id) await decide('pemeriksa', asked.approval_request_id);
      if (i > 5) continue;
      let current = await read('gudang', `/stock-transfers/${row.id}`);
      if (current.status === 'APPROVED')
        await send(
          'gudang',
          ['transfer-kirim', i],
          `/stock-transfers/${row.id}/dispatch`,
          {
            expected_version: current.version_no,
            dispatch_id: stepKey(SERIES, 'dispatch', String(i)),
            lines: current.lines.map((l) => ({
              line_id: l.id,
              quantity_base: l.requested_qty_base,
            })),
          },
          { version: current.version_no },
        );
      if (i > 3) continue;
      current = await read('gudang', `/stock-transfers/${row.id}`);
      if (current.status === 'IN_TRANSIT' || current.status === 'SHIPPED')
        await send(
          'gudang',
          ['transfer-terima', i],
          `/stock-transfers/${row.id}/receipts`,
          {
            expected_version: current.version_no,
            receipt_id: stepKey(SERIES, 'receipt', String(i)),
            lines: current.lines.map((l) => ({
              line_id: l.id,
              accepted_qty_base: l.requested_qty_base,
            })),
          },
          { version: current.version_no },
        );
      if (i > 2) continue;
      current = await read('gudang', `/stock-transfers/${row.id}`);
      if (current.status === 'RECEIVED')
        await send(
          'gudang',
          ['transfer-selesai', i],
          `/stock-transfers/${row.id}/complete`,
          { expected_version: current.version_no },
          { version: current.version_no },
        );
    }
    return '10 transfer, dari konsep sampai selesai';
  });

  await section('Penyesuaian stok', async () => {
    for (const i of ten) {
      const g = pick(stocked, i);
      const row = await send('gudang', ['koreksi', i], '/stock-adjustments', {
        warehouse_id: warehouse,
        adjustment_type: 'CORRECTION',
        reason_code_id: reasons.get(i % 2 ? 'INVENTORY/RUSAK' : 'INVENTORY/KOREKSI'),
        notes: i % 2 ? 'Kemasan rusak (data contoh)' : 'Salah catat (data contoh)',
        lines: [
          {
            sku_id: g.sku,
            stock_location_id: g.location,
            sku_unit_id: g.unit,
            quantity_delta: i % 2 ? '-1' : '1',
          },
        ],
      });
      if (i > 8) continue;
      const asked = await send(
        'gudang',
        ['koreksi-ajukan', i],
        `/stock-adjustments/${row.id}/submit`,
        { expected_version: row.version_no },
        { version: row.version_no },
      );
      if (i > 6) continue;
      if (asked.approval_request_id) await decide('pemeriksa', asked.approval_request_id);
      const current = await read('gudang', `/stock-adjustments/${row.id}`);
      if (i < 6 && current.status === 'APPROVED')
        await send(
          'gudang',
          ['koreksi-bukukan', i],
          `/stock-adjustments/${row.id}/post`,
          { expected_version: current.version_no },
          { version: current.version_no },
        );
    }
    return '10 penyesuaian';
  });

  // ---- Sales, cash and receivables ----
  // Cash belongs to the person who opened the drawer, so that account does the sample sales.
  let seller = 'kasir';
  let drawer = false;
  await section('Kas kasir', async () => {
    const [session] = await all(
      'admin',
      `/cash-sessions?status=OPEN&counter_id=${place.counter_id}`,
    );
    if (!session) {
      await send('kasir', ['kas', Date.now()], '/cash-sessions', {
        counter_id: place.counter_id,
        opening_amount: '200000.00',
      });
      drawer = true;
      return 'dibuka oleh kasir dengan Rp 200.000';
    }
    for (const username of ['kasir', 'admin'])
      if ((await read(username, '/me')).user.id === session.cashier_id) {
        seller = username;
        drawer = true;
      }
    return drawer
      ? `memakai kas yang sudah dibuka ${seller}`
      : 'kas dipegang akun lain; pembayaran tunai dilewati';
  });

  /** Draft → confirmed → posted sale of the sample goods, exactly as the cashier screen does it. */
  async function sell(step, { customer, items, intent = 'CASH', zone = null }) {
    const draft = await send(
      seller,
      ['jual', ...step],
      '/sales-orders',
      {
        branch_id: branch.id,
        counter_id: place.counter_id,
        customer_id: customer.id,
        fulfillment_type: zone ? 'DELIVERY' : 'PICKUP',
        settlement_intent: intent,
        ...(zone ? { delivery_zone_id: zone.id } : {}),
        items: items.map(([g, qty]) => ({ sku_id: g.sku, unit_id: g.unitId, qty: String(qty) })),
        client_reference: `CONTOH-${step.join('-')}`,
      },
      { pos },
    );
    // Confirming and posting are bound to the signed-in session, so a rerun continues from the
    // status the sale has now instead of repeating the command.
    const current = () => as(seller, 'get', `/api/v1/sales-orders/${draft.id}`);
    let order = await current();
    if (order.status === 'DRAFT') {
      await send(
        seller,
        ['jual-konfirmasi', ...step, order.version_no, Date.now()],
        `/sales-orders/${draft.id}/confirm`,
        { expected_version: order.version_no },
        { version: order.version_no, pos },
      );
      order = await current();
    }
    if (order.status === 'CONFIRMED') {
      const { invoice } = await send(
        seller,
        ['jual-bukukan', ...step, order.version_no, Date.now()],
        `/sales-orders/${draft.id}/post`,
        { expected_version: order.version_no },
        { version: order.version_no, pos },
      );
      return { ...(await current()), invoiceNo: invoice.document_no };
    }
    const { invoice } = await as(seller, 'get', `/api/v1/sales-orders/${draft.id}/void-context`, {
      headers: pos,
    });
    return { ...order, invoiceNo: invoice.document_no };
  }
  async function payCash(step, invoiceNo, amount) {
    const tendered = Math.ceil(amount / 50_000) * 50_000;
    const draft = await send(seller, ['tunai', ...step], '/payment-receipts', {
      invoice_document_no: invoiceNo,
      payment_method_code: cash.code,
      amount: money(amount),
      tendered_amount: money(tendered),
      change_amount: money(tendered - amount),
      reference_no: null,
    });
    const receipt = await read(seller, `/payment-receipts/${draft.id}`);
    // The server prepared the exact posting command when the draft was saved.
    if (receipt.status === 'DRAFT')
      await send(
        seller,
        ['tunai-bukukan', ...step],
        `/payment-receipts/${draft.id}/post`,
        receipt.draft_post_intent,
        { version: receipt.version_no },
      );
  }
  async function payTransfer(step, invoiceNo, amount) {
    const draft = await send(seller, ['transfer-masuk', ...step], '/payment-receipts', {
      invoice_document_no: invoiceNo,
      payment_method_code: transfer.code,
      amount: money(amount),
      reference_no: `BCA-${TAG}-${step.join('-')}`,
      bank_id: bank.id,
    });
    if ((await read(seller, `/payment-receipts/${draft.id}`)).status === 'DRAFT')
      await send(
        seller,
        ['transfer-masuk-bukukan', ...step],
        `/payment-receipts/${draft.id}/post`,
        { expected_version: draft.version_no },
        { version: draft.version_no },
      );
  }

  const cashSales = [];
  await section('Buka dan tutup kas (kasir cabang)', async () => {
    const branchCash = await as('kasir-smu', 'get', '/api/v1/me/contexts');
    const counter = branchCash.combinations[0].counter_id;
    for (const i of ten) {
      const opened = await send('kasir-smu', ['laci', i], '/cash-sessions', {
        counter_id: counter,
        opening_amount: money(100_000 + i * 10_000),
      });
      const now = await read('kasir-smu', `/cash-sessions/${opened.id}`);
      if (now.status !== 'OPEN') continue;
      // The last drawer is Rp 5.000 short and waits for the Pemeriksa.
      const short = i === 9;
      await send(
        'kasir-smu',
        ['laci-tutup', i],
        `/cash-sessions/${opened.id}/close`,
        {
          expected_version: now.version_no,
          counted_amount: money(100_000 + i * 10_000 - (short ? 5_000 : 0)),
          ...(short ? { reason_code_id: reasons.get('cash.variance/SALAH_HITUNG') } : {}),
        },
        { version: now.version_no },
      );
    }
    return '9 ditutup pas, 1 selisih menunggu Pemeriksa';
  });

  await section('Penjualan tunai', async () => {
    if (!drawer) return 'dilewati, kas belum dibuka';
    for (const i of ten) {
      const order = await sell(['tunai', i], {
        customer: pick(customers, i),
        items: [
          [pick(stocked, i), 1 + (i % 3)],
          [pick(stocked, i + 4), 1],
        ],
      });
      await payCash(['jual', i], order.invoiceNo, Number(order.grand_total));
      cashSales.push(order);
    }
    return `${cashSales.length} penjualan lunas`;
  });

  await section('Penjualan kredit (piutang)', async () => {
    let paid = 0;
    for (const i of ten) {
      const order = await sell(['kredit', i], {
        // The other five hold the overdue notes below, and overdue customers may not buy on credit.
        customer: customers[i % 5],
        intent: 'CREDIT',
        items: [[pick(stocked, i + 2), 2 + (i % 4)]],
      });
      // Four customers already paid a part.
      if (i < 4 && drawer) {
        await payCash(
          ['cicil', i],
          order.invoiceNo,
          Math.floor(Number(order.grand_total) / 2000) * 1000,
        );
        paid += 1;
      }
    }
    return `10 nota kredit, ${paid} sudah dicicil`;
  });

  await section('Pengiriman', async () => {
    const photo = readFileSync(new URL('./photos/BTA-MRH.jpg', import.meta.url));
    const slips = await all('gudang', '/delivery-orders', 'limit');
    for (const i of ten) {
      const customer = customers[i];
      const order = await sell(['antar', i], {
        customer,
        zone: pick(zones, i),
        items: [[pick(stocked, i + 1), 2]],
      });
      if (transfer && bank)
        await payTransfer(['antar', i], order.invoiceNo, Number(order.grand_total));
      // Also bound to the session: a rerun takes the slip that is already there.
      const slip =
        slips.find((row) => row.sales_order_id === order.id) ??
        (await send(seller, ['surat-jalan', i, Date.now()], '/delivery-orders', {
          sales_order_id: order.id,
          delivery_address_id: customer.address.id,
          scheduled_date: day(i < 6 ? 0 : 1),
          recipient_name: PEOPLE[i],
          recipient_phone: `0800000001${two(i + 1)}`,
          items: order.items.map((line) => ({
            sales_order_item_id: line.id,
            qty: String(Number(line.qty)),
          })),
        }));
      if (i > 8 || !drivers.length) continue;
      // Every step runs only from its own status, so a rerun skips what is already done.
      const step = async (from, name, path, body) => {
        const now = await read('gudang', `/delivery-orders/${slip.id}`);
        if (!from.includes(now.status) || (path === 'assign' && now.assignments?.length))
          return null;
        return send(
          'gudang',
          [name, i],
          `/delivery-orders/${slip.id}/${path}`,
          { expected_version: now.version_no, ...body(now) },
          { version: now.version_no },
        );
      };
      await step(['WAITING'], 'sopir', 'assign', () => ({
        driver_employee_id: pick(drivers, i).id,
        vehicle_reference: `AD 10${two(i + 1)} CTH`,
      }));
      if (i > 7) continue;
      await step(['WAITING', 'PREPARING'], 'siap', 'ready', () => ({}));
      if (i > 6) continue;
      await step(['READY'], 'berangkat', 'dispatch', () => ({}));
      if (i > 4) continue;
      if (i === 4) {
        await step(['OUT_FOR_DELIVERY'], 'gagal', 'attempts', () => ({
          outcome: 'FAILED',
          reason_code_id: reasons.get('delivery.fail/PENERIMA_TIDAK_ADA'),
        }));
        continue;
      }
      const uploaded = await send(
        'gudang',
        ['foto', i],
        `/delivery-orders/${slip.id}/pod-photo`,
        undefined,
        { bytes: photo },
      );
      await step(['OUT_FOR_DELIVERY'], 'sampai', 'complete', (now) => ({
        recipient_name: PEOPLE[i],
        photo_attachment_id: uploaded.attachment_id ?? uploaded.id,
        items: now.items.map((line) => ({
          delivery_order_item_id: line.id,
          delivered_qty: String(Number(line.planned_qty_base)),
        })),
      }));
    }
    return '10 surat jalan: konsep, siap, di jalan, gagal, dan sampai';
  });

  await section('Retur dari pelanggan', async () => {
    let made = 0;
    for (const [i, order] of cashSales.entries()) {
      const found = await read(
        seller,
        `/sales-returns/eligibility?invoice_no=${encodeURIComponent(order.invoiceNo)}`,
      );
      const [line] = found.lines;
      const row = await send(seller, ['retur', i], '/sales-returns', {
        sales_invoice_id: found.invoice.id,
        notes: 'Data contoh',
        items: [
          {
            sales_invoice_item_id: line.sales_invoice_item_id,
            qty: '1',
            reason_code_id: reasons.get(
              i % 2 ? 'return.sales/BARANG_CACAT' : 'return.sales/SALAH_BELI',
            ),
          },
        ],
      });
      made += 1;
      // The last three wait for the Pemeriksa.
      if (i > 6) continue;
      let now = await read(seller, `/sales-returns/${row.id}`);
      const request = now.approval_request_id ?? row.approval_request_id ?? now.approval?.id;
      if (request) await decide('pemeriksa', request);
      if (i > 4) continue;
      now = await read(seller, `/sales-returns/${row.id}`);
      if (now.status === 'APPROVED')
        await send(
          seller,
          ['retur-terima', i],
          `/sales-returns/${row.id}/receive`,
          {
            expected_version: now.version_no,
            items: now.items.map((l) => ({
              sales_return_item_id: l.id,
              condition: i % 2 ? 'DAMAGED' : 'SELLABLE',
              qty: '1',
            })),
          },
          { version: now.version_no },
        );
      if (i > 2) continue;
      now = await read(seller, `/sales-returns/${row.id}`);
      if (now.status === 'RECEIVED')
        await send(
          seller,
          ['retur-selesai', i],
          `/sales-returns/${row.id}/settle`,
          { expected_version: now.version_no, refund_to: 'CASH' },
          { version: now.version_no },
        );
    }
    return `${made} retur: menunggu, disetujui, diterima, dan selesai`;
  });

  await section('Deposit pelanggan', async () => {
    if (!transfer || !bank) return 'dilewati, belum ada rekening bank';
    for (const i of ten)
      await send(seller, ['deposit', i], `/customers/${customers[i].id}/deposits/topups`, {
        payment_method_id: transfer.id,
        amount: String(100_000 + i * 50_000),
        bank_id: bank.id,
        reference_no: `DEP-${TAG}-${two(i + 1)}`,
        notes: 'Data contoh',
      });
    return '10 setoran';
  });

  // Last of the stock samples: a count must not be followed by other movements of the same goods.
  await section('Stok opname', async () => {
    for (const i of ten) {
      const g = pick(stocked, i);
      const row = await send('gudang', ['opname', i], '/stock-opnames', {
        warehouse_id: warehouse,
        reason_code_id: reasons.get('INVENTORY/KOREKSI'),
        notes: 'Data contoh',
        freeze_movement: false,
        lines: [{ sku_id: g.sku, stock_location_id: g.location }],
      });
      const counted = await send(
        'gudang',
        ['opname-hitung', i],
        `/stock-opnames/${row.id}/counts`,
        {
          expected_version: row.version_no,
          lines: row.lines.map((l) => ({
            line_id: l.id,
            counted_qty_base: String(Number(l.system_qty_base) - (i % 3)),
            reason_code_id: null,
            note: null,
          })),
        },
        { method: 'put', version: row.version_no },
      );
      if (i > 6) continue;
      const asked = await send(
        'pemeriksa',
        ['opname-ajukan', i],
        `/stock-opnames/${row.id}/review`,
        { expected_version: counted.version_no },
        { version: counted.version_no },
      );
      if (i > 4) continue;
      if (asked.approval_request_id) await decide('admin', asked.approval_request_id);
      const now = await read('gudang', `/stock-opnames/${row.id}`);
      if (i < 4 && now.status === 'APPROVED')
        await send(
          'gudang',
          ['opname-bukukan', i],
          `/stock-opnames/${row.id}/post`,
          { expected_version: now.version_no },
          { version: now.version_no },
        );
    }
    return '10 stok opname: dihitung, menunggu, disetujui, dan dibukukan';
  });

  await section('Piutang lama yang sudah lewat jatuh tempo (impor nota lama)', async () => {
    const date = (offset) => day(offset).split('-').reverse().join('/');
    const rows = ten.map((i) =>
      [
        `CTH-PLG-${two((i % 5) + 6)}`,
        `NOTA-${TAG}-${two(i + 1)}`,
        date(-40 - i * 9),
        date(-10 - i * 9),
        String(250_000 + i * 175_000),
        branch.code,
      ].join(';'),
    );
    const csv = [
      'kode_pelanggan;no_nota;tanggal_nota;jatuh_tempo;sisa_piutang;cabang',
      ...rows,
    ].join('\r\n');
    const batch = await send('admin', ['impor'], '/migration-batches', {
      source_system: 'TEMPLATE',
      source_version: '1',
      import_type: 'OPENING_RECEIVABLE',
    });
    const step = async (username, name, path, extra = {}) => {
      const now = await read('admin', `/migration-batches/${batch.id}`);
      return send(username, ['impor', name], `/migration-batches/${batch.id}/${path}`, {
        expected_version: now.version_no,
        ...extra,
      });
    };
    const status = async () => (await read('admin', `/migration-batches/${batch.id}`)).status;
    if (['DRAFT', 'CREATED', 'PENDING'].includes(await status()))
      await step('admin', 'file', 'files', {
        file_name: 'piutang-contoh.csv',
        content_base64: Buffer.from(csv, 'utf8').toString('base64'),
      });
    if ((await status()) === 'FILE_UPLOADED') await step('admin', 'petakan', 'map');
    if ((await status()) === 'MAPPED') await step('admin', 'periksa', 'validate');
    if ((await status()) === 'NEEDS_REVIEW') {
      const { approval_request_id } = await read('admin', `/migration-batches/${batch.id}`);
      const request = await read('pemeriksa', `/approval-requests/${approval_request_id}`);
      await step('pemeriksa', 'setuju', 'approve', {
        expected_approval_version: request.version_no,
      });
    }
    if (!['COMMITTED', 'RECONCILED'].includes(await status()))
      await step('admin', 'simpan', 'commit');
    return '10 nota lama dari 5 pelanggan';
  });
  if (failures.length) {
    log(`SELESAI dengan ${failures.length} bagian yang gagal: ${failures.join('; ')}`);
    process.exitCode = 1;
  } else log('SELESAI');
} catch (error) {
  process.stderr.write(
    `Contoh 10: GAGAL — ${error instanceof Error ? error.message : 'tidak diketahui'}\n`,
  );
  process.exitCode = 1;
} finally {
  // Choosing a counter replaces the token, so end the sessions by their newest token.
  for (const newest of tokens.values()) await api.logout(newest);
  await api.logoutAll();
}
