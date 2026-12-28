import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type Route } from '@playwright/test';
import { openPrimaryLink } from './helpers/navigation';

const companyId = '30000000-0000-4000-8000-000000000001';
const ownerId = '30000000-0000-4000-8000-000000000002';
const clerkId = '30000000-0000-4000-8000-000000000003';
const systemRoleId = '30000000-0000-4000-8000-000000000004';
const cashierRoleId = '30000000-0000-4000-8000-000000000005';
const permissionReadId = '30000000-0000-4000-8000-000000000006';
const permissionAssignId = '30000000-0000-4000-8000-000000000007';
const allowedBranchId = '30000000-0000-4000-8000-000000000008';
const allowedWarehouseId = '30000000-0000-4000-8000-000000000009';
const allowedCounterId = '30000000-0000-4000-8000-000000000010';

function envelope(data: unknown) {
  return {
    data,
    meta: { request_id: 'e2e-f0a-closeout', server_time: '2026-09-13T12:00:00.000Z' },
  };
}

async function json(route: Route, data: unknown, status = 200) {
  await route.fulfill({
    status,
    contentType: 'application/json',
    body: JSON.stringify(data),
  });
}

function profile(permissions: string[], token: string) {
  return {
    user: { id: ownerId, username: 'owner', account_status: 'ACTIVE', mfa_enabled: false },
    permissions,
    roles: [{ id: systemRoleId, code: 'SYSTEM_ADMIN', name: 'System Administrator' }],
    effective_scopes: [{ scope_type: 'COMPANY', scope_id: companyId, effect: 'ALLOW' }],
    session: {
      id: '30000000-0000-4000-8000-000000000011',
      version_no: token === 'context-token' ? 2 : 1,
      mfa_level: 'NONE',
      context: {
        company_id: companyId,
        branch_id: token === 'context-token' ? allowedBranchId : null,
        warehouse_id: token === 'context-token' ? allowedWarehouseId : null,
        counter_id: token === 'context-token' ? allowedCounterId : null,
      },
    },
  };
}

async function signIn(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Username').fill('owner');
  await page.getByLabel('Kata sandi').fill('test-password');
  await page.getByRole('button', { name: 'Masuk' }).click();
  await expect(page).toHaveURL(/\/select-context$/);
}

async function expectNoDocumentOverflow(page: Page) {
  const widths = await page.evaluate(() => ({
    viewport: document.documentElement.clientWidth,
    document: document.documentElement.scrollWidth,
    body: document.body.scrollWidth,
  }));
  expect(widths.document).toBeLessThanOrEqual(widths.viewport);
  expect(widths.body).toBeLessThanOrEqual(widths.viewport);
}

