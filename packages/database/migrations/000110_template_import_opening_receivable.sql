-- IMP-05 (Owner 2026-12-08): opening receivables = the store's old unpaid invoices, payable at the counter.
-- An old invoice becomes a POSTED sales_invoices row WITHOUT a sales order (it is not new revenue: sales
-- reports read invoices through their orders) plus one INVOICE receivable entry, so the existing payment,
-- aging and credit-exposure flows work on it unchanged. Such an invoice exists only as evidence of a row
-- of an approved TEMPLATE import batch. Additive: no existing invoice changes meaning.
ALTER TABLE migration_batches DROP CONSTRAINT migration_batches_import_type_check;
ALTER TABLE migration_batches
  ADD CONSTRAINT migration_batches_import_type_check CHECK(
    (source_system='DEMO' AND import_type='PRODUCT_SKU')
    OR (source_system='TEMPLATE'
      AND import_type IN('CUSTOMER','PRODUCT','OPENING_STOCK','OPENING_DEPOSIT','OPENING_RECEIVABLE')));
ALTER TABLE migration_mappings DROP CONSTRAINT migration_mappings_entity_type_check;
ALTER TABLE migration_mappings
  ADD CONSTRAINT migration_mappings_entity_type_check
  CHECK(entity_type IN('product_sku','customer','opening_stock','opening_deposit','opening_receivable'));
ALTER TABLE migration_rows DROP CONSTRAINT migration_rows_entity_type_check,
  DROP CONSTRAINT migration_rows_target_table_check;
ALTER TABLE migration_rows
  ADD CONSTRAINT migration_rows_entity_type_check
    CHECK(entity_type IN('product','sku','customer','opening_stock','opening_deposit','opening_receivable')),
  ADD CONSTRAINT migration_rows_target_table_check
    CHECK(target_table IN('products','product_skus','customers','inventory_postings','customer_deposit_ledger',
      'sales_invoices'));

ALTER TABLE sales_invoices ALTER COLUMN sales_order_id DROP NOT NULL,
  ADD COLUMN opening_import_row_id uuid,
  ADD CONSTRAINT sales_invoices_origin_check CHECK((sales_order_id IS NULL)=(opening_import_row_id IS NOT NULL)),
  ADD CONSTRAINT sales_invoices_opening_row_fk FOREIGN KEY(company_id,opening_import_row_id)
    REFERENCES migration_rows(company_id,id) ON DELETE RESTRICT;
CREATE UNIQUE INDEX sales_invoices_opening_row_uq ON sales_invoices(company_id,opening_import_row_id)
  WHERE opening_import_row_id IS NOT NULL;

