import { join } from 'node:path';
import { expect } from 'vitest';
import { expect as browserExpect, type Browser, type Page } from '@playwright/test';
import { AxeBuilder } from '@axe-core/playwright';
import { sql } from 'kysely';
import type { salesManualPriceFixture } from './sales-manual-price.fixture.js';

type Fixture = Awaited<ReturnType<typeof salesManualPriceFixture>>;
type Order = Awaited<ReturnType<Fixture['writer']['create']>>;
interface Proof {
  cases: string[];
  screenshots: string[];
  axe: unknown[];
}
interface Preview {
  id: string;
  approval_required: boolean;
  usable_for_sale: false;
  final_authorized_price: null;
  discount_total: string;
  lines: {
    line_id: string;
    proposed_price: string;
    line_discount_amount: string;
    invoice_discount_allocated_amount: string;
    net_before_tax: string;
  }[];
}

export async function salesManualDiscountBrowserStory(
  f: Fixture,
  rows: Order[],
  page: Page,
  browser: Browser,
  login: (page: Page, username: string) => Promise<void>,
  checkerName: string,
  origin: string,
  output: string,
  proof: Proof,
) {
  async function fill(order: Order, prices: string[], discounts: string[], invoice: string) {
    await page.getByLabel('Nomor draf', { exact: true }).selectOption(order.id);
    await browserExpect(page.getByLabel('Harga usulan baris 2')).toHaveValue('10.01');
    for (let i = 0; i < 2; i++) {
      await page.getByLabel(`Harga usulan baris ${i + 1}`).fill(prices[i]!);
      await page.getByLabel(`Diskon nominal baris ${i + 1}`).fill(discounts[i]!);
      await page.getByLabel(`Alasan baris ${i + 1}`, { exact: true }).selectOption(f.manualReason);
      await page
        .getByLabel(`Catatan baris ${i + 1} (wajib)`, { exact: true })
        .fill('Bukti diskon sintetis');
    }
    await page.getByLabel('Diskon nominal seluruh draf').fill(invoice);
  }
  async function prepare() {
    const response = page.waitForResponse(
      (r) => r.url().endsWith('/manual-price-proposals') && r.request().method() === 'POST',
    );
    await page.getByRole('button', { name: 'Periksa dan simpan proposal', exact: true }).click();
    const result = await response;
    expect(result.status()).toBe(201);
    const raw = await result.text();
    expect(raw).not.toMatch(/minimum_price|minimum_amount|allowance_amount|configurations/);
    const preview = (JSON.parse(raw) as { data: Preview }).data;
    expect(preview).toMatchObject({ usable_for_sale: false, final_authorized_price: null });
    return preview;
  }
  async function apply() {
    const response = page.waitForResponse(
      (r) => r.url().endsWith('/apply') && r.request().method() === 'POST',
    );
    await page.getByRole('button', { name: 'Terapkan ke draf', exact: true }).click();
    expect((await response).status()).toBe(200);
    await browserExpect(
      page.getByRole('button', { name: 'Terapkan ke draf', exact: true }),
    ).toHaveCount(0);
  }
  async function saved(
    order: Order,
    preview: Preview,
    prices: string[],
    discounts: string[],
    invoice: string,
  ) {
    const actual = await f.reader.detail(f.cashier, order.id);
    expect(actual.version_no).toBe(2);
    expect(actual.status).toBe('DRAFT');
    expect(actual.items.map((line) => line.id)).toEqual(order.items.map((line) => line.id));
    expect(actual.items.map((line) => line.selling_price)).toEqual(prices);
    expect(actual.discount_total).toBe(preview.discount_total);
    const cents = (value: string) => BigInt(value.replace('.', ''));
    expect(actual.items.map((line) => cents(line.line_total) - cents(line.tax_amount))).toEqual(
      preview.lines.map((line) => cents(line.net_before_tax)),
    );
    const sum = actual.items.reduce((total, line) => total + cents(line.line_total), 0n);
    expect(sum).toBe(
      cents(actual.subtotal) - cents(actual.discount_total) + cents(actual.tax_total),
    );
    expect(cents(actual.grand_total)).toBe(
      sum + cents(actual.fee_total) + cents(actual.rounding_adjustment),
    );
    expect(actual.items.map((line) => cents(line.discount_amount))).toEqual(
      preview.lines.map(
        (line) => cents(line.line_discount_amount) + cents(line.invoice_discount_allocated_amount),
      ),
    );
    expect(actual.items.reduce((total, line) => total + cents(line.discount_amount), 0n)).toBe(
      cents(actual.discount_total),
    );
    const stored = (
      await sql<{
        snapshot_json: {
          lines: { line_id: string; calculation: { invoice_discount_allocated_amount: string } }[];
        };
        input_json: { invoice_discount_amount: string; lines: { line_discount_amount: string }[] };
      }>`SELECT snapshot_json,input_json FROM sales_manual_price_proposals WHERE company_id=${f.company} AND id=${preview.id}`.execute(
        f.db,
      )
    ).rows[0]!;
    expect(
      stored.snapshot_json.lines.map((line) => line.calculation.invoice_discount_allocated_amount),
    ).toEqual(preview.lines.map((line) => line.invoice_discount_allocated_amount));
    expect(stored.input_json.invoice_discount_amount).toBe(invoice);
    expect(stored.input_json.lines.map((line) => line.line_discount_amount)).toEqual(discounts);
    expect(
      (
        await sql<{
          n: string;
        }>`SELECT count(*)::text n FROM sales_manual_price_applications WHERE company_id=${f.company} AND sales_order_id=${order.id}`.execute(
          f.db,
        )
      ).rows[0]!.n,
    ).toBe('1');
    await page.reload();
    await page.getByLabel('Nomor draf', { exact: true }).selectOption(order.id);
    for (let i = 0; i < 2; i++) {
      await browserExpect(page.getByLabel(`Harga usulan baris ${i + 1}`)).toHaveValue(prices[i]!);
      await browserExpect(page.getByLabel(`Diskon nominal baris ${i + 1}`)).toHaveValue(
        discounts[i]!,
      );
    }
    await browserExpect(page.getByLabel('Diskon nominal seluruh draf')).toHaveValue(invoice);
  }

  await fill(rows[0]!, ['10.01', '10.01'], ['0.00', '0.00'], '0.03');
  const tie = await prepare();
  expect(tie.approval_required).toBe(false);
  expect(tie.lines.map((line) => line.invoice_discount_allocated_amount)).toEqual(['0.02', '0.01']);
  await apply();
  await saved(rows[0]!, tie, ['10.01', '10.01'], ['0.00', '0.00'], '0.03');
  proof.cases.push(
    'SB-05: sisa satu sen pada basis seri ke nomor baris pertama; API, DB, snapshot dan reload cocok.',
  );

  await fill(rows[1]!, ['9.50', '10.01'], ['0.10', '0.00'], '0.03');
  const proportional = await prepare();
  expect(proportional.approval_required).toBe(false);
  expect(proportional.lines.map((line) => line.invoice_discount_allocated_amount)).toEqual([
    '0.01',
    '0.02',
  ]);
  expect(proportional.lines.map((line) => line.net_before_tax)).toEqual(['9.39', '9.99']);
  expect(proportional.discount_total).toBe('0.13');
  const desktop = await new AxeBuilder({ page }).analyze();
  expect(desktop.violations).toEqual([]);
  proof.axe.push({ viewport: 'desktop-multiline', violations: desktop.violations });
  await page.screenshot({ path: join(output, 'manual-discount-proportional.png'), fullPage: true });
  proof.screenshots.push('manual-discount-proportional.png');
  await apply();
  await saved(rows[1]!, proportional, ['9.50', '10.01'], ['0.10', '0.00'], '0.03');
  proof.cases.push(
    'SB-03/05/06: harga manual + diskon baris + invoice proporsional; rincian dan header direkonsiliasi setelah reload.',
  );

  await fill(rows[2]!, ['9.50', '9.50'], ['0.30', '0.30'], '0.50');
  const floor = await prepare();
  expect(floor.approval_required).toBe(true);
  expect(floor.lines.map((line) => line.net_before_tax)).toEqual(['8.95', '8.95']);
  await browserExpect(
    page.getByRole('button', { name: 'Terapkan ke draf', exact: true }),
  ).toHaveCount(0);
  expect((await f.reader.detail(f.cashier, rows[2]!.id)).version_no).toBe(1);
  const approvalResponse = page.waitForResponse(
    (r) => r.url().endsWith('/approval-requests') && r.status() === 201,
  );
  await page.getByRole('button', { name: 'Ajukan pemeriksaan', exact: true }).click();
  const approval = (await (await approvalResponse).json()) as { data: { id: string } };
  const reviewBefore = await f.approvals.detail(f.checker, approval.data.id);
  expect(JSON.stringify(reviewBefore)).toContain('invoice_discount_allocated_amount');
  const checkerContext = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const checker = await checkerContext.newPage();
    await login(checker, checkerName);
    await checker.goto(origin + '/approvals/' + approval.data.id);
    await browserExpect(checker.getByRole('button', { name: 'Setujui', exact: true })).toBeVisible({
      timeout: 30000,
    });
    await checker.getByRole('button', { name: 'Setujui', exact: true }).click();
    await checker.getByRole('button', { name: 'Konfirmasi tindakan', exact: true }).click();
    await browserExpect(checker.getByText('Tindakan persetujuan berhasil dicatat.')).toBeVisible({
      timeout: 30000,
    });
  } finally {
    await checkerContext.close();
  }
  await saved(rows[2]!, floor, ['9.50', '9.50'], ['0.30', '0.30'], '0.50');
  proof.cases.push(
    'BR-03.03/SB-06: harga usulan di atas minimum tetapi net diskon di bawah minimum; checker independen menerapkan payload lengkap.',
  );

  await fill(rows[3]!, ['8.00', '8.00'], ['2.00', '2.00'], '3.00');
  const before = await f.reader.detail(f.cashier, rows[3]!.id);
  const denied = page.waitForResponse(
    (r) => r.url().endsWith('/manual-price-proposals') && r.request().method() === 'POST',
  );
  await page.getByRole('button', { name: 'Periksa dan simpan proposal', exact: true }).click();
  expect((await denied).status()).toBe(403);
  await browserExpect(
    page.getByText('Perubahan tidak diizinkan atau melampaui batas kewenangan Anda.'),
  ).toBeVisible();
  expect(await f.reader.detail(f.cashier, rows[3]!.id)).toEqual(before);
  expect(
    (
      await sql<{
        n: string;
      }>`SELECT count(*)::text n FROM sales_manual_price_proposals WHERE company_id=${f.company} AND sales_order_id=${rows[3]!.id}`.execute(
        f.db,
      )
    ).rows[0]!.n,
  ).toBe('0');
  await browserExpect(
    page.getByRole('button', { name: 'Ajukan pemeriksaan', exact: true }),
  ).toHaveCount(0);
  proof.cases.push(
    'SB-06 negatif: gabungan 5,51 melampaui allowance sintetis 5,00; 403, tanpa proposal/aplikasi/perubahan order.',
  );
  await page.setViewportSize({ width: 390, height: 844 });
  const mobile = await new AxeBuilder({ page }).analyze();
  expect(mobile.violations).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  proof.axe.push({ viewport: 'mobile-multiline-denied', violations: mobile.violations });
  await page.screenshot({
    path: join(output, 'manual-discount-denied-mobile.png'),
    fullPage: true,
  });
  proof.screenshots.push('manual-discount-denied-mobile.png');
}
