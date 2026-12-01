-- Release B: QR code on certificate PDFs (v3.2 §8.2). Additive. The certificate PDF is deterministic and its SHA-256 is stored at
-- issue; a download re-renders it and must reproduce that hash. Adding the QR image changes the rendering, so the layout is versioned:
-- certificates issued before this migration keep layout 1 (text only) and verify exactly as before; new certificates use layout 2
-- (the same text plus a QR code that encodes the public verification URL). The layout is fixed at issue like the other snapshots.
ALTER TABLE academy_certificates ADD COLUMN pdf_layout INT NOT NULL DEFAULT 1 CHECK (pdf_layout IN (1, 2));

CREATE OR REPLACE FUNCTION ucoex_academy_certificates_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'APPEND_ONLY: certificates are never deleted' USING ERRCODE = 'insufficient_privilege'; END IF;
  IF NEW.enrollment_id IS DISTINCT FROM OLD.enrollment_id OR NEW.user_id IS DISTINCT FROM OLD.user_id OR NEW.verification_code IS DISTINCT FROM OLD.verification_code
     OR NEW.holder_name_snapshot IS DISTINCT FROM OLD.holder_name_snapshot OR NEW.course_title_snapshot IS DISTINCT FROM OLD.course_title_snapshot
     OR NEW.issued_at IS DISTINCT FROM OLD.issued_at OR NEW.pdf_sha256 IS DISTINCT FROM OLD.pdf_sha256 OR NEW.pdf_layout IS DISTINCT FROM OLD.pdf_layout THEN
    RAISE EXCEPTION 'CERTIFICATE_GUARD: an issued certificate is fixed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.status = 'revoked' THEN RAISE EXCEPTION 'CERTIFICATE_GUARD: revoked is terminal' USING ERRCODE = 'insufficient_privilege'; END IF;
  RETURN NEW;
END $$;

SELECT ucoex_apply_grants();
