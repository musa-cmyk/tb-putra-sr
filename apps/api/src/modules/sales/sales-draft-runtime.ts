import { Injectable } from '@nestjs/common';
import { sql, type Transaction } from 'kysely';
import type { Database, DatabaseSchema } from '@tbpsr/database';
import { AppError } from '../../common/contracts.js';
import {
  readSalesLiveActivation,
  type SalesLiveActivation,
} from './sales-runtime-activation.service.js';

/** DEMO: verified synthetic LOCAL024 database. LIVE: approved business activation (SIP-05). */
export type SalesRuntimeMode =
  | { kind: 'DEMO'; profile: 'LOCAL024' }
  | { kind: 'LIVE'; profile: 'LIVE'; activation: SalesLiveActivation };

@Injectable()
export class SalesDraftRuntime {
  private target: { name: string; run: string } | null = null;
  get available() {
    return this.target !== null;
  }

  // Tidak ada flag/env/endpoint untuk mengaktifkan writer pada runtime usaha; runtime usaha hanya
  // terbuka lewat aktivasi yang disetujui pemeriksa independen (SIP-05, lihat mode()).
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
  /**
   * Runtime for one company. A verified DEMO target stays DEMO-only; otherwise the company needs
   * an approved, effective LIVE activation. Features without a companyId (manual-price files,
   * limits, reservation policy, order approval) stay DEMO-only through assert().
   */
  async mode(trx: Transaction<DatabaseSchema>, companyId: string): Promise<SalesRuntimeMode> {
    if (this.target) {
      await this.assert(trx);
      return { kind: 'DEMO', profile: 'LOCAL024' };
    }
    const activation = await readSalesLiveActivation(trx, companyId);
    if (!activation)
      throw new AppError(
        409,
        'DEPENDENCY_UNAVAILABLE',
        'Penjualan usaha belum diaktifkan untuk perusahaan ini.',
      );
    return { kind: 'LIVE', profile: 'LIVE', activation };
  }
  /** Same as mode() but null when the business runtime is simply not activated. */
  async modeOrNull(trx: Transaction<DatabaseSchema>, companyId: string) {
    if (this.target) return this.mode(trx, companyId);
    const activation = await readSalesLiveActivation(trx, companyId);
    return activation ? ({ kind: 'LIVE', profile: 'LIVE', activation } as const) : null;
  }
}
