CREATE TABLE companies (
  id uuid PRIMARY KEY,
  code varchar(32) NOT NULL UNIQUE,
  name varchar(160) NOT NULL,
  tax_number varchar(64),
  timezone varchar(64) NOT NULL DEFAULT 'Asia/Jakarta',
  currency_code char(3) NOT NULL DEFAULT 'IDR',
  active boolean NOT NULL DEFAULT true,
  version_no integer NOT NULL DEFAULT 1 CHECK (version_no > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid
);

CREATE UNIQUE INDEX companies_company_id_uq ON companies (id, id);
CREATE INDEX companies_active_idx ON companies (active);

CREATE TABLE company_settings (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  setting_key varchar(96) NOT NULL,
  value_json jsonb NOT NULL,
  effective_from timestamptz NOT NULL,
  effective_to timestamptz,
  locked boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  version_no integer NOT NULL DEFAULT 1 CHECK (version_no > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  deleted_at timestamptz,
  CONSTRAINT company_settings_effective_range_ck CHECK (
    effective_to IS NULL OR effective_to > effective_from
  ),
  CONSTRAINT company_settings_key_effective_uq UNIQUE (company_id, setting_key, effective_from)
);

CREATE INDEX company_settings_lookup_idx
  ON company_settings (company_id, setting_key, effective_to);

CREATE TABLE branches (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  code varchar(32) NOT NULL,
  name varchar(160) NOT NULL,
  phone varchar(32),
  email varchar(160),
  address_json jsonb NOT NULL,
  tax_registration_no varchar(64),
  active boolean NOT NULL DEFAULT true,
  version_no integer NOT NULL DEFAULT 1 CHECK (version_no > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  deleted_at timestamptz,
  CONSTRAINT branches_code_uq UNIQUE (company_id, code),
  CONSTRAINT branches_company_id_id_uq UNIQUE (company_id, id)
);

CREATE INDEX branches_company_active_idx ON branches (company_id, active);

CREATE TABLE warehouses (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  branch_id uuid NOT NULL,
  code varchar(32) NOT NULL,
  name varchar(160) NOT NULL,
  address_json jsonb NOT NULL,
  allow_sales_issue boolean NOT NULL DEFAULT true,
  active boolean NOT NULL DEFAULT true,
  version_no integer NOT NULL DEFAULT 1 CHECK (version_no > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  deleted_at timestamptz,
  CONSTRAINT warehouses_branch_fk FOREIGN KEY (company_id, branch_id)
    REFERENCES branches(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT warehouses_code_uq UNIQUE (company_id, code),
  CONSTRAINT warehouses_company_id_id_uq UNIQUE (company_id, id),
  CONSTRAINT warehouses_company_branch_id_uq UNIQUE (company_id, branch_id, id)
);

CREATE INDEX warehouses_branch_active_idx ON warehouses (branch_id, active);

CREATE TABLE counters (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  branch_id uuid NOT NULL,
  code varchar(32) NOT NULL,
  name varchar(96) NOT NULL,
  default_warehouse_id uuid NOT NULL,
  active boolean NOT NULL DEFAULT true,
  version_no integer NOT NULL DEFAULT 1 CHECK (version_no > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  deleted_at timestamptz,
  CONSTRAINT counters_branch_fk FOREIGN KEY (company_id, branch_id)
    REFERENCES branches(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT counters_warehouse_fk FOREIGN KEY (company_id, branch_id, default_warehouse_id)
    REFERENCES warehouses(company_id, branch_id, id) ON DELETE RESTRICT,
  CONSTRAINT counters_code_uq UNIQUE (company_id, branch_id, code),
  CONSTRAINT counters_company_id_id_uq UNIQUE (company_id, id),
  CONSTRAINT counters_company_branch_id_uq UNIQUE (company_id, branch_id, id)
);

CREATE INDEX counters_branch_active_idx ON counters (branch_id, active);

CREATE TABLE employees (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  employee_no varchar(32) NOT NULL,
  branch_id uuid,
  full_name varchar(160) NOT NULL,
  phone varchar(32),
  job_title varchar(96),
  employment_status varchar(24) NOT NULL,
  active boolean NOT NULL DEFAULT true,
  version_no integer NOT NULL DEFAULT 1 CHECK (version_no > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  deleted_at timestamptz,
  CONSTRAINT employees_branch_fk FOREIGN KEY (company_id, branch_id)
    REFERENCES branches(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT employees_number_uq UNIQUE (company_id, employee_no),
  CONSTRAINT employees_company_id_id_uq UNIQUE (company_id, id)
);

CREATE INDEX employees_branch_active_idx ON employees (branch_id, active);
CREATE INDEX employees_full_name_idx ON employees (full_name);

