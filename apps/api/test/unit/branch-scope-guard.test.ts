import 'reflect-metadata';
import { Reflector } from '@nestjs/core';
import type { ExecutionContext } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { RequireCompanyContext, REQUIRE_COMPANY_HEADER } from '../../src/common/decorators.js';
import {
  AccessPolicyService,
  type EffectiveScope,
} from '../../src/modules/identity-access/access-policy.service.js';
import { AuthorizationGuard } from '../../src/modules/identity-access/auth.guard.js';
import { CashSessionOpenController } from '../../src/modules/cash-sessions/cash-session-open.controller.js';
import { AuditQueryController } from '../../src/modules/audit/audit-query.controller.js';

// UI-SCOPE-1 / DEMO-B6: a cashier limited to one branch may use the branch-scoped operational
// endpoints in a context of that branch; company-wide endpoints still need company authority.
const company = 'c0000000-0000-4000-8000-000000000001';
const pst = 'b0000000-0000-4000-8000-000000000001';
const smu = 'b0000000-0000-4000-8000-000000000002';
const scope = (
  scope_type: EffectiveScope['scope_type'],
  scope_id: string,
  effect: 'ALLOW' | 'DENY' = 'ALLOW',
): EffectiveScope => ({ source: 'USER', source_id: 'u', scope_type, scope_id, effect });
const selected = (branch: string | null) => ({
  selected_branch_id: branch,
  selected_warehouse_id: null,
  selected_counter_id: null,
});
const policy = AccessPolicyService.prototype;

describe('UI-SCOPE-1 selected context authority', () => {
  it('admits a branch-only actor only inside its branch', () => {
    const scopes = [scope('BRANCH', smu)];
    expect(policy.isSelectedContextAllowed.call(policy, scopes, company, selected(smu))).toBe(true);
    expect(policy.isSelectedContextAllowed.call(policy, scopes, company, selected(pst))).toBe(
      false,
    );
    expect(policy.isSelectedContextAllowed.call(policy, scopes, company, selected(null))).toBe(
      false,
    );
    expect(policy.isSelectedContextAllowed.call(policy, scopes, company, undefined)).toBe(false);
  });

  it('keeps DENY precedence and company authority', () => {
    expect(
      policy.isSelectedContextAllowed.call(
        policy,
        [scope('BRANCH', smu), scope('BRANCH', smu, 'DENY')],
        company,
        selected(smu),
      ),
    ).toBe(false);
    expect(
      policy.isSelectedContextAllowed.call(policy, [scope('COMPANY', company)], company, undefined),
    ).toBe(true);
    expect(
      policy.isSelectedContextAllowed.call(
        policy,
        [scope('COMPANY', company), scope('BRANCH', pst, 'DENY')],
        company,
        selected(pst),
      ),
    ).toBe(true); // company scope already admits; row-level services apply the branch DENY
  });
});

function guardFor(controller: object, access: Partial<AccessPolicyService>) {
  const reflector = new Reflector();
  const guard = new AuthorizationGuard(
    reflector,
    access as AccessPolicyService,
    { transaction: () => ({ execute: async (fn: (t: unknown) => unknown) => fn({}) }) } as never,
    { append: vi.fn() },
  );
  const request = {
    actor: { userId: 'u', companyId: company, sessionId: 's', securityEpoch: 1, requestId: 'r' },
    headers: { 'x-company-id': company },
    method: 'GET',
    routeOptions: { url: '/x' },
    id: 'r',
  };
  const handler = Object.values(Object.getOwnPropertyDescriptors(controller.constructor.prototype))
    .map((d) => d.value as unknown)
    .find(
      (value): value is () => unknown =>
        typeof value === 'function' && value !== controller.constructor,
    )!;
  const context = {
    getHandler: () => handler,
    getClass: () => controller.constructor,
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
  return { guard, context, request };
}

describe('UI-SCOPE-1 authorization guard modes', () => {
  it('marks operational controllers as branch-scoped and admin ones as company-wide', () => {
    expect(Reflect.getMetadata(REQUIRE_COMPANY_HEADER, CashSessionOpenController)).toBe(
      'BRANCH_CONTEXT',
    );
    expect(Reflect.getMetadata(REQUIRE_COMPANY_HEADER, AuditQueryController)).toBe(true);
    class Strict {}
    RequireCompanyContext()(Strict);
    expect(Reflect.getMetadata(REQUIRE_COMPANY_HEADER, Strict)).toBe(true);
    class Branch {}
    RequireCompanyContext({ allowBranchScope: true })(Branch);
    expect(Reflect.getMetadata(REQUIRE_COMPANY_HEADER, Branch)).toBe('BRANCH_CONTEXT');
  });

  it('branch mode asks for the selected context, strict mode for company scope', async () => {
    const access = {
      hasCompanyScope: vi.fn().mockResolvedValue(false),
      hasSelectedContextScope: vi.fn().mockResolvedValue(true),
      hasPermission: vi.fn().mockResolvedValue(true),
    };
    const branch = guardFor(Object.create(CashSessionOpenController.prototype), access);
    await expect(branch.guard.canActivate(branch.context)).resolves.toBe(true);
    expect(access.hasSelectedContextScope).toHaveBeenCalledTimes(1);
    expect(access.hasCompanyScope).not.toHaveBeenCalled();

    const strict = guardFor(Object.create(AuditQueryController.prototype), access);
    await expect(strict.guard.canActivate(strict.context)).rejects.toMatchObject({
      code: 'SCOPE_FORBIDDEN',
    });
    expect(access.hasCompanyScope).toHaveBeenCalledTimes(1);
  });

  it('branch mode still rejects another company header and an out-of-branch context', async () => {
    const access = {
      hasCompanyScope: vi.fn().mockResolvedValue(false),
      hasSelectedContextScope: vi.fn().mockResolvedValue(true),
      hasPermission: vi.fn().mockResolvedValue(true),
    };
    const other = guardFor(Object.create(CashSessionOpenController.prototype), access);
    other.request.headers['x-company-id'] = 'c0000000-0000-4000-8000-000000000009';
    await expect(other.guard.canActivate(other.context)).rejects.toMatchObject({
      code: 'SCOPE_FORBIDDEN',
    });
    access.hasSelectedContextScope.mockResolvedValue(false);
    const outside = guardFor(Object.create(CashSessionOpenController.prototype), access);
    await expect(outside.guard.canActivate(outside.context)).rejects.toMatchObject({
      code: 'SCOPE_FORBIDDEN',
    });
  });
});
