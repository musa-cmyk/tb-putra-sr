import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type Route } from '@playwright/test';

const ids = {
  company: '82000000-0000-4000-8000-000000000001',
  transfer: '82000000-0000-4000-8000-000000000002',
  sourceWarehouse: '82000000-0000-4000-8000-000000000003',
  destinationWarehouse: '82000000-0000-4000-8000-000000000004',
  sourceBranch: '82000000-0000-4000-8000-000000000005',
  destinationBranch: '82000000-0000-4000-8000-000000000006',
  reason: '82000000-0000-4000-8000-000000000007',
  sku: '82000000-0000-4000-8000-000000000008',
  skuUnit: '82000000-0000-4000-8000-000000000009',
  sourceLocation: '82000000-0000-4000-8000-000000000010',
  destinationLocation: '82000000-0000-4000-8000-000000000011',
  line: '82000000-0000-4000-8000-000000000012',
  approval: '82000000-0000-4000-8000-000000000013',
  discrepancy: '82000000-0000-4000-8000-000000000014',
  posting: '82000000-0000-4000-8000-000000000015',
};

function envelope(data: unknown) {
  return {
    data,
    meta: {
      request_id: '82000000-0000-4000-8000-000000000099',
      server_time: '2026-09-27T09:00:00.000Z',
      next_cursor: null,
    },
  };
}

async function json(route: Route, data: unknown, status = 200) {
  await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });
}

function profile() {
  return {
    user: { id: ids.sku, username: 'transfer', account_status: 'ACTIVE', mfa_enabled: false },
    permissions: [
      'transfer.read',
      'transfer.create',
      'transfer.update',
      'transfer.request',
      'transfer.dispatch',
      'transfer.receive',
      'transfer.discrepancy.resolve',
      'transfer.complete',
      'transfer.cancel',
      'inventory.ledger.read',
    ],
    roles: [],
    effective_scopes: [{ scope_type: 'WAREHOUSE', scope_id: ids.sourceWarehouse, effect: 'ALLOW' }],
    session: {
      id: '82000000-0000-4000-8000-000000000020',
      version_no: 1,
      mfa_level: 'NONE',
      context: {
        company_id: ids.company,
        branch_id: null,
        warehouse_id: ids.sourceWarehouse,
        counter_id: null,
      },
    },
  };
}

function transfer() {
  return {
    id: ids.transfer,
    company_id: ids.company,
    document_no: 'TRF-2026-0099',
    source_branch_id: ids.sourceBranch,
    source_warehouse_id: ids.sourceWarehouse,
    destination_branch_id: ids.destinationBranch,
    destination_warehouse_id: ids.destinationWarehouse,
    reason_code_id: ids.reason,
    notes: 'Restock cabang',
    status: 'SHIPPED',
    approval_status: 'APPROVED',
    effective_workflow_status: 'SHIPPED',
    approval_request_id: ids.approval,
    version_no: 5,
    created_at: '2026-09-27T08:00:00.000Z',
    updated_at: '2026-09-27T09:00:00.000Z',
    lines: [
      {
        id: ids.line,
        company_id: ids.company,
        stock_transfer_id: ids.transfer,
        line_no: 1,
        sku_id: ids.sku,
        sku_unit_id: ids.skuUnit,
        source_stock_location_id: ids.sourceLocation,
        destination_stock_location_id: ids.destinationLocation,
        quantity: '10.1250',
        requested_qty_base: '10.1250',
        shipped_qty_base: '4.1250',
        received_qty_base: '0.0000',
        accounted_qty_base: '0.0000',
        remaining_to_ship_qty_base: '6.0000',
        remaining_in_transit_qty_base: '4.1250',
      },
    ],
  };
}

async function signIn(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Username').fill('transfer');
  await page.getByLabel('Kata sandi').fill('valid-password');
  await page.getByRole('button', { name: 'Masuk' }).click();
  await expect(page).toHaveURL(/\/select-context$/);
}

