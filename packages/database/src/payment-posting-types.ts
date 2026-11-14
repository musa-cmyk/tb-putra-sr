import type { Generated } from 'kysely';
import type { Timestamp } from './types.js';
export interface PaymentPostingDatabaseSchema {
  payment_configuration_subjects: {
    id: string;
    company_id: string;
    kind: 'METHOD_CONTEXT' | 'RECEIPT_SEQUENCE';
    branch_id: string;
    counter_id: string | null;
    payment_method_id: string | null;
    created_at: Generated<Timestamp>;
    created_by: string;
  };

  payment_cash_drafts: {
    company_id: string;
    payment_receipt_id: string;
    payment_line_id: string;
    sales_invoice_id: string;
    invoice_version_no: number;
    receipt_version_no: number;
    method_version: number;
    method_code: string;
    method_name: string;
    context_id: string;
    context_version: number;
    amount: string;
    tendered_amount: string;
    change_amount: string;
    created_at: Generated<Timestamp>;
    created_by: string;
  };

  payment_method_contexts: {
    approval_request_id: Generated<string | null>;
    id: string;
    company_id: string;
    payment_method_id: string;
    branch_id: string;
    counter_id: string;
    version_no: number;
    active: Generated<boolean>;
    direct_post_enabled: Generated<boolean>;
    effective_from: Timestamp;
    effective_to: Timestamp | null;
  };
  payment_postings: {
    id: string;
    company_id: string;
    payment_receipt_id: string;
    cash_session_id: string;
    posted_at: Timestamp;
    posted_by: string;
  };
  payment_cash_tenders: {
    id: string;
    company_id: string;
    posting_id: string;
    payment_line_id: string;
    method_version: number;
    context_id: string;
    context_version: number;
    amount: string;
    tendered_amount: string;
    change_amount: string;
  };
}
