import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

test('AUTH-01 is keyboard accessible and safe at 360x640', async ({ page }) => {
  await page.goto('/login');
  await expect(page.getByRole('heading', { name: 'Masuk' })).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(page.getByLabel('Bahasa')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByLabel('Username')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByLabel('Kata sandi')).toBeFocused();
  await page.getByRole('button', { name: 'Masuk' }).click();
  await expect(page.getByRole('alert').first()).toBeVisible();
  await page.getByLabel('Bahasa').selectOption('en-US');
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en-US');
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
    ),
  ).toBe(true);
  expect(
    await page
      .getByRole('button', { name: 'Sign in' })
      .evaluate((element) => element.getBoundingClientRect().height),
  ).toBeGreaterThanOrEqual(44);
  const violations = await new AxeBuilder({ page }).analyze();
  expect(violations.violations).toEqual([]);
});
