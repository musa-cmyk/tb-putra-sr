import type { Generated } from 'kysely';
import type { Timestamp } from './types.js';

export type PaymentMethodType =
  | 'CASH'
  | 'BANK_TRANSFER'
  | 'QRIS'
  | 'CARD'
  | 'GIRO'
  | 'DEPOSIT'
  | 'RECEIVABLE'
  | 'POINTS'
  | 'OTHER';
export type PaymentReceiptStatus =
  'DRAFT' | 'PENDING_VERIFICATION' | 'VERIFIED' | 'POSTED' | 'FAILED' | 'REVERSED';
interface PaymentMasterColumns {
  id: string;
  company_id: string;
  active: Generated<boolean>;
  version_no: Generated<number>;
  created_at: Generated<Timestamp>;
  created_by: string;
  updated_at: Generated<Timestamp>;
  updated_by: string | null;
  deleted_at: Timestamp | null;
}
export interface PaymentMethodsTable extends PaymentMasterColumns {
  code: string;
  name: string;
  method_type: PaymentMethodType;
  requires_reference: Generated<boolean>;
  creates_receivable: Generated<boolean>;
  creates_deposit: Generated<boolean>;
  settlement_account_code: string | null;
}
export interface BanksTable extends PaymentMasterColumns {
  code: string;
  name: string;
  account_no_masked: string;
  account_name: string;
  branch_id: string | null;
}
export interface PaymentReceiptsTable {
  id: string;
  company_id: string;
  branch_id: string;
  document_no: string;
  status: PaymentReceiptStatus;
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
  customer_id: string | null;
  received_at: Timestamp;
  total_amount: string;
  unallocated_amount_cache: string;
  cash_session_id: string | null;
  verified_at: Timestamp | null;
  verified_by: string | null;
  external_reference: string | null;
  idempotency_key: string | null;
}
export interface PaymentLinesTable {
  id: string;
  company_id: string;
  line_no: number;
  created_at: Generated<Timestamp>;
  payment_receipt_id: string;
  payment_method_id: string;
  bank_id: string | null;
  amount: string;
  reference_no: string | null;
  attachment_id: string | null;
  settlement_status: string;
}
export interface PaymentDatabaseSchema {
  payment_methods: PaymentMethodsTable;
  banks: BanksTable;
  payment_receipts: PaymentReceiptsTable;
  payment_lines: PaymentLinesTable;
}
