import type { PaymentPostingDatabaseSchema } from './payment-posting-types.js';
import type { ColumnType, Generated } from 'kysely';
import type { PurchasingDatabaseSchema } from './purchasing-types.js';
import type { CustomerDatabaseSchema } from './customer-types.js';
import type { SalesDatabaseSchema } from './sales-types.js';
import type { FileReportDatabaseSchema } from './file-report-types.js';
import type { DeliveryDatabaseSchema } from './delivery-types.js';
import type { CashSessionDatabaseSchema } from './cash-session-types.js';
import type { PaymentDatabaseSchema } from './payment-types.js';
import type { SettlementDatabaseSchema } from './settlement-types.js';
export type * from './purchasing-types.js';
export type * from './customer-types.js';
export type * from './sales-types.js';
export type * from './file-report-types.js';
export type * from './delivery-types.js';
export type * from './cash-session-types.js';
export type * from './payment-types.js';
export type * from './settlement-types.js';

export type Timestamp = ColumnType<Date, Date | string, Date | string>;
export type JsonValue =
  null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };
export type ApprovalScopeType = 'COMPANY' | 'BRANCH' | 'WAREHOUSE' | 'COUNTER';
export type ApprovalRequestStatus =
  'PENDING' | 'IN_REVIEW' | 'APPROVED' | 'REJECTED' | 'RETURNED' | 'CANCELLED' | 'EXPIRED';
export type ApprovalAction = 'APPROVE' | 'REJECT' | 'RETURN' | 'CANCEL';

export interface CompaniesTable {
  id: string;
  code: string;
  name: string;
  tax_number: string | null;
  timezone: string;
  currency_code: string;
  active: Generated<boolean>;
  version_no: Generated<number>;
  created_at: Generated<Timestamp>;
  created_by: string | null;
  updated_at: Generated<Timestamp>;
  updated_by: string | null;
}

export interface UsersTable {
  id: string;
  company_id: string;
  employee_id: string | null;
  username: string;
  email: string | null;
  password_hash: string | null;
  account_status: string;
  last_login_at: Timestamp | null;
  mfa_enabled: Generated<boolean>;
  password_change_required: Generated<boolean>;
  password_changed_at: Timestamp | null;
  active: Generated<boolean>;
  version_no: Generated<number>;
  created_at: Generated<Timestamp>;
  created_by: string;
  updated_at: Generated<Timestamp>;
  updated_by: string | null;
  deleted_at: Timestamp | null;
}

export interface UserSessionsTable {
  id: string;
  company_id: string;
  user_id: string;
  status: string;
  client_type: string;
  client_name: string | null;
  auth_time: Timestamp;
  last_seen_at: Timestamp;
  idle_expires_at: Timestamp;
  absolute_expires_at: Timestamp;
  mfa_level: string;
  mfa_verified_at: Timestamp | null;
  security_epoch: Generated<number>;
  selected_branch_id: string | null;
  selected_warehouse_id: string | null;
  selected_counter_id: string | null;
  csrf_token_hash: string;
  user_agent_hash: string | null;
  ip_hash: string | null;
  revoked_at: Timestamp | null;
  revoked_by: string | null;
  revocation_reason: string | null;
  version_no: Generated<number>;
  created_at: Generated<Timestamp>;
  created_by: string | null;
  updated_at: Generated<Timestamp>;
  updated_by: string | null;
}

export interface RefreshTokenFamiliesTable {
  id: string;
  company_id: string;
  user_session_id: string;
  status: string;
  latest_sequence_no: Generated<string>;
  absolute_expires_at: Timestamp;
  revoked_at: Timestamp | null;
  revoked_by: string | null;
  revocation_reason: string | null;
  compromised_at: Timestamp | null;
  version_no: Generated<number>;
  created_at: Generated<Timestamp>;
  created_by: string | null;
  updated_at: Generated<Timestamp>;
  updated_by: string | null;
}

