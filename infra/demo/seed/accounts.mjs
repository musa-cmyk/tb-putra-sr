// Stage B1 of the online demo seed: demo roles, users and approval policies (DEMO-ONLINE-1).
// Roles, grants, user records, scopes and policies go through the canonical admin API (audited,
// idempotent). Only the password of a freshly created INVITED demo user is set in SQL, because the
// product has no "set password" flow yet (finding DEMO-B1: INVITED users cannot activate).
import { randomBytes, randomUUID } from 'node:crypto';
import { stepKey } from './http.mjs';

const READ_MASTER = [
  'master.product.read',
  'master.sku.read',
  'master.sku_unit.read',
  'master.unit.read',
  'master.category.read',
  'master.brand.read',
  'master.price_list.read',
  'master.customer.read',
  'master.customer_type.read',
  'master.payment_method.read',
  'master.bank.read',
];

export const DEMO_ROLES = {
  DEMO_KASIR: {
    name: 'Kasir (demo)',
    permissions: [
      ...READ_MASTER,
      // ZONE-01: pick the delivery zone at the counter.
      'master.delivery_zone.read',
      'master.customer.create',
      'sales.order.create',
      'sales.order.read',
      'sales.order.update',
      'sales.order.confirm',
      'sales.order.cancel',
      'sales.order.post',
      // PRINT-01: cashier prints and reprints receipts (every copy is recorded).
      'sales.invoice.print',
      // DLV-02b: the cashier cuts the surat jalan right after posting a delivery sale.
      'delivery.order.read',
      'delivery.order.create',
      // DLV-02c: print the surat jalan (A5); every copy is recorded.
      'delivery.order.print',
      // VOID-01: cashier requests a same-day void; the Pemeriksa approves (never self-approval).
      'sales.order.void',
      // CRD-01b: cashier asks for a credit exception; the Pemeriksa approves (never self-approval).
      'sales.order.credit_override',
      // RET-01..03: the cashier requests a customer return; the Pemeriksa approves it.
      'return.sales.create',
      'return.sales.read',
      // RET-04/05 (Owner 2026-12-03): the cashier may also receive and sort returned goods.
      'return.sales.receive',
      // RET-06 (Owner 2026-12-03): the cashier settles the return; cash comes from own drawer.
      'return.sales.settle',
      'payment.receipt.read',
      'payment.receipt.create',
      // DEP-01 (Owner 2026-12-06): deposit top-ups at the counter.
      'finance.deposit.read',
      'finance.deposit.topup',
      // DEP-02: pay invoices with deposit money.
      'finance.deposit.apply',
      // DEP-03: request and pay deposit withdrawals (approved by the Pemeriksa).
      'finance.deposit.withdraw',
      'payment.receipt.post',
      'payment.receipt.cancel',
      'cash.session.open',
      'cash.session.read',
      'cash.session.close',
      'cash.count.create',
      'inventory.balance.read',
      'inventory.reservation.read',
      'finance.receivable.read',
      'approval.request.read',
    ],
  },
  DEMO_PEMERIKSA: {
    name: 'Pemeriksa / persetujuan (demo)',
    permissions: [
      ...READ_MASTER,
      // ZONE-01: the Pemeriksa may save a delivery fee below the zone fee.
      'master.delivery_zone.read',
      'sales.delivery_fee.below_zone',
      'master.supplier.read',
      'approval.request.read',
      'approval.action.create',
      // DEMO-PUB-1: reads the website settings it is asked to approve.
      'public.site.read',
      'audit.read',
      'sales.order.read',
      'sales.order.approve',
      'sales.price.below_minimum.approve',
      'return.sales.read',
      'payment.receipt.read',
      'cash.session.read',
      'purchase.order.read',
      'purchase.order.approve',
      'purchase.receipt.read',
      'payable.invoice.read',
      'inventory.balance.read',
      'inventory.ledger.read',
      'inventory.adjustment.read',
      'inventory.opname.read',
      'inventory.opname.review',
      'inventory.reservation.read',
      'transfer.read',
      'finance.receivable.read',
      'admin.reason_code.read',
      'admin.counter.read',
      'admin.branch.read',
      'admin.warehouse.read',
      'report.read',
      // COST-01: modal (HPP), laba kotor dan margin di laporan penjualan.
      'report.margin.read',
      'reconciliation.read',
      'finance.deposit.read',
      // IMP-01: the Pemeriksa checks and approves a legacy-data import (never the uploader).
      'migration.read',
      'migration.approve',
    ],
  },
  DEMO_GUDANG: {
    name: 'Gudang & pembelian (demo)',
    permissions: [
      ...READ_MASTER,
      'admin.stock_location.read',
      // RET-04/05: the warehouse receives returned goods and sorts them sellable / damaged.
      'return.sales.read',
      'return.sales.receive',
      'master.product.create',
      'master.product.update',
      'master.sku.create',
      'master.sku.update',
      'master.sku_unit.create',
      'master.sku_unit.update',
      'master.unit.create',
      'master.unit.update',
      'master.category.create',
      'master.category.update',
      'master.brand.create',
      'master.brand.update',
      'master.sku_receipt_policy.create',
      'master.sku_receipt_policy.read',
      'master.sku_receipt_policy.update',
      'master.supplier.create',
      'master.supplier.read',
      'master.supplier.update',
      'master.supplier_contact.create',
      'master.supplier_contact.read',
      'master.supplier_contact.update',
      'inventory.balance.read',
      'inventory.ledger.read',
      'inventory.reservation.read',
      'inventory.adjustment.create',
      'inventory.adjustment.read',
      'inventory.adjustment.post',
      'inventory.opname.create',
      'inventory.opname.count',
      'inventory.opname.read',
      'inventory.opname.post',
      'transfer.create',
      'transfer.read',
      'transfer.update',
      'transfer.request',
      'transfer.dispatch',
      'transfer.receive',
      'transfer.complete',
      'transfer.cancel',
      'transfer.discrepancy.resolve',
      // DLV-02b: surat jalan (create from a posted delivery sale, cancel before dispatch).
      'delivery.order.read',
      'delivery.order.create',
      'delivery.order.update',
      // DLV-05/06/07: assign the driver, mark ready to load, dispatch (stock leaves to in-transit).
      'delivery.assign',
      'delivery.prepare',
      'delivery.dispatch',
      // DLV-09: proof of delivery (recipient + server time + 1 photo).
      'delivery.complete',
      // DLV-08/10/11: record a failed trip, receive the rest back, close the surat jalan.
      'delivery.attempt.create',
      'delivery.return',
      'delivery.close',
      'delivery.order.print',
      'purchase.order.create',
      'purchase.order.read',
      'purchase.order.update',
      'purchase.order.submit',
      'purchase.order.send',
      'purchase.order.close',
      'purchase.order.cancel',
      'purchase.receipt.create',
      'purchase.receipt.read',
      'purchase.receipt.post',
      'purchase.receipt.non_po',
      'purchase.receipt.over_receive',
      'purchase.receipt.reverse',
      'payable.invoice.create',
      'payable.invoice.read',
      'payable.invoice.post',
      // AP-03 (Owner 2026-12-04): returns to the supplier from a posted receipt.
      'purchase.return.read',
      'purchase.return.create',
      'purchase.return.dispatch',
      'approval.request.read',
      'admin.reason_code.read',
    ],
  },
  // Given to the bootstrap admin (Owner). OWNER-DIRECT-01 (Owner 2026-12-26): the Owner puts own
  // changes into effect with a written reason; everybody else still needs the Pemeriksa.
  DEMO_PEMILIK: {
    name: 'Pemilik: pengaturan (demo)',
    permissions: [
      ...READ_MASTER,
      'approval.owner.direct',
      // ZONE-01: the Owner sets delivery fee zones.
      'master.delivery_zone.read',
      'master.delivery_zone.manage',
      // FEE-01: the Owner sets the return restocking fee.
      'master.return_fee.manage',
      // IMG-01: Gudang & Admin may set product photos (Owner decision 2026-11-17).
      'master.product.update',
      // SETUP-02: the store creates its own payment methods.
      'master.payment_method.create',
      'master.price_list.create',
      'master.price_list.update',
      'master.customer.create',
      'master.customer.update',
      // IMP-01: the Owner uploads, checks and saves legacy data from the store's CSV templates.
      'master.customer_address.create',
      'migration.read',
      'migration.manage',
      'migration.validate',
      'migration.commit',
      'reconciliation.run',
      'master.customer_type.create',
      'master.customer_type.update',
      'master.supplier.read',
      // IMP-06: saving imported suppliers (pemasok.csv) goes through the supplier master service.
      'master.supplier.create',
      'master.payment_method.update',
      'pricing.manual_limit.manage',
      'sales.runtime.configure',
      'sales.reservation.configure',
      // DLV-05: the Owner records employees (drivers) the warehouse can assign.
      'admin.employee.read',
      'admin.employee.create',
      'sales.order.read',
      'payment.receipt.read',
      'cash.session.read',
      'purchase.order.read',
      'purchase.receipt.read',
      'payable.invoice.read',
      'inventory.balance.read',
      'inventory.ledger.read',
      'inventory.adjustment.read',
      'inventory.opname.read',
      'transfer.read',
      'finance.receivable.read',
      'admin.reason_code.create',
      'admin.reason_code.read',
      'admin.document_sequence.create',
      'admin.counter.create',
      'admin.counter.read',
      'admin.counter.update',
      'admin.branch.create',
      'admin.branch.read',
      'admin.branch.update',
      'admin.warehouse.create',
      'admin.warehouse.read',
      'admin.warehouse.update',
      'admin.stock_location.read',
      'admin.stock_location.create',
      'admin.stock_location.update',
      'admin.stock_location.deactivate',
      'inventory.reservation.read',
      'delivery.order.read',
      'approval.request.read',
      'audit.read',
      'report.read',
      // COST-01: modal (HPP), laba kotor dan margin di laporan penjualan.
      'report.margin.read',
      'report.generate',
      'reconciliation.read',
      // RFD-01 (Owner 2026-11-26): the Owner/Finance records approved transfer refunds.
      'return.sales.read',
      'return.sales.refund_transfer',
      // AP-02 (Owner 2026-12-04): the Owner/Finance pays suppliers.
      'payable.payment.read',
      'payable.payment.create',
      'payable.payment.post',
      // DEMO-PUB-1 (Owner 2026-12-09): the Owner chooses what the public catalog shows. Publishing
      // the site still needs the independent Pemeriksa through F0-B.
      'public.site.read',
      'public.site.preview',
      'public.site.publish',
      'public.product.read',
      'public.product.preview',
      'public.product.publish',
      'public.sku.publish',
      'public.branch.read',
      'public.branch.preview',
      'public.branch.publish',
    ],
  },
};

