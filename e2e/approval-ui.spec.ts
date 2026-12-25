import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type Route } from '@playwright/test';
import { openPrimaryLink } from './helpers/navigation';

const companyId = '50000000-0000-4000-8000-000000000001';
const approvalId = '50000000-0000-4000-8000-000000000002';
const checkerId = '50000000-0000-4000-8000-000000000003';
const roleId = '50000000-0000-4000-8000-000000000004';

function envelope(data: unknown, nextCursor: string | null = null) {
  return {
    data,
    meta: {
      request_id: '50000000-0000-4000-8000-000000000005',
      server_time: '2026-09-20T02:00:00.000Z',
      next_cursor: nextCursor,
    },
  };
}

async function json(route: Route, data: unknown, status = 200) {
  await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });
}

function profile(permissions: string[]) {
  return {
    user: { id: checkerId, username: 'checker', account_status: 'ACTIVE', mfa_enabled: false },
    permissions,
    roles: [{ id: roleId, code: 'APPROVER', name: 'Approver' }],
    effective_scopes: [{ scope_type: 'COMPANY', scope_id: companyId, effect: 'ALLOW' }],
    session: {
      id: '50000000-0000-4000-8000-000000000006',
      version_no: 1,
      mfa_level: 'NONE',
      context: { company_id: companyId, branch_id: null, warehouse_id: null, counter_id: null },
    },
  };
}

const listItem = {
  id: approvalId,
  document_no: 'APR-UI-0001',
  status: 'PENDING',
  effective_status: 'PENDING',
  version_no: 7,
  maker: {
    id: '50000000-0000-4000-8000-000000000007',
    username: 'maker',
    full_name: 'Staf Pembuat',
  },
  requested_at: '2026-09-20T00:00:00.000Z',
  subject_type: 'test.safe_subject',
  subject_id: '50000000-0000-4000-8000-000000000008',
  subject_summary: { nama: 'Perubahan Master Aman' },
  action_code: 'test.safe_subject.change',
  scope: { type: 'COMPANY', id: companyId },
  current_step_no: 1,
  current_approver_role_id: roleId,
  step_started_at: '2026-09-20T00:00:00.000Z',
  sla_due_at: '2026-09-20T00:30:00.000Z',
  is_overdue: true,
  expires_at: '2026-09-21T00:00:00.000Z',
  is_expired: false,
  is_actionable: true,
  permitted_actions: ['APPROVE', 'REJECT', 'RETURN', 'CANCEL'],
};

function detail(terminal = false) {
  return {
    ...listItem,
    ...(terminal
      ? {
          status: 'RETURNED',
          effective_status: 'RETURNED',
          version_no: 8,
          is_actionable: false,
          permitted_actions: [],
        }
      : {}),
    approval_policy: {
      id: '50000000-0000-4000-8000-000000000009',
      version_no: 4,
      module: 'test',
      action_code: 'test.safe_subject.change',
      scope_type: 'COMPANY',
      scope_id: companyId,
      matched_conditions: { kategori: 'aman' },
      effective_from: '2026-09-01T00:00:00.000Z',
      effective_to: null,
      expires_after_minutes: 1440,
    },
    steps: [
      {
        step_no: 1,
        approver_role_id: roleId,
        min_approvals: 1,
        allow_self_approval: false,
        sla_minutes: 30,
        approval_count: terminal ? 1 : 0,
        is_complete: terminal,
        is_current: !terminal,
      },
    ],
    proposed_change: { perubahan: 'Ringkasan perubahan yang sudah direduksi adapter' },
    current_subject: { status: 'AKTIF' },
    action_history: terminal
      ? [
          {
            id: '50000000-0000-4000-8000-000000000010',
            occurred_at: '2026-09-20T02:00:00.000Z',
            step_no: 1,
            actor: { id: checkerId, username: 'checker', full_name: null },
            actor_role: { id: roleId, code: 'APPROVER', name: 'Approver' },
            action: 'RETURN',
            comment: 'Perlu koreksi data.',
            scope: { type: 'COMPANY', id: companyId },
            request_version_before: 7,
            request_version_after: 8,
            correlation_id: '50000000-0000-4000-8000-000000000011',
          },
        ]
      : [],
  };
}

async function signIn(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Username').fill('checker');
  await page.getByLabel('Kata sandi').fill('valid-password');
  await page.getByRole('button', { name: 'Masuk' }).click();
  await expect(page).toHaveURL(/\/select-context$/);
}

