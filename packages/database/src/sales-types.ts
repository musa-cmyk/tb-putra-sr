import type { Generated } from 'kysely';
import type { Timestamp } from './types.js';
export interface SalesOrdersTable {
  id: string;
  company_id: string;
  branch_id: string;
  counter_id: string | null;
  customer_id: string | null;
  cashier_id: string | null;
  sales_person_id: string | null;
  document_no: string;
  status: string;
  order_at: Timestamp;
  fulfillment_type: 'PICKUP' | 'DELIVERY';
  currency_code: Generated<string>;
  subtotal: string;
  discount_total: string;
  tax_total: string;
  fee_total: string;
  rounding_adjustment: Generated<string>;
  grand_total: string;
  payment_status: string;
  notes: string | null;
  idempotency_key: string | null;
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
}
export interface SalesOrderItemsTable {
  id: string;
  company_id: string;
  sales_order_id: string;
  line_no: number;
  sku_id: string;
  stock_location_id: string;
  unit_id: string;
  qty: string;
  conversion_to_base: string;
  qty_base: string;
  list_price: string;
  selling_price: string;
  minimum_price_snapshot: string;
  discount_amount: string;
  tax_amount: string;
  line_total: string;
  cost_snapshot: string | null;
  created_at: Generated<Timestamp>;
}
export interface SalesOrderAdjustmentsTable {
  id: string;
  company_id: string;
  sales_order_id: string;
  line_no: number;
  adjustment_type: 'DISCOUNT' | 'TAX' | 'FEE';
  code: string;
  calculation_type: string;
  rate: string | null;
  amount: string;
  reason_code_id: string | null;
  created_at: Generated<Timestamp>;
}
export interface SalesDatabaseSchema {
  sales_orders: SalesOrdersTable;
  sales_order_items: SalesOrderItemsTable;
  sales_order_adjustments: SalesOrderAdjustmentsTable;
}
