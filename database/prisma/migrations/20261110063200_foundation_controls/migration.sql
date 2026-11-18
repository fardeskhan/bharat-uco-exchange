-- Foundation controls that Prisma can't express (v3.2 §0.2, §9.12, §11, §12, §5.8; IMPL-01).

-- ───────────── 1. Status and enum CHECK constraints (§11 names exactly) ─────────────
ALTER TABLE users ADD CONSTRAINT users_status_check
  CHECK (status IN ('pending_verification','active','locked','suspended','closed'));
ALTER TABLE user_tokens ADD CONSTRAINT user_tokens_purpose_check
  CHECK (purpose IN ('verify_email','password_reset','mfa_challenge'));
ALTER TABLE roles ADD CONSTRAINT roles_scope_check CHECK (scope IN ('platform','org'));
ALTER TABLE staff_conflicts ADD CONSTRAINT staff_conflicts_kind_check
  CHECK (kind IN ('membership','family','financial','other'));
ALTER TABLE platform_staff_roles ADD CONSTRAINT platform_staff_roles_maker_checker_check
  CHECK (granted_by IS NULL OR approved_by IS NULL OR granted_by <> approved_by);

ALTER TABLE organizations ADD CONSTRAINT organizations_org_type_check
  CHECK (org_type IN ('generator','aggregator','buyer','operator'));
ALTER TABLE organizations ADD CONSTRAINT organizations_status_check
  CHECK (status IN ('active','restricted','suspended','closed'));
ALTER TABLE organizations ADD CONSTRAINT organizations_verification_status_check
  CHECK (verification_status IN ('draft','pending_review','info_requested','verified','rejected','expired','revoked'));
-- GSTIN optional where not applicable, but then an exemption reason is required once submitted (§12, B14/B15).
ALTER TABLE organizations ADD CONSTRAINT organizations_gstin_or_exemption_check
  CHECK (verification_status = 'draft' OR gstin IS NOT NULL OR gstin_exemption_reason IS NOT NULL);
ALTER TABLE organizations ADD CONSTRAINT organizations_gstin_format_check
  CHECK (gstin IS NULL OR gstin ~ '^[0-9]{2}[A-Z0-9]{10}[0-9A-Z][Z][0-9A-Z]$');

ALTER TABLE organization_members ADD CONSTRAINT organization_members_status_check
  CHECK (status IN ('invited','active','removed'));
ALTER TABLE sites ADD CONSTRAINT sites_frying_band_check
  CHECK (frying_oil_per_day_band IS NULL OR frying_oil_per_day_band IN ('<=50','>50'));
ALTER TABLE aggregators ADD CONSTRAINT aggregators_capability_status_check
  CHECK (capability_status IN ('none','applicant','approved','restricted','suspended','revoked'));
ALTER TABLE aggregators ADD CONSTRAINT aggregators_exception_type_check
  CHECK (exception_type IS NULL OR exception_type = 'founding');

ALTER TABLE admin_actions ADD CONSTRAINT admin_actions_status_check
  CHECK (status IN ('pending','escalated','external_review_required','approved','rejected','expired','stale'));
-- Maker, checker and director pairwise distinct when set (§11.19).
ALTER TABLE admin_actions ADD CONSTRAINT admin_actions_distinct_people_check
  CHECK ((checker_id IS NULL OR checker_id <> maker_id)
     AND (director_id IS NULL OR (director_id <> maker_id AND (checker_id IS NULL OR director_id <> checker_id))));
-- IMPL-01: both audit values present together, and a Director only when the gross total exceeded the threshold.
ALTER TABLE admin_actions ADD CONSTRAINT admin_actions_b9_pair_check
  CHECK ((gross_total_tested IS NULL) = (threshold_applied IS NULL));
ALTER TABLE admin_actions ADD CONSTRAINT admin_actions_b9_director_check
  CHECK (director_id IS NULL OR action_type NOT IN ('commission.waive','commission.write_off')
         OR (gross_total_tested IS NOT NULL AND gross_total_tested > threshold_applied));

ALTER TABLE release_gate_signoffs ADD CONSTRAINT release_gate_signoffs_gate_check
  CHECK (gate IN ('G0','G1','G2','G3'));

-- ───────────── 2. Partial unique indexes (§12) ─────────────
CREATE UNIQUE INDEX users_mobile_e164_key ON users (mobile_e164) WHERE mobile_e164 IS NOT NULL;
CREATE UNIQUE INDEX platform_staff_roles_active_key ON platform_staff_roles (user_id, role_id) WHERE revoked_at IS NULL;
CREATE INDEX staff_conflicts_active_idx ON staff_conflicts (user_id, org_id) WHERE ended_at IS NULL;