export interface RefreshTokensTable {
  id: string;
  company_id: string;
  refresh_token_family_id: string;
  sequence_no: string;
  parent_refresh_token_id: string | null;
  replaced_by_refresh_token_id: string | null;
  token_hash: string;
  token_hash_key_id: string;
  issued_at: Timestamp;
  expires_at: Timestamp;
  consumed_at: Timestamp | null;
  revoked_at: Timestamp | null;
  revocation_reason: string | null;
  rotation_idempotency_key: string | null;
  rotation_request_hash: string | null;
  retry_token_ciphertext: Buffer | null;
  retry_encryption_key_id: string | null;
  retry_recoverable_until: Timestamp | null;
  version_no: Generated<number>;
  created_at: Generated<Timestamp>;
  updated_at: Generated<Timestamp>;
}

export interface IdempotencyKeysTable {
  id: string;
  company_id: string;
  scope: string;
  key_value: string;
  request_hash: string;
  resource_type: string | null;
  resource_id: string | null;
  response_code: number | null;
  response_json: JsonValue | null;
  expires_at: Timestamp;
  version_no: Generated<number>;
  created_at: Generated<Timestamp>;
  created_by: string | null;
  updated_at: Generated<Timestamp>;
  updated_by: string | null;
}

export interface ApprovalPoliciesTable {
  id: string;
  company_id: string;
  module: string;
  action_code: string;
  scope_type: ApprovalScopeType;
  scope_id: string | null;
  condition_json: JsonValue;
  expires_after_minutes: number | null;
  effective_from: Timestamp;
  effective_to: Timestamp | null;
  active: Generated<boolean>;
  version_no: Generated<number>;
  created_at: Generated<Timestamp>;
  created_by: string;
  updated_at: Generated<Timestamp>;
  updated_by: string | null;
  deleted_at: Timestamp | null;
}

export interface ApprovalRequestsTable {
  id: string;
  company_id: string;
  document_no: string;
  status: Generated<ApprovalRequestStatus>;
  version_no: Generated<number>;
  created_at: Generated<Timestamp>;
  created_by: string;
  updated_at: Generated<Timestamp>;
  updated_by: string | null;
  posted_at: Timestamp | null;
  posted_by: string | null;
  approval_policy_id: string;
  approval_policy_version_no: number;
  policy_snapshot_json: JsonValue;
  subject_type: string;
  subject_id: string;
  subject_version_no: number | null;
  action_code: string;
  scope_type: ApprovalScopeType;
  scope_id: string;
  proposed_payload_json: JsonValue;
  payload_schema_version: number;
  payload_hash: string;
  requested_by: string;
  requested_at: Timestamp;
  current_step_no: Generated<number>;
  current_approver_role_id: string | null;
  step_started_at: Timestamp;
  sla_due_at: Timestamp | null;
  expires_at: Timestamp | null;
  decision_at: Timestamp | null;
  reason_code_id: string | null;
  note: string | null;
  supersedes_approval_request_id: string | null;
  correlation_id: string;
}

export interface ApprovalActionsTable {
  id: string;
  company_id: string;
  occurred_at: Timestamp;
  created_at: Generated<Timestamp>;
  approval_request_id: string;
  step_no: number;
  actor_id: string;
  actor_role_id: string;
  action: ApprovalAction;
  comment: string | null;
  scope_type: ApprovalScopeType;
  scope_id: string;
  request_version_before: number;
  request_version_after: number;
  correlation_id: string;
  /** OWNER-DIRECT-01: the Owner approved their own request, with the reason in `comment`. */
  owner_direct: Generated<boolean>;
}

export interface CategoriesTable {
  id: string;
  company_id: string;
  active: Generated<boolean>;
  version_no: Generated<number>;
  created_at: Generated<Timestamp>;
  created_by: string;
  updated_at: Generated<Timestamp>;
  updated_by: string | null;
  deleted_at: Timestamp | null;
  parent_id: string | null;
  code: string;
  name: string;
  path_cache: string | null;
}

export interface BrandsTable {
  id: string;
  company_id: string;
  active: Generated<boolean>;
  version_no: Generated<number>;
  created_at: Generated<Timestamp>;
  created_by: string;
  updated_at: Generated<Timestamp>;
  updated_by: string | null;
  deleted_at: Timestamp | null;
  code: string;
  name: string;
  description: string | null;
}

