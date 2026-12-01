-- CRD-01a (Owner decisions 2026-11-22: CR-01 tempo per pelanggan, CR-04 diatur Pemilik langsung;
-- Lock Database `customer_credit_profiles`; Lock API customer-credit-profiles; BR-03.08, BR-05.05).
-- One credit profile per customer: limit, payment term and status. The exposure cache is never the
-- source of truth (exposure is always computed from receivable_ledger). Additive only: one table,
-- its guard and four catalog permissions without any grant.
INSERT INTO permissions(id,code,module,action,description,sensitive) VALUES
('5a1e0000-0000-4000-8000-000000000926','finance.customer_credit.read','finance.customer_credit','read','Lihat batas kredit dan tempo pelanggan',false),
('5a1e0000-0000-4000-8000-000000000927','finance.customer_credit.create','finance.customer_credit','create','Buat profil kredit pelanggan',true),
('5a1e0000-0000-4000-8000-000000000928','finance.customer_credit.update','finance.customer_credit','update','Ubah batas kredit dan tempo pelanggan',true),
('5a1e0000-0000-4000-8000-000000000929','finance.customer_credit.deactivate','finance.customer_credit','deactivate','Hentikan kredit pelanggan',true)
ON CONFLICT(code) DO NOTHING;

CREATE TABLE customer_credit_profiles (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  customer_id uuid NOT NULL,
  credit_limit numeric(19,2) NOT NULL DEFAULT 0 CHECK(credit_limit>=0),
  payment_term_days integer NOT NULL DEFAULT 0 CHECK(payment_term_days BETWEEN 0 AND 365),
  credit_status varchar(16) NOT NULL CHECK(credit_status IN ('ACTIVE','INACTIVE')),
  exposure_cache numeric(19,2) NOT NULL DEFAULT 0,
  last_reconciled_at timestamptz,
  version_no integer NOT NULL DEFAULT 1 CHECK(version_no>0),
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  UNIQUE(company_id,id), UNIQUE(company_id,customer_id),
  FOREIGN KEY(company_id,customer_id) REFERENCES customers(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,created_by) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,updated_by) REFERENCES users(company_id,id) ON DELETE RESTRICT
);
CREATE INDEX customer_credit_profiles_status_idx ON customer_credit_profiles(company_id,credit_status);
CREATE INDEX customer_credit_profiles_exposure_idx ON customer_credit_profiles(company_id,exposure_cache);

-- History is preserved (no delete/truncate); identity never changes; every change advances the
-- version by exactly one; deactivation and reactivation are versioned changes like any other.
CREATE FUNCTION guard_customer_credit_profile() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Credit profile history is preserved' USING ERRCODE='23514'; END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.version_no<>1 OR NEW.credit_status<>'ACTIVE' THEN
      RAISE EXCEPTION 'A credit profile starts active at version 1' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.id,NEW.company_id,NEW.customer_id,NEW.created_at,NEW.created_by)
     IS DISTINCT FROM (OLD.id,OLD.company_id,OLD.customer_id,OLD.created_at,OLD.created_by)
     OR NEW.version_no<>OLD.version_no+1 OR NEW.updated_by IS NULL THEN
    RAISE EXCEPTION 'Credit profile identity is immutable and changes advance the version' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER customer_credit_profiles_guard BEFORE INSERT OR UPDATE OR DELETE ON customer_credit_profiles
  FOR EACH ROW EXECUTE FUNCTION guard_customer_credit_profile();
CREATE TRIGGER customer_credit_profiles_no_truncate BEFORE TRUNCATE ON customer_credit_profiles
  FOR EACH STATEMENT EXECUTE FUNCTION deny_settlement_history_change();
