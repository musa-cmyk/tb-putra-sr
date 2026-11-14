import type { Generated } from 'kysely';
import type { JsonValue, Timestamp } from './types.js';

interface Entity {
  id: string;
  company_id: string;
}
interface Created extends Entity {
  created_at: Generated<Timestamp>;
  created_by: string;
}
interface Versioned extends Created {
  version_no: Generated<number>;
  updated_at: Generated<Timestamp>;
  updated_by: string | null;
}
interface Master extends Versioned {
  active: Generated<boolean>;
  deleted_at: Timestamp | null;
}
export type PurchaseOrderStatus =
  | 'DRAFT'
  | 'REQUESTED'
  | 'RETURNED'
  | 'APPROVED'
  | 'PARTIAL_RECEIVED'
  | 'RECEIVED'
  | 'CLOSED'
  | 'CANCELLED';
export type GoodsReceiptStatus = 'DRAFT' | 'PENDING_APPROVAL' | 'POSTED' | 'CANCELLED';
export interface SuppliersTable extends Master {
  supplier_no: string;
  name: string;
  phone: string | null;
  email: string | null;
  tax_number: null;
  tax_number_ciphertext: Uint8Array | null;
  tax_number_key_id: string | null;
  address_json: JsonValue;
  default_payment_term_days: number;
}
export interface SupplierContactsTable extends Master {
  supplier_id: string;
  name: string;
  role_title: string | null;
  phone: string | null;
  email: string | null;
  is_primary: Generated<boolean>;
}
export interface DocumentSequencesTable extends Master {
  approval_request_id: Generated<string | null>;
  branch_id: string | null;
  document_type: string;
  prefix_template: string;
  period_pattern: 'NONE' | 'YYYY' | 'YYYYMM';
  reset_policy: 'NONE' | 'YEARLY' | 'MONTHLY';
  last_value: Generated<string>;
  effective_from: Timestamp;
  effective_to: Timestamp | null;
}
export interface DocumentSequencePeriodsTable {
  company_id: string;
  sequence_id: string;
  period_key: string;
  last_value: string;
}
export interface DocumentNumberAllocationsTable extends Entity {
  sequence_id: string;
  document_type: string;
  document_id: string;
  document_no: string;
  period_key: string;
  allocated_value: string;
  occurred_at: Generated<Timestamp>;
  actor_id: string;
}
export interface PurchasingConfigurationsTable extends Created {
  branch_id: string | null;
  config_key: string;
  value_json: JsonValue;
  effective_from: Timestamp;
  effective_to: Timestamp | null;
  active: Generated<boolean>;
  version_no: Generated<number>;
}
export interface PurchaseOrdersTable extends Versioned {
  branch_id: string;
  warehouse_id: string;
  supplier_id: string;
  document_no: string;
  status: Generated<PurchaseOrderStatus>;
  order_date: string;
  expected_date: string | null;
  currency_code: string;
  payment_term_days: number;
  subtotal: string;
  discount_total: string;
  tax_total: string;
  grand_total: string;
  supplier_snapshot_json: JsonValue;
  approval_request_id: string | null;
  notes: string | null;
  close_reason: string | null;
  cancel_reason: string | null;
}
export interface PurchaseOrderItemsTable extends Entity {
  purchase_order_id: string;
  line_no: number;
  sku_id: string;
  unit_id: string;
  sku_unit_id: string;
  description_snapshot: string;
  qty: string;
  conversion_to_base: string;
  qty_base: string;
  unit_price: string;
  discount_amount: string;
  tax_amount: string;
  line_total: string;
  received_qty_base_cache: Generated<string>;
}
export interface PurchaseOrderCommunicationsTable extends Entity {
  branch_id: string;
  purchase_order_id: string;
  sent_at: Generated<Timestamp>;
  sent_by: string;
  reference: string | null;
  note: string | null;
  correlation_id: string;
}
export interface GoodsReceiptsTable extends Versioned {
  branch_id: string;
  warehouse_id: string;
  supplier_id: string;
  purchase_order_id: string | null;
  document_no: string;
  receipt_type: 'PO' | 'NON_PO';
  status: Generated<GoodsReceiptStatus>;
  received_at: Timestamp;
  received_by: string;
  supplier_document_no: string;
  reason_code_id: string | null;
  reference: string | null;
  notes: string | null;
  approval_request_id: string | null;
  inventory_posting_id: string | null;
  posted_at: Timestamp | null;
  posted_by: string | null;
}
export interface GoodsReceiptItemsTable extends Entity {
  goods_receipt_id: string;
  line_no: number;
  purchase_order_item_id: string | null;
  sku_id: string;
  unit_id: string;
  sku_unit_id: string;
  conversion_to_base: string;
  received_qty: string;
  received_qty_base: string;
  accepted_qty_base: string;
  rejected_qty_base: string;
  stock_location_id: string;
  condition: 'GOOD' | 'DAMAGED';
  unit_cost: string;
  batch_no: string | null;
  expiry_date: string | null;
  reason_code_id: string | null;
  evidence_reference: string | null;
}
export interface GoodsReceiptDiscrepanciesTable extends Created {
  goods_receipt_id: string;
  goods_receipt_item_id: string;
  category: 'SHORT_RECEIPT' | 'OVER_RECEIPT' | 'DAMAGED' | 'REJECTED' | 'WRONG_ITEM';
  quantity_base: string;
  reason_code_id: string;
  evidence_reference: string | null;
}
export interface GoodsReceiptReversalsTable extends Created {
  goods_receipt_id: string;
  document_no: string;
  status: Generated<'DRAFT' | 'REQUESTED' | 'POSTED'>;
  reason_code_id: string;
  reason: string;
  approval_request_id: string | null;
  inventory_posting_id: string | null;
  posted_at: Timestamp | null;
  posted_by: string | null;
  version_no: Generated<number>;
}
export interface GoodsReceiptReversalItemsTable extends Entity {
  reversal_id: string;
  goods_receipt_item_id: string;
  quantity_base: string;
}
export interface PurchaseReturnPhysicalEvidenceTable extends Created {
  goods_receipt_item_id: string;
  source_document_id: string;
  inventory_posting_id: string;
  quantity_base: string;
}
export interface SupplierInvoicesTable extends Created {
  branch_id: string;
  supplier_id: string;
  purchase_order_id: string | null;
  supplier_invoice_no: string;
  invoice_date: string;
  due_date: string;
  status: Generated<'DRAFT'>;
  match_status: 'MATCHED' | 'MISMATCH';
  original_amount: string;
  match_facts_json: JsonValue;
  version_no: Generated<number>;
}
export interface SupplierInvoiceItemsTable extends Entity {
  supplier_invoice_id: string;
  line_no: number;
  goods_receipt_item_id: string;
  sku_id: string;
  description: string;
  qty_base: string;
  unit_price: string;
  tax_amount: string;
  line_total: string;
  match_variance_amount: string;
}
export interface PurchasingDatabaseSchema {
  sku_receipt_policies: Master & {
    sku_id: string;
    batch_required: boolean;
    expiry_required: boolean;
    effective_from: Timestamp;
    effective_to: Timestamp | null;
  };
  goods_receipt_policy_evidence: Entity & {
    goods_receipt_item_id: string;
    policy_id: string;
    policy_version_no: number;
    batch_required: boolean;
    expiry_required: boolean;
    effective_from: Timestamp;
    effective_to: Timestamp | null;
    evaluated_at: Timestamp;
    created_by: string;
  };
  suppliers: SuppliersTable;
  supplier_contacts: SupplierContactsTable;
  document_sequences: DocumentSequencesTable;
  document_sequence_periods: DocumentSequencePeriodsTable;
  document_number_allocations: DocumentNumberAllocationsTable;
  purchasing_configurations: PurchasingConfigurationsTable;
  purchase_orders: PurchaseOrdersTable;
  purchase_order_items: PurchaseOrderItemsTable;
  purchase_order_communications: PurchaseOrderCommunicationsTable;
  goods_receipts: GoodsReceiptsTable;
  goods_receipt_items: GoodsReceiptItemsTable;
  goods_receipt_discrepancies: GoodsReceiptDiscrepanciesTable;
  goods_receipt_reversals: GoodsReceiptReversalsTable;
  goods_receipt_reversal_items: GoodsReceiptReversalItemsTable;
  purchase_return_physical_evidence: PurchaseReturnPhysicalEvidenceTable;
  supplier_invoices: SupplierInvoicesTable;
  supplier_invoice_items: SupplierInvoiceItemsTable;
}
