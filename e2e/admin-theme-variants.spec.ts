import { expect, test } from '@playwright/test';
import {
  checkThemeState,
  finishThemeCase,
  openThemeWorkspace,
  themeIds,
  themeVariantsFixture,
} from './helpers/theme-variants';

test('PRD-ADM-008 tema formulir transfer: loading/error/validasi lokal tanpa command', async ({
  page,
}, info) => {
  const f = await themeVariantsFixture(page, '/api/v1/stock-transfers'),
    proof = [];
  try {
    await openThemeWorkspace(page, '/inventory/transfers');
    await expect(
      page
        .getByRole('main')
        .getByRole('status')
        .filter({ hasText: /^Memuat transfer gudang/ }),
    ).toBeVisible();
    for (const theme of ['light', 'dark'])
      proof.push(await checkThemeState(page, info, 'loading', theme));
    f.failRead();
    await expect(
      page.getByText('Transfer gudang tidak dapat dimuat.', { exact: false }),
    ).toBeVisible({ timeout: 15000 });
    for (const theme of ['light', 'dark'])
      proof.push(await checkThemeState(page, info, 'error', theme));
    f.recoverRead();
    await page.getByRole('button', { name: 'Coba lagi', exact: true }).click();
    await expect(
      page.getByText('Belum ada transfer gudang di cabang/gudang Anda.', { exact: true }),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Buat konsep transfer', exact: true }).click();
    const form = page.locator('form.adjustment-form');
    await expect(page.getByLabel('Gudang asal', { exact: true })).toBeVisible();
    for (const theme of ['light', 'dark']) {
      await page.getByLabel('Gudang asal', { exact: true }).focus();
      await page.keyboard.press('Tab');
      await expect(page.getByLabel('Gudang tujuan', { exact: true })).toBeFocused();
      await form.getByRole('button', { name: 'Buat konsep', exact: true }).click();
      await expect(form.locator('> .notice-error')).toBeVisible();
      proof.push(await checkThemeState(page, info, 'form-error', theme, true));
    }
    await finishThemeCase(page, info, f, proof);
  } finally {
    f.close();
  }
});

test('PRD-ADM-008 tema editor PO: loading/error/input/disabled tanpa menyimpan', async ({
  page,
}, info) => {
  const f = await themeVariantsFixture(page, '/api/v1/purchase-orders'),
    proof = [];
  try {
    await openThemeWorkspace(page, '/purchasing/orders');
    await expect(
      page
        .getByRole('main')
        .getByRole('status')
        .filter({ hasText: /^Memuat/ }),
    ).toBeVisible();
    for (const theme of ['light', 'dark'])
      proof.push(await checkThemeState(page, info, 'loading', theme));
    f.failRead();
    await expect(page.getByRole('main').getByRole('alert')).toBeVisible({ timeout: 15000 });
    for (const theme of ['light', 'dark'])
      proof.push(await checkThemeState(page, info, 'error', theme));
    f.recoverRead();
    await page.getByRole('button', { name: 'Muat ulang', exact: true }).click();
    await expect(page.getByText('Belum ada dokumen yang sesuai.', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Buat konsep', exact: true }).click();
    await expect(
      page.getByRole('heading', { name: 'Konsep Pesanan pembelian (PO)', exact: true }),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Cari barcode', exact: true })).toBeDisabled();
    for (const theme of ['light', 'dark']) {
      await page.getByRole('combobox', { name: 'Pemasok', exact: true }).focus();
      await page.keyboard.press('Tab');
      await expect(
        page.getByRole('searchbox', { name: 'Cari pemasok', exact: true }),
      ).toBeFocused();
      proof.push(await checkThemeState(page, info, 'form-disabled', theme, true));
    }
    await finishThemeCase(page, info, f, proof);
  } finally {
    f.close();
  }
});

test('PRD-ADM-008 tema konfirmasi persetujuan: loading/error/komentar/fokus tanpa tindakan', async ({
  page,
}, info) => {
  const f = await themeVariantsFixture(page, `/api/v1/approval-requests/${themeIds.approval}`),
    proof = [];
  try {
    await openThemeWorkspace(page, `/approvals/${themeIds.approval}`);
    await expect(page.getByText('Memuat detail persetujuan…', { exact: true })).toBeVisible();
    for (const theme of ['light', 'dark'])
      proof.push(await checkThemeState(page, info, 'loading', theme));
    f.failRead();
    await expect(
      page.getByText('Detail persetujuan tidak dapat dimuat.', { exact: true }),
    ).toBeVisible({ timeout: 15000 });
    for (const theme of ['light', 'dark'])
      proof.push(await checkThemeState(page, info, 'error', theme));
    f.recoverRead();
    await page.getByRole('button', { name: 'Coba lagi', exact: true }).click();
    await expect(
      page.getByRole('heading', { name: 'APR-TEMA-DATA-CONTOH', exact: true }),
    ).toBeVisible();
    for (const theme of ['light', 'dark']) {
      await page.getByRole('button', { name: 'Kembalikan untuk revisi', exact: true }).click();
      await expect(page.getByLabel('Komentar keputusan')).toBeFocused();
      await page.getByRole('button', { name: 'Konfirmasi tindakan', exact: true }).click();
      await expect(
        page.getByText('Komentar wajib diisi untuk tindakan ini.', { exact: true }),
      ).toBeVisible();
      await expect(page.getByLabel('Komentar keputusan')).toBeFocused();
      proof.push(await checkThemeState(page, info, 'confirmation-error', theme, true));
      await page.getByRole('button', { name: 'Tutup tanpa bertindak', exact: true }).click();
      await expect(
        page.getByRole('group', { name: 'Kembalikan untuk revisi', exact: true }),
      ).toHaveCount(0);
    }
    await finishThemeCase(page, info, f, proof);
  } finally {
    f.close();
  }
});

test('PRD-ADM-008 tema akses: loading/error/formulir nonaktif tanpa undangan/grant', async ({
  page,
}, info) => {
  const f = await themeVariantsFixture(page, '/api/v1/users'),
    proof = [];
  try {
    await openThemeWorkspace(page, '/admin/access');
    await expect(page.getByText('Memuat pengguna…', { exact: true })).toBeVisible();
    for (const theme of ['light', 'dark'])
      proof.push(await checkThemeState(page, info, 'loading-disabled', theme));
    f.failRead();
    await expect(page.getByText('Daftar pengguna tidak tersedia.', { exact: true })).toBeVisible({
      timeout: 15000,
    });
    for (const theme of ['light', 'dark'])
      proof.push(await checkThemeState(page, info, 'error-disabled', theme));
    // UI-TIDY-01: both forms are folded until someone needs them.
    await page.locator('summary', { hasText: 'Undang pengguna' }).click();
    await page.locator('summary', { hasText: 'Buat peran' }).click();
    for (const theme of ['light', 'dark']) {
      await expect(page.getByRole('button', { name: 'Buat undangan', exact: true })).toBeDisabled();
      await expect(page.getByRole('button', { name: 'Buat peran', exact: true })).toBeDisabled();
      await page.locator('#new-username').focus();
      await page.keyboard.press('Tab');
      await expect(page.locator('#new-email')).toBeFocused();
      proof.push(await checkThemeState(page, info, 'form-disabled', theme, true));
    }
    await finishThemeCase(page, info, f, proof);
  } finally {
    f.close();
  }
});

test('Pengaman fixture tema menolak command dummy dan endpoint asing sebelum backend', async ({
  page,
}) => {
  const f = await themeVariantsFixture(page, '/api/v1/not-used');
  try {
    await page.goto('/login');
    const blocked = await page.evaluate(async () => {
      const command = await fetch('/api/v1/purchase-orders', { method: 'POST', body: '{}' });
      const unknown = await fetch('/api/v1/not-in-theme-fixture');
      return {
        command: { status: command.status, body: (await command.json()) as unknown },
        unknown: { status: unknown.status, body: (await unknown.json()) as unknown },
      };
    });
    expect(blocked.command).toMatchObject({
      status: 503,
      body: { error: { code: 'TEST_COMMAND_BLOCKED' } },
    });
    expect(blocked.unknown).toMatchObject({
      status: 503,
      body: { error: { code: 'TEST_UNEXPECTED_READ' } },
    });
    expect(f.commands).toEqual(['POST /api/v1/purchase-orders']);
    expect(f.unexpected).toEqual(['/api/v1/not-in-theme-fixture']);
  } finally {
    f.close();
  }
});
