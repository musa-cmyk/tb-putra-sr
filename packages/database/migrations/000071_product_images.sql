-- Keputusan Owner 2026-11-17 (IMG-01): foto produk disimpan di database dan boleh
-- dipasang oleh Gudang & Admin (izin `master.product.update`). Satu foto utama per produk sesuai
-- TECHNICAL_CONTRACT_ADDENDUM ("products.image_attachment_id"); galeri banyak foto di luar lingkup.
-- Isi file disimpan di `attachment_contents` (tidak bisa diubah/dihapus); metadata di `attachments`
-- dengan klasifikasi PRODUCT_IMAGE. Mengganti foto membuat lampiran baru; riwayat tetap ada.
ALTER TABLE products ADD COLUMN image_attachment_id uuid;
ALTER TABLE products ADD CONSTRAINT products_image_attachment_fk
  FOREIGN KEY (company_id, image_attachment_id) REFERENCES attachments(company_id, id) ON DELETE RESTRICT;

CREATE TABLE attachment_contents (
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  attachment_id uuid NOT NULL,
  content bytea NOT NULL CHECK (octet_length(content) BETWEEN 1 AND 524288),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  CONSTRAINT attachment_contents_pk PRIMARY KEY (company_id, attachment_id),
  CONSTRAINT attachment_contents_attachment_fk FOREIGN KEY (company_id, attachment_id)
    REFERENCES attachments(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT attachment_contents_created_by_fk FOREIGN KEY (company_id, created_by)
    REFERENCES users(company_id, id) ON DELETE RESTRICT
);

CREATE FUNCTION guard_attachment_content_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Attachment content is immutable' USING ERRCODE = '23514';
END;
$$;
CREATE TRIGGER attachment_contents_immutable BEFORE UPDATE OR DELETE ON attachment_contents
FOR EACH ROW EXECUTE FUNCTION guard_attachment_content_immutable();

-- A product may only point at a stored PRODUCT_IMAGE of the same company with an allowed type.
CREATE FUNCTION guard_product_image_attachment() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.image_attachment_id IS NOT NULL
    AND (TG_OP = 'INSERT' OR NEW.image_attachment_id IS DISTINCT FROM OLD.image_attachment_id)
    AND NOT EXISTS (
      SELECT 1 FROM attachments a
      JOIN attachment_contents c ON c.company_id = a.company_id AND c.attachment_id = a.id
      WHERE a.company_id = NEW.company_id AND a.id = NEW.image_attachment_id
        AND a.classification = 'PRODUCT_IMAGE' AND a.deleted_at IS NULL
        AND a.mime_type IN ('image/jpeg', 'image/png', 'image/webp')
        AND a.byte_size = octet_length(c.content)
    )
  THEN
    RAISE EXCEPTION 'Product image must be a stored PRODUCT_IMAGE attachment' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER products_image_attachment_guard BEFORE INSERT OR UPDATE OF image_attachment_id ON products
FOR EACH ROW EXECUTE FUNCTION guard_product_image_attachment();