async function expectNoDocumentOverflow(page: Page) {
  const widths = await page.evaluate(() => ({
    viewport: document.documentElement.clientWidth,
    document: document.documentElement.scrollWidth,
  }));
  expect(widths.document).toBeLessThanOrEqual(widths.viewport);
}

test('AC-APR-01-01/03/04/05/06 exercises inbox, safe detail, action, focus, and accessibility', async ({
  page,
}) => {
  let terminal = false;
  const listQueries: URL[] = [];
  const actionRequests: Array<{ body: unknown; idempotency: string | undefined }> = [];
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname === '/api/v1/auth/login') {
      await json(
        route,
        envelope({ access_token: 'approval-token', expires_at: '2026-09-20T03:00:00Z' }),
      );
    } else if (url.pathname === '/api/v1/me') {
      await json(route, envelope(profile(['approval.request.read', 'approval.action.create'])));
    } else if (url.pathname === '/api/v1/approval-requests') {
      listQueries.push(url);
      await json(route, envelope([listItem]));
    } else if (url.pathname === `/api/v1/approval-requests/${approvalId}/actions`) {
      actionRequests.push({
        body: request.postDataJSON() as unknown,
        idempotency: request.headers()['idempotency-key'],
      });
      terminal = true;
      await json(
        route,
        envelope({
          action: { id: 'action-id' },
          approval: { id: approvalId, status: 'RETURNED', version_no: 8 },
          subject: {},
          correlation_id: 'correlation-id',
        }),
        201,
      );
    } else if (url.pathname === `/api/v1/approval-requests/${approvalId}`) {
      await json(route, envelope(detail(terminal)));
    } else {
      await json(route, { error: { code: 'NOT_MOCKED', message: url.pathname } }, 500);
    }
  });

  await signIn(page);
  await openPrimaryLink(page, 'Persetujuan');
  await expect(page).toHaveURL(/\/approvals$/);
  await expect(page.getByRole('heading', { name: 'Kotak masuk persetujuan' })).toBeVisible();
  await expect(page.getByText('APR-UI-0001')).toBeVisible();
  await expect(page.getByText(/Melewati SLA/)).toBeVisible();
  await page.getByRole('button', { name: 'Diajukan oleh saya' }).click();
  await expect
    .poll(() => listQueries.at(-1)?.searchParams.get('visibility'))
    .toBe('REQUESTED_BY_ME');
  await page.getByText('Filter persetujuan').click();
  await page.getByText('Filter teknis').click();
  await page.getByLabel('Jenis subjek').fill('test.safe_subject');
  await page.getByRole('button', { name: 'Terapkan filter' }).click();
  await expect
    .poll(() => listQueries.at(-1)?.searchParams.get('subject_type'))
    .toBe('test.safe_subject');

  await page.getByRole('link', { name: 'APR-UI-0001' }).click();
  await expect(page).toHaveURL(new RegExp(`/approvals/${approvalId}$`));
  await expect(page.getByText('Ringkasan perubahan yang sudah direduksi adapter')).toBeVisible();
  await expect(page.getByText('proposed_payload_json')).toHaveCount(0);
  await page.getByRole('button', { name: 'Kembalikan untuk revisi' }).click();
  const comment = page.getByLabel('Komentar keputusan');
  await expect(comment).toBeFocused();
  await page.getByRole('button', { name: 'Konfirmasi tindakan' }).click();
  await expect(page.getByText('Komentar wajib diisi untuk tindakan ini.')).toBeVisible();
  await comment.fill('Perlu koreksi data.');
  await page.getByRole('button', { name: 'Konfirmasi tindakan' }).click();

  const success = page.getByText('Tindakan persetujuan berhasil dicatat.');
  await expect(success).toBeVisible();
  await expect(success.locator('..')).toBeFocused();
  expect(actionRequests).toHaveLength(1);
  expect(actionRequests[0]?.body).toMatchObject({ action: 'RETURN', expected_version: 7 });
  expect(actionRequests[0]?.idempotency).toBeTruthy();
  await expect(page.getByText('Dikembalikan')).toBeVisible();
  await expect(page.getByText('Perlu koreksi data.')).toBeVisible();
  await expectNoDocumentOverflow(page);
  const violations = await new AxeBuilder({ page }).analyze();
  expect(violations.violations).toEqual([]);
});

