import { SetMetadata } from '@nestjs/common';

export const IS_PUBLIC = Symbol('is_public');
export const REQUIRED_PERMISSION = Symbol('required_permission');
export const REQUIRE_COMPANY_HEADER = Symbol('require_company_header');

export const Public = () => SetMetadata(IS_PUBLIC, true);
export const RequirePermission = (permission: string) =>
  SetMetadata(REQUIRED_PERMISSION, permission);
/**
 * The request must target the actor's own company (X-Company-Id).
 *
 * Default: the actor needs an ALLOW scope on the company itself (company-wide work: IAM, audit,
 * organization, configuration).
 *
 * `allowBranchScope`: an actor scoped to one branch/warehouse/counter is admitted when the context
 * selected in its session is allowed (F0-A scope rules, DENY wins). Only for endpoints whose
 * services filter or check rows by branch/warehouse/counter scope themselves, or that serve
 * company-wide master data without branch-sensitive content (UI-SCOPE-1, DEMO-B6).
 */
export const RequireCompanyContext = (options?: { allowBranchScope?: boolean }) =>
  SetMetadata(REQUIRE_COMPANY_HEADER, options?.allowBranchScope ? 'BRANCH_CONTEXT' : true);
