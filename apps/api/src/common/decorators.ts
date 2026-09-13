import { SetMetadata } from '@nestjs/common';

export const IS_PUBLIC = Symbol('is_public');
export const REQUIRED_PERMISSION = Symbol('required_permission');
export const REQUIRE_COMPANY_HEADER = Symbol('require_company_header');

export const Public = () => SetMetadata(IS_PUBLIC, true);
export const RequirePermission = (permission: string) =>
  SetMetadata(REQUIRED_PERMISSION, permission);
export const RequireCompanyContext = () => SetMetadata(REQUIRE_COMPANY_HEADER, true);