test('AC-CTX-01-01/06 exercises allowed context selection, recovery, keyboard, and mobile layout', async ({
  page,
}) => {
  let contextAttempts = 0;
  const permissions = ['admin.user.read'];
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/api/v1/auth/login') {
      await json(
        route,
        envelope({ access_token: 'login-token', expires_at: '2026-09-13T13:00:00Z' }),
      );
      return;
    }
    if (path === '/api/v1/me') {
      const token = request.headers().authorization?.replace('Bearer ', '') ?? '';
      await json(route, envelope(profile(permissions, token)));
      return;
    }
    if (path === '/api/v1/me/contexts') {
      await json(
        route,
        envelope({
          companies: [{ id: companyId, code: 'TBPSR', name: 'TB Putra SR' }],
          branches: [{ id: allowedBranchId, code: 'B1', name: 'Cabang Utama' }],
          warehouses: [{ id: allowedWarehouseId, code: 'W1', name: 'Gudang Utama' }],
          counters: [{ id: allowedCounterId, code: 'C1', name: 'Counter Utama' }],
          combinations: [
            { company_id: companyId, branch_id: null, warehouse_id: null, counter_id: null },
            {
              company_id: companyId,
              branch_id: allowedBranchId,
              warehouse_id: allowedWarehouseId,
              counter_id: allowedCounterId,
            },
          ],
        }),
      );
      return;
    }
    if (path === '/api/v1/me/context' && request.method() === 'POST') {
      contextAttempts += 1;
      if (contextAttempts === 1) {
        await json(
          route,
          {
            error: { code: 'VERSION_CONFLICT', message: 'Context changed; review and retry.' },
            meta: { request_id: 'context-conflict' },
          },
          409,
        );
      } else {
        await json(
          route,
          envelope({ access_token: 'context-token', expires_at: '2026-09-13T13:00:00Z' }),
        );
      }
      return;
    }
    await json(route, { error: { code: 'NOT_MOCKED', message: path } }, 500);
  });

  await signIn(page);
  await expect(page.getByRole('heading', { name: 'Pilih konteks operasional' })).toBeVisible();
  await expect(page.getByText('Cabang Utama')).toBeVisible();
  await expect(page.getByText('Gudang Utama')).toBeVisible();
  await expect(page.getByText('Cabang Terlarang')).toHaveCount(0);

  const contextChoices = page.getByRole('radio');
  await contextChoices.first().focus();
  await page.keyboard.press('ArrowDown');
  await expect(contextChoices.nth(1)).toBeChecked();
  await page.getByRole('button', { name: 'Lanjutkan' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Context changed' })).toContainText(
    'Context changed; review and retry.',
  );
  await expect(contextChoices.nth(1)).toBeChecked();
  await page.getByRole('button', { name: 'Lanjutkan' }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByLabel('Konteks', { exact: true })).toContainText(
    'Cabang Utama, Counter Utama',
  );
  await expectNoDocumentOverflow(page);
  const violations = await new AxeBuilder({ page }).analyze();
  expect(violations.violations).toEqual([]);
});

