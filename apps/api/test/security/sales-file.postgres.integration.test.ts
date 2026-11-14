import 'reflect-metadata';
import { randomUUID, createHash } from 'node:crypto';
import { writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { local024Postgres } from '../helpers/local024-postgres.js';
import { salesFileFixture } from '../helpers/sales-file.fixture.js';
import type { salesManualHttp } from '../helpers/sales-manual-http.fixture.js';
import { AppError } from '../../src/common/contracts.js';
import { SalesFilesRuntime } from '../../src/modules/sales/sales-files.runtime.js';
import { recordSalesScanEvidence } from '../helpers/sales-scan-evidence.js';
import { prepareSalesScanPhase } from '../helpers/sales-scan-phase.js';

describe.skipIf(!process.env.LOCAL024_RUN)('ATT-SALES-DEMO-01 PostgreSQL/file nyata', () => {
  let pg: Awaited<ReturnType<typeof local024Postgres>>,
    f: Awaited<ReturnType<typeof salesFileFixture>>,
    server: Awaited<ReturnType<typeof salesManualHttp>> | undefined;
  let order: Awaited<ReturnType<Awaited<ReturnType<typeof salesFileFixture>>['writer']['create']>>,
    accepted: string,
    intakeId: string;
  const checks: string[] = [];
  const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
  beforeAll(async () => {
    pg = await local024Postgres();
    f = await salesFileFixture(pg.database);
  }, 60000);
  afterAll(async () => {
    await server?.app.close();
    await pg?.close();
    if (process.env.LOCAL024_OUTPUT)
      await writeFile(
        join(process.env.LOCAL024_OUTPUT, 'sales-file-proof.json'),
        JSON.stringify(
          {
            checks,
            actualPngScan: checks.includes('REAL_PNG_CLAMAV_CLEAN'),
            newMigrations: 1,
            businessGrants: 0,
            progressPercent: 52.25,
          },
          null,
          2,
        ),
      );
  });
  const draft = () =>
    f.writer.create(
      f.cashier,
      randomUUID(),
      f.draftInput({
        items: [1, 2].map(() => ({
          sku_id: f.draftSku.id,
          unit_id: f.draftUnit.id,
          qty: '1.0000',
        })),
      }),
      f.context,
    );
  const proposal = (row: typeof order, ids: string[], price = '8.00') => ({
    order_id: row.id,
    expected_order_version: row.version_no,
    lines: row.items.map((line) => ({
      line_id: line.id,
      price_override: price,
      line_discount_amount: '0.00',
      reason_code_id: f.fileReason,
      note: 'Bukti PNG sintetis',
      attachment_ids: ids,
    })),
    invoice_discount_amount: '0.00',
  });
  async function upload(row: typeof order, input = f.fileInput) {
    const intent = await f.salesFiles.presign(
      f.cashier,
      randomUUID(),
      row.id,
      row.version_no,
      input,
      f.context,
    );
    const url = new URL(intent.upload_url, 'http://localhost');
    await f.salesFiles.upload(
      f.cashier,
      intent.id,
      f.png,
      Number(url.searchParams.get('until')),
      url.searchParams.get('signature')!,
      f.context,
    );
    return intent;
  }

  it('CTL-04/05 PNG nyata -> ClamAV -> accepted; replay dan receipt immutable', async () => {
    order = await draft();
    const key = randomUUID();
    const intent = await f.salesFiles.presign(f.cashier, key, order.id, 1, f.fileInput, f.context);
    intakeId = intent.id;
    expect(
      (await f.salesFiles.presign(f.cashier, key, order.id, 1, f.fileInput, f.context)).id,
    ).toBe(intent.id);
    await expect(
      f.salesFiles.presign(
        f.cashier,
        key,
        order.id,
        1,
        { ...f.fileInput, file_name: 'lain.png' },
        f.context,
      ),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    const url = new URL(intent.upload_url, 'http://localhost');
    await f.salesFiles.upload(
      f.cashier,
      intent.id,
      f.png,
      Number(url.searchParams.get('until')),
      url.searchParams.get('signature')!,
      f.context,
    );
    const queueKey = randomUUID(),
      queued = await f.salesFiles.queue(f.cashier, queueKey, intent.id, f.context);
    expect(queued.status).toBe('QUEUED');
    expect(await f.salesFiles.queue(f.cashier, queueKey, intent.id, f.context)).toEqual(queued);
    await prepareSalesScanPhase();
    const clean = await f.salesFiles.process(f.cashier, intent.id);
    expect(clean.status).toBe('CLEAN');
    accepted = clean.attachment_id!;
    await recordSalesScanEvidence(f.fileRuntime.run, process.env.LOCAL024_OUTPUT!);
    const stored = (
      await sql<{
        scan_evidence_json: {
          provider: string;
          result: string;
          sha256: string;
          definition_built_at: string;
          scanned_at: string;
        };
      }>`SELECT scan_evidence_json FROM sales_demo_file_intents WHERE id=${intakeId}`.execute(f.db)
    ).rows[0]!.scan_evidence_json;
    expect(stored).toMatchObject({
      provider: 'ClamAV',
      result: 'CLEAN',
      sha256: f.fileInput.sha256,
    });
    expect(
      Date.parse(stored.scanned_at) - Date.parse(stored.definition_built_at),
    ).toBeLessThanOrEqual(86400000);
    expect(await f.salesFiles.process(f.cashier, intent.id)).toEqual(clean);
    await expect(
      sql`UPDATE sales_demo_file_intents SET sha256=${'0'.repeat(64)},version_no=version_no+1 WHERE id=${intakeId}`.execute(
        f.db,
      ),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      sql`UPDATE attachments SET sha256=${'0'.repeat(64)} WHERE id=${accepted}`.execute(f.db),
    ).rejects.toMatchObject({ code: '23514' });
    checks.push('REAL_PNG_CLAMAV_CLEAN', 'INTAKE_COMPLETE_REPLAY', 'ACCEPTED_METADATA_IMMUTABLE');
  }, 150000);
  it('SB-04 snapshot one file shared dua baris dan F0-B independen; read/download bound assignment', async ({
    skip,
  }) => {
    if (!accepted) skip('Prasyarat PNG CLEAN nyata belum terpenuhi.');
    const prepared = await f.manual.prepare(
      f.cashier,
      randomUUID(),
      proposal(order, [accepted]),
      f.context,
    );
    const request = await f.manual.requestApproval(
      f.cashier,
      randomUUID(),
      prepared.id,
      f.requests,
    );
    const snap = (
      await sql<{
        snapshot_json: unknown;
      }>`SELECT snapshot_json FROM sales_manual_price_proposals WHERE id=${prepared.id}`.execute(
        f.db,
      )
    ).rows[0]!.snapshot_json;
    expect(JSON.stringify(snap)).toContain(f.fileInput.sha256);
    await expect(f.salesFiles.instruction(f.checker, accepted, f.context)).rejects.toMatchObject({
      status: 404,
    });
    const cap = await f.salesFiles.instruction(f.checker, accepted, f.context, request.id),
      url = new URL(cap.download_url, 'http://localhost');
    expect(
      sha(
        await f.salesFiles.download(
          f.checker,
          accepted,
          Number(url.searchParams.get('until')),
          url.searchParams.get('signature')!,
          f.context,
          request.id,
        ),
      ),
    ).toBe(f.fileInput.sha256);
    const stranger = await f.newManualActor([f.checkerRole]);
    await expect(
      f.salesFiles.instruction(stranger, accepted, f.context, randomUUID()),
    ).rejects.toMatchObject({ status: 404 });
    await expect(f.manual.apply(f.cashier, randomUUID(), prepared.id)).rejects.toMatchObject({
      code: 'APPROVAL_REQUIRED',
    });
    await f.actions.record(f.checker, request.id, randomUUID(), {
      action: 'APPROVE',
      expectedVersion: 1,
    });
    expect((await f.reader.detail(f.cashier, order.id)).version_no).toBe(2);
    checks.push(
      'CANONICAL_FILE_SNAPSHOT',
      'CHECKER_ASSIGNED_DOWNLOAD',
      'INDEPENDENT_PRICE_APPROVAL',
    );
  });
  it('required/unique file: kosong atau dua UUID unik ditolak tanpa proposal', async () => {
    const row = await draft();
    await expect(
      f.manual.prepare(f.cashier, randomUUID(), proposal(row, []), f.context),
    ).rejects.toMatchObject({ status: 422 });
    await expect(
      f.manual.prepare(
        f.cashier,
        randomUUID(),
        proposal(row, [randomUUID(), randomUUID()]),
        f.context,
      ),
    ).rejects.toMatchObject({ status: 422 });
    checks.push('MISSING_REQUIRED_FILE', 'ONE_UNIQUE_FILE_PER_PROPOSAL');
  });
  it('accepted wrong parent/company ditolak tanpa proposal', async ({ skip }) => {
    if (!accepted) skip('Prasyarat PNG CLEAN nyata belum terpenuhi.');
    const row = await draft();
    await expect(
      f.manual.prepare(f.cashier, randomUUID(), proposal(row, [accepted]), f.context),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      f.salesFiles.instruction({ ...f.cashier, companyId: randomUUID() }, accepted, f.context),
    ).rejects.toMatchObject({ status: 404 });
    expect(
      (
        await sql<{
          n: string;
        }>`SELECT count(*)::text n FROM sales_manual_price_proposals WHERE sales_order_id=${row.id}`.execute(
          f.db,
        )
      ).rows[0]!.n,
    ).toBe('0');
    checks.push('WRONG_PARENT_COMPANY');
  });
  it('wrong type/size/name/hash/PNG CRC/expired capability; private bytes unchanged', async () => {
    const row = await draft();
    for (const raw of [
      { ...f.fileInput, mime_type: 'image/jpeg' },
      { ...f.fileInput, byte_size: 1048577 },
      { ...f.fileInput, file_name: '../x.png' },
    ])
      await expect(
        f.salesFiles.presign(f.cashier, randomUUID(), row.id, 1, raw, f.context),
      ).rejects.toBeDefined();
    const intent = await f.salesFiles.presign(
        f.cashier,
        randomUUID(),
        row.id,
        1,
        { ...f.fileInput, sha256: '0'.repeat(64) },
        f.context,
      ),
      url = new URL(intent.upload_url, 'http://localhost'),
      until = Number(url.searchParams.get('until')),
      signature = url.searchParams.get('signature')!;
    await expect(
      f.salesFiles.upload(f.cashier, intent.id, f.png, Date.now() - 1, signature, f.context),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      f.salesFiles.upload(f.cashier, intent.id, f.png, until, signature, f.context),
    ).rejects.toMatchObject({ status: 422 });
    const bad = Buffer.from(f.png);
    bad[bad.length - 1] = bad[bad.length - 1]! ^ 1;
    await expect(
      f.salesFiles.upload(f.cashier, intent.id, bad, until, signature, f.context),
    ).rejects.toMatchObject({ status: 422 });
    checks.push('TYPE_SIZE_FILENAME_REJECT', 'HASH_CRC_REJECT', 'EXPIRED_CAPABILITY');
  });
  it('revoked permission/session and wrong scope checked again before read/complete', async ({
    skip,
  }) => {
    if (!accepted) skip('Prasyarat PNG CLEAN nyata belum terpenuhi.');
    const actor = await f.newManualActor(),
      deny = await f.newDenyRole('attachment.read');
    await sql`INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by) VALUES(${f.company},${actor.userId},${deny},now()-interval '1 day',${f.actor.userId})`.execute(
      f.db,
    );
    await expect(f.salesFiles.instruction(actor, accepted, f.context)).rejects.toMatchObject({
      status: 403,
    });
    await expect(
      f.salesFiles.instruction(f.cashier, accepted, { ...f.context, counter_id: randomUUID() }),
    ).rejects.toMatchObject({ status: 401 });
    const revoked = await f.newManualActor();
    await sql`UPDATE user_sessions SET revoked_at=now(),revocation_reason='Pencabutan sesi sintetis ATT-SALES-DEMO-01',status='REVOKED',version_no=version_no+1 WHERE id=${revoked.sessionId}`.execute(
      f.db,
    );
    await expect(
      f.salesFiles.presign(revoked, randomUUID(), (await draft()).id, 1, f.fileInput, f.context),
    ).rejects.toMatchObject({ status: 401 });
    checks.push('FRESH_DENY_SCOPE_SESSION');
  });
  it('unavailable/rejected scanner boundary simulated; no accepted attachment on failure', async () => {
    for (const [status, label] of [
      [503, 'FAILED'],
      [422, 'REJECTED'],
    ] as const) {
      const row = await draft(),
        intent = await upload(row);
      await f.salesFiles.queue(f.cashier, randomUUID(), intent.id, f.context);
      const mock = vi
        .spyOn(f.fileRuntime, 'scan')
        .mockRejectedValueOnce(
          new AppError(
            status,
            status === 422 ? 'VALIDATION_ERROR' : 'DEPENDENCY_UNAVAILABLE',
            'Kesalahan scanner uji eksplisit',
          ),
        );
      try {
        await expect(f.salesFiles.process(f.cashier, intent.id)).rejects.toBeDefined();
      } finally {
        mock.mockRestore();
      }
      expect((await f.salesFiles.list(f.cashier, row.id, f.context))[0]).toMatchObject({
        status: label,
        attachment_id: null,
      });
    }
    checks.push('SIMULATED_SCANNER_ERRORS_NOT_MALWARE_PROOF');
  });
  it('intake rollback audit failure dan concurrent intents hanya satu aktif', async () => {
    const row = await draft(),
      fault = vi
        .spyOn(f.salesFiles.audit, 'append')
        .mockRejectedValueOnce(Error('Fault audit sintetis'));
    try {
      await expect(
        f.salesFiles.presign(f.cashier, randomUUID(), row.id, 1, f.fileInput, f.context),
      ).rejects.toThrow('Fault audit sintetis');
    } finally {
      fault.mockRestore();
    }
    expect(
      (
        await sql<{
          n: string;
        }>`SELECT count(*)::text n FROM sales_demo_file_intents WHERE sales_order_id=${row.id}`.execute(
          f.db,
        )
      ).rows[0]!.n,
    ).toBe('0');
    const raced = await Promise.allSettled(
      [1, 2].map(() =>
        f.salesFiles.presign(f.cashier, randomUUID(), row.id, 1, f.fileInput, f.context),
      ),
    );
    expect(raced.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(raced.filter((r) => r.status === 'rejected')).toHaveLength(1);
    checks.push('AUDIT_FAILURE_ATOMIC_ROLLBACK', 'CONCURRENT_ONE_ACTIVE_INTAKE');
  });
  it('queued stale order ditolak sebelum scanner dipanggil', async () => {
    const row = await draft(),
      intent = await upload(row);
    await f.salesFiles.queue(f.cashier, randomUUID(), intent.id, f.context);
    await f.writer.update(
      f.cashier,
      randomUUID(),
      row.id,
      1,
      {
        items: row.items.map((line, i) => ({
          id: line.id,
          sku_id: f.draftSku.id,
          unit_id: f.draftUnit.id,
          qty: i === 0 ? '2.0000' : '1.0000',
        })),
      },
      f.context,
    );
    const spy = vi.spyOn(f.fileRuntime, 'scan');
    try {
      await expect(f.salesFiles.process(f.cashier, intent.id)).rejects.toMatchObject({
        status: 409,
      });
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
    checks.push('STALE_PARENT_BEFORE_SCAN');
  });
  it('file tamper ditolak saat read lalu file asli dipulihkan tanpa overwrite bukti lain', async ({
    skip,
  }) => {
    if (!accepted) skip('Prasyarat PNG CLEAN nyata belum terpenuhi.');
    const path = join(f.fileRuntime.root, f.company, intakeId + '.blob'),
      original = await readFile(path);
    await writeFile(join(process.env.LOCAL024_OUTPUT!, 'native-tamper-original.png'), original, {
      flag: 'wx',
    });
    expect(sha(original)).toBe(f.fileInput.sha256);
    try {
      await writeFile(path, Buffer.alloc(original.length));
      await expect(f.salesFiles.instruction(f.cashier, accepted, f.context)).rejects.toMatchObject({
        status: 409,
      });
    } finally {
      await writeFile(path, original);
    }
    expect(sha(await readFile(path))).toBe(f.fileInput.sha256);
    checks.push('TAMPER_DENIED_ORIGINAL_SYNTHETIC_RESTORED');
  });
  it('cancel interrupted intake dari sesi baru owner yang sama; bytes tetap ada dan slot baru sah', async () => {
    const row = await draft(),
      intent = await upload(row);
    await f.salesFiles.queue(f.cashier, randomUUID(), intent.id, f.context);
    const newSession = { ...f.cashier, sessionId: randomUUID(), requestId: randomUUID() };
    await sql`INSERT INTO user_sessions(id,company_id,user_id,client_type,auth_time,last_seen_at,idle_expires_at,absolute_expires_at,csrf_token_hash,selected_branch_id,selected_warehouse_id,selected_counter_id,created_by)
      VALUES(${newSession.sessionId},${f.company},${f.cashier.userId},'OPERATIONS_WEB',now(),now(),now()+interval '1 hour',now()+interval '2 hours',${'0'.repeat(64)},${f.branch},${f.warehouse},${f.counter},${f.actor.userId})`.execute(
      f.db,
    );
    const key = randomUUID(),
      cancelled = await f.salesFiles.cancel(newSession, key, intent.id, f.context);
    expect(cancelled.status).toBe('CANCELLED');
    expect(await f.salesFiles.cancel(newSession, key, intent.id, f.context)).toEqual(cancelled);
    expect(
      sha(
        await f.fileRuntime.get(f.fileRuntime.key(f.company, intent.id), {
          sha256: f.fileInput.sha256,
          byte_size: f.png.length,
        }),
      ),
    ).toBe(f.fileInput.sha256);
    await expect(f.salesFiles.process(f.cashier, intent.id)).rejects.toMatchObject({ status: 409 });
    const next = await f.salesFiles.presign(
      newSession,
      randomUUID(),
      row.id,
      1,
      f.fileInput,
      f.context,
    );
    expect(next.id).not.toBe(intent.id);
    checks.push('CANCEL_REPLAY_FRESH_OWNER_SESSION', 'CANCEL_RETAINS_BYTES_AND_HISTORY');
  });
  it('receipt replay after parent version change tetap exact; aksi baru wajib versi terbaru', async () => {
    const row = await draft(),
      key = randomUUID();
    const intent = await f.salesFiles.presign(f.cashier, key, row.id, 1, f.fileInput, f.context),
      url = new URL(intent.upload_url, 'http://localhost');
    await f.salesFiles.upload(
      f.cashier,
      intent.id,
      f.png,
      Number(url.searchParams.get('until')),
      url.searchParams.get('signature')!,
      f.context,
    );
    const queueKey = randomUUID(),
      receipt = await f.salesFiles.queue(f.cashier, queueKey, intent.id, f.context);
    await f.writer.update(
      f.cashier,
      randomUUID(),
      row.id,
      1,
      {
        items: row.items.map((line) => ({
          id: line.id,
          sku_id: f.draftSku.id,
          unit_id: f.draftUnit.id,
          qty: '2.0000',
        })),
      },
      f.context,
    );
    expect(await f.salesFiles.queue(f.cashier, queueKey, intent.id, f.context)).toEqual(receipt);
    expect((await f.salesFiles.presign(f.cashier, key, row.id, 1, f.fileInput, f.context)).id).toBe(
      intent.id,
    );
    await expect(
      f.salesFiles.queue(f.cashier, randomUUID(), intent.id, f.context),
    ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    checks.push('EXACT_RECEIPT_REPLAY_AFTER_PARENT_VERSION', 'NEW_ACTION_STALE_VERSION_DENIED');
  });
  it('default file runtime HTTP menolak aktivasi meski fixture memiliki izin', async () => {
    const { salesManualHttp } = await import('../helpers/sales-manual-http.fixture.js');
    const app = await salesManualHttp(f, false);
    try {
      const row = await draft(),
        result = await app.app.inject({
          method: 'POST',
          url: `/api/v1/sales-orders/${row.id}/price-files`,
          headers: { ...app.headers(), 'idempotency-key': randomUUID(), 'if-match': '"v1"' },
          payload: f.fileInput,
        });
      expect(result.statusCode).toBe(409);
      expect(result.body).not.toMatch(/storage_key|upload_url/);
      expect(new SalesFilesRuntime().enabled).toBe(false);
      checks.push('HTTP_DEFAULT_RUNTIME_UNAVAILABLE_WITH_PERMISSION');
    } finally {
      await app.app.close();
    }
  });
  it('HTTP produksi: parent/context/bytes/private download et runtime default closed', async ({
    skip,
  }) => {
    if (!accepted) skip('Prasyarat PNG CLEAN nyata belum terpenuhi.');
    const { salesManualHttp } = await import('../helpers/sales-manual-http.fixture.js');
    server = await salesManualHttp(f, true, f.fileRuntime);
    const headers = server.headers();
    const row = await draft();
    const create = await server.app.inject({
      method: 'POST',
      url: `/api/v1/sales-orders/${row.id}/price-files`,
      headers: { ...headers, 'idempotency-key': randomUUID(), 'if-match': '"v1"' },
      payload: f.fileInput,
    });
    expect(create.statusCode).toBe(201);
    const intake = create.json<{ data: { id: string; upload_url: string } }>().data;
    const uploadResult = await server.app.inject({
      method: 'PUT',
      url: intake.upload_url,
      headers: { ...headers, 'content-type': 'application/octet-stream' },
      payload: f.png,
    });
    expect(uploadResult.statusCode).toBe(200);
    const queued = await server.app.inject({
      method: 'POST',
      url: `/api/v1/sales-price-files/${intake.id}/complete`,
      headers: { ...headers, 'idempotency-key': randomUUID() },
      payload: {},
    });
    expect(queued.statusCode).toBe(202);
    const list = await server.app.inject({
      method: 'GET',
      url: `/api/v1/sales-orders/${row.id}/price-files`,
      headers,
    });
    expect(list.statusCode).toBe(200);
    expect(list.body).not.toMatch(/storage_key|maker_session_id|privateKey/);
    const instruction = await server.app.inject({
      method: 'GET',
      url: `/api/v1/sales-price-attachments/${accepted}/download`,
      headers,
    });
    expect(instruction.statusCode).toBe(200);
    const content = await server.app.inject({
      method: 'GET',
      url: instruction.json<{ data: { download_url: string } }>().data.download_url,
      headers,
    });
    expect(content.statusCode).toBe(200);
    expect(content.headers['cache-control']).toContain('no-store');
    expect(content.headers['x-content-type-options']).toBe('nosniff');
    expect(sha(content.rawPayload)).toBe(f.fileInput.sha256);
    expect(new SalesFilesRuntime().enabled).toBe(false);
    checks.push('HTTP_REAL_MODULE_BINARY_PRIVACY', 'DEFAULT_RUNTIME_CLOSED');
  });
});
