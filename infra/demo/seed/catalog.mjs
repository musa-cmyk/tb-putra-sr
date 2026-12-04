// Stage B2 of the online demo seed: sample building-material catalog, general price list, demo
// customers, reason codes and opening stock (DEMO-ONLINE-1, Owner: "contoh dulu, asli menyusul").
// Everything goes through the canonical API; approvals are given by the seed checker account.
import { stepKey } from './http.mjs';

export const UNITS = [
  ['SAK', 'Sak', 'COUNT', 0],
  ['BTG', 'Batang', 'COUNT', 0],
  ['KG', 'Kilogram', 'MASS', 2],
  ['PCS', 'Buah', 'COUNT', 0],
  ['LBR', 'Lembar', 'COUNT', 0],
  ['KLG', 'Kaleng', 'COUNT', 0],
  ['PAIL', 'Pail', 'COUNT', 0],
  ['ROL', 'Rol', 'COUNT', 0],
  ['M3', 'Meter kubik', 'VOLUME', 2],
];

export const CATEGORIES = [
  ['SEMEN', 'Semen & Mortar'],
  ['BESI', 'Besi & Kawat'],
  ['PAKU', 'Paku & Baut'],
  ['CAT', 'Cat & Pelapis'],
  ['PIPA', 'Pipa & Fitting'],
  ['KAYU', 'Kayu & Triplek'],
  ['ATAP', 'Bata & Genteng'],
  ['MATERIAL', 'Pasir & Batu'],
  ['LISTRIK', 'Listrik'],
];

// code, name, category, unit, selling price, minimum price, opening stock (all sample data).
export const PRODUCTS = [
  ['SMN-PC50', 'Semen PC 50 kg', 'SEMEN', 'SAK', '72000.00', '68000.00', '200'],
  ['SMN-PC40', 'Semen PC 40 kg', 'SEMEN', 'SAK', '60000.00', '57000.00', '150'],
  ['MRT-BATA', 'Mortar perekat bata 40 kg', 'SEMEN', 'SAK', '85000.00', '80000.00', '60'],
  ['BSI-P08', 'Besi beton polos 8 mm (12 m)', 'BESI', 'BTG', '52000.00', '49000.00', '150'],
  ['BSI-P10', 'Besi beton polos 10 mm (12 m)', 'BESI', 'BTG', '78000.00', '74000.00', '120'],
  ['BSI-U12', 'Besi beton ulir 12 mm (12 m)', 'BESI', 'BTG', '115000.00', '110000.00', '80'],
  ['KWT-BDR', 'Kawat bendrat', 'BESI', 'KG', '22000.00', '20000.00', '50'],
  ['PKU-05', 'Paku 5 cm', 'PAKU', 'KG', '20000.00', '18500.00', '80'],
  ['PKU-10', 'Paku 10 cm', 'PAKU', 'KG', '20000.00', '18500.00', '60'],
  ['CAT-TMB5', 'Cat tembok putih 5 kg', 'CAT', 'PAIL', '95000.00', '90000.00', '40'],
  ['CAT-KYB1', 'Cat kayu & besi 1 kg', 'CAT', 'KLG', '65000.00', '61000.00', '30'],
  ['PIP-PVC3', 'Pipa PVC 3 inci (4 m)', 'PIPA', 'BTG', '98000.00', '93000.00', '40'],
  ['PIP-PVC05', 'Pipa PVC 1/2 inci (4 m)', 'PIPA', 'BTG', '28000.00', '26000.00', '100'],
  ['FTG-KNE05', 'Knee PVC 1/2 inci', 'PIPA', 'PCS', '3000.00', '2500.00', '300'],
  ['TRP-09', 'Triplek 9 mm 122x244', 'KAYU', 'LBR', '145000.00', '138000.00', '40'],
  ['KYU-USK46', 'Kayu usuk 4x6 cm (4 m)', 'KAYU', 'BTG', '38000.00', '35000.00', '100'],
  ['BTA-MRH', 'Bata merah', 'ATAP', 'PCS', '900.00', '800.00', '5000'],
  ['GTG-BTN', 'Genteng beton', 'ATAP', 'PCS', '6500.00', '6000.00', '1000'],
  ['PSR-PSG', 'Pasir pasang', 'MATERIAL', 'M3', '300000.00', '280000.00', '20'],
  ['KBL-NYM215', 'Kabel NYM 2x1,5 mm (50 m)', 'LISTRIK', 'ROL', '480000.00', '460000.00', '15'],
];

