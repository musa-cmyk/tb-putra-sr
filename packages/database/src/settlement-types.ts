import type { Generated } from 'kysely';
import type { Timestamp } from './types.js';

export interface SalesInvoicesTable {
  id: string;
  company_id: string;
  branch_id: string;
  document_no: string;
  status: 'DRAFT' | 'POSTED' | 'LOCKED' | 'VOID' | 'REVERSED';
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
  /** Null only for an opening (legacy) invoice imported by IMP-05. */
  sales_order_id: string | null;
  opening_import_row_id: string | null;
  customer_id: string | null;
  invoice_date: string;
  due_date: string;
  original_amount: string;
  paid_amount_cache: Generated<string>;
  remaining_amount_cache: string;
  payment_status: string;
  tax_document_no: string | null;
}
export interface SalesInvoiceItemsTable {
  id: string;
  company_id: string;
  line_no: number;
  created_at: Generated<Timestamp>;
  sales_invoice_id: string;
  sales_order_item_id: string;
  description: string;
  qty_base: string;
  unit_price: string;
  discount_amount: string;
  tax_amount: string;
  line_total: string;
}
interface SettlementLedgerColumns {
  id: string;
  company_id: string;
  posting_id: string;
  sequence_no: number;
  occurred_at: Timestamp;
  created_at: Generated<Timestamp>;
  created_by: string;
  customer_id: string;
  entry_type: string;
  amount_delta: string;
  reference_type: string;
  reference_id: string;
}
export interface CustomerDepositLedgerTable extends SettlementLedgerColumns {
  payment_line_id: string | null;
}
export interface ReceivableLedgerTable extends SettlementLedgerColumns {
  sales_invoice_id: string | null;
  payment_allocation_id: string | null;
  due_date: string | null;
}
export interface PaymentAllocationsTable {
  id: string;
  company_id: string;
  created_at: Generated<Timestamp>;
  created_by: string;
  payment_line_id: string;
  sales_invoice_id: string | null;
  customer_deposit_ledger_id: string | null;
  amount: string;
  allocated_at: Timestamp;
}
export interface SettlementDatabaseSchema {
  sales_invoices: SalesInvoicesTable;
  sales_invoice_items: SalesInvoiceItemsTable;
  customer_deposit_ledger: CustomerDepositLedgerTable;
  payment_allocations: PaymentAllocationsTable;
  receivable_ledger: ReceivableLedgerTable;
}
