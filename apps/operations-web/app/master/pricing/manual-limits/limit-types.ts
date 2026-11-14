import type { ApiEnvelope } from '../../../lib/api';
export type LimitScope = 'COMPANY' | 'BRANCH' | 'ROLE' | 'USER';
export interface LimitRecord {
  id: string;
  scope_type: LimitScope;
  scope_id: string;
  allowance_amount: string;
  reason: string;
  effective_from: string;
  effective_to: string | null;
  active: boolean;
  version_no: number;
  deactivation_request_id: string | null;
}
export interface LimitView extends LimitRecord {
  target_name: string;
  currently_effective: boolean;
  can_activate: boolean;
  can_deactivate: boolean;
  approval_request: {
    id: string;
    document_no: string;
    status: string;
    target_active: boolean;
  } | null;
}
export interface LimitList {
  items: LimitView[];
  next_cursor: string | null;
  allowed_scope_types: LimitScope[];
  default_allowance_amount: string;
  combination: 'PRICE_REDUCTION_PLUS_LINE_AND_INVOICE_DISCOUNTS';
  precedence: 'MINIMUM_APPLICABLE';
}
export interface LimitTargets {
  items: { id: string; name: string; code: string }[];
  next_cursor: string | null;
  allowed_scope_types: LimitScope[];
}
export interface LimitCreateInput {
  scope_type: LimitScope;
  scope_id: string;
  allowance_amount: string;
  effective_from: string;
  effective_to: string | null;
  reason: string;
}
export type LimitRequest = <T>(
  path: string,
  options?: { method?: 'GET' | 'POST'; body?: unknown; expectedVersion?: number },
) => Promise<ApiEnvelope<T>>;