-- Entity/target pairing and same-company targets now include opening invoices.
CREATE OR REPLACE FUNCTION guard_migration_evidence() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Migration evidence cannot be deleted' USING ERRCODE='23514'; END IF;
 IF TG_TABLE_NAME IN('migration_mappings','external_identifiers') AND TG_OP='UPDATE' THEN RAISE EXCEPTION 'Mapping evidence immutable' USING ERRCODE='23514'; END IF;
 IF TG_TABLE_NAME='migration_batches' AND TG_OP='UPDATE' THEN
  IF (NEW.id,NEW.company_id,NEW.source_system,NEW.source_version,NEW.import_type,NEW.branch_id,NEW.created_at,NEW.created_by) IS DISTINCT FROM (OLD.id,OLD.company_id,OLD.source_system,OLD.source_version,OLD.import_type,OLD.branch_id,OLD.created_at,OLD.created_by) OR NEW.version_no<>OLD.version_no+1 THEN RAISE EXCEPTION 'Batch immutable/version conflict' USING ERRCODE='23514'; END IF;
  IF OLD.status IN('RECONCILED','CANCELLED','SUPERSEDED') THEN RAISE EXCEPTION 'Terminal batch immutable' USING ERRCODE='23514'; END IF;
  IF NOT (
    (OLD.status='DRAFT' AND NEW.status IN('FILE_UPLOADED','CANCELLED')) OR
    (OLD.status IN('FILE_UPLOADED','MAPPED') AND NEW.status IN('FILE_UPLOADED','MAPPED','CANCELLED')) OR
    (OLD.status IN('MAPPED','FAILED') AND NEW.status='VALIDATING') OR
    (OLD.status='VALIDATING' AND NEW.status IN('VALIDATED','FAILED')) OR
    (OLD.status='VALIDATED' AND NEW.status IN('NEEDS_REVIEW','FILE_UPLOADED','MAPPED','CANCELLED')) OR
    (OLD.status='NEEDS_REVIEW' AND NEW.status IN('APPROVED','FILE_UPLOADED','MAPPED','CANCELLED')) OR
    (OLD.status='APPROVED' AND NEW.status IN('COMMITTING','FILE_UPLOADED','MAPPED','CANCELLED')) OR
    (OLD.status='COMMITTING' AND NEW.status='COMMITTED') OR
    (OLD.status='COMMITTED' AND NEW.status='RECONCILING') OR
    (OLD.status='RECONCILING' AND NEW.status='RECONCILED') OR
    (OLD.status='FAILED' AND NEW.status IN('FILE_UPLOADED','MAPPED','CANCELLED'))
  ) THEN RAISE EXCEPTION 'Invalid migration state transition' USING ERRCODE='23514'; END IF;
  IF NEW.file_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM migration_files WHERE id=NEW.file_id AND company_id=NEW.company_id AND migration_batch_id=NEW.id) THEN RAISE EXCEPTION 'File belongs to another batch' USING ERRCODE='23503'; END IF;
  IF OLD.status IN('COMMITTED','RECONCILING') AND ((NEW.file_id,NEW.mapping_id,NEW.approved_snapshot_json,NEW.committed_at) IS DISTINCT FROM (OLD.file_id,OLD.mapping_id,OLD.approved_snapshot_json,OLD.committed_at) OR NEW.status NOT IN('RECONCILING','RECONCILED')) THEN RAISE EXCEPTION 'Committed batch immutable' USING ERRCODE='23514'; END IF;
 END IF;
 IF TG_TABLE_NAME='migration_files' AND TG_OP='UPDATE' THEN
  IF NOT ((OLD.scan_status='UPLOADING' AND NEW.scan_status='QUARANTINED') OR (OLD.scan_status IN('QUARANTINED','UNAVAILABLE') AND NEW.scan_status IN('CLEAN','REJECTED','UNAVAILABLE')) OR (OLD.scan_status='CLEAN' AND NEW.scan_status='CLEAN' AND NEW.attachment_id IS NOT DISTINCT FROM OLD.attachment_id)) THEN RAISE EXCEPTION 'Invalid scan state transition' USING ERRCODE='23514'; END IF;
  IF (NEW.id,NEW.company_id,NEW.migration_batch_id,NEW.original_name,NEW.media_type,NEW.sha256,NEW.byte_size,NEW.storage_key,NEW.schema_version,NEW.created_at,NEW.created_by) IS DISTINCT FROM (OLD.id,OLD.company_id,OLD.migration_batch_id,OLD.original_name,OLD.media_type,OLD.sha256,OLD.byte_size,OLD.storage_key,OLD.schema_version,OLD.created_at,OLD.created_by) OR NEW.version_no<>OLD.version_no+1 OR (OLD.scan_evidence_json IS NOT NULL AND NEW.scan_evidence_json IS DISTINCT FROM OLD.scan_evidence_json) THEN RAISE EXCEPTION 'File evidence immutable' USING ERRCODE='23514'; END IF;
 END IF;
 IF TG_TABLE_NAME='migration_rows' AND TG_OP='UPDATE' THEN
  IF NEW.version_no<>OLD.version_no+1 OR (NEW.created_at,NEW.created_by,NEW.source_system,NEW.source_version) IS DISTINCT FROM (OLD.created_at,OLD.created_by,OLD.source_system,OLD.source_version) THEN RAISE EXCEPTION 'Row version/provenance immutable' USING ERRCODE='23514'; END IF;
  IF (NEW.id,NEW.company_id,NEW.batch_id,NEW.file_id,NEW.row_ref,NEW.entity_type,NEW.source_record_id,NEW.source_hash,NEW.raw_json,NEW.normalized_json,NEW.mapping_version,NEW.transform_version) IS DISTINCT FROM (OLD.id,OLD.company_id,OLD.batch_id,OLD.file_id,OLD.row_ref,OLD.entity_type,OLD.source_record_id,OLD.source_hash,OLD.raw_json,OLD.normalized_json,OLD.mapping_version,OLD.transform_version) OR OLD.validation_status IN('COMMITTED','REPLAYED') THEN RAISE EXCEPTION 'Raw/committed row immutable' USING ERRCODE='23514'; END IF;
 END IF;
 IF TG_TABLE_NAME IN('migration_rows','external_identifiers') THEN
  IF NEW.target_table IS NOT NULL AND NOT ((NEW.entity_type='product' AND NEW.target_table='products')
      OR (NEW.entity_type='sku' AND NEW.target_table='product_skus')
      OR (NEW.entity_type='customer' AND NEW.target_table='customers')
      OR (NEW.entity_type='opening_stock' AND NEW.target_table='inventory_postings' AND TG_TABLE_NAME='migration_rows')
      OR (NEW.entity_type='opening_deposit' AND NEW.target_table='customer_deposit_ledger' AND TG_TABLE_NAME='migration_rows')
      OR (NEW.entity_type='opening_receivable' AND NEW.target_table='sales_invoices' AND TG_TABLE_NAME='migration_rows')) THEN RAISE EXCEPTION 'Target entity mismatch' USING ERRCODE='23514'; END IF;
  IF NEW.target_id IS NOT NULL AND ((NEW.target_table='products' AND NOT EXISTS(SELECT 1 FROM products WHERE company_id=NEW.company_id AND id=NEW.target_id))
      OR (NEW.target_table='product_skus' AND NOT EXISTS(SELECT 1 FROM product_skus WHERE company_id=NEW.company_id AND id=NEW.target_id))
      OR (NEW.target_table='customers' AND NOT EXISTS(SELECT 1 FROM customers WHERE company_id=NEW.company_id AND id=NEW.target_id))
      OR (NEW.target_table='inventory_postings' AND NOT EXISTS(SELECT 1 FROM inventory_postings WHERE company_id=NEW.company_id AND id=NEW.target_id))
      OR (NEW.target_table='customer_deposit_ledger' AND NOT EXISTS(SELECT 1 FROM customer_deposit_ledger WHERE company_id=NEW.company_id AND id=NEW.target_id))
      OR (NEW.target_table='sales_invoices' AND NOT EXISTS(SELECT 1 FROM sales_invoices WHERE company_id=NEW.company_id AND id=NEW.target_id))) THEN RAISE EXCEPTION 'Cross-company target' USING ERRCODE='23503'; END IF;
 END IF;
 IF TG_TABLE_NAME='migration_rows' THEN
  IF NOT EXISTS(SELECT 1 FROM migration_files WHERE id=NEW.file_id AND company_id=NEW.company_id AND migration_batch_id=NEW.batch_id AND scan_status='CLEAN') THEN RAISE EXCEPTION 'Staging requires scanned file of same batch' USING ERRCODE='23503'; END IF;
 END IF;
 RETURN NEW;
