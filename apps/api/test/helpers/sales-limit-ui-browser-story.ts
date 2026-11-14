import { join } from 'node:path';
import type { Browser, Page } from '@playwright/test';
import { expect as browserExpect } from '@playwright/test';
import { AxeBuilder } from '@axe-core/playwright';
import { expect } from 'vitest';
import { sql } from 'kysely';
import type { salesLimitUiFixture } from './sales-limit-ui.fixture.js';
type Fixture = Awaited<ReturnType<typeof salesLimitUiFixture>>;
type Proof = {
  cases: string[];
  screenshots: string[];
  axe: unknown[];
  requests?: { method: string; path: string; status: number }[];
  consoleErrors?: string[];
};
type Login = (page: Page, username: string) => Promise<void>;
type Args = {
  page: Page;
  browser: Browser;
  login: Login;
  origin: string;
  f: Fixture;
  output: string;
  proof: Proof;
  checkerName: string;
};
const path = '/master/pricing/manual-limits';
async function screenshot(page: Page, output: string, name: string, proof: Proof) {
  await page.screenshot({ path: join(output, name), fullPage: true });
  proof.screenshots.push(name);
}
async function accessibility(page: Page, name: string, proof: Proof) {
  const result = await new AxeBuilder({ page }).analyze();
  expect(result.violations).toEqual([]);
  proof.axe.push({ view: name, violations: result.violations });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
}