test('AC-ADM-01-01/06 exercises authorized access, semantic controls, audit, impact, and recovery', async ({
  page,
}) => {
  const permissions = [
    'admin.user.read',
    'admin.user.create',
    'admin.user.deactivate',
    'admin.role.read',
    'admin.role.create',
    'admin.permission.read',
    'admin.user_role.read',
    'admin.user_role.assign',
    'admin.user_role.revoke',
    'admin.user_scope.read',
    'admin.user_scope.assign',
    'admin.user_scope.revoke',
    'admin.role_permission.manage',
    'audit.read',
  ];
  let permissionSaveAttempts = 0;
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    if (path === '/api/v1/auth/login') {
      await json(
        route,
        envelope({ access_token: 'admin-token', expires_at: '2026-09-13T13:00:00Z' }),
      );
    } else if (path === '/api/v1/me') {
      await json(route, envelope(profile(permissions, 'admin-token')));
    } else if (path === '/api/v1/me/contexts') {
      await json(
        route,
        envelope({ companies: [], branches: [], warehouses: [], counters: [], combinations: [] }),
      );
    } else if (path === '/api/v1/users' && request.method() === 'GET') {
      await json(
        route,
        envelope([
          {
            id: ownerId,
            username: 'owner',
            email: 'owner@example.test',
            account_status: 'ACTIVE',
            active: true,
            version_no: 1,
          },
          {
            id: clerkId,
            username: 'clerk',
            email: 'clerk@example.test',
            account_status: 'ACTIVE',
            active: true,
            version_no: 3,
          },
        ]),
      );
    } else if (path === `/api/v1/users/${clerkId}` && request.method() === 'GET') {
      // ADM-01 detail is read fresh from the canonical user resource.
      await json(
        route,
        envelope({
          id: clerkId,
          username: 'clerk',
          email: 'clerk@example.test',
          account_status: 'ACTIVE',
          active: true,
          version_no: 3,
        }),
      );
    } else if (path === '/api/v1/roles' && request.method() === 'GET') {
      await json(
        route,
        envelope([
          {
            id: systemRoleId,
            code: 'SYSTEM_ADMIN',
            name: 'System Administrator',
            active: true,
            system_role: true,
            version_no: 1,
          },
          {
            id: cashierRoleId,
            code: 'CASHIER',
            name: 'Cashier',
            active: true,
            system_role: false,
            version_no: 4,
          },
        ]),
      );
    } else if (path === '/api/v1/permissions') {
      await json(
        route,
        envelope([
          {
            id: permissionReadId,
            code: 'admin.user.read',
            module: 'admin.user',
            description: 'Read users',
            sensitive: false,
          },
          {
            id: permissionAssignId,
            code: 'admin.user_role.assign',
            module: 'admin.user_role',
            description: 'Assign user roles',
            sensitive: true,
          },
        ]),
      );
    } else if (path === `/api/v1/users/${clerkId}/roles` && request.method() === 'GET') {
      await json(
        route,
        envelope([
          {
            role_id: cashierRoleId,
            code: 'CASHIER',
            name: 'Cashier',
            active_now: false,
            effective_from: '2026-09-14T01:00:00.000Z',
            effective_to: null,
          },
        ]),
      );
    } else if (path === `/api/v1/users/${clerkId}/scopes` && request.method() === 'GET') {
      await json(
        route,
        envelope([
          {
            scope_key: 'allow-company',
            scope_type: 'COMPANY',
            scope_id: companyId,
            effect: 'ALLOW',
            source: 'USER',
          },
          { scope_type: 'WAREHOUSE', scope_id: allowedWarehouseId, effect: 'DENY', source: 'ROLE' },
        ]),
      );
    } else if (path === '/api/v1/audit-logs') {
      await json(
        route,
        envelope([
          {
            id: '30000000-0000-4000-8000-000000000012',
            occurred_at: '2026-09-13T12:00:00.000Z',
            action: 'iam.user_scope.assigned',
            actor_type: 'USER',
            actor_user_id: ownerId,
            request_id: 'audit-request',
          },
        ]),
      );
    } else if (path === `/api/v1/roles/${cashierRoleId}` && request.method() === 'GET') {
      await json(
        route,
        envelope({
          id: cashierRoleId,
          code: 'CASHIER',
          name: 'Cashier',
          active: true,
          system_role: false,
          version_no: 4,
          permissions: [
            { permission_id: permissionReadId, code: 'admin.user.read', effect: 'ALLOW' },
          ],
        }),
      );
    } else if (
      path === `/api/v1/roles/${cashierRoleId}/permissions` &&
      request.method() === 'PUT'
    ) {
      permissionSaveAttempts += 1;
      if (permissionSaveAttempts === 1) {
        await json(
          route,
          {
            error: { code: 'VERSION_CONFLICT', message: 'Role changed; review and retry.' },
            meta: { request_id: 'role-conflict' },
          },
          409,
        );
      } else {
        await json(route, envelope({ role_id: cashierRoleId, version_no: 5, permissions: [] }));
      }
    } else if (path === `/api/v1/users/${clerkId}/roles` && request.method() === 'POST') {
      await json(route, envelope({ user_id: clerkId, role_id: cashierRoleId }));
    } else {
      await json(route, { error: { code: 'NOT_MOCKED', message: path } }, 500);
    }
  });

  await signIn(page);
  await openPrimaryLink(page, 'Akses');
  await expect(
    page.getByRole('heading', { name: 'Pengguna, peran, izin, dan wilayah akses' }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Lihat akses' }).nth(1).click();
  await expect(page.getByRole('heading', { name: 'Pratinjau akses efektif' })).toBeVisible();
  await expect(
    page.getByRole('definition').filter({ hasText: 'clerk@example.test' }),
  ).toBeVisible();
  await expect(page.getByText(/CASHIER|Cashier/).first()).toBeVisible();
  await expect(page.getByText(/ALLOW COMPANY/)).toBeVisible();
  await expect(page.getByText(/DENY WAREHOUSE/)).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Riwayat audit' })).toBeVisible();
  await expect(page.getByText('iam.user_scope.assigned')).toBeVisible();
  await expect(page.getByText(/semua sesinya dikeluarkan/)).toBeVisible();

  await page.getByLabel('Peran', { exact: true }).selectOption(cashierRoleId);
  await page.getByLabel('Berlaku mulai').fill('2026-09-14T08:00');
  await page.getByRole('button', { name: 'Tetapkan peran terjadwal' }).click();
  await expect(page.getByText('Perubahan tersimpan dan dicatat dalam audit.')).toBeVisible();

  await page.getByLabel('Pohon izin peran').selectOption(cashierRoleId);
  const allowRead = page.getByRole('checkbox', { name: 'ALLOW' }).first();
  const denyRead = page.getByRole('checkbox', { name: 'DENY' }).first();
  await expect(allowRead).toBeChecked();
  await denyRead.check();
  await expect(allowRead).not.toBeChecked();
  await page.getByRole('button', { name: 'Simpan seluruh set izin' }).click();
  // The UI shows its own localized conflict text (not the raw server message) plus the code.
  await expect(
    page.getByRole('alert').filter({ hasText: 'Data atau versi akses berubah' }),
  ).toContainText('VERSION_CONFLICT');
  await expect(denyRead).toBeChecked();
  await page.getByRole('button', { name: 'Simpan seluruh set izin' }).click();
  await expect(page.getByText('Perubahan tersimpan dan dicatat dalam audit.')).toBeVisible();

  await expectNoDocumentOverflow(page);
  const violations = await new AxeBuilder({ page }).analyze();
  expect(violations.violations).toEqual([]);
});