// `branch`: the account may only work in that branch (BRANCH scope); without it the whole company.
export const DEMO_USERS = [
  { username: 'kasir', role: 'DEMO_KASIR', label: 'Kasir', branch: 'PST' },
  { username: 'pemeriksa', role: 'DEMO_PEMERIKSA', label: 'Pemeriksa' },
  { username: 'gudang', role: 'DEMO_GUDANG', label: 'Gudang' },
];

// Every maker-checker action that exists in the product gets one company-wide policy whose single
// step needs the Pemeriksa role (no self-approval).
export const DEMO_POLICIES = [
  ['cash', 'cash.session.close_variance'],
  ['sales', 'sales.runtime.activate'],
  ['sales', 'sales.runtime.deactivate'],
  ['sales', 'sales.order.approve'],
  ['sales', 'sales.manual_price.apply'],
  ['sales', 'sales.reservation_policy.activate'],
  ['sales', 'sales.reservation_policy.deactivate'],
  ['sales', 'sales.order.void'],
  ['sales', 'sales.order.credit_override'],
  // RET-03 (Owner 2026-11-26): every sales return is approved by the Pemeriksa.
  ['sales', 'return.sales.create'],
  // RFD-01: a transfer refund (invoice paid by transfer/QRIS) is approved by the Pemeriksa.
  ['sales', 'return.sales.refund_transfer'],
  // AP-01: a supplier invoice that does not match its PO/goods receipt is approved by the Pemeriksa.
  ['purchasing', 'payable.invoice.post'],
  // AP-03 (Owner 2026-12-05): every purchase return is approved by the Pemeriksa.
  ['purchasing', 'purchase.return.create'],
  // DEP-03 (Owner 2026-12-06): every deposit withdrawal is approved by the Pemeriksa.
  ['finance', 'finance.deposit.withdraw'],
  ['pricing', 'pricing.manual_limit.activate'],
  ['pricing', 'pricing.manual_limit.deactivate'],
  ['master', 'master.price_list.activate_item'],
  ['master', 'master.sku_unit.create_alternate'],
  ['master', 'master.sku_unit.supersede'],
  ['master', 'master.sku_unit.deactivate'],
  ['master.payment_method', 'master.payment_method.update'],
  ['admin.document_sequence', 'admin.document_sequence.create'],
  ['admin.reason_code', 'admin.reason_code.create'],
  ['admin.counter', 'admin.counter.create'],
  ['admin.branch', 'admin.branch.create'],
  ['admin.warehouse', 'admin.warehouse.create'],
  ['inventory', 'inventory.adjustment.post'],
  ['inventory', 'inventory.opname.post'],
  ['inventory', 'inventory.transfer.approve'],
  ['inventory', 'inventory.transfer.discrepancy.resolve'],
  ['purchasing', 'purchase.order.approve'],
  ['purchasing', 'purchase.receipt.non_po'],
  ['purchasing', 'purchase.receipt.over_receive'],
  ['purchasing', 'purchase.receipt.reverse'],
  ['migration', 'migration.batch.approve'],
  // IMP-01: every legacy-data import from a template is approved by the Pemeriksa.
  ['migration', 'migration.template.approve'],
];