test('F2-A.7c3 warehouse transfer list/detail is accessible and responsive', async ({ page }) => {
  await page.route('**/api/v1/**', async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path === '/api/v1/auth/login') {
      return json(
        route,
        envelope({ access_token: 'transfer-token', expires_at: '2026-09-28T00:00:00Z' }),
      );
    }
    if (path === '/api/v1/me') return json(route, envelope(profile()));
    if (path === '/api/v1/me/contexts') {
      return json(
        route,
        envelope({ companies: [], branches: [], warehouses: [], counters: [], combinations: [] }),
      );
    }
    if (path === '/api/v1/stock-transfers') return json(route, envelope([transfer()]));
    if (path === `/api/v1/stock-transfers/${ids.transfer}/discrepancies`) {
      return json(
        route,
        envelope([
          {
            id: ids.discrepancy,
            stock_transfer_id: ids.transfer,
            stock_transfer_item_id: ids.line,
            category: 'SHORT_RECEIPT',
            quantity_base: '1.2500',
            reason_code_id: ids.reason,
            notes: 'Selisih tercatat',
            status: 'PENDING_APPROVAL',
            approval_request_id: ids.approval,
            version_no: 1,
          },
        ]),
      );
    }
    if (path === `/api/v1/stock-transfers/${ids.transfer}`) {
      return json(route, envelope(transfer()));
    }
    if (path === '/api/v1/inventory-reconciliation') {
      return json(
        route,
        envelope([
          {
            source_type: 'TRANSFER',
            source_id: ids.transfer,
            document_no: 'TRF-2026-0099',
            workflow_status: 'SHIPPED',
            source_warehouse_id: ids.sourceWarehouse,
            destination_warehouse_id: ids.destinationWarehouse,
            posting_ids: [ids.posting],
            posting_count: 1,
            ledger_count: 2,
            document_quantity: '4.1250',
            ledger_quantity: '4.1250',
            unresolved_discrepancy_count: 1,
            reconciliation_status: 'PENDING',
            updated_at: '2026-09-27T09:00:00.000Z',
          },
        ]),
      );
    }
    return json(route, { error: { code: 'NOT_MOCKED', message: path } }, 500);
  });

  await signIn(page);
  await Promise.all([
    page.waitForURL(/\/inventory\/transfers$/, { timeout: 15_000 }),
    page.getByRole('link', { name: 'Transfer gudang' }).click(),
  ]);
  await expect(page.getByRole('heading', { name: 'Transfer gudang', exact: true })).toBeVisible();
  await expect(page.getByText('TRF-2026-0099')).toBeVisible();
  await expect(page.getByText(/SEBAGIAN/)).toBeVisible();
  await Promise.all([
    page.waitForURL(new RegExp(`/inventory/transfers/${ids.transfer}$`), { timeout: 15_000 }),
    page.getByRole('link', { name: 'Lihat detail' }).click(),
  ]);
  await expect(page.getByText(/Dispatch sebagian telah terjadi/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Dispatch' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Terima barang' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Batalkan transfer' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Setujui|Tolak/ })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Buka persetujuan discrepancy' })).toBeVisible();

  const mobile = (page.viewportSize()?.width ?? 1024) <= 760;
  const visibleLines = mobile
    ? page.locator('.adjustment-line-cards')
    : page.locator('.adjustment-lines-table');
  await expect(visibleLines).toBeVisible();
  await expect(visibleLines.getByText('10.1250').first()).toBeVisible();
  await expect(visibleLines.getByText('4.1250').first()).toBeVisible();
  await expect(visibleLines.getByText('6.0000').first()).toBeVisible();
  const widths = await page.evaluate(() => ({
    viewport: document.documentElement.clientWidth,
    document: document.documentElement.scrollWidth,
  }));
  expect(widths.document).toBeLessThanOrEqual(widths.viewport);
  const violations = await new AxeBuilder({ page }).analyze();
  expect(violations.violations).toEqual([]);
});

