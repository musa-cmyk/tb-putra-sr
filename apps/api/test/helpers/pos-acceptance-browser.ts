import { join } from 'node:path';
import { expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import type { salesOnlyFixture } from './sales-only.fixture.js';
import { acceptanceAlias } from './sales-acceptance.fixture.js';
import { randomUUID } from 'node:crypto';

export async function verifyPosRepeatedScan(
  page: Page,
  f: Awaited<ReturnType<typeof salesOnlyFixture>>,
  output: string,
  proof: { cases: string[]; axe: unknown[]; screenshots: string[] },
) {
  await page.setViewportSize({ width: 1024, height: 768 });
  const before = await f.counts();
  const scan = async () => {
    await page.getByLabel('Jumlah barang', { exact: true }).fill('1,5');
    const field = page.getByLabel('Barcode', { exact: true });
    await field.fill(' 00123 ');
    await field.focus();
    const response = page.waitForResponse(
      (r) => new URL(r.url()).searchParams.get('barcode') === '00123',
    );
    await page.keyboard.press('Enter');
    expect((await response).status()).toBe(200);
  };
  await scan();
  await expect(page.getByLabel('Jumlah baris 1')).toHaveValue('1.5000');
  await expect(page.getByLabel('Barcode', { exact: true })).toBeFocused();
  await scan();
  await expect(page.getByRole('button', { name: 'Gabung jumlah', exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByLabel('Jumlah baris 1')).toHaveValue('3.0000');
  await expect(page.getByLabel('Barcode', { exact: true })).toBeFocused();
  await scan();
  await page.getByRole('button', { name: 'Tambah baris baru', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByLabel('Jumlah baris 2')).toHaveValue('1.5000');
  expect(await f.counts()).toEqual(before);
  proof.cases.push(
    'AC003/004/018: scanner Enter trim/nol depan, scan berulang meminta gabung atau baris baru, fokus kembali ke barcode, tanpa write otomatis.',
  );
  const save = async () => {
    const response = page.waitForResponse(
      (r) =>
        ['POST', 'PATCH'].includes(r.request().method()) &&
        new URL(r.url()).pathname.startsWith('/api/v1/sales-orders'),
    );
    await page.getByRole('button', { name: 'Simpan draf', exact: true }).click();
    const received = await response;
    expect([200, 201]).toContain(received.status());
    return (
      (await received.json()) as {
        data: {
          id: string;
          version_no: number;
          items: { id: string; sku_id: string; unit_id: string; qty: string }[];
        };
      }
    ).data;
  };
  const created = await save();
  expect(new Set(created.items.map((row) => row.id)).size).toBe(2);
  await page.getByLabel('Jumlah baris 1').fill('3,25');
  const edited = await save();
  expect(edited.items.map((row) => row.id)).toEqual(created.items.map((row) => row.id));
  const removed = created.items[1]!;
  await page.getByRole('button', { name: 'Hapus baris 2', exact: true }).click();
  const kept = await save();
  expect(kept.items.map((row) => row.id)).toEqual([created.items[0]!.id]);
  const stable = await f.counts();
  await expect(
    f.writer.update(
      f.cashier,
      randomUUID(),
      kept.id,
      kept.version_no,
      {
        items: [
          { id: removed.id, sku_id: removed.sku_id, unit_id: removed.unit_id, qty: '1.0000' },
        ],
      },
      f.context,
    ),
  ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  expect(await f.counts()).toEqual(stable);
  expect((await f.reader.detail(f.cashier, kept.id)).version_no).toBe(kept.version_no);
  for (const table of ['inventory_ledger', 'inventory_postings', 'stock_reservations'])
    expect(stable.find((row) => row.table === table)).toEqual(
      before.find((row) => row.table === table),
    );
  proof.cases.push(
    'AC004: dua UUID line berbeda; edit mempertahankan UUID, hapus satu baris tidak menghapus lainnya, UUID yang sudah dihapus ditolak tanpa write atau efek stok.',
  );
  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations).toEqual([]);
  proof.axe.push({ phase: 'repeated-scan-1024', violations: [] });
  const shot = 'repeated-scan-1024.png';
  await page.screenshot({ path: join(output, shot), fullPage: true });
  proof.screenshots.push(shot);
}

export async function verifyPosStockWarning(
  page: Page,
  f: Awaited<ReturnType<typeof salesOnlyFixture>>,
  output: string,
  proof: { cases: string[]; axe: unknown[]; screenshots: string[] },
) {
  await page.setViewportSize({ width: 1024, height: 768 });
  await page
    .getByRole('button', { name: 'Pilih DRAFT-MTR-DEMO ' + f.draftUnit.code, exact: true })
    .click();
  await page.getByLabel('Jumlah barang', { exact: true }).fill('1,25');
  const before = await f.counts();
  await page.getByRole('button', { name: 'Tambah barang', exact: true }).click();
  await expect(
    page.getByRole('status').filter({ hasText: 'Stok saat ini tidak cukup' }),
  ).toBeVisible();
  expect(await f.counts()).toEqual(before);
  await expect(page.getByRole('button', { name: 'Simpan draf', exact: true })).toBeEnabled();
  for (const label of ['Confirm belum tersedia', 'Bayar belum tersedia', 'POST belum tersedia'])
    await expect(page.getByRole('button', { name: label, exact: true })).toBeDisabled();
  const saved = page.waitForResponse(
    (r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/v1/sales-orders',
  );
  await page.getByRole('button', { name: 'Simpan draf', exact: true }).click();
  const response = await saved;
  expect(response.status()).toBe(201);
  const receipt = ((await response.json()) as { data: { grand_total: string } }).data;
  expect(receipt.grand_total).toBe('14.00');
  const totals = page.getByRole('region', { name: 'Total server' });
  await expect(totals).toHaveAttribute('aria-live', 'polite');
  await expect(totals).toHaveAttribute('aria-atomic', 'true');
  await expect(totals).toContainText('Rp14,00');
  const after = await f.counts();
  for (const table of ['inventory_ledger', 'inventory_postings', 'stock_reservations'])
    expect(after.find((row) => row.table === table)).toEqual(
      before.find((row) => row.table === table),
    );
  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations).toEqual([]);
  proof.axe.push({ phase: 'stock-warning-1024', violations: [] });
  await page.getByTestId('pos-cart-panel').evaluate((el) => {
    el.scrollTop = 0;
  });
  const screenshot = 'stock-warning-1024.png';
  await page.screenshot({ path: join(output, screenshot), fullPage: true });
  proof.screenshots.push(screenshot);
  proof.cases.push(
    'AC-015: stok nol yang diketahui memberi peringatan nyata, tanpa write; draf boleh disimpan sebagai niat dan transaksi final tetap tertutup.',
  );
  proof.cases.push(
    'AC-018: total hasil server berada pada live region atomic; simpan DRAFT stok kurang tidak mengubah ledger/reservasi.',
  );
}

export async function verifyPosAcceptance(
  page: Page,
  f: Awaited<ReturnType<typeof salesOnlyFixture>>,
  output: string,
  proof: { cases: string[]; axe: unknown[]; screenshots: string[] },
) {
  await page.setViewportSize({ width: 1024, height: 768 });
  const search = page.getByLabel('Cari nama, SKU atau alias produk');
  await search.focus();
  await search.fill(acceptanceAlias);
  const lookup = page.waitForResponse(
    (r) => new URL(r.url()).searchParams.get('search') === acceptanceAlias,
  );
  await page.keyboard.press('Enter');
  expect((await lookup).status()).toBe(200);
  await expect(page.getByRole('list', { name: 'Barang hasil pencarian' })).toBeVisible();
  const categories = page.getByLabel('Kategori barang');
  await categories.focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  const pick = page.getByRole('button', {
    name: 'Pilih DRAFT-MTR-DEMO ' + f.draftUnit.code,
    exact: true,
  });
  await pick.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByLabel('Jumlah barang', { exact: true })).toBeFocused();
  await page.getByLabel('Jumlah barang', { exact: true }).fill('1,25');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Tambah barang', exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByLabel('Jumlah baris 1')).toHaveValue('1.2500');
  await expect(
    page.locator('[aria-live="polite"]').filter({ hasText: 'ditambahkan' }),
  ).toBeVisible();
  const geometry = await page.getByTestId('pos-cart-panel').evaluate((el) => ({
    position: getComputedStyle(el).position,
    width: el.getBoundingClientRect().width,
    overflow: document.documentElement.scrollWidth > innerWidth,
  }));
  expect(geometry.position).toBe('sticky');
  expect(geometry.overflow).toBe(false);
  expect(geometry.width).toBeGreaterThan(300);
  proof.cases.push(
    '1024x768: alias canonical lewat Enter, kategori, pilih kartu, fokus jumlah, tambah dengan Tab/Enter; grid dan cart sticky tanpa overflow.',
  );
  const before = await f.counts();
  const save = page.waitForResponse(
    (r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/v1/sales-orders',
  );
  await page.getByRole('button', { name: 'Simpan draf', exact: true }).focus();
  await page.keyboard.press('Enter');
  const response = await save;
  expect(response.status()).toBe(201);
  const receipt = (
    (await response.json()) as { data: { id: string; document_no: string; version_no: number } }
  ).data;
  await expect(page.getByRole('heading', { name: receipt.document_no, exact: true })).toBeVisible();
  const hold = page.waitForResponse(
    (r) => r.request().method() === 'PATCH' && new URL(r.url()).pathname.endsWith(receipt.id),
  );
  await page.getByRole('button', { name: 'Hold dan tutup', exact: true }).focus();
  await page.keyboard.press('Enter');
  expect((await hold).status()).toBe(200);
  await page.getByRole('button', { name: 'Buka draf tersimpan', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByLabel('Jumlah baris 1')).toHaveValue('1.2500');
  await expect(page.getByTestId('draft-id')).toHaveText(receipt.id);
  const after = await f.counts();
  for (const table of ['inventory_ledger', 'inventory_postings', 'stock_reservations'])
    expect(after.find((r) => r.table === table)).toEqual(before.find((r) => r.table === table));
  proof.cases.push(
    '1024x768: simpan/hold/resume dengan keyboard sampai API/PostgreSQL; UUID/nomor sama dan stok/reservasi tetap.',
  );
  await page.getByLabel('Jumlah baris 1').fill('0');
  await page.getByRole('button', { name: 'Simpan draf', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('alert').last()).toBeVisible();
  await expect(page.getByLabel('Jumlah baris 1')).toHaveValue('0');
  expect(await f.counts()).toEqual(after);
  proof.cases.push(
    '1024x768: jumlah invalid mempertahankan input dan tidak membuat write; kontrol transaksi final tetap disabled.',
  );
  for (const label of ['Confirm belum tersedia', 'Bayar belum tersedia', 'POST belum tersedia'])
    await expect(page.getByRole('button', { name: label, exact: true })).toBeDisabled();
  for (const width of [1024, 768, 390]) {
    await page.setViewportSize({ width, height: 768 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    const axe = await new AxeBuilder({ page }).analyze();
    expect(axe.violations).toEqual([]);
    proof.axe.push({ phase: 'acceptance-' + width, violations: [] });
    const image = 'acceptance-' + width + '.png';
    await page.screenshot({ path: join(output, image), fullPage: true });
    proof.screenshots.push(image);
  }
  proof.cases.push(
    'Layout yang diperbaiki: 1024/768/390 tanpa overflow, Axe0 dan screenshot; bukan pembayaran/posting.',
  );
}