CREATE UNIQUE INDEX organizations_gstin_active_key ON organizations (gstin)
  WHERE gstin IS NOT NULL AND verification_status <> 'rejected' AND status <> 'closed';
-- PAN is the identity key. Exemption ONLY for operator orgs and orgs marked internal by maker-checker (§12, B1);
-- not a general bypass.
CREATE UNIQUE INDEX organizations_pan_hash_active_key ON organizations (pan_hash)
  WHERE pan_hash IS NOT NULL AND verification_status <> 'rejected' AND status <> 'closed'
    AND org_type <> 'operator' AND NOT is_cosmy_internal_unit;

CREATE UNIQUE INDEX organization_members_active_key ON organization_members (org_id, user_id)
  WHERE removed_at IS NULL AND user_id IS NOT NULL;

-- ───────────── 3. Role and permission catalogue (§5.3, §5.8). Changed only by migration or maker-checker ─────────────
INSERT INTO roles (id, code, scope, org_type, description) VALUES
 ('0195f000-0000-7000-8000-000000000101','org_owner','org',NULL,'Organization owner; holds binding acceptance (deal:accept)'),
 ('0195f000-0000-7000-8000-000000000102','org_staff','org',NULL,'Organization staff; rights granted by the owner'),
 ('0195f000-0000-7000-8000-000000000103','org_finance_staff','org',NULL,'Organization finance staff; reads commission statements'),
 ('0195f000-0000-7000-8000-000000000104','collection_agent','org','aggregator','Aggregator collection agent; assigned jobs only'),
 ('0195f000-0000-7000-8000-000000000201','support','platform',NULL,'COSMY Support (read-only, masked PII)'),
 ('0195f000-0000-7000-8000-000000000202','compliance','platform',NULL,'COSMY Compliance'),
 ('0195f000-0000-7000-8000-000000000203','finance','platform',NULL,'COSMY Finance'),
 ('0195f000-0000-7000-8000-000000000204','academy_admin','platform',NULL,'COSMY Academy Admin'),
 ('0195f000-0000-7000-8000-000000000205','super_admin','platform',NULL,'COSMY Super Admin'),
 ('0195f000-0000-7000-8000-000000000206','independent_reviewer','platform',NULL,'Independent Reviewer: checker and appeal decider of last resort; never a maker; no permissions'),
 ('0195f000-0000-7000-8000-000000000207','director','platform',NULL,'Director: additional approver above the B9 threshold; no permissions');

-- Exactly one active owner per organization (§12).
CREATE UNIQUE INDEX organization_members_one_owner_key ON organization_members (org_id)
  WHERE role_id = '0195f000-0000-7000-8000-000000000101' AND removed_at IS NULL;

INSERT INTO permissions (id, code)
SELECT gen_random_uuid(), p FROM unnest(ARRAY[
  'verify:org','org:suspend','user:suspend','aggregator:review','dispute:resolve','dispute:resolve:approve',
  'dispute:appeal:decide','compliance:manage','compliance:fraud','collection:route','inventory:quarantine','ops:read',
  'finance:commission','finance:payment:verify','finance:payments','finance:refund','academy:manage',
  'academy:enrollment','academy:certificate','settings:manage','staff:manage','audit:read','reports:read',
  'org:manage','collection:request','collection:confirm','collection:manage','collection:execute',
  'inventory:manage','offer:manage','deal:propose','deal:accept','settlement:report','commission:read'
]) AS p;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM (VALUES
  ('org_owner','org:manage'),('org_owner','collection:request'),('org_owner','collection:confirm'),
  ('org_owner','collection:manage'),('org_owner','collection:execute'),('org_owner','inventory:manage'),
  ('org_owner','offer:manage'),('org_owner','deal:propose'),('org_owner','deal:accept'),
  ('org_owner','settlement:report'),('org_owner','commission:read'),
  ('org_staff','collection:request'),('org_staff','collection:manage'),('org_staff','inventory:manage'),
  ('org_staff','offer:manage'),('org_staff','deal:propose'),('org_staff','settlement:report'),
  ('org_finance_staff','commission:read'),
  ('collection_agent','collection:execute'),
  ('support','ops:read'),
  ('compliance','verify:org'),('compliance','org:suspend'),('compliance','user:suspend'),
  ('compliance','aggregator:review'),('compliance','dispute:resolve'),('compliance','dispute:resolve:approve'),
  ('compliance','compliance:manage'),('compliance','compliance:fraud'),('compliance','collection:route'),
  ('compliance','inventory:quarantine'),('compliance','ops:read'),('compliance','academy:enrollment'),
  ('compliance','academy:certificate'),('compliance','settings:manage'),('compliance','audit:read'),
  ('compliance','reports:read'),
  ('finance','dispute:resolve'),('finance','finance:commission'),('finance','finance:payment:verify'),
  ('finance','finance:payments'),('finance','finance:refund'),('finance','ops:read'),
  ('finance','settings:manage'),('finance','reports:read'),
  ('academy_admin','academy:manage'),('academy_admin','academy:enrollment'),('academy_admin','academy:certificate'),
  ('super_admin','user:suspend'),('super_admin','dispute:resolve:approve'),('super_admin','dispute:appeal:decide'),
  ('super_admin','collection:route'),('super_admin','finance:payment:verify'),('super_admin','ops:read'),
  ('super_admin','settings:manage'),('super_admin','staff:manage'),('super_admin','audit:read'),
  ('super_admin','reports:read')
) AS m(role_code, perm_code)
JOIN roles r ON r.code = m.role_code
JOIN permissions p ON p.code = m.perm_code;

