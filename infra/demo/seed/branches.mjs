// Stage B4 of the online demo seed: a second store (branch) with its own warehouse, stock location,
// cashier counter, cash numbering, opening stock and a cashier who may only work in that branch
// (Owner decision DEMO-ONLINE-5, 16 Nov 2026). The bootstrap admin keeps the whole company in view.
// Branch, warehouse and counter go through the F0-B organization creation requests; the stock
// location ("rak") goes through the stock-locations API (LOC-01, formerly finding DEMO-B5).
import { stepKey } from './http.mjs';
import { ensureOpeningStock, pages } from './catalog.mjs';
import { ensureBranchCash } from './config.mjs';
import { DEMO_USERS, ensureDemoUser } from './accounts.mjs';

export const DEMO_BRANCHES = [
  {
    code: 'SMU',
    name: 'TB SMU (Sarana Makmur Usada)',
    address: {
      line1: 'Jl. Esemka, Dusun II',
      village: 'Demangan',
      district: 'Sambi',
      city: 'Kabupaten Boyolali',
      province: 'Jawa Tengah',
      postal_code: '57376',
      plus_code: 'GP69+Q42',
    },
    warehouse: { code: 'GDG-SMU', name: 'Gudang SMU' },
    location: { code: 'RAK-SMU', name: 'Rak SMU' },
    counter: { code: 'KSR-SMU-01', name: 'Kasir SMU 1' },
    cashier: { username: 'kasir-smu', role: 'DEMO_KASIR', label: 'Kasir SMU' },
    // Sample stock: about half of Toko Pusat's quantity.
    quantity: (qty) => String(Math.max(1, Math.round(Number(qty) / 2))),
  },
];

async function createdThroughApproval(api, maker, approve, path, code, body, label) {
  const find = async () =>
    (await pages(api, maker(), path)).find((row) => row.code === code) ?? null;
  let row = await find();
  if (!row) {
    const request = await api.post(maker(), path, body, { key: stepKey('organization', label) });
    await approve(request.approval_request_id ?? request.id, `organization-${label}`);
    row = await find();
  }
  if (!row) throw new Error(`${code} belum aktif setelah disetujui`);
  return row;
}

export async function seedBranches(ctx, { catalog, accounts, onCredential }) {
  const { api, db, sql, maker, approve, company, env, security, log } = ctx;
  for (const spec of DEMO_BRANCHES) {
    const branch = await createdThroughApproval(
      api,
      maker,
      approve,
      '/api/v1/branches',
      spec.code,
      { code: spec.code, name: spec.name, address_json: spec.address },
      `branch-${spec.code}`,
    );
    const warehouse = await createdThroughApproval(
      api,
      maker,
      approve,
      '/api/v1/warehouses',
      spec.warehouse.code,
      {
        code: spec.warehouse.code,
        name: spec.warehouse.name,
        branch_id: branch.id,
        address_json: spec.address,
        allow_sales_issue: true,
      },
      `warehouse-${spec.warehouse.code}`,
    );

    // LOC-01 (was DEMO-B5): the warehouse's stock location through the stock-locations API.
    let location = (
      await pages(api, maker(), `/api/v1/stock-locations?warehouse_id=${warehouse.id}`, 'limit')
    ).find((row) => row.code === spec.location.code);
    if (!location)
      location = await api.post(
        maker(),
        '/api/v1/stock-locations',
        {
          warehouse_id: warehouse.id,
          code: spec.location.code,
          name: spec.location.name,
          sellable: true,
        },
        { key: stepKey('stock-location', spec.location.code) },
      );

    const counter = await createdThroughApproval(
      api,
      maker,
      approve,
      '/api/v1/counters',
      spec.counter.code,
      {
        code: spec.counter.code,
        name: spec.counter.name,
        branch_id: branch.id,
        default_warehouse_id: warehouse.id,
      },
      `counter-${spec.counter.code}`,
    );
    log(
      `cabang ${spec.code} (${spec.name}): gudang ${spec.warehouse.code}, loket ${spec.counter.code}`,
    );

    await ensureBranchCash(ctx, { branch: branch.id, counter, tag: [spec.code] });
    log(`cabang ${spec.code}: penomoran kas & struk, konteks kas Tunai (disetujui Pemeriksa)`);

    const opening = await ensureOpeningStock(
      { api, maker, approve },
      {
        warehouse: warehouse.id,
        location: location.id,
        skus: catalog.skus,
        reasonId: catalog.reasonId,
        tag: [spec.code],
        quantity: spec.quantity,
      },
    );
    log(`cabang ${spec.code}: stok awal ${opening.status}`);
  }

  // Branch cashiers last, once every branch exists: each one gets a DENY on every other branch.
  const userContext = {
    api,
    admin: accounts.admin(),
    db,
    sql,
    company,
    env,
    security,
    roles: accounts.roles,
    onCredential,
    credentials: accounts.credentials,
    log,
  };
  for (const spec of [
    ...DEMO_USERS.filter((user) => user.branch),
    ...DEMO_BRANCHES.map((branch) => ({ ...branch.cashier, branch: branch.code })),
  ]) {
    await ensureDemoUser(userContext, spec);
    log(`akun ${spec.username} hanya bisa bekerja di cabang ${spec.branch}`);
  }
}
