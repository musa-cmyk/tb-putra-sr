import { expect, test } from '@playwright/test';

test('F0-A public boundary fails closed without exposing tenant data', async ({ page }) => {
  const response = await page.goto('http://127.0.0.1:3001/');
  expect(response?.status()).toBe(404);
  await expect(page.getByRole('heading', { name: 'Halaman tidak ditemukan' })).toBeVisible();
  await expect(page.getByText('Situs yang diminta tidak tersedia.')).toBeVisible();
  await expect(page.locator('body')).not.toContainText(/product|sku|price|stock|company_id/i);
});
