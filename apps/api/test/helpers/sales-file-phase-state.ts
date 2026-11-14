import { generateKeyPairSync } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { loadApiConfig } from '@tbpsr/config';
import type { Database } from '@tbpsr/database';
import { AccessPolicyService } from '../../src/modules/identity-access/access-policy.service.js';
import { AuditService } from '../../src/modules/audit/audit.service.js';
import { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';
import { OutboxService } from '../../src/modules/outbox/outbox.service.js';
import { ApprovalReadService } from '../../src/modules/approvals/approval-read.service.js';
import { ApprovalSubjectAdapterRegistry } from '../../src/modules/approvals/approval-subject-adapter.js';
import { PricingService } from '../../src/modules/pricing/pricing.service.js';
import { PricingResolverService } from '../../src/modules/pricing/pricing-resolver.service.js';
import { SalesDraftRuntime } from '../../src/modules/sales/sales-draft-runtime.js';
import { SalesFilesRuntime } from '../../src/modules/sales/sales-files.runtime.js';
import { SalesFileService } from '../../src/modules/sales/sales-file.service.js';
import { SalesReadService } from '../../src/modules/sales/sales-read.service.js';
import { SalesDraftWriteService } from '../../src/modules/sales/sales-draft-write.service.js';
import { DocumentNumberService } from '../../src/modules/purchasing/document-number.service.js';
import { syntheticPng, type salesFileFixture } from './sales-file.fixture.js';

type F = Awaited<ReturnType<typeof salesFileFixture>>;
export type SalesFileBrowserFixture = Pick<
  F,
  | 'db'
  | 'company'
  | 'cashier'
  | 'checker'
  | 'actor'
  | 'branch'
  | 'warehouse'
  | 'counter'
  | 'context'
  | 'fileReason'
  | 'fileInput'
  | 'runtime'
  | 'fileRuntime'
  | 'salesFiles'
  | 'reader'
  | 'writer'
  | 'draftInput'
  | 'config'
  | 'png'
  | 'draftSku'
  | 'draftUnit'
>;
type Saved = Pick<
  F,
  | 'company'
  | 'cashier'
  | 'checker'
  | 'actor'
  | 'branch'
  | 'warehouse'
  | 'counter'
  | 'context'
  | 'fileReason'
  | 'fileInput'
  | 'draftSku'
  | 'draftUnit'
> & {
  run: string;
  rows: Awaited<ReturnType<F['writer']['create']>>[];
  draft: ReturnType<F['draftInput']>;
};
const statePath = () => join(process.env.LOCAL024_OUTPUT!, 'sales-file-phase-state.json');
export async function saveSalesFilePhase(f: SalesFileBrowserFixture, rows: Saved['rows']) {
  const state: Saved = {
    run: process.env.LOCAL024_RUN!,
    company: f.company,
    cashier: f.cashier,
    checker: f.checker,
    actor: f.actor,
    branch: f.branch,
    warehouse: f.warehouse,
    counter: f.counter,
    context: f.context,
    fileReason: f.fileReason,
    fileInput: f.fileInput,
    draftSku: f.draftSku,
    draftUnit: f.draftUnit,
    rows,
    draft: f.draftInput(),
  };
  // Hanya identitas fixture dan parent. Tidak menyimpan password, JWT atau key config.
  await writeFile(statePath(), JSON.stringify(state, null, 2), { flag: 'wx' });
}
export async function readSalesFilePhase() {
  const state = JSON.parse(await readFile(statePath(), 'utf8')) as Saved;
  if (
    state.run !== process.env.LOCAL024_RUN ||
    state.cashier.companyId !== state.company ||
    state.checker.companyId !== state.company
  )
    throw Error('Checkpoint fixture bukan milik run ini.');
  return state;
}
export async function restoreSalesFilePhase(db: Database) {
  const saved = await readSalesFilePhase();
  const runtime = await SalesDraftRuntime.verifiedDemo(
    db,
    process.env.PRICING_TEST_DATABASE_URL!,
    saved.run,
  );
  const fileRuntime = await SalesFilesRuntime.verifiedDemo(
    db,
    process.env.PRICING_TEST_DATABASE_URL!,
    saved.run,
    process.env.TBPSR_DEMO_CLAM_VOLUME!,
  );
  const access = new AccessPolicyService(db),
    audit = new AuditService(),
    idem = new IdempotencyService(),
    outbox = new OutboxService();
  const registry = new ApprovalSubjectAdapterRegistry(),
    approvals = new ApprovalReadService(db, registry, access);
  const salesFiles = new SalesFileService(
    db,
    access,
    audit,
    outbox,
    idem,
    approvals,
    runtime,
    fileRuntime,
  );
  const pricing = new PricingResolverService(new PricingService(db, access, audit, idem, outbox));
  const writer = new SalesDraftWriteService(
    db,
    access,
    audit,
    idem,
    outbox,
    pricing,
    new DocumentNumberService(audit),
    runtime,
  );
  const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const config = loadApiConfig({
    NODE_ENV: 'test',
    APP_ENV: 'test',
    DATABASE_URL: 'postgresql://test@localhost/test',
    API_ALLOWED_ORIGINS: 'https://ops.test',
    TRUSTED_PROXY_CIDRS: '127.0.0.1/32',
    JWT_ISSUER: 'https://api.test',
    JWT_AUDIENCE: 'tbpsr-test',
    JWT_PRIVATE_KEY_PEM: pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    JWT_PUBLIC_KEY_PEM: pair.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    TOKEN_HMAC_KEY_ID: 'test',
    TOKEN_HMAC_KEY_BASE64: Buffer.alloc(32, 1).toString('base64'),
    ENCRYPTION_KEY_ID: 'test',
    ENCRYPTION_KEY_BASE64: Buffer.alloc(32, 2).toString('base64'),
    PASSWORD_PEPPER_ID: 'test',
    PASSWORD_PEPPER: 'isolated-customer-fixture-only',
  });
  const f: SalesFileBrowserFixture = {
    ...saved,
    db,
    config,
    runtime,
    fileRuntime,
    salesFiles,
    writer,
    reader: new SalesReadService(db, access, runtime),
    png: syntheticPng(),
    draftInput: (changes = {}) => ({ ...saved.draft, ...changes }),
  };
  return { f, rows: saved.rows };
}