// module, code, name, requires_note
export const REASONS = [
  ['INVENTORY', 'OPENING', 'Stok awal', false],
  ['INVENTORY', 'KOREKSI', 'Koreksi hitung stok', true],
  ['INVENTORY', 'RUSAK', 'Barang rusak', true],
  ['cash.variance', 'SALAH_HITUNG', 'Salah hitung uang', false],
  ['cash.variance', 'UANG_KURANG', 'Uang kurang / hilang', true],
  ['payment.cancel', 'SALAH_INPUT', 'Salah input struk', false],
  ['payment.cancel', 'BATAL_BELI', 'Pelanggan batal membeli', false],
  ['sales.void', 'SALAH_INPUT', 'Salah input transaksi', false],
  ['sales.void', 'BATAL_BELI', 'Pembeli batal membeli', false],
  ['sales.credit_override', 'PELANGGAN_LANGGANAN', 'Pelanggan langganan yang sudah dikenal', false],
  ['sales.credit_override', 'JANJI_BAYAR', 'Pelanggan berjanji melunasi', true],
  // RET-02: why a customer returns goods (demo only; the Owner sets the real list).
  ['return.sales', 'SALAH_BELI', 'Salah beli / kelebihan', false],
  ['return.sales', 'BARANG_CACAT', 'Barang cacat atau rusak', true],
  ['return.sales', 'TIDAK_SESUAI', 'Tidak sesuai pesanan', false],
  // DLV-02b: cancelling a surat jalan before it leaves.
  ['delivery.cancel', 'GANTI_JADWAL', 'Pelanggan minta ganti jadwal', false],
  ['delivery.cancel', 'SALAH_INPUT', 'Salah input surat jalan', false],
  // DLV-08: why a trip delivered nothing.
  ['delivery.fail', 'PENERIMA_TIDAK_ADA', 'Penerima tidak ada di lokasi', false],
  ['delivery.fail', 'ALAMAT_TIDAK_KETEMU', 'Alamat tidak ditemukan', false],
  ['delivery.fail', 'DITOLAK_PELANGGAN', 'Barang ditolak pelanggan', true],
];

// CRD-01a sample credit terms for the sample contractor only (clearly sample data).
export const SAMPLE_CREDIT = {
  customer_no: 'C-0001',
  credit_limit: '5000000',
  payment_term_days: 14,
};

