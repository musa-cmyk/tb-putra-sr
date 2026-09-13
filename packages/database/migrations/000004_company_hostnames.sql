CREATE TABLE company_hostnames (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  hostname varchar(253) NOT NULL,
  site_type varchar(16) NOT NULL,
  hostname_type varchar(16) NOT NULL,
  verification_status varchar(24) NOT NULL DEFAULT 'PENDING',
  is_primary boolean NOT NULL DEFAULT false,
  redirect_to_primary boolean NOT NULL DEFAULT false,
  verification_method varchar(24),
  verification_token_hash char(64),
  verified_at timestamptz,
  verified_by uuid,
  active boolean NOT NULL DEFAULT true,
  version_no integer NOT NULL DEFAULT 1 CHECK (version_no > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  deleted_at timestamptz,
  CONSTRAINT company_hostnames_verified_by_fk FOREIGN KEY (company_id, verified_by)
    REFERENCES users(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT company_hostnames_created_by_fk FOREIGN KEY (company_id, created_by)
    REFERENCES users(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT company_hostnames_updated_by_fk FOREIGN KEY (company_id, updated_by)
    REFERENCES users(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT company_hostnames_site_type_ck CHECK (site_type IN ('PUBLIC', 'OPERATIONS')),
  CONSTRAINT company_hostnames_type_ck CHECK (hostname_type IN ('PRIMARY', 'ALIAS', 'STAGING')),
  CONSTRAINT company_hostnames_status_ck CHECK (verification_status IN ('PENDING', 'VERIFIED', 'REVOKED')),
  CONSTRAINT company_hostnames_method_ck CHECK (
    verification_method IS NULL OR verification_method IN ('DNS_TXT', 'MANAGED_DOMAIN', 'STAGING_SYSTEM')
  ),
  CONSTRAINT company_hostnames_primary_ck CHECK (
    (hostname_type = 'PRIMARY' AND is_primary = true)
    OR hostname_type IN ('ALIAS', 'STAGING')
  ),
  CONSTRAINT company_hostnames_verified_ck CHECK (
    verification_status <> 'VERIFIED' OR (verified_at IS NOT NULL AND verification_method IS NOT NULL)
  ),
  CONSTRAINT company_hostnames_company_id_id_uq UNIQUE (company_id, id)
);

CREATE UNIQUE INDEX company_hostnames_hostname_uq ON company_hostnames (lower(hostname));
CREATE UNIQUE INDEX company_hostnames_primary_uq
  ON company_hostnames (company_id, site_type)
  WHERE active AND is_primary AND verification_status = 'VERIFIED' AND hostname_type <> 'STAGING';
CREATE INDEX company_hostnames_company_site_active_idx
  ON company_hostnames (company_id, site_type, active);
CREATE INDEX company_hostnames_status_active_idx
  ON company_hostnames (verification_status, active);

