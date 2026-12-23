import { expect, test } from '@playwright/test';

// SPLASH-01: the opening screen with its animation, as a person with normal settings sees it.
test.use({ contextOptions: { reducedMotion: 'no-preference' } });

test('SPLASH-01 pembuka tampil sekali, lalu halaman masuk bisa dipakai', async ({ page }) => {
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error' && /hydrat/iu.test(message.text())) errors.push(message.text());
  });
  await page.route('**/api/v1/**', (route) =>
    route.fulfill({
      status: 401,
      contentType: 'application/json',
      body: JSON.stringify({ error: { code: 'AUTHENTICATION_REQUIRED', message: 'x' } }),
    }),
  );
  await page.goto('/login', { waitUntil: 'commit' });
  const splash = page.getByTestId('splash');
  await expect(splash).toBeVisible();
  await expect(splash).toHaveCount(0, { timeout: 12_000 });
  await page.getByLabel('Username').fill('kasir');

  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-splash', 'off');
  await expect(splash).toBeHidden();
  expect(errors).toEqual([]);
});
