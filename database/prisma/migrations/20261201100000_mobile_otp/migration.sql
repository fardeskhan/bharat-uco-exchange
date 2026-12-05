-- Mobile OTP (v3.2 P1 item brought forward by the product owner, 1 Dec 2026; TM-I4, TM-T11): one-time codes for signing in
-- with a verified Indian mobile number and for verifying a mobile number on an account.
--
-- A challenge row is written for EVERY request, including numbers that belong to no eligible account, so responses and limits
-- are identical whether or not a number is registered (no enumeration). Only an HMAC of the code (keyed with the server pepper
-- and the challenge id) is stored, never the code; the number is stored as a peppered hash, plus encrypted only when it is the
-- number being verified. Rows are kept (no delete by the application) as the abuse and audit trail.

CREATE TABLE otp_challenges (
  id                  UUID PRIMARY KEY,
  user_id             UUID REFERENCES users(id),
  purpose             TEXT NOT NULL CHECK (purpose IN ('login', 'verify_mobile')),
  mobile_hash         TEXT NOT NULL CHECK (mobile_hash ~ '^[0-9a-f]{64}$'),
  mobile_enc          TEXT,
  ip_hash             TEXT NOT NULL CHECK (ip_hash ~ '^[0-9a-f]{64}$'),
  code_hash           TEXT CHECK (code_hash IS NULL OR code_hash ~ '^[0-9a-f]{64}$'),
  attempts            INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0 AND attempts <= 20),
  max_attempts        INTEGER NOT NULL CHECK (max_attempts BETWEEN 1 AND 10),
  expires_at          TIMESTAMPTZ NOT NULL,
  consumed_at         TIMESTAMPTZ,
  superseded_at       TIMESTAMPTZ,
  delivery_status     TEXT NOT NULL CHECK (delivery_status IN ('not_sent', 'captured', 'sent', 'failed')),
  provider_request_id TEXT,
  delivery_error      TEXT CHECK (delivery_error IS NULL OR length(delivery_error) <= 200),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- A code exists only for a challenge that targets an eligible account (or a mobile being verified).
  CONSTRAINT otp_challenges_code_needs_user CHECK (code_hash IS NULL OR user_id IS NOT NULL),
  CONSTRAINT otp_challenges_verify_has_number CHECK (purpose <> 'verify_mobile' OR mobile_enc IS NOT NULL)
);

CREATE INDEX otp_challenges_mobile_idx ON otp_challenges (mobile_hash, created_at);
CREATE INDEX otp_challenges_ip_idx ON otp_challenges (ip_hash, created_at);
CREATE INDEX otp_challenges_user_idx ON otp_challenges (user_id, purpose, created_at);

-- Re-state the grant function with the otp_challenges rule (it is re-applied by every later migration).
CREATE OR REPLACE FUNCTION ucoex_apply_grants() RETURNS void LANGUAGE plpgsql AS $$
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
  -- IMPL-28 / C1: recovery codes — no delete, update only the single-use state columns.
  IF EXISTS (SELECT 1 FROM pg_tables WHERE tablename = 'user_recovery_codes') THEN
    EXECUTE 'REVOKE UPDATE, DELETE, TRUNCATE ON user_recovery_codes FROM ucoex_app';
    EXECUTE 'GRANT UPDATE (used_at, revoked_at) ON user_recovery_codes TO ucoex_app';
  END IF;
  -- M4 / AD-1: the commission ledger is written only by commission_post_entry(); rules, obligations and deals are never deleted.
  IF EXISTS (SELECT 1 FROM pg_tables WHERE tablename = 'commission_ledger') THEN
    EXECUTE 'REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON commission_ledger FROM ucoex_app';
    EXECUTE 'REVOKE DELETE, TRUNCATE ON commission_rules, commission_obligations, deal_passes, deal_items FROM ucoex_app';
  END IF;
  -- Notifications: delivery history is kept (no delete by the application).
  IF EXISTS (SELECT 1 FROM pg_tables WHERE tablename = 'notifications') THEN
    EXECUTE 'REVOKE DELETE, TRUNCATE ON notifications FROM ucoex_app';
  END IF;
  -- Mobile OTP: challenges are the abuse and audit trail; only the state columns change after insert.
  IF EXISTS (SELECT 1 FROM pg_tables WHERE tablename = 'otp_challenges') THEN
    EXECUTE 'REVOKE UPDATE, DELETE, TRUNCATE ON otp_challenges FROM ucoex_app';
    EXECUTE 'GRANT UPDATE (attempts, consumed_at, superseded_at, delivery_status, provider_request_id, delivery_error) ON otp_challenges TO ucoex_app';
  END IF;
END $$;

SELECT ucoex_apply_grants();