test('AC-ADM-01-02 hides unauthorized actions and direct API mutation fails closed', async ({
  page,
}) => {
  let writeAttempts = 0;
  let unauthorizedReads = 0;
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/api/v1/auth/login') {
      await json(
        route,
        envelope({ access_token: 'read-only-token', expires_at: '2026-09-13T13:00:00Z' }),
      );
    } else if (path === '/api/v1/me') {
      await json(route, envelope(profile(['admin.user.read'], 'read-only-token')));
    } else if (path === '/api/v1/me/contexts') {
      await json(
        route,
        envelope({ companies: [], branches: [], warehouses: [], counters: [], combinations: [] }),
      );
    } else if (path === '/api/v1/users' && request.method() === 'GET') {
      await json(
        route,
        envelope([
          {
            id: ownerId,
            username: 'owner',
            email: null,
            account_status: 'ACTIVE',
            active: true,
            version_no: 1,
          },
        ]),
      );
    } else {
      if (request.method() === 'GET') unauthorizedReads += 1;
      else writeAttempts += 1;
      await json(
        route,
        {
          error: { code: 'FORBIDDEN', message: 'Permission denied.' },
          meta: { request_id: 'denied-request' },
        },
        403,
      );
    }
  });

  await signIn(page);
  await openPrimaryLink(page, 'Akses');
  await expect(
    page.getByRole('heading', { name: 'Pengguna, peran, izin, dan wilayah akses' }),
  ).toBeVisible();
  await expect(page.getByText('Undang pengguna')).toHaveCount(0);
  await expect(page.getByText('Buat peran')).toHaveCount(0);
  await expect(page.getByText('Katalog izin')).toHaveCount(0);
  await expect(page.getByLabel('Pohon izin peran')).toHaveCount(0);
  await expect(page.getByText('Riwayat audit')).toHaveCount(0);
  expect(unauthorizedReads).toBe(0);
  expect(writeAttempts).toBe(0);

  const response = await page.evaluate(
    async ({ company }) => {
      const result = await fetch('/api/v1/roles', {
        headers: { Authorization: 'Bearer read-only-token', 'X-Company-Id': company },
      });
      return { status: result.status, text: await result.text() };
    },
    { company: companyId },
  );
  expect(response.status).toBe(403);
  expect(response.text).toContain('"code":"FORBIDDEN"');
  expect(writeAttempts).toBe(0);
});
