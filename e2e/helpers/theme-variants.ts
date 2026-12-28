import { writeFile } from 'node:fs/promises';
import AxeBuilder from '@axe-core/playwright';
import { expect, type Page, type TestInfo } from '@playwright/test';
import { closePrimaryNav, openPrimaryNav } from './navigation';

export const themeIds = {
  company: '96000000-0000-4000-8000-000000000001',
  actor: '96000000-0000-4000-8000-000000000002',
  approval: '96000000-0000-4000-8000-000000000003',
  warehouse: '96000000-0000-4000-8000-000000000004',
  supplier: '96000000-0000-4000-8000-000000000005',
  product: '96000000-0000-4000-8000-000000000006',
};
const permissions = [
  'transfer.read',
  'transfer.create',
  'purchase.order.read',
  'purchase.order.create',
  'master.supplier.read',
  'master.product.read',
  'master.sku.read',
  'master.sku_unit.read',
  'approval.request.read',
  'approval.action.create',
  'admin.user.read',
  'admin.user.create',
  'admin.role.read',
  'admin.role.create',
  'admin.permission.read',
];
const context = {
  company_id: themeIds.company,
  branch_id: null,
  warehouse_id: null,
  counter_id: null,
};
const profile = {
  user: {
    id: themeIds.actor,
    username: 'Tema Data contoh',
    account_status: 'ACTIVE',
    mfa_enabled: false,
  },
  permissions,
  roles: [],
  effective_scopes: [{ scope_type: 'COMPANY', scope_id: themeIds.company, effect: 'ALLOW' }],
  session: { id: themeIds.actor, version_no: 1, mfa_level: 'NONE', context },
};
const approval = {
  id: themeIds.approval,
  document_no: 'APR-TEMA-DATA-CONTOH',
  status: 'PENDING',
  effective_status: 'PENDING',
  version_no: 7,
  maker: { id: themeIds.supplier, username: 'Pembuat Data contoh', full_name: null },
  requested_at: '2026-10-12T00:00:00Z',
  subject_type: 'test.safe_subject',
  subject_id: themeIds.product,
  subject_summary: { nama: 'Data contoh' },
  action_code: 'test.safe_subject.change',
  scope: { type: 'COMPANY', id: themeIds.company },
  current_step_no: 1,
  current_approver_role_id: themeIds.actor,
  step_started_at: '2026-10-12T00:00:00Z',
  sla_due_at: '2026-10-12T00:30:00Z',
  is_overdue: true,
  expires_at: '2099-01-01T00:00:00Z',
  is_expired: false,
  is_actionable: true,
  permitted_actions: ['RETURN', 'CANCEL'],
  approval_policy: {
    id: themeIds.actor,
    version_no: 4,
    module: 'test',
    action_code: 'test.safe_subject.change',
    scope_type: 'COMPANY',
    scope_id: themeIds.company,
    matched_conditions: {},
    effective_from: '2026-10-01T00:00:00Z',
    effective_to: null,
    expires_after_minutes: 1440,
  },
  steps: [
    {
      step_no: 1,
      approver_role_id: themeIds.actor,
      min_approvals: 1,
      allow_self_approval: false,
      sla_minutes: 30,
      approval_count: 0,
      is_complete: false,
      is_current: true,
    },
  ],
  proposed_change: { perubahan: 'Data contoh yang direduksi' },
  current_subject: { status: 'AKTIF' },
  action_history: [],
};

export async function themeVariantsFixture(page: Page, delayedPath: string) {
  let release = () => {};
  const held = new Promise<void>((done) => {
    release = done;
  });
  let mode: 'loading' | 'error' | 'ready' = 'loading';
  const commands: string[] = [],
    unexpected: string[] = [],
    reads: string[] = [];
  const responses = new Map<string, unknown>([
    ['/api/v1/me', profile],
    [
      '/api/v1/me/contexts',
      {
        companies: [{ id: themeIds.company, code: 'CONTOH', name: 'Data contoh' }],
        branches: [],
        warehouses: [{ id: themeIds.warehouse, name: 'Gudang Data contoh' }],
        counters: [],
        combinations: [context],
      },
    ],
    ['/api/v1/stock-transfers', []],
    ['/api/v1/purchase-orders', { items: [] }],
    [
      '/api/v1/master/suppliers',
      {
        items: [
          { id: themeIds.supplier, name: 'Pemasok Data contoh', active: true, version_no: 1 },
        ],
      },
    ],
    ['/api/v1/master/products', [{ id: themeIds.product, name: 'Produk Data contoh' }]],
    [
      '/api/v1/users',
      [
        {
          id: themeIds.actor,
          username: 'Tema Data contoh',
          email: 'tema@example.test',
          account_status: 'ACTIVE',
          active: true,
          version_no: 1,
        },
      ],
    ],
    ['/api/v1/roles', []],
    ['/api/v1/permissions', []],
    [`/api/v1/approval-requests/${themeIds.approval}`, approval],
    ['/api/v1/approval-requests', [approval]],
  ]);
  await page.route('**/api/**', async (route) => {
    const request = route.request(),
      path = new URL(request.url()).pathname;
    const respond = (data: unknown) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          data,
          meta: {
            request_id: themeIds.actor,
            server_time: '2026-10-12T00:00:00Z',
            next_cursor: null,
          },
        }),
      });
    if (['/api/v1/auth/login', '/api/v1/auth/refresh'].includes(path))
      return respond({
        access_token: 'theme-browser-fixture-only',
        expires_at: '2099-01-01T00:00:00Z',
      });
    if (request.method() !== 'GET') {
      commands.push(request.method() + ' ' + path);
      return route.fulfill({
        status: 503,
        json: {
          error: { code: 'TEST_COMMAND_BLOCKED', message: 'Command bisnis diblokir fixture tema.' },
        },
      });
    }
    reads.push(path);
    if (!responses.has(path)) {
      unexpected.push(path);
      return route.fulfill({
        status: 503,
        json: { error: { code: 'TEST_UNEXPECTED_READ', message: 'Baca di luar fixture tema.' } },
      });
    }
    if (path === delayedPath) {
      if (mode === 'loading') await held;
      if (mode === 'error')
        return route.fulfill({
          status: 503,
          json: { error: { code: 'INTERNAL_ERROR', message: 'Kegagalan baca Data contoh.' } },
        });
    }
    return respond(responses.get(path));
  });
  return {
    commands,
    unexpected,
    reads,
    failRead: () => {
      mode = 'error';
      release();
    },
    recoverRead: () => {
      mode = 'ready';
      release();
    },
    close: release,
  };
}