export async function pages(api, token, path, param = 'page_size') {
  const rows = [];
  let cursor = null;
  for (let page = 0; page < 50; page += 1) {
    const separator = path.includes('?') ? '&' : '?';
    const body = await api.page(
      token,
      `${path}${separator}${param}=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
    );
    rows.push(...(body?.data ?? []));
    cursor = body?.meta?.next_cursor ?? null;
    if (!cursor) break;
  }
  return rows;
}

export function approver(api, checker) {
  return async (requestId, label) => {
    const request = await api.get(checker(), `/api/v1/approval-requests/${requestId}`);
    if (request.status === 'APPROVED') return request;
    return api.post(
      checker(),
      `/api/v1/approval-requests/${requestId}/actions`,
      {
        action: 'APPROVE',
        comment: 'Disetujui otomatis saat penyiapan demo',
        expected_version: request.version_no,
      },
      { key: stepKey('approve', label, requestId) },
    );
  };
}

/**
 * Opening stock of one warehouse: one OPENING adjustment, approved by the Pemeriksa, then posted.
 * `tag` keeps the original idempotency keys for the first warehouse; `quantity` maps the sample
 * quantity of each product.
 */
export async function ensureOpeningStock(
  { api, maker, approve },
  { warehouse, location, skus, reasonId, tag, quantity },
) {
  const adjustments = await pages(
    api,
    maker(),
    `/api/v1/stock-adjustments?warehouse_id=${warehouse}`,
  );
  let opening = adjustments.find(
    (row) => row.adjustment_type === 'OPENING' && row.status !== 'CANCELLED',
  );
  if (!opening)
    opening = await api.post(
      maker(),
      '/api/v1/stock-adjustments',
      {
        warehouse_id: warehouse,
        adjustment_type: 'OPENING',
        reason_code_id: reasonId.get('INVENTORY/OPENING'),
        notes: 'Stok awal contoh untuk demo',
        lines: PRODUCTS.map(([code, , , , , , qty]) => ({
          sku_id: skus.get(code).id,
          stock_location_id: location,
          sku_unit_id: skus.get(code).base_sku_unit.id,
          quantity_delta: quantity(qty),
        })),
      },
      { key: stepKey('opening-stock', ...tag) },
    );
  if (opening.status === 'DRAFT') {
    opening = await api.post(
      maker(),
      `/api/v1/stock-adjustments/${opening.id}/submit`,
      { expected_version: opening.version_no },
      {
        key: stepKey('opening-submit', ...tag, String(opening.version_no)),
        version: opening.version_no,
      },
    );
  }
  if (opening.status === 'PENDING_APPROVAL') {
    await approve(opening.approval_request_id, ['opening-stock', ...tag].join('-'));
    opening = await api.get(maker(), `/api/v1/stock-adjustments/${opening.id}`);
  }
  if (opening.status === 'APPROVED')
    opening = await api.post(
      maker(),
      `/api/v1/stock-adjustments/${opening.id}/post`,
      { expected_version: opening.version_no },
      {
        key: stepKey('opening-post', ...tag, String(opening.version_no)),
        version: opening.version_no,
      },
    );
  return opening;
}

export async function seedCatalog({ api, maker, approve, company, warehouse, location, log }) {
  const units = new Map(
    (await pages(api, maker(), '/api/v1/master/units')).map((u) => [u.code, u]),
  );
  for (const [code, name, dimension, scale] of UNITS)
    if (!units.has(code))
      units.set(
        code,
        await api.post(
          maker(),
          '/api/v1/master/units',
          { code, name, dimension, decimal_scale: scale },
          { key: stepKey('unit', code) },
        ),
      );
  const categories = new Map(
    (await pages(api, maker(), '/api/v1/master/categories')).map((c) => [c.code, c]),
  );
  for (const [code, name] of CATEGORIES)
    if (!categories.has(code))
      categories.set(
        code,
        await api.post(
          maker(),
          '/api/v1/master/categories',
          { code, name, parent_id: null },
          { key: stepKey('category', code) },
        ),
      );
  log(`satuan ${UNITS.length}, kategori ${CATEGORIES.length}`);

  const products = new Map(
    (await pages(api, maker(), '/api/v1/master/products')).map((p) => [p.code, p]),
  );
  const skus = new Map();
  for (const [code, name, category, unit] of PRODUCTS) {
    let product = products.get(code);
    if (!product) {
      product = await api.post(
        maker(),
        '/api/v1/master/products',
        { code, name, category_id: categories.get(category).id, brand_id: null },
        { key: stepKey('product', code) },
      );
      products.set(code, product);
    }
    for (const row of await pages(api, maker(), `/api/v1/master/products/${product.id}/skus`))
      skus.set(row.sku, row);
    if (!skus.has(code))
      skus.set(
        code,
        await api.post(
          maker(),
          `/api/v1/master/products/${product.id}/skus`,
          {
            sku: code,
            base_unit_id: units.get(unit).id,
            purchase_enabled: true,
            sales_enabled: true,
          },
          { key: stepKey('sku', code) },
        ),
      );
  }
  for (const code of PRODUCTS.map((p) => p[0])) {
    const detail = await api.get(maker(), `/api/v1/master/skus/${skus.get(code).id}`);
    skus.set(code, detail);
  }
  log(`produk ${PRODUCTS.length} (satu SKU per produk)`);

  // Customers: "Umum" for walk-in sales plus one sample contractor.
  const types = new Map(
    (await pages(api, maker(), '/api/v1/customer-types')).map((t) => [t.code, t]),
  );
  for (const [code, name] of [
    ['UMUM', 'Umum'],
    ['KONTRAKTOR', 'Kontraktor'],
  ])
    if (!types.has(code))
      types.set(
        code,
        await api.post(
          maker(),
          '/api/v1/customer-types',
          { code, name },
          { key: stepKey('ctype', code) },
        ),
      );
  const customers = new Map(
    (await pages(api, maker(), '/api/v1/customers')).map((c) => [c.customer_no, c]),
  );
  for (const [no, type, name] of [
    ['UMUM', 'UMUM', 'Pelanggan Umum'],
    ['C-0001', 'KONTRAKTOR', 'CV Contoh Bangun (data contoh)'],
  ])
    if (!customers.has(no))
      customers.set(
        no,
        await api.post(
          maker(),
          '/api/v1/customers',
          { customer_no: no, customer_type_id: types.get(type).id, name },
          { key: stepKey('customer', no) },
        ),
      );
  log('pelanggan: Umum + 1 contoh kontraktor');
  // CRD-01a (CR-01/CR-04): the sample contractor buys on 14-day terms up to a sample limit; the
  // walk-in customer gets no credit.
  const contractor = customers.get(SAMPLE_CREDIT.customer_no);
  const credit = await api.get(
    maker(),
    `/api/v1/customer-credit-profiles?customer_id=${contractor.id}`,
  );
  if (!credit?.length)
    await api.post(
      maker(),
      '/api/v1/customer-credit-profiles',
      {
        customer_id: contractor.id,
        credit_limit: SAMPLE_CREDIT.credit_limit,
        payment_term_days: SAMPLE_CREDIT.payment_term_days,
      },
      { key: stepKey('customer-credit', SAMPLE_CREDIT.customer_no) },
    );

  // Reason codes go through the F0-B creation request.
  const reasons = await pages(api, maker(), '/api/v1/reason-codes', 'limit');
  const reasonId = new Map(reasons.map((r) => [`${r.module}/${r.code}`, r.id]));
  for (const [module, code, name, note] of REASONS) {
    if (reasonId.has(`${module}/${code}`)) continue;
    const proposal = await api.post(
      maker(),
      '/api/v1/reason-codes/creation-requests',
      { module, code, name, requires_note: note, requires_attachment: false },
      { key: stepKey('reason', module, code) },
    );
    await approve(proposal.approval_request_id ?? proposal.id, `reason-${module}-${code}`);
  }
  for (const r of await pages(api, maker(), '/api/v1/reason-codes', 'limit'))
    reasonId.set(`${r.module}/${r.code}`, r.id);
  log(`kode alasan: ${REASONS.length}`);

  // General price list: every item is activated through the Pemeriksa (master.price_list.activate_item).
  const lists = await pages(api, maker(), '/api/v1/price-lists');
  let list = lists.find((row) => row.code === 'HARGA-UMUM');
  const since = new Date(Date.now() - 60_000).toISOString();
  if (!list)
    list = await api.post(
      maker(),
      '/api/v1/price-lists',
      {
        code: 'HARGA-UMUM',
        name: 'Harga umum toko (contoh)',
        customer_type_id: null,
        customer_id: null,
        contract_reference: null,
        branch_id: null,
        effective_from: since,
        effective_to: null,
        priority: 0,
      },
      { key: stepKey('price-list', 'HARGA-UMUM') },
    );
  const items = await pages(api, maker(), `/api/v1/price-lists/${list.id}/items`);
  let priced = 0;
  for (const [code, , , unit, selling, minimum] of PRODUCTS) {
    const sku = skus.get(code);
    let item = items.find((row) => row.sku_id === sku.id);
    if (!item)
      item = await api.post(
        maker(),
        `/api/v1/price-lists/${list.id}/items`,
        {
          sku_id: sku.id,
          unit_id: units.get(unit).id,
          selling_price: selling,
          minimum_price: minimum,
          supersedes_price_item_id: null,
          supersedes_price_item_version_no: null,
          // Price items may not start in the past; they become effective two minutes later.
          effective_from: new Date(Date.now() + 120_000).toISOString(),
          effective_to: null,
        },
        { key: stepKey('price-item', code) },
      );
    if (item.status === 'ACTIVE' || item.active === true) continue;
    const request = await api.post(
      maker(),
      `/api/v1/price-lists/${list.id}/items/${item.id}/requests`,
      { reason: 'Harga awal demo', expected_version: item.version_no },
      { key: stepKey('price-request', code, String(item.version_no)), version: item.version_no },
    );
    await approve(request.approval_request_id ?? request.id, `price-${code}`);
    priced += 1;
  }
  log(`daftar harga HARGA-UMUM: ${PRODUCTS.length} barang (${priced} baru disetujui)`);

  const opening = await ensureOpeningStock(
    { api, maker, approve },
    { warehouse, location, skus, reasonId, tag: [], quantity: (qty) => qty },
  );
  log(`stok awal: ${opening.status}`);
  return { units, products, skus, customers, reasonId, priceList: list };
}