test('AC-APR-01-02 hides approval data and actions when the server denies visibility', async ({
  page,
}) => {
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/api/v1/auth/login') {
      await json(
        route,
        envelope({ access_token: 'read-denied-token', expires_at: '2026-09-20T03:00:00Z' }),
      );
    } else if (path === '/api/v1/me') {
      await json(route, envelope(profile(['approval.request.read'])));
    } else if (path === '/api/v1/approval-requests') {
      await json(
        route,
        {
          error: { code: 'SCOPE_FORBIDDEN', message: 'denied' },
          meta: { request_id: 'denied-request' },
        },
        403,
      );
    } else {
      await json(route, { error: { code: 'FORBIDDEN', message: 'denied' } }, 403);
    }
  });
  await signIn(page);
  await openPrimaryLink(page, 'Persetujuan');
  await expect(page).toHaveURL(/\/approvals$/);
  await expect(page.getByRole('alert').filter({ hasText: 'tidak diizinkan' })).toContainText(
    'Anda tidak diizinkan melihat permintaan persetujuan ini.',
  );
  await expect(page.getByText('APR-UI-0001')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Setujui' })).toHaveCount(0);
  await expectNoDocumentOverflow(page);
  const violations = await new AxeBuilder({ page }).analyze();
  expect(violations.violations).toEqual([]);
});

test('AC-APR-01-05 reloads current approval data after a version conflict', async ({ page }) => {
  let detailReads = 0;
  let actionAttempts = 0;
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/api/v1/auth/login') {
      await json(
        route,
        envelope({ access_token: 'conflict-token', expires_at: '2026-09-20T03:00:00Z' }),
      );
    } else if (path === '/api/v1/me') {
      await json(route, envelope(profile(['approval.request.read', 'approval.action.create'])));
    } else if (path === '/api/v1/approval-requests') {
      await json(route, envelope([listItem]));
    } else if (path === `/api/v1/approval-requests/${approvalId}/actions`) {
      actionAttempts += 1;
      await json(
        route,
        {
          error: { code: 'VERSION_CONFLICT', message: 'stale approval version' },
          meta: { request_id: 'conflict-request' },
        },
        409,
      );
    } else if (path === `/api/v1/approval-requests/${approvalId}`) {
      detailReads += 1;
      await json(route, envelope({ ...detail(), version_no: detailReads > 1 ? 8 : 7 }));
    } else {
      await json(route, { error: { code: 'NOT_MOCKED', message: path } }, 500);
    }
  });

  await signIn(page);
  await openPrimaryLink(page, 'Persetujuan');
  await page.getByRole('link', { name: 'APR-UI-0001' }).click();
  await page.getByRole('button', { name: 'Setujui' }).click();
  await page.getByRole('button', { name: 'Konfirmasi tindakan' }).click();

  await expect(page.getByText(/VERSION_CONFLICT/)).toBeVisible();
  await expect(page.getByText(/v8/).first()).toBeVisible();
  expect(actionAttempts).toBe(1);
  expect(detailReads).toBeGreaterThanOrEqual(2);
  await expectNoDocumentOverflow(page);
  const violations = await new AxeBuilder({ page }).analyze();
  expect(violations.violations).toEqual([]);
});

test('AC-APR-01-04 renders an expired request as redacted and non-actionable', async ({ page }) => {
  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/v1/auth/login') {
      await json(
        route,
        envelope({ access_token: 'expired-token', expires_at: '2026-09-20T03:00:00Z' }),
      );
    } else if (path === '/api/v1/me') {
      await json(route, envelope(profile(['approval.request.read', 'approval.action.create'])));
    } else if (path === '/api/v1/approval-requests') {
      await json(route, envelope([listItem]));
    } else if (path === `/api/v1/approval-requests/${approvalId}`) {
      await json(
        route,
        envelope({
          ...detail(),
          status: 'EXPIRED',
          effective_status: 'EXPIRED',
          is_expired: true,
          is_actionable: false,
          permitted_actions: [],
          expires_at: '2026-09-20T01:00:00.000Z',
        }),
      );
    } else {
      await json(route, { error: { code: 'NOT_MOCKED', message: path } }, 500);
    }
  });

  await signIn(page);
  await openPrimaryLink(page, 'Persetujuan');
  await page.getByRole('link', { name: 'APR-UI-0001' }).click();
  await expect(
    page.getByText('Permintaan telah kedaluwarsa dan tidak dapat ditindak.'),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Setujui' })).toHaveCount(0);
  await expect(page.getByText('proposed_payload_json')).toHaveCount(0);
  await expectNoDocumentOverflow(page);
  const violations = await new AxeBuilder({ page }).analyze();
  expect(violations.violations).toEqual([]);
});