END; $$;


CREATE OR REPLACE FUNCTION guard_sales_invoice_identity() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE origin record;
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Invoice history cannot be deleted' USING ERRCODE='23514'; END IF;
  IF TG_OP='UPDATE' THEN
    IF (NEW.id,NEW.company_id,NEW.branch_id,NEW.document_no,NEW.created_at,NEW.created_by,NEW.sales_order_id,
        NEW.opening_import_row_id)
      IS DISTINCT FROM (OLD.id,OLD.company_id,OLD.branch_id,OLD.document_no,OLD.created_at,OLD.created_by,OLD.sales_order_id,
        OLD.opening_import_row_id) THEN
      RAISE EXCEPTION 'Invoice identity is immutable' USING ERRCODE='23514';
    END IF;
    IF OLD.status<>'DRAFT' AND
      ((NEW.customer_id,NEW.invoice_date,NEW.due_date,NEW.original_amount,NEW.tax_document_no,NEW.posted_at,NEW.posted_by)
       IS DISTINCT FROM (OLD.customer_id,OLD.invoice_date,OLD.due_date,OLD.original_amount,OLD.tax_document_no,OLD.posted_at,OLD.posted_by)
       OR NEW.status='DRAFT') THEN
      RAISE EXCEPTION 'Posted invoice payload cannot be rewritten' USING ERRCODE='23514';
    END IF;
  END IF;
  -- IMP-05: an old unpaid invoice from the store's records has no sales order; it is the evidence of
  -- one opening_receivable row of an approved TEMPLATE import (customer by code, number, amount, dates).
  IF NEW.sales_order_id IS NULL THEN
    IF TG_OP='INSERT' AND (NEW.status<>'POSTED' OR NEW.customer_id IS NULL OR NEW.paid_amount_cache<>0
        OR NEW.remaining_amount_cache<>NEW.original_amount OR NEW.original_amount<=0 OR NEW.payment_status<>'UNPAID'
        OR NOT EXISTS(SELECT 1 FROM migration_rows r JOIN migration_batches b ON b.company_id=r.company_id AND b.id=r.batch_id
          JOIN customers c ON c.company_id=r.company_id AND c.id=NEW.customer_id
        WHERE r.company_id=NEW.company_id AND r.id=NEW.opening_import_row_id AND r.entity_type='opening_receivable'
          AND b.source_system='TEMPLATE' AND b.import_type='OPENING_RECEIVABLE' AND b.status='COMMITTING'
          AND b.approved_snapshot_json IS NOT NULL
          AND upper(c.customer_no)=r.normalized_json->>'customer_no'
          AND upper(NEW.document_no)=r.normalized_json->>'document_no'
          AND r.normalized_json->>'amount_value' ~ '^[0-9]{1,17}(\.[0-9]{1,2})?$'
          AND (r.normalized_json->>'amount_value')::numeric=NEW.original_amount
          AND r.normalized_json->>'invoice_date_value'=NEW.invoice_date::text
          AND r.normalized_json->>'due_date_value'=NEW.due_date::text)) THEN
      RAISE EXCEPTION 'An opening invoice needs its approved import row' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;
  SELECT branch_id,customer_id INTO origin FROM sales_orders
    WHERE company_id=NEW.company_id AND id=NEW.sales_order_id FOR SHARE NOWAIT;
  IF NOT FOUND OR origin.branch_id<>NEW.branch_id OR origin.customer_id IS DISTINCT FROM NEW.customer_id THEN
    RAISE EXCEPTION 'Invoice order binding mismatch' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;