// DEMO-PUB-1: the first publication of the public website cannot go through F0-B (the request
// needs an existing publication, version >= 1) while an active policy blocks the direct command, so
// with these policies the Owner could never publish. The demo leaves publishing to the Owner's
// direct, audited command and retires the policies an earlier seed run created.
export const RETIRED_DEMO_POLICIES = [
  ['public', 'public.site.publish'],
  ['public', 'public.site.unpublish'],
];

export async function listAll(api, token, path) {
  const rows = [];
  let cursor = null;
  for (let page = 0; page < 50; page += 1) {
    const separator = path.includes('?') ? '&' : '?';
    const body = await api.page(
      token,
      `${path}${separator}limit=100${cursor ? `&cursor=${cursor}` : ''}`,
    );
    rows.push(...(body?.data ?? []));
    cursor = body?.meta?.next_cursor ?? null;
    if (!cursor) break;
  }
  return rows;
}

const password = () => randomBytes(12).toString('base64url');

/**
 * DEMO-ACCOUNT-01 (Owner 2026-12-23): one password the Owner chooses for every demo account except
 * the bootstrap admin, so a reseed never changes it. Comes from the secret env file only.
 */
export function fixedDemoPassword(env) {
  const value = env.DEMO_ACCOUNT_PASSWORD;
  if (value === undefined || value === '') return null;
  if (value !== value.trim() || value.length < 12 || value.length > 128)
    throw new Error('DEMO_ACCOUNT_PASSWORD harus 12-128 karakter, tanpa spasi di awal/akhir');
  if (value === env.BOOTSTRAP_ADMIN_PASSWORD)
    throw new Error('DEMO_ACCOUNT_PASSWORD tidak boleh sama dengan password admin');
  return value;
}