-- ───────────── 4. Append-only enforcement (🔒 tables) ─────────────
CREATE TABLE ucoex_append_only_tables (table_name TEXT PRIMARY KEY);

CREATE FUNCTION ucoex_forbid_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'APPEND_ONLY: % on % is not allowed', TG_OP, TG_TABLE_NAME
    USING ERRCODE = 'insufficient_privilege';
END $$;

CREATE FUNCTION ucoex_make_append_only(t TEXT) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO ucoex_append_only_tables VALUES (t) ON CONFLICT DO NOTHING;
  EXECUTE format('DROP TRIGGER IF EXISTS %I ON %I', t || '_append_only', t);
  EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION ucoex_forbid_mutation()',
                 t || '_append_only', t);
END $$;

SELECT ucoex_make_append_only('audit_logs');
SELECT ucoex_make_append_only('system_settings_versions');
SELECT ucoex_make_append_only('release_gate_signoffs');

-- admin_actions: status moves, but identity fields and executed/B9 audit values are write-once (D4, IMPL-01).
CREATE FUNCTION ucoex_admin_actions_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'APPEND_ONLY: DELETE on admin_actions is not allowed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.action_type IS DISTINCT FROM OLD.action_type OR NEW.maker_id IS DISTINCT FROM OLD.maker_id
     OR NEW.payload IS DISTINCT FROM OLD.payload OR NEW.maker_at IS DISTINCT FROM OLD.maker_at
     OR NEW.target_type IS DISTINCT FROM OLD.target_type OR NEW.target_id IS DISTINCT FROM OLD.target_id THEN
    RAISE EXCEPTION 'WRITE_ONCE: admin action identity fields are immutable' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.executed_at IS NOT NULL AND NEW.executed_at IS DISTINCT FROM OLD.executed_at THEN
    RAISE EXCEPTION 'WRITE_ONCE: executed_at is set once (D4)' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.gross_total_tested IS NOT NULL AND NEW.gross_total_tested IS DISTINCT FROM OLD.gross_total_tested THEN
    RAISE EXCEPTION 'WRITE_ONCE: gross_total_tested is immutable (IMPL-01)' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.threshold_applied IS NOT NULL AND NEW.threshold_applied IS DISTINCT FROM OLD.threshold_applied THEN
    RAISE EXCEPTION 'WRITE_ONCE: threshold_applied is immutable (IMPL-01)' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER admin_actions_guard BEFORE UPDATE OR DELETE ON admin_actions
  FOR EACH ROW EXECUTE FUNCTION ucoex_admin_actions_guard();

-- ───────────── 5. Application role grants (re-run at the end of every migration) ─────────────
CREATE FUNCTION ucoex_apply_grants() RETURNS void LANGUAGE plpgsql AS $$
DECLARE t TEXT;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ucoex_app') THEN
    RAISE NOTICE 'role ucoex_app not present; grants skipped';
    RETURN;
  END IF;
  EXECUTE 'GRANT USAGE ON SCHEMA public TO ucoex_app';
  EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ucoex_app';
  EXECUTE 'GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ucoex_app';
  FOR t IN SELECT table_name FROM ucoex_append_only_tables LOOP
    EXECUTE format('REVOKE UPDATE, DELETE, TRUNCATE ON %I FROM ucoex_app', t);
  END LOOP;
  EXECUTE 'REVOKE DELETE, TRUNCATE ON admin_actions FROM ucoex_app';
  -- Catalogues and migration metadata are read-only for the application.
  EXECUTE 'REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON roles, permissions, role_permissions, ucoex_append_only_tables FROM ucoex_app';
  IF EXISTS (SELECT 1 FROM pg_tables WHERE tablename = '_prisma_migrations') THEN
    EXECUTE 'REVOKE ALL ON _prisma_migrations FROM ucoex_app';
  END IF;
END $$;

SELECT ucoex_apply_grants();