CREATE OR REPLACE FUNCTION check_sales_invoice_posting() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE origin record; ordr record; lines record;
BEGIN
  IF NEW.status NOT IN ('POSTED','LOCKED') THEN RETURN NULL; END IF;
  -- IMP-05: an opening invoice carries exactly one INVOICE receivable entry of its amount, no lines.
  IF NEW.sales_order_id IS NULL THEN
    SELECT count(*) AS n,coalesce(sum(amount_delta),0) AS amount INTO origin FROM receivable_ledger
      WHERE company_id=NEW.company_id AND sales_invoice_id=NEW.id AND entry_type='INVOICE';
    IF origin.n<>1 OR origin.amount<>NEW.original_amount OR NEW.customer_id IS NULL
      OR NEW.paid_amount_cache<0 OR NEW.remaining_amount_cache<0
      OR NEW.paid_amount_cache+NEW.remaining_amount_cache<>NEW.original_amount
      OR EXISTS(SELECT 1 FROM sales_invoice_items WHERE company_id=NEW.company_id AND sales_invoice_id=NEW.id)
    THEN RAISE EXCEPTION 'Opening invoice requires its origin receivable and consistent totals' USING ERRCODE='23514'; END IF;
    RETURN NULL;
  END IF;
  SELECT grand_total,customer_id,status INTO ordr FROM sales_orders
    WHERE company_id=NEW.company_id AND id=NEW.sales_order_id;
  SELECT count(*) AS n,coalesce(sum(amount_delta),0) AS amount INTO origin FROM receivable_ledger
    WHERE company_id=NEW.company_id AND sales_invoice_id=NEW.id AND entry_type='INVOICE';
  SELECT count(*) AS n,coalesce(sum(line_total),0) AS total INTO lines FROM sales_invoice_items
    WHERE company_id=NEW.company_id AND sales_invoice_id=NEW.id;
  IF NOT EXISTS(SELECT 1 FROM sales_order_postings p WHERE p.company_id=NEW.company_id
       AND p.sales_invoice_id=NEW.id AND p.sales_order_id=NEW.sales_order_id)
    OR ordr.status IS DISTINCT FROM 'POSTED' OR ordr.grand_total IS DISTINCT FROM NEW.original_amount
    OR ordr.customer_id IS DISTINCT FROM NEW.customer_id OR NEW.customer_id IS NULL
    OR origin.n<>1 OR origin.amount<>NEW.original_amount
    OR lines.n<1 OR NEW.paid_amount_cache<0 OR NEW.remaining_amount_cache<0
    OR NEW.paid_amount_cache+NEW.remaining_amount_cache<>NEW.original_amount
  THEN RAISE EXCEPTION 'Posted invoice requires its order posting, origin receivable and consistent totals' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END $$;

