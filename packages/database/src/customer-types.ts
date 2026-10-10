import type { Generated } from 'kysely';
import type { Timestamp } from './types.js';
interface CustomerMasterColumns {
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
export interface CustomerTypesTable extends CustomerMasterColumns {
  code: string;
  name: string;
  default_payment_term_days: Generated<number>;
  credit_allowed: Generated<boolean>;
}
export interface CustomersTable extends CustomerMasterColumns {
  customer_no: string;
  customer_type_id: string;
  name: string;
  alias: string | null;
  phone: string | null;
  email: string | null;
  tax_number: null;
  identity_number_encrypted: string | null;
  tax_number_ciphertext: Buffer | null;
  tax_number_key_id: string | null;
  name_match: string;
  alias_match: string | null;
  phone_match: string | null;
  email_match: string | null;
  tax_match_hmac: string | null;
  default_payment_term_days: Generated<number>;
}
export interface CustomerDatabaseSchema {
  customer_types: CustomerTypesTable;
  customers: CustomersTable;
  customer_contacts: CustomerContactsTable;
  customer_addresses: CustomerAddressesTable;
}
export interface CustomerContactsTable extends CustomerMasterColumns {
  customer_id: string;
  name: string;
  role_title: string | null;
  phone: string | null;
  email: string | null;
  is_primary: Generated<boolean>;
}
export interface CustomerAddressesTable extends CustomerMasterColumns {
  customer_id: string;
  address_type: 'BILLING' | 'DELIVERY';
  label: string;
  address_line: string;
  province: string | null;
  city: string | null;
  postal_code: string | null;
  latitude: string | null;
  longitude: string | null;
  is_default: Generated<boolean>;
}
