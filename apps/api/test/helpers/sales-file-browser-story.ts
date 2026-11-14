import { randomUUID, createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sql } from 'kysely';
import { expect } from 'vitest';
import { expect as browserExpect, type Browser, type Page } from '@playwright/test';
import { AxeBuilder } from '@axe-core/playwright';
import type { SalesFileBrowserFixture } from './sales-file-phase-state.js';
import { recordSalesScanEvidence } from './sales-scan-evidence.js';
import { prepareSalesScanPhase } from './sales-scan-phase.js';

type Fixture = SalesFileBrowserFixture;
type Order = Awaited<ReturnType<Fixture['writer']['create']>>;
interface Input {
  f: Fixture;
  rows: Order[];
  page: Page;
  login: (page: Page, username: string) => Promise<void>;
  checkerName: string;
  origin: string;
  output: string;
  proof: { cases: string[]; screenshots: string[]; axe: unknown[] };
  pause: () => Promise<void>;
  resume: () => Promise<Page>;
  browser: () => Browser;
}
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
export async function salesFileBrowserStory(input: Input) {
  const { f, rows, login, checkerName, origin, output, proof } = input;
  let page = input.page;
  const order = rows[0]!;
  async function open(p: Page) {
    await p.goto(origin + '/sales/manual-pricing');
    await p.getByLabel('Nomor draf', { exact: true }).selectOption(order.id);
    await browserExpect(p.getByLabel('Harga usulan baris 2')).toHaveValue('10.01');
  }
  const downloadOnly = process.env.ATT_SALES_PHASE === 'download-review';
  const reviewPhase = process.env.ATT_SALES_PHASE === 'review' || downloadOnly;
  let intakeId: string;
  let approvalId = '';
  let accepted: { status: string; attachment_id: string };
  if (reviewPhase) {
    const phase = JSON.parse(
      await readFile(join(output, 'sales-file-scanned-phase.json'), 'utf8'),
    ) as { run: string; intakeId: string; accepted: typeof accepted };
    expect(phase.run).toBe(process.env.LOCAL024_RUN);
    intakeId = phase.intakeId;
    accepted = phase.accepted;
  } else {
    await open(page);
    await page.getByLabel('Alasan baris 1', { exact: true }).selectOption(f.fileReason);
    await browserExpect(
      page.getByRole('button', { name: 'Periksa dan simpan proposal', exact: true }),
    ).toBeDisabled();
    await page.getByLabel('Berkas PNG', { exact: true }).setInputFiles({
      name: 'salah.jpg',
      mimeType: 'image/jpeg',
      buffer: Buffer.from('bukan gambar'),
    });
    await page
      .getByRole('button', { name: 'Unggah dan ajukan pemeriksaan berkas', exact: true })
      .click();
    await browserExpect(page.getByText('Pilih satu PNG maksimal 1 MiB.')).toBeVisible();
    proof.cases.push(
      'Browser menolak tipe yang salah sebelum intake; file wajib belum bisa dipakai.',
    );
    await page
      .getByLabel('Berkas PNG', { exact: true })
      .setInputFiles({ name: f.fileInput.file_name, mimeType: 'image/png', buffer: f.png });
    const queuedResponse = page.waitForResponse(
      (r) => r.url().endsWith('/complete') && r.request().method() === 'POST' && r.status() === 202,
    );
    await page
      .getByRole('button', { name: 'Unggah dan ajukan pemeriksaan berkas', exact: true })
      .click();
    const queued = (await (await queuedResponse).json()) as {
      data: { id: string; status: string };
    };
    expect(queued.data.status).toBe('QUEUED');
    intakeId = queued.data.id;
    await browserExpect(page.getByText(/Menunggu pemeriksaan lokal/)).toBeVisible();
    await browserExpect(
      page.getByRole('button', { name: 'Periksa dan simpan proposal', exact: true }),
    ).toBeDisabled();
    await page.screenshot({ path: join(output, 'sales-file-queued.png'), fullPage: true });
    proof.screenshots.push('sales-file-queued.png');
    const queuedAxe = await new AxeBuilder({ page }).analyze();
    expect(queuedAxe.violations).toEqual([]);
    proof.axe.push({ viewport: 'desktop-queued-file', violations: queuedAxe.violations });
    await page.setViewportSize({ width: 390, height: 844 });
    const queuedMobile = await new AxeBuilder({ page }).analyze();
    expect(queuedMobile.violations).toEqual([]);
    proof.axe.push({ viewport: 'phone-queued-file', violations: queuedMobile.violations });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    await page.screenshot({ path: join(output, 'sales-file-queued-phone.png'), fullPage: true });
    proof.screenshots.push('sales-file-queued-phone.png');
    await input.pause();
    if (process.env.ATT_SALES_QUEUE_ONLY === 'true' || process.env.ATT_SALES_PHASE === 'upload') {
      if (process.env.ATT_SALES_PHASE === 'upload')
        await writeFile(
          join(output, 'sales-file-uploaded-phase.json'),
          JSON.stringify({ run: process.env.LOCAL024_RUN, intakeId }),
          { flag: 'wx' },
        );
      proof.cases.push(
        'PARTIAL: upload/quarantine/queue browser terbukti; scan, accepted, F0-B file dan recovery BELUM DIJALANKAN.',
      );
      return null;
    }
    const maker = (
      await sql<{
        maker_session_id: string;
        maker_security_epoch: number;
      }>`SELECT maker_session_id,maker_security_epoch FROM sales_demo_file_intents WHERE company_id=${f.company} AND id=${queued.data.id}`.execute(
        f.db,
      )
    ).rows[0]!;
    const backgroundActor = {
      ...f.cashier,
      sessionId: maker.maker_session_id,
      securityEpoch: maker.maker_security_epoch,
      requestId: randomUUID(),
    };
    await prepareSalesScanPhase();
    const result = await f.salesFiles.process(backgroundActor, queued.data.id);
    expect(result.attachment_id).toBeTruthy();
    accepted = { status: result.status, attachment_id: result.attachment_id! };
    expect(accepted.status).toBe('CLEAN');
    await recordSalesScanEvidence(f.fileRuntime.run, output);
    proof.cases.push(
      'Upload/complete browser nyata dipersistenkan; Chromium/Next ditutup sebelum ClamAV nyata, tanpa logout atau grant tambahan.',
    );
    page = await input.resume();
    await login(page, f.cashier.userId);
  }
  if (!downloadOnly) {
    await open(page);
    await browserExpect(
      page.getByText(f.fileInput.file_name + ': Lolos pemeriksaan'),
    ).toBeVisible();
    await page
      .getByLabel('Bukti yang sudah diperiksa', { exact: true })
      .selectOption(accepted.attachment_id);
    for (let i = 1; i <= 2; i++) {
      await page.getByLabel(`Harga usulan baris ${i}`).fill('8.00');
      await page.getByLabel(`Alasan baris ${i}`, { exact: true }).selectOption(f.fileReason);
      await page
        .getByLabel(`Catatan baris ${i} (wajib)`, { exact: true })
        .fill('Bukti PNG untuk dua baris sintetis');
    }
    async function download(p: Page, name: string) {
      const event = p.waitForEvent('download');
      await p.getByRole('button', { name, exact: true }).click();
      const file = await event;
      expect(sha(await readFile(await file.path()))).toBe(f.fileInput.sha256);
    }
    await download(page, 'Unduh bukti terpilih');
    const previewResponse = page.waitForResponse(
      (r) => r.url().endsWith('/manual-price-proposals') && r.status() === 201,
    );
    await page.getByRole('button', { name: 'Periksa dan simpan proposal', exact: true }).click();
    const preview = (await (await previewResponse).json()) as {
      data: { id: string; approval_required: boolean };
    };
    expect(preview.data.approval_required).toBe(true);
    const snapshot = (
      await sql<{
        snapshot_json: unknown;
      }>`SELECT snapshot_json FROM sales_manual_price_proposals WHERE id=${preview.data.id}`.execute(
        f.db,
      )
    ).rows[0]!.snapshot_json;
    expect(JSON.stringify(snapshot)).toContain(accepted.attachment_id);
    expect(JSON.stringify(snapshot)).toContain(f.fileInput.sha256);
    const axe = await new AxeBuilder({ page }).analyze();
    expect(axe.violations).toEqual([]);
    proof.axe.push({ viewport: 'desktop-accepted-file', violations: axe.violations });
    await page.screenshot({ path: join(output, 'sales-file-price-preview.png'), fullPage: true });
    proof.screenshots.push('sales-file-price-preview.png');
    const requestResponse = page.waitForResponse(
      (r) =>
        r.url().endsWith('/approval-requests') &&
        r.request().method() === 'POST' &&
        r.status() === 201,
    );
    await page.getByRole('button', { name: 'Ajukan pemeriksaan', exact: true }).click();
    const approval = (await (await requestResponse).json()) as { data: { id: string } };
    approvalId = approval.data.id;
    await page.context().close();
    const checkerContext = await input
        .browser()
        .newContext({ viewport: { width: 1280, height: 900 } }),
      checker = await checkerContext.newPage();
    try {
      await login(checker, checkerName);
      await checker.goto(origin + '/approvals/' + approval.data.id);
      await browserExpect(
        checker.getByRole('button', { name: 'Unduh bukti harga 1', exact: true }),
      ).toBeVisible({ timeout: 30000 });
      await download(checker, 'Unduh bukti harga 1');
      await checker.getByRole('button', { name: 'Setujui', exact: true }).click();
      await checker.getByRole('button', { name: 'Konfirmasi tindakan', exact: true }).click();
      await browserExpect(checker.getByText('Tindakan persetujuan berhasil dicatat.')).toBeVisible({
        timeout: 30000,
      });
    } finally {
      await checkerContext.close();
    }
    expect((await f.reader.detail(f.cashier, order.id)).version_no).toBe(2);
    proof.cases.push(
      'Sesudah login kembali, satu PNG accepted dipakai dua baris; maker dan checker assigned mengunduh hash yang sama; F0-B menerapkan payload lengkap.',
    );
  }
  if (downloadOnly) await page.setViewportSize({ width: 390, height: 844 });
  else {
    const makerContext = await input
      .browser()
      .newContext({ viewport: { width: 390, height: 844 } });
    page = await makerContext.newPage();
    await login(page, f.cashier.userId);
  }
  await page.goto(origin + '/sales/manual-pricing');
  await page.getByLabel('Nomor draf', { exact: true }).selectOption(order.id);
  await browserExpect(page.getByLabel('Harga usulan baris 1')).toHaveValue('8.00');
  await page
    .getByLabel('Bukti yang sudah diperiksa', { exact: true })
    .selectOption(accepted.attachment_id);
  const path = join(f.fileRuntime.root, f.company, intakeId + '.blob');
  const original = await readFile(path);
  await writeFile(
    join(
      output,
      downloadOnly ? 'sales-file-download-tamper-original.png' : 'sales-file-tamper-original.png',
    ),
    original,
    { flag: 'wx' },
  );
  try {
    await writeFile(path, Buffer.alloc(original.length));
    const denied = page.waitForResponse(
      (r) =>
        r.url().includes('/sales-price-attachments/') &&
        r.url().includes('/download') &&
        r.status() === 409,
    );
    await page.getByRole('button', { name: 'Unduh bukti terpilih', exact: true }).click();
    await denied;
  } finally {
    await writeFile(path, original);
  }
  const successfulDownload = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Unduh bukti terpilih', exact: true }).click();
  expect(sha(await readFile(await (await successfulDownload).path()))).toBe(f.fileInput.sha256);
  if (downloadOnly)
    await browserExpect(page.getByText('Object sumber berubah', { exact: true })).toHaveCount(0);
  const mobile = await new AxeBuilder({ page }).analyze();
  expect(mobile.violations).toEqual([]);
  proof.axe.push({ viewport: 'phone-file-reload', violations: mobile.violations });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  const screenshot = downloadOnly
    ? 'sales-file-download-recovered-phone.png'
    : 'sales-file-reloaded-phone.png';
  await page.screenshot({ path: join(output, screenshot), fullPage: true });
  proof.screenshots.push(screenshot);
  proof.cases.push(
    'Ponsel membaca harga tersimpan; file sintetis yang ditamper ditolak 409, bytes asli dipulihkan dari cadangan lalu hash unduhan cocok.',
  );
  await input.pause();
  return {
    attachmentId: accepted.attachment_id,
    approvalId,
    intakeId,
  };
}
