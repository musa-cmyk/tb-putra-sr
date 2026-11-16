// Stage B4 of the online demo seed: a second store (branch) with its own warehouse, stock location,
// cashier counter, cash numbering, opening stock and a cashier who may only work in that branch
// (Owner decision DEMO-ONLINE-5, 16 Nov 2026). The bootstrap admin keeps the whole company in view.
// Branch, warehouse and counter go through the F0-B organization creation requests; the product has
// no API yet to add a stock location to a new warehouse (finding DEMO-B5), so the seed inserts that
// one row in SQL with an audit entry, mirroring what the operations bootstrap does for Toko Pusat.
import { randomUUID } from 'node:crypto';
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

    // DEMO-B5: stock location for the new warehouse (SQL, audited, idempotent).
    const location = await db.transaction().execute(async (trx) => {
      const existing = (
        await sql`SELECT id FROM stock_locations WHERE company_id=${company}::uuid
          AND warehouse_id=${warehouse.id}::uuid AND code=${spec.location.code}`.execute(trx)
      ).rows[0];
      if (existing) return existing;
      const row = (
        await sql`INSERT INTO stock_locations(id,company_id,branch_id,warehouse_id,location_type,code,name,
            sellable,active,created_by,updated_by)
          VALUES (${randomUUID()}::uuid,${company}::uuid,${branch.id}::uuid,${warehouse.id}::uuid,'WAREHOUSE',
            ${spec.location.code},${spec.location.name},true,true,${env.adminUserId}::uuid,${env.adminUserId}::uuid)
          RETURNING id,code,name,warehouse_id`.execute(trx)
      ).rows[0];
      await security.appendAuditLog(trx, {
        companyId: company,
        actorUserId: env.adminUserId,
        actorType: 'USER',
        action: 'demo.stock_location.created',
        entityType: 'stock_location',
        entityId: row.id,
        requestId: randomUUID(),
        after: { ...row, seed: 'DEMO_ONLINE' },
      });
      return row;
    });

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
