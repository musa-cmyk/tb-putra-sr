import { Injectable } from '@nestjs/common';
import { sql, type Transaction } from 'kysely';
import type { Database, DatabaseSchema } from '@tbpsr/database';
import { AppError } from '../../common/contracts.js';

@Injectable()
export class SalesDraftRuntime {
  private target: { name: string; run: string } | null = null;
  get available() {
    return this.target !== null;
  }

  // Tidak ada flag/env/endpoint untuk mengaktifkan writer pada runtime usaha.
  // Bootstrap test harus membuktikan loopback, nama target dan marker sebelum override provider.
  static async verifiedDemo(db: Database, address: string, run: string) {
    const url = new URL(address);
    if (
      !/^\d{17}_[a-f0-9]{6}$/.test(run) ||
      !['127.0.0.1', 'localhost'].includes(url.hostname) ||
      url.pathname !== '/pricing_test_local024_' + run
    )
      throw new AppError(409, 'DEPENDENCY_UNAVAILABLE', 'Target writer DEMO tidak sah.');
    const runtime = new SalesDraftRuntime();
    runtime.target = { name: url.pathname.slice(1), run };
    await db.transaction().execute((trx) => runtime.assert(trx));
    return runtime;
  }
  async assert(trx: Transaction<DatabaseSchema>) {
    if (!this.target)
      throw new AppError(
        409,
        'DEPENDENCY_UNAVAILABLE',
        'Writer DRAFT DEMO tidak aktif pada lingkungan ini.',
      );
    const result = await sql<{
      name: string;
      marker: string | null;
    }>`SELECT current_database() name,shobj_description(oid,'pg_database') marker FROM pg_database WHERE datname=current_database()`.execute(
      trx,
    );
    let marker: { purpose?: string; run?: string } | null = null;
    try {
      marker = JSON.parse(result.rows[0]?.marker ?? 'null') as {
        purpose?: string;
        run?: string;
      } | null;
    } catch {
      /* marker salah tetap tertutup */
    }
    if (
      result.rows[0]?.name !== this.target.name ||
      marker?.purpose !== 'local024-draft-disposable' ||
      marker.run !== this.target.run
    )
      throw new AppError(
        409,
        'DEPENDENCY_UNAVAILABLE',
        'Ownership database DRAFT DEMO tidak cocok.',
      );
  }
}