export interface UnitsTable {
  id: string;
  company_id: string;
  active: Generated<boolean>;
  version_no: Generated<number>;
  created_at: Generated<Timestamp>;
  created_by: string;
  updated_at: Generated<Timestamp>;
  updated_by: string | null;
  deleted_at: Timestamp | null;
  code: string;
  name: string;
  dimension: string;
  decimal_scale: Generated<number>;
}

export interface ProductsTable {
  id: string;
  company_id: string;
  active: Generated<boolean>;
  version_no: Generated<number>;
  created_at: Generated<Timestamp>;
  created_by: string;
  updated_at: Generated<Timestamp>;
  updated_by: string | null;
  deleted_at: Timestamp | null;
  code: string;
  name: string;
  alias: string | null;
  category_id: string;
  brand_id: string | null;
  description: string | null;
  public_enabled: Generated<boolean>;
  public_slug: string | null;
  public_name: string | null;
  public_description: string | null;
  seo_title: string | null;
  seo_description: string | null;
  public_sort_order: Generated<number>;
}

export interface ProductSkusTable {
  id: string;
  company_id: string;
  active: Generated<boolean>;
  version_no: Generated<number>;
  created_at: Generated<Timestamp>;
  created_by: string;
  updated_at: Generated<Timestamp>;
  updated_by: string | null;
  deleted_at: Timestamp | null;
  product_id: string;
  sku: string;
  barcode: string | null;
  base_unit_id: string;
  purchase_enabled: Generated<boolean>;
  sales_enabled: Generated<boolean>;
  public_enabled: Generated<boolean>;
  min_stock_default: Generated<string>;
  max_stock_default: string | null;
}

export interface SkuUnitsTable {
  id: string;
  company_id: string;
  active: Generated<boolean>;
  version_no: Generated<number>;
  created_at: Generated<Timestamp>;
  created_by: string;
  updated_at: Generated<Timestamp>;
  updated_by: string | null;
  deleted_at: Timestamp | null;
  sku_id: string;
  unit_id: string;
  conversion_to_base: string;
  barcode: string | null;
  allow_sales: Generated<boolean>;
  allow_purchase: Generated<boolean>;
  revision_no: Generated<number>;
  effective_from: Timestamp;
  effective_to: Timestamp | null;
  supersedes_sku_unit_id: string | null;
}

export type BarcodeTargetType = 'SKU' | 'SKU_UNIT';

export interface BarcodeRegistryTable {
  id: string;
  company_id: string;
  barcode: string;
  target_type: BarcodeTargetType;
  product_sku_id: string | null;
  sku_unit_id: string | null;
  version_no: Generated<number>;
  created_at: Generated<Timestamp>;
  created_by: string;
}

export type StockLocationType =
  'WAREHOUSE' | 'IN_TRANSIT' | 'QUARANTINE' | 'DAMAGED' | 'RETURN_TO_VENDOR';

export interface StockLocationsTable {
  id: string;
  company_id: string;
  branch_id: string | null;
  warehouse_id: string | null;
  location_type: StockLocationType;
  code: string;
  name: string;
  sellable: Generated<boolean>;
  active: Generated<boolean>;
  version_no: Generated<number>;
  created_at: Generated<Timestamp>;
  created_by: string;
  updated_at: Generated<Timestamp>;
  updated_by: string | null;
  deleted_at: Timestamp | null;
}

export type InventoryPostingType =
  | 'OPENING_BALANCE'
  | 'STOCK_ADJUSTMENT'
  | 'STOCK_OPNAME'
  | 'TRANSFER_DISPATCH'
  | 'TRANSFER_RECEIPT'
  | 'TRANSFER_DISCREPANCY'
  | 'PURCHASE_RECEIPT'
  | 'PURCHASE_RETURN'
  | 'SALE_ISSUE'
  | 'SALES_RETURN'
  | 'WRITE_OFF'
  | 'REVERSAL'
  | 'DELIVERY_DISPATCH'
  | 'DELIVERY_RETURN';