test('F2-A closure dispatch, receiving workspace and discrepancy proposal preserve command contracts', async ({
  page,
}) => {
  let document = transfer();
  let discrepancy: null | {
    id: string;
    stock_transfer_id: string;
    stock_transfer_item_id: string;
    category: string;
    quantity_base: string;
    reason_code_id: string;
    notes: string;
    status: string;
    approval_request_id: string | null;
    version_no: number;
  } = null;
  const commands: string[] = [];
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/api/v1/auth/login')
      return json(
        route,
        envelope({ access_token: 'transfer-browser-fixture', expires_at: '2099-01-01T00:00:00Z' }),
      );
    if (path === '/api/v1/me') return json(route, envelope(profile()));
    if (path === '/api/v1/me/contexts')
      return json(
        route,
        envelope({ companies: [], branches: [], warehouses: [], counters: [], combinations: [] }),
      );
    if (path === '/api/v1/inventory-reconciliation') return json(route, envelope([]));
    if (path === '/api/v1/stock-transfers') return json(route, envelope([document]));
    if (request.method() === 'GET' && path.endsWith('/discrepancies'))
      return json(route, envelope(discrepancy ? [discrepancy] : []));
    if (request.method() === 'GET' && path === `/api/v1/stock-transfers/${ids.transfer}`)
      return json(route, envelope(document));
    if (request.method() === 'POST') {
      expect(request.headers()['idempotency-key']).toBeTruthy();
      expect(request.headers()['x-company-id']).toBe(ids.company);
      expect(request.headers()['authorization']).toBe('Bearer transfer-browser-fixture');
      const input = request.postDataJSON() as Record<string, unknown>;
      commands.push(path);
      if (path.endsWith('/dispatch')) {
        expect(input).toMatchObject({
          expected_version: 5,
          dispatch_id: expect.any(String),
          lines: [{ line_id: ids.line, quantity_base: '6.0000' }],
        });
        document = {
          ...document,
          status: 'IN_TRANSIT',
          effective_workflow_status: 'IN_TRANSIT',
          version_no: 6,
          lines: [
            {
              ...document.lines[0]!,
              shipped_qty_base: '10.1250',
              remaining_to_ship_qty_base: '0.0000',
              remaining_in_transit_qty_base: '10.1250',
            },
          ],
        };
        return json(route, envelope(document));
      }
      if (path.endsWith('/receipts')) {
        expect(input).toMatchObject({
          expected_version: 6,
          receipt_id: expect.any(String),
          lines: [
            {
              line_id: ids.line,
              accepted_qty_base: '9.0000',
              shortage_qty_base: '1.1250',
              reason_code_id: ids.reason,
            },
          ],
        });
        document = {
          ...document,
          status: 'PARTIAL_RECEIVED',
          effective_workflow_status: 'PARTIAL_RECEIVED',
          version_no: 7,
          lines: [
            {
              ...document.lines[0]!,
              received_qty_base: '9.0000',
              accounted_qty_base: '9.0000',
              remaining_in_transit_qty_base: '1.1250',
            },
          ],
        };
        discrepancy = {
          id: ids.discrepancy,
          stock_transfer_id: ids.transfer,
          stock_transfer_item_id: ids.line,
          category: 'SHORT_RECEIPT',
          quantity_base: '1.1250',
          reason_code_id: ids.reason,
          notes: 'Receipt evidence',
          status: 'OPEN',
          approval_request_id: null,
          version_no: 1,
        };
        return json(route, envelope(document));
      }
      if (path.endsWith('/resolution-requests') && discrepancy) {
        expect(input).toEqual({ expected_version: 1, resolution_code: 'CONFIRM_SHORTAGE' });
        discrepancy = {
          ...discrepancy,
          status: 'PENDING_APPROVAL',
          approval_request_id: ids.approval,
          version_no: 2,
        };
        return json(route, envelope(discrepancy));
      }
    }
    return json(route, { error: { code: 'NOT_MOCKED', message: path } }, 500);
  });
  await signIn(page);
  await page.getByRole('link', { name: 'Transfer gudang', exact: true }).click();
  await page.getByRole('link', { name: 'Lihat detail', exact: true }).click();
  await page.getByRole('button', { name: 'Dispatch', exact: true }).click();
  await page.getByLabel('Kuantitas dispatch').fill('6.0000');
  await page.getByRole('button', { name: 'Dispatch', exact: true }).click();
  await expect(page.getByText('Dispatch berhasil dicatat.')).toBeVisible();
  await page.getByRole('link', { name: 'Buka workspace penerimaan' }).click();
  await expect(page).toHaveURL(new RegExp(`/inventory/transfers/${ids.transfer}/receive$`));
  await page.getByLabel('Diterima baik').fill('9.0000');
  await page.getByLabel('Kurang', { exact: true }).fill('1.1250');
  await page.getByLabel('ID alasan selisih').fill(ids.reason);
  await page.getByRole('button', { name: 'Terima barang', exact: true }).click();
  await expect(page.getByText('Penerimaan berhasil dicatat.')).toBeVisible();
  await page.getByLabel('Kode resolusi').selectOption('CONFIRM_SHORTAGE');
  await page.getByRole('button', { name: 'Ajukan resolusi untuk approval' }).click();
  await expect(page.getByText(/Resolusi diajukan. Stok belum berubah/)).toBeVisible();
  await expect(page.getByRole('link', { name: 'Buka persetujuan discrepancy' })).toBeVisible();
  await expect(page.getByRole('button', { name: /Setujui|Tolak/ })).toHaveCount(0);
  expect(document.lines[0]!.remaining_in_transit_qty_base).toBe('1.1250');
  expect(commands).toEqual([
    `/api/v1/stock-transfers/${ids.transfer}/dispatch`,
    `/api/v1/stock-transfers/${ids.transfer}/receipts`,
    `/api/v1/stock-transfers/${ids.transfer}/discrepancies/${ids.discrepancy}/resolution-requests`,
  ]);
});

