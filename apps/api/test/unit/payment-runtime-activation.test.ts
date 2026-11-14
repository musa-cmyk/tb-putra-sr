import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { AppError } from '../../src/common/contracts.js';
import { SalesRuntimeGuard } from '../../src/modules/sales/sales-runtime.guard.js';
import type { SalesDraftRuntime } from '../../src/modules/sales/sales-draft-runtime.js';

// SIP-06a (Owner 2026-11-14): cash payments and cash sessions follow the sales activation.
describe('SIP-06a payment runtime gate', () => {
  const read = (p: string) => readFileSync('apps/api/src/' + p, 'utf8');
  it('registers payment, configuration and cash-session modules in AppModule', () => {
    const app = read('app.module.ts');
    for (const name of ['PaymentsModule', 'PaymentConfigurationModule', 'CashSessionsModule'])
      expect(app).toContain(name);
  });
  it('guards every cash writer controller with the sales runtime', () => {
    for (const p of [
      'modules/payments/cash-payment-draft.controller.ts',
      'modules/payments/cash-payment-post.controller.ts',
      'modules/cash-sessions/cash-session-open.controller.ts',
    ])
      expect(read(p)).toMatch(/@UseGuards\(SalesRuntimeGuard\)\s*@Controller/);
  });
  const guard = (mode: () => Promise<unknown>) => {
    const db = { transaction: () => ({ execute: (work: (trx: object) => unknown) => work({}) }) };
    const runtime = { mode: vi.fn(mode) } as unknown as SalesDraftRuntime;
    const context = {
      switchToHttp: () => ({ getRequest: () => ({ actor: { companyId: 'company-1' } }) }),
    };
    return {
      runtime,
      run: () => new SalesRuntimeGuard(db as never, runtime).canActivate(context as never),
    };
  };
  it('allows the request when the company runtime is open', async () => {
    const g = guard(() => Promise.resolve({ kind: 'LIVE' }));
    await expect(g.run()).resolves.toBe(true);
    expect(g.runtime.mode).toHaveBeenCalledWith({}, 'company-1');
  });
  it('refuses with DEPENDENCY_UNAVAILABLE before the sales activation', async () => {
    const g = guard(() =>
      Promise.reject(
        new AppError(409, 'DEPENDENCY_UNAVAILABLE', 'Penjualan usaha belum diaktifkan'),
      ),
    );
    await expect(g.run()).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' });
  });
});
