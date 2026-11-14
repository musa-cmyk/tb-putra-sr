import type { Generated } from 'kysely';
import type { JsonValue, Timestamp } from './types.js';

export type CashSessionStatus = 'OPEN' | 'CLOSING' | 'PENDING_APPROVAL' | 'CLOSED' | 'REOPENED';
export interface CashSessionsTable {
  id: string;
  company_id: string;
  branch_id: string;
  document_no: string;
  status: CashSessionStatus;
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
  counter_id: string;
  cashier_id: string;
  opened_at: Timestamp;
  opening_amount: string;
  expected_amount_cache: string;
  actual_amount_cache: string | null;
  variance_amount_cache: string | null;
  closed_at: Timestamp | null;
  closed_by: string | null;
  reopen_count: Generated<number>;
}
export interface CashSessionDatabaseSchema {
  cash_sessions: CashSessionsTable;
  cash_movements: CashMovementsTable;
  cash_counts: CashCountsTable;
}

export interface CashMovementsTable {
  id: string;
  company_id: string;
  posting_id: string;
  sequence_no: number;
  occurred_at: Timestamp;
  created_at: Generated<Timestamp>;
  created_by: string;
  cash_session_id: string;
  movement_type: string;
  amount_delta: string;
  reference_type: string;
  reference_id: string;
  reason_code_id: string | null;
  attachment_id: string | null;
}
export interface CashCountsTable {
  id: string;
  company_id: string;
  occurred_at: Timestamp;
  created_at: Generated<Timestamp>;
  cash_session_id: string;
  count_type: 'OPENING' | 'CLOSING' | 'RECOUNT';
  counted_amount: string;
  denomination_json: JsonValue | null;
  counted_by: string;
  basis_json: JsonValue;
  basis_hash: string;
}
