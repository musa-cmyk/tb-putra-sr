import { join } from 'node:path';
import { expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { sql } from 'kysely';
import type { salesOnlyFixture } from './sales-only.fixture.js';

export async function verifyPosContextNavigation(
  page: Page,
  f: Awaited<ReturnType<typeof salesOnlyFixture>>,
  origin: string,
  output: string,
  proof: { cases: string[]; axe: unknown[]; screenshots: string[] },
  optionId: string,
) {
  const business = async () =>
    (await f.counts()).filter((r) =>
      [
        'sales_orders',
        'sales_order_items',
        'sales_order_adjustments',
        'inventory_ledger',
        'inventory_postings',
        'stock_reservations',
      ].includes(r.table),
    );
  const add = async (qty: string) => {
    await page.getByLabel('Barang dan satuan').selectOption(optionId);
    await page.getByLabel('Jumlah barang', { exact: true }).fill(qty);
    await page.getByRole('button', { name: 'Tambah barang', exact: true }).click();
  };
  const request = async () => {
    await page.getByRole('link', { name: 'Konteks', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Sebelum pindah konteks' })).toBeVisible();
  };
  const select = async (good: boolean) => {
    await page
      .locator('label')
      .filter({ hasText: good ? 'Gudang Data contoh' : 'Gudang pindah sintetis' })
      .filter({ hasText: good ? 'Counter Data contoh' : 'Tanpa counter' })
      .getByRole('radio')
      .check();
    await page.getByRole('button', { name: 'Lanjutkan', exact: true }).click();
    await expect(page).toHaveURL(origin + '/');
    await page.getByRole('link', { name: 'Kasir', exact: true }).click();
  };
  const noCache = async () => {
    const keys = await page.evaluate(() => ({
      local: Object.keys(localStorage),
      session: Object.keys(sessionStorage),
    }));
    expect(
      [...keys.local, ...keys.session].filter((key) =>
        /cart|draft|order|sku|token|refresh/i.test(key),
      ),
    ).toEqual([]);
    await expect(page.getByLabel('Jumlah baris 1')).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Histori draf tersimpan' })).toHaveCount(0);
  };
  await add('2,5');
  const before = await business();
  await request();
  await expect(page).toHaveURL(origin + '/pos');
  await expect(page.getByRole('button', { name: 'Batal pindah' })).toBeFocused();
  const axe = await new AxeBuilder({ page }).analyze();
  proof.axe.push({ phase: 'context-dialog', violations: axe.violations.map((v) => v.id) });
  expect(axe.violations).toEqual([]);
  await page.screenshot({ path: join(output, 'context-dialog.png'), fullPage: true });
  proof.screenshots.push('context-dialog.png');
  await page.getByRole('button', { name: 'Batal pindah' }).click();
  await expect(page.getByRole('dialog', { name: 'Sebelum pindah konteks' })).toBeHidden();
  await expect(page.getByLabel('Jumlah baris 1')).toHaveValue('2.5000');
  expect(await business()).toEqual(before);
  proof.cases.push('Batal pindah: dialog/fokus native, cart tetap dan tidak ada business write.');
  await page.getByRole('link', { name: 'Beranda', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Sebelum pindah konteks' })).toBeVisible();
  await page.getByRole('button', { name: 'Batal pindah' }).click();
  await expect(page).toHaveURL(origin + '/pos');
  await expect(page.getByLabel('Jumlah baris 1')).toHaveValue('2.5000');
  expect(await business()).toEqual(before);
  proof.cases.push(
    'Link keluar editor juga ditahan agar Beranda tidak menjadi jalan memutar yang menghilangkan cart.',
  );
  await request();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Sebelum pindah konteks' })).toBeHidden();
  await expect(page.getByLabel('Jumlah baris 1')).toHaveValue('2.5000');
  expect(await business()).toEqual(before);
  proof.cases.push('Escape sebelum submit membatalkan pindah tanpa kehilangan cart.');
  await request();
  await page.getByRole('button', { name: 'Bersihkan dan pindah' }).click();
  await expect(page).toHaveURL(origin + '/select-context');
  expect(await business()).toEqual(before);
  await select(false);
  await expect(page.getByRole('link', { name: 'Pilih konteks kerja' })).toBeVisible();
  await noCache();
  proof.cases.push(
    'Bersihkan eksplisit: input ditutup sebelum konteks baru, tanpa order/reservation/ledger dan tanpa cache sensitif.',
  );
  await page.getByRole('link', { name: 'Pilih konteks kerja' }).click();
  await select(true);
  await expect(page.getByRole('heading', { name: 'Draf penjualan DEMO' })).toBeVisible();
  await noCache();
  await add('1,25');
  await page.getByLabel('Jumlah baris 1').fill('0');
  await request();
  await page.getByRole('button', { name: 'Simpan dan pindah' }).click();
  await expect(page.getByRole('dialog').getByRole('alert')).toBeVisible();
  await expect(page).toHaveURL(origin + '/pos');
  await expect(page.getByLabel('Jumlah baris 1')).toHaveValue('0');
  expect(await business()).toEqual(before);
  await page.getByRole('button', { name: 'Batal pindah' }).click();
  await page.getByLabel('Jumlah baris 1').fill('1,25');
  await request();
  const saved = page.waitForResponse(
    (r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/v1/sales-orders',
  );
  await page.getByRole('button', { name: 'Simpan dan pindah' }).click();
  const response = await saved;
  expect(response.status()).toBe(201);
  const receipt = (
    (await response.json()) as { data: { id: string; version_no: number; document_no: string } }
  ).data;
  await expect(page).toHaveURL(origin + '/select-context');
  const stored = await f.reader.detail(f.cashier, receipt.id);
  expect(stored).toMatchObject({
    id: receipt.id,
    document_no: receipt.document_no,
    version_no: 1,
    status: 'DRAFT',
  });
  expect(
    (
      await sql<{
        payment_status: string;
      }>`SELECT payment_status FROM sales_orders WHERE company_id=${f.company} AND id=${receipt.id}`.execute(
        f.db,
      )
    ).rows[0]?.payment_status,
  ).toBe('NOT_STARTED');
  expect(stored.items[0]?.qty).toBe('1.2500');
  const after = await business();
  for (const table of ['inventory_ledger', 'inventory_postings', 'stock_reservations'])
    expect(after.find((r) => r.table === table)).toEqual(before.find((r) => r.table === table));
  proof.cases.push(
    'Jumlah invalid menahan pindah; save yang dipilih eksplisit menyimpan satu DRAFT lalu menutup editor, tanpa efek stok/uang.',
  );
  await select(false);
  await noCache();
  await page.getByRole('link', { name: 'Pilih konteks kerja' }).click();
  await select(true);
  await expect(page.getByRole('heading', { name: 'Draf penjualan DEMO' })).toBeVisible();
  await noCache();
  await page.goto(origin + '/pos?order_id=' + receipt.id);
  await page.getByRole('button', { name: 'Buka draf tersimpan' }).click();
  await expect(page.getByLabel('Jumlah baris 1')).toHaveValue('1.2500');
  await expect(page.getByTestId('draft-id')).toHaveText(receipt.id);
  expect(await business()).toEqual(after);
  // Cart sudah tersimpan: konteks boleh dibuka tanpa save tambahan.
  await page.getByRole('link', { name: 'Konteks', exact: true }).click();
  await expect(page).toHaveURL(origin + '/select-context');
  expect(await business()).toEqual(after);
  proof.cases.push(
    'Context switch sesudah save tidak membawa cache lama; DRAFT server dapat dibuka dengan UUID/nomor/versi sama, tanpa save otomatis tambahan.',
  );
}
