import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, type Page, type Request } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
export async function verifyAdminTheme(
  page: Page,
  output: string,
  documentNo: string,
  canonicalTime: string,
  readCounts: () => Promise<Array<{ table: string; count: string }>>,
) {
  const mutations: string[] = [];
  const observe = (request: Request) => {
    if (
      new URL(request.url()).pathname.startsWith('/api/') &&
      !['GET', 'HEAD', 'OPTIONS'].includes(request.method())
    )
      mutations.push(request.method());
  };
  page.on('request', observe);
  mkdirSync(resolve(output, 'screenshots'), { recursive: true });
  try {
    await page.locator('#language-select').selectOption('id-ID');
    const detailCounts = await readCounts();
    const detailText = await page.getByRole('main').innerText();
    for (const theme of ['light', 'dark']) {
      await page.locator('#theme-select').selectOption(theme);
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await expect(page.locator('#language-select')).toHaveValue('id-ID');
      await expect(page.getByText('Total tersimpan: IDR 10,00', { exact: true })).toBeVisible();
      await expect(page.locator('main time')).toHaveAttribute('datetime', canonicalTime);
      expect(await page.getByRole('main').innerText()).toBe(detailText);
      for (const width of [360, 820, 1280]) {
        await page.setViewportSize({ width, height: 900 });
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        );
        await page.locator('#theme-select').focus();
        expect(
          await page
            .locator('#theme-select')
            .evaluate((element) => element === document.activeElement),
        ).toBe(true);
        expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
        await page.screenshot({
          path: resolve(
            output,
            'screenshots',
            'admin-theme-detail-' + theme + '-' + width + '.png',
          ),
          fullPage: true,
        });
      }
    }
    await page.locator('#language-select').selectOption('en-US');
    await expect(page.getByLabel('Theme', { exact: true })).toHaveValue('dark');
    await expect(page.getByText('Stored total: IDR 10.00', { exact: true })).toBeVisible();
    await page.locator('#language-select').selectOption('id-ID');
    await page.locator('#theme-select').selectOption('light');
    await page.locator('#theme-select').focus();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(page.locator('#theme-select')).toHaveValue('dark');
    expect(await page.evaluate(() => localStorage.getItem('tbpsr-theme-v1'))).toBe('dark');
    const print = [];
    for (const theme of ['light', 'dark']) {
      await page.emulateMedia({ media: 'screen' });
      await page.locator('#theme-select').selectOption(theme);
      await page.emulateMedia({ media: 'print' });
      print.push(
        await page.getByRole('main').evaluate((element) => ({
          text: (element as HTMLElement).innerText,
          color: getComputedStyle(element).color,
          background: getComputedStyle(document.body).backgroundColor,
          scheme: getComputedStyle(document.documentElement).colorScheme,
          table: getComputedStyle(element.querySelector('table')!).backgroundColor,
        })),
      );
      await expect(page.locator('#theme-select')).toBeHidden();
    }
    expect(print[1]).toEqual(print[0]);
    await page.emulateMedia({ media: 'screen' });
    expect(await readCounts()).toEqual(detailCounts);
    for (const route of [
      { link: 'Beranda', path: '/', slug: 'home', ready: 'F0-A secure spine' },
      {
        link: 'Pelanggan',
        path: '/master/customers',
        slug: 'customers',
        ready: 'Pelanggan Sales Data contoh',
      },
      {
        link: 'Pricing',
        path: '/master/pricing',
        slug: 'pricing',
        ready: 'Belum ada daftar harga.',
      },
      {
        link: 'Persetujuan',
        path: '/approvals',
        slug: 'approvals',
        ready: 'Tidak ada permintaan persetujuan yang ditugaskan.',
      },
      { link: 'Penjualan', path: '/sales/orders', slug: 'sales-list', ready: documentNo },
    ]) {
      await page.getByRole('link', { name: route.link, exact: true }).click();
      await expect(page).toHaveURL(new RegExp(route.path === '/' ? '/$' : route.path + '$'));
      await expect(
        route.slug === 'sales-list'
          ? page.getByRole('main').getByRole('link', { name: documentNo, exact: true })
          : page.getByRole('main').getByText(route.ready, { exact: route.slug !== 'customers' }),
      ).toBeVisible();
      const pageCounts = await readCounts();
      for (const theme of ['light', 'dark']) {
        await page.locator('#theme-select').selectOption(theme);
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        for (const width of [360, 1280]) {
          await page.setViewportSize({ width, height: 900 });
          expect(
            await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
          ).toBe(true);
          expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
          if (theme === 'dark')
            await page.screenshot({
              path: resolve(
                output,
                'screenshots',
                'admin-theme-' + route.slug + '-' + width + '.png',
              ),
              fullPage: true,
            });
        }
      }
      expect(await readCounts()).toEqual(pageCounts);
    }
    await expect(page.getByRole('link', { name: documentNo, exact: true })).toBeVisible();
    await page.getByRole('link', { name: documentNo, exact: true }).click();
    await expect(page.getByRole('heading', { name: documentNo, exact: true })).toBeVisible();
    await page.locator('#theme-select').selectOption('dark');
    expect(mutations).toEqual([]);
  } finally {
    page.off('request', observe);
  }
}
