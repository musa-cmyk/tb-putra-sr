// SB-02: identitas operasi terpisah. Daftar ini bukan grant/role assignment.
export const salesManualPermissions = Object.freeze({
  PRICE_OVERRIDE: 'sales.price.override',
  LIMIT_MANAGE: 'pricing.manual_limit.manage',
  BELOW_MINIMUM_APPROVE: 'sales.price.below_minimum.approve',
} as const);
export type SalesManualPermissionCode =
  (typeof salesManualPermissions)[keyof typeof salesManualPermissions];