/**
 * F0-A only lets an admin grant permissions it already holds. The bootstrap admin holds IAM rights
 * only, so the seed gives it a temporary audited role holding exactly the demo permissions, runs,
 * and ends that assignment again (also on failure). Same pattern as the local UAT authority tool.
 */
export async function withSeedAuthority({ db, sql, company, adminUserId, security, log }, run) {
  const codes = [...new Set(Object.values(DEMO_ROLES).flatMap((role) => role.permissions))].sort();
  const roleCode = 'DEMO_SEED_AUTHORITY';
  const requestId = randomUUID();
  await db.transaction().execute(async (trx) => {
    let role = (
      await sql`SELECT id FROM roles WHERE company_id=${company}::uuid AND code=${roleCode}`.execute(
        trx,
      )
    ).rows[0];
    if (!role) {
      role = { id: randomUUID() };
      await sql`INSERT INTO roles(id,company_id,code,name,system_role,created_by,updated_by)
        VALUES (${role.id}::uuid,${company}::uuid,${roleCode},'Otoritas sementara penyiapan demo',false,
          ${adminUserId}::uuid,${adminUserId}::uuid)`.execute(trx);
    }
    await sql`DELETE FROM role_permissions WHERE company_id=${company}::uuid AND role_id=${role.id}::uuid`.execute(
      trx,
    );
    const inserted =
      await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
      SELECT ${company}::uuid,${role.id}::uuid,id,'ALLOW',${adminUserId}::uuid FROM permissions
      WHERE code=ANY(${codes}::text[])`.execute(trx);
    if (Number(inserted.numAffectedRows ?? 0) !== codes.length)
      throw new Error('izin otoritas sementara tidak lengkap di katalog');
    await sql`UPDATE user_roles SET effective_to=statement_timestamp()
      WHERE company_id=${company}::uuid AND user_id=${adminUserId}::uuid AND role_id=${role.id}::uuid
        AND (effective_to IS NULL OR effective_to>statement_timestamp())`.execute(trx);
    await sql`INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by)
      VALUES (${company}::uuid,${adminUserId}::uuid,${role.id}::uuid,statement_timestamp(),${adminUserId}::uuid)`.execute(
      trx,
    );
    await security.appendAuditLog(trx, {
      companyId: company,
      actorUserId: adminUserId,
      actorType: 'USER',
      action: 'demo.seed_authority.granted',
      entityType: 'role',
      entityId: role.id,
      requestId,
      after: { role_code: roleCode, permissions: codes, seed: 'DEMO_ONLINE' },
    });
    log.role = role.id;
  });
  log('otoritas sementara penyiapan diberikan ke admin');
  try {
    return await run();
  } finally {
    await db.transaction().execute(async (trx) => {
      await sql`UPDATE user_roles SET effective_to=statement_timestamp()
        WHERE company_id=${company}::uuid AND user_id=${adminUserId}::uuid AND role_id=${log.role}::uuid
          AND (effective_to IS NULL OR effective_to>statement_timestamp())`.execute(trx);
      await security.appendAuditLog(trx, {
        companyId: company,
        actorUserId: adminUserId,
        actorType: 'USER',
        action: 'demo.seed_authority.ended',
        entityType: 'role',
        entityId: log.role,
        requestId,
        after: { role_code: roleCode, seed: 'DEMO_ONLINE' },
      });
    });
    log('otoritas sementara penyiapan diakhiri');
  }
}

const scopeOf = (row) =>
  `${row.scope_type}:${String(row.scope_id).toLowerCase()}:${row.effect ?? 'ALLOW'}`;

/**
 * Creates (or keeps) one demo account: activates it with a one-time password when it has none,
 * gives it its place and its role.
 *
 * Place: the whole company, or — with `spec.branch` — the company with an explicit DENY on every
 * other branch (F0-A: DENY wins). A BRANCH-only ALLOW is not enough today: endpoints marked
 * `RequireCompanyContext` (cash sessions, payments, inventory, approvals, …) demand an ALLOW on the
 * company itself (finding DEMO-B6). USER scopes outside the wanted set are revoked.
 */
export async function ensureDemoUser(ctx, spec) {
  const { api, admin, db, sql, company, env, security, roles, onCredential, credentials, log } =
    ctx;
  const wantedScopes = [{ scope_type: 'COMPANY', scope_id: company, effect: 'ALLOW' }];
  if (spec.branch) {
    const branches = (
      await sql`SELECT id, code FROM branches WHERE company_id=${company}::uuid
        AND active AND deleted_at IS NULL ORDER BY code`.execute(db)
    ).rows;
    if (!branches.some((b) => b.code === spec.branch))
      throw new Error(`cabang ${spec.branch} untuk ${spec.username} tidak ditemukan`);
    for (const other of branches.filter((b) => b.code !== spec.branch))
      wantedScopes.push({ scope_type: 'BRANCH', scope_id: other.id, effect: 'DENY' });
  }
  const users = await listAll(api, admin, '/api/v1/users');
  let user = users.find((row) => row.username === spec.username);
  if (!user) {
    user = await api.post(
      admin,
      '/api/v1/users',
      { username: spec.username },
      { key: stepKey('user', spec.username) },
    );
    log(`pengguna dibuat: ${spec.username}`);
  }
  const fixed = fixedDemoPassword(env);
  const row = (
    await sql`SELECT account_status, password_hash, password_hash IS NULL AS no_password FROM users
      WHERE company_id=${company}::uuid AND id=${user.id}::uuid`.execute(db)
  ).rows[0];
  // With a fixed password an account is only touched when its password differs from it.
  const reset =
    row && !row.no_password && fixed
      ? !(await security.verifyPassword(row.password_hash, fixed, {
          [env.PASSWORD_PEPPER_ID]: env.PASSWORD_PEPPER,
        }))
      : env.DEMO_RESET_PASSWORDS === '1';
  if (row && (row.no_password || reset)) {
    const secret = fixed ?? password();
    const hash = await security.hashPassword(secret, env.PASSWORD_PEPPER, env.PASSWORD_PEPPER_ID);
    await db.transaction().execute(async (trx) => {
      const updated = await sql`UPDATE users SET password_hash=${hash},account_status='ACTIVE',
          password_change_required=false,
          version_no=version_no+1,updated_at=clock_timestamp(),updated_by=${env.adminUserId}::uuid
        WHERE company_id=${company}::uuid AND id=${user.id}::uuid
          AND (password_hash IS NULL OR ${reset})`.execute(trx);
      if (Number(updated.numAffectedRows ?? 0) !== 1)
        throw new Error(`aktivasi ${spec.username} gagal`);
      await security.appendAuditLog(trx, {
        companyId: company,
        actorUserId: env.adminUserId,
        actorType: 'USER',
        action: reset ? 'demo.user.password_reset' : 'demo.user.activated',
        entityType: 'user',
        entityId: user.id,
        requestId: randomUUID(),
        after: { username: spec.username, account_status: 'ACTIVE', seed: 'DEMO_ONLINE' },
      });
    });
    const credential = { username: spec.username, label: spec.label, password: secret };
    credentials.push(credential);
    onCredential(credential);
  }

  const wanted = new Set(wantedScopes.map(scopeOf));
  const scopes = ((await api.get(admin, `/api/v1/users/${user.id}/scopes`)) ?? []).filter(
    (s) => s.source === 'USER',
  );
  const have = new Set(scopes.map(scopeOf));
  // Keys include the current scope set: after a revoke, re-adding the same scope is a new request
  // and must not replay the earlier one.
  const state = [...have].sort().join('|');
  for (const scope of wantedScopes.filter((w) => !have.has(scopeOf(w)))) {
    const key = stepKey('user-scope', spec.username, scopeOf(scope), state);
    await api.post(admin, `/api/v1/users/${user.id}/scopes`, scope, { key });
    if (scope.effect === 'DENY') log(`${spec.username}: tidak boleh di cabang lain (DENY)`);
  }
  for (const extra of scopes.filter((s) => s.scope_key && !wanted.has(scopeOf(s)))) {
    await api.delete(admin, `/api/v1/users/${user.id}/scopes/${extra.scope_key}`, {
      key: stepKey('user-scope-revoke', spec.username, extra.scope_key, state),
    });
    log(`${spec.username}: akses ${extra.scope_type} ${extra.effect} lama dicabut`);
  }
  const roleId = roles.get(spec.role).id;
  const current = await api.get(admin, `/api/v1/users/${user.id}/roles`);
  if (!(current ?? []).some((r) => r.role_id === roleId && !r.effective_to))
    await api.post(
      admin,
      `/api/v1/users/${user.id}/roles`,
      { role_id: roleId, effective_from: new Date(Date.now() - 60_000).toISOString() },
      { key: stepKey('user-role', spec.username, spec.role) },
    );
  return user;
}

export async function seedAccounts({
  api,
  db,
  sql,
  admin: token,
  relogin,
  company,
  log,
  security,
  env,
  onCredential,
}) {
  let admin = token;
  const catalog = new Map(
    (await listAll(api, admin, '/api/v1/permissions')).map((row) => [row.code, row.id]),
  );
  const roles = new Map((await listAll(api, admin, '/api/v1/roles')).map((r) => [r.code, r]));
  for (const [code, spec] of Object.entries(DEMO_ROLES)) {
    let role = roles.get(code);
    if (!role) {
      role = await api.post(
        admin,
        '/api/v1/roles',
        { code, name: spec.name },
        { key: stepKey('role', code) },
      );
      log(`peran dibuat: ${code}`);
    }
    const missing = spec.permissions.filter((permission) => !catalog.has(permission));
    if (missing.length) throw new Error(`izin tidak ada di katalog: ${missing.join(', ')}`);
    const detail = await api.get(admin, `/api/v1/roles/${role.id}`);
    const wanted = [...new Set(spec.permissions)].sort();
    const have = (detail.permissions ?? [])
      .filter((row) => row.effect === 'ALLOW')
      .map((row) => row.code)
      .sort();
    if (JSON.stringify(have) !== JSON.stringify(wanted)) {
      await api.put(
        admin,
        `/api/v1/roles/${role.id}/permissions`,
        {
          permissions: wanted.map((permission) => ({
            permission_id: catalog.get(permission),
            effect: 'ALLOW',
          })),
        },
        {
          key: stepKey('role-permissions', code, String(detail.version_no), ...wanted),
          version: detail.version_no,
        },
      );
      // Changing a role's permissions revokes its holders' sessions (F0-A); the admin holds
      // DEMO_PEMILIK, so the seed signs in again.
      if (code === 'DEMO_PEMILIK') admin = await relogin();
    }
    roles.set(code, { ...role, ...detail });
  }
  log(`izin peran diperbarui: ${Object.keys(DEMO_ROLES).join(', ')}`);

  const credentials = [];
  const since = new Date(Date.now() - 60_000).toISOString();
  const context = { api, db, sql, company, env, security, roles, onCredential, credentials, log };
  for (const spec of DEMO_USERS) await ensureDemoUser({ ...context, admin }, spec);
  // The Owner (bootstrap admin) keeps the whole company in view.
  const adminScopes = await api.get(admin, `/api/v1/users/${env.adminUserId}/scopes`);
  if (!(adminScopes ?? []).some((row) => row.scope_type === 'COMPANY' && row.effect === 'ALLOW'))
    await api.post(
      admin,
      `/api/v1/users/${env.adminUserId}/scopes`,
      { scope_type: 'COMPANY', scope_id: company, effect: 'ALLOW' },
      { key: stepKey('user-scope', 'admin') },
    );
  // Owner decision 2026-12-05 (no. 4): the Owner may also approve whatever the Pemeriksa approves
  // (price below minimum included), so the admin holds DEMO_PEMERIKSA next to DEMO_PEMILIK. F0-B
  // accepts the Owner's own request only through approval.owner.direct (OWNER-DIRECT-01).
  for (const code of ['DEMO_PEMILIK', 'DEMO_PEMERIKSA']) {
    const roleId = roles.get(code).id;
    const held = await api.get(admin, `/api/v1/users/${env.adminUserId}/roles`);
    if ((held ?? []).some((row) => row.role_id === roleId && !row.effective_to)) continue;
    await api.post(
      admin,
      `/api/v1/users/${env.adminUserId}/roles`,
      { role_id: roleId, effective_from: since },
      { key: stepKey('user-role', 'admin', code) },
    );
    // A role change revokes that user's sessions (F0-A); the seed's own admin session included.
    admin = await relogin();
  }
  log('akun demo siap: kasir, pemeriksa, gudang (+ peran pemilik dan pemeriksa untuk admin)');

  const policies = await listAll(api, admin, '/api/v1/approval-policies');
  const checker = roles.get('DEMO_PEMERIKSA').id;
  let created = 0;
  for (const [module, action] of DEMO_POLICIES) {
    let policy = policies.find(
      (p) => p.action_code === action && p.module === module && p.active !== false,
    );
    if (!policy) {
      policy = await api.post(
        admin,
        '/api/v1/approval-policies',
        {
          module,
          action_code: action,
          scope_type: 'COMPANY',
          scope_id: company,
          condition_json: {},
          effective_from: since,
        },
        { key: stepKey('policy', module, action) },
      );
      created += 1;
    }
    await ensurePolicyStep({ api, admin, policy, checker, module, action });
  }
  await retirePolicies({ api, admin, policies, log });
  log(
    `aturan persetujuan: ${DEMO_POLICIES.length} tindakan (${created} baru), pemeriksa = Pemeriksa`,
  );
  return { roles, credentials, token: admin };
}

/** Deactivates the active policies listed in RETIRED_DEMO_POLICIES; a rerun finds none. */
export async function retirePolicies({ api, admin, policies, log }) {
  let retired = 0;
  for (const [module, action] of RETIRED_DEMO_POLICIES)
    for (const policy of policies.filter(
      (p) => p.module === module && p.action_code === action && p.active !== false,
    )) {
      await api.post(
        admin,
        `/api/v1/approval-policies/${policy.id}/deactivate`,
        { expected_version: policy.version_no },
        { key: stepKey('policy-retire', policy.id, String(policy.version_no)) },
      );
      retired += 1;
    }
  if (retired)
    log(`aturan persetujuan dinonaktifkan: ${retired} (publikasi situs langsung Pemilik)`);
  return retired;
}

/**
 * Gives a demo approval policy its Pemeriksa step when it has no active step. The policy detail
 * carries no steps, so they are read from the steps list. A policy that already has an active step
 * (from an earlier run, or set up by the Owner) is left alone; one whose steps were all
 * deactivated gets the next free step number, never a duplicate (approval_policy_steps_order_uq).
 */
export async function ensurePolicyStep({ api, admin, policy, checker, module, action }) {
  const steps = (await api.get(admin, `/api/v1/approval-policies/${policy.id}/steps`)) ?? [];
  if (steps.some((step) => step.active !== false)) return false;
  const stepNo = Math.max(0, ...steps.map((step) => Number(step.step_no) || 0)) + 1;
  await api.post(
    admin,
    `/api/v1/approval-policies/${policy.id}/steps`,
    { step_no: stepNo, approver_role_id: checker, min_approvals: 1, allow_self_approval: false },
    { key: stepKey('policy-step', module, action, String(stepNo)) },
  );
  return true;
}

/**
 * The seed's own checker: an account that holds only the Pemeriksa role, gets a fresh random
 * password for this run (never shown or stored), and is LOCKED again when the seed ends.
 */
export async function withSeedChecker({ api, db, sql, admin, company, security, env, log }, run) {
  const username = 'seed-pemeriksa';
  const users = await listAll(api, admin(), '/api/v1/users');
  let user = users.find((row) => row.username === username);
  if (!user)
    user = await api.post(
      admin(),
      '/api/v1/users',
      { username },
      { key: stepKey('user', username) },
    );
  const roles = await listAll(api, admin(), '/api/v1/roles');
  const role = roles.find((row) => row.code === 'DEMO_PEMERIKSA');
  const scopes = await api.get(admin(), `/api/v1/users/${user.id}/scopes`);
  if (!(scopes ?? []).some((row) => row.scope_type === 'COMPANY' && row.effect === 'ALLOW'))
    await api.post(
      admin(),
      `/api/v1/users/${user.id}/scopes`,
      { scope_type: 'COMPANY', scope_id: company, effect: 'ALLOW' },
      { key: stepKey('user-scope', username) },
    );
  const current = await api.get(admin(), `/api/v1/users/${user.id}/roles`);
  if (!(current ?? []).some((row) => row.role_id === role.id && !row.effective_to))
    await api.post(
      admin(),
      `/api/v1/users/${user.id}/roles`,
      { role_id: role.id, effective_from: new Date(Date.now() - 60_000).toISOString() },
      { key: stepKey('user-role', username, 'DEMO_PEMERIKSA') },
    );
  const secret = randomBytes(24).toString('base64url');
  const hash = await security.hashPassword(secret, env.PASSWORD_PEPPER, env.PASSWORD_PEPPER_ID);
  const setStatus = (status, value) =>
    db.transaction().execute(async (trx) => {
      await sql`UPDATE users SET password_hash=${value},account_status=${status},version_no=version_no+1,
          updated_at=clock_timestamp(),updated_by=${env.adminUserId}::uuid
        WHERE company_id=${company}::uuid AND id=${user.id}::uuid`.execute(trx);
      await security.appendAuditLog(trx, {
        companyId: company,
        actorUserId: env.adminUserId,
        actorType: 'USER',
        action: status === 'ACTIVE' ? 'demo.seed_checker.unlocked' : 'demo.seed_checker.locked',
        entityType: 'user',
        entityId: user.id,
        requestId: randomUUID(),
        after: { username, account_status: status, seed: 'DEMO_ONLINE' },
      });
    });
  await setStatus('ACTIVE', hash);
  try {
    let token = await api.login(username, secret, username);
    log('pemeriksa penyiapan aktif sementara');
    return await run(
      () => token,
      async () => (token = await api.login(username, secret, username)),
    );
  } finally {
    await setStatus('LOCKED', null);
    log('pemeriksa penyiapan dikunci lagi');
  }
}
