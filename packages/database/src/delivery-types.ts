import type { ColumnType, Generated } from 'kysely';
import type { Timestamp } from './types.js';

// The unchanged pg default parser returns Date; the read API uses to_char for calendar text.
// Never use toISOString().slice(...) to reinterpret a scheduled calendar date.
export type DeliveryDate = ColumnType<Date, Date | string, Date | string>;
export type DeliveryOrderStatus =
  | 'WAITING'
  | 'PREPARING'
  | 'READY'
  | 'OUT_FOR_DELIVERY'
  | 'PARTIAL_DELIVERED'
  | 'DELIVERED'
  | 'FAILED'
  | 'RETURNING'
  | 'RETURNED'
  | 'CLOSED'
  | 'CANCELLED';

export interface DeliveryOrdersTable {
  id: string;
  company_id: string;
  branch_id: string;
  document_no: string;
  status: DeliveryOrderStatus;
  version_no: Generated<number>;
  created_at: Generated<Timestamp>;
  created_by: string;
  updated_at: Generated<Timestamp>;
  updated_by: string | null;
  posted_at: Timestamp | null;
  posted_by: string | null;
  cancelled_at: Timestamp | null;
  cancelled_by: string | null;
  cancel_reason_code_id: string | null;
  sales_order_id: string;
  customer_id: string | null;
  delivery_address_id: string;
  scheduled_date: DeliveryDate | null;
  delivery_fee: Generated<string>;
  cod_amount: Generated<string>;
  source_warehouse_id: string;
  notes: string | null;
}
export interface DeliveryOrderItemsTable {
  id: string;
  company_id: string;
  line_no: number;
  created_at: Generated<Timestamp>;
  delivery_order_id: string;
  sales_order_item_id: string;
  sku_id: string;
  planned_qty_base: string;
  dispatched_qty_base: Generated<string>;
  delivered_qty_base: Generated<string>;
  returned_qty_base: Generated<string>;
}
export interface DeliveryAssignmentsTable {
  id: string;
  company_id: string;
  occurred_at: Timestamp;
  created_at: Generated<Timestamp>;
  delivery_order_id: string;
  driver_employee_id: string;
  warehouse_employee_id: string | null;
  vehicle_reference: string | null;
  assigned_by: string;
  unassigned_at: Timestamp | null;
}
export interface DeliveryAttemptsTable {
  id: string;
  company_id: string;
  occurred_at: Timestamp;
  created_at: Generated<Timestamp>;
  delivery_order_id: string;
  attempt_no: number;
  dispatch_at: Timestamp | null;
  arrived_at: Timestamp | null;
  completed_at: Timestamp | null;
  outcome: string;
  failure_reason_code_id: string | null;
  return_received_at: Timestamp | null;
}
export interface ProofOfDeliveryTable {
  id: string;
  company_id: string;
  version_no: Generated<number>;
  created_at: Generated<Timestamp>;
  created_by: string | null;
  updated_at: Generated<Timestamp>;
  updated_by: string | null;
  delivery_attempt_id: string;
  recipient_name: string;
  received_at: Timestamp;
  signature_attachment_id: string | null;
  photo_attachment_id: string | null;
  latitude: string | null;
  longitude: string | null;
  notes: string | null;
}
export interface DeliveryDatabaseSchema {
  delivery_orders: DeliveryOrdersTable;
  delivery_order_items: DeliveryOrderItemsTable;
  delivery_assignments: DeliveryAssignmentsTable;
  delivery_attempts: DeliveryAttemptsTable;
  proof_of_delivery: ProofOfDeliveryTable;
}