for (const viewportWidth of [1280, 820, 390]) {
  test(
    'Stitch TRF-01-06 workspaces preserve server gates at width ' + viewportWidth,
    async ({ page }, testInfo) => {
      test.setTimeout(60_000);
      let current = transfer();
      await page.route('**/api/v1/**', async (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path === '/api/v1/auth/login')
          return json(
            route,
            envelope({
              access_token: 'transfer-browser-fixture',
              expires_at: '2099-01-01T00:00:00Z',
            }),
          );
        if (path === '/api/v1/me') return json(route, envelope(profile()));
        if (path === '/api/v1/me/contexts')
          return json(
            route,
            envelope({
              companies: [],
              branches: [],
              warehouses: [],
              counters: [],
              combinations: [],
            }),
          );
        if (path === '/api/v1/stock-transfers') return json(route, envelope([current]));
        if (path.endsWith('/discrepancies') || path === '/api/v1/inventory-reconciliation')
          return json(route, envelope([]));
        if (path === '/api/v1/stock-transfers/' + ids.transfer)
          return json(route, envelope(current));
        return json(route, { error: { code: 'NOT_MOCKED', message: path } }, 500);
      });
      await signIn(page);
      await page.getByRole('link', { name: 'Transfer gudang', exact: true }).click();
      await expect(page).toHaveURL(/\/inventory\/transfers$/);
      const width = viewportWidth;
      {
        await page.setViewportSize({ width, height: 900 });
        if (!page.url().endsWith('/inventory/transfers'))
          await page.getByRole('link', { name: 'Kembali ke transfer gudang' }).click();
        await expect(
          page.getByRole('heading', { name: 'Transfer gudang', exact: true }),
        ).toBeVisible();
        await page.getByRole('button', { name: 'Buat draft transfer' }).click();
        await expect(page.getByLabel('Gudang sumber')).toBeVisible();
        await check('trf-01', width);
        await page.getByRole('link', { name: 'Lihat detail' }).click();
        // The list also contains this document number as an h2; wait for the detail route.
        await expect(page).toHaveURL(new RegExp('/inventory/transfers/' + ids.transfer + '$'));
        await expect(
          page.getByRole('heading', { name: current.document_no, exact: true, level: 1 }),
        ).toBeVisible();
        await check('trf-03', width);
        const nav = page.getByRole('navigation', { name: 'Workspace transfer' });
        await nav.getByRole('link', { name: 'Picking & dispatch' }).click();
        await expect(page).toHaveURL(/\/dispatch$/);
        await expect(page.getByLabel('Kuantitas dispatch')).toBeVisible();
        await check('trf-02', width);
        await nav.getByRole('link', { name: 'Receiving', exact: true }).click();
        await expect(page).toHaveURL(/\/receive$/);
        // SHIPPED is not final dispatch: direct receiving navigation must remain read-only.
        await expect(page.getByText(/Transfer belum dapat diterima/)).toBeVisible();
        await expect(page.getByLabel('Diterima baik')).toHaveCount(0);
        await check('trf-04-blocked', width);
        current = {
          ...current,
          status: 'IN_TRANSIT',
          effective_workflow_status: 'IN_TRANSIT',
          lines: [
            {
              ...current.lines[0]!,
              shipped_qty_base: '10.1250',
              remaining_to_ship_qty_base: '0.0000',
              remaining_in_transit_qty_base: '10.1250',
            },
          ],
        };
        await nav.getByRole('link', { name: 'Detail & timeline' }).click();
        await expect(page).toHaveURL(new RegExp('/' + ids.transfer + '$'));
        await nav.getByRole('link', { name: 'Receiving', exact: true }).click();
        await expect(page).toHaveURL(/\/receive$/);
        await expect(page.getByLabel('Diterima baik')).toBeVisible();
        await check('trf-04', width);
        await nav.getByRole('link', { name: 'Resolusi discrepancy' }).click();
        await expect(page).toHaveURL(/\/discrepancy$/);
        await page.getByRole('button', { name: 'Catat discrepancy' }).click();
        await expect(page.getByLabel('Kuantitas discrepancy')).toBeVisible();
        await check('trf-05', width);
        await nav.getByRole('link', { name: 'Completion & audit' }).click();
        await expect(page).toHaveURL(/\/complete$/);
        await expect(
          page.getByRole('heading', { name: 'Kesiapan completion dari data server' }),
        ).toBeVisible();
        await expect(page.getByRole('button', { name: 'Selesaikan transfer' })).toHaveCount(0);
        await check('trf-06-blocked', width);
        current = {
          ...current,
          status: 'COMPLETED',
          effective_workflow_status: 'COMPLETED',
          lines: [
            {
              ...current.lines[0]!,
              received_qty_base: '10.1250',
              accounted_qty_base: '10.1250',
              remaining_in_transit_qty_base: '0.0000',
            },
          ],
        };
        await nav.getByRole('link', { name: 'Detail & timeline' }).click();
        await expect(page).toHaveURL(new RegExp('/' + ids.transfer + '$'));
        await nav.getByRole('link', { name: 'Completion & audit' }).click();
        await expect(page).toHaveURL(/\/complete$/);
        await expect(page.getByText('Transfer selesai dan tidak dapat diubah.')).toBeVisible();
        await expect(
          page.getByRole('button', {
            name: /Dispatch|Terima barang|Selesaikan transfer|Catat discrepancy/,
          }),
        ).toHaveCount(0);
        await check('trf-06', width);
        current = transfer();
      }
      async function check(screen: string, width: number) {
        // Next streams route metadata separately from the visible workspace.
        await expect(page).toHaveTitle(/TB Putra SR/);
        const widths = await page.evaluate(() => ({
          viewport: document.documentElement.clientWidth,
          document: document.documentElement.scrollWidth,
        }));
        expect(widths.document).toBeLessThanOrEqual(widths.viewport);
        expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
        await page.screenshot({
          path: testInfo.outputPath(screen + '-' + width + '.png'),
          fullPage: true,
        });
      }
    },
  );
}