export interface InventoryPostingsTable {
  id: string;
  company_id: string;
  occurred_at: Timestamp;
  created_at: Generated<Timestamp>;
  reference_type: string;
  reference_id: string;
  posting_type: InventoryPostingType;
  idempotency_key: string;
  correlation_id: string;
  reversal_of_id: string | null;
  posted_by: string;
  source_system: string | null;
  external_id: string | null;
}

export type InventoryMovementType =
  | 'OPENING_BALANCE'
  | 'ADJUSTMENT_IN'
  | 'ADJUSTMENT_OUT'
  | 'OPNAME_VARIANCE'
  | 'TRANSFER_OUT'
  | 'TRANSFER_IN'
  | 'PURCHASE_RECEIPT'
  | 'PURCHASE_RETURN'
  | 'SALE_ISSUE'
  | 'SALES_RETURN_SELLABLE'
  | 'SALES_RETURN_DAMAGED'
  | 'WRITE_OFF'
  | 'REVERSAL';

export interface InventoryLedgerTable {
  id: string;
  company_id: string;
  inventory_posting_id: string;
  sequence_no: number;
  occurred_at: Timestamp;
  posted_at: Generated<Timestamp>;
  created_at: Generated<Timestamp>;
  created_by: string;
  correlation_id: string;
  sku_id: string;
  stock_location_id: string;
  movement_type: InventoryMovementType;
  reason_code_id: string | null;
  qty_delta_base: string;
  unit_cost: string | null;
  value_delta: string | null;
  reference_type: string;
  reference_id: string;
  reference_line_id: string | null;
}

export interface StockBalancesTable {
  company_id: string;
  sku_id: string;
  stock_location_id: string;
  qty_balance: Generated<string>;
  reserved_qty: Generated<string>;
  available_qty: ColumnType<string, never, never>;
  average_cost: string | null;
  last_ledger_id: string | null;
  reconciled_at: Timestamp | null;
  version_no: Generated<number>;
  created_at: Generated<Timestamp>;
  created_by: string | null;
  updated_at: Generated<Timestamp>;
  updated_by: string | null;
}

export type StockAdjustmentStatus =
  'DRAFT' | 'PENDING_APPROVAL' | 'APPROVED' | 'POSTED' | 'CANCELLED';

export interface StockAdjustmentsTable {
  id: string;
  company_id: string;
  branch_id: string;
  warehouse_id: string;
  document_no: string;
  adjustment_type: string;
  reason_code_id: string;
  stock_opname_id: string | null;
  approval_request_id: string | null;
  notes: string | null;
  status: Generated<StockAdjustmentStatus>;
  correlation_id: string;
  submitted_at: Timestamp | null;
  submitted_by: string | null;
  posted_at: Timestamp | null;
  posted_by: string | null;
  cancelled_at: Timestamp | null;
  cancelled_by: string | null;
  version_no: Generated<number>;
  created_at: Generated<Timestamp>;
  created_by: string;
  updated_at: Generated<Timestamp>;
  updated_by: string | null;
}

export interface StockAdjustmentItemsTable {
  id: string;
  company_id: string;
  stock_adjustment_id: string;
  line_no: number;
  sku_id: string;
  stock_location_id: string;
  sku_unit_id: string;
  quantity_delta: string;
  qty_delta_base: string;
  reason_code_id: string | null;
  note: string | null;
  inventory_posting_id: string | null;
  inventory_ledger_id: string | null;
  created_at: Generated<Timestamp>;
  created_by: string;
  updated_at: Generated<Timestamp>;
  updated_by: string | null;
}

export type StockOpnameStatus =
  'DRAFT' | 'COUNTING' | 'REVIEW' | 'PENDING_APPROVAL' | 'APPROVED' | 'POSTED' | 'CANCELLED';

