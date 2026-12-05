-- Notifications outbox for e-mail delivery (v3.2 §12 "notifications", §16.9 send-notification-email "on event, with retries").
-- Every message the platform sends is recorded here before delivery. The recipient address and the payload (which can contain
-- single-use verification or reset links) are stored encrypted (AES-256-GCM, §16.7); the payload is cleared once the message
-- reaches a final state, so no live token stays at rest. The application role may insert and update rows but never delete them.

CREATE TABLE notifications (
  id                  UUID PRIMARY KEY,
  user_id             UUID REFERENCES users(id),
  type                TEXT NOT NULL CHECK (type ~ '^[a-z0-9_]{3,64}$'),
  channel             TEXT NOT NULL DEFAULT 'email' CHECK (channel IN ('email')),
  recipient_enc       TEXT NOT NULL,
  recipient_hash      TEXT NOT NULL CHECK (recipient_hash ~ '^[0-9a-f]{64}$'),
  payload_enc         TEXT,
  status              TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sending', 'sent', 'failed')),
  attempts            INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0 AND attempts <= 20),
  next_attempt_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  locked_until        TIMESTAMPTZ,
  provider            TEXT CHECK (provider IS NULL OR provider IN ('resend')),
  provider_message_id TEXT,
  last_error          TEXT CHECK (last_error IS NULL OR length(last_error) <= 300),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at             TIMESTAMPTZ,
  failed_at           TIMESTAMPTZ,
  read_at             TIMESTAMPTZ,
  -- A message is "sent" only with the provider's acceptance on record; a final state never keeps the payload.
  CONSTRAINT notifications_sent_has_provider CHECK (status <> 'sent' OR (sent_at IS NOT NULL AND provider_message_id IS NOT NULL)),
  CONSTRAINT notifications_failed_has_time CHECK (status <> 'failed' OR failed_at IS NOT NULL),
  CONSTRAINT notifications_final_payload_cleared CHECK (status NOT IN ('sent', 'failed') OR payload_enc IS NULL)
);

CREATE INDEX notifications_due_idx ON notifications (status, next_attempt_at) WHERE status IN ('queued', 'sending');
CREATE INDEX notifications_user_read_idx ON notifications (user_id, read_at);
CREATE INDEX notifications_recipient_idx ON notifications (recipient_hash, created_at);

-- Re-state the grant function with the notifications rule (it is re-applied by every later migration).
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
END $$;

SELECT ucoex_apply_grants();