export async function openThemeWorkspace(page: Page, path: string) {
  // Tanpa cookie bisnis: login sintetis dan navigasi SPA memakai alur UI existing.
  // Pemulihan sesi dengan cookie kosong memang harus ditolak aplikasi.
  await page.goto('/login');
  await page.getByLabel('Username', { exact: true }).fill('Tema Data contoh');
  await page.getByLabel('Kata sandi', { exact: true }).fill('Data-contoh-browser-only');
  await page.getByRole('button', { name: 'Masuk', exact: true }).click();
  await expect(page).toHaveURL(/\/select-context$/);
  if (path.startsWith('/purchasing/')) {
    await openPrimaryNav(page);
    await page.locator('header a[href="/purchasing"]').click();
  } else if (path.startsWith('/approvals/')) {
    await openPrimaryNav(page);
    await page.locator('header a[href="/approvals"]').click();
    await expect(
      page.getByRole('link', { name: 'APR-TEMA-DATA-CONTOH', exact: true }),
    ).toBeVisible();
  } else {
    await openPrimaryNav(page);
  }
  await page.locator(`a[href="${path}"]`).first().click();
  await expect(page).toHaveURL(new RegExp(path + '$'));
}

async function setTheme(page: Page, theme: string) {
  if ((await page.locator('html').getAttribute('data-theme')) !== theme)
    await page.locator('#theme-switch').click();
}

export async function checkThemeState(
  page: Page,
  info: TestInfo,
  stage: string,
  theme: string,
  screenshot = false,
) {
  // The switch sits in the top bar, which the open menu covers on a phone.
  await setTheme(page, theme);
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  await expect(page.locator('#language-select')).toHaveValue('id-ID');
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
    ),
  ).toBe(true);
  // By keyboard, the way the focus ring is meant to be seen (a pointer press shows none).
  await page.locator('#language-select').focus();
  await page.keyboard.press('Tab');
  await expect(page.locator('#theme-switch')).toBeFocused();
  expect(
    await page
      .locator('#theme-switch')
      .evaluate((element) => getComputedStyle(element).outlineStyle),
  ).toBe('solid');
  const opened = await openPrimaryNav(page);
  const violations = (await new AxeBuilder({ page }).analyze()).violations;
  expect(violations).toEqual([]);
  if (screenshot)
    await page.screenshot({ path: info.outputPath(`theme-${stage}-${theme}.png`), fullPage: true });
  if (opened) await closePrimaryNav(page);
  return { stage, theme, width: page.viewportSize()?.width, axe_violations: violations.length };
}

export async function finishThemeCase(
  page: Page,
  info: TestInfo,
  fixture: Awaited<ReturnType<typeof themeVariantsFixture>>,
  proof: unknown[],
) {
  expect(fixture.commands).toEqual([]);
  expect(fixture.unexpected).toEqual([]);
  const palettes = [];
  for (const theme of ['light', 'dark']) {
    await page.emulateMedia({ media: 'screen' });
    await setTheme(page, theme);
    await openPrimaryNav(page);
    await page.emulateMedia({ media: 'print' });
    palettes.push(
      await page.getByRole('main').evaluate((element) => ({
        text: (element as HTMLElement).innerText,
        color: getComputedStyle(element).color,
        background: getComputedStyle(document.body).backgroundColor,
        scheme: getComputedStyle(document.documentElement).colorScheme,
      })),
    );
    await expect(page.locator('#theme-switch')).toBeHidden();
    await page.emulateMedia({ media: 'screen' });
    await closePrimaryNav(page);
  }
  expect(palettes[1]).toEqual(palettes[0]);
  await writeFile(
    info.outputPath('theme-variants-proof.json'),
    JSON.stringify(
      {
        result: 'PASS',
        classification: 'BROWSER-SYNTHETIC-NO-DATABASE',
        commands: fixture.commands,
        unexpected_reads: fixture.unexpected,
        stages: proof,
        print_palette_equal: true,
      },
      null,
      2,
    ),
  );
}
