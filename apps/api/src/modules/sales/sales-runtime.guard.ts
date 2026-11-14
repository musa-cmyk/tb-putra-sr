import { Inject, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import type { Database } from '@tbpsr/database';
import type { AuthenticatedRequest } from '../../common/contracts.js';
import { DATABASE } from '../../infrastructure/tokens.js';
import { SalesDraftRuntime } from './sales-draft-runtime.js';

// SIP-06a (Owner 2026-11-14): cash payment and cash-session writers run only when the company has
// an approved business sales activation (SIP-05) or on the verified DEMO runtime. Runs after the
// global authentication/authorization guards; refusal is 409 DEPENDENCY_UNAVAILABLE.
@Injectable()
export class SalesRuntimeGuard implements CanActivate {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(SalesDraftRuntime) private readonly runtime: SalesDraftRuntime,
  ) {}
  async canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    await this.db.transaction().execute((trx) => this.runtime.mode(trx, request.actor.companyId));
    return true;
  }
}
