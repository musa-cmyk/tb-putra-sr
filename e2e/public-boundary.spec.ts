import { expect, test } from '@playwright/test';

const forbiddenHealthDetails =
  /company|tenant|product|sku|database|postgres|credential|secret|token|internal|filesystem|stack/i;

test('STG-4C public health routes expose only minimal process status', async ({ request }) => {
  for (const path of ['/health/live', '/health/ready']) {
    const response = await request.get(`http://127.0.0.1:3001${path}`);
    expect(response.status()).toBe(200);
    expect(response.headers()['cache-control']).toBe('no-store');
    expect(response.headers()['content-type']).toContain('application/json');
    const body = await response.text();
    expect(body).toBe('{"status":"ok"}');
    expect(body).not.toMatch(forbiddenHealthDetails);
  }
});

test('F0-A public boundary fails closed without exposing tenant data', async ({ page }) => {
  const response = await page.goto('http://127.0.0.1:3001/');
  expect(response?.status()).toBe(404);
  await expect(page.getByRole('heading', { name: 'Halaman tidak ditemukan' })).toBeVisible();
  await expect(page.getByText('Situs yang diminta tidak tersedia.')).toBeVisible();
  await expect(page.locator('body')).not.toContainText(/product|sku|price|stock|company_id/i);
});

test('STG-4C arbitrary public routes remain fail-closed', async ({ page }) => {
  const response = await page.goto('http://127.0.0.1:3001/produk/belum-diotorisasi');
  expect(response?.status()).toBe(404);
  await expect(page.getByRole('heading', { name: 'Halaman tidak ditemukan' })).toBeVisible();
  await expect(page.locator('body')).not.toContainText(/product|sku|price|stock|company_id/i);
});

test('SEC-HDR operations and public pages carry browser security headers', async ({ request }) => {
  for (const url of ['http://127.0.0.1:3000/login', 'http://127.0.0.1:3001/health/live']) {
    const headers = (await request.get(url)).headers();
    expect(headers['x-frame-options']).toBe('DENY');
    expect(headers['x-content-type-options']).toBe('nosniff');
    expect(headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
    expect(headers['content-security-policy']).toContain("frame-ancestors 'none'");
  }
});