export interface StockOpnamesTable {
  id: string;
  company_id: string;
  branch_id: string;
  warehouse_id: string;
  document_no: string;
  reason_code_id: string;
  notes: string | null;
  status: Generated<StockOpnameStatus>;
  count_mode: Generated<'SELECTED'>;
  freeze_movement: Generated<boolean>;
  snapshot_at: Timestamp;
  started_at: Timestamp;
  submitted_at: Timestamp | null;
  submitted_by: string | null;
  approval_request_id: string | null;
  approved_at: Timestamp | null;
  approved_by: string | null;
  completed_at: Timestamp | null;
  inventory_posting_id: string | null;
  cancelled_at: Timestamp | null;
  cancelled_by: string | null;
  correlation_id: string;
  version_no: Generated<number>;
  created_at: Generated<Timestamp>;
  created_by: string;
  updated_at: Generated<Timestamp>;
  updated_by: string | null;
}

export interface StockOpnameItemsTable {
  id: string;
  company_id: string;
  stock_opname_id: string;
  line_no: number;
  sku_id: string;
  stock_location_id: string;
  sku_unit_id: string;
  system_qty_base: string;
  system_balance_version: number;
  snapshot_last_ledger_id: string | null;
  counted_qty_base: string | null;
  variance_qty_base: string | null;
  reason_code_id: string | null;
  note: string | null;
  inventory_ledger_id: string | null;
  created_at: Generated<Timestamp>;
  created_by: string;
  updated_at: Generated<Timestamp>;
  updated_by: string | null;
}

export type StockTransferStatus =
  | 'DRAFT'
  | 'REQUESTED'
  | 'APPROVED'
  | 'PICKING'
  | 'SHIPPED'
  | 'IN_TRANSIT'
  | 'PARTIAL_RECEIVED'
  | 'RECEIVED'
  | 'COMPLETED'
  | 'CANCELLED';

export interface StockTransfersTable {
  id: string;
  company_id: string;
  source_branch_id: string;
  source_warehouse_id: string;
  destination_branch_id: string;
  destination_warehouse_id: string;
  document_no: string;
  reason_code_id: string;
  notes: string | null;
  status: Generated<StockTransferStatus>;
  approval_request_id: string | null;
  requested_at: Timestamp | null;
  requested_by: string | null;
  approved_at: Timestamp | null;
  approved_by: string | null;
  completed_at: Timestamp | null;
  completed_by: string | null;
  cancelled_at: Timestamp | null;
  cancelled_by: string | null;
  correlation_id: string;
  version_no: Generated<number>;
  created_at: Generated<Timestamp>;
  created_by: string;
  updated_at: Generated<Timestamp>;
  updated_by: string | null;
}

export interface StockTransferItemsTable {
  id: string;
  company_id: string;
  stock_transfer_id: string;
  line_no: number;
  sku_id: string;
  sku_unit_id: string;
  source_stock_location_id: string;
  destination_stock_location_id: string;
  quantity: string;
  requested_qty_base: string;
  shipped_qty_base: Generated<string>;
  received_qty_base: Generated<string>;
  accounted_qty_base: Generated<string>;
  created_at: Generated<Timestamp>;
  created_by: string;
  updated_at: Generated<Timestamp>;
  updated_by: string | null;
}

export type StockReservationStatus = 'ACTIVE' | 'PARTIAL' | 'CONSUMED' | 'RELEASED' | 'CANCELLED';
export interface StockReservationsTable {
  id: string;
  company_id: string;
  stock_transfer_id: string;
  stock_transfer_item_id: string;
  sku_id: string;
  stock_location_id: string;
  quantity_reserved_base: string;
  quantity_consumed_base: Generated<string>;
  status: Generated<StockReservationStatus>;
  released_at: Timestamp | null;
  released_by: string | null;
  version_no: Generated<number>;
  created_at: Generated<Timestamp>;
  created_by: string;
  updated_at: Generated<Timestamp>;
  updated_by: string | null;
}