export async function verifyLimitUiFlow({
  page,
  browser,
  login,
  origin,
  f,
  output,
  proof,
  checkerName,
}: Args) {
  await login(page, f.manager.userId);
  await page.getByRole('link', { name: 'Batas potongan', exact: true }).click();
  await browserExpect(
    page.getByRole('heading', { name: 'Batas potongan', exact: true }),
  ).toBeVisible();
  await browserExpect(page.getByRole('link', { name: 'Harga draf', exact: true })).toHaveCount(0);
  for (const scope of ['COMPANY', 'ROLE', 'USER', 'BRANCH']) {
    await page.getByLabel('Jenis cakupan', { exact: true }).selectOption(scope);
    await browserExpect(page.locator('#limit-target option')).not.toHaveCount(1);
  }
  await browserExpect(
    page.getByLabel('Batas gabungan per baris (Rp)', { exact: true }),
  ).toHaveValue('');
  await page.getByRole('button', { name: 'Tinjau konfigurasi', exact: true }).click();
  await browserExpect(page.locator('.notice[role=alert]')).toContainText('Pilih target');
  await browserExpect(page.locator('#limit-target')).toHaveAttribute('aria-invalid', 'true');
  expect(
    (
      await sql<{
        n: string;
      }>`SELECT count(*)::text n FROM sales_manual_limits WHERE company_id=${f.company}`.execute(
        f.db,
      )
    ).rows[0]!.n,
  ).toBe('1');
  proof.cases.push(
    'Empat pilihan target dari API sah; nominal awal kosong dan validasi tidak membuat konfigurasi.',
  );
  const from = new Date(Date.now() + 90000).toISOString().slice(0, 19),
    reason = 'Batas gabungan sintetis browser';
  await page.getByLabel('Target pengaturan', { exact: true }).selectOption(f.branch);
  await page.getByLabel('Batas gabungan per baris (Rp)', { exact: true }).fill('3,00');
  await page.getByLabel('Mulai berlaku (waktu perangkat)', { exact: true }).fill(from);
  await page.getByLabel('Alasan pengaturan', { exact: true }).fill(reason);
  await page.getByRole('button', { name: 'Tinjau konfigurasi', exact: true }).click();
  await browserExpect(page.getByRole('region', { name: 'Periksa pengaturan baru' })).toBeVisible();
  const response = page.waitForResponse(
    (r) =>
      new URL(r.url()).pathname === '/api/v1/sales-manual-limits' &&
      r.request().method() === 'POST' &&
      r.status() === 201,
  );
  await page.getByRole('button', { name: 'Simpan belum aktif', exact: true }).click();
  const created = (await (await response).json()) as { data: { id: string; active: boolean } };
  expect(created.data.active).toBe(false);
  const card = () => page.getByRole('article').filter({ hasText: reason });
  await browserExpect(card()).toBeVisible();
  await browserExpect(card().getByText('Belum aktif', { exact: true })).toBeVisible();
  await accessibility(page, 'desktop-light-draft', proof);
  await screenshot(page, output, 'limit-ui-draft-desktop.png', proof);
  await card().getByRole('button', { name: 'Ajukan aktivasi', exact: true }).click();
  await page.getByLabel('Alasan pengajuan', { exact: true }).fill('Aktivasi konfigurasi sintetis');
  const request = page.waitForResponse(
    (r) =>
      new URL(r.url()).pathname ===
        `/api/v1/sales-manual-limits/${created.data.id}/approval-requests` && r.status() === 201,
  );
  await page.getByRole('button', { name: 'Kirim pengajuan', exact: true }).click();
  const pending = (await (await request).json()) as { data: { id: string } };
  await browserExpect(
    page.getByText(/Pengajuan tersimpan untuk pemeriksa independen/),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Tutup ringkasan', exact: true }).click();
  expect(
    (
      await sql<{
        active: boolean;
      }>`SELECT active FROM sales_manual_limits WHERE id=${created.data.id}`.execute(f.db)
    ).rows[0]!.active,
  ).toBe(false);
  proof.cases.push(
    'Simpan belum aktif dan pengajuan aktivasi memakai API/F0-B, tanpa aktivasi otomatis.',
  );
  const checkerContext = await browser.newContext({
      viewport: { width: 1280, height: 900 },
      timezoneId: 'UTC',
    }),
    checker = await checkerContext.newPage();
  await login(checker, checkerName);
  const approve = async (id: string) => {
    await checker.goto(origin + '/approvals/' + id);
    await checker.getByRole('button', { name: 'Setujui', exact: true }).click();
    await checker.getByRole('button', { name: 'Konfirmasi tindakan', exact: true }).click();
    await browserExpect(checker.getByText('Tindakan persetujuan berhasil dicatat.')).toBeVisible({
      timeout: 30000,
    });
  };
  await approve(pending.data.id);
  await browserExpect
    .poll(async () => (await f.resolveLimit()).allowance_amount, {
      timeout: 110000,
      intervals: [2000],
    })
    .toBe('3.00');
  await page.getByRole('button', { name: 'Muat ulang', exact: true }).click();
  await browserExpect(card().getByText('Sedang berlaku', { exact: true })).toBeVisible();
  const authority = await f.resolveLimit();
  expect(authority.configurations.map((row) => row.allowance_amount)).toContain('5.00');
  expect(authority.allowance_amount).toBe('3.00');
  proof.cases.push(
    'Checker independen mengaktifkan batas cabang; provider nyata memakai minimum 3.00 dari company 5.00 dan branch 3.00.',
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await accessibility(page, 'phone-light-active', proof);
  await screenshot(page, output, 'limit-ui-active-phone.png', proof);
  await page.getByLabel('Tema', { exact: true }).selectOption('dark');
  await accessibility(page, 'phone-dark-active', proof);
  await screenshot(page, output, 'limit-ui-active-dark.png', proof);
  await page.getByLabel('Bahasa', { exact: true }).selectOption('en-US');
  await browserExpect(
    page.getByRole('heading', { name: 'Discount limits', exact: true }),
  ).toBeVisible();
  await accessibility(page, 'phone-dark-english', proof);
  await screenshot(page, output, 'limit-ui-active-english.png', proof);
  await page.getByLabel('Language', { exact: true }).selectOption('id-ID');
  await page.getByLabel('Tema', { exact: true }).selectOption('light');
  await page.setViewportSize({ width: 1280, height: 900 });
  await card().getByRole('button', { name: 'Ajukan penonaktifan', exact: true }).click();
  await page
    .getByLabel('Alasan pengajuan', { exact: true })
    .fill('Penonaktifan konfigurasi sintetis');
  const deactivation = page.waitForResponse(
    (r) =>
      new URL(r.url()).pathname ===
        `/api/v1/sales-manual-limits/${created.data.id}/approval-requests` && r.status() === 201,
  );
  await page.getByRole('button', { name: 'Kirim pengajuan', exact: true }).click();
  const second = (await (await deactivation).json()) as { data: { id: string } };
  await approve(second.data.id);
  await page.getByRole('button', { name: 'Tutup ringkasan', exact: true }).click();
  await page.getByRole('button', { name: 'Muat ulang', exact: true }).click();
  await browserExpect(card().getByText('Dinonaktifkan', { exact: true })).toBeVisible();
  expect((await f.resolveLimit()).allowance_amount).toBe('5.00');
  const final = (
    await sql<{
      active: boolean;
      version_no: number;
    }>`SELECT active,version_no FROM sales_manual_limits WHERE id=${created.data.id}`.execute(f.db)
  ).rows[0];
  expect(final).toEqual({ active: false, version_no: 3 });
  await screenshot(page, output, 'limit-ui-deactivated-desktop.png', proof);
  proof.cases.push(
    'Penonaktifan lewat checker mempertahankan konfigurasi/histori, versi 3, dan provider kembali menghitung batas lain.',
  );
  await checkerContext.close();
}

export async function verifyLimitUiNegative({
  page,
  browser,
  login,
  origin,
  f,
  output,
  proof,
}: Args) {
  if (process.env.LOCAL024_LIMIT_UI_BROWSER_FOCUS !== 'forbidden') {
    await login(page, f.manager.userId);
    await page.goto(origin + path);
    await browserExpect(
      page.getByRole('heading', { name: 'Batas potongan', exact: true }),
    ).toBeVisible();
    if (process.env.LOCAL024_LIMIT_UI_BROWSER_FOCUS !== 'errors') {
      await page.setViewportSize({ width: 1024, height: 768 });
      await page.getByLabel('Jenis cakupan', { exact: true }).focus();
      await page.keyboard.press('ArrowDown');
      await browserExpect(page.getByLabel('Target pengaturan', { exact: true })).toBeEnabled();
      await page.keyboard.press('Tab');
      await browserExpect(
        page.getByLabel('Cari nama atau kode target', { exact: true }),
      ).toBeFocused();
      await page.keyboard.press('Tab');
      await browserExpect(
        page.getByRole('button', { name: 'Cari target', exact: true }),
      ).toBeFocused();
      await page.keyboard.press('Tab');
      await browserExpect(page.getByLabel('Target pengaturan', { exact: true })).toBeFocused();
      await accessibility(page, 'minimum-desktop-keyboard', proof);
      await screenshot(page, output, 'limit-ui-minimum-desktop.png', proof);
      await page.setViewportSize({ width: 360, height: 800 });
      await accessibility(page, 'minimum-phone', proof);
      await screenshot(page, output, 'limit-ui-minimum-phone.png', proof);
      proof.cases.push(
        'Desktop minimum 1024x768 dan ponsel 360px: keyboard, overflow dan aksesibilitas lulus.',
      );
    } else {
      await page.getByLabel('Jenis cakupan', { exact: true }).selectOption('COMPANY');
    }
    await page.getByLabel('Batas gabungan per baris (Rp)', { exact: true }).fill('2,00');
    await page.context().setOffline(true);
    await page.getByRole('button', { name: 'Muat ulang', exact: true }).click();
    await browserExpect(
      page.locator('.notice[role=alert]').filter({ hasText: 'Koneksi terputus' }).first(),
    ).toBeVisible();
    await browserExpect(
      page.getByLabel('Batas gabungan per baris (Rp)', { exact: true }),
    ).toHaveValue('2,00');
    await page.context().setOffline(false);
    await page.getByRole('button', { name: 'Muat ulang', exact: true }).click();
    await browserExpect(
      page.getByRole('heading', { name: 'Buat pengaturan batas', exact: true }),
    ).toBeVisible();
    proof.cases.push(
      'Offline memberi panduan dan reload kembali ke data server tanpa konfigurasi baru.',
    );
    await browserExpect(
      page.getByLabel('Batas gabungan per baris (Rp)', { exact: true }),
    ).toHaveValue('2,00');
    await sql`INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by) VALUES(${f.company},${f.manager.userId},'BRANCH',${f.limitBranch2},'DENY',${f.actor.userId})`.execute(
      f.db,
    );
    await page.getByLabel('Jenis cakupan', { exact: true }).selectOption('BRANCH');
    await page
      .getByLabel('Cari nama atau kode target', { exact: true })
      .fill('Cabang batas sintetis lain');
    const targetResponse = page.waitForResponse(
      (r) =>
        r.url().includes('/sales-manual-limit-targets') &&
        r.url().includes('search=Cabang') &&
        r.status() === 200,
    );
    await page.getByRole('button', { name: 'Cari target', exact: true }).click();
    await targetResponse;
    await browserExpect(
      page.locator(`#limit-target option[value="${f.limitBranch2}"]`),
    ).toHaveCount(0);
    proof.cases.push('DENY cabang pada server menyembunyikan target dari pencarian browser.');
    // Akun dibatasi hanya fixture; browser utama memperlihatkan pencabutan permission setelah layar terbuka.
    const count = (
      await sql<{
        n: string;
      }>`SELECT count(*)::text n FROM sales_manual_limits WHERE company_id=${f.company}`.execute(
        f.db,
      )
    ).rows[0]!.n;
    const role = await f.newDenyRole('pricing.manual_limit.manage');
    await sql`INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by) VALUES(${f.company},${f.manager.userId},${role},now()-interval '1 day',${f.actor.userId})`.execute(
      f.db,
    );
    await page.getByRole('button', { name: 'Muat ulang', exact: true }).click();
    await browserExpect(page.locator('.notice[role=alert]')).toContainText('tidak diizinkan');
    await browserExpect(
      page.getByRole('heading', { name: 'Buat pengaturan batas', exact: true }),
    ).toHaveCount(0);
    await screenshot(page, output, 'limit-ui-revoked-permission.png', proof);
    expect(
      (
        await sql<{
          n: string;
        }>`SELECT count(*)::text n FROM sales_manual_limits WHERE company_id=${f.company}`.execute(
          f.db,
        )
      ).rows[0]!.n,
    ).toBe(count);
    proof.cases.push(
      'DENY permission terkini menutup nominal dan form dari browser yang sebelumnya sudah terbuka.',
    );
  }
  const cashierContext = await browser.newContext({
      viewport: { width: 390, height: 844 },
      timezoneId: 'UTC',
    }),
    cashier = await cashierContext.newPage();
  cashier.on('pageerror', (error) => proof.consoleErrors?.push(error.message));
  cashier.on('response', (response) => {
    const pathname = new URL(response.url()).pathname;
    if (pathname.startsWith('/api/v1/'))
      proof.requests?.push({
        method: response.request().method(),
        path: pathname,
        status: response.status(),
      });
  });
  await login(cashier, f.cashier.userId);
  await cashier.goto(origin + path);
  await browserExpect(
    cashier.getByText('Tindakan tidak diizinkan dalam cakupan Anda.'),
  ).toBeVisible();
  await browserExpect(cashier.getByLabel('Jenis cakupan', { exact: true })).toHaveCount(0);
  await screenshot(cashier, output, 'limit-ui-cashier-forbidden.png', proof);
  await accessibility(cashier, 'cashier-forbidden', proof);
  if (process.env.LOCAL024_LIMIT_UI_BROWSER_FOCUS === 'forbidden')
    expect(proof.requests?.some((row) => row.path.startsWith('/api/v1/sales-manual-limit'))).toBe(
      false,
    );
  await cashierContext.close();
  proof.cases.push('Kasir override tidak dapat membuka pengelolaan batas melalui URL langsung.');
}