export interface TransferDispatchesTable {
  id: string;
  company_id: string;
  stock_transfer_id: string;
  dispatch_no: string;
  dispatched_at: Timestamp;
  dispatched_by: string;
  inventory_posting_id: string;
  is_final: boolean;
  created_at: Generated<Timestamp>;
}
export interface TransferDispatchItemsTable {
  id: string;
  company_id: string;
  transfer_dispatch_id: string;
  stock_transfer_item_id: string;
  quantity_base: string;
  source_ledger_id: string;
  transit_ledger_id: string;
  created_at: Generated<Timestamp>;
}
export interface TransferReceiptsTable {
  id: string;
  company_id: string;
  stock_transfer_id: string;
  receipt_no: string;
  received_at: Timestamp;
  received_by: string;
  inventory_posting_id: string | null;
  is_final: boolean;
  created_at: Generated<Timestamp>;
}
export interface TransferReceiptItemsTable {
  id: string;
  company_id: string;
  transfer_receipt_id: string;
  stock_transfer_item_id: string;
  accepted_qty_base: Generated<string>;
  damaged_qty_base: Generated<string>;
  rejected_qty_base: Generated<string>;
  shortage_qty_base: Generated<string>;
  overage_qty_base: Generated<string>;
  destination_stock_location_id: string | null;
  quarantine_stock_location_id: string | null;
  transit_ledger_id: string | null;
  custody_ledger_id: string | null;
  created_at: Generated<Timestamp>;
}
export type TransferDiscrepancyCategory =
  'SHORT_RECEIPT' | 'OVER_RECEIPT' | 'DAMAGED' | 'REJECTED' | 'WRONG_ITEM' | 'OTHER';
export interface TransferDiscrepanciesTable {
  id: string;
  company_id: string;
  stock_transfer_id: string;
  stock_transfer_item_id: string;
  transfer_receipt_item_id: string | null;
  category: TransferDiscrepancyCategory;
  quantity_base: string;
  reason_code_id: string;
  notes: string | null;
  status: Generated<'OPEN' | 'PENDING_APPROVAL' | 'RESOLVED'>;
  approval_request_id: string | null;
  version_no: Generated<number>;
  created_at: Generated<Timestamp>;
  created_by: string;
  resolved_at: Timestamp | null;
  resolved_by: string | null;
}
export interface TransferDiscrepancyResolutionsTable {
  id: string;
  company_id: string;
  transfer_discrepancy_id: string;
  approval_request_id: string;
  resolution_code: string;
  quantity_base: string;
  inventory_posting_id: string | null;
  resolved_at: Timestamp;
  resolved_by: string;
  created_at: Generated<Timestamp>;
}

export interface DatabaseSchema
  extends
    PurchasingDatabaseSchema,
    CustomerDatabaseSchema,
    SalesDatabaseSchema,
    FileReportDatabaseSchema,
    DeliveryDatabaseSchema,
    CashSessionDatabaseSchema,
    PaymentDatabaseSchema,
    SettlementDatabaseSchema,
    PaymentPostingDatabaseSchema {
  companies: CompaniesTable;
  users: UsersTable;
  user_sessions: UserSessionsTable;
  refresh_token_families: RefreshTokenFamiliesTable;
  refresh_tokens: RefreshTokensTable;
  idempotency_keys: IdempotencyKeysTable;
  approval_policies: ApprovalPoliciesTable;
  approval_requests: ApprovalRequestsTable;
  approval_actions: ApprovalActionsTable;
  categories: CategoriesTable;
  brands: BrandsTable;
  units: UnitsTable;
  products: ProductsTable;
  product_skus: ProductSkusTable;
  sku_units: SkuUnitsTable;
  barcode_registry: BarcodeRegistryTable;
  stock_locations: StockLocationsTable;
  inventory_postings: InventoryPostingsTable;
  inventory_ledger: InventoryLedgerTable;
  stock_balances: StockBalancesTable;
  stock_adjustments: StockAdjustmentsTable;
  stock_adjustment_items: StockAdjustmentItemsTable;
  stock_opnames: StockOpnamesTable;
  stock_opname_items: StockOpnameItemsTable;
  stock_transfers: StockTransfersTable;
  stock_transfer_items: StockTransferItemsTable;
  stock_reservations: StockReservationsTable;
  transfer_dispatches: TransferDispatchesTable;
  transfer_dispatch_items: TransferDispatchItemsTable;
  transfer_receipts: TransferReceiptsTable;
  transfer_receipt_items: TransferReceiptItemsTable;
  transfer_discrepancies: TransferDiscrepanciesTable;
  transfer_discrepancy_resolutions: TransferDiscrepancyResolutionsTable;
}
